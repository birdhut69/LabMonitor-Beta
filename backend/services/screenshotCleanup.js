/**
 * Screenshot Cleanup Service
 * Automatically removes old screenshots based on retention policy
 * 
 * Enterprise Feature: Configurable retention policies per organization
 */

const fs = require('fs');
const path = require('path');
const Screenshot = require('../models/Screenshot');
const Log = require('../models/Log');
const logger = require('../utils/logger');
const config = require('../config');

// Default retention: 1 hour for labs with 50+ devices (configurable via SCREENSHOT_RETENTION_MS)
const DEFAULT_RETENTION_MS = parseInt(process.env.SCREENSHOT_RETENTION_MS, 10) || 1 * 60 * 60 * 1000;

// Cleanup interval: run every 10 minutes (was 1 hour — too slow for 50+ devices generating screenshots)
const CLEANUP_INTERVAL_MS = parseInt(process.env.SCREENSHOT_CLEANUP_INTERVAL_MS, 10) || 10 * 60 * 1000;

// Maximum batch size for deletion to prevent memory issues
const MAX_BATCH_SIZE = parseInt(process.env.SCREENSHOT_CLEANUP_BATCH_SIZE, 10) || 2000;

// Max screenshots to keep per device (oldest beyond this count are deleted regardless of age)
const MAX_PER_DEVICE = parseInt(process.env.SCREENSHOT_MAX_PER_DEVICE, 10) || 50;

let cleanupInterval = null;
let isRunning = false;

/**
 * Get retention policy for an organization
 * Can be extended to support per-organization policies from database
 * 
 * @param {string} organizationId - Organization ID (optional)
 * @returns {number} Retention period in milliseconds
 */
async function getRetentionPolicy(organizationId = null) {
  // Future: fetch from Organization model for per-org policies
  // const org = await Organization.findById(organizationId);
  // return org?.settings?.screenshotRetentionMs || DEFAULT_RETENTION_MS;
  
  return DEFAULT_RETENTION_MS;
}

/**
 * Perform screenshot cleanup
 * Deletes screenshots older than the retention period
 * 
 * @returns {Object} Cleanup statistics
 */
async function performCleanup() {
  if (isRunning) {
    logger.debug('Screenshot cleanup already running, skipping');
    return { skipped: true };
  }

  isRunning = true;
  const startTime = Date.now();
  let totalDeleted = 0;
  let batchCount = 0;

  try {
    const retentionMs = await getRetentionPolicy();
    const cutoffDate = new Date(Date.now() - retentionMs);

    logger.info(`Starting screenshot cleanup (retention: ${retentionMs / 1000 / 60 / 60}h, cutoff: ${cutoffDate.toISOString()})`);

    // Lazily load storage service for file cleanup
    let storageService;
    try { storageService = require('./storageService'); } catch (e) { /* ignore */ }

    // Delete in batches to prevent memory issues with large datasets
    let hasMore = true;
    while (hasMore) {
      // Find screenshots to delete — include file keys for disk/S3 cleanup
      const screenshots = await Screenshot.find({
        $or: [
          { timestamp: { $lt: cutoffDate } },
          { uploadedAt: { $lt: cutoffDate } }
        ],
        autoDeleted: { $ne: true }
      })
        .select('_id deviceId timestamp objectKey thumbnailKey filename')
        .limit(MAX_BATCH_SIZE)
        .lean();

      if (screenshots.length === 0) {
        hasMore = false;
        break;
      }

      // Delete actual files from disk/S3 before removing DB records
      const failedIds = new Set();
      for (const shot of screenshots) {
        try {
          if (storageService) {
            if (shot.objectKey) await storageService.deleteObject(shot.objectKey);
            if (shot.thumbnailKey) await storageService.deleteObject(shot.thumbnailKey);
          }
        } catch (fileErr) {
          logger.warn({ error: fileErr, screenshotId: shot._id }, 'Failed to delete screenshot file');
          failedIds.add(shot._id.toString());
        }
      }

      // Only delete DB records for screenshots whose files were successfully deleted
      const ids = screenshots.map(s => s._id).filter(id => !failedIds.has(id.toString()));
      if (ids.length === 0) continue;
      const result = await Screenshot.deleteMany({ _id: { $in: ids } });
      
      totalDeleted += result.deletedCount;
      batchCount++;

      logger.debug(`Cleanup batch ${batchCount}: deleted ${result.deletedCount} screenshots`);

      // Check if we got less than batch size (no more to process)
      if (screenshots.length < MAX_BATCH_SIZE) {
        hasMore = false;
      }

      // Small delay between batches to prevent overwhelming the database
      if (hasMore) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }

    // ── Orphan file cleanup: delete files on disk with no matching DB record ──
    try {
      const fsP = fs.promises;
      const screenshotsDir = path.resolve(process.cwd(), config.storage.local.screenshotsDir || './screenshots');
      let dirExists = false;
      try { await fsP.access(screenshotsDir); dirExists = true; } catch {}
      if (dirExists) {
        const allFilesRaw = await fsP.readdir(screenshotsDir);
        const allFiles = allFilesRaw.filter(f => f.startsWith('screenshot_'));
        if (allFiles.length > 0) {
          let orphansDeleted = 0;
          for (const file of allFiles) {
            const filePath = path.join(screenshotsDir, file);
            try {
              const stat = await fsP.stat(filePath);
              const ageMs = Date.now() - stat.mtimeMs;
              // Delete files older than retention OR if there are more files than max allowed
              if (ageMs > retentionMs) {
                await fsP.unlink(filePath);
                orphansDeleted++;
              }
            } catch (e) { /* file may have been deleted concurrently */ }
          }
          if (orphansDeleted > 0) {
            logger.info(`Orphan file cleanup: deleted ${orphansDeleted} stale files from disk`);
            totalDeleted += orphansDeleted;
          }

          // Also enforce a hard cap on total files in the directory (prevent unbounded growth)
          const MAX_TOTAL_FILES = MAX_PER_DEVICE * 10; // e.g. 500 files max
          const remainingRaw = await fsP.readdir(screenshotsDir);
          const remaining = remainingRaw.filter(f => f.startsWith('screenshot_'));
          if (remaining.length > MAX_TOTAL_FILES) {
            // Sort by modification time, delete oldest
            const withStats = await Promise.all(remaining.map(async f => {
              try {
                const st = await fsP.stat(path.join(screenshotsDir, f));
                return { name: f, mtime: st.mtimeMs };
              } catch { return { name: f, mtime: 0 }; }
            }));
            const sorted = withStats.sort((a, b) => a.mtime - b.mtime);
            const toDelete = sorted.slice(0, sorted.length - MAX_TOTAL_FILES);
            for (const f of toDelete) {
              try { await fsP.unlink(path.join(screenshotsDir, f.name)); } catch (e) { /* ignore */ }
            }
            if (toDelete.length > 0) {
              logger.info(`File cap cleanup: deleted ${toDelete.length} excess files (cap: ${MAX_TOTAL_FILES})`);
              totalDeleted += toDelete.length;
            }
          }
        }
      }
    } catch (fsErr) {
      logger.warn({ error: fsErr }, 'Orphan file cleanup error');
    }

    // ── Per-device cap: keep only the latest MAX_PER_DEVICE screenshots per device ──
    try {
      const deviceIds = await Screenshot.distinct('deviceId');
      for (const devId of deviceIds) {
        const count = await Screenshot.countDocuments({ deviceId: devId });
        if (count > MAX_PER_DEVICE) {
          // Find the Nth newest screenshot to get the cutoff _id
          const keep = await Screenshot.find({ deviceId: devId })
            .sort({ uploadedAt: -1 })
            .skip(MAX_PER_DEVICE)
            .select('_id objectKey thumbnailKey')
            .lean();
          if (keep.length > 0) {
            // Delete files for excess screenshots
            if (storageService) {
              for (const shot of keep) {
                try {
                  if (shot.objectKey) await storageService.deleteObject(shot.objectKey);
                  if (shot.thumbnailKey) await storageService.deleteObject(shot.thumbnailKey);
                } catch (e) { /* best effort */ }
              }
            }
            const excessIds = keep.map(s => s._id);
            const capResult = await Screenshot.deleteMany({ _id: { $in: excessIds } });
            totalDeleted += capResult.deletedCount;
            logger.debug(`Per-device cap: deleted ${capResult.deletedCount} excess screenshots for device ${devId}`);
          }
        }
      }
    } catch (capErr) {
      logger.warn({ error: capErr }, 'Per-device cap cleanup error');
    }

    const duration = Date.now() - startTime;

    // Log cleanup activity
    if (totalDeleted > 0) {
      await Log.create({
        type: 'system',
        message: `Screenshot cleanup completed: ${totalDeleted} screenshots deleted`,
        details: {
          deletedCount: totalDeleted,
          batches: batchCount,
          durationMs: duration,
          retentionMs,
          cutoffDate: cutoffDate.toISOString()
        }
      });
    }

    logger.info(`Screenshot cleanup completed: ${totalDeleted} deleted in ${batchCount} batches (${duration}ms)`);

    return {
      success: true,
      deleted: totalDeleted,
      batches: batchCount,
      durationMs: duration
    };

  } catch (error) {
    logger.error('Screenshot cleanup error:', error);
    
    await Log.create({
      type: 'error',
      message: 'Screenshot cleanup failed',
      details: {
        error: error.message,
        stack: error.stack
      }
    }).catch(() => {}); // Don't fail if logging fails

    return {
      success: false,
      error: error.message,
      deleted: totalDeleted
    };

  } finally {
    isRunning = false;
  }
}

/**
 * Start the automatic cleanup scheduler
 */
function startScheduler() {
  if (cleanupInterval) {
    logger.warn('Screenshot cleanup scheduler already running');
    return;
  }

  logger.info(`Starting screenshot cleanup scheduler (interval: ${CLEANUP_INTERVAL_MS / 1000 / 60}min)`);

  // Run initial cleanup after a short delay (30 seconds)
  setTimeout(() => {
    performCleanup().catch(err => {
      logger.error('Initial screenshot cleanup failed:', err);
    });
  }, 30000);

  // Schedule periodic cleanup
  cleanupInterval = setInterval(() => {
    performCleanup().catch(err => {
      logger.error('Scheduled screenshot cleanup failed:', err);
    });
  }, CLEANUP_INTERVAL_MS);

  // Ensure cleanup runs on graceful shutdown
  process.on('SIGTERM', stopScheduler);
  process.on('SIGINT', stopScheduler);
}

/**
 * Stop the cleanup scheduler
 */
function stopScheduler() {
  if (cleanupInterval) {
    logger.info('Stopping screenshot cleanup scheduler');
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
}

/**
 * Get cleanup statistics
 * 
 * @returns {Object} Statistics about screenshot storage
 */
async function getStatistics() {
  try {
    const retentionMs = await getRetentionPolicy();
    const cutoffDate = new Date(Date.now() - retentionMs);

    const [total, expired] = await Promise.all([
      Screenshot.countDocuments(),
      Screenshot.countDocuments({ timestamp: { $lt: cutoffDate } })
    ]);

    // Estimate size (average ~50KB per screenshot)
    const estimatedSizeMB = total * 0.05;

    return {
      totalScreenshots: total,
      expiredScreenshots: expired,
      retentionHours: retentionMs / 1000 / 60 / 60,
      estimatedSizeMB: Math.round(estimatedSizeMB * 100) / 100,
      isSchedulerRunning: !!cleanupInterval,
      isCleanupRunning: isRunning
    };

  } catch (error) {
    logger.error('Failed to get screenshot statistics:', error);
    return {
      error: error.message
    };
  }
}

/**
 * Force immediate cleanup (for admin actions)
 * 
 * @returns {Promise<Object>} Cleanup result
 */
async function forceCleanup() {
  logger.info('Forcing immediate screenshot cleanup');
  return performCleanup();
}

module.exports = {
  startScheduler,
  stopScheduler,
  performCleanup,
  forceCleanup,
  getStatistics,
  getRetentionPolicy
};
