const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const { SQSClient, GetQueueAttributesCommand } = require('@aws-sdk/client-sqs');
const { LambdaClient, GetEventSourceMappingCommand, UpdateEventSourceMappingCommand } = require('@aws-sdk/client-lambda');

const { evaluatePolicy } = require('./policy');
const { CostTracker } = require('./cost-tracker');

const region = process.env.AWS_REGION || 'ap-south-1';
const credentials = {
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
};

const sqs = new SQSClient({ region, credentials });
const lambda = new LambdaClient({ region, credentials });

const config = {
  queueUrl: process.env.SQS_QUEUE_URL,
  esmUuid: process.env.LAMBDA_ESM_UUID,
  checkIntervalMs: parseInt(process.env.CONTROLLER_CHECK_INTERVAL_MS || '2000', 10),
  burstTriggerQueueDepth: parseInt(process.env.BURST_TRIGGER_QUEUE_DEPTH || '10', 10),
  burstTriggerOldestAgeSec: parseInt(process.env.BURST_TRIGGER_OLDEST_AGE_SEC || '30', 10),
  cooldownPeriodSec: parseInt(process.env.BURST_COOLDOWN_PERIOD_SEC || '60', 10),
  maxHourlyCostCap: parseFloat(process.env.MAX_HOURLY_COST_CAP_USD || '0.10')
};

const costTracker = new CostTracker();

let isRunning = true;
let isBurstActive = false;
let queueEmptiedAt = null;

async function checkQueueMetrics() {
  const command = new GetQueueAttributesCommand({
    QueueUrl: config.queueUrl,
    AttributeNames: [
      'ApproximateNumberOfMessages',
      'ApproximateNumberOfMessagesNotVisible',
      'LastModifiedTimestamp'
    ]
  });
  const res = await sqs.send(command);
  const queueDepth = parseInt(res.Attributes?.ApproximateNumberOfMessages || '0', 10);
  const inFlight = parseInt(res.Attributes?.ApproximateNumberOfMessagesNotVisible || '0', 10);
  const lastModified = parseInt(res.Attributes?.LastModifiedTimestamp || '0', 10);
  const nowSec = Math.floor(Date.now() / 1000);
  const oldestAgeSec = (queueDepth > 0 && lastModified > 0) ? Math.max(0, nowSec - lastModified) : (inFlight > 0 ? 5 : 0);
  return {
    queueDepth,
    oldestAgeSec
  };
}

async function getEsmState() {
  const res = await lambda.send(new GetEventSourceMappingCommand({ UUID: config.esmUuid }));
  return res.State === 'Enabled' || res.State === 'Enabling';
}

async function setEsmState(enabled) {
  try {
    const check = await lambda.send(new GetEventSourceMappingCommand({ UUID: config.esmUuid }));
    const targetState = enabled ? 'Enabled' : 'Disabled';
    if (check.State === targetState || check.State === (enabled ? 'Enabling' : 'Disabling')) {
      return;
    }
    if (check.State === 'Updating') {
      return; // Settle on next loop
    }
    await lambda.send(new UpdateEventSourceMappingCommand({
      UUID: config.esmUuid,
      Enabled: enabled
    }));
  } catch (err) {
    if (err.name === 'ResourceInUseException' || err.message.includes('in use')) {
      return;
    }
    console.error(`[Controller] Error updating ESM state:`, err.message);
  }
}

async function runLoop() {
  console.log('       CLOUD BURST AUTOSCALING CONTROLLER           ');
  console.log(`Polling Interval: ${config.checkIntervalMs}ms`);
  console.log(`Burst Trigger: Depth >= ${config.burstTriggerQueueDepth} OR Oldest Age >= ${config.burstTriggerOldestAgeSec}s`);
  console.log(`Cool-down: ${config.cooldownPeriodSec}s`);
  console.log(`Cost Cap: $${config.maxHourlyCostCap.toFixed(2)}/hr`);
  console.log('\n');

  try {
    isBurstActive = await getEsmState();
    console.log(`[Controller] Initial Cloud Burst State: ${isBurstActive ? 'ACTIVE (Enabled)' : 'STANDBY (Disabled)'}`);
  } catch (err) {
    console.warn(`[Controller] Could not fetch initial ESM state: ${err.message}`);
  }

  while (isRunning) {
    try {
      // Keep controller state synced with actual AWS ESM state in case an experiment or kill-switch changed it
      try {
        isBurstActive = await getEsmState();
      } catch (e) {}

      const { queueDepth, oldestAgeSec } = await checkQueueMetrics();

      // Track when queue becomes completely empty for cooldown window
      if (queueDepth === 0) {
        if (!queueEmptiedAt) queueEmptiedAt = Date.now();
      } else {
        queueEmptiedAt = null;
      }

      const hourlyCost = costTracker.syncFromProcessedJobs();

      const decision = evaluatePolicy({
        queueDepth,
        oldestAgeSec,
        isBurstActive,
        queueEmptiedAt,
        hourlyEstimatedCost: hourlyCost
      }, config);

      const timestamp = new Date().toLocaleTimeString();

      if (decision.action === 'ENABLE' && !isBurstActive) {
        console.log(`\n[${timestamp}] ACTION: ${decision.reason}`);
        console.log(`[${timestamp}] ACTIVATING CLOUD BURST (Enabling Lambda SQS Trigger)...`);
        await setEsmState(true);
        isBurstActive = true;
        queueEmptiedAt = null;
      } else if (decision.action === 'DISABLE' && isBurstActive) {
        console.log(`\n[${timestamp}] ACTION: ${decision.reason}`);
        console.log(`[${timestamp}] DEACTIVATING CLOUD BURST (Disabling Lambda SQS Trigger)...`);
        await setEsmState(false);
        isBurstActive = false;
        queueEmptiedAt = null;
      } else {
        process.stdout.write(`\r[${timestamp}] Queue: ${queueDepth} | Oldest: ${oldestAgeSec}s | Burst: ${isBurstActive ? 'ON' : 'OFF'} | Cost/hr: $${hourlyCost.toFixed(5)}`);
      }

    } catch (err) {
      console.error('\n[Controller Error]:', err.message);
    }

    await new Promise(r => setTimeout(r, config.checkIntervalMs));
  }
}

process.on('SIGINT', () => {
  console.log('\n[Controller] Stopping...');
  isRunning = false;
});

module.exports = { evaluatePolicy, CostTracker };

if (require.main === module) {
  runLoop();
}
