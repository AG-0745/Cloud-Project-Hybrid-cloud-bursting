const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '.env') });

const { S3Client, HeadBucketCommand } = require('@aws-sdk/client-s3');
const { SQSClient, GetQueueAttributesCommand } = require('@aws-sdk/client-sqs');

async function testAWSConnectivity() {
  console.log('TESTING AWS CLOUD CONNECTIVITY (PHASE 2)\n');

  const region = process.env.AWS_REGION || 'ap-south-1';
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;

  if (!accessKeyId || !secretAccessKey) {
    console.error('Error: Credentials missing in .env file.');
    console.error('Please open .env and add your AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.');
    process.exit(1);
  }

  const credentials = { accessKeyId, secretAccessKey };

  // 1. Test S3 Bucket Connectivity
  console.log(`1. Checking S3 Bucket [${process.env.S3_BUCKET_NAME}]...`);
  try {
    const s3 = new S3Client({ region, credentials });
    await s3.send(new HeadBucketCommand({ Bucket: process.env.S3_BUCKET_NAME }));
    console.log('   S3 Bucket is accessible and verified.');
  } catch (err) {
    console.error(`   Error: Failed to access S3 Bucket: ${err.message}`);
    process.exit(1);
  }

  // 2. Test SQS Job Queue Connectivity
  console.log(`\n2. Checking SQS Primary Queue [${process.env.SQS_QUEUE_URL}]...`);
  try {
    const sqs = new SQSClient({ region, credentials });
    const res = await sqs.send(new GetQueueAttributesCommand({
      QueueUrl: process.env.SQS_QUEUE_URL,
      AttributeNames: ['ApproximateNumberOfMessages', 'VisibilityTimeout']
    }));
    console.log(`   SQS Primary Queue accessible. (Messages waiting: ${res.Attributes.ApproximateNumberOfMessages}, VisibilityTimeout: ${res.Attributes.VisibilityTimeout}s)`);
  } catch (err) {
    console.error(`   Error: Failed to access SQS Primary Queue: ${err.message}`);
    process.exit(1);
  }

  // 3. Test SQS DLQ Connectivity
  console.log(`\n3. Checking SQS Dead-Letter Queue [${process.env.SQS_DLQ_URL}]...`);
  try {
    const sqs = new SQSClient({ region, credentials });
    const res = await sqs.send(new GetQueueAttributesCommand({
      QueueUrl: process.env.SQS_DLQ_URL,
      AttributeNames: ['ApproximateNumberOfMessages']
    }));
    console.log(`   SQS DLQ accessible. (Messages: ${res.Attributes.ApproximateNumberOfMessages})`);
  } catch (err) {
    console.error(`   Error: Failed to access SQS DLQ: ${err.message}`);
    process.exit(1);
  }

  console.log('\nALL AWS SECURITY & FOUNDATION CHECKS PASSED.');
  console.log('Your local environment is securely linked to AWS.');
}

testAWSConnectivity();
