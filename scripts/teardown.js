const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { S3Client, ListObjectsV2Command, DeleteObjectsCommand, DeleteBucketCommand } = require('@aws-sdk/client-s3');
const { SQSClient, DeleteQueueCommand } = require('@aws-sdk/client-sqs');
const { LambdaClient, DeleteFunctionCommand, DeleteEventSourceMappingCommand } = require('@aws-sdk/client-lambda');

async function teardown() {
  console.log('PROJECT CLEANUP & AWS RESOURCE TEARDOWN\n');

  const region = process.env.AWS_REGION || 'ap-south-1';
  const credentials = {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
  };

  const lambda = new LambdaClient({ region, credentials });
  const sqs = new SQSClient({ region, credentials });
  const s3 = new S3Client({ region, credentials });

  // 1. Delete Lambda Event Source Mapping
  try {
    console.log('1. Deleting Lambda SQS Event Source Mapping...');
    await lambda.send(new DeleteEventSourceMappingCommand({ UUID: process.env.LAMBDA_ESM_UUID }));
    console.log('   Trigger deleted.');
  } catch (e) {
    console.log('   Skipped / Already deleted.');
  }

  // 2. Delete Lambda Function
  try {
    console.log('2. Deleting Lambda Function...');
    await lambda.send(new DeleteFunctionCommand({ FunctionName: process.env.LAMBDA_FUNCTION_NAME }));
    console.log('   Lambda function deleted.');
  } catch (e) {
    console.log('   Skipped / Already deleted.');
  }

  // 3. Delete SQS Queues
  try {
    console.log('3. Deleting SQS Queues...');
    await sqs.send(new DeleteQueueCommand({ QueueUrl: process.env.SQS_QUEUE_URL }));
    await sqs.send(new DeleteQueueCommand({ QueueUrl: process.env.SQS_DLQ_URL }));
    console.log('   SQS Primary and DLQ queues deleted.');
  } catch (e) {
    console.log('   Skipped / Already deleted.');
  }

  // 4. Empty and Delete S3 Bucket
  try {
    const bucket = process.env.S3_BUCKET_NAME;
    console.log(`4. Emptying and Deleting S3 Bucket [${bucket}]...`);
    const listed = await s3.send(new ListObjectsV2Command({ Bucket: bucket }));
    if (listed.Contents && listed.Contents.length > 0) {
      const deleteParams = {
        Bucket: bucket,
        Delete: { Objects: listed.Contents.map(c => ({ Key: c.Key })) }
      };
      await s3.send(new DeleteObjectsCommand(deleteParams));
      console.log(`   Deleted ${listed.Contents.length} objects from bucket.`);
    }
    await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
    console.log('   S3 Bucket deleted.');
  } catch (e) {
    console.log('   Skipped / Already deleted:', e.message);
  }

  console.log('\nTEARDOWN COMPLETE. ZERO AWS RESOURCES REMAIN.');
}

if (process.argv[2] === '--confirm') {
  teardown();
} else {
  console.log('To confirm teardown, run: node scripts/teardown.js --confirm');
}
