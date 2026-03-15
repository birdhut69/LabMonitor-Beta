/**
 * Peripheral Audit Routes
 * API endpoints for peripheral device audit logs (USB, printers, etc.)
 */

const express = require('express');
const router = express.Router();
const { protect, restrictTo } = require('../middleware/auth');
const PeripheralAuditLog = require('../models/PeripheralAuditLog');
const logger = require('../utils/logger');

// All routes require authentication
router.use(protect);

// GET /api/peripheral-audit - List peripheral audit events
router.get('/', async (req, res) => {
  try {
    const query = {};
    
    // Organization scoping
    if (req.user.organizationId && req.user.role !== 'superadmin') {
      query.organizationId = req.user.organizationId;
    }
    
    // Optional filters
    if (req.query.deviceId) query.deviceId = req.query.deviceId;
    if (req.query.peripheralType) query.peripheralType = req.query.peripheralType;
    if (req.query.action) query.action = req.query.action;
    if (req.query.flagged === 'true') query.flagged = true;
    
    // Date range filter
    if (req.query.startDate || req.query.endDate) {
      query.timestamp = {};
      if (req.query.startDate) query.timestamp.$gte = new Date(req.query.startDate);
      if (req.query.endDate) query.timestamp.$lte = new Date(req.query.endDate);
    }
    
    const limit = Math.min(parseInt(req.query.limit) || 100, 500);
    const page = parseInt(req.query.page) || 1;
    const skip = (page - 1) * limit;
    
    const [events, total] = await Promise.all([
      PeripheralAuditLog.find(query)
        .sort({ timestamp: -1 })
        .skip(skip)
        .limit(limit)
        .populate('deviceId', 'name lab')
        .lean(),
      PeripheralAuditLog.countDocuments(query)
    ]);
    
    res.json({
      success: true,
      data: events,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch peripheral audit logs');
    res.status(500).json({ success: false, error: 'Failed to fetch audit logs' });
  }
});

// GET /api/peripheral-audit/flagged - Get flagged events
router.get('/flagged', async (req, res) => {
  try {
    const organizationId = req.user.organizationId;
    const events = await PeripheralAuditLog.getFlaggedEvents(organizationId);
    
    res.json({ success: true, data: events });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch flagged events');
    res.status(500).json({ success: false, error: 'Failed to fetch flagged events' });
  }
});

// GET /api/peripheral-audit/violations - Get exam mode violations
router.get('/violations', async (req, res) => {
  try {
    const organizationId = req.user.organizationId;
    const startDate = req.query.startDate ? new Date(req.query.startDate) : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const endDate = req.query.endDate ? new Date(req.query.endDate) : new Date();
    
    const violations = await PeripheralAuditLog.getExamModeViolations(
      organizationId,
      startDate,
      endDate
    );
    
    res.json({ success: true, data: violations });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch exam violations');
    res.status(500).json({ success: false, error: 'Failed to fetch violations' });
  }
});

// GET /api/peripheral-audit/stats - Get aggregated statistics
router.get('/stats', async (req, res) => {
  try {
    const organizationId = req.user.organizationId;
    const days = parseInt(req.query.days) || 30;
    
    const stats = await PeripheralAuditLog.aggregateByClass(organizationId, days);
    
    res.json({ success: true, data: stats });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch audit stats');
    res.status(500).json({ success: false, error: 'Failed to fetch stats' });
  }
});

// GET /api/peripheral-audit/:id - Get single audit event
router.get('/:id', async (req, res) => {
  try {
    const event = await PeripheralAuditLog.findById(req.params.id)
      .populate('deviceId', 'name lab');
    
    if (!event) {
      return res.status(404).json({ success: false, error: 'Audit event not found' });
    }
    
    // Check organization access
    if (req.user.organizationId && 
        req.user.role !== 'superadmin' &&
        event.organizationId?.toString() !== req.user.organizationId?.toString()) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    
    res.json({ success: true, data: event });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch audit event');
    res.status(500).json({ success: false, error: 'Failed to fetch audit event' });
  }
});

// POST /api/peripheral-audit - Create audit event (from agent)
router.post('/', async (req, res) => {
  try {
    const { deviceId, peripheralType, action, peripheralDetails, context } = req.body;
    
    if (!deviceId || !peripheralType || !action) {
      return res.status(400).json({
        success: false,
        error: 'deviceId, peripheralType, and action are required'
      });
    }
    
    const event = new PeripheralAuditLog({
      deviceId,
      peripheralType,
      action,
      peripheralDetails,
      context,
      organizationId: req.user.organizationId,
      timestamp: new Date()
    });
    
    await event.save();
    logger.info({ eventId: event._id, deviceId, action }, 'Peripheral audit event created');
    
    res.status(201).json({ success: true, data: event });
  } catch (error) {
    logger.error({ error }, 'Failed to create audit event');
    res.status(500).json({ success: false, error: 'Failed to create audit event' });
  }
});

// POST /api/peripheral-audit/:id/flag - Flag an event for review
router.post('/:id/flag', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const event = await PeripheralAuditLog.findByIdAndUpdate(
      req.params.id,
      { 
        flagged: true, 
        flaggedBy: req.user._id,
        flaggedAt: new Date(),
        flagNote: req.body.note || ''
      },
      { new: true }
    );
    
    if (!event) {
      return res.status(404).json({ success: false, error: 'Event not found' });
    }
    
    res.json({ success: true, data: event });
  } catch (error) {
    logger.error({ error }, 'Failed to flag event');
    res.status(500).json({ success: false, error: 'Failed to flag event' });
  }
});

// POST /api/peripheral-audit/:id/unflag - Remove flag from event
router.post('/:id/unflag', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const event = await PeripheralAuditLog.findByIdAndUpdate(
      req.params.id,
      { flagged: false, flaggedBy: null, flaggedAt: null, flagNote: '' },
      { new: true }
    );
    
    if (!event) {
      return res.status(404).json({ success: false, error: 'Event not found' });
    }
    
    res.json({ success: true, data: event });
  } catch (error) {
    logger.error({ error }, 'Failed to unflag event');
    res.status(500).json({ success: false, error: 'Failed to unflag event' });
  }
});

module.exports = router;
