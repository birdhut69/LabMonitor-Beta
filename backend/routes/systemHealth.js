/**
 * System Health API Routes
 * Endpoints for hardware health monitoring and at-risk machine detection
 */

const express = require('express');
const router = express.Router();
const { param, query, validationResult } = require('express-validator');
const { authenticate, requireMinRole } = require('../middleware/auth');
const Organization = require('../models/Organization');
const SystemHealth = require('../models/SystemHealth');
const systemHealthService = require('../services/systemHealthService');
const logger = require('../utils/logger');

// All routes require authentication; organization context is optional for single-tenant labs
router.use(authenticate);
// Graceful organization resolution — doesn't block non-enterprise users
router.use(async (req, res, next) => {
  try {
    if (req.user && req.user.organizationId) {
      const org = await Organization.findById(req.user.organizationId).select('_id name settings status').lean();
      req.organization = org || null;
    } else {
      req.organization = null;
    }
    next();
  } catch (err) {
    req.organization = null;
    next();
  }
});

/**
 * GET /api/health/dashboard
 * Get health dashboard summary for the organization
 */
router.get('/dashboard', async (req, res) => {
  try {
    const summary = await systemHealthService.getDashboardSummary(req.organization?._id);

    res.json({
      success: true,
      data: summary
    });
  } catch (error) {
    logger.error('Error fetching health dashboard:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch dashboard' });
  }
});

/**
 * GET /api/health/at-risk
 * Get machines at risk across the organization
 */
router.get('/at-risk', [
  query('severity').optional().isIn(['info', 'warning', 'critical']),
  query('limit').optional().isInt({ min: 1, max: 200 })
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const { severity = 'warning', limit = 50 } = req.query;

    const machines = await systemHealthService.getAtRiskMachines(
      req.organization?._id,
      { minSeverity: severity, limit: parseInt(limit) }
    );

    res.json({
      success: true,
      data: machines,
      count: machines.length
    });
  } catch (error) {
    logger.error('Error fetching at-risk machines:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch at-risk machines' });
  }
});

/**
 * GET /api/health/devices
 * List all device health records
 */
router.get('/devices', [
  query('labId').optional().isMongoId(),
  query('minScore').optional().isInt({ min: 0, max: 100 }),
  query('maxScore').optional().isInt({ min: 0, max: 100 }),
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 100 })
], async (req, res) => {
  try {
    const { labId, minScore, maxScore, page = 1, limit = 50 } = req.query;
    
    const matchQuery = { organizationId: req.organization?._id };

    // Build aggregation pipeline
    const pipeline = [
      { $match: matchQuery },
      {
        $lookup: {
          from: 'devices',
          localField: 'deviceId',
          foreignField: '_id',
          as: 'device'
        }
      },
      { $unwind: '$device' }
    ];

    // Filter by lab if specified
    if (labId) {
      pipeline.push({ $match: { 'device.lab': new (require('mongoose').Types.ObjectId)(labId) } });
    }

    // Filter by health score range
    if (minScore || maxScore) {
      const scoreFilter = {};
      if (minScore) scoreFilter.$gte = parseInt(minScore);
      if (maxScore) scoreFilter.$lte = parseInt(maxScore);
      pipeline.push({ $match: { healthScore: scoreFilter } });
    }

    // Add pagination
    const skip = (parseInt(page) - 1) * parseInt(limit);
    pipeline.push(
      { $sort: { healthScore: 1 } }, // Worst health first
      { $skip: skip },
      { $limit: parseInt(limit) },
      {
        $project: {
          deviceId: '$device.deviceId',
          deviceName: '$device.name',
          labId: '$device.lab',
          isOnline: '$device.isOnline',
          healthScore: 1,
          cpu: 1,
          memory: 1,
          disk: 1,
          riskFlags: 1,
          reportedAt: 1
        }
      }
    );

    const records = await SystemHealth.aggregate(pipeline);
    const total = await SystemHealth.countDocuments(matchQuery);

    res.json({
      success: true,
      data: records,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit))
      }
    });
  } catch (error) {
    logger.error('Error fetching device health records:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch records' });
  }
});

/**
 * GET /api/health/devices/:deviceId
 * Get health details for a specific device
 */
router.get('/devices/:deviceId', [
  param('deviceId').isMongoId()
], async (req, res) => {
  try {
    const health = await SystemHealth.findOne({
      deviceId: req.params.deviceId,
      organizationId: req.organization?._id
    })
      .populate('deviceId', 'name deviceId lab isOnline lastSeen')
      .lean();

    if (!health) {
      return res.status(404).json({ success: false, error: 'Health record not found' });
    }

    res.json({
      success: true,
      data: health
    });
  } catch (error) {
    logger.error('Error fetching device health:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch health' });
  }
});

/**
 * GET /api/health/devices/:deviceId/history
 * Get health history for a device
 */
router.get('/devices/:deviceId/history', [
  param('deviceId').isMongoId(),
  query('days').optional().isInt({ min: 1, max: 90 })
], async (req, res) => {
  try {
    const days = parseInt(req.query.days) || 7;

    const history = await systemHealthService.getDeviceHealthHistory(
      req.params.deviceId,
      days
    );

    res.json({
      success: true,
      data: history
    });
  } catch (error) {
    logger.error('Error fetching health history:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch history' });
  }
});

/**
 * GET /api/health/stats/labs
 * Get health statistics grouped by lab
 */
router.get('/stats/labs', async (req, res) => {
  try {
    const stats = await SystemHealth.aggregate([
      {
        $match: { organizationId: req.organization?._id }
      },
      {
        $lookup: {
          from: 'devices',
          localField: 'deviceId',
          foreignField: '_id',
          as: 'device'
        }
      },
      { $unwind: '$device' },
      {
        $group: {
          _id: '$device.lab',
          totalDevices: { $sum: 1 },
          avgHealthScore: { $avg: '$healthScore' },
          avgCpuUsage: { $avg: '$cpu.usagePercent' },
          avgMemoryUsage: { $avg: '$memory.usagePercent' },
          criticalIssues: {
            $sum: {
              $size: {
                $filter: {
                  input: '$riskFlags',
                  cond: { $eq: ['$$this.severity', 'critical'] }
                }
              }
            }
          },
          warningIssues: {
            $sum: {
              $size: {
                $filter: {
                  input: '$riskFlags',
                  cond: { $eq: ['$$this.severity', 'warning'] }
                }
              }
            }
          }
        }
      },
      {
        $lookup: {
          from: 'labs',
          localField: '_id',
          foreignField: '_id',
          as: 'lab'
        }
      },
      { $unwind: { path: '$lab', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          labId: '$_id',
          labName: { $ifNull: ['$lab.name', 'Unknown'] },
          totalDevices: 1,
          avgHealthScore: { $round: ['$avgHealthScore', 1] },
          avgCpuUsage: { $round: ['$avgCpuUsage', 1] },
          avgMemoryUsage: { $round: ['$avgMemoryUsage', 1] },
          criticalIssues: 1,
          warningIssues: 1
        }
      },
      { $sort: { avgHealthScore: 1 } }
    ]);

    res.json({
      success: true,
      data: stats
    });
  } catch (error) {
    logger.error('Error fetching lab health stats:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch stats' });
  }
});

/**
 * GET /api/health/stats/issues
 * Get breakdown of health issues across organization
 */
router.get('/stats/issues', async (req, res) => {
  try {
    const issues = await SystemHealth.aggregate([
      {
        $match: { organizationId: req.organization?._id }
      },
      { $unwind: '$riskFlags' },
      {
        $group: {
          _id: {
            flag: '$riskFlags.flag',
            severity: '$riskFlags.severity',
            category: '$riskFlags.category'
          },
          count: { $sum: 1 },
          affectedDevices: { $addToSet: '$deviceId' }
        }
      },
      {
        $project: {
          _id: 0,
          flag: '$_id.flag',
          severity: '$_id.severity',
          category: '$_id.category',
          occurrences: '$count',
          affectedDeviceCount: { $size: '$affectedDevices' }
        }
      },
      {
        $sort: {
          severity: -1, // critical first
          occurrences: -1
        }
      }
    ]);

    // Separate by severity
    const grouped = {
      critical: issues.filter(i => i.severity === 'critical'),
      warning: issues.filter(i => i.severity === 'warning'),
      info: issues.filter(i => i.severity === 'info')
    };

    res.json({
      success: true,
      data: {
        all: issues,
        bySeverity: grouped,
        totalCritical: grouped.critical.reduce((acc, i) => acc + i.occurrences, 0),
        totalWarning: grouped.warning.reduce((acc, i) => acc + i.occurrences, 0)
      }
    });
  } catch (error) {
    logger.error('Error fetching health issues:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch issues' });
  }
});

/**
 * POST /api/health/refresh/:deviceId
 * Request fresh health data from a device
 */
router.post('/refresh/:deviceId', [
  requireMinRole('admin'),
  param('deviceId').isMongoId()
], async (req, res) => {
  try {
    const Device = require('../models/Device');
    const device = await Device.findOne({
      _id: req.params.deviceId,
      organizationId: req.organization?._id
    });

    if (!device) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }

    if (!device.isOnline) {
      return res.status(400).json({ success: false, error: 'Device is offline' });
    }

    // Send health refresh command via WebSocket
    const wsServer = require('../websocket-server');
    const sent = await wsServer.sendToDevice(device.deviceId, {
      type: 'health_report_request'
    });

    if (!sent) {
      return res.status(500).json({ success: false, error: 'Failed to send command' });
    }

    res.json({
      success: true,
      message: 'Health refresh requested'
    });
  } catch (error) {
    logger.error('Error requesting health refresh:', error);
    res.status(500).json({ success: false, error: 'Failed to request refresh' });
  }
});

/**
 * GET /api/health/export
 * Export health data as CSV
 */
router.get('/export', [
  requireMinRole('admin'),
  query('format').optional().isIn(['json', 'csv'])
], async (req, res) => {
  try {
    const format = req.query.format || 'json';

    const healthRecords = await SystemHealth.aggregate([
      { $match: { organizationId: req.organization?._id } },
      {
        $lookup: {
          from: 'devices',
          localField: 'deviceId',
          foreignField: '_id',
          as: 'device'
        }
      },
      { $unwind: '$device' },
      {
        $project: {
          deviceId: '$device.deviceId',
          deviceName: '$device.name',
          healthScore: 1,
          cpuModel: '$cpu.model',
          cpuTemp: '$cpu.temperature',
          cpuUsage: '$cpu.usagePercent',
          memoryTotal: '$memory.totalGB',
          memoryUsage: '$memory.usagePercent',
          diskCount: { $size: { $ifNull: ['$disk', []] } },
          issueCount: { $size: { $ifNull: ['$riskFlags', []] } },
          reportedAt: 1
        }
      }
    ]);

    if (format === 'csv') {
      const fields = [
        'deviceId', 'deviceName', 'healthScore', 'cpuModel', 'cpuTemp',
        'cpuUsage', 'memoryTotal', 'memoryUsage', 'diskCount', 'issueCount', 'reportedAt'
      ];

      let csv = fields.join(',') + '\n';
      for (const record of healthRecords) {
        const row = fields.map(f => {
          const val = record[f];
          if (val === null || val === undefined) return '';
          if (typeof val === 'string' && val.includes(',')) return `"${val}"`;
          return val;
        });
        csv += row.join(',') + '\n';
      }

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename=health-report.csv');
      return res.send(csv);
    }

    res.json({
      success: true,
      data: healthRecords,
      exportedAt: new Date()
    });
  } catch (error) {
    logger.error('Error exporting health data:', error);
    res.status(500).json({ success: false, error: 'Failed to export data' });
  }
});

module.exports = router;
