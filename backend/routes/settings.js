const express = require('express');
const router = express.Router();
const Settings = require('../models/Settings');
const Log = require('../models/Log');
const checkPermission = require('../middleware/checkPermission');
const { protect, restrictTo, requireMinRole } = require('../middleware/auth');
const AuditLog = require('../models/AuditLog');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');
const jwt = require('jsonwebtoken');
const config = require('../config');
const DeviceToken = require('../models/DeviceToken');
const Device = require('../models/Device');
const User = require('../models/User');

// GET /api/settings/agent-config - Get agent configuration
// This route is placed BEFORE router.use(protect) so that agents
// authenticated via x-device-token (not JWT) can also fetch config.
router.get('/agent-config', async (req, res) => {
  // Accept device token (x-device-token header or ?token= query) OR JWT
  const deviceToken = req.headers['x-device-token'] || req.query.token;
  const authHeader = req.headers.authorization;
  if (!deviceToken && !authHeader) {
    return res.status(401).json({ error: 'Authentication required (JWT or device token)' });
  }
  // If device token, validate it
  if (deviceToken && !authHeader) {
    try {
      const row = await DeviceToken.findOne({ token: deviceToken, revoked: false }).exec();
      if (!row || (row.expiresAt && row.expiresAt < new Date())) {
        return res.status(401).json({ error: 'Invalid or expired device token' });
      }
    } catch (err) {
      logger.error({ error: err }, 'Device token validation error in agent-config');
      return res.status(500).json({ error: 'Token validation failed' });
    }
  } else if (authHeader) {
    // Validate JWT inline (don't use protect middleware to avoid blocking device tokens)
    try {
      const token = authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : authHeader;
      jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
    } catch (err) {
      return res.status(401).json({ error: 'Invalid JWT token' });
    }
  }
  try {
    const settings = await getSettingsSafe();
    const s = (settings && settings.toObject) ? settings.toObject() : settings;
    const agentConfig = {
      backendUrl: s.agent?.defaultBackendUrl || s.agent?.backendUrl,
      reportInterval: s.agent?.reportInterval,
      commandPollInterval: s.agent?.commandPollInterval || s.agent?.commandPollInterval,
      retryAttempts: s.agent?.retryAttempts,
      retryDelay: s.agent?.retryDelay,
      logLevel: s.agent?.logLevel,
      version: s.version || s?.version
    };
    agentConfig.packetCaptureAllowed = !!(s.agent && (s.agent.ALLOW_PACKET_CAPTURE === true || s.agent.allowPacketCapture === true));
    agentConfig.packetCaptureSendRawDomains = !!(s.agent && (s.agent.SEND_RAW_DOMAINS === true || s.agent.sendRawDomains === true));
    agentConfig.domainHmacKeyPresent = !!(s.security && s.security.domainHmacKey);
    res.json(agentConfig);
  } catch (error) {
    logger.error({ error }, 'Error fetching agent config');
    res.status(500).json({ error: 'Failed to fetch agent configuration' });
  }
});

// GET /api/settings/stream - SSE endpoint for agents authenticated via device token.
// Placed BEFORE router.use(protect) so agents without JWT can subscribe.
// JWT-authenticated dashboard clients use the same path (handled after protect below).
router.get('/stream', async (req, res, next) => {
  // Accept device token via header or query param (EventSource can't set headers)
  const deviceTokenVal = req.headers['x-device-token'] || req.query.token;
  if (!deviceTokenVal) {
    // No device token — let it fall through to the JWT-protected version below
    return next('route');
  }
  try {
    const row = await DeviceToken.findOne({ token: deviceTokenVal, revoked: false }).exec();
    if (!row || (row.expiresAt && row.expiresAt < new Date())) {
      return res.status(401).json({ error: 'Invalid or expired device token' });
    }
  } catch (e) {
    logger.error({ error: e }, 'Device token validation error on /stream');
    return res.status(401).json({ error: 'Device token validation failed' });
  }

  // --- SSE stream setup (same logic as the JWT version below) ---
  if (sseSubscribers.size >= MAX_SSE_SUBSCRIBERS) {
    return res.status(503).json({ error: 'Too many SSE subscribers' });
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders && res.flushHeaders();
  try {
    if (req.socket && typeof req.socket.setTimeout === 'function') req.socket.setTimeout(0);
    if (req.socket && typeof req.socket.setKeepAlive === 'function') req.socket.setKeepAlive(true);
  } catch (e) {}
  try { res.write('retry: 15000\n\n'); } catch (e) {}
  (async () => {
    try {
      const settings = await getSettingsSafe();
      const payload = JSON.stringify({ type: 'settings:init', settings: (settings && settings.toObject) ? settings.toObject() : settings });
      try { res.write(`event: settings-update\ndata: ${payload}\n\n`); } catch (e) {}
    } catch (e) {}
  })();
  sseSubscribers.add(res);
  startSsePing();
  logger.info({ totalSubscribers: sseSubscribers.size }, 'New settings SSE subscriber connected (device-token)');
  req.on('close', () => {
    sseSubscribers.delete(res);
    try { res.end(); } catch (_) {}
    logger.info({ totalSubscribers: sseSubscribers.size }, 'Settings SSE subscriber disconnected');
  });
});

// All remaining routes require JWT authentication
router.use(protect);

// Fallback file storage for settings when MongoDB is unavailable.
const FALLBACK_DIR = path.join(__dirname, '..', 'data');
const FALLBACK_FILE = path.join(FALLBACK_DIR, 'settings.json');

function ensureFallbackDir() {
  try {
    if (!fs.existsSync(FALLBACK_DIR)) fs.mkdirSync(FALLBACK_DIR, { recursive: true });
  } catch (e) {
    logger.warn({ error: e }, 'Could not create fallback settings dir');
  }
}

async function loadFallbackSettings() {
  try {
    ensureFallbackDir();
    if (!fs.existsSync(FALLBACK_FILE)) {
      // Initialize with default Settings model
      const def = new Settings();
      const obj = def.toObject ? def.toObject() : def;
      fs.writeFileSync(FALLBACK_FILE, JSON.stringify(obj, null, 2));
      return obj;
    }
    const raw = fs.readFileSync(FALLBACK_FILE, 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    logger.error({ error: e }, 'Failed to load fallback settings');
    return null;
  }
}

async function saveFallbackSettings(settingsObj) {
  try {
    ensureFallbackDir();
    fs.writeFileSync(FALLBACK_FILE, JSON.stringify(settingsObj, null, 2));
    return settingsObj;
  } catch (e) {
    logger.error({ error: e }, 'Failed to save fallback settings');
    throw e;
  }
}

// Helper to get settings from DB with fallback to file
async function getSettingsSafe() {
  try {
    const s = await Settings.getSettings();
    // Mongoose document -> plain object
    return s;
  } catch (e) {
    const f = await loadFallbackSettings();
    return f;
  }
}

async function updateSettingsSafe(updates) {
  try {
    const updated = await Settings.updateSettings(updates);
    return updated;
  } catch (e) {
    const current = await loadFallbackSettings() || {};
    const merged = Object.assign({}, current, updates);
    await saveFallbackSettings(merged);
    return merged;
  }
}
// Simple in-memory SSE subscribers for settings updates
const MAX_SSE_SUBSCRIBERS = 200;
const sseSubscribers = new Set();
let ssePingInterval = null;

function startSsePing() {
  if (ssePingInterval) return;
  ssePingInterval = setInterval(() => {
    for (const resStream of sseSubscribers) {
      try {
        // SSE comment ping to keep connection alive and prevent proxies from closing
        resStream.write(': ping\n\n');
      } catch (e) {
        // ignore broken connections
      }
    }
    // stop pinging if no subscribers
    if (sseSubscribers.size === 0) {
      clearInterval(ssePingInterval);
      ssePingInterval = null;
    }
  }, 15000); // every 15s
}

// GET /api/settings - Get all settings
router.get('/', async (req, res) => {
  try {
    const settings = await getSettingsSafe();
    // Redact sensitive fields (HMAC keys) from public settings response
    try {
      const s = (settings && settings.toObject) ? settings.toObject() : settings;
      if (s && s.security && s.security.domainHmacKey) delete s.security.domainHmacKey;
      return res.json(s);
    } catch (e) {
      // fallback: don't include raw settings object
      return res.json({});
    }
  } catch (error) {
    logger.error({ error }, 'Error fetching settings');
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

// PUT /api/settings - Update settings (admin+)
router.put('/', requireMinRole('admin'), async (req, res) => {
  try {
    const updates = req.body;
    const settings = await updateSettingsSafe(updates);

    // Log the settings update (best-effort)
    try {
      await Log.create({
        type: 'settings',
        message: 'System settings updated',
        details: {
          updatedSections: Object.keys(updates),
          timestamp: new Date().toISOString()
        }
      });
    } catch (logErr) { logger.warn({ error: logErr }, 'Failed to write settings log'); }
    
    res.json(settings);
    // Broadcast settings update to SSE subscribers
    try {
      const payload = JSON.stringify({ type: 'settings:update', settings: (settings && settings.toObject) ? settings.toObject() : settings });
      for (const resStream of sseSubscribers) {
        try {
          resStream.write(`event: settings-update\ndata: ${payload}\n\n`);
        } catch (e) {
          // ignore broken connections, they'll be cleaned up elsewhere
        }
      }
    } catch (e) {
      logger.error({ error: e }, 'Error broadcasting settings update to subscribers');
    }
  } catch (error) {
    logger.error({ error }, 'Error updating settings');
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// POST /api/settings/packet-capture - Admin: update packet capture policy
router.post('/packet-capture', checkPermission('settings.packet_capture'), async (req, res) => {
  try {
    const { sendRawDomains, allowPacketCapture } = req.body || {};
    const updates = { agent: {} };
    if (typeof sendRawDomains !== 'undefined') updates.agent.SEND_RAW_DOMAINS = !!sendRawDomains;
    if (typeof allowPacketCapture !== 'undefined') updates.agent.ALLOW_PACKET_CAPTURE = !!allowPacketCapture;

    const settings = await updateSettingsSafe(updates);

    // Audit the policy change (do not store raw secrets)
    try {
      await AuditLog.log({
        event: 'admin.settings.packet_capture.update',
        actor: { type: 'user', id: req.user?.id || null, username: req.user?.username || null, role: req.user?.role || null, ipAddress: req.ip || req.connection?.remoteAddress },
        target: { type: 'config', id: 'packet_capture_policy' },
        action: { method: 'POST', endpoint: '/api/settings/packet-capture', status: 'updated' },
        metadata: { sendRawDomains: !!sendRawDomains, allowPacketCapture: !!allowPacketCapture },
        timestamp: new Date()
      });
    } catch (e) {}

    res.json({ success: true, settings });
  } catch (error) {
    logger.error({ error }, 'Error updating packet capture settings');
    res.status(500).json({ error: 'Failed to update packet capture settings' });
  }
});

// POST /api/settings/domain-hmac-key - Admin: set domain HMAC key (secret)
router.post('/domain-hmac-key', checkPermission('settings.domain_hmac'), async (req, res) => {
  try {
    const { domainHmacKey } = req.body || {};
    if (!domainHmacKey || typeof domainHmacKey !== 'string' || domainHmacKey.length < 16) {
      return res.status(400).json({ error: 'domainHmacKey required (min length 16)' });
    }

    // Store key under security section. Do NOT return it in responses.
    const updates = { security: { domainHmacKey: domainHmacKey } };
    const settings = await updateSettingsSafe(updates);
    // Audit the key set action, but only store fingerprint, not the raw key
    try {
      const fingerprint = crypto.createHash('sha256').update(domainHmacKey).digest('hex');
      await AuditLog.log({
        event: 'admin.settings.domain_hmac_key.set',
        actor: { type: 'user', id: req.user?.id || null, username: req.user?.username || null, role: req.user?.role || null, ipAddress: req.ip || req.connection?.remoteAddress },
        target: { type: 'config', id: 'domain_hmac_key' },
        action: { method: 'POST', endpoint: '/api/settings/domain-hmac-key', status: 'set' },
        metadata: { fingerprint },
        timestamp: new Date()
      });
    } catch (e) {}

    // Securely distribute encrypted copy of the key to devices that registered a publicKey
    try {
      const devices = await Device.find({ publicKey: { $exists: true, $ne: null } }).select('_id publicKey').lean();
      for (const d of devices) {
        try {
          // encrypt with device public key (RSA). If encryption fails for a device, continue.
          const buf = Buffer.from(domainHmacKey, 'utf8');
          const encrypted = crypto.publicEncrypt({ key: d.publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, buf);
          const blob = encrypted.toString('base64');
          await Device.findByIdAndUpdate(d._id, { encryptedDomainKey: blob }).catch(() => {});
        } catch (e) {
          // best-effort: skip devices we cannot encrypt for
        }
      }
    } catch (e) {
      // best-effort distribution - don't fail the API call if distribution partially fails
      logger.warn({ error: e }, 'Failed to distribute domain HMAC key to some devices');
    }

    res.json({ success: true, message: 'domainHmacKey updated and distribution attempted' });
  } catch (error) {
    logger.error({ error }, 'Error setting domain HMAC key');
    res.status(500).json({ error: 'Failed to set domain HMAC key' });
  }
});

// GET /api/settings/stream - SSE endpoint for clients (agents) to subscribe to settings updates
router.get('/stream', (req, res) => {
  // Set headers for SSE
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  // Prevent buffering by some reverse proxies (nginx)
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders && res.flushHeaders();

  // Ensure socket doesn't timeout and enable keep-alive to keep the connection healthy
  try {
    if (req.socket && typeof req.socket.setTimeout === 'function') req.socket.setTimeout(0);
    if (req.socket && typeof req.socket.setKeepAlive === 'function') req.socket.setKeepAlive(true);
  } catch (e) { /* best-effort */ }

  if (sseSubscribers.size >= MAX_SSE_SUBSCRIBERS) {
    return res.status(503).json({ error: 'Too many SSE subscribers' });
  }

  // Send SSE retry directive so clients know how long to wait before reconnect
  try { res.write('retry: 15000\n\n'); } catch (e) {}

  // Send an initial settings payload so clients receive the current config immediately
  (async () => {
    try {
      const settings = await getSettingsSafe();
      const payload = JSON.stringify({ type: 'settings:init', settings: (settings && settings.toObject) ? settings.toObject() : settings });
      try { res.write(`event: settings-update\ndata: ${payload}\n\n`); } catch (e) {}
    } catch (e) {
      // ignore failures here
    }
  })();

  // Add to subscribers
  sseSubscribers.add(res);
  // start pinging to keep connections alive
  startSsePing();
  logger.info({ totalSubscribers: sseSubscribers.size }, 'New settings SSE subscriber connected');

  // Remove on close
  req.on('close', () => {
    sseSubscribers.delete(res);
    try { res.end(); } catch (_) {}
    logger.info({ totalSubscribers: sseSubscribers.size }, 'Settings SSE subscriber disconnected');
  });
});

// POST /api/settings/reset - Reset settings to defaults (admin+)
router.post('/reset', requireMinRole('admin'), async (req, res) => {
  try {
    // Delete all existing settings
    await Settings.deleteMany({});
    
    // If clearAll flag is set, also clear device history and logs
    if (req.body && req.body.clearAll) {
      try {
        const Screenshot = require('../models/Screenshot');
        await Screenshot.deleteMany({});
        await Log.deleteMany({});
        await Device.updateMany({}, { $set: { assignedTo: null, currentUser: null } });
        logger.info('Clear all data: screenshots, logs, and device assignments cleared');
      } catch (clearErr) {
        logger.warn({ error: clearErr }, 'Some collections failed to clear');
      }
    }

    // Create new default settings
    const settings = new Settings();
    settings.lastUpdated = new Date();
    await settings.save();
    
    // Log the reset
    await Log.create({
      type: 'settings',
      message: req.body?.clearAll ? 'System data cleared and settings reset' : 'System settings reset to defaults',
      details: {
        action: req.body?.clearAll ? 'clear_all_data' : 'reset_to_defaults',
        timestamp: new Date().toISOString()
      }
    });
    
    res.json(settings);
  } catch (error) {
    logger.error({ error }, 'Error resetting settings');
    res.status(500).json({ error: 'Failed to reset settings' });
  }
});

// GET /api/settings/backup - Export settings backup
router.get('/backup', requireMinRole('admin'), async (req, res) => {
  try {
    const settings = await getSettingsSafe();
    const settingsObj = (settings && settings.toObject) ? settings.toObject() : settings;
    const backup = {
      settings: settingsObj,
      exportDate: new Date().toISOString(),
      version: settingsObj.version || settings.version,
      metadata: {
        totalDevices: 0,
        totalLogs: 0,
        totalUsers: 0
      }
    };
    // best-effort counts (may fail if DB down)
    try { backup.metadata.totalDevices = await Device.countDocuments(); } catch (_) {}
    try { backup.metadata.totalLogs = await Log.countDocuments(); } catch (_) {}
    try { backup.metadata.totalUsers = await User.countDocuments(); } catch (_) {}
    
    res.json(backup);
  } catch (error) {
    logger.error({ error }, 'Error creating backup');
    res.status(500).json({ error: 'Failed to create backup' });
  }
});

// POST /api/settings/restore - Restore settings from backup (admin+)
router.post('/restore', requireMinRole('admin'), async (req, res) => {
  try {
    const { settings: backupSettings } = req.body;
    
    if (!backupSettings) {
      return res.status(400).json({ error: 'No settings data provided' });
    }
    
    const settings = await Settings.updateSettings(backupSettings);
    
    // Log the restore
    await Log.create({
      type: 'settings',
      message: 'System settings restored from backup',
      details: {
        action: 'restore_from_backup',
        backupVersion: backupSettings.version,
        timestamp: new Date().toISOString()
      }
    });
    
    res.json(settings);
  } catch (error) {
    logger.error({ error }, 'Error restoring settings');
    res.status(500).json({ error: 'Failed to restore settings' });
  }
});

// NOTE: GET /api/settings/agent-config is defined ABOVE router.use(protect)
// to allow both JWT and device-token authentication for agents.

// GET /api/settings/network-config - Get network configuration
router.get('/network-config', async (req, res) => {
  try {
    const settings = await getSettingsSafe();
    const s = (settings && settings.toObject) ? settings.toObject() : settings;
    const networkConfig = {
      port: s.network?.port,
      host: s.network?.host,
      corsEnabled: s.network?.corsEnabled,
      rateLimit: s.network?.rateLimit,
      timeout: s.network?.timeout,
      sslEnabled: s.network?.sslEnabled
    };
    
    res.json(networkConfig);
  } catch (error) {
    logger.error({ error }, 'Error fetching network config');
    res.status(500).json({ error: 'Failed to fetch network configuration' });
  }
});

// GET /api/settings/security-config - Get security configuration
router.get('/security-config', async (req, res) => {
  try {
    const settings = await getSettingsSafe();
    const s = (settings && settings.toObject) ? settings.toObject() : settings;
    const securityConfig = {
      requireAuth: s.security?.requireAuth,
      sessionTimeout: s.security?.sessionTimeout,
      maxLoginAttempts: s.security?.maxLoginAttempts,
      passwordPolicy: s.security?.passwordPolicy,
      twoFactorAuth: s.security?.twoFactorAuth,
      ipWhitelist: s.security?.ipWhitelist,
      examModeDefaults: s.security?.examModeDefaults
    };
    
    res.json(securityConfig);
  } catch (error) {
    logger.error({ error }, 'Error fetching security config');
    res.status(500).json({ error: 'Failed to fetch security configuration' });
  }
});

// POST /api/settings/validate - Validate settings
router.post('/validate', async (req, res) => {
  try {
    const settings = req.body;
    const errors = [];
    
    // Validate system settings
    if (settings.system) {
      if (settings.system.refreshInterval < 1 || settings.system.refreshInterval > 60) {
        errors.push('Refresh interval must be between 1 and 60 seconds');
      }
      if (settings.system.maxDevices < 1 || settings.system.maxDevices > 1000) {
        errors.push('Max devices must be between 1 and 1000');
      }
    }
    
    // Validate network settings
    if (settings.network) {
      if (settings.network.port < 1024 || settings.network.port > 65535) {
        errors.push('Port must be between 1024 and 65535');
      }
      if (settings.network.rateLimit < 10 || settings.network.rateLimit > 1000) {
        errors.push('Rate limit must be between 10 and 1000');
      }
    }
    
    // Validate agent settings
    if (settings.agent) {
      if (settings.agent.reportInterval < 5 || settings.agent.reportInterval > 300) {
        errors.push('Report interval must be between 5 and 300 seconds');
      }
      if (settings.agent.retryAttempts < 1 || settings.agent.retryAttempts > 10) {
        errors.push('Retry attempts must be between 1 and 10');
      }
    }
    
    if (errors.length > 0) {
      return res.status(400).json({ errors });
    }
    
    res.json({ valid: true, message: 'Settings are valid' });
  } catch (error) {
    logger.error({ error }, 'Error validating settings');
    res.status(500).json({ error: 'Failed to validate settings' });
  }
});

// GET /api/settings/status - Get system status and settings summary
router.get('/status', async (req, res) => {
  try {
    const settings = await getSettingsSafe();
    const s = (settings && settings.toObject) ? settings.toObject() : settings;

    // best-effort counts
    let deviceCount = 0, userCount = 0, logCount = 0;
    try { deviceCount = await Device.countDocuments(); } catch (_) {}
    try { userCount = await User.countDocuments(); } catch (_) {}
    try { logCount = await Log.countDocuments(); } catch (_) {}

    const status = {
      settings: {
        version: s.version,
        lastUpdated: s.lastUpdated,
        system: {
          autoRefresh: s.system?.autoRefresh,
          refreshInterval: s.system?.refreshInterval,
          maxDevices: s.system?.maxDevices
        },
        security: {
          requireAuth: s.security?.requireAuth,
          sessionTimeout: s.security?.sessionTimeout,
          twoFactorAuth: s.security?.twoFactorAuth
        },
        network: {
          port: s.network?.port,
          host: s.network?.host,
          sslEnabled: s.network?.sslEnabled
        }
      },
      system: {
        totalDevices: deviceCount,
        totalUsers: userCount,
        totalLogs: logCount,
        uptime: process.uptime(),
        memoryUsage: process.memoryUsage(),
        nodeVersion: process.version,
        platform: process.platform
      }
    };

    res.json(status);
  } catch (error) {
    logger.error({ error }, 'Error fetching system status');
    res.status(500).json({ error: 'Failed to fetch system status' });
  }
});

// ---------------------------------------------------------------------------
// AI Settings — dedicated endpoints for API key management
// ---------------------------------------------------------------------------

// GET /api/settings/ai — Get AI settings (key is masked for security)
router.get('/ai', async (req, res) => {
  try {
    const settings = await getSettingsSafe();
    const ai = settings?.ai || {};
    res.json({
      enabled: ai.enabled || false,
      provider: ai.provider || 'gemini',
      geminiApiKey: ai.geminiApiKey ? maskApiKey(ai.geminiApiKey) : '',
      geminiModel: ai.geminiModel || 'gemini-2.0-flash',
      defaultQuestionCount: ai.defaultQuestionCount || 5,
      defaultDifficulty: ai.defaultDifficulty || 'medium',
      temperature: ai.temperature ?? 0.7,
      hasKey: !!ai.geminiApiKey,
    });
  } catch (err) {
    logger.error('Error fetching AI settings', { error: err.message });
    res.status(500).json({ error: 'Failed to fetch AI settings' });
  }
});

// PUT /api/settings/ai — Update AI settings (admin only)
router.put('/ai', requireMinRole('admin'), async (req, res) => {
  try {
    const { enabled, provider, geminiApiKey, geminiModel, defaultQuestionCount, defaultDifficulty, temperature } = req.body;
    const settings = await Settings.getSettings();

    if (!settings.ai) settings.ai = {};

    if (typeof enabled === 'boolean') settings.ai.enabled = enabled;
    if (provider) settings.ai.provider = provider;
    if (geminiModel) settings.ai.geminiModel = geminiModel;
    if (typeof defaultQuestionCount === 'number') settings.ai.defaultQuestionCount = Math.min(50, Math.max(1, defaultQuestionCount));
    if (defaultDifficulty) settings.ai.defaultDifficulty = defaultDifficulty;
    if (typeof temperature === 'number') settings.ai.temperature = Math.min(1, Math.max(0, temperature));

    // Only update key if a new non-masked value is provided
    if (geminiApiKey && !geminiApiKey.includes('•')) {
      settings.ai.geminiApiKey = geminiApiKey.trim();
    }

    settings.lastUpdated = new Date();
    await settings.save();

    // Log the change (without the actual key)
    try {
      await AuditLog.create({
        action: 'settings.ai.update',
        userId: req.user?._id,
        details: { provider: settings.ai.provider, enabled: settings.ai.enabled, hasKey: !!settings.ai.geminiApiKey },
      });
    } catch (_) {}

    res.json({
      ok: true,
      message: 'AI settings updated',
      ai: {
        enabled: settings.ai.enabled,
        provider: settings.ai.provider,
        geminiApiKey: settings.ai.geminiApiKey ? maskApiKey(settings.ai.geminiApiKey) : '',
        geminiModel: settings.ai.geminiModel,
        defaultQuestionCount: settings.ai.defaultQuestionCount,
        defaultDifficulty: settings.ai.defaultDifficulty,
        temperature: settings.ai.temperature,
        hasKey: !!settings.ai.geminiApiKey,
      },
    });
  } catch (err) {
    logger.error('Error updating AI settings', { error: err.message });
    res.status(500).json({ error: 'Failed to update AI settings' });
  }
});

// POST /api/settings/ai/test — Test the AI API key
router.post('/ai/test', requireMinRole('admin'), async (req, res) => {
  try {
    const { generateQuestions } = require('../services/geminiQuestionGenerator');
    const questions = await generateQuestions({
      topic: 'General Knowledge',
      content: 'This is a test prompt to verify the API key is working.',
      count: 1,
      difficulty: 'easy',
    });

    if (questions && questions.length > 0 && questions[0].questionText && !questions[0]._id?.startsWith('fb_')) {
      res.json({ ok: true, message: 'AI API key is working! Generated a test question successfully.', question: questions[0] });
    } else {
      res.json({ ok: false, message: 'API key may be invalid or Gemini API returned no results. Fallback generator was used.' });
    }
  } catch (err) {
    res.json({ ok: false, message: `API test failed: ${err.message}` });
  }
});

/** Mask API key for display: show first 4 and last 4 chars */
function maskApiKey(key) {
  if (!key || key.length < 10) return '••••••••';
  return key.substring(0, 4) + '••••••••••••' + key.substring(key.length - 4);
}

module.exports = router; 