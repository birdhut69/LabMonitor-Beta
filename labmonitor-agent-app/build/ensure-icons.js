/**
 * ensure-icons.js — Ensures build icons exist before electron-builder runs.
 * If icon.png is missing, generates a minimal 256x256 PNG placeholder.
 */
const fs = require('fs');
const path = require('path');

const buildDir = path.resolve(__dirname);
const iconPath = path.join(buildDir, 'icon.png');

if (fs.existsSync(iconPath)) {
  console.log('[ensure-icons] icon.png found');
  process.exit(0);
}

console.log('[ensure-icons] icon.png not found — generating placeholder PNG');

// Generate a minimal valid 256x256 PNG
// This is a simple uncompressed PNG with a solid color
const width = 256;
const height = 256;

function createPNG(w, h) {
  // PNG signature
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // IHDR chunk
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(w, 0);
  ihdrData.writeUInt32BE(h, 4);
  ihdrData[8] = 8; // bit depth
  ihdrData[9] = 2; // color type (RGB)
  ihdrData[10] = 0; // compression
  ihdrData[11] = 0; // filter
  ihdrData[12] = 0; // interlace
  const ihdr = createChunk('IHDR', ihdrData);

  // IDAT chunk — raw image data with zlib
  const zlib = require('zlib');
  const rawRows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3); // filter byte + RGB
    row[0] = 0; // no filter
    for (let x = 0; x < w; x++) {
      const offset = 1 + x * 3;
      row[offset] = 0x1a;     // R - dark blue-ish
      row[offset + 1] = 0x73; // G
      row[offset + 2] = 0xe8; // B
    }
    rawRows.push(row);
  }
  const rawData = Buffer.concat(rawRows);
  const compressed = zlib.deflateSync(rawData);
  const idat = createChunk('IDAT', compressed);

  // IEND chunk
  const iend = createChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([signature, ihdr, idat, iend]);
}

function createChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuffer, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

try {
  const png = createPNG(width, height);
  fs.writeFileSync(iconPath, png);
  console.log(`[ensure-icons] Generated placeholder icon at ${iconPath}`);
} catch (err) {
  console.error('[ensure-icons] Failed to generate icon:', err.message);
  // Non-fatal — electron-builder may handle missing icon
}
