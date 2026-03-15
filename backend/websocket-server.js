const WebSocket = require('ws');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { initRedis, emitter, getClients, isReady } = require('./utils/redisPubSub');
const { validateWsToken } = require('./utils/auth');
const Command = require('./models/Command');
const logger = require('./utils/logger');
const metrics = require('./utils/metrics');
const storage = require('./utils/storage');
const Screenshot = require('./models/Screenshot');
const { screenshotBatcher } = require('./utils/messageBatcher');

// Delivery settings
const ACK_TIMEOUT_MS = parseInt(process.env.CMD_ACK_TIMEOUT_MS || '5000');
const MAX_RETRIES = parseInt(process.env.CMD_MAX_RETRIES || '3');

// Screenshot quality presets (for fallback mode)
const QUALITY_PRESETS = {
  high: { quality: 90, maxWidth: 1920, fps: 1 },
  medium: { quality: 80, maxWidth: 1280, fps: 0.5 },
  low: { quality: 70, maxWidth: 640, fps: 2 }
};

// Track pending deliveries: key -> { attempts, timeout }
const pendingDeliveries = new Map();

// Redis-backed helpers: when Redis is configured we store delivery state in Redis so
// other backend instances can observe and the state survives process restarts.
async function redisSetState(key, state, ttlSeconds) {
  try {
    const clients = getClients && getClients();
    const pub = clients && clients.publisher;
    if (pub && typeof pub.setEx === 'function') {
      await pub.setEx(key, ttlSeconds || 60, JSON.stringify(state));
      return true;
    }
  } catch (e) {
    // ignore and fall back
  }
  return false;
}

async function redisGetState(key) {
  try {
    const clients = getClients && getClients();
    const pub = clients && clients.publisher;
    if (pub && typeof pub.get === 'function') {
      const s = await pub.get(key);
      if (!s) return null;
      return JSON.parse(s);
    }
  } catch (e) {}
  return null;
}

async function redisDelState(key) {
  try {
    const clients = getClients && getClients();
    const pub = clients && clients.publisher;
    if (pub && typeof pub.del === 'function') {
      await pub.del(key);
      return true;
    }
  } catch (e) {}
  return false;
}

class ScreenshotWebSocketServer {
  constructor(server) {
    this.server = server;
    this.wss = new WebSocket.Server({ noServer: true, maxPayload: 2 * 1024 * 1024 }); // 2MB max for screenshot payloads
    this.activeSessions = new Map(); // deviceId -> { connections, lastScreenshot, quality }
    // Use SCREENSHOTS_DIR env or fall back to a writable location.
    // On Windows, C:\Program Files is read-only — use LOCALAPPDATA or TEMP instead.
    this.screenshotDir = process.env.SCREENSHOTS_DIR || (() => {
      const localDir = path.join(__dirname, 'screenshots');
      try { fs.accessSync(path.dirname(localDir), fs.constants.W_OK); return localDir; } catch (_) {}
      // __dirname not writable (e.g. C:\Program Files) — use a writable temp path
      const fallback = path.join(process.env.LOCALAPPDATA || process.env.APPDATA || require('os').tmpdir(), 'Icywall LockStep', 'data', 'screenshots');
      return fallback;
    })();
    
    // Performance settings for 200+ devices
    this.MAX_CONNECTIONS_PER_DEVICE = parseInt(process.env.MAX_CONNECTIONS_PER_DEVICE, 10) || 5;
    this.MAX_TOTAL_CONNECTIONS = parseInt(process.env.MAX_TOTAL_CONNECTIONS, 10) || 1500;
    // CROSS-SUBNET FIX: Use 15s heartbeat instead of 30s.
    // Many managed switches and inter-VLAN routers have idle connection timeouts
    // of 30-60 seconds. A 30s ping might not arrive in time if there's a brief
    // network delay, causing the router to drop the WebSocket connection.
    // 15s ensures the connection stays alive across subnet boundaries.
    this.HEARTBEAT_INTERVAL = parseInt(process.env.WS_HEARTBEAT_INTERVAL || '15000', 10);
    this.MAX_MISSED_HEARTBEATS = 3;       // Allow 3 missed pongs before terminating (tolerant for cross-subnet)
    
    // Per-connection message rate limiting
    this._msgRates = new Map(); // clientId -> { count, resetAt }
    this.MSG_RATE_LIMIT = parseInt(process.env.WS_MSG_RATE_LIMIT || '60', 10); // messages per window
    this.MSG_RATE_WINDOW_MS = parseInt(process.env.WS_MSG_RATE_WINDOW_MS || '10000', 10); // 10s window
    
    // Ensure screenshot directory exists
    if (!fs.existsSync(this.screenshotDir)) {
      fs.mkdirSync(this.screenshotDir, { recursive: true });
    }
    
    // Start heartbeat checker
    // Start heartbeat checker (skip during tests to avoid leaking timers)
    if (process.env.NODE_ENV !== 'test') {
      this.heartbeatInterval = setInterval(() => this.checkHeartbeats(), this.HEARTBEAT_INTERVAL);
      // Periodic cleanup of stale pendingDeliveries entries (TTL: 60s)
      this._pendingCleanupInterval = setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of pendingDeliveries) {
          if (entry.createdAt && now - entry.createdAt > 60000) {
            if (entry.timeout) clearTimeout(entry.timeout);
            if (entry.timer) clearTimeout(entry.timer);
            pendingDeliveries.delete(key);
          }
        }
      }, 30000);
    }
    
    this.setupWebSocket();
    // Initialize Redis pub/sub and listen for device messages
    initRedis().catch(err => logger.warn('Redis init warning: %s', err && err.message ? err.message : err));
    this._onRedisMessage = ({ deviceId, payload }) => this.handleDeviceMessage(deviceId, payload);
    emitter.on('message', this._onRedisMessage);
    this.setupUpgradeHandler();
    logger.info('🔌 Screenshot WebSocket Server started (max %d connections)', this.MAX_TOTAL_CONNECTIONS);
  }
  
  // Check heartbeats and close stale connections (tolerant: allow MAX_MISSED_HEARTBEATS misses)
  checkHeartbeats() {
    if (!this.activeSessions) return;
    const now = Date.now();
    let closed = 0;
    
    for (const [deviceId, session] of this.activeSessions) {
      for (const [clientId, ws] of session.connections) {
        // Initialize miss counter on first run
        if (ws._missedHeartbeats === undefined) ws._missedHeartbeats = 0;

        if (ws.isAlive === false) {
          ws._missedHeartbeats++;
          if (ws._missedHeartbeats >= this.MAX_MISSED_HEARTBEATS) {
            logger.warn({ deviceId, clientId, missed: ws._missedHeartbeats }, 'Terminating stale WS after missed heartbeats');
            ws.terminate();
            session.connections.delete(clientId);
            closed++;
            continue;
          }
          // Give it another chance — send another ping
        } else {
          // Pong received — reset miss counter
          ws._missedHeartbeats = 0;
        }
        ws.isAlive = false;
        try { ws.ping(); } catch (e) {}
      }
      
      // Clean up empty sessions
      if (session.connections.size === 0) {
        this.activeSessions.delete(deviceId);
      }
    }
    
    if (closed > 0) {
      logger.info({ closed }, 'Cleaned up stale WebSocket connections');
    }
  }
  
  // Get total connection count
  getTotalConnections() {
    if (!this.activeSessions) return 0;
    let total = 0;
    for (const session of this.activeSessions.values()) {
      total += session.connections.size;
    }
    return total;
  }

  setupUpgradeHandler() {
    // Note: Upgrade handler is now centralized in index.js
    // This method is kept for backward compatibility but does nothing
  }

  setupWebSocket() {
    this.wss.on('connection', async (ws, req) => {
      logger.debug('📡 New WebSocket connection');
      
      // Extract device ID from query string
      const url = new URL(req.url, 'http://localhost');
      const deviceId = url.searchParams.get('deviceId');
      // Accept token in query or header
      const token = url.searchParams.get('token') || req.headers['x-device-token'] || req.headers['x-device-token'.toLowerCase()];

      if (!deviceId || !token) {
        logger.warn('Missing deviceId or token for WS connection');
        ws.close(1008, 'Missing authentication');
        return;
      }

      // Check total connection limit
      const totalConnections = this.getTotalConnections();
      if (totalConnections >= this.MAX_TOTAL_CONNECTIONS) {
        logger.warn({ totalConnections, max: this.MAX_TOTAL_CONNECTIONS }, 'Max total connections reached, rejecting');
        ws.close(1013, 'Server at capacity');
        return;
      }

      // Validate token via DB-backed validator
      try {
        const ok = await validateWsToken({ url: req.url, headers: req.headers });
        if (!ok) {
          logger.warn({ deviceId }, 'WebSocket auth failed for device');
          ws.close(1008, 'Invalid token');
          return;
        }
      } catch (err) {
        logger.error('Error during WS token validation:', err);
        ws.close(1011, 'Auth error');
        return;
      }

      // Set up heartbeat tracking
      ws.isAlive = true;
      ws.lastHeartbeat = Date.now();
      ws.on('pong', () => {
        ws.isAlive = true;
        ws.lastHeartbeat = Date.now();
      });

      // Resolve deviceId to MongoDB ObjectId if it's a hostname
      let resolvedDeviceId = deviceId;
      const isObjectId = /^[0-9a-fA-F]{24}$/.test(deviceId);
      if (!isObjectId) {
        try {
          const DeviceModel = require('./models/Device');
          const deviceDoc = await DeviceModel.findOne({ $or: [{ name: deviceId }, { hostname: deviceId }, { deviceId: deviceId }] }).select('_id').lean();
          if (deviceDoc) {
            resolvedDeviceId = String(deviceDoc._id);
            logger.info({ originalId: deviceId, resolvedId: resolvedDeviceId }, 'Resolved hostname to ObjectId for WS session');
          } else {
            logger.warn({ deviceId }, 'Could not resolve device hostname to ObjectId');
          }
        } catch (e) {
          logger.warn({ deviceId, error: e.message }, 'Error resolving device hostname');
        }
      }

      // Check per-device connection limit (after resolution)
      const existingSession = this.activeSessions.get(resolvedDeviceId);
      if (existingSession && existingSession.connections.size >= this.MAX_CONNECTIONS_PER_DEVICE) {
        logger.warn({ deviceId: resolvedDeviceId, connections: existingSession.connections.size }, 'Max connections per device reached');
        ws.close(1013, 'Too many connections for this device');
        return;
      }

      // Add to active sessions with unique client ID
      const clientId = `${resolvedDeviceId}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
      ws.clientId = clientId; // Store clientId on WebSocket object
      
      if (!this.activeSessions.has(resolvedDeviceId)) {
        this.activeSessions.set(resolvedDeviceId, {
          connections: new Map(), // Changed to Map for clientId -> ws
          lastScreenshotFile: null, // filename only — NOT base64 (saves 100-300MB RAM)
          lastUpdate: Date.now(),
          quality: 'high', // Default quality preset
          frameCount: 0,
          bytesTransferred: 0,
          lastScreenshotTime: 0 // Rate limiting: track last screenshot timestamp
        });
      }

      const session = this.activeSessions.get(resolvedDeviceId);
      // Mark device online in DB and publish admin metric — single DB call instead of two
      try {
        const Device = require('./models/Device');
        Device.findByIdAndUpdate(resolvedDeviceId, { isOnline: true, lastSeen: new Date() }, { new: true, lean: true })
          .then((doc) => {
            if (!doc) return;
            try {
              const { publishChannel } = require('./utils/redisPubSub');
              publishChannel(`device:${doc._id}`, { type: 'device_status', device: doc });
            } catch (e) {}
            // If device role is admin and has lab set, expose a Prometheus gauge per lab
            try {
              if (doc.role === 'admin' && doc.lab) {
                const prom = require('./utils/metrics');
                if (!prom.labAdminUp) prom.labAdminUp = new prom.client.Gauge({ name: 'labmonitor_lab_admin_up', help: 'Admin device online (1=yes,0=no)', labelNames: ['lab'] });
                prom.labAdminUp.set({ lab: doc.lab }, 1);
              }
            } catch (e) {}
          })
          .catch(() => {});
      } catch (e) {}
      session.connections.set(clientId, ws); // Store with clientId
      ws.resolvedDeviceId = resolvedDeviceId; // Store resolved ID on socket for later use
      
  logger.info({ deviceId: resolvedDeviceId, originalDeviceId: deviceId, clientId, connections: session.connections.size }, 'Device connected');
      // Update global gauge for total active websocket connections across all devices
      try {
        let total = 0;
        for (const s of this.activeSessions.values()) total += s.connections.size;
        metrics.wsConnections.set(total);
      } catch (e) { /* ignore metric errors */ }

      // Send last screenshot if available (load from disk on demand instead of keeping in RAM)
      if (session.lastScreenshotFile) {
        try {
          const lastFilePath = path.join(this.screenshotDir, session.lastScreenshotFile);
          if (fs.existsSync(lastFilePath)) {
            const buf = await require('fs').promises.readFile(lastFilePath);
            ws.send(JSON.stringify({
              type: 'screenshot',
              data: buf.toString('base64'),
              format: session.lastScreenshotFormat || 'jpeg',
              timestamp: session.lastUpdate,
              filename: session.lastScreenshotFile
            }));
          }
        } catch (readErr) {
          logger.debug({ deviceId: resolvedDeviceId, err: readErr.message }, 'Could not send last screenshot to new viewer');
        }
      }

      // Handle incoming messages with sanitization and size limits
      ws.on('message', async (message, isBinary) => {
        try {
          // Limit text message size to avoid memory exhaustion from large payloads
          const MAX_MSG_SIZE = parseInt(process.env.WS_MAX_MESSAGE_BYTES || String(2 * 1024 * 1024), 10); // 2MB default (screenshots are large)
          // If the frame is binary, log and skip (don't close connection)
          if (isBinary) {
            logger.debug({ deviceId, clientId }, 'Binary WebSocket message received; ignoring');
            return;
          }

          // Convert Buffer to string if necessary
          let text = typeof message === 'string' ? message : (Buffer.isBuffer(message) ? message.toString('utf8') : String(message));

          if (text.length > MAX_MSG_SIZE) {
            logger.warn({ deviceId, clientId }, 'Received oversized WebSocket message; closing connection');
            try { ws.close(1009, 'Message too large'); } catch (e) {}
            return;
          }

          // Per-connection message rate limiting
          const now = Date.now();
          let rate = this._msgRates.get(clientId);
          if (!rate || now >= rate.resetAt) {
            rate = { count: 0, resetAt: now + this.MSG_RATE_WINDOW_MS };
            this._msgRates.set(clientId, rate);
          }
          rate.count++;
          if (rate.count > this.MSG_RATE_LIMIT) {
            logger.warn({ deviceId, clientId, count: rate.count }, 'WebSocket message rate limit exceeded');
            return;
          }

          // Remove non-printable control characters that could be used for injection
          const cleaned = text.replace(/[^	\n\r\x20-\x7E\x80-\xFF]/g, '');

          // Attempt to parse sanitized payload
          let data;
          try {
            data = JSON.parse(cleaned);
          } catch (err) {
            logger.warn({ err: err && err.message ? err.message : err, deviceId }, 'Invalid JSON received on WebSocket');
            return; // ignore malformed messages
          }

          // Basic structural validation: expect an object with optional `type` string
          if (!data || typeof data !== 'object' || Array.isArray(data)) {
            logger.warn({ deviceId }, 'WebSocket message had unexpected shape; ignoring');
            return;
          }
          if (data.type && typeof data.type !== 'string') {
            logger.warn({ deviceId, type: typeof data.type }, 'WebSocket message `type` invalid; ignoring');
            return;
          }

          await this.handleMessage(resolvedDeviceId, data, ws);
        } catch (error) {
          logger.error({ err: error }, 'Error parsing/sanitizing WebSocket message');
        }
      });

      // Handle connection close
      ws.on('close', () => {
        session.connections.delete(clientId); // Delete by clientId
        screenshotBatcher.removeClient(clientId); // Clean up batcher
        this._msgRates.delete(clientId); // Clean up rate limit entry
        logger.info({ deviceId: resolvedDeviceId, originalDeviceId: deviceId, clientId, remaining: session.connections.size }, 'Device disconnected');
        // Update global total connections gauge
        try {
          let total = 0;
          for (const s of this.activeSessions.values()) total += s.connections.size;
          metrics.wsConnections.set(total);
        } catch (e) { /* ignore */ }

        // Clean up session if no connections
        if (session.connections.size === 0) {
          this.activeSessions.delete(resolvedDeviceId);
          // Clean up _awThrottle entry to prevent memory leak
          if (this._awThrottle) {
            this._awThrottle.delete(`aw_${resolvedDeviceId}`);
          }
          logger.debug({ deviceId: resolvedDeviceId }, 'Cleaned up session for device');
          // Clear admin metric if applicable
          try {
            const Device = require('./models/Device');
            Device.findById(resolvedDeviceId).then(d => {
              if (d && d.role === 'admin' && d.lab) {
                try {
                  const prom = require('./utils/metrics');
                  if (prom.labAdminUp) prom.labAdminUp.set({ lab: d.lab }, 0);
                } catch (e) {}
              }
            }).catch(() => {});
          } catch (e) {}
        }
      });

      // Handle errors
      ws.on('error', (error) => {
        logger.error({ err: error, deviceId, clientId }, 'WebSocket error');
        // Use safe lookup since session may already be cleaned up by close handler
        const s = this.activeSessions && this.activeSessions.get(resolvedDeviceId);
        if (s) s.connections.delete(clientId);
      });
    });
  }

  validateSessionToken(deviceId, token) {
    // Legacy token validation using hash-based token
    // Modern agents should use DB-backed tokens (DeviceToken model)
    const expectedToken = crypto.createHash('sha256')
      .update(deviceId + config.auth.sessionSecret)
      .digest('hex');
    
    // Use constant-time comparison to prevent timing attacks
    try {
      const bufA = Buffer.from(token);
      const bufB = Buffer.from(expectedToken);
      if (bufA.length !== bufB.length) return false;
      return crypto.timingSafeEqual(bufA, bufB);
    } catch {
      return false;
    }
  }

  async handleMessage(deviceId, data, ws) {
    switch (data.type) {
      case 'screenshot':
        this.handleScreenshot(deviceId, data);
        break;
      case 'activity':
        // Agent sent an activity event over the screenshot WS
        this.handleActivity(deviceId, data);
        break;
      case 'start_viewing':
        this.handleStartViewing(deviceId, ws);
        break;
      case 'stop_viewing':
        this.handleStopViewing(deviceId, ws);
        break;
      case 'command_result':
        this.handleCommandResult(deviceId, data);
        break;
      case 'acknowledgement':
        // Agent acknowledges receipt or execution of a command
        try {
          const { commandId, status } = data;

          // Clear pending retry timer — the agent received the command
          const ackKey = `${String(deviceId)}:${commandId}`;
          const pendingState = pendingDeliveries.get(ackKey);
          if (pendingState) {
            clearTimeout(pendingState.timeout);
            pendingDeliveries.delete(ackKey);
          }
          try { await redisDelState(`pending:${ackKey}`); } catch (e) {}

          const session = this.activeSessions.get(deviceId);
          // Forward ack to all connected viewers for this device
          if (session) {
            const payload = { type: 'command_ack', commandId, status, deviceId, timestamp: Date.now() };
            session.connections.forEach((client, cId) => {
              try {
                if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(payload));
              } catch (e) {}
            });
          }

          // Persist lightweight log for acknowledgements
          try {
            const Log = require('./models/Log');
            await Log.create({ deviceId, type: 'command_ack', message: `Command ${commandId} ${status}`, details: { commandId, status } });
          } catch (e) { /* best-effort */ }

          // If executed, mark command completed in DB
          if (status === 'executed' || status === 'completed') {
            try {
              const CommandService = require('./services/CommandService');
              await CommandService.markCompleted(commandId, { acknowledgedAt: new Date(), executedByDevice: deviceId });
            } catch (e) { /* best-effort */ }
          }
        } catch (err) {
          logger.error({ err }, 'Error handling acknowledgement message');
        }
        break;
      case 'set_quality':
        this.handleSetQuality(deviceId, data);
        break;
      case 'active_window':
        this.handleActiveWindow(deviceId, data);
        break;
      case 'log':
        // Agent remote log — persist to Log model for diagnostics
        try {
          const Log = require('./models/Log');
          await Log.create({
            deviceId,
            type: 'agent_log',
            message: data.message || 'Agent log',
            details: { level: data.level, meta: data.meta, timestamp: data.timestamp }
          });
        } catch (e) { /* best-effort */ }
        break;

      // ── Terminal relay: agent → backend → admin dashboard ──
      case 'terminal_output':
      case 'terminal_ready':
      case 'terminal_error': {
        try {
          const webTerminalService = require('./services/webTerminalService');
          const sessionId = data.sessionId;
          if (sessionId) {
            if (data.type === 'terminal_output') webTerminalService.handleAgentOutput(sessionId, data.data);
            else if (data.type === 'terminal_ready') webTerminalService.handleAgentReady(sessionId);
            else if (data.type === 'terminal_error') webTerminalService.handleAgentError(sessionId, data.error || 'Unknown error');
          }
        } catch (e) { logger.error({ err: e }, 'Error routing terminal message'); }
        break;
      }

      // ── Exam mode acknowledgement from agent ──
      case 'exam-mode-ack': {
        try {
          const Device = require('./models/Device');
          const { status, details } = data;
          const locked = status === 'locked';
          await Device.findOneAndUpdate(
            { deviceId },
            { $set: { 'examMode.locked': locked, 'examMode.lockStatus': status, 'examMode.lockDetails': details, 'examMode.lastAckAt': new Date() } }
          );
          // Broadcast to any SSE/WS viewers watching this device
          const session = this.activeSessions.get(deviceId);
          if (session) {
            const payload = JSON.stringify({ type: 'exam-mode-ack', deviceId, status, details, timestamp: Date.now() });
            session.connections.forEach((client) => {
              try { if (client.readyState === WebSocket.OPEN) client.send(payload); } catch (_) {}
            });
          }
        } catch (e) { logger.error({ err: e }, 'Error handling exam-mode-ack'); }
        break;
      }

      default:
        logger.warn(`Unknown message type: ${data.type}`);
    }
  }

  async handleScreenshot(deviceId, data) {
    const session = this.activeSessions.get(deviceId);
    if (!session) return;

    try {
      // ── Per-device screenshot rate limiting (max 4/sec) ──
      const now = Date.now();
      const MIN_SCREENSHOT_INTERVAL_MS = parseInt(process.env.SCREENSHOT_MIN_INTERVAL_MS || '250', 10); // 250ms = 4 fps max
      if (now - (session.lastScreenshotTime || 0) < MIN_SCREENSHOT_INTERVAL_MS) {
        logger.debug({ deviceId }, 'Screenshot rate-limited — dropping frame');
        return;
      }
      session.lastScreenshotTime = now;

      // Update frame count and bandwidth tracking
      session.frameCount++;
      
      // Decode base64 screenshot data
      const screenshotBuffer = Buffer.from(data.data, 'base64');
      session.bytesTransferred += screenshotBuffer.length;
      // If S3 is enabled, upload to S3 and store metadata; otherwise save locally
      let filename;
      let objectKey = null;
      let screenshotEntry = null;
      if (storage.isS3Enabled()) {
        filename = `screenshot_${deviceId}_${Date.now()}.jpg`;
        try {
          objectKey = await storage.putBuffer(deviceId, filename, screenshotBuffer, 'image/jpeg');
          screenshotEntry = await Screenshot.create({ deviceId, objectKey, filename, size: screenshotBuffer.length });
          session.lastScreenshotFile = objectKey;
          session.lastUpdate = Date.now();
        } catch (err) {
          logger.error({ err }, 'Failed to upload screenshot to S3');
        }
      } else {
        // Save screenshot to file system
        // Sanitize deviceId for safe filename construction
        const safeDeviceId = String(deviceId).replace(/[^a-zA-Z0-9_.-]/g, '_');
        filename = `screenshot_${safeDeviceId}_${Date.now()}.jpg`;
        const filepath = path.join(this.screenshotDir, filename);
        // Ensure resolved path is within screenshotDir (prevent path traversal)
        const resolvedPath = path.resolve(filepath);
        if (!resolvedPath.startsWith(path.resolve(this.screenshotDir))) {
          logger.warn({ deviceId, filepath }, 'Path traversal attempt blocked in screenshot save');
          return;
        }
        // Use async file write to avoid blocking the event loop
        await require('fs').promises.writeFile(filepath, screenshotBuffer);
        
        // KEEP ALL SCREENSHOTS for thumbnail feature
        // The cleanup worker will handle old files based on retention policy
        
        // Create a DB entry for the new screenshot
        try {
          screenshotEntry = await Screenshot.create({ deviceId, filename, size: screenshotBuffer.length });
        } catch (e) {
          logger.error({ err: e }, 'Failed to create Screenshot DB entry for local file');
        }
        // Store only the filename (NOT the full base64) to avoid 100-300MB RAM usage at 50+ devices
        session.lastScreenshotFile = filename;
        session.lastScreenshotFormat = data.format || 'jpeg';
        session.lastUpdate = Date.now();
      }

      // Broadcast to all connected clients with batching + backpressure
      const message = {
        type: 'screenshot',
        data: storage.isS3Enabled() ? null : data.data,
        format: storage.isS3Enabled() ? null : (session.lastScreenshotFormat || 'jpeg'),
        timestamp: session.lastUpdate,
        filename: filename,
        objectKey: objectKey,
        screenshotId: screenshotEntry ? screenshotEntry._id : undefined
      };

      // Use message batcher for efficient broadcasts (with backpressure check)
      const MAX_BUFFERED_BYTES = 5 * 1024 * 1024; // 5MB — skip frame for slow clients
      session.connections.forEach((client, cId) => {
        if (client.readyState === WebSocket.OPEN) {
          // Backpressure: skip frame for slow clients to prevent memory exhaustion
          if (client.bufferedAmount > MAX_BUFFERED_BYTES) {
            logger.debug({ deviceId, clientId: cId, buffered: client.bufferedAmount }, 'Skipping screenshot frame — client backpressure');
            return;
          }
          screenshotBatcher.add(cId, message, client);
        }
      });

      logger.debug({ deviceId, recipients: session.connections.size }, 'Screenshot queued for broadcast');
      // If we stored a screenshot entry (S3 path) or saved locally, count it for metrics
      try {
        if (screenshotEntry || objectKey || (storage && !storage.isS3Enabled())) {
          // increment screenshotsUploaded metric (best-effort)
          const m = require('./utils/metrics');
          if (m && m.screenshotsUploaded) m.screenshotsUploaded.inc();
        }
      } catch (e) {
        // ignore metric errors
      }
      
    } catch (error) {
      logger.error('Error handling screenshot:', error);
    }
  }

  handleStartViewing(deviceId, ws) {
    logger.debug(`Started viewing device ${deviceId}`);
    ws.send(JSON.stringify({
      type: 'viewing_started',
      deviceId: deviceId,
      timestamp: Date.now()
    }));
  }

  // Called when a message for a device arrives (from Redis or local emitter)
  handleDeviceMessage(deviceId, payload) {
    try {
      const session = this.activeSessions.get(String(deviceId));
      if (!session) return;

      // If payload is a command, implement ACK/retry flow
      if (payload && payload.type === 'command' && payload.id) {
        this.deliverCommandWithRetries(String(deviceId), payload, session);
      } else {
        // Use message batcher for non-command payloads
        session.connections.forEach((client, cId) => {
          if (client.readyState === WebSocket.OPEN) {
            screenshotBatcher.add(cId, payload, client);
          }
        });
        logger.debug({ deviceId, count: session.connections.size }, 'Forwarded payload to device connections (batched)');
      }
    } catch (err) {
      logger.error({ err }, 'Error handling device message');
    }
  }

  // Delivery with retry and ACK handling
  async deliverCommandWithRetries(deviceId, payload, session) {
    const cmdId = payload.id;
    const key = `${deviceId}:${cmdId}`;

    // Prevent duplicate delivery attempts for the same command key. If another
    // delivery is already in-progress (in-memory or persisted in Redis), skip
    // starting a new delivery flow to avoid duplicate timers/log spam.
    if (pendingDeliveries.has(key)) {
      // already in progress locally
      logger.debug({ cmdId, deviceId }, 'Delivery already in progress for command, skipping duplicate');
      return;
    }
    // also check Redis persisted state (best-effort, awaited to avoid race)
    try {
      const state = await redisGetState(`pending:${key}`);
      if (state && state.attempts) {
        logger.debug({ cmdId, deviceId, attempts: state.attempts }, 'Delivery already persisted in Redis, skipping duplicate');
        return;
      }
    } catch (e) {
      // ignore redis errors and proceed
    }

    // In test environment, avoid scheduling retry timers which may outlive
    // the Jest test lifecycle and cause "Cannot log after tests are done"
    // warnings. Simply attempt a single delivery and return.
    if (process.env.NODE_ENV === 'test') {
      if (!session || session.connections.size === 0) {
        logger.warn(`No active connections for device ${deviceId} to deliver command ${cmdId}`);
        return;
      }
      const msg = JSON.stringify(payload);
      session.connections.forEach(client => {
        if (client.readyState === WebSocket.OPEN) client.send(msg);
      });
      // Do not setup retries during tests
      return;
    }

    const attemptSend = (attempt) => {
      if (!session || session.connections.size === 0) {
        logger.warn(`No active connections for device ${deviceId} to deliver command ${cmdId}`);
        return;
      }

      const msg = JSON.stringify(payload);
      session.connections.forEach(client => {
        if (client.readyState === WebSocket.OPEN) client.send(msg);
      });

      // Set up ACK timeout. Store attempt state in Redis when available.
      const timeout = setTimeout(async () => {
        // Try to read persistent state first
        let state = null;
        try { state = await redisGetState(`pending:${key}`); } catch (e) { state = null; }
        if (!state) state = pendingDeliveries.get(key) || { attempts: 0 };
        state.attempts = attempt;
        if (state.attempts >= MAX_RETRIES) {
          logger.error({ cmdId, deviceId, attempts: state.attempts }, 'Command failed after max retries');
          // cleanup both in-memory and redis
          pendingDeliveries.delete(key);
          try { await redisDelState(`pending:${key}`); } catch (e) {}
          try {
            await Command.findByIdAndUpdate(cmdId, { status: 'failed' });
            metrics.commandsFailed.inc();
          } catch (e) { logger.error({ err: e }, 'Error marking command failed'); }
          return;
        }

        // Retry: persist state then schedule next attempt
        pendingDeliveries.set(key, state);
        try { await redisSetState(`pending:${key}`, state, Math.ceil((ACK_TIMEOUT_MS/1000) * (MAX_RETRIES + 2))); } catch (e) {}
        attemptSend(attempt + 1);
      }, ACK_TIMEOUT_MS);

      // persist attempt (best-effort) and keep in-memory timer
      pendingDeliveries.set(key, { attempts: attempt, timeout, createdAt: Date.now() });
      try { redisSetState(`pending:${key}`, { attempts: attempt }, Math.ceil((ACK_TIMEOUT_MS/1000) * (MAX_RETRIES + 2))); } catch (e) {}
    };

    // Start first attempt
    attemptSend(1);
  }

  handleCommandResult(deviceId, data) {
    try {
      const { id, status, result } = data;
      const key = `${String(deviceId)}:${id}`;
      // clear in-memory timer and delete persistent state if present
      const state = pendingDeliveries.get(key);
      if (state) {
        clearTimeout(state.timeout);
        pendingDeliveries.delete(key);
      }
      try { redisDelState(`pending:${key}`); } catch (e) {}

      if (status === 'completed') {
        // mark command completed
        Command.findByIdAndUpdate(id, { status: 'completed', completedAt: new Date() }).catch(err => logger.error({ err }, 'Error marking command completed'));
        logger.info({ id, deviceId }, 'Command completed by device');
        metrics.commandsCompleted.inc();
      } else {
        logger.warn({ id, deviceId, status }, 'Command reported non-completed status by device');
      }
    } catch (err) {
      logger.error('Error handling command result:', err);
    }
  }

  handleStopViewing(deviceId, ws) {
    logger.debug(`Stopped viewing device ${deviceId}`);
    ws.send(JSON.stringify({
      type: 'viewing_stopped',
      deviceId: deviceId,
      timestamp: Date.now()
    }));
  }

  // Handle activity events coming from agents over the screenshot WS
  async handleActivity(deviceId, payload) {
    try {
      const session = this.activeSessions.get(deviceId);
      // Normalize different payload shapes: { event }, { activity }, or inline
      const evt = payload.event || payload.activity || payload.payload || payload;

      // Ensure we have a minimal event object
      const ActivityEvent = require('./models/ActivityEvent');
      const createObj = {
        deviceId: deviceId,
        type: evt.type || evt.eventType || 'activity',
        details: evt.details || evt || {},
        timestamp: evt.timestamp ? new Date(evt.timestamp) : Date.now()
      };
      if (createObj.details && typeof createObj.details.domainHash === 'string') {
        createObj.domainHash = createObj.details.domainHash;
      }

      // Persist to DB (best-effort)
      let saved = null;
      try {
        saved = await ActivityEvent.create(createObj);
      } catch (e) {
        logger.warn({ err: e }, 'Failed to persist activity event from WS (best-effort)');
      }

      // Forward to all connected viewers for this device (batched)
      if (session) {
        const transport = { type: 'activity', event: saved ? (saved.toObject ? saved.toObject() : saved) : createObj };
        session.connections.forEach((client, cId) => {
          if (client.readyState === 1) screenshotBatcher.add(cId, transport, client);
        });
        logger.debug({ deviceId }, 'Forwarded activity event to viewers');
      }

      // Push to SSE activity subscribers for the Activity Log page
      try {
        const transportEvent = saved ? (saved.toObject ? saved.toObject() : saved) : createObj;
        // Try Redis pub/sub first, fall back to local SSE subscribers
        const { publishToDevice, isReady: redisIsReady } = require('./utils/redisPubSub');
        if (typeof redisIsReady === 'function' && redisIsReady()) {
          publishToDevice(String(deviceId), { type: 'activity', event: transportEvent }).catch(() => {});
        } else {
          // Push directly to local SSE subscribers
          try {
            const devicesRouter = require('./routes/devices');
            const sseActivitySubs = devicesRouter._sseActivitySubscribers;
            if (sseActivitySubs) {
              const subs = sseActivitySubs.get(String(deviceId));
              if (subs && subs.size > 0) {
                const data = JSON.stringify(transportEvent);
                for (const resStream of subs) {
                  try { resStream.write(`event: activity\ndata: ${data}\n\n`); } catch (e) {}
                }
              }
            }
          } catch (e) {}
        }
      } catch (e) {
        // best-effort
      }

      // ── If this is a foreground change, also update device.activeWindow for
      //    real-time DeviceCard display (same as handleActiveWindow) ──
      if ((createObj.type === 'foreground') && createObj.details) {
        try {
          const appName = createObj.details.app || createObj.details.foregroundApp || createObj.details.name;
          if (appName) {
            await this.handleActiveWindow(deviceId, {
              app: appName,
              title: createObj.details.title || createObj.details.foregroundWindowTitle || '',
              path: createObj.details.path,
              pid: createObj.details.pid
            });
          }
        } catch (e) { /* best-effort */ }
      }
    } catch (err) {
      logger.error({ err }, 'Error handling WS activity payload');
    }
  }

  // ── Handle real-time active window updates from the agent ──
  // The agent sends { type: 'active_window', app, title, path, pid } when the
  // foreground application changes.  We persist to device.activeWindow and push
  // an SSE device-update so the dashboard DeviceCard refreshes instantly.
  // Throttled: max 1 DB write per device per 3s to handle rapid window switching.
  async handleActiveWindow(deviceId, data) {
    try {
      const appName = data.app || data.foregroundApp || data.name;
      if (!appName) return;

      // Throttle: skip DB write if last write was within 3s for this device
      const deviceKey = `aw_${deviceId}`;
      const now = Date.now();
      if (!this._awThrottle) this._awThrottle = new Map();
      const lastWrite = this._awThrottle.get(deviceKey) || 0;
      if (now - lastWrite < 3000) {
        // Still publish SSE for instant UI update, just skip DB write
        try {
          const { publishChannel } = require('./utils/redisPubSub');
          publishChannel(`device:${deviceId}`, {
            type: 'device_status',
            device: { _id: deviceId, activeWindow: { app: appName, title: data.title || '', updatedAt: new Date() } }
          });
        } catch (e) {}
        return;
      }
      this._awThrottle.set(deviceKey, now);

      const dateNow = new Date();
      const awUpdate = { 'activeWindow.app': appName, 'activeWindow.updatedAt': dateNow };
      if (data.title) awUpdate['activeWindow.title'] = data.title;
      if (data.path) awUpdate['activeWindow.path'] = data.path;
      if (data.pid) awUpdate['activeWindow.pid'] = data.pid;

      const Device = require('./models/Device');
      // deviceId here is the resolved MongoDB _id string, so query by _id
      const doc = await Device.findByIdAndUpdate(
        deviceId,
        { $set: awUpdate },
        { new: true, lean: true }
      );

      if (doc && doc._id) {
        const { publishChannel } = require('./utils/redisPubSub');
        publishChannel(`device:${doc._id}`, {
          type: 'device_status',
          device: { _id: doc._id, activeWindow: { app: appName, title: data.title || '', updatedAt: dateNow } }
        });
      }

      logger.debug({ deviceId, app: appName }, 'Active window updated via WS');
    } catch (err) {
      logger.error({ err }, 'Error handling active_window message');
    }
  }

  // Handle quality preset changes (for adaptive streaming)
  handleSetQuality(deviceId, data) {
    const session = this.activeSessions.get(deviceId);
    if (!session) return;

    const { quality } = data;
    if (QUALITY_PRESETS[quality]) {
      session.quality = quality;
      const preset = QUALITY_PRESETS[quality];
      
      logger.info({ deviceId, quality, preset }, 'Screenshot quality adjusted');
      
      // Notify all viewers about quality change
      session.connections.forEach((client, cId) => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({
            type: 'quality_changed',
            quality,
            preset,
            timestamp: Date.now()
          }));
        }
      });
    }
  }

  // Public method to get session info
  getSessionInfo(deviceId) {
    const session = this.activeSessions.get(deviceId);
    if (!session) return null;
    
    return {
      activeConnections: session.connections.size,
      lastUpdate: session.lastUpdate,
      hasScreenshot: !!session.lastScreenshotFile,
      quality: session.quality,
      frameCount: session.frameCount,
      bytesTransferred: session.bytesTransferred
    };
  }

  // Public method to force stop viewing for a device
  stopViewing(deviceId) {
    const session = this.activeSessions.get(deviceId);
    if (!session) return;

    session.connections.forEach((client, cId) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(JSON.stringify({
          type: 'viewing_forced_stop',
          deviceId: deviceId,
          timestamp: Date.now()
        }));
      }
    });
  }

  /**
   * Gracefully shut down all WebSocket resources.
   * Call this during server shutdown (e.g. SIGTERM handler).
   */
  destroy() {
    // Stop heartbeat monitor
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }

    // Stop pending delivery cleanup timer
    if (this._pendingCleanupInterval) {
      clearInterval(this._pendingCleanupInterval);
      this._pendingCleanupInterval = null;
    }

    // Remove Redis message listener
    if (this._onRedisMessage) {
      emitter.removeListener('message', this._onRedisMessage);
      this._onRedisMessage = null;
    }

    // Clear message rate limit tracking
    if (this._msgRates) {
      this._msgRates.clear();
    }

    // Clear any pending delivery timeouts
    if (typeof pendingDeliveries !== 'undefined' && pendingDeliveries instanceof Map) {
      for (const [, entry] of pendingDeliveries) {
        // The delivery map stores timeouts as `timeout` property (see handleCommand)
        if (entry && entry.timeout) clearTimeout(entry.timeout);
        if (entry && entry.timer) clearTimeout(entry.timer);
      }
      pendingDeliveries.clear();
    }

    // Clear active-write throttle map
    if (this._awThrottle) {
      this._awThrottle.clear();
    }

    // Close all active WebSocket connections
    if (this.activeSessions) {
      for (const [deviceId, session] of this.activeSessions) {
        if (session && session.connections) {
          session.connections.forEach(ws => {
            try { ws.close(1001, 'Server shutting down'); } catch (_) { /* ignore */ }
          });
        }
      }
      this.activeSessions.clear();
    }

    // Close the WebSocket server itself
    if (this.wss) {
      try { this.wss.close(); } catch (_) { /* ignore */ }
    }

    logger.info('ScreenshotWebSocketServer destroyed');
  }
}

// Log message batching statistics every 5 minutes (disabled during tests)
if (process.env.NODE_ENV !== 'test') {
  const _batcherStatsInterval = setInterval(() => {
    const stats = screenshotBatcher.getStats();
    if (stats.totalMessages > 0) {
      logger.info({ 
        batcherStats: stats,
        message: `WebSocket Batching: ${stats.reductionPercentage}% traffic reduction`
      }, 'Message batcher statistics');
    }
  }, 5 * 60 * 1000);
  _batcherStatsInterval.unref(); // Don't prevent process exit
}

module.exports = ScreenshotWebSocketServer; 