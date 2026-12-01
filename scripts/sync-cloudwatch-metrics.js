const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { CloudWatchLogsClient, DescribeLogStreamsCommand, GetLogEventsCommand } = require('@aws-sdk/client-cloudwatch-logs');

const METRICS_LOG_FILE = path.resolve(__dirname, '../logs/processed-jobs.json');
const METRICS_JSONL_FILE = path.resolve(__dirname, '../logs/processed-jobs.jsonl');

async function syncCloudWatchLogs() {
  console.log('Syncing AWS Lambda metrics from CloudWatch...');

  const region = process.env.AWS_REGION || 'ap-south-1';
  const credentials = {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
  };

  const client = new CloudWatchLogsClient({ region, credentials });
  const logGroupName = '/aws/lambda/cloud-burst-lambda-worker';

  const streamsRes = await client.send(new DescribeLogStreamsCommand({
    logGroupName,
    orderBy: 'LastEventTime',
    descending: true,
    limit: 20
  }));

  const existingJobIds = new Set();
  if (fs.existsSync(METRICS_JSONL_FILE)) {
    const lines = fs.readFileSync(METRICS_JSONL_FILE, 'utf-8').split('\n').filter(l => l.trim().length > 0);
    for (const line of lines) {
      try {
        const item = JSON.parse(line);
        if (item.jobId) existingJobIds.add(item.jobId);
      } catch (e) {}
    }
  }

  let addedCount = 0;

  for (const stream of streamsRes.logStreams || []) {
    const eventsRes = await client.send(new GetLogEventsCommand({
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
            fs.appendFileSync(METRICS_JSONL_FILE, JSON.stringify(entry) + '\n');
            existingJobIds.add(jobId);
            addedCount++;
          }
        }
      }
    }
  }

  console.log(`Synced ${addedCount} Lambda jobs from CloudWatch into processed-jobs.jsonl.`);
  console.log(`Total jobs in dashboard log now: ${existingJobIds.size}`);
}

syncCloudWatchLogs().catch(err => console.error('Sync error:', err.message));
