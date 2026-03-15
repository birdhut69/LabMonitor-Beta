/**
 * File Distribution Service
 *
 * Manages file storage, distribution execution (via CommandService),
 * device acknowledgements, and cleanup.
 *
 * Uses the same proven pattern as Practicals (sessions.js):
 *   CommandService.sendCommand → WebSocket → Agent → axios download
 */

const FileDistribution = require('../models/FileDistribution');
const Device = require('../models/Device');
const Log = require('../models/Log');
const CommandService = require('./CommandService');
const logger = require('../utils/logger');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const fsP = require('fs').promises;

// ── Service class ───────────────────────────────────────────────────────────

class FileDistributionService {
  constructor() {
    this.uploadDir = path.resolve(process.env.FILE_UPLOAD_DIR || './uploads/distributions');
    this.maxFileSize = parseInt(process.env.MAX_DISTRIBUTION_FILE_SIZE, 10) || 500 * 1024 * 1024;
  }

  // ── File helpers ────────────────────────────────────────────────────────

  /**
   * Save a file from multer temp path into the permanent upload directory.
   * Computes SHA-256 checksum from the file on disk.
   * Returns { storedPath, checksum, sizeBytes }.
   */
  async saveFile(tempPath, originalName) {
    // Ensure upload directory exists
    await fsP.mkdir(this.uploadDir, { recursive: true });

    const uniqueName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}-${originalName.replace(/[/\\\0]/g, '_')}`;
    const destPath = path.join(this.uploadDir, uniqueName);

    // Compute checksum while reading from temp path
    const checksum = await new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(tempPath);
      stream.on('data', chunk => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });

    // Move file — try rename first, fall back to copy+unlink (cross-device)
    try {
      await fsP.rename(tempPath, destPath);
    } catch (err) {
      if (err.code === 'EXDEV') {
        await fsP.copyFile(tempPath, destPath);
        await fsP.unlink(tempPath).catch(() => {});
      } else {
        throw err;
      }
    }

    const stat = await fsP.stat(destPath);
    return { storedPath: destPath, checksum, sizeBytes: stat.size };
  }

  /**
   * Delete a stored file (best-effort).
   */
  async deleteFile(storedPath) {
    if (!storedPath) return;
    try {
      await fsP.unlink(storedPath);
    } catch (err) {
      if (err.code !== 'ENOENT') logger.warn(`Failed to delete file: ${storedPath}`, err.message);
    }
  }

  // ── CRUD ────────────────────────────────────────────────────────────────

  /**
   * Create a new file distribution.
   *
   * @param {Object} data — { organizationId, title, description, filePath,
   *   fileName, mimeType, fileSize, targetConfig, destinationConfig, schedulingConfig }
   * @param {string|ObjectId} userId — creator
   * @returns {Document} saved FileDistribution
   */
  async createDistribution(data, userId) {
    const {
      organizationId,
      title,
      description,
      filePath,       // multer temp path on disk
      fileName,
      mimeType,
      fileSize,
      targetConfig,
      destinationConfig,
      schedulingConfig
    } = data;

    // 1) Save file to permanent storage and compute checksum
    const { storedPath, checksum, sizeBytes } = await this.saveFile(filePath, fileName);

    // 2) Resolve target device _id list
    const targetDevices = await this.resolveTargetDevices(organizationId, targetConfig);

    // 3) Build document
    const distribution = new FileDistribution({
      organizationId: organizationId || undefined,
      title,
      description,
      file: {
        originalName: fileName,
        storedPath,
        mimeType,
        sizeBytes: sizeBytes || fileSize,
        checksum,
        checksumAlgorithm: 'sha256'
      },
      targetConfig,
      destinationConfig,
      schedulingConfig,
      createdBy: userId
    });

    // 4) Initialize per-device statuses
    distribution.initializeDevices(targetDevices);

    // 5) If immediate, mark in_progress right away
    if (schedulingConfig && schedulingConfig.type === 'immediate') {
      distribution.status = 'in_progress';
      distribution.startedAt = new Date();
    }

    await distribution.save();

    // 6) Log
    try {
      await Log.create({
        type: 'file_distribution',
        message: `File distribution created: ${title}`,
        details: {
          distributionId: distribution._id,
          fileName,
          targetDeviceCount: targetDevices.length,
          schedulingType: schedulingConfig && schedulingConfig.type
        },
        organizationId: organizationId || undefined
      });
    } catch (logErr) {
      logger.warn('Failed to create log entry:', logErr.message);
    }

    // 7) Fire-and-forget execution for immediate distributions
    if (schedulingConfig && schedulingConfig.type === 'immediate') {
      this.executeDistribution(distribution._id).catch(err => {
        logger.error(`Distribution ${distribution._id} execution failed:`, err);
      });
    }

    return distribution;
  }

  // ── Target resolution ──────────────────────────────────────────────────

  /**
   * Resolve a targetConfig to an array of Device _id values.
   * Works with or without an organizationId.
   */
  async resolveTargetDevices(organizationId, targetConfig) {
    const baseQuery = { isOnline: true };
    if (organizationId) baseQuery.organizationId = organizationId;

    let devices = [];

    switch (targetConfig.type) {
      case 'all':
        devices = await Device.find(baseQuery).select('_id').lean();
        break;

      case 'labs':
        if (targetConfig.labIds && targetConfig.labIds.length) {
          devices = await Device.find({
            ...baseQuery,
            lab: { $in: targetConfig.labIds }     // Device.lab is a String field
          }).select('_id').lean();
        }
        break;

      case 'devices':
        if (targetConfig.deviceIds && targetConfig.deviceIds.length) {
          devices = await Device.find({
            ...baseQuery,
            _id: { $in: targetConfig.deviceIds }
          }).select('_id').lean();
        }
        break;

      default:
        logger.warn(`Unknown target type: ${targetConfig.type}`);
    }

    return devices.map(d => d._id);
  }

  // ── Execution ──────────────────────────────────────────────────────────

  /**
   * Execute distribution — send `distribute_file` command to each online
   * target device via CommandService.sendCommand (same pattern as Practicals).
   */
  async executeDistribution(distributionId) {
    const dist = await FileDistribution.findById(distributionId);
    if (!dist) {
      logger.error(`Distribution not found: ${distributionId}`);
      return;
    }

    logger.info(`Executing distribution: ${dist.title} (${dist._id})`);

    // Only consider pending devices
    const pendingEntries = dist.deviceStatuses.filter(ds => ds.status === 'pending');
    if (!pendingEntries.length) {
      logger.info('No pending devices for distribution');
      return;
    }

    const pendingDeviceIds = pendingEntries.map(ds => ds.deviceId);

    // Find which are online
    const onlineDevices = await Device.find({
      _id: { $in: pendingDeviceIds },
      isOnline: true
    }).select('_id').lean();

    const onlineSet = new Set(onlineDevices.map(d => d._id.toString()));

    let sentCount = 0;
    let offlineCount = 0;
    const BATCH_SIZE = 20;

    // Simple relative download URL — just like Practicals uses `/api/sessions/:id/file`
    const fileUrl = `/api/distributions/download/${dist._id}`;

    // Process in batches (same pattern as sessions.js)
    const pendingOnline = pendingEntries.filter(ds => onlineSet.has(ds.deviceId.toString()));
    const pendingOffline = pendingEntries.filter(ds => !onlineSet.has(ds.deviceId.toString()));
    offlineCount = pendingOffline.length;

    for (let i = 0; i < pendingOnline.length; i += BATCH_SIZE) {
      const batch = pendingOnline.slice(i, i + BATCH_SIZE);
      const results = await Promise.allSettled(batch.map(async (ds) => {
        const deviceId = ds.deviceId;
        await dist.updateDeviceStatus(deviceId, 'in_progress');

        await CommandService.sendCommand(deviceId, 'distribute_file', {
          distributionId: dist._id.toString(),
          fileUrl,
          fileName: dist.file.originalName,
          fileSize: dist.file.sizeBytes,
          checksum: dist.file.checksum,
          checksumAlgorithm: dist.file.checksumAlgorithm || 'sha256',
          destination: {
            path: dist.destinationConfig.destinationPath,
            overwrite: dist.destinationConfig.overwriteExisting,
            createDirectory: dist.destinationConfig.createDirectory,
            execute: dist.destinationConfig.executeAfterTransfer,
            executeArgs: dist.destinationConfig.executeArgs || []
          }
        });

        sentCount++;
      }));

      for (const r of results) {
        if (r.status === 'rejected') {
          logger.error('distribute_file send failed:', r.reason);
        }
      }
    }

    logger.info(`Distribution ${dist._id}: sent to ${sentCount} online devices, ${offlineCount} offline (will retry later)`);

    // If zero devices were online, update status so user can see
    if (sentCount === 0 && offlineCount > 0) {
      dist.status = 'pending';
      await dist.save();
      logger.warn(`Distribution ${dist._id}: No online devices. Status reverted to pending.`);
    }

    return { sent: sentCount, offline: offlineCount, total: pendingEntries.length };
  }

  // ── Device acknowledgement ─────────────────────────────────────────────

  /**
   * Called when the agent posts back an ack (via /webhook/ack or WebSocket).
   */
  async handleDeviceAck(distributionId, deviceId, success, error) {
    const dist = await FileDistribution.findById(distributionId);
    if (!dist) return;

    // deviceId might be the agent string id — resolve to MongoDB _id
    let mongoDeviceId = deviceId;
    if (typeof deviceId === 'string' && !deviceId.match(/^[0-9a-f]{24}$/i)) {
      const dev = await Device.findOne({ deviceId }).select('_id').lean();
      if (dev) mongoDeviceId = dev._id;
    }

    const status = success ? 'completed' : 'failed';
    await dist.updateDeviceStatus(mongoDeviceId, status, error || null);

    logger.info(`Distribution ${distributionId} — device ${deviceId}: ${status}`);
  }

  // ── Cancel / Retry ────────────────────────────────────────────────────

  async cancelDistribution(distributionId, userId) {
    const dist = await FileDistribution.findById(distributionId);
    if (!dist) throw new Error('Distribution not found');
    if (['completed', 'cancelled'].includes(dist.status)) {
      throw new Error('Cannot cancel completed or already cancelled distribution');
    }

    dist.status = 'cancelled';
    dist.completedAt = new Date();
    await dist.save();

    try {
      await Log.create({
        type: 'file_distribution',
        message: `Distribution cancelled: ${dist.title}`,
        details: { distributionId, cancelledBy: userId },
        organizationId: dist.organizationId || undefined
      });
    } catch (_) { /* ignore log errors */ }

    return dist;
  }

  async retryFailed(distributionId) {
    const dist = await FileDistribution.findById(distributionId);
    if (!dist) throw new Error('Distribution not found');

    let retryCount = 0;
    for (const ds of dist.deviceStatuses) {
      if (ds.status === 'failed' && ds.retryCount < 3) {
        ds.status = 'pending';
        ds.error = null;
        ds.retryCount += 1;
        retryCount++;
      }
    }
    if (retryCount === 0) throw new Error('No devices to retry');

    dist.status = 'in_progress';
    dist.progress.pending = dist.deviceStatuses.filter(ds => ds.status === 'pending').length;
    dist.progress.failed  = dist.deviceStatuses.filter(ds => ds.status === 'failed').length;
    await dist.save();

    this.executeDistribution(distributionId).catch(err => {
      logger.error(`Retry distribution ${distributionId} failed:`, err);
    });

    return dist;
  }

  /**
   * Reset devices stuck in 'in_progress' back to 'pending'.
   * Targets devices whose startedAt is older than staleThresholdMs (default: 2 min)
   * or have no startedAt at all (broken execution from routing bug era).
   */
  async resetStaleInProgress(distributionId, staleThresholdMs = 120000) {
    const dist = await FileDistribution.findById(distributionId);
    if (!dist) throw new Error('Distribution not found');

    const cutoff = new Date(Date.now() - staleThresholdMs);
    let resetCount = 0;

    for (const ds of dist.deviceStatuses) {
      if (ds.status === 'in_progress' && (!ds.startedAt || ds.startedAt < cutoff)) {
        ds.status = 'pending';
        ds.startedAt = undefined;
        ds.completedAt = undefined;
        ds.error = null;
        resetCount++;
      }
    }

    if (resetCount > 0) {
      // Recalculate all progress counters from truth (deviceStatuses array)
      dist.progress.pending   = dist.deviceStatuses.filter(ds => ds.status === 'pending').length;
      dist.progress.completed = dist.deviceStatuses.filter(ds => ds.status === 'completed').length;
      dist.progress.failed    = dist.deviceStatuses.filter(ds => ds.status === 'failed').length;
      await dist.save();
      logger.info(`Distribution ${distributionId}: reset ${resetCount} stale in_progress devices to pending`);
    }

    return { resetCount };
  }

  /**
   * Resend distribution to devices still in 'pending' status (were offline).
   * Also automatically resets stale 'in_progress' devices (>2 min) back to 'pending'
   * before re-executing, to recover from broken prior execution attempts.
   */
  async resendPending(distributionId) {
    // First, reset any stale in_progress devices so they become eligible
    await this.resetStaleInProgress(distributionId);

    const dist = await FileDistribution.findById(distributionId);
    if (!dist) throw new Error('Distribution not found');

    const pendingCount = dist.deviceStatuses.filter(ds => ds.status === 'pending').length;
    if (pendingCount === 0) throw new Error('No pending devices to resend to');

    dist.status = 'in_progress';
    await dist.save();

    this.executeDistribution(distributionId).catch(err => {
      logger.error(`Resend distribution ${distributionId} failed:`, err);
    });

    return dist;
  }

  // ── Query helpers ──────────────────────────────────────────────────────

  async getDistributionStatus(distributionId) {
    const dist = await FileDistribution.findById(distributionId)
      .populate('createdBy', 'username email')
      .populate('deviceStatuses.deviceId', 'name deviceId lab')
      .lean();

    if (!dist) return null;

    return {
      ...dist,
      progressPercent: dist.progress.total > 0
        ? Math.round((dist.progress.completed / dist.progress.total) * 100)
        : 0
    };
  }
}

// ── Exports ─────────────────────────────────────────────────────────────────

const service = new FileDistributionService();

module.exports = service;
