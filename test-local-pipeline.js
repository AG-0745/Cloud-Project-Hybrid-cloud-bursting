const fs = require('fs');
const path = require('path');
const http = require('http');

// Simple test to verify Phase 1 offline mock pipeline end-to-end
async function runTest() {
  console.log('PHASE 1: LOCAL PIPELINE & MOCK VERIFICATION TEST\n');

  const sharp = require('./workers/local-worker/node_modules/sharp');
  const { uploadFile, downloadFile } = require('./shared/storage.service');
  const { enqueueJob, receiveMessages, deleteMessage, getQueueMetrics } = require('./shared/queue.service');
  const { processImage } = require('./workers/local-worker/src/processor');

  console.log('1. Generating a synthetic test image (1200x800 SVG -> PNG)...');
  const testSvg = `
    <svg width="1200" height="800" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#1a365d"/>
      <circle cx="600" cy="400" r="250" fill="#3182ce"/>
      <text x="600" y="420" font-size="48" font-family="Arial" fill="#ffffff" text-anchor="middle">
        Cloud Bursting Test Image
      </text>
    </svg>
  `;
  const rawPngBuffer = await sharp(Buffer.from(testSvg)).png().toBuffer();
  console.log(`   Generated raw PNG: ${(rawPngBuffer.length / 1024).toFixed(1)} KB`);

  console.log('\n2. Testing Mock Storage (S3 Service)...');
  const bucket = process.env.S3_BUCKET_NAME || 'cloud-burst-workload-bucket';
  const queueUrl = process.env.SQS_QUEUE_URL || 'mock-sqs-queue';
  const inputKey = 'inputs/test-sample.png';
  const outputKey = 'outputs/test-sample.webp';
  await uploadFile(bucket, inputKey, rawPngBuffer, 'image/png');
  console.log(`   Uploaded file to mock S3 at [${bucket}/${inputKey}]`);

  const downloaded = await downloadFile(bucket, inputKey);
  console.log(`   Verified download: Read ${(downloaded.length / 1024).toFixed(1)} KB back from mock storage.`);

  console.log('\n3. Testing Mock Queue (SQS Service)...');
  const jobPayload = {
    jobId: 'test-job-001',
    bucket,
    inputKey,
    outputKey,
    originalName: 'test-sample.png',
    submittedAt: Date.now()
  };
  await enqueueJob(queueUrl, jobPayload);
  console.log('   Enqueued job into mock SQS queue.');

  let metrics = await getQueueMetrics(queueUrl);
  console.log(`   Queue Metrics: Depth = ${metrics.approximateNumberOfMessages}, Oldest Age = ${metrics.approximateAgeOfOldestMessage}s`);

  console.log('\n4. Testing Local Worker Consumer & Sharp Processor...');
  const messages = await receiveMessages(queueUrl, 1, 1, 30);
  if (messages.length === 0) {
    throw new Error('FAILED: No messages received from queue!');
  }
  console.log(`   Worker picked up message: ID ${messages[0].MessageId}`);

  const receivedJob = JSON.parse(messages[0].Body);
  const rawFile = await downloadFile(receivedJob.bucket, receivedJob.inputKey);
  const result = await processImage(rawFile);
  console.log(`   Compression complete: ${result.originalSize} bytes -> ${result.compressedSize} bytes (Saved ${result.compressionRatio}) in ${result.durationMs}ms`);

  await uploadFile(receivedJob.bucket, receivedJob.outputKey, result.compressedBuffer, 'image/webp');
  await deleteMessage(queueUrl, messages[0].ReceiptHandle);
  console.log('   Compressed WebP uploaded to outputs and message deleted from queue.');

  metrics = await getQueueMetrics(queueUrl);
  console.log(`   Final Queue Metrics: Depth = ${metrics.approximateNumberOfMessages}`);

  console.log('\nPHASE 1 LOCAL PIPELINE VERIFIED SUCCESSFULLY.');
}

runTest().catch(err => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
