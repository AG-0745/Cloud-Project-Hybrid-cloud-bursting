const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const { S3Client, PutObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');
const { LambdaClient, UpdateEventSourceMappingCommand, GetEventSourceMappingCommand } = require('@aws-sdk/client-lambda');

const { generateTestImage, PATTERNS } = require('./patterns');

const region = process.env.AWS_REGION || 'ap-south-1';
const credentials = {
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
};

const s3 = new S3Client({ region, credentials });
const sqs = new SQSClient({ region, credentials });
const lambda = new LambdaClient({ region, credentials });

const bucket = process.env.S3_BUCKET_NAME;
const queueUrl = process.env.SQS_QUEUE_URL;
const esmUuid = process.env.LAMBDA_ESM_UUID;

function computeStats(values) {
  if (!values || values.length === 0) return { min: 0, max: 0, p50: 0, p95: 0, avg: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)] || sorted[sorted.length - 1];
  const avg = Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length);
  return { min: sorted[0], max: sorted[sorted.length - 1], p50, p95, avg };
}

async function ensureEsmState(targetEnabled) {
  const targetState = targetEnabled ? 'Enabled' : 'Disabled';

  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const check = await lambda.send(new GetEventSourceMappingCommand({ UUID: esmUuid }));
      const currentState = check.State;

      if (currentState === targetState) {
        return;
      }

      if (currentState === 'Updating' || currentState === 'Enabling' || currentState === 'Disabling') {
        process.stdout.write(`   [ESM Transition] Current state: ${currentState}, waiting for settlement...\n`);
        await new Promise(r => setTimeout(r, 2000));
        continue;
      }

      await lambda.send(new UpdateEventSourceMappingCommand({ UUID: esmUuid, Enabled: targetEnabled }));
      await new Promise(r => setTimeout(r, 2000));
    } catch (e) {
      if (e.name === 'ResourceInUseException' || e.message.includes('in use')) {
        await new Promise(r => setTimeout(r, 2000));
        continue;
      }
      throw e;
    }
  }
}

/**
 * Run a single experiment: Mode (local, cloud, hybrid) x Pattern (steady, spike, ramp)
 */
async function runExperiment(mode, patternName) {
  const pattern = PATTERNS[patternName];
  if (!pattern) throw new Error(`Unknown pattern: ${patternName}`);

  console.log(`\nEXPERIMENT: Mode = [${mode.toUpperCase()}] | Pattern = [${patternName.toUpperCase()}]`);
  console.log(`Total Jobs: ${pattern.totalJobs} | ${pattern.description}\n`);

  // Configure Lambda ESM according to mode
  if (mode === 'local') {
    console.log('[Setup] Forcing Lambda SQS Trigger: DISABLED (Local Only)...');
    await ensureEsmState(false);
  } else if (mode === 'cloud') {
    console.log('[Setup] Forcing Lambda SQS Trigger: ENABLED (Cloud Only)...');
    await ensureEsmState(true);
    await new Promise(r => setTimeout(r, 5000));
  } else if (mode === 'hybrid') {
    console.log('[Setup] Hybrid mode: Ensuring Lambda SQS Trigger starts in DISABLED state (Standby)...');
    await ensureEsmState(false);
  }

  const experimentId = `${mode}_${patternName}_${Date.now()}`;
  const submittedJobs = [];
  const expStartTime = Date.now();

  // Job submit function
  const submitJob = async (index, total) => {
    const jobId = `job_${experimentId}_${index + 1}`;
    const inputKey = `inputs/${jobId}.png`;
    const outputKey = `outputs/${jobId}.webp`;

    const imgBuffer = await generateTestImage(index, total);

    // 1. S3 Upload
    await s3.send(new PutObjectCommand({
      Bucket: bucket,
      Key: inputKey,
      Body: imgBuffer,
      ContentType: 'image/png'
    }));

    const submittedAt = Date.now();

    // 2. SQS Enqueue
    const jobPayload = {
      jobId,
      bucket,
      inputKey,
      outputKey,
      originalName: `test_${index + 1}.png`,
      submittedAt,
      experimentId,
      mode
    };

    await sqs.send(new SendMessageCommand({
      QueueUrl: queueUrl,
      MessageBody: JSON.stringify(jobPayload)
    }));

    const jobMeta = { jobId, outputKey, submittedAt };
    submittedJobs.push(jobMeta);
    process.stdout.write(`[${index + 1}/${total}] Enqueued ${jobId}\n`);
    return jobMeta;
  };

  const pendingJobs = new Map();
  const completedJobs = [];
  let submissionFinished = false;
  const pollStart = Date.now();
  const maxWaitSec = 180;

  // Background poller running concurrently with submission loop
  const pollerPromise = (async () => {
    while ((!submissionFinished || pendingJobs.size > 0) && (Date.now() - pollStart < maxWaitSec * 1000)) {
      if (pendingJobs.size > 0) {
        for (const [jobId, job] of Array.from(pendingJobs.entries())) {
          try {
            const head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: job.outputKey }));
            if (head && head.ContentLength > 0) {
              const completedAt = Date.now();
              const turnaroundMs = completedAt - job.submittedAt;
              const workerType = head.Metadata?.worker || (mode === 'cloud' ? 'lambda' : (mode === 'local' ? 'local' : 'unknown'));
              
              completedJobs.push({
                jobId,
                workerType,
                submittedAt: job.submittedAt,
                completedAt,
                turnaroundMs
              });
              pendingJobs.delete(jobId);
              process.stdout.write(`Finished ${jobId} via [${workerType}] (Turnaround: ${turnaroundMs}ms) | Remaining: ${pendingJobs.size}\n`);
            }
          } catch (e) {
            // Output not ready yet
          }
        }
      }
      await new Promise(r => setTimeout(r, 400));
    }
  })();

  console.log('\n1. Generating and submitting workload (with concurrent result polling)...');
  await pattern.schedule(async (index, total) => {
    const jobMeta = await submitJob(index, total);
    pendingJobs.set(jobMeta.jobId, jobMeta);
  });
  submissionFinished = true;

  console.log('\n2. Waiting for remaining in-flight jobs to complete...');
  await pollerPromise;

  const expTotalDurationSec = ((Date.now() - expStartTime) / 1000).toFixed(1);
  const latencies = completedJobs.map(j => j.turnaroundMs);
  const stats = computeStats(latencies);

  // Compute measured on-demand cost for this run
  const lambdaJobsCount = completedJobs.filter(j => j.workerType === 'lambda').length;
  const localJobsCount = completedJobs.filter(j => j.workerType === 'local').length;
  const lambdaCost = lambdaJobsCount * 0.000002;
  const s3SqsCost = completedJobs.length * 0.0000008;
  const estimatedCost = (mode === 'local' ? 0.000000 : (lambdaCost + s3SqsCost)).toFixed(6);

  console.log(`\nEXPERIMENT SUMMARY: ${mode.toUpperCase()} / ${patternName.toUpperCase()}`);
  console.log(` Completed: ${completedJobs.length}/${submittedJobs.length} jobs (Local: ${localJobsCount}, Lambda: ${lambdaJobsCount})`);
  console.log(` Total Time: ${expTotalDurationSec}s`);
  console.log(` Turnaround Latency:`);
  console.log(`   - p50 (Median): ${stats.p50} ms`);
  console.log(`   - p95 (Tail):   ${stats.p95} ms`);
  console.log(`   - Average:      ${stats.avg} ms`);
  console.log(` Estimated On-Demand Cost: $${estimatedCost}\n`);

  // Save results to CSV
  const csvDir = path.resolve(__dirname, '../docs/experiments');
  fs.mkdirSync(csvDir, { recursive: true });
  const csvFile = path.join(csvDir, 'results.csv');

  const header = 'experimentId,mode,pattern,totalJobs,completedJobs,p50_ms,p95_ms,avg_ms,totalDurationSec,estimatedCostUsd\n';
  const row = `${experimentId},${mode},${patternName},${submittedJobs.length},${completedJobs.length},${stats.p50},${stats.p95},${stats.avg},${expTotalDurationSec},${estimatedCost}\n`;

  if (!fs.existsSync(csvFile)) {
    fs.writeFileSync(csvFile, header + row);
  } else {
    fs.appendFileSync(csvFile, row);
  }

  console.log(`Results appended to: ${csvFile}`);
  return { mode, pattern: patternName, stats, completedJobs: completedJobs.length, estimatedCost };
}

module.exports = { runExperiment };

if (require.main === module) {
  const mode = process.argv[2] || 'hybrid';
  const pattern = process.argv[3] || 'spike';
  runExperiment(mode, pattern).catch(err => {
    console.error('Experiment failed:', err.message);
    process.exit(1);
  });
}
