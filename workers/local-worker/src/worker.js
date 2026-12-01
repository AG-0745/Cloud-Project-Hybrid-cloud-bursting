const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const { downloadFile, uploadFile } = require('../../../shared/storage.service');
const { receiveMessages, deleteMessage, releaseMessage } = require('../../../shared/queue.service');
const { processImage } = require('./processor');

const SQS_QUEUE_URL = process.env.SQS_QUEUE_URL || 'mock-sqs-queue';
const CONCURRENCY = parseInt(process.env.LOCAL_WORKER_CONCURRENCY || '2', 10);
const METRICS_LOG_FILE = path.resolve(__dirname, '../../../logs/processed-jobs.json');
const METRICS_LOG_JSONL = path.resolve(__dirname, '../../../logs/processed-jobs.jsonl');

let isRunning = true;

// Helper to log processed job metrics atomically for experiment reporting
function recordJobMetric(metric) {
  try {
    fs.mkdirSync(path.dirname(METRICS_LOG_JSONL), { recursive: true });
    // Append to jsonl for race-condition-free logging
    fs.appendFileSync(METRICS_LOG_JSONL, JSON.stringify(metric) + '\n');

    // Also update legacy processed-jobs.json for dashboard compatibility
    const existing = fs.existsSync(METRICS_LOG_FILE)
      ? JSON.parse(fs.readFileSync(METRICS_LOG_FILE, 'utf-8') || '[]')
      : [];
    existing.push(metric);
    fs.writeFileSync(METRICS_LOG_FILE, JSON.stringify(existing, null, 2));
  } catch (err) {
    console.error(`Error saving metric:`, err.message);
  }
}

async function runWorkerSlot(workerSlotId) {
  console.log(`[${workerSlotId}] Starting worker slot...`);

  while (isRunning) {
    try {
      // 1. Long poll for 1 message
      const messages = await receiveMessages(SQS_QUEUE_URL, 1, 20, 60);

      if (!messages || messages.length === 0) {
        continue;
      }

      const message = messages[0];
      const job = JSON.parse(message.Body);

      // If running a cloud-only experiment, yield to Lambda immediately with 0s visibility
      if (job.mode === 'cloud') {
        await releaseMessage(SQS_QUEUE_URL, message.ReceiptHandle);
        await new Promise(r => setTimeout(r, 2000));
        continue;
      }

      console.log(`[${workerSlotId}] Picked up Job ID: ${job.jobId} (${job.originalName})`);

      // 2. Download original file from storage (S3 or Mock)
      const rawBuffer = await downloadFile(job.bucket, job.inputKey);

      // 3. Compress using Sharp
      const result = await processImage(rawBuffer);

      // 4. Upload compressed image to storage with worker metadata
      await uploadFile(job.bucket, job.outputKey, result.compressedBuffer, 'image/webp', { worker: 'local' });

      // 5. Delete job message from queue
      await deleteMessage(SQS_QUEUE_URL, message.ReceiptHandle);

      const totalTurnaroundMs = Date.now() - job.submittedAt;
      console.log(`[${workerSlotId}] Finished Job ID: ${job.jobId} in ${result.durationMs}ms (Saved ${result.compressionRatio}, Total Turnaround: ${totalTurnaroundMs}ms)`);

      // 6. Record metric for lab experiments
      recordJobMetric({
        jobId: job.jobId,
        workerType: 'local',
        workerId: workerSlotId,
        originalSize: result.originalSize,
        compressedSize: result.compressedSize,
        processingDurationMs: result.durationMs,
        turnaroundDurationMs: totalTurnaroundMs,
        submittedAt: job.submittedAt,
        completedAt: Date.now()
      });

    } catch (err) {
      console.error(`[${workerSlotId}] Error processing job:`, err.message);
      await new Promise(r => setTimeout(r, 1000));
    }
  }

  console.log(`[${workerSlotId}] Slot stopped cleanly.`);
}

async function startWorkerPool() {
  console.log(`STARTING LOCAL ON-PREMISE WORKER POOL`);
  console.log(`Queue URL:   ${SQS_QUEUE_URL}`);
  console.log(`Concurrency: ${CONCURRENCY} parallel worker slots\n`);

  const slots = Array.from({ length: CONCURRENCY }, (_, i) => 
    runWorkerSlot(`local-worker-${process.pid}-slot-${i + 1}`)
  );

  await Promise.all(slots);
}

// Handle graceful termination
process.on('SIGINT', () => {
  console.log(`\nStopping local worker pool gracefully...`);
  isRunning = false;
});

process.on('SIGTERM', () => {
  isRunning = false;
});

startWorkerPool();
