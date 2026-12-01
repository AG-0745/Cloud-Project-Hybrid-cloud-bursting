const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const { uploadFile } = require('../../shared/storage.service');
const { enqueueJob, getQueueMetrics } = require('../../shared/queue.service');

const app = express();
const port = process.env.API_PORT || 3000;

app.use(cors());
app.use(express.json());

// In-memory upload buffer using multer with MIME validation
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`Invalid file type (${file.mimetype}). Only JPEG, PNG, WebP, and GIF images are allowed.`));
    }
  }
});

const BUCKET_NAME = process.env.S3_BUCKET_NAME || 'cloud-burst-workload-bucket';
const INPUT_PREFIX = process.env.S3_INPUT_PREFIX || 'inputs/';
const OUTPUT_PREFIX = process.env.S3_OUTPUT_PREFIX || 'outputs/';
const SQS_QUEUE_URL = process.env.SQS_QUEUE_URL || 'mock-sqs-queue';

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({
    status: 'healthy',
    mode: process.env.USE_MOCK === 'true' ? 'mock' : 'aws',
    timestamp: new Date().toISOString()
  });
});

// Queue status endpoint (used by dashboard and verification)
app.get('/api/queue/status', async (req, res) => {
  try {
    const metrics = await getQueueMetrics(SQS_QUEUE_URL);
    res.json({ success: true, metrics });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Single or bulk job submission endpoint
app.post('/api/jobs', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, error: 'No image file uploaded' });
    }

    const jobId = crypto.randomUUID();
    const ext = path.extname(req.file.originalname) || '.jpg';
    const inputKey = `${INPUT_PREFIX}${jobId}${ext}`;
    const outputKey = `${OUTPUT_PREFIX}${jobId}.webp`;

    // 1. Upload original file to S3
    await uploadFile(BUCKET_NAME, inputKey, req.file.buffer, req.file.mimetype);

    // 2. Prepare job payload
    const jobPayload = {
      jobId,
      bucket: BUCKET_NAME,
      inputKey,
      outputKey,
      originalName: req.file.originalname,
      submittedAt: Date.now(),
      contentType: req.file.mimetype
    };

    // 3. Push job into SQS queue
    const queueResult = await enqueueJob(SQS_QUEUE_URL, jobPayload);

    res.status(201).json({
      success: true,
      jobId,
      messageId: queueResult.MessageId,
      inputKey,
      submittedAt: jobPayload.submittedAt
    });
  } catch (err) {
    console.error('[API Error] Failed to submit job:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Start the server
const server = app.listen(port, () => {
  console.log(`[API Gateway] Running on http://localhost:${port}`);
  console.log(`[API Gateway] Mode: ${process.env.USE_MOCK === 'true' ? 'MOCK (Offline)' : 'AWS (Connected)'}`);
});

module.exports = { app, server };
