/**
 * Data Retention API Routes
 * Endpoints for managing data retention policies and compliance
 */

const express = require('express');
const router = express.Router();
const { body, param, validationResult } = require('express-validator');
const { authenticate, requireRole } = require('../middleware/auth');
const { requireOrganization } = require('../middleware/organization');
const DataRetentionPolicy = require('../models/DataRetentionPolicy');
const dataRetentionWorker = require('../workers/dataRetentionWorker');
const logger = require('../utils/logger');

// All routes require authentication and organization context
router.use(authenticate);
router.use(requireOrganization);

/**
 * GET /api/retention
 * Get the current data retention policy for the organization
 */
router.get('/', async (req, res) => {
  try {
    const policy = await DataRetentionPolicy.findOne({
      organizationId: req.organization._id
    })
      .populate('createdBy', 'username email')
      .populate('lastModifiedBy', 'username email');

    if (!policy) {
      // Return default policy structure
      return res.json({
        success: true,
        data: null,
        defaults: {
          rules: {
            screenshots: { enabled: true, retentionDays: 7, archiveBeforeDelete: false },
            commandLogs: { enabled: true, retentionDays: 30, archiveBeforeDelete: true },
            auditLogs: { enabled: true, retentionDays: 365, archiveBeforeDelete: true },
            systemLogs: { enabled: true, retentionDays: 30, archiveBeforeDelete: false },
            attendanceRecords: { enabled: true, retentionDays: 365, archiveBeforeDelete: true },
            peripheralLogs: { enabled: true, retentionDays: 90, archiveBeforeDelete: true },
            healthSnapshots: { enabled: true, retentionDays: 30, archiveBeforeDelete: false },
            fileDistributions: { enabled: true, retentionDays: 30, archiveBeforeDelete: false }
          }
        }
      });
    }

    res.json({
      success: true,
      data: policy
    });
  } catch (error) {
    logger.error('Error fetching retention policy:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch policy' });
  }
});

/**
 * POST /api/retention
 * Create or update the data retention policy
 */
router.post('/', [
  requireRole('admin', 'superadmin'),
  body('name').optional().trim(),
  body('rules').optional().isObject(),
  body('schedule').optional().isObject(),
  body('complianceFrameworks').optional().isArray()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    let policy = await DataRetentionPolicy.findOne({
      organizationId: req.organization._id
    });

    if (policy) {
      // Update existing policy
      const updateFields = ['name', 'description', 'rules', 'schedule', 'archiveSettings', 'complianceFrameworks', 'isActive'];
      for (const field of updateFields) {
        if (req.body[field] !== undefined) {
          policy[field] = req.body[field];
        }
      }
      policy.lastModifiedBy = req.user._id;
    } else {
      // Create new policy
      policy = new DataRetentionPolicy({
        ...req.body,
        organizationId: req.organization._id,
        createdBy: req.user._id,
        lastModifiedBy: req.user._id
      });
    }

    await policy.save();

    res.json({
      success: true,
      data: policy
    });
  } catch (error) {
    logger.error('Error saving retention policy:', error);
    res.status(500).json({ success: false, error: 'Failed to save policy' });
  }
});

/**
 * PUT /api/retention/rules
 * Update specific retention rules
 */
router.put('/rules', [
  requireRole('admin', 'superadmin'),
  body('rules').isObject()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const policy = await DataRetentionPolicy.findOneAndUpdate(
      { organizationId: req.organization._id },
      {
        $set: {
          rules: req.body.rules,
          lastModifiedBy: req.user._id
        }
      },
      { new: true, upsert: true }
    );

    res.json({
      success: true,
      data: { rules: policy.rules }
    });
  } catch (error) {
    logger.error('Error updating retention rules:', error);
    res.status(500).json({ success: false, error: 'Failed to update rules' });
  }
});

/**
 * PUT /api/retention/schedule
 * Update retention schedule
 */
router.put('/schedule', [
  requireRole('admin', 'superadmin'),
  body('schedule').isObject(),
  body('schedule.enabled').isBoolean(),
  body('schedule.time').optional().matches(/^([01]\d|2[0-3]):([0-5]\d)$/)
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const policy = await DataRetentionPolicy.findOneAndUpdate(
      { organizationId: req.organization._id },
      {
        $set: {
          schedule: req.body.schedule,
          lastModifiedBy: req.user._id
        }
      },
      { new: true, upsert: true }
    );

    res.json({
      success: true,
      data: { schedule: policy.schedule, nextScheduledRun: policy.nextScheduledRun }
    });
  } catch (error) {
    logger.error('Error updating retention schedule:', error);
    res.status(500).json({ success: false, error: 'Failed to update schedule' });
  }
});

/**
 * PUT /api/retention/archive
 * Configure archive settings
 */
router.put('/archive', [
  requireRole('admin', 'superadmin'),
  body('archiveSettings').isObject(),
  body('archiveSettings.enabled').isBoolean(),
  body('archiveSettings.provider').optional().isIn(['s3', 'azure', 'gcs', 'local'])
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const policy = await DataRetentionPolicy.findOneAndUpdate(
      { organizationId: req.organization._id },
      {
        $set: {
          archiveSettings: req.body.archiveSettings,
          lastModifiedBy: req.user._id
        }
      },
      { new: true, upsert: true }
    );

    // Don't return credentials in response
    const safeSettings = { ...policy.archiveSettings.toObject?.() || policy.archiveSettings };
    if (safeSettings.credentials) {
      safeSettings.credentials = { configured: true };
    }

    res.json({
      success: true,
      data: { archiveSettings: safeSettings }
    });
  } catch (error) {
    logger.error('Error updating archive settings:', error);
    res.status(500).json({ success: false, error: 'Failed to update archive settings' });
  }
});

/**
 * POST /api/retention/execute
 * Manually trigger retention policy execution
 */
router.post('/execute', [
  requireRole('admin', 'superadmin')
], async (req, res) => {
  try {
    const result = await dataRetentionWorker.triggerManualExecution(
      req.organization._id,
      req.user._id
    );

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    logger.error('Error triggering retention:', error);
    res.status(500).json({ success: false, error: 'Failed to trigger data retention' });
  }
});

/**
 * GET /api/retention/preview
 * Preview what would be deleted by current policy
 */
router.get('/preview', async (req, res) => {
  try {
    const policy = await DataRetentionPolicy.findOne({
      organizationId: req.organization._id
    });

    if (!policy) {
      return res.status(404).json({
        success: false,
        error: 'No retention policy configured'
      });
    }

    const preview = await dataRetentionWorker.previewDeletion(policy._id);

    res.json({
      success: true,
      data: preview
    });
  } catch (error) {
    logger.error('Error generating preview:', error);
    res.status(500).json({ success: false, error: 'Failed to generate preview' });
  }
});

/**
 * GET /api/retention/stats
 * Get data statistics for the organization
 */
router.get('/stats', async (req, res) => {
  try {
    const stats = await dataRetentionWorker.getRetentionStats(req.organization._id);

    res.json({
      success: true,
      data: stats
    });
  } catch (error) {
    logger.error('Error fetching retention stats:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch stats' });
  }
});

/**
 * GET /api/retention/history
 * Get retention execution history
 */
router.get('/history', async (req, res) => {
  try {
    const policy = await DataRetentionPolicy.findOne({
      organizationId: req.organization._id
    }).select('lastExecution name');

    if (!policy) {
      return res.json({
        success: true,
        data: { executions: [] }
      });
    }

    // Get execution logs
    const Log = require('../models/Log');
    const executionLogs = await Log.find({
      organizationId: req.organization._id,
      type: 'data_retention'
    })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    res.json({
      success: true,
      data: {
        lastExecution: policy.lastExecution,
        executionHistory: executionLogs
      }
    });
  } catch (error) {
    logger.error('Error fetching retention history:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch history' });
  }
});

/**
 * POST /api/retention/compliance
 * Update compliance framework tags
 */
router.post('/compliance', [
  requireRole('admin', 'superadmin'),
  body('complianceFrameworks').isArray()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const validFrameworks = ['GDPR', 'HIPAA', 'FERPA', 'SOC2', 'ISO27001', 'PCI-DSS', 'CCPA'];
    const frameworks = req.body.complianceFrameworks.filter(f => validFrameworks.includes(f));

    const policy = await DataRetentionPolicy.findOneAndUpdate(
      { organizationId: req.organization._id },
      {
        $set: {
          complianceFrameworks: frameworks,
          lastModifiedBy: req.user._id
        }
      },
      { new: true, upsert: true }
    );

    res.json({
      success: true,
      data: { complianceFrameworks: policy.complianceFrameworks }
    });
  } catch (error) {
    logger.error('Error updating compliance frameworks:', error);
    res.status(500).json({ success: false, error: 'Failed to update compliance' });
  }
});

/**
 * DELETE /api/retention
 * Delete retention policy (revert to defaults)
 */
router.delete('/', [
  requireRole('superadmin')
], async (req, res) => {
  try {
    await DataRetentionPolicy.deleteOne({
      organizationId: req.organization._id
    });

    res.json({
      success: true,
      message: 'Retention policy deleted, reverted to system defaults'
    });
  } catch (error) {
    logger.error('Error deleting retention policy:', error);
    res.status(500).json({ success: false, error: 'Failed to delete policy' });
  }
});

module.exports = router;
