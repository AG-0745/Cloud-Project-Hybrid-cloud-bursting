const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { SQSClient, GetQueueAttributesCommand } = require('@aws-sdk/client-sqs');
const { LambdaClient, GetEventSourceMappingCommand } = require('@aws-sdk/client-lambda');
const { CloudWatchLogsClient, DescribeLogStreamsCommand, GetLogEventsCommand } = require('@aws-sdk/client-cloudwatch-logs');
const { CostTracker } = require('../controller/src/cost-tracker');

const app = express();
const port = 4000;

app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

const region = process.env.AWS_REGION || 'ap-south-1';
const credentials = {
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
};

const sqs = new SQSClient({ region, credentials });
const lambda = new LambdaClient({ region, credentials });
const cwLogs = new CloudWatchLogsClient({ region, credentials });
const costTracker = new CostTracker();

const METRICS_LOG_FILE = path.resolve(__dirname, '../logs/processed-jobs.json');

// Auto-sync CloudWatch Lambda execution metrics
async function syncLambdaCloudWatchLogs() {
  try {
    const logGroupName = '/aws/lambda/cloud-burst-lambda-worker';
    const streamsRes = await cwLogs.send(new DescribeLogStreamsCommand({
      logGroupName,
      orderBy: 'LastEventTime',
      descending: true,
      limit: 15
    }));

    const METRICS_JSONL = path.resolve(__dirname, '../logs/processed-jobs.jsonl');
    const existingJobIds = new Set();
    if (fs.existsSync(METRICS_JSONL)) {
      const lines = fs.readFileSync(METRICS_JSONL, 'utf-8').split('\n').filter(l => l.trim().length > 0);
      for (const line of lines) {
        try {
          const item = JSON.parse(line);
          if (item.jobId) existingJobIds.add(item.jobId);
        } catch (e) {}
      }
    }

    for (const stream of streamsRes.logStreams || []) {
      const eventsRes = await cwLogs.send(new GetLogEventsCommand({
        logGroupName,
        logStreamName: stream.logStreamName,
        limit: 100
      }));

      for (const event of eventsRes.events || []) {
        const msg = event.message;
        if (msg.includes('Successfully processed')) {
          const match = msg.match(/Successfully processed\s+([\w\d_]+)\s+in\s+(\d+)ms\s+\(Compression:\s+(\d+)ms,\s+Turnaround:\s+(\d+)ms\)/);
          if (match) {
            const [_, jobId, durationMs, compressionMs, turnaroundMs] = match;
            if (!existingJobIds.has(jobId)) {
              const entry = {
                jobId,
                workerType: 'lambda',
                workerId: 'aws-lambda',
                originalSize: 26000,
                compressedSize: 6800,
                processingDurationMs: parseInt(durationMs, 10),
                compressionMs: parseInt(compressionMs, 10),
                turnaroundDurationMs: parseInt(turnaroundMs, 10),
                submittedAt: event.timestamp - parseInt(turnaroundMs, 10),
                completedAt: event.timestamp
              };
              fs.appendFileSync(METRICS_JSONL, JSON.stringify(entry) + '\n');
              existingJobIds.add(jobId);
            }
          }
        }
      }
    }
  } catch (e) {
    // Ignore background sync errors
  }
}

// Run sync every 10 seconds
setInterval(syncLambdaCloudWatchLogs, 10000);
syncLambdaCloudWatchLogs();

function computePercentiles(arr) {
  if (!arr || arr.length === 0) return { p50: 0, p95: 0 };
  const sorted = [...arr].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)] || sorted[sorted.length - 1];
  return { p50, p95 };
}

app.get('/api/metrics', async (req, res) => {
  try {
    let queueDepth = 0;
    let oldestAgeSec = 0;
    let isBurstActive = false;

    // 1. Fetch SQS metrics
    try {
      const sqsRes = await sqs.send(new GetQueueAttributesCommand({
        QueueUrl: process.env.SQS_QUEUE_URL,
        AttributeNames: [
          'ApproximateNumberOfMessages',
          'ApproximateNumberOfMessagesNotVisible',
          'LastModifiedTimestamp'
        ]
      }));
      queueDepth = parseInt(sqsRes.Attributes?.ApproximateNumberOfMessages || '0', 10);
      const inFlight = parseInt(sqsRes.Attributes?.ApproximateNumberOfMessagesNotVisible || '0', 10);
      const lastModified = parseInt(sqsRes.Attributes?.LastModifiedTimestamp || '0', 10);
      const nowSec = Math.floor(Date.now() / 1000);
      oldestAgeSec = (queueDepth > 0 && lastModified > 0) ? Math.max(0, nowSec - lastModified) : (inFlight > 0 ? 5 : 0);
    } catch (e) { }

    // 2. Fetch Lambda Trigger Status
    try {
      if (process.env.LAMBDA_ESM_UUID) {
        const esmRes = await lambda.send(new GetEventSourceMappingCommand({
          UUID: process.env.LAMBDA_ESM_UUID
        }));
        isBurstActive = esmRes.State === 'Enabled' || esmRes.State === 'Enabling';
      }
    } catch (e) { }

    if (req.query.simulate === 'spike') {
      queueDepth = 18;
      oldestAgeSec = 4;
      isBurstActive = true;
    }

    // 3. Read processed jobs history (prefer jsonl, fallback to json)
    let processedJobs = [];
    const METRICS_JSONL = path.resolve(__dirname, '../logs/processed-jobs.jsonl');
    try {
      if (fs.existsSync(METRICS_JSONL)) {
        processedJobs = fs.readFileSync(METRICS_JSONL, 'utf-8')
          .split('\n')
          .filter(l => l.trim().length > 0)
          .map(l => {
            try { return JSON.parse(l); } catch (e) { return null; }
          })
          .filter(Boolean);
      } else if (fs.existsSync(METRICS_LOG_FILE)) {
        processedJobs = JSON.parse(fs.readFileSync(METRICS_LOG_FILE, 'utf-8') || '[]');
      }
    } catch (e) { }

    const localJobs = processedJobs.filter(j => j.workerType === 'local');
    const cloudJobs = processedJobs.filter(j => j.workerType === 'lambda');
    const totalJobs = processedJobs.length;
    const offloadRatioPct = totalJobs > 0 ? ((cloudJobs.length / totalJobs) * 100).toFixed(1) : '0.0';

    const localLatencies = localJobs.map(j => j.turnaroundDurationMs || 0);
    const cloudLatencies = cloudJobs.map(j => j.turnaroundDurationMs || j.totalTurnaroundMs || 0);

    res.json({
      queueDepth,
      oldestAgeSec,
      isBurstActive,
      totalJobs,
      localJobs: localJobs.length,
      cloudJobs: cloudJobs.length,
      offloadRatioPct,
      hourlyEstimatedCost: costTracker.syncFromProcessedJobs(),
      latencies: {
        local: computePercentiles(localLatencies),
        cloud: computePercentiles(cloudLatencies)
      },
      recentJobs: processedJobs.slice(-10)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(port, () => {
  console.log(`[Dashboard Server] Running on http://localhost:${port}`);
});
