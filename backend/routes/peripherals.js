/**
 * Peripheral Audit API Routes
 * Endpoints for USB/peripheral device monitoring and policy enforcement
 */

const express = require('express');
const router = express.Router();
const { body, param, query, validationResult } = require('express-validator');
const { authenticate, requireMinRole } = require('../middleware/auth');
const { requireOrganization } = require('../middleware/organization');
const PeripheralAuditLog = require('../models/PeripheralAuditLog');
const logger = require('../utils/logger');

// All routes require authentication and organization context
router.use(authenticate);
router.use(requireOrganization);

/**
 * GET /api/peripherals/audit
 * List peripheral audit logs with filtering
 */
router.get('/audit', [
  query('deviceId').optional().isMongoId(),
  query('eventType').optional().isIn(['connected', 'disconnected', 'blocked', 'allowed', 'policy_violation']),
  query('deviceClass').optional().isIn(['storage', 'hid', 'audio', 'video', 'printer', 'network', 'other']),
  query('startDate').optional().isISO8601(),
  query('endDate').optional().isISO8601(),
  query('examModeOnly').optional().isBoolean(),
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 200 })
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const {
      deviceId,
      eventType,
      deviceClass,
      startDate,
      endDate,
      examModeOnly,
      page = 1,
      limit = 50
    } = req.query;

    const queryFilter = { organizationId: req.organization._id };

    if (deviceId) queryFilter.deviceId = deviceId;
    if (eventType) queryFilter.eventType = eventType;
    if (deviceClass) queryFilter['peripheral.deviceClass'] = deviceClass;
    if (examModeOnly === 'true') queryFilter.examModeActive = true;

    if (startDate || endDate) {
      queryFilter.timestamp = {};
      if (startDate) queryFilter.timestamp.$gte = new Date(startDate);
      if (endDate) queryFilter.timestamp.$lte = new Date(endDate);
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const [logs, total] = await Promise.all([
      PeripheralAuditLog.find(queryFilter)
        .populate('deviceId', 'name deviceId lab')
        .sort({ timestamp: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .lean(),
      PeripheralAuditLog.countDocuments(queryFilter)
    ]);

    res.json({
      success: true,
      data: logs,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit))
      }
    });
  } catch (error) {
    logger.error('Error fetching peripheral logs:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch logs' });
  }
});

/**
 * GET /api/peripherals/violations
 * Get exam mode violations
 */
router.get('/violations', [
  query('startDate').optional().isISO8601(),
  query('endDate').optional().isISO8601(),
  query('limit').optional().isInt({ min: 1, max: 200 })
], async (req, res) => {
  try {
    const { startDate, endDate, limit = 100 } = req.query;

    const dateRange = {};
    if (startDate) dateRange.$gte = new Date(startDate);
    if (endDate) dateRange.$lte = new Date(endDate);

    const violations = await PeripheralAuditLog.getExamModeViolations(
      req.organization._id,
      Object.keys(dateRange).length > 0 ? dateRange : undefined
    ).limit(parseInt(limit));

    res.json({
      success: true,
      data: violations
    });
  } catch (error) {
    logger.error('Error fetching violations:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch violations' });
  }
});

/**
 * GET /api/peripherals/device/:deviceId
 * Get peripheral history for a specific device
 */
router.get('/device/:deviceId', [
  param('deviceId').isMongoId(),
  query('limit').optional().isInt({ min: 1, max: 200 })
], async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;

    const logs = await PeripheralAuditLog.find({
      deviceId: req.params.deviceId,
      organizationId: req.organization._id
    })
      .sort({ timestamp: -1 })
      .limit(limit)
      .lean();

    // Get unique peripherals seen
    const uniquePeripherals = await PeripheralAuditLog.aggregate([
      {
        $match: {
          deviceId: new (require('mongoose').Types.ObjectId)(req.params.deviceId),
          organizationId: req.organization._id
        }
      },
      {
        $group: {
          _id: '$peripheral.hardwareId',
          peripheral: { $first: '$peripheral' },
          firstSeen: { $min: '$timestamp' },
          lastSeen: { $max: '$timestamp' },
          eventCount: { $sum: 1 }
        }
      },
      { $sort: { lastSeen: -1 } }
    ]);

    res.json({
      success: true,
      data: {
        recentLogs: logs,
        uniquePeripherals
      }
    });
  } catch (error) {
    logger.error('Error fetching device peripherals:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch data' });
  }
});

/**
 * GET /api/peripherals/stats
 * Get peripheral statistics for the organization
 */
router.get('/stats', async (req, res) => {
  try {
    const stats = await PeripheralAuditLog.aggregate([
      { $match: { organizationId: req.organization._id } },
      {
        $facet: {
          byEventType: [
            { $group: { _id: '$eventType', count: { $sum: 1 } } }
          ],
          byDeviceClass: [
            { $group: { _id: '$peripheral.deviceClass', count: { $sum: 1 } } }
          ],
          violations: [
            { $match: { examModeActive: true, eventType: { $in: ['connected', 'blocked'] } } },
            { $count: 'total' }
          ],
          recentActivity: [
            { $sort: { timestamp: -1 } },
            { $limit: 10 },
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
                eventType: 1,
                'peripheral.name': 1,
                'peripheral.deviceClass': 1,
                'device.name': 1,
                timestamp: 1
              }
            }
          ],
          hourlyDistribution: [
            {
              $group: {
                _id: { $hour: '$timestamp' },
                count: { $sum: 1 }
              }
            },
            { $sort: { '_id': 1 } }
          ]
        }
      }
    ]);

    const [result] = stats;

    res.json({
      success: true,
      data: {
        byEventType: result.byEventType.reduce((acc, e) => ({ ...acc, [e._id]: e.count }), {}),
        byDeviceClass: result.byDeviceClass.reduce((acc, e) => ({ ...acc, [e._id || 'unknown']: e.count }), {}),
        totalViolations: result.violations[0]?.total || 0,
        recentActivity: result.recentActivity,
        hourlyDistribution: result.hourlyDistribution
      }
    });
  } catch (error) {
    logger.error('Error fetching peripheral stats:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch stats' });
  }
});

/**
 * GET /api/peripherals/blocked
 * Get list of blocked peripherals
 */
router.get('/blocked', [
  query('page').optional().isInt({ min: 1 }),
  query('limit').optional().isInt({ min: 1, max: 100 })
], async (req, res) => {
  try {
    const { page = 1, limit = 50 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    const blocked = await PeripheralAuditLog.find({
      organizationId: req.organization._id,
      eventType: 'blocked'
    })
      .populate('deviceId', 'name deviceId')
      .sort({ timestamp: -1 })
      .skip(skip)
      .limit(parseInt(limit))
      .lean();

    res.json({
      success: true,
      data: blocked
    });
  } catch (error) {
    logger.error('Error fetching blocked peripherals:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch blocked peripherals' });
  }
});

/**
 * POST /api/peripherals/log
 * Log a peripheral event from agent (internal API)
 */
router.post('/log', [
  body('deviceId').isMongoId(),
  body('eventType').isIn(['connected', 'disconnected', 'blocked', 'allowed', 'policy_violation']),
  body('peripheral').isObject(),
  body('peripheral.name').notEmpty()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const log = new PeripheralAuditLog({
      ...req.body,
      organizationId: req.organization._id
    });

    await log.save();

    res.status(201).json({
      success: true,
      data: { id: log._id }
    });
  } catch (error) {
    logger.error('Error logging peripheral event:', error);
    res.status(500).json({ success: false, error: 'Failed to log event' });
  }
});

/**
 * GET /api/peripherals/report
 * Generate peripheral report for a date range
 */
router.get('/report', [
  requireMinRole('admin'),
  query('startDate').isISO8601(),
  query('endDate').isISO8601(),
  query('format').optional().isIn(['json', 'csv'])
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const { startDate, endDate, format = 'json' } = req.query;

    const report = await PeripheralAuditLog.aggregate([
      {
        $match: {
          organizationId: req.organization._id,
          timestamp: {
            $gte: new Date(startDate),
            $lte: new Date(endDate)
          }
        }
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
        $project: {
          deviceName: '$device.name',
          deviceIdentifier: '$device.deviceId',
          eventType: 1,
          peripheralName: '$peripheral.name',
          peripheralClass: '$peripheral.deviceClass',
          vendorId: '$peripheral.vendorId',
          productId: '$peripheral.productId',
          examMode: '$examModeActive',
          timestamp: 1
        }
      },
      { $sort: { timestamp: 1 } }
    ]);

    if (format === 'csv') {
      const fields = ['deviceName', 'deviceIdentifier', 'eventType', 'peripheralName', 'peripheralClass', 'vendorId', 'productId', 'examMode', 'timestamp'];
      let csv = fields.join(',') + '\n';
      
      for (const row of report) {
        const values = fields.map(f => {
          const val = row[f];
          if (val === null || val === undefined) return '';
          if (val instanceof Date) return val.toISOString();
          if (typeof val === 'string' && val.includes(',')) return `"${val}"`;
          return val;
        });
        csv += values.join(',') + '\n';
      }

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename=peripheral-report-${startDate}-${endDate}.csv`);
      return res.send(csv);
    }

    res.json({
      success: true,
      data: {
        report,
        period: { startDate, endDate },
        totalEvents: report.length,
        generatedAt: new Date()
      }
    });
  } catch (error) {
    logger.error('Error generating peripheral report:', error);
    res.status(500).json({ success: false, error: 'Failed to generate report' });
  }
});

/**
 * DELETE /api/peripherals/audit/:id
 * Delete a specific audit log entry (admin only)
 */
router.delete('/audit/:id', [
  requireMinRole('admin'),
  param('id').isMongoId()
], async (req, res) => {
  try {
    const result = await PeripheralAuditLog.deleteOne({
      _id: req.params.id,
      organizationId: req.organization._id
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, error: 'Log entry not found' });
    }

    res.json({
      success: true,
      message: 'Log entry deleted'
    });
  } catch (error) {
    logger.error('Error deleting audit log:', error);
    res.status(500).json({ success: false, error: 'Failed to delete log' });
  }
});

module.exports = router;
