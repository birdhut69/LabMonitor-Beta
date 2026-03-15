const express = require('express');
const router = express.Router();
const Command = require('../models/Command');
const Screenshot = require('../models/Screenshot');
const Log = require('../models/Log');
const AuditLog = require('../models/AuditLog');
const logger = require('../utils/logger');

// GET /api/reports - return recent/available reports and a generated summary
router.get('/', async (req, res) => {
  try {
    const days = parseInt(req.query.days || '30', 10) || 30;
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const [commandCount, screenshotCount, errorCount, auditCount] = await Promise.all([
      Command.countDocuments({ createdAt: { $gte: since } }),
      Screenshot.countDocuments({ createdAt: { $gte: since } }),
      Log.countDocuments({ type: 'error', timestamp: { $gte: since } }),
      AuditLog.countDocuments({ timestamp: { $gte: since } })
    ]);

    const summary = {
      name: `Usage summary (${days}d)`,
      createdAt: new Date(),
      metrics: {
        commands: commandCount,
        screenshots: screenshotCount,
        errors: errorCount,
        auditEvents: auditCount,
        periodDays: days
      }
    };

    // Return a small list of available reports (no persisted scheduled reports yet)
    res.json([summary]);
  } catch (err) {
    logger.error('Reports list error:', err && err.message ? err.message : err);
    res.status(500).json({ error: 'Failed to fetch reports' });
  }
});

module.exports = router;
