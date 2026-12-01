const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '.env') });

const { S3Client, PutObjectCommand, HeadObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { SQSClient, SendMessageCommand, GetQueueAttributesCommand } = require('@aws-sdk/client-sqs');
const { LambdaClient, GetEventSourceMappingCommand, UpdateEventSourceMappingCommand } = require('@aws-sdk/client-lambda');
const sharp = require('./workers/local-worker/node_modules/sharp');

async function testPhase3() {
  console.log('TESTING AWS LAMBDA CLOUD WORKER (PHASE 3)\n');

  const region = process.env.AWS_REGION || 'ap-south-1';
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  const credentials = { accessKeyId, secretAccessKey };

  const s3 = new S3Client({ region, credentials });
  const sqs = new SQSClient({ region, credentials });
  const lambda = new LambdaClient({ region, credentials });

  const bucket = process.env.S3_BUCKET_NAME;
  const queueUrl = process.env.SQS_QUEUE_URL;
  const esmUuid = process.env.LAMBDA_ESM_UUID;

  console.log(`1. Inspecting Lambda Event Source Mapping [${esmUuid}]...`);
  const mapping = await lambda.send(new GetEventSourceMappingCommand({ UUID: esmUuid }));
  console.log(`   State: ${mapping.State}, StateTransitionReason: ${mapping.StateTransitionReason || 'None'}`);

  console.log('\n2. Generating a small synthetic test image (800x600)...');
  const testSvg = `
    <svg width="800" height="600" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#2b6cb0"/>
      <circle cx="400" cy="300" r="150" fill="#ecc94b"/>
      <text x="400" y="315" font-size="32" font-family="Arial" fill="#1a202c" text-anchor="middle">
        Lambda Worker Test
      </text>
    </svg>
  `;
  const imageBuffer = await sharp(Buffer.from(testSvg)).png().toBuffer();
  const testJobId = `lambda-test-${Date.now()}`;
  const inputKey = `inputs/${testJobId}.png`;
  const outputKey = `outputs/${testJobId}.webp`;

  console.log(`   Uploading test raw image to S3: s3://${bucket}/${inputKey}...`);
  await s3.send(new PutObjectCommand({
    Bucket: bucket,
    Key: inputKey,
    Body: imageBuffer,
    ContentType: 'image/png'
  }));
  console.log('   Raw test image uploaded.');

  console.log('\n3. Temporarily ENABLING Lambda SQS Trigger (Simulating Burst ON)...');
  await lambda.send(new UpdateEventSourceMappingCommand({
    UUID: esmUuid,
    Enabled: true
  }));
  console.log('   Sent Enable command to Lambda trigger. Waiting for AWS to activate...');

  // Wait until ESM becomes Enabled
  let isEnabled = false;
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 3000));
    const check = await lambda.send(new GetEventSourceMappingCommand({ UUID: esmUuid }));
    process.stdout.write(`   Status: ${check.State}... \n`);
    if (check.State === 'Enabled') {
      isEnabled = true;
      break;
    }
  }

  if (!isEnabled) {
    console.warn('   Trigger is still transitioning, proceeding to push test message...');
  }

  console.log('\n4. Enqueuing test job into SQS...');
  const jobPayload = {
    jobId: testJobId,
    bucket,
    inputKey,
    outputKey,
    originalName: 'test-lambda-job.png',
    submittedAt: Date.now()
  };

  await sqs.send(new SendMessageCommand({
    QueueUrl: queueUrl,
    MessageBody: JSON.stringify(jobPayload)
  }));
  console.log('   Job enqueued. Waiting for AWS Lambda to process from SQS...');

  // Poll S3 for output image to verify Lambda processed it
  let outputFound = false;
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 3000));
    try {
      const head = await s3.send(new HeadObjectCommand({
        Bucket: bucket,
        Key: outputKey
      }));
      if (head && head.ContentLength > 0) {
        outputFound = true;
        console.log(`\n   SUCCESS: Output WebP verified in S3! (Size: ${head.ContentLength} bytes)`);
        break;
      }
    } catch (e) {
      process.stdout.write('.');
    }
  }

  console.log('\n5. Cost Safety: DISABLING Lambda SQS Trigger (Scale to Zero)...');
  await lambda.send(new UpdateEventSourceMappingCommand({
    UUID: esmUuid,
    Enabled: false
  }));
  console.log('   Sent Disable command. Lambda will not consume until Controller triggers burst.');

  if (outputFound) {
    console.log('\nPHASE 3 AWS LAMBDA BURST WORKER VERIFIED.');
    console.log('Lambda consumed from SQS, compressed with Sharp,');
    console.log('wrote WebP to S3, and trigger is now safely disabled.');
  } else {
    throw new Error('Timeout waiting for Lambda output in S3. Check CloudWatch logs for cloud-burst-lambda-worker.');
  }
}

testPhase3().catch(err => {
  console.error('\nTEST FAILED:', err.message);
  process.exit(1);
});
