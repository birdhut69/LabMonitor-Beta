/**
 * File Distribution API Routes
 *
 * Endpoints:
 *   GET    /api/distributions              — List distributions
 *   GET    /api/distributions/:id          — Get distribution detail
 *   POST   /api/distributions              — Upload + create distribution
 *   POST   /api/distributions/:id/execute  — Manually execute a pending dist
 *   POST   /api/distributions/:id/cancel   — Cancel
 *   POST   /api/distributions/:id/retry    — Retry failed devices
 *   GET    /api/distributions/:id/devices  — Per-device status
 *   DELETE /api/distributions/:id          — Delete (completed/cancelled only)
 *   GET    /api/distributions/download/:id — Agent file download
 *   POST   /api/distributions/webhook/ack  — Agent acknowledgement
 */

const express = require('express');
const router = express.Router();
const { body, param, query, validationResult } = require('express-validator');
const { authenticate, requireRole, deviceAuth } = require('../middleware/auth');
const FileDistribution = require('../models/FileDistribution');
const fileDistributionService = require('../services/fileDistributionService');
const logger = require('../utils/logger');
const multer = require('multer');
const path = require('path');
const os = require('os');
const fs = require('fs');
const fsPromises = require('fs').promises;
const crypto = require('crypto');

// ── Multer configuration ────────────────────────────────────────────────────
// SECURITY: Block dangerous executable file types
const BLOCKED_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.pif', '.hta',
  '.cpl', '.inf', '.reg', '.ws', '.wsf', '.wsh', '.vbs', '.vbe',
  '.jse', '.ps1', '.psm1', '.psd1'
]);

function safeFileFilter(_req, file, cb) {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (BLOCKED_EXTENSIONS.has(ext)) {
    return cb(new Error(`File type ${ext} is not allowed for security reasons`), false);
  }
  cb(null, true);
}

const uploadStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, os.tmpdir()),
  filename: (_req, file, cb) => {
    const safe = (file.originalname || 'upload').replace(/[/\\\0]/g, '_');
    cb(null, `dist-${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safe}`);
  }
});

const upload = multer({
  storage: uploadStorage,
  limits: { fileSize: parseInt(process.env.MAX_DISTRIBUTION_FILE_SIZE, 10) || 500 * 1024 * 1024 },
  fileFilter: safeFileFilter
});

// ════════════════════════════════════════════════════════════════════════════
// PUBLIC (token-secured): Agent file download
// ════════════════════════════════════════════════════════════════════════════

/**
 * GET /api/distributions/download/:id
 * Agents download the distributed file — requires device token authentication.
 */
router.get('/download/:id', deviceAuth, [
  param('id').isMongoId()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, error: 'Invalid distribution ID' });
  }

  try {
    const dist = await FileDistribution.findById(req.params.id).select('file status').lean();
    if (!dist) {
      return res.status(404).json({ success: false, error: 'Distribution not found' });
    }

    if (['cancelled'].includes(dist.status)) {
      return res.status(410).json({ success: false, error: 'Distribution cancelled' });
    }

    if (!dist.file || !dist.file.storedPath) {
      return res.status(404).json({ success: false, error: 'No file attached to distribution' });
    }

    if (!fs.existsSync(dist.file.storedPath)) {
      return res.status(404).json({ success: false, error: 'File not found on server' });
    }

    res.download(dist.file.storedPath, dist.file.originalName);
  } catch (error) {
    logger.error('Download endpoint error:', error.message);
    if (!res.headersSent) res.status(500).json({ success: false, error: 'Download failed' });
  }
});

// ════════════════════════════════════════════════════════════════════════════
// WEBHOOK: Agent acknowledgement (HTTP fallback)
// ════════════════════════════════════════════════════════════════════════════

router.post('/webhook/ack', [
  body('distributionId').isMongoId(),
  body('deviceId').notEmpty(),
  body('success').isBoolean(),
  body('error').optional({ nullable: true }).isString()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const { distributionId, deviceId, success, error } = req.body;
    await fileDistributionService.handleDeviceAck(distributionId, deviceId, success, error);
    res.json({ success: true, message: 'Acknowledged' });
  } catch (error) {
    logger.error('Ack error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to process ack' });
  }
});

// ════════════════════════════════════════════════════════════════════════════
// AUTHENTICATED routes (teacher/admin/assistant)
// ════════════════════════════════════════════════════════════════════════════
router.use(authenticate);

/**
 * GET /api/distributions
 */
router.get('/', [
  query('status').optional().isIn(['pending', 'in_progress', 'completed', 'failed', 'cancelled', 'completed_with_errors']),
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 100 })
], async (req, res) => {
  try {
    const { status, page = 1, limit = 20 } = req.query;
    const qf = {};
    if (req.user && req.user.organizationId) qf.organizationId = req.user.organizationId;
    if (status) qf.status = status;

    const skip = (parseInt(page) - 1) * parseInt(limit);
    const [distributions, total] = await Promise.all([
      FileDistribution.find(qf)
        .populate('createdBy', 'username email')
        .select('-file.storedPath')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .lean(),
      FileDistribution.countDocuments(qf)
    ]);

    res.json({
      success: true,
      data: distributions,
      pagination: { page: parseInt(page), limit: parseInt(limit), total, pages: Math.ceil(total / parseInt(limit)) }
    });
  } catch (error) {
    logger.error('List distributions error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to fetch distributions' });
  }
});

/**
 * GET /api/distributions/stats/summary
 */
router.get('/stats/summary', async (req, res) => {
  try {
    const qf = {};
    if (req.user && req.user.organizationId) qf.organizationId = req.user.organizationId;

    const stats = await FileDistribution.aggregate([
      { $match: qf },
      { $group: { _id: '$status', count: { $sum: 1 }, totalSize: { $sum: '$file.sizeBytes' } } }
    ]);

    const recent = await FileDistribution.find(qf)
      .select('title status progress createdAt completedAt file.originalName file.sizeBytes')
      .sort({ createdAt: -1 }).limit(5).lean();

    res.json({
      success: true,
      data: {
        byStatus: stats.reduce((acc, s) => ({ ...acc, [s._id]: { count: s.count, totalSize: s.totalSize } }), {}),
        recent
      }
    });
  } catch (error) {
    logger.error('Stats error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to fetch stats' });
  }
});

/**
 * GET /api/distributions/:id
 */
router.get('/:id', [param('id').isMongoId()], async (req, res) => {
  try {
    const dist = await fileDistributionService.getDistributionStatus(req.params.id);
    if (!dist) return res.status(404).json({ success: false, error: 'Not found' });
    res.json({ success: true, data: dist });
  } catch (error) {
    logger.error('Get distribution error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to fetch distribution' });
  }
});

/**
 * POST /api/distributions — Create + upload
 */
router.post('/', [
  requireRole('admin', 'teacher', 'assistant'),
  upload.single('file'),
  body('title').notEmpty().trim().isLength({ max: 200 }),
  body('targetType').isIn(['all', 'labs', 'devices']),
  body('destinationPath').optional().trim()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    // Clean up temp file
    if (req.file && req.file.path) fsPromises.unlink(req.file.path).catch(() => {});
    return res.status(400).json({ success: false, errors: errors.array() });
  }
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'No file uploaded' });
  }

  try {
    const { title, description, targetType, labIds, deviceIds, destinationPath, overwriteExisting, executeAfterTransfer, executeArgs, schedulingType, scheduledTime } = req.body;

    const targetConfig = { type: targetType };
    if (targetType === 'labs' && labIds) {
      try { targetConfig.labIds = JSON.parse(labIds); } catch (_) { targetConfig.labIds = labIds.split(',').map(s => s.trim()); }
    } else if (targetType === 'devices' && deviceIds) {
      try { targetConfig.deviceIds = JSON.parse(deviceIds); } catch (_) { targetConfig.deviceIds = deviceIds.split(',').map(s => s.trim()); }
    }

    const destinationConfig = {
      destinationPath: destinationPath || '{DOWNLOADS}',
      overwriteExisting: overwriteExisting === 'true' || overwriteExisting === true,
      createDirectory: true,
      executeAfterTransfer: executeAfterTransfer === 'true' || executeAfterTransfer === true,
      executeArgs: executeArgs ? (typeof executeArgs === 'string' ? JSON.parse(executeArgs) : executeArgs) : []
    };

    const schedulingConfig = { type: schedulingType || 'immediate' };
    if (schedulingType === 'scheduled' && scheduledTime) {
      schedulingConfig.scheduledTime = new Date(scheduledTime);
    }

    const distribution = await fileDistributionService.createDistribution({
      organizationId: req.user.organizationId || null,
      title,
      description,
      filePath: req.file.path,
      fileName: req.file.originalname,
      mimeType: req.file.mimetype,
      fileSize: req.file.size,
      targetConfig,
      destinationConfig,
      schedulingConfig
    }, req.user._id);

    // Re-fetch to get the latest state (service may have started execution)
    const fresh = await FileDistribution.findById(distribution._id)
      .select('status progress').lean();

    res.status(201).json({
      success: true,
      message: fresh && fresh.status === 'in_progress'
        ? `Distribution created and sending to online devices`
        : `Distribution created`,
      data: {
        id: distribution._id,
        title: distribution.title,
        status: (fresh && fresh.status) || distribution.status,
        progress: (fresh && fresh.progress) || distribution.progress
      }
    });
  } catch (error) {
    // Clean up temp file on error
    if (req.file && req.file.path) fsPromises.unlink(req.file.path).catch(() => {});
    logger.error('Create distribution error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to create distribution' });
  }
});

/**
 * POST /api/distributions/:id/execute
 */
router.post('/:id/execute', [requireRole('admin', 'teacher', 'assistant'), param('id').isMongoId()], async (req, res) => {
  try {
    const dist = await FileDistribution.findById(req.params.id);
    if (!dist) return res.status(404).json({ success: false, error: 'Not found' });
    if (!['pending', 'in_progress'].includes(dist.status)) {
      return res.status(400).json({ success: false, error: `Cannot execute with status: ${dist.status}` });
    }

    // Reset stale in_progress devices (stuck from prior failed attempts) before executing
    await fileDistributionService.resetStaleInProgress(dist._id);

    dist.status = 'in_progress';
    dist.startedAt = dist.startedAt || new Date();
    await dist.save();

    const result = await fileDistributionService.executeDistribution(dist._id);
    const updatedDist = await FileDistribution.findById(req.params.id).select('status progress').lean();
    res.json({
      success: true,
      message: result && result.sent > 0
        ? `Sending to ${result.sent} online device(s). ${result.offline} device(s) are offline and will receive on next retry.`
        : result && result.offline > 0
          ? `No devices are currently online (${result.offline} offline). Distribution saved — retry when devices come online.`
          : 'Distribution execution started',
      data: { status: updatedDist ? updatedDist.status : dist.status, progress: updatedDist ? updatedDist.progress : dist.progress, delivery: result }
    });
  } catch (error) {
    logger.error('Execute distribution error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to execute' });
  }
});

/**
 * POST /api/distributions/:id/cancel
 */
router.post('/:id/cancel', [requireRole('admin', 'teacher', 'assistant'), param('id').isMongoId()], async (req, res) => {
  try {
    const dist = await fileDistributionService.cancelDistribution(req.params.id, req.user._id);
    res.json({ success: true, message: 'Cancelled', data: { status: dist.status } });
  } catch (error) {
    logger.error('Cancel distribution error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to cancel' });
  }
});

/**
 * POST /api/distributions/:id/retry
 */
router.post('/:id/retry', [requireRole('admin', 'teacher', 'assistant'), param('id').isMongoId()], async (req, res) => {
  try {
    const dist = await fileDistributionService.retryFailed(req.params.id);
    res.json({ success: true, message: 'Retry initiated', data: { status: dist.status, progress: dist.progress } });
  } catch (error) {
    logger.error('Retry distribution error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to retry' });
  }
});

/**
 * POST /api/distributions/:id/resend
 * Resend to devices still pending (were offline during prior attempts).
 * Also auto-resets stale in_progress devices (>2 min) back to pending first.
 */
router.post('/:id/resend', [requireRole('admin', 'teacher', 'assistant'), param('id').isMongoId()], async (req, res) => {
  try {
    const dist = await fileDistributionService.resendPending(req.params.id);
    res.json({
      success: true,
      message: 'Resending to pending devices',
      data: { status: dist.status, progress: dist.progress }
    });
  } catch (error) {
    logger.error('Resend distribution error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to resend' });
  }
});

/**
 * POST /api/distributions/:id/reset-stale
 * Reset devices stuck in 'in_progress' for >2 min back to 'pending'.
 * Useful for recovering from failed execution attempts.
 */
router.post('/:id/reset-stale', [requireRole('admin', 'teacher', 'assistant'), param('id').isMongoId()], async (req, res) => {
  try {
    const { resetCount } = await fileDistributionService.resetStaleInProgress(req.params.id);
    if (resetCount === 0) {
      return res.json({ success: true, message: 'No stale devices to reset' });
    }
    const dist = await FileDistribution.findById(req.params.id).select('progress status').lean();
    res.json({
      success: true,
      message: `Reset ${resetCount} stuck device${resetCount !== 1 ? 's' : ''} to pending`,
      data: { resetCount, progress: dist?.progress, status: dist?.status }
    });
  } catch (error) {
    logger.error('Reset stale error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to reset stale devices' });
  }
});

/**
 * GET /api/distributions/:id/devices
 */
router.get('/:id/devices', [param('id').isMongoId()], async (req, res) => {
  try {
    const dist = await FileDistribution.findById(req.params.id)
      .select('title progress deviceStatuses')
      .populate('deviceStatuses.deviceId', 'name deviceId lab isOnline')
      .lean();
    if (!dist) return res.status(404).json({ success: false, error: 'Not found' });

    let statuses = dist.deviceStatuses || [];
    if (req.query.status) statuses = statuses.filter(ds => ds.status === req.query.status);

    res.json({ success: true, data: { distributionId: dist._id, title: dist.title, progress: dist.progress, deviceStatuses: statuses } });
  } catch (error) {
    logger.error('Device statuses error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to fetch device statuses' });
  }
});

/**
 * DELETE /api/distributions/:id
 */
router.delete('/:id', [requireRole('admin', 'teacher', 'assistant'), param('id').isMongoId()], async (req, res) => {
  try {
    const dist = await FileDistribution.findById(req.params.id);
    if (!dist) return res.status(404).json({ success: false, error: 'Not found' });
    if (['in_progress', 'pending'].includes(dist.status)) {
      return res.status(400).json({ success: false, error: 'Cancel first before deleting' });
    }
    await fileDistributionService.deleteFile(dist.file.storedPath);
    await dist.deleteOne();
    res.json({ success: true, message: 'Deleted' });
  } catch (error) {
    logger.error('Delete distribution error:', error.message);
    res.status(500).json({ success: false, error: 'Failed to delete' });
  }
});

module.exports = router;
