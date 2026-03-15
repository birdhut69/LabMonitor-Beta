const fs = require('fs');
const path = require('path');
const config = require('../config');
const utilStorage = require('../utils/storage');

/**
 * Abstracted storage service. Exposes `upload(buffer, filename, deviceId)`
 * and `getPublicUrl(key)` and is pluggable between local and S3-compatible backends.
 */
const service = {
  async upload(deviceId, filename, buffer, contentType = 'image/jpeg') {
    // If S3 is enabled via existing utils/storage helper, use it
    if (utilStorage && utilStorage.isS3Enabled && utilStorage.isS3Enabled()) {
      const key = await utilStorage.putBuffer(deviceId, filename || `${Date.now()}.jpg`, buffer, contentType);
      const presigned = await utilStorage.getPresignedGet(key, config.storage.s3.presignedUrlExpiry);
      return { key, url: presigned.url, size: buffer.length };
    }

    // Fallback to local filesystem storage
    const screenshotsDir = path.resolve(process.cwd(), config.storage.local.screenshotsDir || './screenshots');
    if (!fs.existsSync(screenshotsDir)) fs.mkdirSync(screenshotsDir, { recursive: true });
    const ts = Date.now();
    const safe = (filename || `${ts}.jpg`).replace(/[^a-zA-Z0-9._-]/g, '_');
    const outName = `screenshot_${deviceId}_${ts}_${safe}`;
    const outPath = path.join(screenshotsDir, outName);
    fs.writeFileSync(outPath, buffer);

    // Public URL served by express static mount at /screenshots
    // Return a relative URL path so LAN clients can resolve using the server's host.
    const url = `/screenshots/${outName}`;
    return { key: outName, url, size: buffer.length };
  },

  async getPublicUrl(objectKey) {
    if (!objectKey) return null;
    if (utilStorage && utilStorage.isS3Enabled && utilStorage.isS3Enabled()) {
      const pres = await utilStorage.getPresignedGet(objectKey, config.storage.s3.presignedUrlExpiry);
      return pres.url;
    }
    // Return relative path to allow clients to resolve via same origin or configured backend host.
    return `/screenshots/${objectKey}`;
  }
  ,
  async deleteObject(objectKey) {
    if (!objectKey) return;
    if (utilStorage && utilStorage.isS3Enabled && utilStorage.isS3Enabled()) {
      return utilStorage.deleteObject(objectKey);
    }
    // local remove
    const screenshotsDir = path.resolve(process.cwd(), config.storage.local.screenshotsDir || './screenshots');
    const fp = path.join(screenshotsDir, objectKey);
    try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (e) { /* ignore */ }
  }
};

module.exports = service;
