const express = require('express');
const router = express.Router();
const Log = require('../models/Log');
const logger = require('../utils/logger');
const { protect, restrictTo } = require('../middleware/auth');
const { escapeRegex } = require('../utils/escapeRegex');

// Safety caps for query limits
const MAX_LOG_LIMIT = 10000;
const DEFAULT_LOG_LIMIT = 100;
const DEFAULT_EXPORT_LIMIT = 5000;

// All routes require authentication
router.use(protect);

// POST /api/logs - Create activity log
router.post('/', async (req, res) => {
  try {
    const { deviceId, type, message, details } = req.body;
    logger.info({ deviceId, type, message }, 'Received request to create activity log');
    
    if (!deviceId || !type || !message) {
      logger.warn({ deviceId: !!deviceId, type: !!type, message: !!message }, 'Log creation failed due to missing required fields');
      return res.status(400).json({ error: 'deviceId, type, and message are required' });
    }
    
    const log = await Log.create({
      deviceId,
      type,
      message,
      details: details || null,
      timestamp: new Date()
    });
    
    logger.info({ logId: log._id, deviceId }, 'Log created successfully');
    res.status(201).json(log);
  } catch (error) {
    logger.error({ err: error }, 'Log creation failed with an unexpected error');
    res.status(500).json({ error: 'Failed to create log' });
  }
});

// GET /api/logs/export - Export logs as CSV
router.get('/export', async (req, res) => {
  try {
    const { deviceId, type, search, limit = DEFAULT_EXPORT_LIMIT } = req.query;
    const query = {};
    if (deviceId) query.deviceId = deviceId;
    if (type) query.type = type;
    if (search) query.message = { $regex: escapeRegex(String(search)), $options: 'i' };

    const cappedLimit = Math.min(Math.max(1, parseInt(limit) || DEFAULT_EXPORT_LIMIT), MAX_LOG_LIMIT);
    const logs = await Log.find(query)
      .sort({ timestamp: -1 })
      .limit(cappedLimit)
      .lean();

    // Build CSV
    const header = 'Timestamp,Device ID,Type,Message\n';
    const rows = logs.map(l => {
      const ts = l.timestamp ? new Date(l.timestamp).toISOString() : '';
      const msg = String(l.message || '').replace(/"/g, '""');
      return `"${ts}","${l.deviceId || ''}","${l.type || ''}","${msg}"`;
    }).join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="logs_export_${Date.now()}.csv"`);
    res.send(header + rows);
  } catch (error) {
    logger.error({ err: error }, 'Log export failed');
    res.status(500).json({ error: 'Failed to export logs' });
  }
});

// GET /api/logs - Get all logs (for admin purposes)
router.get('/', async (req, res) => {
  try {
    const { deviceId, type, limit = DEFAULT_LOG_LIMIT } = req.query;
    logger.info({ query: req.query }, 'Fetching logs');
    
    let query = {};
    
    if (deviceId) query.deviceId = deviceId;
    if (type) query.type = type;
    
    const cappedLimit = Math.min(Math.max(1, parseInt(limit) || DEFAULT_LOG_LIMIT), MAX_LOG_LIMIT);
    const logs = await Log.find(query)
      .sort({ timestamp: -1 })
      .limit(cappedLimit)
      .lean();
    
    logger.info({ count: logs.length, query }, 'Successfully retrieved logs');
    res.json(logs);
  } catch (error) {
    logger.error({ err: error }, 'Log retrieval failed with an unexpected error');
    res.status(500).json({ error: 'Failed to retrieve logs' });
  }
});

module.exports = router; 