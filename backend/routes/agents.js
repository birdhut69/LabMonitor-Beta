const express = require('express');
const router = express.Router();
const Settings = require('../models/Settings');
const Device = require('../models/Device');
const authDevice = require('../middleware/authDevice');
const config = require('../config');
const logger = require('../utils/logger');

function msOrDefault(v, def) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const n = parseInt(v, 10);
    if (!isNaN(n)) return n;
  }
  return def;
}

/**
 * GET /api/agents/self/config
 * Protected by device token (authDevice). Returns device-scoped configuration
 * Merges system Settings, lab defaults and global agent defaults.
 */
router.get('/self/config', authDevice, async (req, res) => {
  try {
    const settings = await Settings.getSettings().catch(() => null);
    let device = null;
    try {
      device = await Device.findById(req.deviceId).lean().exec();
    } catch (e) {
      device = null;
    }

    // base defaults (align with /api/config/agent)
    const base = {
      heartbeatInterval: msOrDefault(process.env.AGENT_HEARTBEAT_INTERVAL || 10000, 10000),
      commandPollInterval: msOrDefault(process.env.AGENT_COMMAND_POLL_INTERVAL || 5000, 5000),
      reconnectDelay: msOrDefault(process.env.AGENT_RECONNECT_DELAY || 5000, 5000),
      maxReconnectAttempts: parseInt(process.env.AGENT_MAX_RECONNECT || '10', 10) || 10,
      screenshotQuality: 60,
      screenshotInterval: 30000,
      screenshotMaxWidth: 1920,
      thumbnailSize: 320,
      enableBroadcast: true,
      enableScreenCapture: true,
      enableRemoteControl: config.features?.REMOTE_CONTROL_ENABLED !== false,
      wsUrl: config.websocket?.wsUrl || `ws://localhost:${config.server.port}/ws`,
      sfuUrl: config.URLS?.SFU_URL || process.env.SFU_URL || null,
      minAgentVersion: process.env.MIN_AGENT_VERSION || '1.0.0',
      serverVersion: process.env.npm_package_version || '1.0.0'
    };

    // overlay system settings
    if (settings && settings.agent) {
      base.screenshotInterval = msOrDefault(settings.agent.reportInterval * 1000, base.screenshotInterval);
      base.commandPollInterval = msOrDefault(settings.agent.commandPollInterval * 1000, base.commandPollInterval);
    }

    // overlay device-specific overrides (if present)
    if (device) {
      // allow device to request different thumbnail size or disable features
      if (device.examSettings && typeof device.examSettings.preventScreenshots === 'boolean') {
        base.enableScreenCapture = !device.examSettings.preventScreenshots;
      }
      if (device.thumbnailSize) base.thumbnailSize = device.thumbnailSize;
      if (device.screenshotQuality) base.screenshotQuality = device.screenshotQuality;
      if (device.lab) base.lab = device.lab;
      base.role = device.role || 'device';
    }

    return res.json({ success: true, config: base });
  } catch (err) {
    logger.error('GET /api/agents/self/config error', err && err.message ? err.message : err);
    return res.status(500).json({ success: false, error: 'internal' });
  }
});

module.exports = router;
