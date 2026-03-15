// Use native fetch (Node 18+) with node-fetch fallback
const fetch = globalThis.fetch || require('node-fetch');
let sharp;
try { sharp = require('sharp'); } catch (_e) { sharp = null; }
const Screenshot = require('../models/Screenshot');
const storage = require('../utils/storage');
const { getQueue } = require('../services/queueService');

async function processJob(job) {
  const { screenshotId, objectKey, deviceId, filename } = job.data || {};
  if (!screenshotId || !objectKey) throw new Error('missing_job_data');

  // Download original
  try {
    const pres = await storage.getPresignedGet(objectKey);
    const resp = await fetch(pres.url);
    if (!resp.ok) throw new Error('failed_fetch_original');
    const buffer = await resp.buffer();

    // Generate thumbnail (200px wide, preserve aspect)
    const thumb = await sharp(buffer)
      .resize({ width: 200 })
      .jpeg({ quality: 75 })
      .toBuffer();

    // Upload thumbnail
    const thumbKey = await storage.putBuffer(deviceId || 'unknown', `thumb_${filename || Date.now()}.jpg`, thumb, 'image/jpeg');

    // Update DB
    await Screenshot.findByIdAndUpdate(screenshotId, { thumbnailKey: thumbKey, thumbnailSize: thumb.length }, { new: true }).exec();
    return true;
  } catch (err) {
    console.error('Thumbnail job failed:', err && err.message ? err.message : err);
    throw err;
  }
}

function start() {
  if (!sharp) {
    console.warn('Thumbnail worker not started: sharp module not available for this platform');
    return;
  }
  try {
    const q = getQueue('thumbnail');
    q.process(async (job) => {
      return await processJob(job);
    });
    q.on('failed', (job, err) => {
      console.warn('Thumbnail job failed after retries:', job.id, err && err.message ? err.message : err);
    });
    console.log('✅ Thumbnail worker started');
  } catch (e) {
    console.warn('Thumbnail worker could not start:', e && e.message ? e.message : e);
  }
}

module.exports = { start };
