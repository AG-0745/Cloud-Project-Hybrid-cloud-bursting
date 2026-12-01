const { S3Client, GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
const { SQSClient, DeleteMessageCommand } = require('@aws-sdk/client-sqs');
const sharp = require('sharp');

const region = process.env.AWS_REGION || 'ap-south-1';
const s3 = new S3Client({ region });
const sqs = new SQSClient({ region });

/**
 * AWS Lambda Event Handler
 * Triggered automatically by SQS Event Source Mapping when enabled
 */
exports.handler = async (event, context) => {
  console.log(`[Lambda Burst Worker] Received event with ${event.Records ? event.Records.length : 0} record(s).`);

  if (!event.Records || event.Records.length === 0) {
    return { batchItemFailures: [] };
  }

  const batchItemFailures = [];
  const results = [];

  for (const record of event.Records) {
    const jobStartTime = Date.now();
    let job = null;

    try {
      job = JSON.parse(record.body);
      console.log(`[Lambda Worker] Processing Job ID: ${job.jobId} (${job.originalName})`);

      // 1. Download original raw image from S3
      const getCommand = new GetObjectCommand({
        Bucket: job.bucket,
        Key: job.inputKey
      });
      const s3Response = await s3.send(getCommand);
      
      const chunks = [];
      for await (const chunk of s3Response.Body) {
        chunks.push(chunk);
      }
      const rawBuffer = Buffer.concat(chunks);
      const originalSize = rawBuffer.length;

      // 2. Compress and resize using Sharp
      const compressStart = Date.now();
      const compressedBuffer = await sharp(rawBuffer)
        .resize({ width: 800, withoutEnlargement: true, fit: 'inside' })
        .webp({ quality: 80 })
        .toBuffer();
      const compressionMs = Date.now() - compressStart;
      const compressedSize = compressedBuffer.length;

      // 3. Upload compressed WebP to S3 output prefix with worker metadata
      const putCommand = new PutObjectCommand({
        Bucket: job.bucket,
        Key: job.outputKey,
        Body: compressedBuffer,
        ContentType: 'image/webp',
        Metadata: { worker: 'lambda' }
      });
      await s3.send(putCommand);

      const totalLambdaDurationMs = Date.now() - jobStartTime;
      const totalTurnaroundMs = Date.now() - (job.submittedAt || jobStartTime);

      console.log(`[Lambda Worker] Successfully processed ${job.jobId} in ${totalLambdaDurationMs}ms (Compression: ${compressionMs}ms, Turnaround: ${totalTurnaroundMs}ms)`);

      results.push({
        jobId: job.jobId,
        status: 'SUCCESS',
        workerType: 'lambda',
        originalSize,
        compressedSize,
        compressionMs,
        totalLambdaDurationMs,
        totalTurnaroundMs
      });

    } catch (err) {
      console.error(`[Lambda Worker] Failed to process job ${job ? job.jobId : record.messageId}:`, err);
      // Return failed item identifier so SQS retries only this item instead of entire batch
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
};
