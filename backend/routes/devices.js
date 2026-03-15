const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const { errors, success } = require('../utils/errorResponse');
const { MemoryCache, RequestDeduplicator, throttle } = require('../utils/performance');
const { protect, optionalAuth, requireMinRole, requireRole } = require('../middleware/auth');
const { escapeRegex } = require('../utils/escapeRegex');
const logger = require('../utils/logger');
const { sseThrottle } = require('../utils/sseThrottle');
const { logBatcher } = require('../utils/logBatcher');
const { heartbeatBatcher, statusBatcher } = require('../utils/heartbeatBatcher');

// Initialize caches for performance with 100+ devices
const deviceListCache = new MemoryCache(100, 5000); // 5 second cache for device lists (prevents thundering herd with 60+ users)
const deviceCountCache = new MemoryCache(50, 10000); // 10 second cache for counts
const requestDeduplicator = new RequestDeduplicator();
// In-memory set of deviceIds that already have `firstSeen` set — avoids repeated no-op $exists queries.
// At 100 devices this eliminates ~10-33 useless queries/sec after the first heartbeat.
const firstSeenCache = new Set();

// If MongoDB isn't connected yet, short-circuit most device routes to return 503.
// Allow the health endpoint to work even when DB is down.
router.use((req, res, next) => {
  const allowlist = ['/health'];
  try {
    if (allowlist.includes(req.path) || allowlist.some(p => req.path.startsWith(p))) return next();
    if (mongoose.connection.readyState !== 1) {
      return errors.serviceUnavailable(res, 'Database unavailable', { ready: false });
    }
    return next();
  } catch (e) {
    return next();
  }
});
const Device = require('../models/Device');
const Log = require('../models/Log');
// Initialize log batcher with the Log model (avoids circular require)
logBatcher.setModel(Log);
// Initialize heartbeat batchers with Device model
heartbeatBatcher.setModel(Device);
statusBatcher.setModel(Device);
const Command = require('../models/Command');
const DeviceToken = require('../models/DeviceToken');
const ActivityEvent = require('../models/ActivityEvent');
const config = require('../config');
const CommandService = require('../services/CommandService');
const crypto = require('crypto');
const os = require('os');
const authDevice = require('../middleware/authDevice');
const { emitter: redisEmitter, getClients: getRedisClients, publishChannel, publishToDevice, isReady: redisIsReady } = require('../utils/redisPubSub');
const { normalizeAppName } = require('../utils/appNameResolver');
const auditLogService = require('../services/auditLogService');
const jwt = require('jsonwebtoken');
const AuditLog = require('../models/AuditLog');
const Settings = require('../models/Settings');
const Organization = require('../models/Organization');
const CommandLog = require('../models/CommandLog');
const UsageMetric = require('../models/UsageMetric');
const Screenshot = require('../models/Screenshot');
const storage = require('../services/storageService');
const { signPayload } = require('../utils/signing');
const metrics = require('../utils/metrics');
let sharp;
try { sharp = require('sharp'); } catch (_e) { sharp = null; }

// Helper: publish commands created via insertMany over WebSocket
// insertMany() bypasses Mongoose post-save hooks, so commands are stored in DB
// but never delivered to agents in real-time without this manual publish step.
function _publishInsertedCommands(createdCommands, label = 'Batch') {
  try {
    if (!Array.isArray(createdCommands) || createdCommands.length === 0) return;
    for (const cmdDoc of createdCommands) {
      try {
        const payload = {
          type: 'command',
          id: cmdDoc._id,
          command: cmdDoc.command,
          params: cmdDoc.params,
          createdAt: cmdDoc.createdAt
        };
        try {
          const signingKey = config.agent && config.agent.signingKey;
          if (signingKey) {
            const sig = signPayload(payload, signingKey);
            if (sig && sig.signature) {
              payload._signature = sig.signature;
              payload._signedAt = sig.ts;
              payload._sigAlgo = 'HMAC-SHA256';
            }
          }
        } catch (sErr) {}
        try { metrics.commandsPublished.inc(); } catch (e) {}
        publishToDevice(String(cmdDoc.deviceId), payload);
      } catch (e) { logger.warn({ error: e }, `${label}: failed to publish command`); }
    }
  } catch (e) {
    logger.warn({ error: e }, `${label}: failed to publish commands after insertMany`);
  }
}

// Screenshot capture queue & rate limiting (in-memory fallback)
const captureQueue = [];
const captureCooldowns = new Map(); // deviceId -> timestamp (ms) when next allowed (fallback when Redis is not configured)
const CAPTURE_COOLDOWN_MS = parseInt(process.env.CAPTURE_COOLDOWN_MS || '30000', 10); // per-device cooldown for auto captures
const PROVISIONAL_CAPTURE_COOLDOWN_MS = parseInt(process.env.PROVISIONAL_CAPTURE_COOLDOWN_MS || '1000', 10); // short provisional cooldown while waiting for upload
const CAPTURE_GLOBAL_RATE = parseInt(process.env.CAPTURE_GLOBAL_RATE || '5', 10); // items per second

// Periodically evict stale captureCooldowns entries to prevent memory leak (every 5 min)
// Only start in non-test environments to avoid open handle leaks in Jest
let _cooldownEvictionInterval = null;
if (process.env.NODE_ENV !== 'test') {
  _cooldownEvictionInterval = setInterval(() => {
    const now = Date.now();
    let evicted = 0;
    for (const [deviceId, nextAllowed] of captureCooldowns) {
      if (nextAllowed < now) { captureCooldowns.delete(deviceId); evicted++; }
    }
    if (evicted > 0) logger.info(`[perf] Evicted ${evicted} stale captureCooldowns entries`);
  }, 5 * 60 * 1000);
}

// Redis helper wrappers for distributed cooldowns (best-effort)
function getRedisClient() {
  try {
    const clients = getRedisClients();
    return clients && clients.publisher ? clients.publisher : null;
  } catch (e) {
    return null;
  }
}

async function getCaptureRemainingMs(deviceId) {
  const client = getRedisClient();
  if (client) {
    try {
      const key = `capture:cooldown:${deviceId}`;
      const pttl = await client.pTTL(key); // milliseconds remaining or -2 (no key)
      if (typeof pttl === 'number' && pttl > 0) return pttl;
      return 0;
    } catch (e) {
      logger.warn({ error: e }, 'Redis pTTL error for capture cooldown');
      // fall through to fallback
    }
  }
  const nextAllowed = captureCooldowns.get(deviceId) || 0;
  const rem = nextAllowed - Date.now();
  return rem > 0 ? rem : 0;
}

async function reserveProvisionalSlot(deviceId) {
  const client = getRedisClient();
  if (client) {
    try {
      const key = `capture:inprogress:${deviceId}`;
      const ok = await client.set(key, '1', { NX: true, PX: PROVISIONAL_CAPTURE_COOLDOWN_MS });
      if (ok === 'OK') return { ok: true };
      const pttl = await client.pTTL(key);
      return { ok: false, retryAfterMs: pttl > 0 ? pttl : PROVISIONAL_CAPTURE_COOLDOWN_MS };
    } catch (e) {
      logger.warn({ error: e }, 'Redis provisional slot error');
      // fallback to memory
    }
  }
  // in-memory fallback: use captureCooldowns to reserve provisional interval
  const now = Date.now();
  const nextAllowed = captureCooldowns.get(deviceId) || 0;
  if (now < nextAllowed) {
    return { ok: false, retryAfterMs: nextAllowed - now };
  }
  captureCooldowns.set(deviceId, now + PROVISIONAL_CAPTURE_COOLDOWN_MS);
  return { ok: true };
}

async function setFullCooldown(deviceId) {
  const client = getRedisClient();
  if (client) {
    try {
      const key = `capture:cooldown:${deviceId}`;
      await client.set(key, '1', { PX: CAPTURE_COOLDOWN_MS });
      return;
    } catch (e) {
      logger.warn({ error: e }, 'Redis set full cooldown error');
      // fall through to fallback
    }
  }
  // fallback
  captureCooldowns.set(deviceId, Date.now() + CAPTURE_COOLDOWN_MS);
}

// Simple queue processor: processes up to CAPTURE_GLOBAL_RATE items per second
let captureInterval = null;
function startCaptureProcessor() {
  if (captureInterval) return;
  captureInterval = setInterval(async () => {
    try {
      let processed = 0;
      while (processed < CAPTURE_GLOBAL_RATE && captureQueue.length > 0) {
        const job = captureQueue.shift();
        processed += 1;

        try {
          // Create command for the agent to take screenshot via CommandService
          await CommandService.sendCommand(job.deviceId, 'take_screenshot', { type: job.type || 'thumbnail', requestedBy: job.requestedBy || 'system' }, null);
          logBatcher.queue({ deviceId: job.deviceId, type: 'command', message: `Queued take_screenshot (${job.type || 'thumbnail'})` });
        } catch (e) {
          logger.error({ error: e }, 'Error processing capture job');
        }
      }
    } catch (e) {
      logger.error({ error: e }, 'Capture processor error');
    }
  }, 1000);
}

// Ensure processor runs (don't auto-start during tests to avoid open handles)
if (process.env.NODE_ENV !== 'test') {
  startCaptureProcessor();
}

// Helper: ensure `fetch` is available (Node 18+). If not present, endpoints that
// rely on server-side fetch will return a clear 501 so the caller knows the
// environment is missing a global fetch implementation (or node-fetch).
function ensureFetchAvailable(res) {
  if (typeof fetch !== 'function') {
    if (res) {
      return errors.custom(res, 501, 'FETCH_UNAVAILABLE', 'Server global fetch API not available. Use Node 18+ or install a fetch polyfill (e.g. node-fetch).');
    }
    return false;
  }
  return true;
}

// Health check endpoint
router.get('/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// POST /api/devices/register - Register device (for Electron agent)
// Requires a valid enrollment token for security.
// Set ALLOW_OPEN_REGISTRATION=true to allow registration without tokens (dev only).
router.post('/register', async (req, res) => {
  try {
    const { deviceId, name, hostname, macAddress, ipAddress, username, type, platform, osType, osVersion, version, enrollmentToken, lab } = req.body;
    
    // Use hostname as name if name not provided
    const deviceName = name || hostname || deviceId || `device-${Date.now()}`;
    const devicePlatform = platform || osType || 'unknown';
    
    logger.info({ deviceId, name: deviceName, platform: devicePlatform, version, lab, hasEnrollmentToken: !!enrollmentToken }, 'Electron agent registration');
    
    // Require enrollment token unless:
    // 1. Open registration is explicitly enabled via ALLOW_OPEN_REGISTRATION=true
    // 2. OFFLINE_MODE=true (LAN-only deployments don't need enrollment tokens)
    // 3. LAN_TESTING=true (development/LAN lab deployments)
    // 4. Non-production environment (dev/test default to open registration)
    // 5. REQUIRE_ENROLLMENT_TOKEN is NOT explicitly set to 'true' (default is open)
    // 6. Device already exists and presents a valid device token (re-registration)
    const explicitOpen = (process.env.ALLOW_OPEN_REGISTRATION === 'true' || process.env.ALLOW_REGISTRATION === 'true');
    const offlineMode = (process.env.OFFLINE_MODE === 'true');
    const lanTesting = (process.env.LAN_TESTING === 'true');
    const isProduction = (process.env.NODE_ENV === 'production');
    const enrollmentRequired = (process.env.REQUIRE_ENROLLMENT_TOKEN === 'true');
    const allowOpenRegistration = explicitOpen || offlineMode || lanTesting || !isProduction || !enrollmentRequired;
    
    // Check if device is re-registering with a valid existing device token
    let reregistrationAuthorized = false;
    const headerToken = req.headers['x-device-token'];
    if (!enrollmentToken && !allowOpenRegistration && headerToken) {
      // Look up the token in DeviceToken collection
      const existingTokenRow = await DeviceToken.findOne({ token: headerToken, revoked: false }).lean().exec();
      if (existingTokenRow && existingTokenRow.deviceId) {
        // Verify the device exists
        const existingDevice = await Device.findById(existingTokenRow.deviceId).lean().exec();
        if (existingDevice) {
          reregistrationAuthorized = true;
          logger.info({ deviceId: existingDevice._id.toString() }, 'Re-registration authorized via existing device token');
        }
      }
    }
    
    // Fallback: if the header token exists but was revoked/expired, it still proves
    // the agent once held a valid token for this device — allow re-registration.
    // This prevents permanent lockout when tokens are rotated or revoked by admin.
    if (!reregistrationAuthorized && headerToken) {
      const revokedRow = await DeviceToken.findOne({ token: headerToken }).lean().exec();
      if (revokedRow && revokedRow.deviceId) {
        const revokedDevice = await Device.findById(revokedRow.deviceId).lean().exec();
        if (revokedDevice) {
          reregistrationAuthorized = true;
          logger.info({ deviceId: revokedDevice._id.toString() }, 'Re-registration authorized via revoked/expired device token');
        }
      }
    }
    
    // Last resort: if the device already exists by name/hostname, allow re-registration
    // even without any token. This handles DB resets, token deletion, and fresh agent
    // installs on machines that were previously registered. Safe because the device
    // is already known to the system and a new token will be issued.
    if (!reregistrationAuthorized && !enrollmentToken && !allowOpenRegistration && deviceName) {
      const knownDevice = await Device.findOne({ name: deviceName }).lean().exec();
      if (knownDevice) {
        reregistrationAuthorized = true;
        logger.info({ deviceId: knownDevice._id.toString(), name: deviceName }, 'Re-registration authorized via known device name');
      }
    }
    
    if (!enrollmentToken && !allowOpenRegistration && !reregistrationAuthorized) {
      return errors.unauthorized(res, 'Enrollment token is required for device registration');
    }
    
    // Get IP from request or body
    const ip = ipAddress || req.ip || req.connection.remoteAddress || 'unknown';
    
    // If enrollmentToken provided, validate and consume it
    let tokenRow = null;
    let enrollmentRole = null;
    let enrollmentLab = null;
    if (enrollmentToken) {
      tokenRow = await DeviceToken.findOne({ token: enrollmentToken, revoked: false }).exec();
      if (!tokenRow) return errors.unauthorized(res, 'Invalid enrollment token');
      if (tokenRow.expiresAt && tokenRow.expiresAt < new Date()) return errors.unauthorized(res, 'Enrollment token expired');
      // capture role/lab from token metadata, then mark as revoked to make it one-time
      enrollmentRole = tokenRow.role || null;
      enrollmentLab = tokenRow.lab || null;
      tokenRow.revoked = true;
      await tokenRow.save();
    }

    // Find or create device
    let device = await Device.findOne({ name: deviceName });
    
    if (device) {
      // Update existing device - ALWAYS update IP for DHCP environments
      device.ip = ip.replace('::ffff:', ''); // Update IP on every reconnection
      device.lastSeen = new Date();
      device.isOnline = true;
      device.platform = devicePlatform || device.platform;
      device.osVersion = osVersion || device.osVersion;
      device.macAddress = macAddress || device.macAddress;
      device.username = username || device.username;
      device.agentVersion = version || device.agentVersion;
      // If enrollment token specified role/lab, apply
      if (enrollmentRole) device.role = enrollmentRole;
      if (enrollmentLab) device.lab = enrollmentLab;
      // If lab name sent from agent, use it (overrides enrollment token)
      if (lab) device.lab = lab;
      await device.save();
      // Invalidate device list cache so dashboard picks up the updated device status immediately
      try { deviceListCache.clear(); deviceCountCache.clear(); } catch (e) {}
      logger.info({ deviceId: device._id.toString() }, 'Existing device updated');
      // Publish SSE event for re-registration so dashboard updates in real-time
      try {
        publishChannel(`device:${device._id}`, { type: 'device_status', device: device.toObject ? device.toObject() : device });
      } catch (e) {}
      // Ensure a DB-backed device token exists for the agent to authenticate WS connections
      // This is CRITICAL - agent MUST have a valid deviceToken for WebSocket auth
      // First, revoke duplicate tokens — keep only the most recently created non-revoked one
      const activeTokens = await DeviceToken.find({ deviceId: device._id, revoked: false, isEnrollmentToken: { $ne: true } })
        .sort({ createdAt: -1 }).lean().exec();
      if (activeTokens.length > 1) {
        const idsToRevoke = activeTokens.slice(1).map(t => t._id);
        await DeviceToken.updateMany({ _id: { $in: idsToRevoke } }, { $set: { revoked: true, revokedAt: new Date() } });
        logger.info({ deviceId: device._id.toString(), revokedCount: idsToRevoke.length }, 'Revoked duplicate device tokens, keeping newest');
      }
      let devTokenRow = await DeviceToken.findOne({ deviceId: device._id, revoked: false, isEnrollmentToken: { $ne: true } }).lean().exec();
      if (!devTokenRow) {
        devTokenRow = await DeviceToken.create({ deviceId: device._id });
        logger.info({ deviceId: device._id.toString() }, 'New device token created for existing device');
      }
      
      // CRITICAL VERIFICATION: Ensure the token we're about to return can actually be
      // found by the auth middleware via { token, revoked: false }.
      // This catches edge cases: corrupted indexes, stale .lean() results, TTL deletions.
      const verifyRow = await DeviceToken.findOne({ token: devTokenRow.token, revoked: false }).lean().exec();
      if (!verifyRow) {
        logger.warn({ deviceId: device._id.toString(), tokenPrefix: devTokenRow.token?.substring(0, 8) }, 
          'Token verification FAILED — token found by deviceId but NOT by token value. Revoking all and creating fresh token.');
        // Revoke ALL existing tokens for this device to prevent confusion
        await DeviceToken.updateMany({ deviceId: device._id, revoked: false }, { $set: { revoked: true, revokedAt: new Date() } });
        // Create a completely fresh token
        devTokenRow = await DeviceToken.create({ deviceId: device._id });
        // Verify the fresh token too
        const freshVerify = await DeviceToken.findOne({ token: devTokenRow.token, revoked: false }).lean().exec();
        if (freshVerify) {
          logger.info({ deviceId: device._id.toString(), tokenPrefix: devTokenRow.token?.substring(0, 8) }, 'Fresh token created and verified successfully');
        } else {
          logger.error({ deviceId: device._id.toString() }, 'CRITICAL: Even fresh token failed verification — possible DB/index issue');
        }
      }
      
      await Log.create({ 
        deviceId: device._id, 
        type: 'status', 
        message: `Electron agent re-registered: ${deviceName}`,
        details: { 
          enrollmentTokenUsed: !!enrollmentToken,
          hasDeviceToken: !!devTokenRow?.token
        }
      });
      
      logger.info({ deviceId: device._id.toString() }, 'Returning deviceId to agent');
      return res.json({ 
        success: true, 
        deviceId: device._id.toString(), 
        device, 
        deviceToken: devTokenRow.token,
        data: { deviceId: device._id.toString(), device, deviceToken: devTokenRow.token },
        error: null
      });
    }
    
    // Create new device (lab field from agent or enrollment token)
    device = new Device({
      name: deviceName,
      ip: ip.replace('::ffff:', ''),
      status: 'online',
      isOnline: true,
      platform: devicePlatform,
      osVersion: osVersion || '',
      macAddress: macAddress || '',
      username: username || '',
      agentVersion: version || '1.0.0',
      lastSeen: new Date(),
      role: enrollmentRole || 'device',
      lab: lab || enrollmentLab || undefined
    });
    
    await device.save();
    // Invalidate device list cache so dashboard picks up the new device immediately
    try { deviceListCache.clear(); deviceCountCache.clear(); } catch (e) {}
    try {
      publishChannel(`device:${device._id}`, { type: 'device_status', device: device.toObject ? device.toObject() : device });
    } catch (e) {
      // best-effort notify
    }
    // Create a long-lived device token for the agent
    let devToken = await DeviceToken.create({ deviceId: device._id });
    // Verify the fresh token is findable by auth middleware
    const newTokenVerify = await DeviceToken.findOne({ token: devToken.token, revoked: false }).lean().exec();
    if (!newTokenVerify) {
      logger.error({ deviceId: device._id.toString(), tokenPrefix: devToken.token?.substring(0, 8) }, 
        'CRITICAL: Newly created token failed verification for new device');
    } else {
      logger.info({ deviceId: device._id.toString(), tokenPrefix: devToken.token?.substring(0, 8) }, 'New device token created and verified');
    }

    await Log.create({ 
      deviceId: device._id, 
      type: 'status', 
      message: `Electron agent registered: ${deviceName}`,
      details: {
        enrollmentTokenUsed: !!enrollmentToken,
        hasDeviceToken: !!devToken?.token,
        lab: device.lab,
        role: device.role
      }
    });

    logger.info({ deviceId: device._id.toString() }, 'New device registered with deviceToken');
    res.json({ 
      success: true, 
      deviceId: device._id, 
      device, 
      deviceToken: devToken.token,
      data: { deviceId: device._id, device, deviceToken: devToken.token },
      error: null
    });
  } catch (error) {
    logger.error({ error }, 'Electron agent registration error');
    return errors.internal(res, 'Failed to register device', { message: error.message });
  }
});

const checkPermission = require('../middleware/checkPermission');

// POST /api/devices/enroll - Generate one-time enrollment token
router.post('/enroll', checkPermission('device.enroll'), async (req, res) => {
  try {
    const { requestedBy, ttlSeconds = 300, role, lab } = req.body; // default 5 minutes

    // Require adminAuth middleware to reach here. Create an enrollment token that may include role/lab metadata.
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const token = await DeviceToken.create({ deviceId: null, expiresAt, role: role || 'device', lab: lab || undefined });

    await Log.create({ type: 'enroll', message: `Enrollment token issued by ${requestedBy || 'unknown'}`, details: { token: token.token, expiresAt, role: token.role, lab: token.lab } });
    try { await auditLogService.log(req.user, 'device.enroll', { id: token.token, type: 'enrollment' }, { ttlSeconds, role: token.role, lab: token.lab }); } catch (e) {}

    res.json({ success: true, enrollmentToken: token.token, expiresAt, role: token.role, lab: token.lab });
  } catch (error) {
    logger.error({ error }, 'Enroll token creation error');
    res.status(500).json({ error: 'failed_to_create_enrollment_token' });
  }
});

// POST /api/devices/:id/token/rotate - rotate device token (admin)
router.post('/:id/token/rotate', checkPermission('device.token.rotate'), async (req, res) => {
  try {
    const deviceId = req.params.id;
    const oldTokens = await DeviceToken.updateMany({ deviceId, revoked: false }, { revoked: true });
    const newToken = await DeviceToken.create({ deviceId });
    await Log.create({ deviceId, type: 'token', message: 'Device token rotated' });
    try { await auditLogService.log(req.user, 'device.token.rotate', { id: deviceId, type: 'device' }, { newToken: newToken.token }); } catch (e) {}
    res.json({ success: true, token: newToken.token });
  } catch (error) {
    logger.error({ error }, 'Token rotate error');
    res.status(500).json({ error: 'failed_to_rotate_token' });
  }
});

// POST /api/devices/:id/token/revoke - revoke all device tokens
router.post('/:id/token/revoke', checkPermission('device.token.revoke'), async (req, res) => {
  try {
    const deviceId = req.params.id;
    await DeviceToken.updateMany({ deviceId }, { revoked: true });
    await Log.create({ deviceId, type: 'token', message: 'Device tokens revoked' });
    try { await auditLogService.log(req.user, 'device.token.revoke', { id: deviceId, type: 'device' }, {}); } catch (e) {}
    res.json({ success: true });
  } catch (error) {
    logger.error({ error }, 'Token revoke error');
    res.status(500).json({ error: 'failed_to_revoke_tokens' });
  }
});

// POST /api/devices/:id/heartbeat - protected by device token
// Batched: individual heartbeats are queued and flushed via bulkWrite every 2s.
// At 100 devices this reduces ~5-10 individual writes/sec to ~1 bulk write.
router.post('/:id/heartbeat', authDevice, async (req, res) => {
  try {
    const deviceId = req.params.id;
    const now = new Date();
    const { activeWindow, attention } = req.body;
    
    const updateData = { 
      lastSeen: now,
      isOnline: true
    };
    
    // Active window tracking
    if (activeWindow) {
      updateData['activeWindow.title'] = activeWindow.title || null;
      updateData['activeWindow.app'] = activeWindow.app || null;
      updateData['activeWindow.path'] = activeWindow.path || null;
      updateData['activeWindow.pid'] = activeWindow.pid || null;
      updateData['activeWindow.updatedAt'] = now;
    }
    
    // Attention tracking during broadcasts
    if (attention) {
      updateData['attention.isTracking'] = attention.isTracking !== undefined ? attention.isTracking : false;
      updateData['attention.isFocused'] = attention.isFocused !== undefined ? attention.isFocused : false;
      if (attention.focusPercentage !== undefined) updateData['attention.focusPercentage'] = attention.focusPercentage;
      if (attention.lastFocusChange) updateData['attention.lastFocusChange'] = new Date(attention.lastFocusChange);
      if (attention.totalFocusTime !== undefined) updateData['attention.totalFocusTime'] = attention.totalFocusTime;
      if (attention.totalUnfocusTime !== undefined) updateData['attention.totalUnfocusTime'] = attention.totalUnfocusTime;
    }
    
    // Queue for batched bulkWrite instead of individual findByIdAndUpdate
    heartbeatBatcher.queue(deviceId, updateData);
    
    // Respond immediately — the DB write happens asynchronously
    res.json({ success: true, timestamp: now });
  } catch (err) {
    logger.error({ error: err }, 'Heartbeat error');
    res.status(500).json({ error: 'internal' });
  }
});

// POST /api/devices - Create a new device or return existing (requires auth)
router.post('/', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { name, ip, status } = req.body;
    logger.info({ body: req.body }, 'Device registration attempt');
    if (!name || !ip) {
      return res.status(400).json({ error: 'name and ip are required' });
    }
    let device = await Device.findOne({ name, ip }).lean();
    if (device) {
      return res.status(200).json(device);
    }
    device = new Device({ name, ip, status });
    await device.save();
    await Log.create({ deviceId: device._id, type: 'status', message: `Device registered with status ${status || 'Off'}` });
    res.status(201).json(device);
  } catch (error) {
    logger.error({ error }, 'Device registration error');
    res.status(500).json({ error: 'Failed to register device' });
  }
});

// GET /api/devices - List all devices with enhanced status tracking and caching
// Authentication: Always requires valid JWT. Set ENABLE_DEV_ENDPOINTS=true to
// use optionalAuth (allows unauthenticated reads for local development only).
const enableDevEndpoints = (process.env.ENABLE_DEV_ENDPOINTS || '').toString().toLowerCase() === 'true';
const devicesAuthMiddleware = enableDevEndpoints ? optionalAuth : protect;
router.get('/', devicesAuthMiddleware, async (req, res) => {
  try {
    // Pagination support (default: page 1, limit 50)
    const page = parseInt(req.query.page) || 1;
    const limit = Math.min(parseInt(req.query.limit) || 50, 200); // Max 200 per page
    const skip = (page - 1) * limit;
    
    // Filter support with organization scoping
    const query = {};
    
    // MULTI-TENANT SECURITY: Add organization scope if user is authenticated
    // Superadmins can see all devices, others are scoped to their organization
    if (req.user && req.user.organizationId && req.user.role !== 'superadmin') {
      query.organizationId = req.user.organizationId;
    }
    
    if (req.query.isOnline !== undefined) {
      query.isOnline = req.query.isOnline === 'true';
    }
    if (req.query.lab) {
      query.lab = req.query.lab;
    }
    if (req.query.examMode !== undefined) {
      query.examMode = req.query.examMode === 'true';
    }
    if (req.query.search) {
      const safeSearch = escapeRegex(req.query.search);
      query.$or = [
        { name: { $regex: safeSearch, $options: 'i' } },
        { ip: { $regex: safeSearch, $options: 'i' } }
      ];
    }
    
    // Create cache key based on query params
    const cacheKey = `devices:${JSON.stringify({ query, page, limit })}`;
    
    // Try to get from cache first (for non-search queries)
    if (!req.query.search) {
      const cached = deviceListCache.get(cacheKey);
      if (cached) {
        return res.json(cached);
      }
    }
    
    // Deduplicate identical concurrent requests
    const result = await requestDeduplicator.dedupe(cacheKey, async () => {
      // Use .lean() for 40% faster performance + .select() to return only needed fields
      const [devices, total] = await Promise.all([
        Device.find(query)
          .select('name ip isOnline lastSeen firstSeen cpu memory diskUsage lab role examMode examName isLocked lockedBy lockReason group assignedTo assignedAt currentUser activeWindow attention')
          .sort({ lastSeen: -1 })
          .skip(skip)
          .limit(limit)
          .lean(), // Returns plain objects, 40% faster than Mongoose documents
        // Use cached count if available
        deviceCountCache.get(`count:${JSON.stringify(query)}`) || 
          Device.countDocuments(query).then(count => {
            deviceCountCache.set(`count:${JSON.stringify(query)}`, count);
            return count;
          })
      ]);
      
      const now = Date.now();
      const ONLINE_THRESHOLD = 30 * 1000; // 30 seconds
      
      // Compute status in-place (no spread operator, no toObject())
      devices.forEach(d => {
        const timeSinceLastSeen = now - new Date(d.lastSeen).getTime();
        d.isOnline = timeSinceLastSeen < ONLINE_THRESHOLD;
        d.uptime = d.isOnline && d.firstSeen 
          ? Math.floor((now - new Date(d.firstSeen).getTime()) / 1000) 
          : (d.uptime || 0);
        d.timeSinceLastSeen = timeSinceLastSeen;
        d.statusText = d.isOnline ? 'Online' : timeSinceLastSeen < 60000 ? 'Recently Offline' : 'Offline';
      });
      
      return {
        devices,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
          hasNext: page < Math.ceil(total / limit),
          hasPrev: page > 1
        }
      };
    });
    
    // Cache the result (except for search queries which are unique)
    if (!req.query.search) {
      deviceListCache.set(cacheKey, result);
    }
    
    res.json(result);
  } catch (error) {
    logger.error({ error }, 'Error fetching devices');
    return errors.internal(res, 'Failed to fetch devices');
  }
});

// SSE stream for device updates (real-time). Clients can subscribe to receive
// device status updates pushed from Redis pub/sub or local emitter when Redis
// is not configured.
const MAX_SSE_SUBSCRIBERS = 200; // Hard cap to prevent unbounded memory growth
const sseDeviceSubscribers = new Set();
let sseDevicePingInterval = null;

function startDeviceSsePing() {
  if (sseDevicePingInterval) return;
  sseDevicePingInterval = setInterval(() => {
    for (const resStream of sseDeviceSubscribers) {
      try { resStream.write(': ping\n\n'); } catch (e) {}
    }
    if (sseDeviceSubscribers.size === 0) {
      clearInterval(sseDevicePingInterval);
      sseDevicePingInterval = null;
    }
  }, 15000);
}

// Forward redisEmitter messages to SSE subscribers (throttled per device)
redisEmitter.on('message', ({ deviceId, payload }) => {
  try {
    const data = JSON.stringify({ deviceId, payload });
    sseThrottle.throttledPush(String(deviceId), data, sseDeviceSubscribers);
  } catch (e) {
    logger.error({ error: e }, 'Error forwarding device update to SSE subscribers');
  }
});

// GET /api/devices/stream - SSE endpoint for dashboard clients
// SSE (EventSource) does not support custom headers, so we accept token via query param
router.get('/stream', (req, res) => {
  // Authenticate via query parameter token (EventSource can't set headers)
  // Authentication is enforced in ALL environments. Set ALLOW_UNAUTHENTICATED_SSE=true to bypass.
  const token = req.query.token;
  const allowUnauthSSE = process.env.ALLOW_UNAUTHENTICATED_SSE === 'true';
  if (token) {
    try {
      jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
    } catch (err) {
      if (allowUnauthSSE) {
        logger.warn({ err: err.message }, 'SSE stream: invalid token — allowed by ALLOW_UNAUTHENTICATED_SSE');
      } else {
        return res.status(401).json({ error: 'Invalid or expired authentication token' });
      }
    }
  } else if (!allowUnauthSSE) {
    return res.status(401).json({ error: 'Authentication required. Pass ?token=JWT' });
  }

  // Enforce hard cap on SSE subscribers BEFORE sending headers
  if (sseDeviceSubscribers.size >= MAX_SSE_SUBSCRIBERS) {
    logger.warn({ size: sseDeviceSubscribers.size }, 'SSE subscriber limit reached, rejecting new connection');
    return res.status(503).json({ error: 'Too many SSE subscribers. Try again later.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders && res.flushHeaders();

  try { if (req.socket && typeof req.socket.setTimeout === 'function') req.socket.setTimeout(0); } catch (e) {}
  try { res.write('retry: 15000\n\n'); } catch (e) {}

  sseDeviceSubscribers.add(res);
  startDeviceSsePing();
  logger.info({ totalSubscribers: sseDeviceSubscribers.size }, 'New device SSE subscriber connected');

  req.on('close', () => {
    sseDeviceSubscribers.delete(res);
    try { res.end(); } catch (_) {}
    logger.info({ totalSubscribers: sseDeviceSubscribers.size }, 'Device SSE subscriber disconnected');
  });
});

/**
 * @route   GET /api/devices/active-shutdowns
 * @desc    Get active shutdown commands for monitoring
 * @access  Private
 * NOTE: Must be defined BEFORE /:id route to avoid being caught as a device ID
 */
router.get('/active-shutdowns', protect, async (req, res) => {
  try {
    const organizationId = req.user?.organizationId;
    
    // Get pending shutdown commands from the last hour
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    
    const activeShutdowns = await Command.find({
      command: 'shutdown_system',
      status: { $in: ['pending', 'acknowledged'] },
      createdAt: { $gte: oneHourAgo }
    }).populate('deviceId', 'name hostname isOnline organizationId').lean();
    
    // Filter by organization if user is not superadmin
    const filteredShutdowns = activeShutdowns.filter(cmd => {
      if (!cmd.deviceId) return false;
      if (req.user?.role === 'superadmin') return true;
      return cmd.deviceId.organizationId?.toString() === organizationId?.toString();
    });
    
    const result = filteredShutdowns.map(cmd => ({
      id: cmd._id,
      deviceId: cmd.deviceId?._id,
      deviceName: cmd.deviceId?.name,
      hostname: cmd.deviceId?.hostname,
      isOnline: cmd.deviceId?.isOnline,
      status: cmd.status,
      delay: cmd.params?.delay || 0,
      force: cmd.params?.force || false,
      message: cmd.params?.message,
      createdAt: cmd.createdAt,
      estimatedShutdownAt: new Date(cmd.createdAt.getTime() + (cmd.params?.delay || 0) * 1000)
    }));
    
    res.json({
      success: true,
      activeShutdowns: result,
      count: result.length
    });
  } catch (error) {
    logger.error({ error }, 'Error fetching active shutdowns');
    res.status(500).json({ success: false, error: 'Failed to fetch active shutdowns' });
  }
});

/**
 * @route   GET /api/devices/stats
 * @desc    Get system statistics
 * @access  Public (uses optionalAuth for context)
 * NOTE: Must be defined BEFORE /:id route to avoid being caught as a device ID
 */
router.get('/stats', protect, async (req, res) => {
  try {
    // Build query with organization scoping for multi-tenancy
    const query = {};
    if (req.user && req.user.organizationId && req.user.role !== 'superadmin') {
      query.organizationId = req.user.organizationId;
    }
    
    // Only select needed fields — avoid fetching large arrays like processes, installedApplications
    const devices = await Device.find(query)
      .select('_id isOnline cpu memory')
      .lean();
    const logQuery = { ...query };
    // If we have devices, filter logs by those device IDs
    if (query.organizationId) {
      const deviceIds = devices.map(d => d._id);
      logQuery.deviceId = { $in: deviceIds };
    }
    delete logQuery.organizationId; // Log model may not have this field
    const recentLogCount = await Log.countDocuments(logQuery);
    
    const onlineDevices = devices.filter(d => d.isOnline);
    const stats = {
      totalDevices: devices.length,
      onlineDevices: onlineDevices.length,
      offlineDevices: devices.length - onlineDevices.length,
      recentLogs: Math.min(recentLogCount, 100),
      averageCPU: onlineDevices.length > 0 ? onlineDevices.reduce((sum, d) => sum + (d.cpu || 0), 0) / onlineDevices.length : 0,
      averageMemory: onlineDevices.length > 0 ? onlineDevices.reduce((sum, d) => sum + (d.memory || 0), 0) / onlineDevices.length : 0
    };
    
    res.json(stats);
  } catch (error) {
    logger.error({ error }, 'Stats error');
    res.status(500).json({ error: 'Failed to get system statistics' });
  }
});

/**
 * @route   GET /api/devices/admin-ip
 * @desc    Get the admin device's IP address for agents to connect
 * @access  Public
 * NOTE: Must be defined BEFORE /:id route to avoid being caught as a device ID
 */
router.get('/admin-ip', (req, res) => {
  // Allow overriding the admin IP via an environment variable for deployments
  const configured = process.env.ADMIN_IP;
  if (configured && configured.length > 0) {
    return res.json({ adminIp: configured });
  }

  const interfaces = os.networkInterfaces();
  let ip = 'localhost';
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ip = iface.address;
        break;
      }
    }
  }
  res.json({ adminIp: ip });
});

// ============================================================================
// DEVICE GROUPS ENDPOINTS - Must be before /:id route
// ============================================================================

// GET /api/devices/groups - Get all unique device groups
router.get('/groups', protect, async (req, res) => {
  try {
    // Get device count per group
    const groupCounts = await Device.aggregate([
      { $match: { group: { $exists: true, $ne: '' } } },
      { $group: { _id: '$group', count: { $sum: 1 }, onlineCount: { $sum: { $cond: ['$isOnline', 1, 0] } } } },
      { $sort: { _id: 1 } }
    ]);
    
    // Build response with counts
    const groupsWithCounts = groupCounts.map(g => ({
      name: g._id,
      deviceCount: g.count,
      onlineCount: g.onlineCount
    }));
    
    res.json({
      success: true,
      groups: groupsWithCounts,
      total: groupsWithCounts.length
    });
  } catch (error) {
    logger.error({ error }, 'Get groups error');
    return res.status(500).json({ error: 'Failed to get device groups' });
  }
});

// POST /api/devices/groups - Create or rename a group
router.post('/groups', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { name, oldName } = req.body;
    
    if (!name || typeof name !== 'string' || name.trim() === '') {
      return res.status(400).json({ error: 'Group name is required' });
    }
    
    const trimmedName = name.trim();
    
    // If oldName is provided, rename the group
    if (oldName && typeof oldName === 'string') {
      const result = await Device.updateMany(
        { group: oldName },
        { $set: { group: trimmedName } }
      );
      
      return res.json({
        success: true,
        message: `Renamed group "${oldName}" to "${trimmedName}"`,
        modifiedCount: result.modifiedCount
      });
    }
    
    // For new groups, we just return success - groups are created implicitly when devices are assigned
    res.json({
      success: true,
      message: `Group "${trimmedName}" created. Assign devices to this group to populate it.`,
      group: trimmedName
    });
  } catch (error) {
    logger.error({ error }, 'Create/rename group error');
    return res.status(500).json({ error: 'Failed to create/rename group' });
  }
});

// DELETE /api/devices/groups/:name - Delete a group (removes group from all devices)
router.delete('/groups/:name', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const groupName = req.params.name;
    
    if (!groupName) {
      return res.status(400).json({ error: 'Group name is required' });
    }
    
    // Remove group from all devices that have it
    const result = await Device.updateMany(
      { group: groupName },
      { $set: { group: '' } }
    );
    
    if (result.matchedCount === 0) {
      return res.status(404).json({ error: 'Group not found or no devices in group' });
    }
    
    res.json({
      success: true,
      message: `Deleted group "${groupName}" and unassigned ${result.modifiedCount} devices`,
      modifiedCount: result.modifiedCount
    });
  } catch (error) {
    logger.error({ error }, 'Delete group error');
    return res.status(500).json({ error: 'Failed to delete group' });
  }
});

// ============================================================================

// GET /api/devices/:id - Get single device by ID
router.get('/:id', protect, async (req, res) => {
  try {
    const { id } = req.params;
    
    // Validate MongoDB ObjectId
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: 'Invalid device ID format' });
    }
    
    const device = await Device.findById(id).lean();
    
    if (!device) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }
    
    // Compute online status
    const now = Date.now();
    const ONLINE_THRESHOLD = 30 * 1000;
    const timeSinceLastSeen = now - new Date(device.lastSeen).getTime();
    device.isOnline = timeSinceLastSeen < ONLINE_THRESHOLD;
    device.statusText = device.isOnline ? 'Online' : timeSinceLastSeen < 60000 ? 'Recently Offline' : 'Offline';
    
    res.json({ success: true, device });
  } catch (error) {
    logger.error({ error }, 'Error fetching device');
    res.status(500).json({ success: false, error: 'Failed to fetch device' });
  }
});

/**
 * @route   POST /api/devices/bulk-installed-apps
 * @desc    Return aggregated installed applications across multiple devices (de-duplicated)
 * @access  Private
 * body: { deviceIds: string[] }   – required list of device _id values
 * Query params:
 *   ?filter=user  — (default) return only user-facing applications
 *   ?filter=all   — return everything the agents reported
 */
router.post('/bulk-installed-apps', protect, async (req, res) => {
  try {
    const { deviceIds } = req.body || {};
    if (!Array.isArray(deviceIds) || deviceIds.length === 0) {
      return res.status(400).json({ success: false, error: 'deviceIds must be a non-empty array' });
    }
    const filter = (req.query.filter || 'user').toLowerCase();
    // Limit batch to 200 devices to prevent overload
    const ids = deviceIds.slice(0, 200).filter(id => mongoose.Types.ObjectId.isValid(id));
    if (ids.length === 0) {
      return res.status(400).json({ success: false, error: 'No valid device IDs provided' });
    }
    const devices = await Device.find({ _id: { $in: ids } })
      .select('installedApplications name deviceId')
      .lean();

    // Aggregate unique apps across all devices (keyed by lowercase name)
    const appsMap = new Map();
    for (const dev of devices) {
      const apps = Array.isArray(dev.installedApplications) ? dev.installedApplications : [];
      for (const a of apps) {
        const name = (a.name || '').trim();
        if (!name) continue;
        if (filter !== 'all' && _isSystemApp(name)) continue;
        const key = name.toLowerCase();
        if (!appsMap.has(key)) {
          appsMap.set(key, { name, version: a.version || '', publisher: a.publisher || '', path: a.path || '', deviceCount: 0 });
        }
        appsMap.get(key).deviceCount++;
      }
    }

    const applications = Array.from(appsMap.values()).sort((a, b) => a.name.localeCompare(b.name));
    return res.json({
      success: true,
      applications,
      totalApps: applications.length,
      devicesQueried: devices.length,
    });
  } catch (error) {
    logger.error({ error }, 'Error fetching bulk installed applications');
    res.status(500).json({ success: false, error: 'Failed to fetch installed applications' });
  }
});

/**
 * @route   GET /api/devices/:id/installed-apps
 * @desc    Return installed applications reported by the device agent
 * @access  Private
 * Query params:
 *   ?filter=user  — (default) return only user-facing applications
 *   ?filter=all   — return everything the agent reported
 */

// Server-side system app filter — defense-in-depth alongside agent filtering
const _SYSTEM_APP_EXACT = new Set([
  'cortana', 'copilot', 'widgets', 'get help', 'gethelp', 'get started',
  'tips', 'people', 'maps', 'weather', 'news', 'your phone', 'phone link',
  'quick assist', 'feedback hub', 'mixed reality portal', 'mixed reality viewer',
  'xbox', 'xbox game bar', 'xbox console companion', 'xbox identity provider',
  'game bar', 'game services', 'gaming services',
  'microsoft store', 'store experience host', 'store purchase app',
  'windows security', 'windows defender', 'windows firewall',
  'settings', 'control panel', 'device manager', 'resource monitor',
  'event viewer', 'registry editor', 'services',
  'disk management', 'disk cleanup', 'connect', 'clipboard',
  'narrator', 'magnifier', 'on-screen keyboard', 'ease of access',
  'character map', 'steps recorder', 'system information', 'system configuration',
  'web media extensions', 'webp image extensions', 'heif image extensions',
  'hevc video extensions', 'av1 video extension', 'vp9 video extensions',
  'raw image extension', 'media extensions', 'hei fi ma ge ex te ns io n',
  'app installer', 'desktop app installer',
  'windows package manager source', 'widgets platform runtime',
  'windows web experience pack', 'application compatibility',
  'crossdevice', 'cross device', 'print 3d', '3d viewer', '3d builder', 'paint 3d',
  'dolby audio', 'dolby access', 'realtek audio console',
  'windows subsystem for linux', 'wsl', 'microsoft solitaire collection',
]);
const _SYSTEM_APP_PATTERNS = [
  /^update for /i, /hotfix/i, /security update/i, /service pack/i,
  /^microsoft visual c\+\+ 20/i, /redistributable/i,
  /\.net framework/i, /windows sdk/i, /windows driver/i, /microsoft \.net/i,
  /^osfx_/i, /^kb\d/i,
  /extension$/i, /extensions$/i, /\bdriver\b/i, /\bcodec\b/i, /\bframework\b/i,
  /\bruntime\b/i,
  /^(intel|amd|nvidia|realtek|dolby|qualcomm|broadcom)\b/i,
];
function _isSystemApp(name) {
  const lower = (name || '').toLowerCase().trim();
  if (!lower || lower.length <= 3) return true;
  if (_SYSTEM_APP_EXACT.has(lower)) return true;
  for (const p of _SYSTEM_APP_PATTERNS) { if (p.test(lower)) return true; }
  return false;
}

router.get('/:id/installed-apps', protect, async (req, res) => {
  try {
    const { id } = req.params;
    const filter = (req.query.filter || 'user').toLowerCase();
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: 'Invalid device ID' });
    }
    const device = await Device.findById(id)
      .select('installedApplications name deviceId')
      .lean();
    if (!device) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }
    let apps = Array.isArray(device.installedApplications) ? device.installedApplications : [];
    // Apply server-side user-app filter unless caller explicitly asks for all
    if (filter !== 'all') {
      apps = apps.filter(a => !_isSystemApp(a.name));
    }
    return res.json({
      success: true,
      deviceId: device._id,
      deviceName: device.name || device.deviceId,
      applications: apps.map(a => ({
        name: a.name || '',
        version: a.version || '',
        publisher: a.publisher || '',
        path: a.path || '',
        lastSeen: a.lastSeen || null,
      })),
      count: apps.length,
    });
  } catch (error) {
    logger.error({ error }, 'Error fetching installed applications');
    res.status(500).json({ success: false, error: 'Failed to fetch installed applications' });
  }
});

/**
 * @route   GET /api/devices/:id/activity-summary
 * @desc    Aggregate device activity into a concise summary for export/UI
 * @access  Private
 * Query params: start (ISO), end (ISO)
 */
router.get('/:id/activity-summary', protect, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ success: false, error: 'Invalid device ID' });

    const start = req.query.start ? new Date(req.query.start) : new Date(Date.now() - 1000 * 60 * 60 * 24); // default 24h
    const end = req.query.end ? new Date(req.query.end) : new Date();
    const revealRaw = String(req.query.revealRaw || '').trim() === '1';
    const username = req.query.username;

    // If revealRaw requested, require admin role
    if (revealRaw) {
      const user = req.user;
      if (!user || !(user.role === 'admin' || user.role === 'superadmin')) {
        return res.status(403).json({ success: false, error: 'forbidden' });
      }
    }

    // Attempt to serve from Redis cache to avoid expensive aggregation
    try {
      const clients = getRedisClients();
      const redisClient = clients && (clients.publisher || clients.client);
      if (redisClient) {
        const cacheKey = `activity:summary:${id}:${start.toISOString()}:${end.toISOString()}:${revealRaw ? '1' : '0'}:${username || 'na'}`;
        try {
          const cached = await redisClient.get(cacheKey);
          if (cached) {
            const cachedObj = JSON.parse(cached);
            return res.json(Object.assign({ success: true, deviceId: id, range: { start, end } }, cachedObj));
          }
        } catch (e) {
          // ignore cache read errors
        }
      }
    } catch (e) {
      // best-effort
    }

    // Build match clause
    const match = {
      timestamp: { $gte: start, $lte: end }
    };

    // Support username aggregation: if username given, aggregate across all devices for that user
    if (username) {
      const devicesForUser = await Device.find({ $or: [{ currentUser: username }, { assignedTo: username }] }).select('_id').lean();
      const ids = devicesForUser.map(d => d._id);
      if (ids.length === 0) return res.json({ success: true, deviceId: id, range: { start, end }, summary: { startTime: null, endTime: null, domains: [], domainHashes: [], applications: [], usbDevices: [], screenTimePerApp: [], shutdownTime: null } });
      match.deviceId = { $in: ids };
    } else {
      match.deviceId = new mongoose.Types.ObjectId(id);
    }

    // Basic aggregates: startTime, lastTime, distinct domains & domainHashes, apps
    // Collect a broader set of potential application name fields so
    // Windows/process reports (which may use details.name or details.ProcessName)
    // are captured as part of the applications summary.
    const agg = await ActivityEvent.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          firstSeen: { $min: '$timestamp' },
          lastSeen: { $max: '$timestamp' },
          domains: { $addToSet: '$details.domain' },
          domainHashes: { $addToSet: '$details.domainHash' },
          apps_app: { $addToSet: '$details.app' },
          apps_name: { $addToSet: '$details.name' },
          apps_foreground: { $addToSet: '$details.foregroundApp' },
          apps_processName: { $addToSet: '$details.processName' },
          apps_application: { $addToSet: '$details.application' }
        }
      }
    ]).exec();

    // Merge the various application fields, normalize and dedupe
    const appsSet = new Set();
    if (agg && agg[0]) {
      const a = agg[0];
      const pushArr = (arr) => { try { if (Array.isArray(arr)) { for (const v of arr) if (v) appsSet.add(String(v)); } } catch (e) {} };
      pushArr(a.apps_app);
      pushArr(a.apps_name);
      pushArr(a.apps_foreground);
      pushArr(a.apps_processName);
      pushArr(a.apps_application);

      const applicationsRaw = Array.from(appsSet).sort();
      // Normalize application/process names to friendly app labels and dedupe
      const applications = Array.from(new Set(applicationsRaw.map(x => normalizeAppName(x)).filter(Boolean))).sort();

      const summary = {
        startTime: a.firstSeen || null,
        endTime: a.lastSeen || null,
        domains: (a.domains || []).filter(Boolean),
        domainHashes: (a.domainHashes || []).filter(Boolean),
        applications
      };
      // assign to transient computed summary
      var _computedSummary = summary;
    } else {
      var _computedSummary = { startTime: null, endTime: null, domains: [], domainHashes: [], applications: [] };
    }

    // USB devices seen
    const usbAgg = await ActivityEvent.aggregate([
      { $match: match },
      { $match: { $or: [ { type: 'usb' }, { 'details.usbInserted': true }, { 'details.usbDevice': { $exists: true } } ] } },
      { $group: { _id: '$details.usbDevice', lastSeen: { $max: '$timestamp' } } }
    ]).exec();
    // use computed summary as base
    const summary = _computedSummary;
    summary.usbDevices = usbAgg.map(u => ({ name: (u._id && (u._id.name || u._id)) || u._id, lastSeen: u.lastSeen }));

    // Screen time per app (sum details.duration where present)
    const screenAgg = await ActivityEvent.aggregate([
      { $match: match },
      { $match: { 'details.duration': { $exists: true, $gt: 0 }, 'details.app': { $exists: true } } },
      { $group: { _id: '$details.app', totalMs: { $sum: '$details.duration' } } },
      { $sort: { totalMs: -1 } }
    ]).exec();
    summary.screenTimePerApp = screenAgg.map(s => ({ app: normalizeAppName(s._id) || s._id, totalMs: s.totalMs }));

    // Shutdown events - try to find explicit shutdown activity or command logs
    const shutdownEvent = await ActivityEvent.findOne(Object.assign({}, match, { type: { $in: ['system', 'lifecycle'] }, 'details.action': 'shutdown' })).sort({ timestamp: -1 }).lean();
    if (shutdownEvent) summary.shutdownTime = shutdownEvent.timestamp;
    else {
      const shutdownCmd = await Command.findOne({ deviceId: id, command: 'shutdown_system' }).sort({ createdAt: -1 }).lean();
      summary.shutdownTime = shutdownCmd ? shutdownCmd.createdAt : null;
    }

    // Ensure start time has a fallback to device.firstSeen (only when single device)
    if (!summary.startTime && !username) {
      const device = await Device.findById(id).select('firstSeen').lean();
      if (device && device.firstSeen) summary.startTime = device.firstSeen;
    }

    // If admin requested revealRaw, include raw domains array; otherwise clear domains to preserve privacy
    if (!revealRaw) {
      summary.domains = [];
    }

    // Try to cache the summary in Redis for short TTL
    try {
      const clients = getRedisClients();
      const redisClient = clients && (clients.publisher || clients.client);
      if (redisClient) {
        const cacheKey = `activity:summary:${id}:${start.toISOString()}:${end.toISOString()}:${revealRaw ? '1' : '0'}:${username || 'na'}`;
        try {
          await redisClient.setEx(cacheKey, 60, JSON.stringify({ summary })); // cache 60s
        } catch (e) {
          // ignore cache write errors
        }
      }
    } catch (e) {}

    res.json({ success: true, deviceId: id, range: { start, end }, summary });
  } catch (error) {
    logger.error({ error }, 'Activity summary error');
    res.status(500).json({ success: false, error: 'Failed to compute activity summary' });
  }
});

// GET /api/devices/:id/logs - Get device history
router.get('/:id/logs', protect, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = Math.min(parseInt(req.query.limit) || 50, 200);
    const skip = (page - 1) * limit;
    
    const query = { deviceId: req.params.id };
    if (req.query.type) {
      query.type = req.query.type;
    }
    
    const [logs, total] = await Promise.all([
      Log.find(query)
        .sort({ timestamp: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Log.countDocuments(query)
    ]);
    
    res.json({
      logs,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    logger.error({ error }, 'Error fetching device logs');
    res.status(500).json({ error: 'Failed to fetch logs' });
  }
});



// POST /api/devices/:id/status - Update device status with enhanced tracking
// Protected by device token (x-device-token header)
router.post('/:id/status', authDevice, async (req, res) => {
  try {
    // Handle diff payloads from agent: { diff: true, changes: { ... } }
    const bodyData = (req.body.diff === true && req.body.changes) ? req.body.changes : req.body;
    const { status, cpu, memory, processes, diskUsage, networkStats, uptime, network, foregroundApp, foregroundWindowTitle, activeWindow } = bodyData;
    const now = new Date();
    const update = { 
      lastSeen: now,
      isOnline: true
    };
    
    if (status) update.status = status;
    if (cpu !== undefined) update.cpu = cpu;
    // Handle memory as either a Number (percentage) or Object { total, used, free }
    if (memory !== undefined) {
      if (typeof memory === 'object' && memory !== null && memory.total) {
        update.memory = Math.round((memory.used / memory.total) * 100);
      } else {
        update.memory = Number(memory) || 0;
      }
    }
    if (diskUsage !== undefined) update.diskUsage = diskUsage;
    // Accept both legacy `networkStats` and new `network` envelope from agents
    if (networkStats !== undefined) update.networkStats = networkStats;
    else if (network !== undefined) {
      // network expected shape: { rx, tx }
      try {
        update.networkStats = {
          bytesReceived: Number(network.rx || 0),
          bytesSent: Number(network.tx || 0)
        };
      } catch (e) {}
    }
    if (uptime !== undefined) update.uptime = uptime;
    if (processes !== undefined) update.processes = processes;
    // Accept installed applications reported by agents (best-effort)
    if (Array.isArray(bodyData.installedApplications)) {
      try {
        const apps = (bodyData.installedApplications || []).map(a => {
          return {
            name: a && a.name ? String(a.name).trim() : null,
            version: a && a.version ? String(a.version).trim() : null,
            publisher: a && a.publisher ? String(a.publisher).trim() : null,
            path: a && a.path ? String(a.path).trim() : null,
            lastSeen: new Date()
          };
        }).filter(x => x.name);
        if (apps.length) update.installedApplications = apps;
      } catch (e) {
        // best-effort: ignore malformed installedApplications
      }
    }
    // Update active window info if agent provides it
    try {
      if (foregroundApp !== undefined || foregroundWindowTitle !== undefined) {
        update.activeWindow = update.activeWindow || {};
        if (foregroundWindowTitle !== undefined) update.activeWindow.title = foregroundWindowTitle;
        if (foregroundApp !== undefined) update.activeWindow.app = foregroundApp;
        update.activeWindow.updatedAt = now;
      }
      // Also accept activeWindow sent directly as an object { app, title, pid, path }
      if (activeWindow && typeof activeWindow === 'object') {
        update.activeWindow = update.activeWindow || {};
        if (activeWindow.app !== undefined) update.activeWindow.app = activeWindow.app;
        if (activeWindow.title !== undefined) update.activeWindow.title = activeWindow.title;
        if (activeWindow.pid !== undefined) update.activeWindow.pid = activeWindow.pid;
        if (activeWindow.path !== undefined) update.activeWindow.path = activeWindow.path;
        update.activeWindow.updatedAt = now;
      }
    } catch (e) {}
    
    // Use aggregation pipeline update to set firstSeen atomically only if null
    // This avoids the extra findById query on every heartbeat
    // For the firstSeen field, we need to check if it exists first
    const deviceId = req.params.id;
    
    // Check if this is the first time we see this device (firstSeen not set)
    // Queue the status update for batched bulkWrite for better throughput
    // The aggregation pipeline $ifNull can't be used in bulkWrite, so we handle firstSeen separately
    const flatUpdate = {};
    for (const [key, value] of Object.entries(update)) {
      if (key === 'activeWindow' && typeof value === 'object') {
        // Flatten nested activeWindow for $set in bulkWrite
        for (const [awKey, awVal] of Object.entries(value)) {
          flatUpdate[`activeWindow.${awKey}`] = awVal;
        }
      } else {
        flatUpdate[key] = value;
      }
    }
    
    // Queue for batched bulkWrite — responds to agent immediately
    statusBatcher.queue(deviceId, flatUpdate);
    
    // Set firstSeen only once (lightweight conditional update, non-blocking).
    // In-memory cache prevents repeated no-op queries for devices that already have firstSeen.
    if (!firstSeenCache.has(String(deviceId))) {
      Device.updateOne(
        { _id: deviceId, firstSeen: { $exists: false } },
        { $set: { firstSeen: now } }
      ).then(r => { if (r.matchedCount === 0) firstSeenCache.add(String(deviceId)); })
       .catch(() => {});
    }
    
    // Batch log entries instead of individual Log.create() on every status update.
    // At 100 devices this reduces ~10 individual inserts/sec to ~1 insertMany every 3s.
    logBatcher.queue({ 
      deviceId: deviceId, 
      type: 'status', 
      message: `Status update: CPU ${cpu || 'N/A'}%, Memory ${memory || 'N/A'}%, Processes ${processes ? processes.length : 0}`,
      details: { cpu, memory, diskUsage, uptime, processCount: processes ? processes.length : 0 }
    });
    // If agent reports a lifecycle event (closing/uninstall), create an audit log for security
    // These are rare events, so individual DB writes are acceptable here
    try {
      if (req.body && req.body.agentEvent) {
        const ev = String(req.body.agentEvent || '').toLowerCase();
        const eventName = ev === 'closed' ? 'agent.closed' : ev === 'uninstalled' ? 'agent.uninstalled' : `agent.${ev}`;
        await AuditLog.log({
          event: eventName,
          actor: { type: 'device', id: String(deviceId), deviceId: String(deviceId), ipAddress: req.ip || req.connection?.remoteAddress },
          target: { type: 'device', id: String(deviceId) },
          action: { method: 'agent', endpoint: '/api/devices/:id/status', status: req.body.agentEvent },
          metadata: { details: req.body.agentDetails || null },
          timestamp: new Date()
        });
        // If agent reports domain key installation, persist fingerprint and timestamp
        try {
          if (ev === 'domainkeyinstalled') {
            const details = req.body.agentDetails || {};
            if (details && details.keyFingerprint) {
              await Device.updateOne({ _id: deviceId }, { $set: { keyInstalledAt: new Date(), keyFingerprint: String(details.keyFingerprint) } });
            }
          }
        } catch (e) {
          // best-effort
        }
      }
    } catch (e) {
      // best-effort logging
      logger.warn({ error: e }, 'Failed to write agent audit log');
    }
    
    // Push real-time SSE update to dashboard subscribers (throttled per device)
    // Without throttling, 100 devices × 2 endpoints = 200 SSE pushes/cycle to every subscriber.
    // Throttle ensures max 1 push per device per second — latest data always delivered.
    try {
      const ssePayload = {
        _id: deviceId,
        cpu: update.cpu,
        memory: update.memory,
        diskUsage: update.diskUsage,
        isOnline: true,
        lastSeen: now,
        activeWindow: update.activeWindow,
        uptime: update.uptime
      };
      const sseData = JSON.stringify({ deviceId: String(deviceId), payload: ssePayload });
      sseThrottle.throttledPush(String(deviceId), sseData, sseDeviceSubscribers);
    } catch (e) {
      // best-effort SSE push
    }

    // Return minimal acknowledgement instead of full device document.
    // At 100 devices, returning the entire document (with processes[], installedApplications[])
    // wastes bandwidth — agents don't use the response body.
    res.json({ success: true, timestamp: now });
  } catch (error) {
    logger.error({ error }, 'Status update error');
    res.status(500).json({ error: 'Failed to update status' });
  }
});

// POST /api/devices/:id/activity - Agent posts activity events (foreground/process/network)
// Uses authDevice so agents can authenticate with device tokens
const VALID_ACTIVITY_TYPES = new Set([
  'foreground', 'network_domain', 'network_change',
  'usb_connected', 'usb_disconnected', 'usb',
  'process_start', 'process_stop',
  'tamper_attempt', 'application', 'login', 'logout', 'startup', 'shutdown'
]);
router.post('/:id/activity', authDevice, async (req, res) => {
  try {
    const device = await Device.findById(req.params.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });

    const { type, details = {}, timestamp } = req.body;
    if (!type) return res.status(400).json({ error: 'Missing event type' });
    // Validate event type to prevent arbitrary types
    if (typeof type !== 'string' || type.length > 64 || !VALID_ACTIVITY_TYPES.has(type)) {
      return res.status(400).json({ error: `Invalid event type: ${type}` });
    }
    // Limit details size to prevent oversized documents
    const detailsStr = JSON.stringify(details || {});
    if (detailsStr.length > 32768) {
      return res.status(400).json({ error: 'Event details too large (max 32KB)' });
    }
    // Validate timestamp if provided (within reasonable bounds: not older than 7 days, not future)
    if (timestamp) {
      const ts = new Date(timestamp).getTime();
      const now = Date.now();
      if (isNaN(ts) || ts < now - 7 * 24 * 3600 * 1000 || ts > now + 60000) {
        // Silently use server time for out-of-range timestamps
        req.body.timestamp = undefined;
      }
    }

    // Domain storage policy: allow raw domains by default for lab monitoring.
    // Set PACKET_CAPTURE_STRIP_RAW_DOMAINS=true to strip raw domain strings.
    try {
      if (type === 'network_domain' && details && typeof details.domain === 'string') {
        const stripRaw = process.env.PACKET_CAPTURE_STRIP_RAW_DOMAINS === 'true';
        if (stripRaw) {
          delete details.domain;
        }
      }
    } catch (e) {}

    // Persist domainHash separately for efficient indexing and privacy-preserving storage
    const createObj = { deviceId: device._id, type, details: details || {}, timestamp: timestamp ? new Date(timestamp) : Date.now() };
    try {
      if (details && typeof details.domainHash === 'string' && details.domainHash.length > 0) {
        createObj.domainHash = details.domainHash;
      }
    } catch (e) {}

    const ev = await ActivityEvent.create(createObj);

    // ── Real-time active window: when agent reports a foreground change,
    //    update device.activeWindow and push an SSE device-update so the
    //    dashboard DeviceCard refreshes immediately (not waiting for the
    //    next 30s status heartbeat). ──
    if (type === 'foreground' && details) {
      try {
        const appName = details.app || details.foregroundApp || details.name;
        if (appName) {
          const now = new Date();
          const awUpdate = { 'activeWindow.app': appName, 'activeWindow.updatedAt': now };
          if (details.title) awUpdate['activeWindow.title'] = details.title;
          if (details.path) awUpdate['activeWindow.path'] = details.path;
          if (details.pid) awUpdate['activeWindow.pid'] = details.pid;
          await Device.findByIdAndUpdate(device._id, { $set: awUpdate });

          // Push SSE device-update so dashboard gets it instantly
          const ssePayload = { _id: device._id, activeWindow: { app: appName, title: details.title || '', updatedAt: now } };
          const sseData = JSON.stringify({ deviceId: String(device._id), payload: ssePayload });
          for (const resStream of sseDeviceSubscribers) {
            try { resStream.write(`event: device-update\ndata: ${sseData}\n\n`); } catch (e) {}
          }
        }
      } catch (e) {
        logger.warn({ error: e }, 'Failed to update activeWindow from foreground activity event');
      }
    }

    // Also create a short Log entry for quick admin view
    try {
      await Log.create({ deviceId: device._id, type: `activity:${type}`, message: `Activity event: ${type}`, details: ev });
    } catch (e) {}

    // Publish activity event to pub/sub so SSE/ws subscribers receive it in real-time
    try {
      // normalize event for transport (lean-like)
      const transportEvent = Object.assign({}, ev.toObject ? ev.toObject() : ev);
      if (typeof redisIsReady === 'function' && redisIsReady()) {
        publishToDevice(String(device._id), { type: 'activity', event: transportEvent }).catch(() => {});
      } else {
        // No Redis: push directly to local SSE activity subscribers
        const subs = sseActivitySubscribers.get(String(device._id));
        if (subs && subs.size > 0) {
          const data = JSON.stringify(transportEvent);
          for (const resStream of subs) {
            try { resStream.write(`event: activity\ndata: ${data}\n\n`); } catch (e) {}
          }
        }
      }
    } catch (e) {
      // best-effort: don't fail ingestion if pubsub isn't available
    }

    // ── USB ALERT: broadcast to all dashboard SSE subscribers ──
    // When a USB device is connected or a USB violation occurs during exam mode,
    // push a real-time alert to the dashboard so admins see it immediately.
    try {
      const isUsbEvent = ['usb_connected', 'usb_violation_exam'].includes(type);
      if (isUsbEvent && sseDeviceSubscribers.size > 0) {
        const usbAlertData = JSON.stringify({
          deviceId: String(device._id),
          deviceName: device.name || device.deviceId || String(device._id),
          lab: device.lab || '',
          type,
          details: details || {},
          timestamp: ev.timestamp || new Date().toISOString()
        });
        for (const resStream of sseDeviceSubscribers) {
          try { resStream.write(`event: usb_alert\ndata: ${usbAlertData}\n\n`); } catch (e) {}
        }
        logger.info({ deviceId: String(device._id), type }, 'USB alert broadcast to dashboard SSE subscribers');
      }
    } catch (e) {
      // best-effort
    }

    res.json({ success: true, event: ev });
  } catch (error) {
    logger.error({ error }, 'Error ingesting activity event');
    res.status(500).json({ error: 'Failed to ingest activity event' });
  }
});

// --- SSE stream for real-time activity events per device ---
// Keyed by deviceId string → Set of response streams
const sseActivitySubscribers = new Map();
let sseActivityPingInterval = null;

function startActivitySsePing() {
  if (sseActivityPingInterval) return;
  sseActivityPingInterval = setInterval(() => {
    for (const [deviceId, subs] of sseActivitySubscribers.entries()) {
      for (const resStream of subs) {
        try { resStream.write(': ping\n\n'); } catch (e) {}
      }
      // Clean up empty sets
      if (subs.size === 0) sseActivitySubscribers.delete(deviceId);
    }
    if (sseActivitySubscribers.size === 0) {
      clearInterval(sseActivityPingInterval);
      sseActivityPingInterval = null;
    }
  }, 15000);
}

// Forward activity events from Redis pub/sub to activity SSE subscribers
redisEmitter.on('message', ({ deviceId, payload }) => {
  try {
    if (!payload || payload.type !== 'activity' || !payload.event) return;
    const subs = sseActivitySubscribers.get(String(deviceId));
    if (!subs || subs.size === 0) return;
    const data = JSON.stringify(payload.event);
    for (const resStream of subs) {
      try {
        resStream.write(`event: activity\ndata: ${data}\n\n`);
      } catch (e) {
        // broken stream, will be cleaned up on close
      }
    }
  } catch (e) {
    // ignore
  }
});

/**
 * @route   GET /api/devices/:id/activity/stream
 * @desc    SSE endpoint for real-time activity events on a specific device
 * @access  Private (auth required - accepts token via query param for EventSource compatibility)
 */
router.get('/:id/activity/stream', (req, res, next) => {
  // EventSource doesn't support custom headers, so accept token from query string
  if (!req.headers.authorization && req.query.token) {
    req.headers.authorization = `Bearer ${req.query.token}`;
  }
  next();
}, protect, (req, res) => {
  const deviceId = req.params.id;
  if (!deviceId || !mongoose.Types.ObjectId.isValid(deviceId)) {
    return res.status(400).json({ error: 'Invalid device ID' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders && res.flushHeaders();

  try { if (req.socket && typeof req.socket.setTimeout === 'function') req.socket.setTimeout(0); } catch (e) {}
  try { res.write('retry: 5000\n\n'); } catch (e) {}

  // Add this response to device-specific subscriber set
  if (!sseActivitySubscribers.has(deviceId)) {
    sseActivitySubscribers.set(deviceId, new Set());
  }
  sseActivitySubscribers.get(deviceId).add(res);
  startActivitySsePing();

  logger.info({ deviceId, totalSubscribers: sseActivitySubscribers.get(deviceId).size }, 'New activity SSE subscriber connected');

  req.on('close', () => {
    const subs = sseActivitySubscribers.get(deviceId);
    if (subs) {
      subs.delete(res);
      if (subs.size === 0) sseActivitySubscribers.delete(deviceId);
    }
    try { res.end(); } catch (_) {}
    logger.info({ deviceId }, 'Activity SSE subscriber disconnected');
  });
});

// Also push activity events to SSE subscribers when ingested locally (single-node, no Redis)
// Hook into the ingestion endpoint by exporting the subscriber map for use by the ingestion code
router._sseActivitySubscribers = sseActivitySubscribers;

/**
 * @route   GET /api/devices/:id/activity
 * @desc    Return paginated activity event timeline for a device (or username across devices)
 * @access  Private
 * Query params: start, end (ISO), page, limit, revealRaw (1 to include raw domains), username
 */
router.get('/:id/activity', protect, async (req, res) => {
  try {
    const { id } = req.params;
    const start = req.query.start ? new Date(req.query.start) : new Date(Date.now() - 1000 * 60 * 60 * 24);
    const end = req.query.end ? new Date(req.query.end) : new Date();
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(1000, Math.max(10, parseInt(req.query.limit) || 200));
    const skip = (page - 1) * limit;
    const revealRaw = String(req.query.revealRaw || '').trim() === '1';
    const username = req.query.username;

    // If revealRaw requested, require admin role
    if (revealRaw) {
      const user = req.user;
      if (!user || !(user.role === 'admin' || user.role === 'superadmin')) {
        return res.status(403).json({ success: false, error: 'forbidden' });
      }
    }

    const match = { timestamp: { $gte: start, $lte: end } };

    if (username) {
      const devicesForUser = await Device.find({ $or: [{ currentUser: username }, { assignedTo: username }] }).select('_id').lean();
      const ids = devicesForUser.map(d => d._id);
      if (ids.length === 0) return res.json({ success: true, events: [], pagination: { page, limit, total: 0 } });
      match.deviceId = { $in: ids };
    } else {
      if (!mongoose.Types.ObjectId.isValid(id)) return res.status(400).json({ success: false, error: 'Invalid device ID' });
      match.deviceId = new mongoose.Types.ObjectId(id);
    }

    // Query total count for pagination
    const total = await ActivityEvent.countDocuments(match);

    const docs = await ActivityEvent.find(match)
      .sort({ timestamp: 1 })
      .skip(skip)
      .limit(limit)
      .lean();

    // Normalize per-event fields for UI consumption
    const events = docs.map(ev => {
      const out = {
        _id: ev._id,
        timestamp: ev.timestamp,
        type: ev.type,
        deviceId: ev.deviceId,
        details: ev.details || {}
      };

      // Normalize application/process name into `appName` for easier UI display
      const cand = ev.details && (ev.details.app || ev.details.name || ev.details.processName || ev.details.application || ev.details.foregroundApp);
      const appName = normalizeAppName(cand) || null;
      if (appName) out.details.appName = appName;

      // For network events, include domain (or domainHash) depending on revealRaw
      if (ev.type && String(ev.type).startsWith('network')) {
        if (revealRaw && ev.details && ev.details.domain) out.details.domain = ev.details.domain;
        if (ev.domainHash && !out.details.domain) out.details.domainHash = ev.domainHash;
      }

      return out;
    });

    res.json({ success: true, events, pagination: { page, limit, total } });
  } catch (e) {
    logger.error({ error: e }, 'Error fetching activity timeline');
    res.status(500).json({ success: false, error: 'internal' });
  }
});

// POST /api/devices/:id/public-key - Device uploads its public key (PEM). Requires device auth.
router.post('/:id/public-key', authDevice, async (req, res) => {
  try {
    const deviceIdFromToken = req.deviceId;
    if (!deviceIdFromToken || String(deviceIdFromToken) !== String(req.params.id)) return res.status(403).json({ error: 'forbidden' });
    const { publicKey } = req.body || {};
    if (!publicKey || typeof publicKey !== 'string') return res.status(400).json({ error: 'publicKey required' });

    // Basic PEM validation
    if (!/-----BEGIN PUBLIC KEY-----/.test(publicKey) && !/-----BEGIN RSA PUBLIC KEY-----/.test(publicKey)) {
      return res.status(400).json({ error: 'invalid publicKey format' });
    }

    const device = await Device.findById(req.params.id);
    if (!device) return res.status(404).json({ error: 'Device not found' });

    device.publicKey = publicKey;
    // If server already has a domain HMAC key, encrypt and store for this device
    try {
      const settings = await Settings.getSettings();
      const domainKey = settings && settings.security && settings.security.domainHmacKey;
      if (domainKey) {
        try {
          const buf = Buffer.from(domainKey, 'utf8');
          const encrypted = crypto.publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING }, buf);
          device.encryptedDomainKey = encrypted.toString('base64');
        } catch (e) {
          // ignore encryption errors for this device
        }
      }
    } catch (e) {}

    await device.save();
    // Return whether an encrypted key was stored (but not the raw key)
    return res.json({ success: true, hasEncryptedKey: !!device.encryptedDomainKey });
  } catch (error) {
    logger.error({ error }, 'Error saving public key for device');
    return res.status(500).json({ error: 'failed' });
  }
});

// GET /api/devices/:id/domain-key - Device retrieves encrypted domain HMAC key (base64). Requires device auth.
router.get('/:id/domain-key', authDevice, async (req, res) => {
  try {
    const deviceIdFromToken = req.deviceId;
    if (!deviceIdFromToken || String(deviceIdFromToken) !== String(req.params.id)) return res.status(403).json({ error: 'forbidden' });
    const device = await Device.findById(req.params.id).select('encryptedDomainKey').lean();
    if (!device) return res.status(404).json({ error: 'Device not found' });
    if (!device.encryptedDomainKey) return res.status(204).end();
    // Return encrypted blob only
    res.json({ encryptedDomainKey: device.encryptedDomainKey });
  } catch (error) {
    logger.error({ error }, 'Error fetching encrypted domain key for device');
    return res.status(500).json({ error: 'failed' });
  }
});

// Legacy heartbeat endpoint (accepts deviceId in body)
// POST /api/devices/heartbeat
// Batched: DB writes queued for bulkWrite every 2s. Commands cached per device.
const pendingCommandsCache = new MemoryCache(200, 5000); // 5s TTL for pending commands per device
router.post('/heartbeat', authDevice, async (req, res) => {
  try {
    const { deviceId, cpu, memory, diskUsage, activeWindow, attention } = req.body;
    
    if (!deviceId) {
      return res.status(400).json({ success: false, error: 'deviceId is required' });
    }
    
    const now = new Date();
    const updateData = { 
      lastSeen: now,
      isOnline: true
    };
    
    if (cpu !== undefined) updateData.cpu = cpu;
    if (memory !== undefined) updateData.memory = memory;
    if (diskUsage !== undefined) updateData.diskUsage = diskUsage;
    
    // Active window tracking — use dot-notation for bulkWrite $set compatibility
    if (activeWindow) {
      updateData['activeWindow.title'] = activeWindow.title || null;
      updateData['activeWindow.app'] = activeWindow.app || null;
      updateData['activeWindow.path'] = activeWindow.path || null;
      updateData['activeWindow.pid'] = activeWindow.pid || null;
      updateData['activeWindow.updatedAt'] = now;
    }
    
    // Attention tracking during broadcasts
    if (attention) {
      updateData['attention.isTracking'] = attention.isTracking !== undefined ? attention.isTracking : false;
      updateData['attention.isFocused'] = attention.isFocused !== undefined ? attention.isFocused : false;
      if (attention.focusPercentage !== undefined) updateData['attention.focusPercentage'] = attention.focusPercentage;
      if (attention.lastFocusChange) updateData['attention.lastFocusChange'] = new Date(attention.lastFocusChange);
      if (attention.totalFocusTime !== undefined) updateData['attention.totalFocusTime'] = attention.totalFocusTime;
      if (attention.totalUnfocusTime !== undefined) updateData['attention.totalUnfocusTime'] = attention.totalUnfocusTime;
    }
    
    // Queue for batched bulkWrite instead of individual findByIdAndUpdate
    heartbeatBatcher.queue(deviceId, updateData);
    
    // Get pending commands with caching (avoids 100 Command.find queries/cycle)
    let commands;
    const cachedCmds = pendingCommandsCache.get(`cmds:${deviceId}`);
    if (cachedCmds) {
      commands = cachedCmds;
    } else {
      commands = await Command.find({ 
        deviceId: deviceId, 
        status: 'pending' 
      }).sort({ createdAt: 1 }).limit(10).lean();
      pendingCommandsCache.set(`cmds:${deviceId}`, commands);
    }
    
    res.json({ 
      success: true, 
      timestamp: now,
      commands: commands.map(c => ({
        id: c._id,
        command: c.command,
        params: c.params
      }))
    });
  } catch (error) {
    logger.error({ error }, 'Legacy heartbeat error');
    res.status(500).json({ success: false, error: 'Failed to update device status' });
  }
});

// NOTE: /:id/heartbeat is defined earlier (line ~357) with authDevice middleware.
// Duplicate was removed to prevent route shadowing.

// PUT /api/devices/:id - Update device status (for agent compatibility)
router.put('/:id', authDevice, async (req, res) => {
  try {
  const { status, cpu, memory, processes, lastSeen, blocklist, procList } = req.body;
  const update = {};
  
  if (status !== undefined) update.status = status;
  if (cpu !== undefined) update.cpu = cpu;
  if (memory !== undefined) update.memory = memory;
  if (processes !== undefined) update.processes = processes;
  if (lastSeen !== undefined) update.lastSeen = new Date(lastSeen);
  if (blocklist !== undefined) update.blocklist = blocklist;
  if (procList !== undefined) update.procList = procList;
  
  // Always update lastSeen if not provided
  if (!lastSeen) update.lastSeen = new Date();
  
  const device = await Device.findByIdAndUpdate(
    req.params.id,
    update,
    { new: true }
  );
  
  if (!device) return res.status(404).json({ error: 'Device not found' });
  
  // Create appropriate log message
  let logMessage = `Status update: CPU ${cpu || 'N/A'}%, Memory ${memory || 'N/A'}%, Processes ${processes ? processes.length : 0}`;
  if (blocklist !== undefined) {
    logMessage += `, Blocklist updated: ${blocklist.length} domains`;
  }
  if (procList !== undefined) {
    logMessage += `, Process list updated: ${procList.length} processes`;
  }
  // Lab handling removed
  
  await Log.create({ 
    deviceId: device._id, 
    type: 'status', 
    message: logMessage
  });
  
  res.json(device);
  } catch (error) {
    logger.error({ error: error.message, deviceId: req.params.id }, 'Device update error');
    res.status(500).json({ error: 'Failed to update device' });
  }
});

// POST /api/devices/:id/command - Queue a command for the agent
router.post('/:id/command', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { command, params } = req.body;
    if (!command) return res.status(400).json({ error: 'Command required' });
    const cmd = await CommandService.sendCommand(req.params.id, command, params, req.user?._id);
    await Log.create({ deviceId: req.params.id, type: 'command', message: `Command: ${command}${params ? ' ' + JSON.stringify(params) : ''}` });
    res.json({ success: true, command: cmd });
  } catch (error) {
    logger.error({ error }, 'Error sending command to device');
    res.status(500).json({ error: 'Failed to send command' });
  }
});

// POST /api/devices/:id/assign - Device (agent) claims a roll number for this device
router.post('/:id/assign', authDevice, async (req, res) => {
  try {
    const deviceId = req.params.id;
    // Ensure device token belongs to this device
    if (!req.deviceId || String(req.deviceId) !== String(deviceId)) {
      return res.status(403).json({ error: 'Device token does not match this device' });
    }

    const { rollNumber } = req.body;
    if (!rollNumber || typeof rollNumber !== 'string') return res.status(400).json({ error: 'rollNumber required' });

    const updated = await Device.findByIdAndUpdate(deviceId, {
      assignedTo: rollNumber,
      assignedAt: new Date(),
      assignmentSource: 'agent',
      currentUser: rollNumber
    }, { new: true });

    if (!updated) return res.status(404).json({ error: 'Device not found' });

    // Audit log
    try {
      await AuditLog.log({
        event: 'device.assigned',
        actor: { type: 'device', id: String(deviceId), deviceId: String(deviceId) },
        target: { type: 'device', id: String(deviceId), name: updated.name },
        action: { method: 'agent', endpoint: '/api/devices/:id/assign', status: 'assigned' },
        metadata: { assignedTo: rollNumber },
        timestamp: new Date()
      });
    } catch (e) {
      logger.warn({ error: e }, 'Failed to create audit log for assign');
    }

    await Log.create({ deviceId, type: 'assignment', message: `Device claimed roll number ${rollNumber}` });

    // Publish to SSE/redis so dashboard updates immediately
    try { publishChannel(`device:${deviceId}`, { type: 'assignment', device: updated.toObject ? updated.toObject() : updated }); } catch (e) {}

    // Invalidate device list cache so UI fetches up-to-date assignment state
    try {
      deviceListCache.clear();
      deviceCountCache.clear();
    } catch (e) {}

    res.json({ success: true, device: updated });
  } catch (error) {
    logger.error({ error }, 'Assign error');
    res.status(500).json({ error: 'Failed to assign device' });
  }
});

// POST /api/devices/:id/unassign - Admin unassign a device
router.post('/:id/unassign', checkPermission('device.unassign'), async (req, res) => {
  try {
    const deviceId = req.params.id;
    const updated = await Device.findByIdAndUpdate(deviceId, {
      assignedTo: null,
      assignedAt: null,
      assignmentSource: null,
      currentUser: null,
      assignmentExpiresAt: null
    }, { new: true });

    if (!updated) return res.status(404).json({ error: 'Device not found' });

    try {
      await AuditLog.log({
        event: 'device.unassigned',
        actor: { type: 'user', id: String(req.user?._id), username: req.user?.username },
        target: { type: 'device', id: String(deviceId), name: updated.name },
        action: { method: 'admin', endpoint: '/api/devices/:id/unassign', status: 'unassigned' },
        metadata: { by: req.user?.username },
        timestamp: new Date()
      });
    } catch (e) {
      logger.warn({ error: e }, 'Failed to create audit log for unassign');
    }

    await Log.create({ deviceId, type: 'assignment', message: `Device unassigned by ${req.user?.username || 'admin'}` });

    try { publishChannel(`device:${deviceId}`, { type: 'assignment_cleared', device: updated.toObject ? updated.toObject() : updated }); } catch (e) {}
    // Invalidate device list cache so UI fetches up-to-date state
    try {
      deviceListCache.clear();
      deviceCountCache.clear();
    } catch (e) {}

    res.json({ success: true, device: updated });
  } catch (error) {
    logger.error({ error }, 'Unassign error');
    res.status(500).json({ error: 'Failed to unassign device' });
  }
});

// POST /api/devices/:id/admin-assign - Admin manually assigns a roll number/name to a device
router.post('/:id/admin-assign', checkPermission('device.unassign'), async (req, res) => {
  try {
    const deviceId = req.params.id;
    const { rollNumber } = req.body;
    if (!rollNumber || typeof rollNumber !== 'string' || !rollNumber.trim()) {
      return res.status(400).json({ error: 'rollNumber required' });
    }

    const updated = await Device.findByIdAndUpdate(deviceId, {
      assignedTo: rollNumber.trim(),
      assignedAt: new Date(),
      assignmentSource: 'admin',
      currentUser: rollNumber.trim()
    }, { new: true });

    if (!updated) return res.status(404).json({ error: 'Device not found' });

    try {
      await AuditLog.log({
        event: 'device.assigned',
        actor: { type: 'user', id: String(req.user?._id), username: req.user?.username },
        target: { type: 'device', id: String(deviceId), name: updated.name },
        action: { method: 'admin', endpoint: '/api/devices/:id/admin-assign', status: 'assigned' },
        metadata: { assignedTo: rollNumber.trim(), by: req.user?.username },
        timestamp: new Date()
      });
    } catch (e) {
      logger.warn({ error: e }, 'Failed to create audit log for admin-assign');
    }

    await Log.create({ deviceId, type: 'assignment', message: `Device assigned to ${rollNumber.trim()} by ${req.user?.username || 'admin'}` });

    try { publishChannel(`device:${deviceId}`, { type: 'assignment', device: updated.toObject ? updated.toObject() : updated }); } catch (e) {}
    try { deviceListCache.clear(); deviceCountCache.clear(); } catch (e) {}

    res.json({ success: true, device: updated });
  } catch (error) {
    logger.error({ error }, 'Admin assign error');
    res.status(500).json({ error: 'Failed to assign device' });
  }
});

// GET /api/devices/:id/assignment - Get current assignment for device
router.get('/:id/assignment', protect, async (req, res) => {
  try {
    const device = await Device.findById(req.params.id).select('assignedTo assignedAt assignmentSource assignmentExpiresAt currentUser').lean();
    if (!device) return res.status(404).json({ error: 'Device not found' });
    res.json({ assignment: device });
  } catch (error) {
    logger.error({ error }, 'Get assignment error');
    res.status(500).json({ error: 'Failed to get assignment' });
  }
});

// GET /api/devices/:id/commands - Agent fetches pending commands
// Supports `limit` and `skip` query params. Defaults to limit=50, max=100.
// Protected by device token (authDevice)
router.get('/:id/commands', authDevice, async (req, res) => {
  try {
    const limitRaw = parseInt(req.query.limit || '50', 10) || 50;
    const skip = parseInt(req.query.skip || '0', 10) || 0;
    const maxLimit = 100;
    const limit = Math.min(limitRaw, maxLimit);

    const now = new Date();
    // Return pending commands that are not scheduled for future retry (or null nextRetryAt)
    const cmds = await Command.find({
      deviceId: req.params.id,
      status: 'pending',
      $or: [ { nextRetryAt: null }, { nextRetryAt: { $lte: now } } ]
    })
      .sort({ createdAt: 1 })
      .limit(limit)
      .skip(skip)
      .lean();

    res.json({ commands: cmds });
  } catch (err) {
    logger.error({ error: err }, 'Error fetching device commands');
    res.status(500).json({ error: 'Failed to fetch commands' });
  }
});

// POST /api/devices/:id/commands/:cmdId/complete - Agent marks command as completed
// Protected by device token (authDevice)
router.post('/:id/commands/:cmdId/complete', authDevice, async (req, res) => {
  try {
    const cmd = await Command.findOneAndUpdate(
      { _id: req.params.cmdId, deviceId: req.params.id },
      { status: 'completed', completedAt: new Date() },
      { new: true }
    );
    if (!cmd) return res.status(404).json({ error: 'Command not found' });
    await Log.create({ deviceId: req.params.id, type: 'command', message: `Command completed: ${cmd.command}` });
    res.json({ success: true });
  } catch (error) {
    logger.error({ error: error.message, deviceId: req.params.id, cmdId: req.params.cmdId }, 'Command complete error');
    res.status(500).json({ error: 'Failed to complete command' });
  }
});

// POST /api/devices/:id/commands/ack - Agent acknowledges multiple commands at once
router.post('/:id/commands/ack', authDevice, async (req, res) => {
  try {
    const { commandIds, results } = req.body;
    
    if (!commandIds || !Array.isArray(commandIds) || commandIds.length === 0) {
      return res.status(400).json({ error: 'commandIds array required' });
    }
    
    const deviceId = req.params.id;
    const now = new Date();
    
    // Bulk update all acknowledged commands
    const updateResult = await Command.updateMany(
      { _id: { $in: commandIds }, deviceId, status: 'pending' },
      { 
        $set: { 
          status: 'completed', 
          completedAt: now,
          'params.ackResult': results || {}
        } 
      }
    );
    
    // Log the acknowledgment
    await Log.create({
      deviceId,
      type: 'command_ack',
      message: `Agent acknowledged ${updateResult.modifiedCount || commandIds.length} commands`,
      details: { commandIds, results }
    });
    
    res.json({ 
      success: true, 
      acknowledged: updateResult.modifiedCount || commandIds.length 
    });
  } catch (error) {
    logger.error({ error }, 'Command ack error');
    res.status(500).json({ error: 'Failed to acknowledge commands' });
  }
});

// POST /api/devices/:id/tamper - Agent reports tamper detection
router.post('/:id/tamper', authDevice, async (req, res) => {
  try {
    const deviceId = req.params.id;
    const { details, files, mismatches, at } = req.body;
    
    // Log the tamper report
    await Log.create({
      deviceId,
      type: 'tamper_alert',
      message: 'Agent reported potential tampering',
      details: {
        details: details || null,
        files: files || null,
        mismatches: mismatches || null,
        reportedAt: at ? new Date(at) : new Date(),
        agentIp: req.ip
      }
    });
    
    // Get device info for the broadcast
    let device = null;
    try {
      device = await Device.findById(deviceId).select('name lab organizationId').lean();
    } catch (e) {
      logger.warn({ error: e }, 'Failed to fetch device for tamper broadcast');
    }

    // Broadcast tamper alert to admin dashboard via Redis pub/sub and SSE
    try {
      const tamperAlert = {
        type: 'tamper_alert',
        deviceId: String(deviceId),
        deviceName: device?.name || 'Unknown',
        lab: device?.lab || 'Unknown',
        organizationId: device?.organizationId || null,
        timestamp: new Date().toISOString(),
        severity: 'critical',
        details: {
          files: files || [],
          mismatches: mismatches || [],
          details: details || null,
          reportedAt: at ? new Date(at).toISOString() : new Date().toISOString()
        }
      };
      
      // Publish to Redis for cross-node delivery
      if (redisIsReady && redisIsReady()) {
        publishChannel('tamper_alerts', tamperAlert);
        publishChannel(`device:${deviceId}`, tamperAlert);
      }
      
      // Broadcast to SSE subscribers for device updates
      if (typeof sseDeviceSubscribers !== 'undefined' && sseDeviceSubscribers.size > 0) {
        const payload = JSON.stringify(tamperAlert);
        for (const resStream of sseDeviceSubscribers) {
          try {
            resStream.write(`event: tamper_alert\ndata: ${payload}\n\n`);
          } catch (e) {
            // ignore broken streams
          }
        }
      }
      
      logger.warn({ deviceId, deviceName: device?.name, lab: device?.lab }, 'Tamper alert broadcast sent');
    } catch (broadcastErr) {
      logger.warn({ error: broadcastErr }, 'Failed to broadcast tamper alert');
    }
    
    // Also create an audit log entry for security tracking
    try {
      await AuditLog.log({
        event: 'agent.tamper_detected',
        actor: {
          type: 'device',
          id: String(deviceId),
          ipAddress: req.ip,
          userAgent: req.get('User-Agent')
        },
        target: {
          type: 'device',
          id: String(deviceId),
          details: { files, mismatches }
        },
        action: {
          method: 'POST',
          endpoint: `/api/devices/${deviceId}/tamper`,
          status: 'reported'
        },
        metadata: {
          report: req.body,
          receivedAt: new Date()
        },
        timestamp: new Date()
      });
    } catch (auditErr) {
      logger.warn({ error: auditErr }, 'Failed to create audit log for tamper');
    }
    
    res.json({ success: true, data: { message: 'Tamper report received' }, error: null });
  } catch (error) {
    logger.error({ error }, 'Tamper report error');
    res.status(500).json({ success: false, data: null, error: 'Failed to record tamper report' });
  }
});

// POST /api/devices/broadcast - Broadcast a command to all devices
// OPTIMIZED: Batch operations (99% query reduction - 300+ queries → 3 queries)
router.post('/broadcast', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { command, params, message } = req.body;
    if (!command) return res.status(400).json({ error: 'Command required' });
    
    // Handle both params and message formats for backward compatibility
    const commandParams = params || (message ? { message } : {});
    
    // Fetch all devices once (.lean() for 40% faster)
    const devices = await Device.find().select('_id').lean();
    
    if (devices.length === 0) {
      return res.json({ success: true, results: [], count: 0 });
    }
    
    // Prepare batch inserts (build arrays)
    const commands = devices.map(device => ({
      deviceId: device._id,
      command,
      params: commandParams,
      status: 'pending',
      createdAt: new Date()
    }));
    
    const logs = devices.map(device => ({
      deviceId: device._id,
      type: 'bulk_command',
      message: `Broadcast: ${command}${commandParams ? ' ' + JSON.stringify(commandParams) : ''}`,
      timestamp: new Date()
    }));
    
    // BATCH INSERT: 3 queries total (vs 200+ sequential queries)
    const [createdCommands] = await Promise.all([
      Command.insertMany(commands, { ordered: false }),
      Log.insertMany(logs, { ordered: false })
    ]);

    // Publish commands over WebSocket (insertMany bypasses model post-save hooks)
    _publishInsertedCommands(createdCommands, 'Broadcast');
    
    res.json({ 
      success: true, 
      count: createdCommands.length,
      message: `Broadcast ${command} to ${createdCommands.length} devices` 
    });
  } catch (error) {
    logger.error({ error }, 'Broadcast command error');
    return errors.internal(res, 'Failed to broadcast command');
  }
});

// ============================================================================
// BULK COMMAND ENDPOINTS - Send commands to selected devices
// ============================================================================

// POST /api/devices/bulk-command - Send a command to specific selected devices or group
// Optimized batch operations for bulk actions
router.post('/bulk-command', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { command, params, deviceIds, group, lab } = req.body;
    
    if (!command) {
      return res.status(400).json({ error: 'Command required' });
    }
    
    // Build query - support deviceIds, group, or lab targeting
    let query = {};
    
    if (deviceIds && Array.isArray(deviceIds) && deviceIds.length > 0) {
      // Target specific devices by ID
      query._id = { $in: deviceIds };
    } else if (group) {
      // Target all devices in a group
      query.group = group;
    } else if (lab) {
      // Target all devices in a lab
      query.lab = lab;
    } else {
      return res.status(400).json({ error: 'deviceIds array, group, or lab required' });
    }
    
    // Validate all device IDs and find only online devices
    const selectFields = command === 'unblock_websites' ? '_id name isOnline group lab blocklist' : '_id name isOnline group lab';
    const devices = await Device.find(query).select(selectFields).lean();
    
    if (devices.length === 0) {
      return res.status(404).json({ error: 'No devices found' });
    }
    
    const onlineDevices = devices.filter(d => d.isOnline);
    const offlineDevices = devices.filter(d => !d.isOnline);
    
    if (onlineDevices.length === 0) {
      return res.status(400).json({ 
        error: 'No online devices found',
        offlineCount: offlineDevices.length,
        offlineDevices: offlineDevices.map(d => ({ id: d._id, name: d.name }))
      });
    }
    
    // Prepare batch inserts for online devices only
    const commands = onlineDevices.map(device => ({
      deviceId: device._id,
      command,
      params: command === 'unblock_websites' ? { unblocklist: device.blocklist || [] } : (params || {}),
      status: 'pending',
      createdAt: new Date()
    }));
    
    const logs = onlineDevices.map(device => ({
      deviceId: device._id,
      type: 'bulk_command',
      message: `Bulk command: ${command}${params ? ' ' + JSON.stringify(params) : ''}`,
      timestamp: new Date()
    }));
    
    // Batch insert commands and logs
    const [createdCommands] = await Promise.all([
      Command.insertMany(commands, { ordered: false }),
      Log.insertMany(logs, { ordered: false })
    ]);

    // Publish commands over WebSocket (insertMany bypasses model post-save hooks)
    _publishInsertedCommands(createdCommands, 'Bulk command');

    // Persist blocklist to device records so they survive agent restarts
    if (command === 'block_websites' && params?.blocklist) {
      await Device.updateMany(
        { _id: { $in: onlineDevices.map(d => d._id) } },
        { blocklist: params.blocklist }
      );
    } else if (command === 'unblock_websites') {
      await Device.updateMany(
        { _id: { $in: onlineDevices.map(d => d._id) } },
        { blocklist: [] }
      );
    }
    
    res.json({ 
      success: true, 
      count: createdCommands.length,
      message: `Sent ${command} to ${createdCommands.length} devices`,
      results: {
        sent: onlineDevices.map(d => ({ id: d._id, name: d.name })),
        skipped: offlineDevices.map(d => ({ id: d._id, name: d.name, reason: 'offline' }))
      }
    });
  } catch (error) {
    logger.error({ error }, 'Bulk command error');
    return res.status(500).json({ error: 'Failed to send bulk command' });
  }
});

// POST /api/devices/bulk-update-group - Assign multiple devices to a group
router.post('/bulk-update-group', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { deviceIds, group } = req.body;
    
    if (!deviceIds || !Array.isArray(deviceIds) || deviceIds.length === 0) {
      return res.status(400).json({ error: 'deviceIds array required' });
    }
    
    if (group === undefined) {
      return res.status(400).json({ error: 'group is required (use empty string to clear group)' });
    }
    
    // Update all devices in a single query
    const result = await Device.updateMany(
      { _id: { $in: deviceIds } },
      { $set: { group: group || '' } }
    );
    
    // Log the group update
    const logs = deviceIds.map(deviceId => ({
      deviceId,
      type: 'group_update',
      message: group ? `Assigned to group: ${group}` : 'Removed from group',
      timestamp: new Date()
    }));
    
    await Log.insertMany(logs, { ordered: false });
    
    res.json({
      success: true,
      message: group ? `Assigned ${result.modifiedCount} devices to group "${group}"` : `Removed ${result.modifiedCount} devices from groups`,
      modifiedCount: result.modifiedCount,
      matchedCount: result.matchedCount
    });
  } catch (error) {
    logger.error({ error }, 'Bulk update group error');
    return res.status(500).json({ error: 'Failed to update device groups' });
  }
});

// ============================================================================

// POST /api/devices/broadcast/block_websites - Broadcast block_websites command to all devices
// Uses CommandService.sendCommand() per device to ensure proper delivery via WebSocket/Redis
router.post('/broadcast/block_websites', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { blocklist } = req.body;
    if (!Array.isArray(blocklist)) return errors.badRequest(res, 'blocklist must be an array');
    if (blocklist.length > 200) return errors.badRequest(res, 'blocklist cannot exceed 200 domains');
    const sanitizedBlocklist = blocklist
      .filter(d => typeof d === 'string' && d.trim().length > 0 && d.length <= 253)
      .map(d => d.trim().toLowerCase());
    
    const devices = await Device.find({ isOnline: true }).select('_id isOnline name').lean();
    
    if (devices.length === 0) {
      return res.json({ success: true, results: [], count: 0 });
    }
    
    // Persist blocklist to all online devices
    const deviceIds = devices.map(d => d._id);
    await Device.updateMany({ _id: { $in: deviceIds } }, { blocklist: sanitizedBlocklist });
    
    // Send command to each device
    const results = await Promise.allSettled(
      devices.map(device =>
        CommandService.sendCommand(device._id, 'block_websites', { blocklist: sanitizedBlocklist }, req.user?._id, device)
      )
    );
    const successCount = results.filter(r => r.status === 'fulfilled').length;
    
    res.json({ success: true, count: successCount, total: devices.length });
  } catch (error) {
    logger.error({ error }, 'Broadcast block_websites error');
    res.status(500).json({ error: 'Failed to broadcast block_websites' });
  }
});

// POST /api/devices/broadcast/block_processes - Broadcast block_processes command to all devices
// OPTIMIZED: Batch operations
router.post('/broadcast/block_processes', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { procList } = req.body;
    if (!Array.isArray(procList)) return errors.badRequest(res, 'procList must be an array');
    
    const devices = await Device.find().select('_id').lean();
    
    if (devices.length === 0) {
      return res.json({ success: true, count: 0 });
    }
    
    const commands = devices.map(device => ({
      deviceId: device._id,
      command: 'block_processes',
      params: { proc_list: procList },
      status: 'pending',
      createdAt: new Date()
    }));
    
    const logs = devices.map(device => ({
      deviceId: device._id,
      type: 'bulk_command',
      message: `Broadcast: block_processes ${JSON.stringify(procList)}`,
      timestamp: new Date()
    }));
    
    const [createdCommands] = await Promise.all([
      Command.insertMany(commands, { ordered: false }),
      Log.insertMany(logs, { ordered: false })
    ]);

    _publishInsertedCommands(createdCommands, 'block_processes');
    
    res.json({ success: true, count: createdCommands.length });
  } catch (error) {
    logger.error({ error }, 'Broadcast block_processes error');
    res.status(500).json({ error: 'Failed to broadcast block_processes' });
  }
});

// POST /api/devices/broadcast/unblock_websites - Broadcast unblock_websites command to all devices
// Uses CommandService.sendCommand() per device to ensure proper delivery via WebSocket/Redis
router.post('/broadcast/unblock_websites', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    // Fetch devices WITH their blocklists so we can tell the agent what to unblock
    const devices = await Device.find({ isOnline: true }).select('_id isOnline name blocklist').lean();
    
    if (devices.length === 0) {
      return res.json({ success: true, count: 0 });
    }
    
    // Clear persisted blocklists for all online devices
    const deviceIds = devices.map(d => d._id);
    await Device.updateMany({ _id: { $in: deviceIds } }, { blocklist: [] });
    
    const results = await Promise.allSettled(
      devices.map(device =>
        CommandService.sendCommand(device._id, 'unblock_websites', { unblocklist: device.blocklist || [] }, req.user?._id, device)
      )
    );
    const successCount = results.filter(r => r.status === 'fulfilled').length;
    
    res.json({ success: true, count: successCount, total: devices.length });
  } catch (error) {
    logger.error({ error }, 'Broadcast unblock_websites error');
    res.status(500).json({ error: 'Failed to broadcast unblock_websites' });
  }
});

// POST /api/devices/broadcast/take_screenshots - Broadcast take_screenshot command to all online devices
// OPTIMIZED: Batch operations
router.post('/broadcast/take_screenshots', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const devices = await Device.find({ isOnline: true }).select('_id').lean();
    
    if (devices.length === 0) {
      return res.json({ success: true, count: 0, message: 'No online devices' });
    }
    
    const commands = devices.map(device => ({
      deviceId: device._id,
      command: 'take_screenshot',
      params: {},
      status: 'pending',
      createdAt: new Date()
    }));
    
    const logs = devices.map(device => ({
      deviceId: device._id,
      type: 'bulk_command',
      message: 'Broadcast: take_screenshot',
      timestamp: new Date()
    }));
    
    const [createdCommands] = await Promise.all([
      Command.insertMany(commands, { ordered: false }),
      Log.insertMany(logs, { ordered: false })
    ]);

    _publishInsertedCommands(createdCommands, 'take_screenshots');
    
    res.json({ success: true, count: createdCommands.length });
  } catch (error) {
    logger.error({ error }, 'Broadcast take_screenshots error');
    res.status(500).json({ error: 'Failed to broadcast take_screenshots' });
  }
});

// POST /api/devices/broadcast/send_message - Broadcast send_message command to all online devices
// OPTIMIZED: Batch operations
router.post('/broadcast/send_message', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { message, title = 'Lockstep Message' } = req.body;
    
    if (!message) {
      return res.status(400).json({ error: 'Message is required' });
    }

    const devices = await Device.find({ isOnline: true }).select('_id').lean();
    
    if (devices.length === 0) {
      return res.json({ success: true, count: 0, message: 'No online devices' });
    }
    
    const commands = devices.map(device => ({
      deviceId: device._id,
      command: 'send_message',
      params: { message, title },
      status: 'pending',
      createdAt: new Date()
    }));
    
    const logMessage = `Broadcast: send_message - "${message.substring(0, 50)}${message.length > 50 ? '...' : ''}"`;
    const logs = devices.map(device => ({
      deviceId: device._id,
      type: 'bulk_command',
      message: logMessage,
      timestamp: new Date()
    }));
    
    const [createdCommands] = await Promise.all([
      Command.insertMany(commands, { ordered: false }),
      Log.insertMany(logs, { ordered: false })
    ]);

    _publishInsertedCommands(createdCommands, 'send_message');
    
    res.json({ success: true, count: createdCommands.length });
  } catch (error) {
    logger.error({ error }, 'Broadcast send_message error');
    res.status(500).json({ error: 'Failed to broadcast send_message' });
  }
});

// POST /api/devices/broadcast/kill_process - Broadcast kill_process command to all online devices
// OPTIMIZED: Batch operations
router.post('/broadcast/kill_process', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { process_name } = req.body;
    if (!process_name) {
      return res.status(400).json({ error: 'process_name is required' });
    }
    
    const devices = await Device.find({ isOnline: true }).select('_id').lean();
    
    if (devices.length === 0) {
      return res.json({ success: true, count: 0, message: 'No online devices' });
    }
    
    const commands = devices.map(device => ({
      deviceId: device._id,
      command: 'kill_process',
      params: { process_name },
      status: 'pending',
      createdAt: new Date()
    }));
    
    const logs = devices.map(device => ({
      deviceId: device._id,
      type: 'bulk_command',
      message: `Broadcast: kill_process ${process_name}`,
      timestamp: new Date()
    }));
    
    const [createdCommands] = await Promise.all([
      Command.insertMany(commands, { ordered: false }),
      Log.insertMany(logs, { ordered: false })
    ]);

    _publishInsertedCommands(createdCommands, 'kill_process');
    
    res.json({ success: true, count: createdCommands.length });
  } catch (error) {
    logger.error({ error }, 'Broadcast kill_process error');
    res.status(500).json({ error: 'Failed to broadcast kill_process' });
  }
});

// POST /api/devices/broadcast/block_process - Broadcast block_process command to all online devices
// OPTIMIZED: Batch operations
router.post('/broadcast/block_process', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { process_name } = req.body;
    if (!process_name) {
      return res.status(400).json({ error: 'process_name is required' });
    }
    
    const devices = await Device.find({ isOnline: true }).select('_id').lean();
    
    if (devices.length === 0) {
      return res.json({ success: true, count: 0, message: 'No online devices' });
    }
    
    const commands = devices.map(device => ({
      deviceId: device._id,
      command: 'block_process',
      params: { process_name },
      status: 'pending',
      createdAt: new Date()
    }));
    
    const logs = devices.map(device => ({
      deviceId: device._id,
      type: 'bulk_command',
      message: `Broadcast: block_process ${process_name}`,
      timestamp: new Date()
    }));
    
    const [createdCommands] = await Promise.all([
      Command.insertMany(commands, { ordered: false }),
      Log.insertMany(logs, { ordered: false })
    ]);

    _publishInsertedCommands(createdCommands, 'block_process');
    
    res.json({ success: true, count: createdCommands.length });
  } catch (error) {
    logger.error({ error }, 'Broadcast block_process error');
    res.status(500).json({ error: 'Failed to broadcast block_process' });
  }
});

// POST /api/devices/:id/kill_process - Kill a process on the device
router.post('/:id/kill_process', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { process_name } = req.body;
    if (!process_name) return res.status(400).json({ error: 'process_name required' });
    
    const cmd = await CommandService.sendCommand(req.params.id, 'kill_process', { process_name }, req.user?._id);
    await Log.create({ deviceId: req.params.id, type: 'command', message: `Kill process: ${process_name}` });
    res.json({ success: true, command: cmd });
  } catch (error) {
    logger.error({ error }, 'Kill process command error');
    res.status(500).json({ error: 'Failed to send kill process command' });
  }
});

// POST /api/devices/:id/block_process - Block a process on the device
router.post('/:id/block_process', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { process_name } = req.body;
    if (!process_name) return res.status(400).json({ error: 'process_name required' });
    const cmd = await CommandService.sendCommand(req.params.id, 'block_process', { process_name }, req.user?._id);
    await Log.create({ deviceId: req.params.id, type: 'command', message: `Block process: ${process_name}` });
    res.json({ success: true, command: cmd });
  } catch (error) {
    logger.error({ error }, 'Block process command error');
    res.status(500).json({ error: 'Failed to send block process command' });
  }
});

// POST /api/devices/:id/lock - Lock the device screen
// Enhanced with authentication, logging, and feature gates
router.post('/:id/lock', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { id: deviceId } = req.params;
    const { reason, message } = req.body;

    // Validate device exists
    const device = await Device.findById(deviceId).lean();
    if (!device) {
      return res.status(404).json({ 
        success: false, 
        error: 'Device not found' 
      });
    }

    // Check organization feature access (if user context available)
    if (req.user) {
      const org = await Organization.findById(req.user.organizationId).lean();
      
      if (org && org.features && org.features.remoteLock === false) {
        return res.status(403).json({
          success: false,
          error: 'Feature not enabled',
          message: 'Remote lock feature is not enabled for your organization'
        });
      }
    }

    // Create command via CommandService (ensures consistent publish/signing)
    const cmd = await CommandService.sendCommand(deviceId, 'lock_screen', { message: message || 'Screen locked by administrator' }, req.user?._id);

    // Create audit log (only if we have required fields)
    const userId = req.user?._id;
    const orgId = device.organizationId || req.user?.organizationId;
    
    // Only log command if we have required fields, otherwise skip audit log
    if (userId && orgId) {
      try {
        await CommandLog.logCommand({
          commandId: cmd._id,
          deviceId: device._id,
          commandType: 'lock_screen',
          commandParams: { message },
          initiatedBy: {
            userId: userId,
            username: req.user?.username || 'system',
            role: req.user?.role || 'system',
            ipAddress: req.ip || req.connection?.remoteAddress || '0.0.0.0'
          },
          organizationId: orgId,
          deviceInfo: {
            name: device.name,
            platform: device.platform,
            version: device.version,
            lab: device.lab
          },
          metadata: {
            reason: reason || 'Manual lock command'
          }
        });
      } catch (auditErr) {
        logger.warn({ error: auditErr }, 'Failed to create command audit log');
      }
    } else {
      logger.debug({}, 'Skipping command audit log - missing userId or organizationId');
    }

    // Create activity log
    await Log.create({ 
      deviceId, 
      type: 'command', 
      message: `Lock screen command sent by ${req.user?.username || 'system'}${reason ? ` - Reason: ${reason}` : ''}` 
    });

    // Track usage metric
    try {
      await UsageMetric.create({
        userId: req.user?._id,
        organizationId: device.organizationId || req.user?.organizationId,
        eventType: 'lock_screen',
        metadata: {
          deviceId: device._id,
          deviceName: device.name,
          reason
        }
      });
    } catch (err) {
      logger.warn({ error: err }, 'Failed to track usage metric');
    }

    res.json({ 
      success: true, 
      command: cmd,
      message: 'Lock screen command sent successfully'
    });
  } catch (error) {
    logger.error({ error }, 'Lock command error');
    res.status(500).json({ 
      success: false,
      error: 'Failed to send lock command',
      message: error.message 
    });
  }
});

// POST /api/devices/:id/show_agent_ui - Remotely open the agent settings window on a student device
router.post('/:id/show_agent_ui', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { id: deviceId } = req.params;
    const device = await Device.findById(deviceId).select('_id isOnline name').lean();
    if (!device) {
      return res.status(404).json({ success: false, error: 'Device not found' });
    }
    if (!device.isOnline) {
      return res.status(400).json({ success: false, error: 'Device is offline' });
    }
    const cmd = await CommandService.sendCommand(deviceId, 'show_agent_ui', {}, req.user?._id, device);
    res.json({ success: true, command: cmd, message: 'Show agent UI command sent' });
  } catch (error) {
    logger.error({ error }, 'Show agent UI command error');
    res.status(500).json({ success: false, error: 'Failed to send show agent UI command', message: error.message });
  }
});

// POST /api/devices/:id/shutdown - Shutdown the device with countdown
// Enhanced with delay, force flag, cancellation, and comprehensive logging
router.post('/:id/shutdown', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { id: deviceId } = req.params;
    const { 
      delay = 30,           // Default 30 second countdown
      force = false,        // Whether to allow cancellation
      message,              // Custom message to display
      reason                // Reason for shutdown (audit trail)
    } = req.body;

    // Validate device exists
    const device = await Device.findById(deviceId).lean();
    if (!device) {
      return res.status(404).json({ 
        success: false, 
        error: 'Device not found' 
      });
    }

    // Check if device is online
    if (!device.isOnline) {
      return res.status(400).json({
        success: false,
        error: 'Device offline',
        message: 'Cannot shutdown offline device'
      });
    }

    // Check organization feature access
    if (req.user) {
      const org = await Organization.findById(req.user.organizationId).lean();
      
      if (org && org.features && org.features.remoteShutdown === false) {
        return res.status(403).json({
          success: false,
          error: 'Feature not enabled',
          message: 'Remote shutdown feature is not enabled for your organization'
        });
      }

      // Check if force shutdown is allowed (enterprise feature)
      if (force && org && org.subscription.tier !== 'enterprise') {
        return res.status(403).json({
          success: false,
          error: 'Feature restricted',
          message: 'Force shutdown requires enterprise tier'
        });
      }
    }

    // Validate delay
    const shutdownDelay = Math.max(0, Math.min(parseInt(delay) || 30, 3600)); // 0-3600 seconds

    // Create command with params
    const cmd = await CommandService.sendCommand(deviceId, 'shutdown_system', {
      delay: shutdownDelay,
      force: Boolean(force),
      message: message || `System will shutdown in ${shutdownDelay} seconds`,
      canCancel: !force
    }, req.user?._id);

    // Create comprehensive audit log
    await CommandLog.logCommand({
      commandId: cmd._id,
      deviceId: device._id,
      commandType: 'shutdown_system',
      commandParams: { delay: shutdownDelay, force, message },
      initiatedBy: {
        userId: req.user?._id || null,
        username: req.user?.username || 'system',
        role: req.user?.role || 'system',
        ipAddress: req.ip || req.connection.remoteAddress
      },
      organizationId: device.organizationId || req.user?.organizationId,
      deviceInfo: {
        name: device.name,
        platform: device.platform,
        version: device.version,
        lab: device.lab
      },
      metadata: {
        reason: reason || 'Manual shutdown command',
        force,
        canCancel: !force
      }
    });

    // Create activity log
    await Log.create({ 
      deviceId, 
      type: 'command', 
      message: `Shutdown command sent by ${req.user?.username || 'system'} (${shutdownDelay}s delay${force ? ', forced' : ''})${reason ? ` - Reason: ${reason}` : ''}` 
    });

    // Track usage metric
    try {
      await UsageMetric.create({
        userId: req.user?._id,
        organizationId: device.organizationId || req.user?.organizationId,
        eventType: 'shutdown_system',
        metadata: {
          deviceId: device._id,
          deviceName: device.name,
          delay: shutdownDelay,
          force,
          reason
        }
      });
    } catch (err) {
      logger.warn({ error: err }, 'Failed to track usage metric');
    }

    res.json({ 
      success: true, 
      command: cmd,
      message: `Shutdown command sent successfully (${shutdownDelay}s countdown)`,
      countdown: shutdownDelay,
      canCancel: !force
    });
  } catch (error) {
    logger.error({ error }, 'Shutdown command error');
    res.status(500).json({ 
      success: false,
      error: 'Failed to send shutdown command',
      message: error.message 
    });
  }
});

// POST /api/devices/:id/show_message - Show a message on the device
router.post('/:id/show_message', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { message, title } = req.body;
    if (!message) return res.status(400).json({ error: 'message required' });
    
    // Support optional title parameter
    const params = { message };
    if (title) {
      params.title = title;
    }
    
    const cmd = await CommandService.sendCommand(req.params.id, 'show_message', params, req.user?._id);
    
    await Log.create({ 
      deviceId: req.params.id, 
      type: 'command', 
      message: `Show message: ${title || 'Message'} - ${message.substring(0, 50)}${message.length > 50 ? '...' : ''}` 
    });
    
    res.json({ success: true, command: cmd });
  } catch (error) {
    logger.error({ error }, 'Show message command error');
    res.status(500).json({ error: 'Failed to send show message command' });
  }
});

// POST /api/devices/:id/cancel-shutdown - Cancel pending shutdown
router.post('/:id/cancel-shutdown', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { id: deviceId } = req.params;
    const { reason } = req.body;

    // Validate device exists
    const device = await Device.findById(deviceId).lean();
    if (!device) {
      return res.status(404).json({ 
        success: false, 
        error: 'Device not found' 
      });
    }

    // Find pending shutdown command
    const pendingShutdown = await Command.findOne({
      deviceId,
      command: 'shutdown_system',
      status: 'pending'
    }).sort({ createdAt: -1 });

    if (!pendingShutdown) {
      return res.status(400).json({
        success: false,
        error: 'No pending shutdown',
        message: 'No active shutdown command found for this device'
      });
    }

    // Create cancel command via CommandService
    const cmd = await CommandService.sendCommand(deviceId, 'cancel_shutdown', {
      cancelledCommandId: pendingShutdown._id,
      reason: reason || 'Cancelled by administrator'
    }, req.user?._id);

    // Update original shutdown command status
    pendingShutdown.status = 'failed';
    await pendingShutdown.save();

    // Create audit log
    await CommandLog.logCommand({
      commandId: cmd._id,
      deviceId: device._id,
      commandType: 'cancel_shutdown',
      commandParams: { cancelledCommandId: pendingShutdown._id, reason },
      initiatedBy: {
        userId: req.user?._id || null,
        username: req.user?.username || 'system',
        role: req.user?.role || 'system',
        ipAddress: req.ip || req.connection.remoteAddress
      },
      organizationId: device.organizationId || req.user?.organizationId,
      deviceInfo: {
        name: device.name,
        platform: device.platform,
        version: device.version,
        lab: device.lab
      },
      metadata: {
        reason: reason || 'Manual cancellation',
        originalCommandId: pendingShutdown._id
      }
    });

    // Create activity log
    await Log.create({ 
      deviceId, 
      type: 'command', 
      message: `Shutdown cancelled by ${req.user?.username || 'system'}${reason ? ` - Reason: ${reason}` : ''}` 
    });

    // Track usage metric
    try {
      await UsageMetric.create({
        userId: req.user?._id,
        organizationId: device.organizationId || req.user?.organizationId,
        eventType: 'shutdown_cancelled',
        metadata: {
          deviceId: device._id,
          deviceName: device.name,
          reason
        }
      });
    } catch (err) {
      logger.warn({ error: err }, 'Failed to track usage metric');
    }

    res.json({ 
      success: true, 
      command: cmd,
      message: 'Shutdown cancelled successfully'
    });
  } catch (error) {
    logger.error({ error }, 'Cancel shutdown error');
    res.status(500).json({ 
      success: false,
      error: 'Failed to cancel shutdown',
      message: error.message 
    });
  }
});

// POST /api/devices/:id/block_websites - Block websites on the device
router.post('/:id/block_websites', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { blocklist } = req.body;
    if (!Array.isArray(blocklist)) return res.status(400).json({ error: 'blocklist must be an array' });
    if (blocklist.length > 200) return res.status(400).json({ error: 'blocklist cannot exceed 200 domains' });
    // Sanitize: strings only, trim, lowercase, max 253 chars (DNS max)
    const sanitizedBlocklist = blocklist
      .filter(d => typeof d === 'string' && d.trim().length > 0 && d.length <= 253)
      .map(d => d.trim().toLowerCase());
    
    // Persist blocklist to device record so it survives agent restarts
    await Device.findByIdAndUpdate(req.params.id, { blocklist: sanitizedBlocklist });
    
    const cmd = await CommandService.sendCommand(req.params.id, 'block_websites', { blocklist: sanitizedBlocklist }, req.user?._id);
    res.json({ success: true, command: cmd });
  } catch (error) {
    logger.error({ error }, 'Block websites command error');
    res.status(500).json({ error: 'Failed to send block websites command' });
  }
});

// POST /api/devices/:id/block_processes - Block processes on the device
router.post('/:id/block_processes', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { proc_list } = req.body;
    if (!Array.isArray(proc_list)) return res.status(400).json({ error: 'proc_list must be an array' });
    if (proc_list.length > 100) return res.status(400).json({ error: 'proc_list cannot exceed 100 processes' });
    
    const cmd = await CommandService.sendCommand(req.params.id, 'block_processes', { proc_list }, req.user?._id);
    res.json({ success: true, command: cmd });
  } catch (error) {
    logger.error({ error }, 'Block processes command error');
    res.status(500).json({ error: 'Failed to send block processes command' });
  }
});

// POST /api/devices/:id/unblock_websites - Unblock all websites on the device
router.post('/:id/unblock_websites', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    // Fetch current blocklist before clearing so agent knows what to unblock
    const device = await Device.findById(req.params.id).select('blocklist').lean();
    const currentBlocklist = (device && device.blocklist) || [];
    // Clear persisted blocklist
    await Device.findByIdAndUpdate(req.params.id, { blocklist: [] });
    const cmd = await CommandService.sendCommand(req.params.id, 'unblock_websites', { unblocklist: currentBlocklist }, req.user?._id);
    res.json({ success: true, command: cmd });
  } catch (error) {
    logger.error({ error }, 'Unblock websites command error');
    res.status(500).json({ error: 'Failed to send unblock websites command' });
  }
});

// POST /api/devices/:id/take_screenshot - Take screenshot on the device
router.post('/:id/take_screenshot', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { type = 'manual', requestedBy } = req.body; // Support thumbnail vs manual type
    const deviceId = req.params.id;

    // Verify device exists
    const device = await Device.findById(deviceId).lean();
    if (!device) return res.status(404).json({ error: 'Device not found' });

    const now = Date.now();

    // For non-manual (auto thumbnail) requests, enforce per-device cooldown
    if (type !== 'manual') {
      const remainingMs = await getCaptureRemainingMs(deviceId);
      if (remainingMs > 0) {
        const retryAfter = Math.ceil(remainingMs / 1000);
        res.set('Retry-After', String(retryAfter));
        return res.status(429).json({ error: 'rate_limited', retryAfter });
      }

      // Try to reserve a short provisional slot while waiting for upload to avoid duplicates
      const provisional = await reserveProvisionalSlot(deviceId);
      if (!provisional.ok) {
        const retryAfter = Math.ceil((provisional.retryAfterMs || PROVISIONAL_CAPTURE_COOLDOWN_MS) / 1000);
        res.set('Retry-After', String(retryAfter));
        return res.status(429).json({ error: 'rate_limited', retryAfter });
      }
    }

    // If a similar job is already queued for this device, respond accepted
    const alreadyQueued = captureQueue.some(j => j.deviceId === deviceId && j.type === type);
    if (alreadyQueued) {
      return res.status(202).json({ success: true, queued: true });
    }

    // For manual requests, put them at front of queue for higher priority
    const job = { deviceId, type, requestedBy };
    if (type === 'manual') {
      captureQueue.unshift(job);
    } else {
      captureQueue.push(job);
    }

    await Log.create({ deviceId, type: 'command', message: `Enqueued take_screenshot (${type})` });
    res.status(202).json({ success: true, queued: true });
  } catch (error) {
    logger.error({ error }, 'Take screenshot command error');
    res.status(500).json({ error: 'Failed to send take screenshot command' });
  }
});

// POST /api/devices/:id/screenshot - Upload screenshot data from device (agent-authenticated)
// Uses a larger body limit since screenshots can be base64 encoded images
// Base64 encoding adds ~33% overhead, so 25mb limit safely accommodates large screenshots
router.post('/:id/screenshot', express.json({ limit: '25mb' }), authDevice, async (req, res) => {
  const startTime = Date.now();
  try {
    const { data: base64Data, timestamp, type = 'manual', compressed = false } = req.body;
    const deviceId = req.params.id;

    if (!base64Data) {
      return res.status(400).json({ error: 'No screenshot data provided' });
    }

    // Convert base64 to buffer
    const buffer = Buffer.from(base64Data, 'base64');
    logger.info({ bytes: buffer.length, compressed }, 'Received screenshot');

    const screenshotTimestamp = timestamp || Date.now();

    // Compute hash of buffer for deduplication (avoid double uploads/corruption)
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');
    // If a recent identical screenshot exists for this device (within 60s), reuse it
    try {
      const existing = await Screenshot.findOne({ deviceId, hash }).sort({ uploadedAt: -1 }).lean().exec();
      if (existing && (Date.now() - new Date(existing.uploadedAt).getTime()) < 60000) {
        // Return existing screenshot record to caller
        const fullUrl = await storage.getPublicUrl(existing.objectKey);
        const thumbUrl = existing.thumbnailKey ? await storage.getPublicUrl(existing.thumbnailKey) : null;
        return res.json({ success: true, screenshot: {
          id: existing._id,
          filename: existing.filename,
          objectKey: existing.objectKey,
          objectUrl: fullUrl,
          thumbnailKey: existing.thumbnailKey,
          thumbnailUrl: thumbUrl,
          timestamp: existing.uploadedAt,
          size: existing.size,
          thumbnailSize: existing.thumbnailSize,
          deduplicated: true
        }});
      }
    } catch (e) {
      // If dedupe check fails, continue with normal flow
    }

    // Detect input image format to preserve correct extension/content-type
    let detectedFormat = 'jpeg';
    try {
      const meta = await sharp(buffer).metadata();
      if (meta && meta.format) detectedFormat = meta.format; // 'jpeg','png','webp', etc.
    } catch (e) {
      // fallback to jpeg
      detectedFormat = 'jpeg';
    }

    const ext = detectedFormat === 'jpeg' ? 'jpg' : detectedFormat;
    const contentType = detectedFormat === 'png' ? 'image/png' : (detectedFormat === 'webp' ? 'image/webp' : 'image/jpeg');

    const filename = `screenshot_${deviceId}_${screenshotTimestamp}.${ext}`;

    // Upload full screenshot to configured storage (S3 or local fallback)
    const uploadResult = await storage.upload(deviceId, filename, buffer, contentType);

    // Generate thumbnail (320x180) and upload as well. Prefer JPEG thumbnails for broad compatibility
    const thumbnailBuffer = await sharp(buffer)
      .resize(320, 180, { fit: 'cover', position: 'center' })
      .jpeg({ quality: 70 })
      .toBuffer();

    const thumbResult = await storage.upload(deviceId, `${filename}_thumb.jpg`, thumbnailBuffer, 'image/jpeg');

    // Create database record referencing object storage keys/URLs
    const screenshot = await Screenshot.create({
      deviceId,
      filename: filename,
      objectKey: uploadResult.key,
      thumbnailKey: thumbResult.key,
      timestamp: new Date(screenshotTimestamp),
      size: uploadResult.size || buffer.length,
      hash,
      thumbnailSize: thumbResult.size || thumbnailBuffer.length,
      type
    });

    // Set full cooldown after successful upload to prevent immediate re-capture
    try {
      await setFullCooldown(deviceId);
    } catch (e) {}

    const duration = Date.now() - startTime;
    logger.info({ deviceId, filename, durationMs: duration, thumbnailBytes: thumbnailBuffer.length }, 'Screenshot saved');

    // Build public URLs where possible
    const fullUrl = await storage.getPublicUrl(screenshot.objectKey);
    const thumbUrl = await storage.getPublicUrl(screenshot.thumbnailKey);

    // Notify any real-time listeners (websocket/redis) that a new thumbnail is available
    try {
      publishToDevice(String(deviceId), { type: 'thumbnail:updated', screenshotId: screenshot._id, thumbnailKey: screenshot.thumbnailKey, timestamp: Date.now() });
    } catch (e) {
      // best-effort notification; ignore on failure
    }

    // Push SSE event to dashboard subscribers so thumbnails refresh instantly
    try {
      const sseData = JSON.stringify({
        deviceId,
        screenshotId: String(screenshot._id),
        thumbnailUrl: thumbUrl,
        timestamp: Date.now()
      });
      for (const resStream of sseDeviceSubscribers) {
        try {
          resStream.write(`event: thumbnail-updated\ndata: ${sseData}\n\n`);
        } catch (_) { /* ignore broken streams */ }
      }
    } catch (e) {
      // best-effort SSE push; ignore on failure
    }

    res.json({ 
      success: true, 
      screenshot: {
        id: screenshot._id,
        filename,
        objectKey: screenshot.objectKey,
        objectUrl: fullUrl,
        thumbnailKey: screenshot.thumbnailKey,
        thumbnailUrl: thumbUrl,
        timestamp: screenshotTimestamp,
        size: screenshot.size,
        thumbnailSize: screenshot.thumbnailSize,
        processingTime: duration
      }
    });

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error({ error, durationMs: duration }, 'Screenshot upload error');
    res.status(500).json({ error: 'Failed to save screenshot' });
  }
});


// Screen Sharing endpoints
router.post('/screen-sharing/start', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { sourceDeviceId, targetDeviceIds, shareType } = req.body;
    
    if (!sourceDeviceId || !targetDeviceIds || !Array.isArray(targetDeviceIds)) {
      return res.status(400).json({ error: 'Invalid parameters' });
    }

    // Send screen sharing start command to source device via CommandService (not self-referential fetch)
    await CommandService.sendCommand(sourceDeviceId, 'start_screen_sharing', {
      targetDevices: targetDeviceIds, shareType
    }, req.user?._id);

    // Send viewer mode command to target devices
    const viewerCommands = targetDeviceIds.map(targetId =>
      CommandService.sendCommand(targetId, 'start_viewer_mode', {
        sourceDevice: sourceDeviceId, shareType
      }, req.user?._id).catch(err => {
        logger.warn({ targetId, error: err.message }, 'Failed to send viewer command');
      })
    );
    await Promise.all(viewerCommands);

    await Log.create({
      type: 'screen_sharing',
      message: `Screen sharing started: ${shareType} mode from ${sourceDeviceId} to ${targetDeviceIds.length} devices`,
      timestamp: new Date()
    });

    res.json({ success: true, message: 'Screen sharing started' });
  } catch (error) {
    logger.error({ error }, 'Screen sharing start error');
    res.status(500).json({ error: 'Failed to start screen sharing' });
  }
});

router.post('/screen-sharing/stop', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    // Get online devices and send stop commands via CommandService
    const devices = await Device.find({ isOnline: true })
      .select('_id name')
      .lean();

    const stopCommands = devices.map(device =>
      CommandService.sendCommand(device._id, 'stop_screen_sharing', {}, req.user?._id).catch(err => {
        logger.warn({ deviceId: device._id, error: err.message }, 'Error stopping screen sharing on device');
      })
    );
    await Promise.all(stopCommands);

    await Log.create({
      type: 'screen_sharing',
      message: 'Screen sharing stopped for all devices',
      timestamp: new Date()
    });

    res.json({ success: true, message: 'Screen sharing stopped' });
  } catch (error) {
    logger.error({ error }, 'Screen sharing stop error');
    res.status(500).json({ error: 'Failed to stop screen sharing' });
  }
});

// Exam Mode endpoints
// OPTIMIZED: Batch operations for exam mode deployment (90% faster: 30s → 2s for 50 devices)
router.post('/exam-mode/start', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { examName, deviceIds, settings } = req.body;
    
    // Validation
    if (!examName || typeof examName !== 'string') {
      return res.status(400).json({ error: 'Valid exam name is required' });
    }
    
    if (!deviceIds || !Array.isArray(deviceIds) || deviceIds.length === 0) {
      return res.status(400).json({ error: 'At least one device ID is required' });
    }
    
    if (!settings || typeof settings !== 'object') {
      return res.status(400).json({ error: 'Valid settings object is required' });
    }

    // Verify devices exist (use .lean() for 40% faster)
    const devices = await Device.find({ _id: { $in: deviceIds } }).lean();
    if (devices.length === 0) {
      return res.status(404).json({ error: 'No valid devices found' });
    }

    // Filter out devices already in exam mode to prevent resetting their examStartTime
    const alreadyInExam = devices.filter(d => d.examMode === true);
    const availableDevices = devices.filter(d => d.examMode !== true);
    
    if (availableDevices.length === 0 && alreadyInExam.length > 0) {
      return res.status(409).json({ 
        error: 'All selected devices are already in exam mode',
        alreadyInExam: alreadyInExam.map(d => ({ deviceId: d._id, name: d.name, examName: d.examName }))
      });
    }

    const now = Date.now();
    const ONLINE_THRESHOLD = 30000; // 30 seconds

    // Normalize settings once — use `!== false` for boolean flags so
    // omitted settings default to true, but explicitly passing `false` is honored.
    // For `blockApplications`/`allowApplications` arrays, default to empty.
    const normalizedSettings = {
      blockInternet: settings.blockInternet !== false,
      blockUSB: (settings.blockUSB !== undefined ? settings.blockUSB : settings.blockUsb) !== false,
      blockPrinting: settings.blockPrinting !== false,
      lockScreens: settings.lockScreens || false, // lock screens defaults OFF (invasive)
      blockApplications: Array.isArray(settings.blockApplications) ? settings.blockApplications : [],
      allowApplications: Array.isArray(settings.allowApplications) ? settings.allowApplications : [],
      examDuration: typeof settings.examDuration === 'number' && settings.examDuration >= 0 ? settings.examDuration : 0,
      preventLogout: settings.preventLogout !== false,
      disableTaskManager: settings.disableTaskManager !== false,
      disableAltTab: (settings.disableAltTab !== undefined ? settings.disableAltTab : settings.blockAltTab) !== false,
      monitorScreens: settings.monitorScreens !== false,
      timerExpired: false // Reset on new exam start
    };

    // BATCH PREPARATION: Build arrays for batch insert (no sequential DB writes)
    // Only send commands to devices not already in exam mode
    const commands = [];
    const logs = [];
    const results = [];
    const newDeviceIds = availableDevices.map(d => d._id);
    
    availableDevices.forEach(device => {
      const isOnline = (now - new Date(device.lastSeen).getTime()) < ONLINE_THRESHOLD;
      
      // Prepare command
      commands.push({
        deviceId: device._id,
        command: 'start_exam_mode',
        params: {
          examName,
          settings: normalizedSettings
        },
        status: 'pending',
        createdAt: new Date()
      });
      
      // Prepare log
      logs.push({
        deviceId: device._id,
        type: 'exam_mode',
        message: `Exam mode started: ${examName} (Online: ${isOnline})`,
        timestamp: new Date()
      });
      
      // Track result
      results.push({
        deviceId: device._id,
        deviceName: device.name,
        success: true,
        isOnline
      });
    });

    // Include skipped devices in results
    alreadyInExam.forEach(device => {
      results.push({
        deviceId: device._id,
        deviceName: device.name,
        success: false,
        skipped: true,
        reason: `Already in exam mode: ${device.examName || 'unknown'}`
      });
    });

    // BATCH OPERATIONS: 3 parallel operations instead of 150+ sequential
    // Only update devices that aren't already in exam mode
    const batchOps = [
      commands.length > 0 ? Command.insertMany(commands, { ordered: false }) : Promise.resolve([]),
      logs.length > 0 ? Log.insertMany(logs, { ordered: false }) : Promise.resolve([]),
      newDeviceIds.length > 0 ? Device.updateMany(
        { _id: { $in: newDeviceIds } },
        { 
          $set: { 
            examMode: true,
            examName,
            examStartTime: new Date(),
            examSettings: normalizedSettings
          }
        }
      ) : Promise.resolve({ modifiedCount: 0 })
    ];
    const [createdCommands, createdLogs, updatedDevices] = await Promise.all(batchOps);

    // Publish created commands to devices channel (insertMany bypasses model post-save hooks)
    try {
      if (Array.isArray(createdCommands) && createdCommands.length > 0) {
        for (const cmdDoc of createdCommands) {
          try {
            const payload = {
              type: 'command',
              id: cmdDoc._id,
              command: cmdDoc.command,
              params: cmdDoc.params,
              createdAt: cmdDoc.createdAt
            };

            try {
              const signingKey = config.agent && config.agent.signingKey;
              if (signingKey) {
                const sig = signPayload(payload, signingKey);
                if (sig && sig.signature) {
                  payload._signature = sig.signature;
                  payload._signedAt = sig.ts;
                  payload._sigAlgo = 'HMAC-SHA256';
                }
              }
            } catch (sErr) {}

            try { metrics.commandsPublished.inc(); } catch (e) {}
            publishToDevice(String(cmdDoc.deviceId), payload);
          } catch (e) { logger.warn({ error: e }, 'Failed to publish created command'); }
        }
      }
    } catch (e) {
      logger.warn({ error: e }, 'Exam mode: failed to publish commands after insertMany');
    }

    // Create exam session record
    const examSession = {
      examName,
      deviceIds: devices.map(d => d._id),
      settings: normalizedSettings,
      startTime: new Date(),
      status: 'active',
      totalDevices: devices.length,
      onlineDevices: results.filter(r => r.isOnline).length
    };

    // Store exam session in logs (single write)
    await Log.create({
      type: 'exam_session',
      message: `Exam session started: ${examName} on ${devices.length} devices`,
      details: { examSession, deviceCount: devices.length },
      timestamp: new Date()
    });

    const onlineCount = results.filter(r => r.isOnline).length;

    res.json({ 
      success: true, 
      examSession,
      count: devices.length,
      onlineCount,
      message: `Exam mode started on ${devices.length} devices (${onlineCount} online)` 
    });
  } catch (error) {
    logger.error({ error }, 'Exam mode start error');
    res.status(500).json({ 
      error: 'Failed to start exam mode',
      details: error.message 
    });
  }
});

// OPTIMIZED: Batch operations for exam mode stop (90% faster)
router.post('/exam-mode/stop', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { examName, deviceIds } = req.body;
    
    // If no device IDs provided, get all devices currently in exam mode
    let targetDevices;
    if (deviceIds && Array.isArray(deviceIds) && deviceIds.length > 0) {
      targetDevices = await Device.find({ _id: { $in: deviceIds } }).lean();
    } else {
      targetDevices = await Device.find({ examMode: true }).lean();
    }
    
    if (targetDevices.length === 0) {
      return res.status(404).json({ 
        error: 'No devices found to stop exam mode',
        message: 'No devices are currently in exam mode'
      });
    }

    const now = Date.now();
    const ONLINE_THRESHOLD = 30000;
    const targetDeviceIds = targetDevices.map(d => d._id);

    // BATCH PREPARATION: Build arrays for batch operations
    const commands = [];
    const logs = [];
    const results = [];
    
    targetDevices.forEach(device => {
      const isOnline = (now - new Date(device.lastSeen).getTime()) < ONLINE_THRESHOLD;
      const currentExamName = device.examName || examName || 'Unknown';
      
      // Prepare command
      commands.push({
        deviceId: device._id,
        command: 'stop_exam_mode',
        params: { examName: currentExamName },
        status: 'pending',
        createdAt: new Date()
      });
      
      // Prepare log
      logs.push({
        deviceId: device._id,
        type: 'exam_mode',
        message: `Exam mode stopped: ${currentExamName} (Online: ${isOnline})`,
        timestamp: new Date()
      });
      
      // Track result
      results.push({
        deviceId: device._id,
        deviceName: device.name,
        success: true,
        isOnline,
        examName: currentExamName
      });
    });

    // BATCH OPERATIONS: 3 parallel operations instead of 100+ sequential
    const [createdCommands] = await Promise.all([
      Command.insertMany(commands, { ordered: false }),
      Log.insertMany(logs, { ordered: false }),
      Device.updateMany(
        { _id: { $in: targetDeviceIds } },
        { 
          $set: { 
            examMode: false,
            examName: null,
            examStartTime: null,
            examSettings: {}
          }
        }
      )
    ]);

    // Publish stop commands to devices via WebSocket/Redis (CRITICAL for real-time delivery)
    try {
      if (Array.isArray(createdCommands) && createdCommands.length > 0) {
        for (const cmdDoc of createdCommands) {
          try {
            const payload = {
              type: 'command',
              id: cmdDoc._id,
              command: cmdDoc.command,
              params: cmdDoc.params,
              createdAt: cmdDoc.createdAt
            };

            try {
              const signingKey = config.agent && config.agent.signingKey;
              if (signingKey) {
                const sig = signPayload(payload, signingKey);
                if (sig && sig.signature) {
                  payload._signature = sig.signature;
                  payload._signedAt = sig.ts;
                  payload._sigAlgo = 'HMAC-SHA256';
                }
              }
            } catch (sErr) {}

            try { metrics.commandsPublished.inc(); } catch (e) {}
            publishToDevice(String(cmdDoc.deviceId), payload);
          } catch (e) { logger.warn({ error: e }, 'Failed to publish stop exam command'); }
        }
      }
    } catch (e) {
      logger.warn({ error: e }, 'Exam mode stop: failed to publish commands after insertMany');
    }

    // Log exam session end (single write)
    await Log.create({
      type: 'exam_session',
      message: `Exam session ended: ${examName || 'Multiple exams'} (${targetDevices.length} devices)`,
      details: { deviceCount: targetDevices.length },
      timestamp: new Date()
    });

    const onlineCount = results.filter(r => r.isOnline).length;

    res.json({ 
      success: true, 
      count: targetDevices.length,
      onlineCount,
      message: `Exam mode stopped on ${targetDevices.length} devices (${onlineCount} online)` 
    });
  } catch (error) {
    logger.error({ error }, 'Exam mode stop error');
    res.status(500).json({ 
      error: 'Failed to stop exam mode',
      details: error.message 
    });
  }
});

// Get exam mode status for all devices
router.get('/exam-mode/status', protect, async (req, res) => {
  try {
    const devices = await Device.find()
      .select('_id name lastSeen examMode examName examStartTime examSettings')
      .lean();
    const now = Date.now();
    
    const examStatus = devices.map(device => {
      const lastSeenTime = new Date(device.lastSeen).getTime();
      const isOnline = (now - lastSeenTime) < 30000;
      const elapsedMinutes = device.examStartTime 
        ? Math.floor((now - new Date(device.examStartTime).getTime()) / 60000) 
        : null;
      const configuredDuration = device.examSettings?.examDuration || 0;
      const timerExpired = device.examSettings?.timerExpired || 
        (configuredDuration > 0 && elapsedMinutes !== null && elapsedMinutes >= configuredDuration);
      
      return {
        deviceId: device._id,
        deviceName: device.name,
        isOnline,
        lastSeen: device.lastSeen,
        examMode: device.examMode || false,
        examName: device.examName || null,
        examStartTime: device.examStartTime || null,
        examDuration: elapsedMinutes, // elapsed minutes
        configuredDuration, // total configured duration
        timerExpired, // true if duration exceeded
        examSettings: device.examMode ? device.examSettings : null
      };
    });

    // Group statistics
    const stats = {
      totalDevices: devices.length,
      onlineDevices: examStatus.filter(d => d.isOnline).length,
      offlineDevices: examStatus.filter(d => !d.isOnline).length,
      devicesInExamMode: examStatus.filter(d => d.examMode).length,
      onlineInExamMode: examStatus.filter(d => d.isOnline && d.examMode).length,
      offlineInExamMode: examStatus.filter(d => !d.isOnline && d.examMode).length,
      timerExpiredDevices: examStatus.filter(d => d.examMode && d.timerExpired).length
    };

    // Get unique active exams
    const activeExams = [...new Set(
      examStatus
        .filter(d => d.examMode && d.examName)
        .map(d => d.examName)
    )];

    res.json({ 
      success: true, 
      examStatus,
      stats,
      activeExams,
      timestamp: new Date()
    });
  } catch (error) {
    logger.error({ error }, 'Exam mode status error');
    res.status(500).json({ 
      error: 'Failed to get exam mode status',
      details: error.message 
    });
  }
});

// Emergency override - immediately stop exam mode on specific device
router.post('/exam-mode/emergency-override/:deviceId', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { deviceId } = req.params;
    const { reason } = req.body;

    const device = await Device.findById(deviceId).lean();
    if (!device) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Clear exam mode state in database so dashboard reflects the change immediately
    await Device.updateOne(
      { _id: deviceId },
      { $set: { examMode: false, examName: null, examStartTime: null, examSettings: {} } }
    );

    // Send emergency override command to the agent
    const cmd = await CommandService.sendCommand(deviceId, 'emergency_override', { reason: reason || 'Emergency override' }, req.user?._id);

    await Log.create({ 
      deviceId, 
      type: 'emergency_override', 
      message: `Emergency override: ${reason || 'No reason provided'}` 
    });

    res.json({ 
      success: true, 
      command: cmd,
      message: `Emergency override executed on ${device.name}` 
    });
  } catch (error) {
    logger.error({ error }, 'Emergency override error');
    res.status(500).json({ error: 'Failed to execute emergency override' });
  }
});

// Emergency Restore All - immediately stop exam mode and restore ALL restrictions on ALL active exam devices
// When force=true, also targets ALL online devices (for stuck restrictions where DB was already cleared)
router.post('/exam-mode/emergency-restore-all', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { reason, force } = req.body;

    // Find devices to target
    let targetDevices;
    if (force) {
      // Force mode: target ALL online devices (covers cases where DB says no exam but agent still has restrictions)
      targetDevices = await Device.find({ isOnline: true }).lean();
      // Also include any offline devices that still show examMode: true in DB
      const offlineExamDevices = await Device.find({ examMode: true, isOnline: { $ne: true } }).lean();
      const seenIds = new Set(targetDevices.map(d => String(d._id)));
      for (const d of offlineExamDevices) {
        if (!seenIds.has(String(d._id))) targetDevices.push(d);
      }
    } else {
      // Normal mode: only target devices with exam mode active in DB
      targetDevices = await Device.find({ examMode: true }).lean();
    }

    if (targetDevices.length === 0) {
      return res.json({ success: true, message: 'No devices to restore', restored: 0, failed: 0, total: 0 });
    }

    const targetDeviceIds = targetDevices.map(d => d._id);

    // BATCH: Clear exam mode state on all targeted devices
    await Device.updateMany(
      { _id: { $in: targetDeviceIds } },
      { $set: { examMode: false, examName: null, examStartTime: null, examSettings: {} } }
    );

    // Send emergency_reset commands in parallel with concurrency control
    const BATCH_SIZE = 20;
    const results = [];
    for (let i = 0; i < targetDevices.length; i += BATCH_SIZE) {
      const batch = targetDevices.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.allSettled(
        batch.map(device =>
          CommandService.sendCommand(device._id, 'emergency_reset', {
            reason: reason || 'Emergency Restore All',
            restoreAll: true,
            force: !!force
          }, req.user?._id).then(cmd => ({ deviceId: device._id, name: device.name, success: true }))
        )
      );
      
      batchResults.forEach((result, idx) => {
        const device = batch[idx];
        if (result.status === 'fulfilled') {
          results.push(result.value);
        } else {
          logger.warn({ error: result.reason, deviceId: device._id }, 'Emergency restore failed for device');
          results.push({ deviceId: device._id, name: device.name, success: false, error: result.reason?.message || String(result.reason) });
        }
      });
    }

    await Log.create({
      type: 'emergency_restore_all',
      message: `Emergency Restore All${force ? ' (FORCE)' : ''}: ${results.filter(r => r.success).length}/${targetDevices.length} devices restored by ${req.user?.username || 'system'}. Reason: ${reason || 'No reason provided'}`
    });

    res.json({
      success: true,
      restored: results.filter(r => r.success).length,
      failed: results.filter(r => !r.success).length,
      total: targetDevices.length,
      results,
      message: `Emergency restore sent to ${results.filter(r => r.success).length}/${targetDevices.length} devices${force ? ' (force mode)' : ''}`
    });
  } catch (error) {
    logger.error({ error }, 'Emergency Restore All error');
    res.status(500).json({ error: 'Failed to execute emergency restore' });
  }
});

// Extend exam time for specific devices
router.post('/exam-mode/extend-time', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { deviceIds, additionalMinutes } = req.body;
    
    if (!deviceIds || !Array.isArray(deviceIds) || deviceIds.length === 0) {
      return res.status(400).json({ error: 'deviceIds must be a non-empty array' });
    }
    
    if (!additionalMinutes || typeof additionalMinutes !== 'number' || additionalMinutes <= 0) {
      return res.status(400).json({ error: 'additionalMinutes must be a positive number' });
    }

    // Update exam duration in database so auto-expiry scheduler respects the extension
    // Uses $inc to atomically add minutes to the existing examDuration (stored in minutes)
    try {
      await Device.updateMany(
        { _id: { $in: deviceIds }, examMode: true },
        { $inc: { 'examSettings.examDuration': additionalMinutes } }
      );
    } catch (dbErr) {
      logger.warn({ error: dbErr }, 'Failed to update exam duration in DB (continuing with command delivery)');
    }

    // Send extend commands in parallel batches
    const BATCH_SIZE = 20;
    const results = [];
    for (let i = 0; i < deviceIds.length; i += BATCH_SIZE) {
      const batch = deviceIds.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.allSettled(
        batch.map(async (deviceId) => {
          const cmd = await CommandService.sendCommand(deviceId, 'extend_exam_time', { additionalMinutes }, req.user?._id);
          await Log.create({ 
            deviceId, 
            type: 'exam_mode', 
            message: `Exam time extended by ${additionalMinutes} minutes` 
          });
          return { deviceId, success: true, command: cmd };
        })
      );
      
      batchResults.forEach((result, idx) => {
        if (result.status === 'fulfilled') {
          results.push(result.value);
        } else {
          const deviceId = batch[idx];
          logger.error({ error: result.reason, deviceId }, 'Error extending exam time on device');
          results.push({ deviceId, success: false, error: result.reason?.message || String(result.reason) });
        }
      });
    }

    res.json({ 
      success: true, 
      results,
      message: `Exam time extended on ${results.filter(r => r.success).length} devices` 
    });
  } catch (error) {
    logger.error({ error }, 'Extend exam time error');
    res.status(500).json({ error: 'Failed to extend exam time' });
  }
});

// Get exam mode statistics
router.get('/exam-mode/stats', protect, async (req, res) => {
  try {
    const devices = await Device.find()
      .select('_id name lastSeen examMode examName examStartTime')
      .lean();
    const now = Date.now();
    const ONLINE_THRESHOLD = 30 * 1000;

    const stats = {
      totalDevices: devices.length,
      onlineDevices: devices.filter(d => (now - new Date(d.lastSeen).getTime()) < ONLINE_THRESHOLD).length,
      devicesInExamMode: devices.filter(d => d.examMode).length,
      examSessions: devices.filter(d => d.examName).map(d => ({
        deviceName: d.name,
        examName: d.examName,
        startTime: d.examStartTime,
        duration: d.examStartTime ? Math.floor((now - new Date(d.examStartTime).getTime()) / 60000) : 0
      })),
      recentExamLogs: await Log.find({ type: 'exam_mode' }).sort({ timestamp: -1 }).limit(10).lean()
    };

    res.json({ success: true, stats });
  } catch (error) {
    logger.error({ error }, 'Exam mode stats error');
    res.status(500).json({ error: 'Failed to get exam mode statistics' });
  }
});

// PUT /api/devices/:id/group - Assign device to a group
router.put('/:id/group', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { group } = req.body;
    const device = await Device.findByIdAndUpdate(req.params.id, { group }, { new: true });
    if (!device) return res.status(404).json({ error: 'Device not found' });
    await Log.create({ deviceId: device._id, type: 'status', message: `Assigned to group: ${group}` });
    res.json(device);
  } catch (error) {
    logger.error({ error }, 'Error assigning device group');
    res.status(500).json({ error: 'Failed to assign group' });
  }
});

// GET /api/devices/export - Export all devices as CSV
router.get('/export', protect, requireMinRole('admin'), async (req, res) => {
  try {
    const devices = await Device.find()
      .select('name ip group status lastSeen cpu memory')
      .lean();
    const header = ['Name', 'IP', 'Group', 'Status', 'LastSeen', 'CPU', 'Memory'];
    const rows = devices.map(d => [d.name, d.ip, d.group || '', d.status, d.lastSeen ? d.lastSeen.toISOString() : '', d.cpu || '', d.memory || '']);
    const csv = [header, ...rows].map(r => r.map(x => `"${x}"`).join(',')).join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="devices.csv"');
    res.send(csv);
  } catch (error) {
    logger.error({ error }, 'Error exporting devices');
    res.status(500).json({ error: 'Failed to export devices' });
  }
});

// (Detailed logs export implemented later)

// GET /api/logs - Get all logs (optionally filter by deviceId, type, search)
router.get('/logs', protect, async (req, res) => {
  try {
    const { deviceId, type, search } = req.query;
    let query = {};
    if (deviceId) query.deviceId = deviceId;
    if (type) query.type = type;
    if (search) query.message = { $regex: escapeRegex(search), $options: 'i' };
    const logs = await Log.find(query).populate('deviceId').sort({ timestamp: -1 }).limit(200).lean();
    res.json(logs);
  } catch (error) {
    logger.error({ error }, 'Error fetching logs');
    res.status(500).json({ error: 'Failed to fetch logs' });
  }
});

// GET /api/logs/export - Export logs as CSV
router.get('/logs/export', protect, requireMinRole('admin'), async (req, res) => {
  const { deviceId, type, search } = req.query;
  let query = {};
  if (deviceId) query.deviceId = deviceId;
  if (type) query.type = type;
  if (search) query.message = { $regex: escapeRegex(search), $options: 'i' };
  
  try {
    const logs = await Log.find(query).populate('deviceId').sort({ timestamp: -1 }).lean();
    
    // Create CSV content
    const csvHeader = 'Timestamp,Device,Type,Message\n';
    const csvRows = logs.map(log => {
      const deviceName = (log.deviceId ? log.deviceId.name : 'Unknown').replace(/"/g, '""');
      const timestamp = new Date(log.timestamp).toISOString();
      const message = (log.message || '').replace(/"/g, '""'); // Escape quotes
      return `"${timestamp}","${deviceName}","${log.type}","${message}"`;
    }).join('\n');
    
    const csvContent = csvHeader + csvRows;
    
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="labmonitor_logs.csv"');
    res.send(csvContent);
  } catch (error) {
    logger.error({ error }, 'Export error');
    res.status(500).json({ error: 'Failed to export logs' });
  }
});

// Network Monitoring endpoint
router.get('/:id/network-stats', protect, async (req, res) => {
  const { id } = req.params;
  const { range = '1h' } = req.query;
  
  try {
    const device = await Device.findById(id).lean();
    if (!device) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Calculate time range
    const now = new Date();
    let startTime;
    switch (range) {
      case '1h':
        startTime = new Date(now.getTime() - 60 * 60 * 1000);
        break;
      case '6h':
        startTime = new Date(now.getTime() - 6 * 60 * 60 * 1000);
        break;
      case '24h':
        startTime = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        break;
      default:
        startTime = new Date(now.getTime() - 60 * 60 * 1000);
    }

    // Get network logs for the device
    const networkLogs = await Log.find({
      deviceId: id,
      type: 'network',
      timestamp: { $gte: startTime }
    }).sort({ timestamp: -1 }).lean();

    // Calculate network statistics
    const stats = {
      downloadSpeed: 0,
      uploadSpeed: 0,
      dataUsed: 0,
      latency: 0,
      connections: [],
      alerts: []
    };

    if (networkLogs.length > 0) {
      // Calculate average speeds and data usage
      let totalDownload = 0;
      let totalUpload = 0;
      let totalData = 0;
      let totalLatency = 0;
      let latencyCount = 0;

      networkLogs.forEach(log => {
        const data = log.data || {};
        if (data.downloadSpeed) totalDownload += data.downloadSpeed;
        if (data.uploadSpeed) totalUpload += data.uploadSpeed;
        if (data.dataUsed) totalData += data.dataUsed;
        if (data.latency) {
          totalLatency += data.latency;
          latencyCount++;
        }
        if (data.connections) {
          stats.connections = data.connections;
        }
      });

      const count = networkLogs.length;
      stats.downloadSpeed = Math.round((totalDownload / count) * 100) / 100;
      stats.uploadSpeed = Math.round((totalUpload / count) * 100) / 100;
      stats.dataUsed = Math.round((totalData / 1024) * 100) / 100; // Convert to GB
      stats.latency = latencyCount > 0 ? Math.round(totalLatency / latencyCount) : 0;
    }

    // Get network alerts
    const networkAlerts = await Log.find({
      deviceId: id,
      type: 'network_alert',
      timestamp: { $gte: startTime }
    }).sort({ timestamp: -1 }).limit(10).lean();

    stats.alerts = networkAlerts.map(alert => ({
      message: alert.message,
      timestamp: alert.timestamp
    }));

    res.json(stats);
  } catch (error) {
    logger.error({ error }, 'Network stats error');
    res.status(500).json({ error: 'Failed to get network statistics' });
  }
});

// POST /api/devices/bulk/kill-process - Kill process on all devices
router.post('/bulk/kill-process', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { process_name } = req.body;
    if (!process_name) return res.status(400).json({ error: 'process_name required' });
    
    const devices = await Device.find({ isOnline: true })
      .select('_id')
      .lean();
    const commands = devices.map(device => 
      CommandService.sendCommand(device._id, 'kill_process', { process_name }, req.user?._id)
    );
    await Promise.all(commands);
    await Log.create({ 
      type: 'bulk_command', 
      message: `Bulk kill process: ${process_name} on ${devices.length} devices` 
    });
    
    res.json({ success: true, devicesAffected: devices.length });
  } catch (error) {
    logger.error({ error }, 'Bulk kill error');
    res.status(500).json({ error: 'Failed to kill process on devices' });
  }
});

// POST /api/devices/bulk/block-process - Block process on all devices
router.post('/bulk/block-process', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { process_name } = req.body;
    if (!process_name) return res.status(400).json({ error: 'process_name required' });
    
    const devices = await Device.find({ isOnline: true })
      .select('_id')
      .lean();
    const commands = devices.map(device => 
      CommandService.sendCommand(device._id, 'block_process', { process_name }, req.user?._id)
    );
    await Promise.all(commands);
    await Log.create({ 
      type: 'bulk_command', 
      message: `Bulk block process: ${process_name} on ${devices.length} devices` 
    });
    
    res.json({ success: true, devicesAffected: devices.length });
  } catch (error) {
    logger.error({ error }, 'Bulk block error');
    res.status(500).json({ error: 'Failed to block process on devices' });
  }
});

// POST /api/devices/bulk/lock - Lock all devices in a lab
router.post('/bulk/lock', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { lab, deviceIds, reason, message } = req.body;

    // Build device filter
    const filter = { isOnline: true };
    if (deviceIds && Array.isArray(deviceIds) && deviceIds.length > 0) {
      filter._id = { $in: deviceIds };
    } else if (lab) {
      filter.lab = lab;
    }

    // Check organization feature access
    if (req.user) {
      const org = await Organization.findById(req.user.organizationId).lean();
      
      if (org && org.features && org.features.bulkOperations === false) {
        return res.status(403).json({
          success: false,
          error: 'Feature not enabled',
          message: 'Bulk operations feature is not enabled for your organization'
        });
      }
    }

    const devices = await Device.find(filter)
      .select('_id name platform version lab organizationId')
      .lean();

    if (devices.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No devices found',
        message: 'No online devices match the specified criteria'
      });
    }

    // Generate bulk operation ID for tracking
    const bulkOperationId = new mongoose.Types.ObjectId();

    const results = [];
    for (const device of devices) {
      try {
        const cmd = await CommandService.sendCommand(device._id, 'lock_screen', { message: message || 'Bulk lock by administrator' }, req.user?._id);

        // Create audit log
        await CommandLog.logCommand({
          commandId: cmd._id,
          deviceId: device._id,
          commandType: 'lock_screen',
          commandParams: { message },
          initiatedBy: {
            userId: req.user?._id || null,
            username: req.user?.username || 'system',
            role: req.user?.role || 'system',
            ipAddress: req.ip || req.connection?.remoteAddress
          },
          organizationId: device.organizationId || req.user?.organizationId,
          deviceInfo: {
            name: device.name,
            platform: device.platform,
            version: device.version,
            lab: device.lab
          },
          metadata: {
            reason: reason || 'Bulk lock operation',
            bulkOperation: true,
            bulkOperationId
          }
        });

        await Log.create({ 
          deviceId: device._id, 
          type: 'command', 
          message: `Bulk lock screen command by ${req.user?.username || 'system'}${lab ? ` (Lab: ${lab})` : ''}` 
        });

        results.push({ 
          deviceId: device._id, 
          deviceName: device.name, 
          lab: device.lab,
          success: true, 
          command: cmd 
        });
      } catch (error) {
        logger.error({ error, deviceId: device._id }, 'Error locking device');
        results.push({ 
          deviceId: device._id, 
          deviceName: device.name,
          lab: device.lab,
          success: false, 
          error: error.message 
        });
      }
    }

    // Track usage metric
    try {
      await UsageMetric.create({
        userId: req.user?._id,
        organizationId: req.user?.organizationId,
        eventType: 'bulk_lock_screens',
        metadata: {
          lab,
          deviceCount: devices.length,
          successCount: results.filter(r => r.success).length,
          bulkOperationId,
          reason
        }
      });
    } catch (err) {
      logger.warn({ error: err.message }, 'Failed to track usage metric (bulk lock)');
    }

    res.json({ 
      success: true, 
      results,
      bulkOperationId,
      totalDevices: devices.length,
      successCount: results.filter(r => r.success).length,
      failureCount: results.filter(r => !r.success).length,
      message: `Lock screen sent to ${results.filter(r => r.success).length}/${devices.length} devices${lab ? ` in ${lab}` : ''}`
    });
  } catch (error) {
    logger.error({ error }, 'Bulk lock error');
    res.status(500).json({ 
      success: false,
      error: 'Failed to execute bulk lock command',
      message: error.message
    });
  }
});

// POST /api/devices/bulk/shutdown - Shutdown all devices in a lab
router.post('/bulk/shutdown', protect, requireMinRole('teacher'), async (req, res) => {
  try {
    const { lab, deviceIds, delay = 30, force = false, reason, message } = req.body;

    // Build device filter
    const filter = { isOnline: true };
    if (deviceIds && Array.isArray(deviceIds) && deviceIds.length > 0) {
      filter._id = { $in: deviceIds };
    } else if (lab) {
      filter.lab = lab;
    }

    // Check organization feature access
    if (req.user) {
      const org = await Organization.findById(req.user.organizationId).lean();
      
      if (org && org.features) {
        if (org.features.bulkOperations === false) {
          return res.status(403).json({
            success: false,
            error: 'Feature not enabled',
            message: 'Bulk operations feature is not enabled for your organization'
          });
        }
        
        if (org.features.remoteShutdown === false) {
          return res.status(403).json({
            success: false,
            error: 'Feature not enabled',
            message: 'Remote shutdown feature is not enabled for your organization'
          });
        }

        if (force && org.subscription.tier !== 'enterprise') {
          return res.status(403).json({
            success: false,
            error: 'Feature restricted',
            message: 'Force shutdown requires enterprise tier'
          });
        }
      }
    }

    const devices = await Device.find(filter)
      .select('_id name platform version lab organizationId')
      .lean();

    if (devices.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No devices found',
        message: 'No online devices match the specified criteria'
      });
    }

    // Validate delay
    const shutdownDelay = Math.max(0, Math.min(parseInt(delay) || 30, 3600));

    // Generate bulk operation ID for tracking
    const bulkOperationId = new mongoose.Types.ObjectId();

    const results = [];
    for (const device of devices) {
      try {
        const cmd = await CommandService.sendCommand(device._id, 'shutdown_system', {
          delay: shutdownDelay,
          force: Boolean(force),
          message: message || `Bulk shutdown in ${shutdownDelay} seconds`,
          canCancel: !force
        }, req.user?._id);

        // Create audit log
        await CommandLog.logCommand({
          commandId: cmd._id,
          deviceId: device._id,
          commandType: 'shutdown_system',
          commandParams: { delay: shutdownDelay, force, message },
          initiatedBy: {
            userId: req.user?._id || null,
            username: req.user?.username || 'system',
            role: req.user?.role || 'system',
            ipAddress: req.ip || req.connection?.remoteAddress
          },
          organizationId: device.organizationId || req.user?.organizationId,
          deviceInfo: {
            name: device.name,
            platform: device.platform,
            version: device.version,
            lab: device.lab
          },
          metadata: {
            reason: reason || 'Bulk shutdown operation',
            bulkOperation: true,
            bulkOperationId,
            force,
            canCancel: !force
          }
        });

        await Log.create({ 
          deviceId: device._id, 
          type: 'command', 
          message: `Bulk shutdown command by ${req.user?.username || 'system'} (${shutdownDelay}s delay${force ? ', forced' : ''})${lab ? ` (Lab: ${lab})` : ''}` 
        });

        results.push({ 
          deviceId: device._id, 
          deviceName: device.name,
          lab: device.lab,
          success: true, 
          command: cmd 
        });
      } catch (error) {
        logger.error({ error, deviceId: device._id }, 'Error shutting down device');
        results.push({ 
          deviceId: device._id, 
          deviceName: device.name,
          lab: device.lab,
          success: false, 
          error: error.message 
        });
      }
    }

    // Track usage metric
    try {
      await UsageMetric.create({
        userId: req.user?._id,
        organizationId: req.user?.organizationId,
        eventType: 'bulk_shutdown',
        metadata: {
          lab,
          deviceCount: devices.length,
          successCount: results.filter(r => r.success).length,
          bulkOperationId,
          delay: shutdownDelay,
          force,
          reason
        }
      });
    } catch (err) {
      logger.warn({ error: err.message }, 'Failed to track usage metric (bulk shutdown)');
    }

    res.json({ 
      success: true, 
      results,
      bulkOperationId,
      totalDevices: devices.length,
      successCount: results.filter(r => r.success).length,
      failureCount: results.filter(r => !r.success).length,
      countdown: shutdownDelay,
      canCancel: !force,
      message: `Shutdown command sent to ${results.filter(r => r.success).length}/${devices.length} devices${lab ? ` in ${lab}` : ''} (${shutdownDelay}s countdown)`
    });
  } catch (error) {
    logger.error({ error }, 'Bulk shutdown error');
    res.status(500).json({ 
      success: false,
      error: 'Failed to execute bulk shutdown command',
      message: error.message
    });
  }
});

// GET /api/devices/report - Generate comprehensive report
router.get('/report', protect, requireMinRole('admin'), async (req, res) => {
  try {
    const devices = await Device.find()
      .select('_id name ip status isOnline cpu memory diskUsage uptime processes procList blocklist lastSeen examMode')
      .lean();
    const logs = await Log.find().sort({ timestamp: -1 }).limit(1000).lean();
    const commands = await Command.find().sort({ createdAt: -1 }).limit(100).lean();
    
    const report = {
      timestamp: new Date().toISOString(),
      summary: {
        totalDevices: devices.length,
        onlineDevices: devices.filter(d => d.isOnline).length,
        offlineDevices: devices.filter(d => !d.isOnline).length,
        totalProcesses: devices.reduce((sum, d) => sum + (d.processes?.length || 0), 0),
        blockedProcesses: devices.reduce((sum, d) => sum + (d.procList?.length || 0), 0),
        totalLogs: logs.length,
        totalCommands: commands.length,
        averageCPU: devices.length > 0 ? Math.round(devices.reduce((sum, d) => sum + (d.cpu || 0), 0) / devices.length) : 0,
        averageMemory: devices.length > 0 ? Math.round(devices.reduce((sum, d) => sum + (d.memory || 0), 0) / devices.length) : 0
      },
      devices: devices.map(d => ({
        id: d._id,
        name: d.name,
        ip: d.ip,
  // lab removed
        status: d.status,
        isOnline: d.isOnline,
        cpu: d.cpu,
        memory: d.memory,
        diskUsage: d.diskUsage,
        uptime: d.uptime,
        processes: d.processes?.length || 0,
        blockedProcesses: d.procList?.length || 0,
        blockedWebsites: d.blocklist?.length || 0,
        lastSeen: d.lastSeen,
        examMode: d.examMode
      })),
      recentLogs: logs.slice(0, 100),
      recentCommands: commands.slice(0, 50),
      // labs aggregation removed
    };
    
    res.json(report);
  } catch (error) {
    logger.error({ error }, 'Report error');
    res.status(500).json({ error: 'Failed to generate report' });
  }
});

// GET /api/devices/statistics - Get device statistics
router.get('/statistics', protect, async (req, res) => {
  try {
    const devices = await Device.find()
      .select('_id lastSeen cpu memory diskUsage processes examMode')
      .lean();
    const now = Date.now();
    const ONLINE_THRESHOLD = 30 * 1000; // 30 seconds
    
    const stats = {
      total: devices.length,
      online: 0,
      offline: 0,
      recentlyOffline: 0,
      averageCPU: 0,
      averageMemory: 0,
      averageDiskUsage: 0,
      totalProcesses: 0,
      examModeActive: 0
    };
    
    let totalCPU = 0;
    let totalMemory = 0;
    let totalDiskUsage = 0;
    let onlineCount = 0;
    
    devices.forEach(device => {
      const timeSinceLastSeen = now - new Date(device.lastSeen).getTime();
      const isOnline = timeSinceLastSeen < ONLINE_THRESHOLD;
      
      if (isOnline) {
        stats.online++;
        onlineCount++;
        if (device.cpu !== undefined) totalCPU += device.cpu;
        if (device.memory !== undefined) totalMemory += device.memory;
        if (device.diskUsage !== undefined) totalDiskUsage += device.diskUsage;
        if (device.processes) stats.totalProcesses += device.processes.length;
      } else {
        stats.offline++;
        if (timeSinceLastSeen < 60000) { // Less than 1 minute
          stats.recentlyOffline++;
        }
      }
      
  // Lab aggregation removed
      
      // Count exam mode devices
      if (device.examMode) {
        stats.examModeActive++;
      }
    });
    
    // Calculate averages
    if (onlineCount > 0) {
      stats.averageCPU = Math.round(totalCPU / onlineCount);
      stats.averageMemory = Math.round(totalMemory / onlineCount);
      stats.averageDiskUsage = Math.round(totalDiskUsage / onlineCount);
    }
    
    res.json(stats);
  } catch (error) {
    logger.error({ error }, 'Error getting device statistics');
    res.status(500).json({ error: 'Failed to get device statistics' });
  }
});

// ============================================
// ENHANCED DEVICE ANALYTICS & MONITORING APIs
// ============================================

const DeviceService = require('../services/deviceService');
const archiver = require('archiver');

// GET /api/devices/:id/health - Get device health score
router.get('/:id/health', protect, async (req, res) => {
  try {
    const { id } = req.params;
    const device = await DeviceService.getDeviceWithHealth(id);
    
    if (!device) {
      return res.status(404).json({ error: 'Device not found' });
    }

    res.json({
      deviceId: id,
      healthScore: device.healthScore,
      healthStatus: device.healthStatus,
      metrics: {
        cpu: device.cpu || 0,
        memory: device.memory || 0,
        diskUsage: device.diskUsage || 0,
        isOnline: device.isOnline
      },
      timestamp: new Date()
    });
  } catch (error) {
    logger.error({ error }, 'Error getting device health');
    res.status(500).json({ error: 'Failed to get device health' });
  }
});

// GET /api/devices/:id/performance/history - Get performance history
router.get('/:id/performance/history', protect, async (req, res) => {
  try {
    const { id } = req.params;
    const hours = parseInt(req.query.hours) || 24;
    const limit = parseInt(req.query.limit) || 100;

    const history = await DeviceService.getPerformanceHistory(id, hours, limit);
    res.json(history);
  } catch (error) {
    logger.error({ error }, 'Error getting performance history');
    res.status(500).json({ error: 'Failed to get performance history' });
  }
});

// GET /api/devices/:id/anomalies - Detect performance anomalies
router.get('/:id/anomalies', protect, async (req, res) => {
  try {
    const { id } = req.params;
    const anomalies = await DeviceService.detectAnomalies(id);
    res.json(anomalies);
  } catch (error) {
    logger.error({ error }, 'Error detecting anomalies');
    res.status(500).json({ error: 'Failed to detect anomalies' });
  }
});

// GET /api/devices/:id/prediction - Predict future resource usage
router.get('/:id/prediction', protect, async (req, res) => {
  try {
    const { id } = req.params;
    const hours = parseInt(req.query.hours) || 4;
    
    const prediction = await DeviceService.predictResourceUsage(id, hours);
    res.json(prediction);
  } catch (error) {
    logger.error({ error }, 'Error predicting resource usage');
    res.status(500).json({ error: 'Failed to predict resource usage' });
  }
});

// POST /api/devices/compare - Compare multiple devices
router.post('/compare', protect, async (req, res) => {
  try {
    const { deviceIds } = req.body;
    
    if (!Array.isArray(deviceIds) || deviceIds.length === 0) {
      return res.status(400).json({ error: 'deviceIds array is required' });
    }

    const comparison = await DeviceService.compareDevices(deviceIds);
    res.json(comparison);
  } catch (error) {
    logger.error({ error }, 'Error comparing devices');
    res.status(500).json({ error: 'Failed to compare devices' });
  }
});

// GET /api/devices/analytics/dashboard - Get dashboard analytics
router.get('/analytics/dashboard', protect, async (req, res) => {
  try {
    const stats = await DeviceService.getDashboardStats();
    res.json(stats);
  } catch (error) {
    logger.error({ error }, 'Error getting dashboard stats');
    res.status(500).json({ error: 'Failed to get dashboard stats' });
  }
});

// GET /api/devices/analytics/top-processes - Get top processes
router.get('/analytics/top-processes', protect, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 10;
    const topProcesses = await DeviceService.getTopProcesses(limit);
    res.json({ processes: topProcesses });
  } catch (error) {
    logger.error({ error }, 'Error getting top processes');
    res.status(500).json({ error: 'Failed to get top processes' });
  }
});

// POST /api/devices/:id/export - Export device data
router.post('/:id/export', protect, requireMinRole('admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const { format = 'json', includeHistory = true, hours = 24 } = req.body;

    const device = await Device.findById(id).lean();
    if (!device) {
      return res.status(404).json({ error: 'Device not found' });
    }

    const exportData = {
      device,
      healthScore: DeviceService.calculateHealthScore(device),
      exportedAt: new Date()
    };

    if (includeHistory) {
      exportData.performanceHistory = await DeviceService.getPerformanceHistory(id, hours, 1000);
    }

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="device-${device.name}-${Date.now()}.json"`);
      res.json(exportData);
    } else if (format === 'csv') {
      // Convert to CSV
      const csvLines = [];
      csvLines.push('Timestamp,CPU,Memory,DiskUsage,IsOnline');
      
      if (exportData.performanceHistory && exportData.performanceHistory.dataPoints) {
        exportData.performanceHistory.dataPoints.forEach(point => {
          csvLines.push(`${point.timestamp},${point.cpu},${point.memory},${point.diskUsage},${device.isOnline}`);
        });
      }

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="device-${device.name}-${Date.now()}.csv"`);
      res.send(csvLines.join('\n'));
    } else {
      res.status(400).json({ error: 'Invalid format. Supported: json, csv' });
    }
  } catch (error) {
    logger.error({ error }, 'Error exporting device data');
    res.status(500).json({ error: 'Failed to export device data' });
  }
});

    // POST /api/devices/apply-blocklist - Apply a blocklist/whitelist of applications to devices
    // Body: { deviceIds: [..], lab: 'Lab1'(optional), blockedApplications: ['App1'], allowedApplications: ['App2'], mode: 'whitelist'|'blocklist', expiresAt: <ISO timestamp> }
    router.post('/apply-blocklist', protect, requireMinRole('teacher'), async (req, res) => {
      try {
        const { deviceIds, lab, blockedApplications, allowedApplications, mode, expiresAt } = req.body;
        const isWhitelist = mode === 'whitelist';
        const appList = isWhitelist ? allowedApplications : blockedApplications;
        if (!Array.isArray(appList)) return res.status(400).json({ error: `${isWhitelist ? 'allowedApplications' : 'blockedApplications'} must be an array` });

        // Determine target devices
        let devices;
        if (Array.isArray(deviceIds) && deviceIds.length > 0) {
          devices = await Device.find({ _id: { $in: deviceIds } });
        } else if (lab && typeof lab === 'string') {
          devices = await Device.find({ lab });
        } else {
          return res.status(400).json({ error: 'deviceIds or lab is required' });
        }

        if (!devices || devices.length === 0) return res.status(404).json({ error: 'No devices found' });

        const results = { success: [], failed: [] };

        for (const device of devices) {
          try {
            // Persist into examSettings so UI/records reflect current enforcement
            device.examSettings = device.examSettings || {};
            if (isWhitelist) {
              device.examSettings.allowedApplications = allowedApplications || [];
              device.examSettings.blockedApplications = [];
              device.examSettings.mode = 'whitelist';
            } else {
              device.examSettings.blockedApplications = blockedApplications || [];
              device.examSettings.allowedApplications = [];
              device.examSettings.mode = 'blocklist';
            }
            if (expiresAt) device.examSettings.blocklistExpiresAt = new Date(expiresAt);
            device.examSettings.enforceBlocklist = true;
            await device.save();

            // Send command to device to enforce immediately
            const cmdParams = {
              blockedApplications: isWhitelist ? [] : (blockedApplications || []),
              allowedApplications: isWhitelist ? (allowedApplications || []) : [],
              mode: mode || 'blocklist',
              expiresAt: expiresAt || null,
              issuedBy: req.user?._id
            };
            const cmdType = isWhitelist ? 'apply_allowed_apps' : 'apply_blocked_apps';
            await CommandService.sendCommand(device._id, cmdType, cmdParams, req.user?._id);

            // Log audit entry
            try { await Log.create({ deviceId: device._id, type: 'command', message: `${isWhitelist ? 'Whitelist' : 'Blocklist'} applied by ${req.user?._id}`, details: { blockedApplications: blockedApplications || [], allowedApplications: allowedApplications || [], mode, expiresAt } }); } catch(e){}

            results.success.push({ deviceId: device._id, name: device.name });
          } catch (err) {
            results.failed.push({ deviceId: device._id, error: err.message });
          }
        }

        return res.json({ success: true, results, message: `${isWhitelist ? 'Whitelist' : 'Blocklist'} applied on ${results.success.length}/${devices.length} devices` });
      } catch (error) {
        logger.error({ error }, 'Apply blocklist error');
        return res.status(500).json({ error: 'Failed to apply blocklist' });
      }
    });

    // POST /api/devices/revoke-blocklist - Revoke blocklist enforcement early
    router.post('/revoke-blocklist', protect, requireMinRole('teacher'), async (req, res) => {
      try {
        const { deviceIds, lab } = req.body;
        let devices;
        if (Array.isArray(deviceIds) && deviceIds.length > 0) {
          devices = await Device.find({ _id: { $in: deviceIds } });
        } else if (lab && typeof lab === 'string') {
          devices = await Device.find({ lab });
        } else {
          return res.status(400).json({ error: 'deviceIds or lab is required' });
        }

        const results = { success: [], failed: [] };
        for (const device of devices) {
          try {
            device.examSettings = device.examSettings || {};
            device.examSettings.blockedApplications = [];
            device.examSettings.blocklistExpiresAt = null;
            device.examSettings.enforceBlocklist = false;
            await device.save();

            await CommandService.sendCommand(device._id, 'revoke_blocklist', { issuedBy: req.user?._id }, req.user?._id);
            try { await Log.create({ deviceId: device._id, type: 'command', message: `Blocklist revoked by ${req.user?._id}` }); } catch(e){}
            results.success.push({ deviceId: device._id, name: device.name });
          } catch (err) {
            results.failed.push({ deviceId: device._id, error: err.message });
          }
        }

        return res.json({ success: true, results, message: `Revoked blocklist on ${results.success.length}/${devices.length} devices` });
      } catch (error) {
        logger.error({ error }, 'Revoke blocklist error');
        return res.status(500).json({ error: 'Failed to revoke blocklist' });
      }
    });

module.exports = router; 