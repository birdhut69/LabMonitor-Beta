const express = require('express');
const router = express.Router();
const Device = require('../models/Device');
const Lab = require('../models/Lab');
const { emitter: redisEmitter } = require('../utils/redisPubSub');
const { optionalAuth, protect } = require('../middleware/auth');
const logger = require('../utils/logger');
const jwt = require('jsonwebtoken');
const config = require('../config');

// Simple SSE subscribers for dashboard clients — bounded to prevent resource exhaustion
const MAX_SSE_SUBSCRIBERS = parseInt(process.env.MAX_DASHBOARD_SSE || '200', 10);
const sseSubscribers = new Set();
let pendingUpdates = new Map(); // deviceId -> { deviceId, isOnline }
let flushTimer = null;
const FLUSH_INTERVAL_MS = parseInt(process.env.DASHBOARD_BATCH_MS || '1000', 10);

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (pendingUpdates.size === 0) return;
    const updates = Array.from(pendingUpdates.values());
    const payload = JSON.stringify({ updates, timestamp: Date.now() });
    for (const res of sseSubscribers) {
      try {
        res.write(`event: dashboard:status-batch-update\ndata: ${payload}\n\n`);
      } catch (e) {}
    }
    pendingUpdates.clear();
  }, FLUSH_INTERVAL_MS);
}

// Listen to device messages from redisPubSub and accumulate minimal updates
redisEmitter.on('message', ({ deviceId, payload }) => {
  try {
    if (!payload || payload.type !== 'device_status') return;
    const d = payload.device || {};
    pendingUpdates.set(String(deviceId), {
      deviceId: String(deviceId),
      isOnline: !!d.isOnline,
      name: d.name || d.hostname || null,
      lab: d.lab || null
    });
    scheduleFlush();
  } catch (e) {}
});

// GET /api/v2/dashboard/overview
// Returns minimal per-lab device lists for virtualization-friendly UI
router.get('/overview', optionalAuth, async (req, res) => {
  try {
    // Build query with organization scoping for multi-tenancy
    const deviceQuery = {};
    const labQuery = {};
    if (req.user && req.user.organizationId && req.user.role !== 'superadmin') {
      deviceQuery.organizationId = req.user.organizationId;
      labQuery.organizationId = req.user.organizationId;
    }
    
    const labs = await Lab.find(labQuery).lean();
    const labMap = new Map();
    for (const l of labs) labMap.set(l.name, { labId: l._id, labName: l.name, devices: [] });

    // Fetch devices but select only minimal fields (with organization scoping)
    const devices = await Device.find(deviceQuery).select('name isOnline lab deviceId organizationId').lean();

    for (const d of devices) {
      const labKey = d.lab || '__unassigned__';
      if (!labMap.has(labKey)) {
        labMap.set(labKey, { labId: null, labName: labKey === '__unassigned__' ? 'Unassigned' : labKey, devices: [] });
      }
      labMap.get(labKey).devices.push({
        id: d._id,
        deviceId: d.deviceId || String(d._id),
        name: d.name || d.deviceId || String(d._id),
        isOnline: !!d.isOnline
      });
    }

    const result = Array.from(labMap.values()).map(l => ({ labId: l.labId, labName: l.labName, devices: l.devices }));
    res.json({ success: true, labs: result, totalDevices: devices.length });
  } catch (err) {
    logger.error('Dashboard overview error:', { error: err && err.message ? err.message : err });
    res.status(500).json({ success: false, error: 'Failed to fetch dashboard overview' });
  }
});

// SSE stream: /api/v2/dashboard/stream
// Requires authentication via JWT query param (EventSource can't set headers)
router.get('/stream', (req, res) => {
  // Authenticate via query param token (EventSource limitation)
  const token = req.query.token;
  if (token) {
    try {
      jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
    } catch (err) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
  } else {
    return res.status(401).json({ error: 'Authentication required. Pass ?token=JWT' });
  }

  // Enforce subscriber cap to prevent resource exhaustion
  if (sseSubscribers.size >= MAX_SSE_SUBSCRIBERS) {
    logger.warn({ current: sseSubscribers.size, max: MAX_SSE_SUBSCRIBERS }, 'Dashboard SSE subscriber limit reached');
    return res.status(503).json({ error: 'Too many SSE subscribers' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders && res.flushHeaders();

  try { if (req.socket && typeof req.socket.setTimeout === 'function') req.socket.setTimeout(0); } catch (e) {}
  try { res.write('retry: 15000\n\n'); } catch (e) {}

  sseSubscribers.add(res);
  logger.info('New dashboard SSE subscriber connected. Total:', sseSubscribers.size);

  req.on('close', () => {
    sseSubscribers.delete(res);
    try { res.end(); } catch (e) {}
    logger.info('Dashboard SSE subscriber disconnected. Total:', sseSubscribers.size);
  });
});

module.exports = router;
