const sharp = require('sharp');

/**
 * Compress and resize an image buffer
 * Resizes max width to 800px and converts to WebP (quality 80)
 * @param {Buffer} inputBuffer 
 * @returns {Promise<{ compressedBuffer: Buffer, originalSize: number, compressedSize: number, durationMs: number }>}
 */
async function processImage(inputBuffer) {
  const startTime = Date.now();
  const originalSize = inputBuffer.length;

  const compressedBuffer = await sharp(inputBuffer)
    .resize({
      width: 800,
      withoutEnlargement: true,
      fit: 'inside'
    })
    .webp({ quality: 80 })
    .toBuffer();

  const compressedSize = compressedBuffer.length;
  const durationMs = Date.now() - startTime;

  return {
    compressedBuffer,
    originalSize,
    compressedSize,
    durationMs,
    compressionRatio: ((1 - compressedSize / originalSize) * 100).toFixed(1) + '%'
  };
}

module.exports = { processImage };
