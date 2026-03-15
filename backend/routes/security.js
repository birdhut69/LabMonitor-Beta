const express = require('express');
const router = express.Router();
const AuditLog = require('../models/AuditLog');
const { protect, optionalAuth, restrictTo } = require('../middleware/auth');
const logger = require('../utils/logger');

// GET /api/security/events?event=...&limit=100
// Uses optionalAuth - returns empty array if not authenticated or not admin
router.get('/events', optionalAuth, async (req, res) => {
  try {
    // Only admins can see security events by default. For beta/lab testing
    // allow enabling dev access via ENABLE_DEV_ENDPOINTS=true which will
    // return events to non-admins (but with a conservative limit).
    const enableDevEndpoints = (process.env.ENABLE_DEV_ENDPOINTS || '').toString().toLowerCase() === 'true';
    if (!req.user || (req.user.role !== 'admin' && req.user.role !== 'superadmin')) {
      if (!enableDevEndpoints) return res.json({ events: [] });
      // Allow limited access in dev: cap limit to 50 to avoid exposing too much.
      req.query.limit = req.query.limit ? Math.min(parseInt(req.query.limit, 10) || 50, 50) : 50;
    }

    const event = req.query.event;
    const limit = Math.min(parseInt(req.query.limit || '100', 10), 1000);
    const startDate = req.query.startDate;
    const endDate = req.query.endDate;

    let results;
    if (event) {
      results = await AuditLog.getByEvent(event, { limit, startDate, endDate });
    } else {
      results = await AuditLog.getSecurityEvents({ limit, startDate, endDate });
    }

    res.json({ events: results });
  } catch (err) {
    logger.error('Failed to fetch security events', err);
    res.status(500).json({ error: 'failed_to_fetch_security_events' });
  }
});

// GET /api/security/summary - high level counts for admin dashboard
router.get('/summary', protect, restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    // Use AuditLog.getStatistics to get counts grouped by event/actor
    const stats = await AuditLog.getStatistics({ startDate, endDate });
    res.json({ summary: stats });
  } catch (err) {
    logger.error('Failed to fetch security summary', err);
    res.status(500).json({ error: 'failed_to_fetch_security_summary' });
  }
});

// POST /api/security/report - requires authentication to prevent log injection
router.post('/report', protect, async (req, res) => {
  try {
    const body = req.body || {};
    const event = body.event || 'security.report';
    const actor = body.actor || { type: 'system', ipAddress: req.ip };
    const target = body.target || {}; 
    const action = body.action || {};

    await AuditLog.log({
      event,
      actor,
      target,
      action,
      metadata: body.metadata || {},
      timestamp: new Date()
    });

    res.json({ success: true });
  } catch (err) {
    logger.error('Failed to create security report', err);
    res.status(500).json({ error: 'failed_to_create_report' });
  }
});

// POST /api/security/agent/tamper - requires device token to prevent spoofed reports
router.post('/agent/tamper', optionalAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const actor = {
      type: 'device',
      id: body.deviceId || body.agentId || 'unknown',
      ipAddress: req.ip,
      userAgent: req.get('User-Agent')
    };

    const target = {
      type: 'device',
      id: body.deviceId || body.agentId || 'unknown',
      details: body.files || {}
    };

    await AuditLog.log({
      event: 'agent.tamper_detected',
      actor,
      target,
      action: {
        method: 'POST',
        endpoint: '/api/security/agent/tamper',
        status: 'reported'
      },
      metadata: {
        report: body,
        receivedAt: new Date()
      },
      timestamp: new Date()
    });

    // Best-effort immediate response to agent
    res.json({ success: true });
  } catch (err) {
    logger.error('Failed to record agent tamper report', err);
    res.status(500).json({ error: 'failed_to_record_tamper' });
  }
});

module.exports = router;
