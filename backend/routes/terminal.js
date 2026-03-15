/**
 * Web Terminal API Routes
 * Secure remote shell access to devices
 */

const express = require('express');
const router = express.Router();
const { body, param, validationResult } = require('express-validator');
const { authenticate, requireMinRole } = require('../middleware/auth');
const { requireOrganization } = require('../middleware/organization');
const webTerminalService = require('../services/webTerminalService');
const Device = require('../models/Device');
const logger = require('../utils/logger');

// All routes require authentication and organization context
router.use(authenticate);
router.use(requireOrganization);

// Terminal access requires at least assistant role (all authenticated users)
router.use(requireMinRole('assistant'));

/**
 * POST /api/terminal/session
 * Create a new terminal session
 */
router.post('/session', [
  body('deviceId').isMongoId(),
  body('shell').optional().isIn(['default', 'bash', 'powershell', 'cmd']),
  body('cols').optional().isInt({ min: 40, max: 500 }),
  body('rows').optional().isInt({ min: 10, max: 200 })
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const { deviceId, shell, cols, rows } = req.body;

    // Verify device exists and is online
    const device = await Device.findOne({
      _id: deviceId,
      organizationId: req.organization._id
    });

    if (!device) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }

    if (!device.isOnline) {
      return res.status(400).json({ success: false, error: 'Device is offline' });
    }

    // Create terminal session
    const session = await webTerminalService.createSession({
      userId: req.user._id,
      username: req.user.username,
      deviceId: device._id.toString(),
      deviceName: device.name || device.deviceId,
      organizationId: req.organization._id,
      shell: shell || 'default',
      cols: cols || 80,
      rows: rows || 24
    });

    res.json({
      success: true,
      data: session
    });
  } catch (error) {
    logger.error('Error creating terminal session:', error);
    res.status(500).json({ success: false, error: 'Failed to create terminal session' });
  }
});

/**
 * GET /api/terminal/session/:sessionId
 * Get terminal session status
 */
router.get('/session/:sessionId', [
  param('sessionId').notEmpty()
], async (req, res) => {
  try {
    const session = webTerminalService.getSession(req.params.sessionId);

    if (!session) {
      return res.status(404).json({ success: false, error: 'Session not found' });
    }

    // Verify user owns this session or is admin/superadmin
    if (session.userId !== req.user._id.toString() && !['admin', 'superadmin'].includes(req.user.role)) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    res.json({
      success: true,
      data: {
        id: session.id,
        deviceId: session.deviceId,
        deviceName: session.deviceName,
        status: session.status,
        createdAt: session.createdAt,
        lastActivity: session.lastActivity
      }
    });
  } catch (error) {
    logger.error('Error fetching terminal session:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch session' });
  }
});

/**
 * DELETE /api/terminal/session/:sessionId
 * Close a terminal session
 */
router.delete('/session/:sessionId', [
  param('sessionId').notEmpty()
], async (req, res) => {
  try {
    const session = webTerminalService.getSession(req.params.sessionId);

    if (!session) {
      return res.status(404).json({ success: false, error: 'Session not found' });
    }

    // Verify user owns this session or is admin/superadmin
    if (session.userId !== req.user._id.toString() && !['admin', 'superadmin'].includes(req.user.role)) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    await webTerminalService.closeSession(req.params.sessionId, 'Closed by user');

    res.json({
      success: true,
      message: 'Session closed'
    });
  } catch (error) {
    logger.error('Error closing terminal session:', error);
    res.status(500).json({ success: false, error: 'Failed to close session' });
  }
});

/**
 * GET /api/terminal/sessions
 * List all active terminal sessions for the organization
 */
router.get('/sessions', async (req, res) => {
  try {
    const sessions = webTerminalService.getOrganizationSessions(req.organization._id);

    res.json({
      success: true,
      data: sessions
    });
  } catch (error) {
    logger.error('Error fetching terminal sessions:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch sessions' });
  }
});

/**
 * GET /api/terminal/device/:deviceId/sessions
 * Get active sessions for a specific device
 */
router.get('/device/:deviceId/sessions', [
  param('deviceId').isMongoId()
], async (req, res) => {
  try {
    // Verify device belongs to organization
    const device = await Device.findOne({
      _id: req.params.deviceId,
      organizationId: req.organization._id
    }).select('_id deviceId');

    if (!device) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }

    const sessions = webTerminalService.getDeviceSessions(device._id.toString());

    res.json({
      success: true,
      data: sessions
    });
  } catch (error) {
    logger.error('Error fetching device sessions:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch sessions' });
  }
});

/**
 * POST /api/terminal/device/:deviceId/close-all
 * Close all terminal sessions for a device
 */
router.post('/device/:deviceId/close-all', [
  requireMinRole('admin'),
  param('deviceId').isMongoId()
], async (req, res) => {
  try {
    const device = await Device.findOne({
      _id: req.params.deviceId,
      organizationId: req.organization._id
    }).select('_id');

    if (!device) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }

    await webTerminalService.closeAllDeviceSessions(
      device._id.toString(),
      'Closed by administrator'
    );

    res.json({
      success: true,
      message: 'All sessions closed'
    });
  } catch (error) {
    logger.error('Error closing device sessions:', error);
    res.status(500).json({ success: false, error: 'Failed to close sessions' });
  }
});

/**
 * GET /api/terminal/config
 * Get terminal configuration for frontend
 */
router.get('/config', (req, res) => {
  res.json({
    success: true,
    data: {
      maxDuration: parseInt(process.env.TERMINAL_MAX_DURATION) || 30 * 60 * 1000,
      idleTimeout: 5 * 60 * 1000,
      maxSessionsPerDevice: 2,
      supportedShells: ['default', 'bash', 'powershell', 'cmd'],
      defaultCols: 80,
      defaultRows: 24
    }
  });
});

module.exports = router;
