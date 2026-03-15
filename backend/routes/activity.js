const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');

// Allowed sort fields to prevent arbitrary field sorting
const ALLOWED_SORT_FIELDS = new Set(['timestamp', '-timestamp', 'type', '-type', 'deviceId', '-deviceId']);

// GET /api/activity - admin-only (caller should mount with adminAuth middleware)
// Supports query params: deviceId, username, type, start, end, page, limit, sort
router.get('/', async (req, res) => {
  try {
    const ActivityEvent = require('../models/ActivityEvent');
    const Device = require('../models/Device');

    const {
      deviceId,
      username,
      type,
      start,
      end,
      page = 1,
      limit = 50,
      sort = '-timestamp'
    } = req.query;

    const pageNum = Math.max(1, parseInt(page || 1, 10));
    const perPage = Math.min(500, Math.max(1, parseInt(limit || 50, 10)));

    const query = {};

    if (deviceId) query.deviceId = deviceId;
    // Support both exact type match and category-based filtering
    if (type) {
      // Map frontend category names to actual event types stored in DB
      const categoryMap = {
        'network': { $in: ['network_domain', 'network_change'] },
        'website': { $in: ['network_domain'] },
        'application': { $in: ['foreground', 'process_start', 'process_stop'] },
        'usb': { $in: ['usb_connected', 'usb_disconnected'] },
        'tamper': { $in: ['tamper_attempt'] },
      };
      if (categoryMap[type]) {
        query.type = categoryMap[type];
      } else {
        query.type = type;
      }
    }

    // Date range filters
    if (start || end) {
      query.timestamp = {};
      if (start) query.timestamp.$gte = new Date(start);
      if (end) query.timestamp.$lte = new Date(end);
    }

    // If username provided, resolve to device IDs matching currentUser or assignedTo
    if (username) {
      const devices = await Device.find({ $or: [{ currentUser: username }, { assignedTo: username }] }).select('_id').lean();
      const ids = devices.map(d => d._id);
      // If none found, return empty
      if (ids.length === 0) return res.json({ events: [], total: 0, page: pageNum, limit: perPage });
      query.deviceId = { $in: ids };
    }

    // Sanitize sort param — only allow known fields
    const safeSort = ALLOWED_SORT_FIELDS.has(sort) ? sort : '-timestamp';

    // Validate date range params
    if (start && isNaN(new Date(start).getTime())) return res.status(400).json({ error: 'Invalid start date' });
    if (end && isNaN(new Date(end).getTime())) return res.status(400).json({ error: 'Invalid end date' });

    // Populate device name (deviceId is a ref to Device)
    const [events, total] = await Promise.all([
      ActivityEvent.find(query).sort(safeSort).skip((pageNum - 1) * perPage).limit(perPage).populate({ path: 'deviceId', select: 'name deviceId' }).lean(),
      ActivityEvent.countDocuments(query)
    ]);

    const revealRaw = String(req.query.revealRaw || '').trim() === '1';
    // Domain visibility: show raw domains by default for lab monitoring.
    // Set PACKET_CAPTURE_STRIP_RAW_DOMAINS=true to require admin revealRaw.
    const stripByDefault = process.env.PACKET_CAPTURE_STRIP_RAW_DOMAINS === 'true';

    // Normalize events for frontend display
    for (const ev of events) {
      try {
        // Normalize app/process name into appName for consistent frontend display
        if (ev.details) {
          const cand = ev.details.app || ev.details.name || ev.details.processName || ev.details.application || ev.details.foregroundApp;
          if (cand && !ev.details.appName) {
            ev.details.appName = cand;
          }
        }
        if (stripByDefault && ev && ev.type === 'network_domain' && ev.details && typeof ev.details.domain !== 'undefined') {
          const isAdmin = req.user && (req.user.role === 'admin' || req.user.role === 'superadmin');
          if (!isAdmin || !revealRaw) {
            try { delete ev.details.domain; } catch (e) {}
          }
        }
      } catch (e) {}
    }

    res.json({ events, total, page: pageNum, limit: perPage });
  } catch (err) {
    logger.error({ error: err }, 'Activity query error');
    res.status(500).json({ error: 'Failed to query activity' });
  }
});

// POST /api/activity/reveal - record an admin request to reveal raw domains (audit with justification)
router.post('/reveal', async (req, res) => {
  try {
    const user = req.user;
    if (!user || !(user.role === 'admin' || user.role === 'superadmin')) {
      return res.status(403).json({ error: 'forbidden' });
    }

    const { justification, deviceId, eventIds } = req.body || {};
    const AuditLog = require('../models/AuditLog');

    await AuditLog.log({
      event: 'admin.request_reveal_raw_domain',
      actor: { type: 'user', id: user.id || user._id || 'unknown', username: user.username || null, role: user.role || null, ipAddress: req.ip || req.connection?.remoteAddress },
      target: { type: deviceId ? 'device' : 'system', id: deviceId || null },
      action: { method: 'POST', endpoint: '/api/activity/reveal', status: 'requested' },
      metadata: { justification: (justification || '').slice(0, 2000), eventIds: Array.isArray(eventIds) ? eventIds.slice(0,100) : undefined },
      timestamp: new Date()
    });

    return res.json({ success: true });
  } catch (err) {
    logger.error({ error: err }, 'Failed to record reveal audit');
    return res.status(500).json({ error: 'failed' });
  }
});

module.exports = router;
