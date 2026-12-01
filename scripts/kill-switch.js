const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { SQSClient, PurgeQueueCommand } = require('@aws-sdk/client-sqs');
const { LambdaClient, UpdateEventSourceMappingCommand } = require('@aws-sdk/client-lambda');

async function activateKillSwitch() {
  console.log('EMERGENCY KILL-SWITCH ACTIVATED\n');

  const region = process.env.AWS_REGION || 'ap-south-1';
  const credentials = {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
  };

  const lambda = new LambdaClient({ region, credentials });
  const sqs = new SQSClient({ region, credentials });

  // 1. Force Disable Lambda Trigger
  try {
    console.log(`1. Force-Disabling Lambda SQS Trigger [${process.env.LAMBDA_ESM_UUID}]...`);
    await lambda.send(new UpdateEventSourceMappingCommand({
      UUID: process.env.LAMBDA_ESM_UUID,
      Enabled: false
    }));
    console.log('   Lambda Burst Trigger disabled. No further Lambda invocations can occur.');
  } catch (err) {
    console.error('   Error: Could not disable trigger:', err.message);
  }

  // 2. Purge SQS Queue
  try {
    console.log(`\n2. Purging SQS Job Queue [${process.env.SQS_QUEUE_URL}]...`);
    await sqs.send(new PurgeQueueCommand({ QueueUrl: process.env.SQS_QUEUE_URL }));
    console.log('   SQS Job Queue purged. All pending jobs discarded.');
  } catch (err) {
    console.error('   Notice: SQS purge can only be done once every 60s:', err.message);
  }

  console.log('\nEMERGENCY KILL-SWITCH COMPLETE. System is safely frozen.');
}

activateKillSwitch();
