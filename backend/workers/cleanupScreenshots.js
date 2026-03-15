const path = require('path');
const fs = require('fs');
const Screenshot = require('../models/Screenshot');
const storage = require('../utils/storage');
const logger = require('../utils/logger');

let intervalHandle = null;

/**
 * Start periodic cleanup of screenshots older than retentionMs.
 * - retentionMs: milliseconds to keep screenshots (default 24h)
 * - checkIntervalMs: how often to run cleanup (default 15 minutes)
 */
function start(options = {}) {
  if (process.env.NODE_ENV === 'test') {
    logger.info('NODE_ENV=test -> skipping screenshot cleanup worker');
    return;
  }

  const retentionMs = options.retentionMs || parseInt(process.env.SCREENSHOT_RETENTION_MS || String(365 * 24 * 60 * 60 * 1000), 10); // 1 year for thumbnail feature
  const checkIntervalMs = options.checkIntervalMs || parseInt(process.env.SCREENSHOT_CLEANUP_INTERVAL_MS || String(60 * 60 * 1000), 10); // 1 hour

  if (intervalHandle) return; // already running

  logger.info({ retentionMs, checkIntervalMs }, 'Starting screenshot cleanup worker');

  intervalHandle = setInterval(async () => {
    try {
      const cutoff = new Date(Date.now() - retentionMs);
      // Find screenshots that are not deleted and older than cutoff (uploadedAt)
      const oldShots = await Screenshot.find({ deleted: { $ne: true }, uploadedAt: { $lt: cutoff } }).limit(100).exec();
      if (!oldShots || oldShots.length === 0) return;

      for (const shot of oldShots) {
        try {
          if (shot.objectKey && storage.isS3Enabled()) {
            await storage.deleteObject(shot.objectKey);
          } else if (shot.filename) {
            const filepath = path.join(__dirname, '..', 'screenshots', shot.filename);
            if (fs.existsSync(filepath)) fs.unlinkSync(filepath);
          }
          shot.deleted = true;
          shot.viewedAt = shot.viewedAt || new Date();
          await shot.save();
          logger.info({ shotId: shot._id }, 'Cleaned up old screenshot');
        } catch (e) {
          logger.error({ err: e, shotId: shot._id }, 'Failed to cleanup screenshot');
        }
      }
    } catch (err) {
      logger.error({ err }, 'Screenshot cleanup worker error');
    }
  }, checkIntervalMs);
}

function stop() {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
}

module.exports = { start, stop };
