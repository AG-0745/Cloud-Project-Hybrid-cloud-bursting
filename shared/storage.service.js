const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const isMock = process.env.USE_MOCK === 'true';
const localDataDir = path.resolve(__dirname, '../data/storage');

let s3Client = null;
let S3Commands = null;

if (!isMock) {
  const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');
  s3Client = new S3Client({ region: process.env.AWS_REGION || 'ap-south-1' });
  S3Commands = { PutObjectCommand, GetObjectCommand };
}

/**
 * Upload a file buffer to S3 (or local mock storage)
 * @param {string} bucket 
 * @param {string} key 
 * @param {Buffer} buffer 
 * @param {string} contentType 
 * @param {Object} metadata
 */
async function uploadFile(bucket, key, buffer, contentType = 'application/octet-stream', metadata = {}) {
  if (isMock) {
    const filePath = path.join(localDataDir, bucket, key);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, buffer);
    return { Location: filePath, Bucket: bucket, Key: key, Metadata: metadata };
  }

  const command = new S3Commands.PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: buffer,
    ContentType: contentType,
    Metadata: metadata
  });

  const response = await s3Client.send(command);
  return { ...response, Bucket: bucket, Key: key };
}

/**
 * Download a file from S3 (or local mock storage) as a Buffer
 * @param {string} bucket 
 * @param {string} key 
 * @returns {Promise<Buffer>}
 */
async function downloadFile(bucket, key) {
  if (isMock) {
    const filePath = path.join(localDataDir, bucket, key);
    if (!fs.existsSync(filePath)) {
      throw new Error(`[Mock S3] File not found: ${filePath}`);
    }
    return fs.readFileSync(filePath);
  }

  const command = new S3Commands.GetObjectCommand({
    Bucket: bucket,
    Key: key
  });

  const response = await s3Client.send(command);
  
  // Convert stream to Buffer
  const chunks = [];
  for await (const chunk of response.Body) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

module.exports = {
  uploadFile,
  downloadFile,
  isMock
};
