// Require models lazily to avoid heavy imports at module load time (helps unit tests that
// only check exported function shapes without needing a live Mongoose connection).
function loadModels() {
  // require inside function so tests can import this controller without touching Mongoose
  return {
    Broadcast: require('../models/Broadcast'),
    Device: require('../models/Device'),
    Command: require('../models/Command')
  };
}
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');
const http = require('http');
const os = require('os');
const jwt = require('jsonwebtoken');

/**
 * Get the server's preferred LAN IPv4 address.
 * Prefers Ethernet/wired interfaces over WiFi for cross-subnet reliability.
 * Used to replace localhost/127.0.0.1 in SFU URLs so remote agents can reach the SFU.
 */
function getServerLanIp() {
  try {
    const interfaces = os.networkInterfaces();
    const candidates = [];
    for (const [name, addrs] of Object.entries(interfaces)) {
      for (const alias of addrs) {
        if (alias.family === 'IPv4' && !alias.internal) {
          // Classify interface type for priority sorting
          const nl = name.toLowerCase();
          let priority = 10; // default unknown
          if (nl.includes('ethernet') || nl.includes('eth') || nl.includes('enp') || nl.includes('eno') || nl.match(/^en[1-9]/)) {
            priority = 1; // Ethernet — highest
          } else if (nl === 'en0' && process.platform !== 'darwin') {
            priority = 1; // en0 on non-macOS is usually Ethernet
          } else if (nl.includes('wi-fi') || nl.includes('wlan') || nl.includes('wlp') || (nl === 'en0' && process.platform === 'darwin')) {
            priority = 2; // WiFi
          } else if (nl.includes('bridge') || nl.includes('docker') || nl.includes('veth') || nl.includes('br-')) {
            priority = 20; // Virtual — skip if better available
          }
          candidates.push({ ip: alias.address, name, priority });
        }
      }
    }
    // Sort by priority (lower = preferred): Ethernet > WiFi > unknown > virtual
    candidates.sort((a, b) => a.priority - b.priority);
    if (candidates.length > 0) return candidates[0].ip;
  } catch (_) {}
  return '127.0.0.1';
}

/**
 * Get ALL server LAN IPv4 addresses (for cross-subnet alternate URL generation).
 */
function getAllServerLanIps() {
  try {
    const interfaces = os.networkInterfaces();
    const ips = [];
    for (const addrs of Object.values(interfaces)) {
      for (const alias of addrs) {
        if (alias.family === 'IPv4' && !alias.internal) {
          ips.push(alias.address);
        }
      }
    }
    return ips;
  } catch (_) {}
  return [];
}

// --- Fallback reason codes (exported for frontend consumption) ---
const FALLBACK_REASONS = {
  NONE: 'none',                              // SFU is healthy, no fallback needed
  SFU_UNREACHABLE: 'sfu_unreachable',        // SFU health check failed / not responding
  SFU_NO_WORKERS: 'sfu_no_workers',          // SFU is up but has no mediasoup workers
  SFU_NEGOTIATION_FAILED: 'sfu_negotiation_failed', // WebRTC negotiation failed on client
  SFU_RUNTIME_DISCONNECT: 'sfu_runtime_disconnect', // SFU connection lost mid-stream
  SFU_TRANSPORT_FAILED: 'sfu_transport_failed',     // WebRTC transport entered failed state
  CLIENT_MEDIASOUP_MISSING: 'client_mediasoup_missing', // mediasoup-client not available on agent
  USER_CHOSE_WS: 'user_chose_ws'             // User explicitly chose WS fallback
};
exports.FALLBACK_REASONS = FALLBACK_REASONS;

/**
 * Probe SFU server health. Returns { ok, workers, rooms } or { ok: false, reason }.
 * Uses a short 3-second timeout so startBroadcast doesn't hang.
 */
function probeSfuHealth(sfuUrl) {
  return new Promise((resolve) => {
    const timeout = parseInt(process.env.SFU_HEALTH_TIMEOUT || '3000', 10);
    try {
      const url = new URL('/health', sfuUrl);
      const req = http.get(url.toString(), { timeout }, (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          try {
            const data = JSON.parse(body);
            resolve({
              ok: data.ok === true && (data.workers || 0) > 0,
              workers: data.workers || 0,
              rooms: data.rooms || 0,
              reason: data.ok ? FALLBACK_REASONS.NONE :
                (data.workers === 0 ? FALLBACK_REASONS.SFU_NO_WORKERS : FALLBACK_REASONS.SFU_UNREACHABLE)
            });
          } catch (_) {
            resolve({ ok: false, workers: 0, rooms: 0, reason: FALLBACK_REASONS.SFU_UNREACHABLE });
          }
        });
      });
      req.on('error', () => resolve({ ok: false, workers: 0, rooms: 0, reason: FALLBACK_REASONS.SFU_UNREACHABLE }));
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, workers: 0, rooms: 0, reason: FALLBACK_REASONS.SFU_UNREACHABLE });
      });
    } catch (_) {
      resolve({ ok: false, workers: 0, rooms: 0, reason: FALLBACK_REASONS.SFU_UNREACHABLE });
    }
  });
}
exports._probeSfuHealth = probeSfuHealth;

// Simple in-memory room locks to prevent concurrent starts for the same room.
// Tests expect a lock to be acquired even when device lookup fails, so we
// set the lock when `roomId` is provided and only release it when the
// broadcast is explicitly stopped.
const roomLocks = new Map();
exports._locks = roomLocks;

// Maximum age (ms) for an active broadcast before it's considered stale and auto-stopped.
// Default: 5 minutes — covers normal server restarts, stuck sessions, etc.
const STALE_BROADCAST_AGE_MS = parseInt(process.env.STALE_BROADCAST_AGE_MS || '300000', 10);

/**
 * Clean up stale active broadcasts. Marks them as stopped in DB and queues
 * STOP_BROADCAST commands for their devices.
 * Called at server startup and can be called on-demand.
 */
async function cleanupStaleBroadcasts() {
  try {
    const { Broadcast, Command } = loadModels();
    const activeBroadcasts = await Broadcast.find({ status: 'active' });
    if (activeBroadcasts.length === 0) return 0;

    let stopped = 0;
    for (const broadcast of activeBroadcasts) {
      broadcast.status = 'stopped';
      broadcast.endTime = new Date();
      broadcast.metadata.duration = Math.floor((broadcast.endTime - broadcast.startTime) / 1000);
      await broadcast.save();
      stopped++;

      // Queue STOP_BROADCAST commands for affected devices
      try {
        const stopCommands = broadcast.deviceIds.map(deviceId => ({
          deviceId,
          command: 'STOP_BROADCAST',
          params: { sessionId: broadcast.sessionId },
          status: 'pending',
          createdAt: new Date()
        }));
        if (stopCommands.length > 0) {
          const saved = await Command.insertMany(stopCommands);
          // Best-effort real-time push
          try {
            const { publishToDevice } = require('../utils/redisPubSub');
            for (const cmd of saved) {
              publishToDevice(String(cmd.deviceId), {
                type: 'command', id: cmd._id, command: cmd.command, params: cmd.params, createdAt: cmd.createdAt
              }).catch(() => {});
            }
          } catch (_) {}
        }
      } catch (cmdErr) {
        logger.warn('Failed to queue STOP_BROADCAST for stale session:', cmdErr.message);
      }
    }

    if (stopped > 0) {
      logger.info(`Cleaned up ${stopped} stale broadcast(s) at startup`);
    }
    return stopped;
  } catch (err) {
    logger.error('cleanupStaleBroadcasts error:', err);
    return 0;
  }
}
exports.cleanupStaleBroadcasts = cleanupStaleBroadcasts;

/**
 * Start a new broadcast session
 */
exports.startBroadcast = async (req, res) => {
  try {
    const { deviceIds, teacherName: teacherNameOverride, forceStop, roomId, autoConnect = true, exitPin } = req.body;
    const role = req.user?.role;

    // Only teacher, admin, or assistant can start
    if (role !== 'teacher' && role !== 'admin' && role !== 'superadmin' && role !== 'assistant') {
      return res.status(403).json({ error: 'Only teachers or admins can start broadcasts' });
    }
    // If a legacy `roomId` is provided, acquire a room-level lock to prevent
    // concurrent starts. Tests expect the lock to remain until stop is called.
    if (roomId) {
      if (roomLocks.has(roomId)) {
        return res.status(409).json({ error: 'Broadcast already starting for this room' });
      }
      roomLocks.set(roomId, true);
    }
    
    const normalizedDeviceIds = Array.isArray(deviceIds)
      ? deviceIds
          .map(d => {
            if (!d) return null;
            if (typeof d === 'string') return d;
            if (d._id) return d._id;
            if (d.id) return d.id;
            if (d.deviceId) return d.deviceId;
            return null;
          })
          .filter(Boolean)
      : [];

    if (normalizedDeviceIds.length === 0) {
      return res.status(400).json({ error: 'deviceIds array is required' });
    }

    // Check if there's already an active broadcast
    const { Broadcast } = loadModels();
    const existingBroadcast = await Broadcast.findOne({ status: 'active' });
    if (existingBroadcast) {
      // Determine if we should auto-stop the stale broadcast:
      // 1. forceStop explicitly requested
      // 2. Same teacher starting a new broadcast (replacing their own)
      // 3. Stale broadcast that's been sitting for too long
      const isSameTeacher = String(existingBroadcast.teacherId) === String(req.user._id);
      const ageMs = Date.now() - new Date(existingBroadcast.startTime).getTime();
      const isStale = ageMs > STALE_BROADCAST_AGE_MS;
      const shouldAutoStop = forceStop || isSameTeacher || isStale;

      if (shouldAutoStop) {
        const reason = forceStop ? 'forceStop requested' : isSameTeacher ? 'same teacher' : `stale (${Math.round(ageMs / 60000)}min old)`;
        logger.info(`Auto-stopping existing broadcast ${existingBroadcast.sessionId}: ${reason}`);
        existingBroadcast.status = 'stopped';
        existingBroadcast.endTime = new Date();
        existingBroadcast.metadata.duration = Math.floor((existingBroadcast.endTime - existingBroadcast.startTime) / 1000);
        await existingBroadcast.save();
        
        // Queue STOP_BROADCAST for devices from old session
        try {
          const { Command: StopCmd } = loadModels();
          const stopCommands = existingBroadcast.deviceIds.map(deviceId => ({
            deviceId,
            command: 'STOP_BROADCAST',
            params: { sessionId: existingBroadcast.sessionId },
            status: 'pending',
            createdAt: new Date()
          }));
          if (stopCommands.length > 0) await StopCmd.insertMany(stopCommands);
        } catch (err) {
          logger.warn('Failed to queue stop commands for stale session:', err.message);
        }

        // Release room lock if held
        roomLocks.delete(existingBroadcast.sessionId);
      } else {
        return res.status(409).json({
          error: 'A broadcast session is already active',
          sessionId: existingBroadcast.sessionId,
          teacherName: existingBroadcast.teacherName,
          startTime: existingBroadcast.startTime,
          canForceStop: true
        });
      }
    }

    // Verify devices exist and are online
    const { Device } = loadModels();
    const devices = await Device.find({ _id: { $in: normalizedDeviceIds } });
    if (devices.length === 0) {
      return res.status(404).json({ error: 'Devices not found' });
    }
    const foundIds = new Set(devices.map(d => String(d._id)));
    const missingIds = normalizedDeviceIds.filter(id => !foundIds.has(String(id)));
    if (missingIds.length > 0) {
      return res.status(404).json({ error: 'Some devices not found', missingIds });
    }

    const onlineDevices = devices.filter(d => d.isOnline);
    if (onlineDevices.length === 0) {
      return res.status(400).json({ error: 'No online devices selected' });
    }

    // Generate session ID
    const sessionId = uuidv4();
    
    // Determine SFU URL - derive from request host so LAN agents can reach SFU
    const sfuPort = process.env.SFU_PORT || 4002;
    const sfuHttpsPort = process.env.SFU_HTTPS_PORT || (parseInt(sfuPort, 10) + 1);
    const backendPort = process.env.PORT || 4000;
    let sfuUrl = process.env.SFU_URL || null;
    
    // Always derive SFU URL from request host for IP-based access.
    // If SFU_URL env is set but points to localhost/127.0.0.1, override it
    // when the teacher accesses via a real IP so remote agents can reach SFU.
    const reqHost = (req.get('host') || 'localhost').split(':')[0];
    const isRemoteAccess = reqHost !== 'localhost' && reqHost !== '127.0.0.1' && reqHost !== '::1';
    const sfuIsLocalhost = sfuUrl && /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(sfuUrl);
    
    if (!sfuUrl || (sfuIsLocalhost && isRemoteAccess)) {
      let host = reqHost;
      // If teacher accessed via localhost, replace with server's actual LAN IP
      // so remote agents can reach the SFU server over the network
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
        const lanIp = getServerLanIp();
        if (lanIp !== '127.0.0.1') {
          logger.info(`SFU URL: replacing localhost with LAN IP ${lanIp} for remote agents`);
          host = lanIp;
        }
      }
      const protocol = req.protocol || 'http';
      // Use correct port: SFU HTTP on sfuPort, HTTPS on sfuHttpsPort
      const effectiveSfuPort = protocol === 'https' ? sfuHttpsPort : sfuPort;
      sfuUrl = `${protocol}://${host}:${effectiveSfuPort}`;
      if (sfuIsLocalhost && isRemoteAccess) {
        logger.info(`SFU URL: overrode localhost SFU_URL with request-derived ${sfuUrl} for remote access`);
      }
    }
    sfuUrl = sfuUrl.replace(/\/$/, '');
    // Also derive the websocket base URL for agents' WS proxy fallback path
    let wsBaseHost;
    try { wsBaseHost = new URL(sfuUrl).hostname; } catch (_) { wsBaseHost = '127.0.0.1'; }
    const websocketUrl = `ws://${wsBaseHost}:${backendPort}`;

    // Create broadcast session
    const sanitizedExitPin = (typeof exitPin === 'string' && exitPin.trim()) ? exitPin.trim().substring(0, 20) : undefined;
    const broadcast = new Broadcast({
      sessionId,
      teacherId: req.user._id,
      teacherName: teacherNameOverride || req.user.name || req.user.email || 'Teacher',
      deviceIds: normalizedDeviceIds,
      status: 'active',
      autoConnect: autoConnect !== false,
      exitPin: sanitizedExitPin,
      sfuUrl
    });
    await broadcast.save();

    // Queue START_BROADCAST commands for all devices
    // Include alternate SFU URLs for agents on different subnets
    const allServerIps = getAllServerLanIps();
    const sfuHost = (() => { try { return new URL(sfuUrl).hostname; } catch (_) { return null; } })();
    const alternateSfuUrls = allServerIps
      .filter(ip => ip !== sfuHost) // exclude primary
      .map(ip => `${(req.protocol || 'http')}://${ip}:${sfuPort}`);
    
    // Generate a short-lived JWT for agent SFU authentication.
    // Agents don't have their own user JWT, so the backend issues a broadcast-scoped token.
    let broadcastToken = null;
    const jwtSecret = process.env.JWT_SECRET;
    if (jwtSecret) {
      broadcastToken = jwt.sign(
        { sessionId, type: 'broadcast', teacherId: String(req.user._id) },
        jwtSecret,
        { expiresIn: '4h' }
      );
    }

    const commands = normalizedDeviceIds.map(deviceId => ({
      deviceId,
      command: 'START_BROADCAST',
      params: {
        sessionId,
        sfu: true,
        sfuUrl,
        alternateSfuUrls,  // Cross-subnet: agents can try alternate server IPs
        websocketUrl,  // For agents that need WS proxy fallback
        broadcastToken, // JWT for SFU auth (agents use this to connect to SFU socket.io)
        autoConnect: autoConnect !== false,  // Teacher wants agents to auto-join
        exitPin: sanitizedExitPin
      },
      status: 'pending',
      createdAt: new Date()
    }));
    
    let savedCommands = [];
    try {
      const { Command } = loadModels();
      savedCommands = await Command.insertMany(commands);
    } catch (cmdError) {
      logger.error('Failed to queue broadcast commands:', cmdError);
      // Continue - broadcast session is created, commands can be retried
    }

    // Push commands to connected agents in real-time via WebSocket/Redis
    // Command.insertMany only saves to DB; agents won't receive them until
    // they poll unless we publish explicitly (like CommandService.sendCommand does).
    try {
      const { publishToDevice } = require('../utils/redisPubSub');
      for (const cmd of savedCommands) {
        const payload = {
          type: 'command',
          id: cmd._id,
          command: cmd.command,
          params: cmd.params,
          createdAt: cmd.createdAt
        };
        publishToDevice(String(cmd.deviceId), payload).catch(pubErr => {
          logger.warn({ error: pubErr, deviceId: cmd.deviceId }, 'Failed to publish START_BROADCAST to device');
        });
      }
      logger.info(`Published START_BROADCAST to ${savedCommands.length} devices via WebSocket`);
    } catch (pubError) {
      logger.warn('Failed to publish broadcast commands:', pubError.message);
      // Non-fatal — agents will pick up commands on next poll
    }

    logger.info(`Broadcast started: ${sessionId} by ${req.user.email || req.user.username} for ${deviceIds.length} devices`);

    // Probe SFU health to inform frontend of transport availability
    // Use localhost for internal probe since SFU runs on the same machine.
    // Retry the probe once after a short delay to handle SFU startup timing.
    const sfuProbeUrl = `http://127.0.0.1:${sfuPort}`;
    let sfuHealth = { ok: false, workers: 0, rooms: 0, reason: FALLBACK_REASONS.SFU_UNREACHABLE };
    try {
      sfuHealth = await probeSfuHealth(sfuProbeUrl);
      // If first probe failed, retry once after a brief delay (SFU may still be starting)
      if (!sfuHealth.ok) {
        await new Promise(r => setTimeout(r, 1500));
        sfuHealth = await probeSfuHealth(sfuProbeUrl);
      }
    } catch (e) {
      logger.warn('SFU health probe failed:', e.message);
    }

    // Always report transportMode as 'sfu' so frontend attempts SFU connection
    // regardless of backend probe result. The frontend will fall back to WS
    // if the actual SFU socket connection fails. This avoids false negatives
    // from the localhost-only probe (e.g. timing, firewall, or port issues).
    const transportMode = 'sfu';
    const fallbackReason = sfuHealth.ok ? FALLBACK_REASONS.NONE : sfuHealth.reason;

    if (!sfuHealth.ok) {
      logger.warn(`SFU not healthy (reason: ${fallbackReason}), frontend should fallback to WS`);
    }

    res.json({
      success: true,
      broadcast: {
        sessionId,
        sfuUrl,
        deviceCount: normalizedDeviceIds.length,
        onlineDeviceCount: onlineDevices.length,
        teacherName: broadcast.teacherName,
        transportMode,
        fallbackReason,
        sfuHealthy: sfuHealth.ok,
        sfuWorkers: sfuHealth.workers
      }
    });
  } catch (error) {
    logger.error('Start broadcast error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Stop an active broadcast session
 */
exports.stopBroadcast = async (req, res) => {
  try {
    const { sessionId } = req.body;
    const role = req.user?.role;
    if (role !== 'teacher' && role !== 'admin' && role !== 'superadmin' && role !== 'assistant') {
      return res.status(403).json({ error: 'Only teachers or admins can stop broadcasts' });
    }

    // Find active broadcast
    let broadcast;
    if (sessionId) {
      const { Broadcast } = loadModels();
      broadcast = await Broadcast.findOne({ sessionId, status: 'active' });
    } else {
      // If no sessionId provided, find any active broadcast by this teacher
      const { Broadcast } = loadModels();
      broadcast = await Broadcast.findOne({
        teacherId: req.user._id,
        status: 'active'
      }).sort({ startTime: -1 });
    }

    if (!broadcast) {
      return res.status(404).json({ error: 'Active broadcast not found' });
    }

    // Stop the broadcast
    await broadcast.stop();

    // Queue STOP_BROADCAST commands for all devices
    const commands = broadcast.deviceIds.map(deviceId => ({
      deviceId,
      command: 'STOP_BROADCAST',
      params: { sessionId: broadcast.sessionId },
      status: 'pending',
      createdAt: new Date()
    }));
    
    let savedStopCmds = [];
    try {
      const { Command } = loadModels();
      savedStopCmds = await Command.insertMany(commands);
    } catch (cmdErr) {
      logger.warn('Failed to queue STOP_BROADCAST commands:', cmdErr);
    }

    // Push STOP_BROADCAST to connected agents in real-time
    try {
      const { publishToDevice } = require('../utils/redisPubSub');
      for (const cmd of savedStopCmds) {
        const payload = {
          type: 'command',
          id: cmd._id,
          command: cmd.command,
          params: cmd.params,
          createdAt: cmd.createdAt
        };
        publishToDevice(String(cmd.deviceId), payload).catch(() => {});
      }
    } catch (_) { /* non-fatal */ }

    // Send immediate WebSocket notification via broadcast server
    try {
      const broadcastServer = global.broadcastWebSocketServer;
      if (broadcastServer) {
        broadcastServer.forceStopBroadcast(broadcast.sessionId);
        logger.info(`Sent immediate WebSocket stop for broadcast ${broadcast.sessionId}`);
      }
    } catch (wsErr) {
      logger.warn('Failed to send immediate WebSocket stop:', wsErr.message);
    }

    logger.info(`Broadcast stopped: ${broadcast.sessionId} by ${req.user.email || req.user.username}`);

    res.json({
      success: true,
      sessionId: broadcast.sessionId,
      duration: broadcast.metadata.duration,
      deviceCount: broadcast.deviceIds.length
    });
  } catch (error) {
    logger.error('Stop broadcast error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get active broadcast session
 */
exports.getActiveBroadcast = async (req, res) => {
  try {
    const { Broadcast } = loadModels();
    const broadcast = await Broadcast.findOne({ status: 'active' })
      .populate('teacherId', 'name email')
      .populate('deviceIds', 'name ip')
      .sort({ startTime: -1 });

    if (!broadcast) {
      return res.json(null);
    }

    // Calculate current viewers (devices still connected)
    const currentViewers = broadcast.connectedDevices.filter(
      d => !d.disconnectedAt
    ).length;

    res.json({
      sessionId: broadcast.sessionId,
      teacher: broadcast.teacherId,
      teacherName: broadcast.teacherName,
      status: broadcast.status,
      startTime: broadcast.startTime,
      deviceCount: broadcast.deviceIds.length,
      currentViewers,
      peakViewers: broadcast.metadata.peakViewers,
      devices: broadcast.deviceIds
    });
  } catch (error) {
    logger.error('Get active broadcast error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get broadcast history
 */
exports.getBroadcastHistory = async (req, res) => {
  try {
    const { page = 1, limit = 10 } = req.query;
    const skip = (page - 1) * limit;

    const { Broadcast } = loadModels();
    const broadcasts = await Broadcast.find()
      .populate('teacherId', 'name email')
      .sort({ startTime: -1 })
      .limit(parseInt(limit))
      .skip(skip);

    const total = await Broadcast.countDocuments();

    res.json({
      broadcasts: broadcasts.map(b => ({
        sessionId: b.sessionId,
        teacherName: b.teacherName,
        status: b.status,
        startTime: b.startTime,
        endTime: b.endTime,
        duration: b.metadata.duration,
        deviceCount: b.deviceIds.length,
        totalViewers: b.metadata.totalViewers,
        peakViewers: b.metadata.peakViewers
      })),
      pagination: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    logger.error('Get broadcast history error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get broadcast statistics
 */
exports.getBroadcastStats = async (req, res) => {
  try {
    const { Broadcast } = loadModels();
    const activeBroadcast = await Broadcast.findOne({ status: 'active' });
    
    const totalBroadcasts = await Broadcast.countDocuments();
    const totalDuration = await Broadcast.aggregate([
      { $match: { status: 'stopped' } },
      { $group: { _id: null, total: { $sum: '$metadata.duration' } } }
    ]);

    const avgViewers = await Broadcast.aggregate([
      { $match: { status: 'stopped' } },
      { $group: { _id: null, avg: { $avg: '$metadata.peakViewers' } } }
    ]);

    res.json({
      activeSession: activeBroadcast ? {
        sessionId: activeBroadcast.sessionId,
        teacherName: activeBroadcast.teacherName,
        startTime: activeBroadcast.startTime,
        deviceCount: activeBroadcast.deviceIds.length,
        currentViewers: activeBroadcast.connectedDevices.filter(d => !d.disconnectedAt).length
      } : null,
      stats: {
        totalBroadcasts,
        totalDuration: totalDuration[0]?.total || 0,
        averageViewers: Math.round(avgViewers[0]?.avg || 0)
      }
    });
  } catch (error) {
    logger.error('Get broadcast stats error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Device joins broadcast (called by agent when connecting)
 */
exports.deviceJoinBroadcast = async (req, res) => {
  try {
    const { sessionId, deviceId } = req.body;
    const { Broadcast } = loadModels();
    const broadcast = await Broadcast.findOne({ sessionId, status: 'active' });
    if (!broadcast) {
      return res.status(404).json({ error: 'Broadcast session not found' });
    }

    await broadcast.addConnectedDevice(deviceId);

    res.json({ success: true });
  } catch (error) {
    logger.error('Device join broadcast error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Device leaves broadcast (called by agent when disconnecting)
 */
exports.deviceLeaveBroadcast = async (req, res) => {
  try {
    const { sessionId, deviceId } = req.body;
    const { Broadcast } = loadModels();
    const broadcast = await Broadcast.findOne({ sessionId, status: 'active' });
    if (!broadcast) {
      return res.status(404).json({ error: 'Broadcast session not found' });
    }

    await broadcast.removeConnectedDevice(deviceId);

    res.json({ success: true });
  } catch (error) {
    logger.error('Device leave broadcast error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Force stop all active broadcast sessions (admin only)
 */
exports.forceStopAllBroadcasts = async (req, res) => {
  try {
    // Find all active broadcasts
    const { Broadcast } = loadModels();
    const activeBroadcasts = await Broadcast.find({ status: 'active' });
    
    if (activeBroadcasts.length === 0) {
      return res.json({ success: true, message: 'No active broadcasts to stop', stopped: 0 });
    }

    let stoppedCount = 0;
    const allDeviceIds = new Set();

    // Stop each broadcast
    for (const broadcast of activeBroadcasts) {
      broadcast.status = 'stopped';
      broadcast.endTime = new Date();
      await broadcast.save();
      stoppedCount++;
      
      // Collect device IDs for STOP_BROADCAST commands
      broadcast.deviceIds.forEach(id => allDeviceIds.add(id.toString()));
      
      logger.info(`Force stopped broadcast: ${broadcast.sessionId}`);
    }

    // Queue STOP_BROADCAST commands for all affected devices
    if (allDeviceIds.size > 0) {
      try {
        const { Command } = loadModels();
        const stopCommands = Array.from(allDeviceIds).map(deviceId => ({
          deviceId,
          command: 'STOP_BROADCAST',
          params: {},
          status: 'pending',
          createdAt: new Date()
        }));
        const savedCmds = await Command.insertMany(stopCommands);
        logger.info(`Queued STOP_BROADCAST for ${allDeviceIds.size} devices`);
        // Push to agents in real-time
        try {
          const { publishToDevice } = require('../utils/redisPubSub');
          for (const cmd of savedCmds) {
            publishToDevice(String(cmd.deviceId), {
              type: 'command', id: cmd._id, command: cmd.command, params: cmd.params, createdAt: cmd.createdAt
            }).catch(() => {});
          }
        } catch (_) {}
      } catch (cmdErr) {
        logger.warn('Failed to queue STOP_BROADCAST commands:', cmdErr);
      }
    }

    // Also send immediate WebSocket notification via broadcast server
    // This provides instant stop in addition to command polling
    try {
      const broadcastServer = global.broadcastWebSocketServer;
      if (broadcastServer) {
        for (const broadcast of activeBroadcasts) {
          broadcastServer.forceStopBroadcast(broadcast.sessionId);
        }
        logger.info(`Sent immediate WebSocket stop to ${activeBroadcasts.length} broadcast(s)`);
      }
    } catch (wsErr) {
      logger.warn('Failed to send immediate WebSocket stop:', wsErr.message);
    }

    res.json({ 
      success: true, 
      message: `Stopped ${stoppedCount} active broadcast(s)`,
      stopped: stoppedCount,
      devicesNotified: allDeviceIds.size
    });
  } catch (error) {
    logger.error('Force stop all broadcasts error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get active broadcast for a specific device (used by agents polling)
 * This endpoint allows devices to check if they should be receiving a broadcast
 */
exports.getActiveBroadcastForDevice = async (req, res) => {
  try {
    const { Broadcast } = loadModels();
    const deviceParam = req.params.deviceId;
    
    if (!deviceParam) {
      return res.status(400).json({ 
        success: false, 
        error: 'Device ID is required' 
      });
    }

    const mongoose = require('mongoose');
    let query = { status: 'active' };
    
    // Try to match device by ObjectId or by string
    try {
      if (mongoose.Types.ObjectId.isValid(deviceParam)) {
        query.deviceIds = { $in: [new mongoose.Types.ObjectId(deviceParam)] };
      } else {
        // Fallback to matching by string
        query.deviceIds = deviceParam;
      }
    } catch (e) {
      query.deviceIds = deviceParam;
    }

    const broadcast = await Broadcast.findOne(query)
      .populate('teacherId', 'name email')
      .sort({ startTime: -1 });

    if (!broadcast) {
      return res.status(404).json({
        success: false,
        error: 'No active broadcast for this device'
      });
    }

    // Generate a broadcastToken so agents polling this endpoint can authenticate
    // with the SFU server (same mechanism as the START_BROADCAST command flow).
    let broadcastToken = null;
    const jwtSecret = process.env.JWT_SECRET;
    if (jwtSecret) {
      broadcastToken = jwt.sign(
        { sessionId: broadcast.sessionId, type: 'broadcast', teacherId: String(broadcast.teacherId?._id || broadcast.teacherId) },
        jwtSecret,
        { expiresIn: '4h' }
      );
    }

    // Derive SFU URL for the requesting agent.
    // Prefer the stored sfuUrl from the broadcast record; if it's localhost
    // and the request comes from a remote IP, derive from request host.
    const sfuPort = process.env.SFU_PORT || 4002;
    let responseSfuUrl = broadcast.sfuUrl || null;
    const agentReqHost = (req.get('host') || 'localhost').split(':')[0];
    const agentIsRemote = agentReqHost !== 'localhost' && agentReqHost !== '127.0.0.1' && agentReqHost !== '::1';
    if (!responseSfuUrl || (/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(responseSfuUrl) && agentIsRemote)) {
      const protocol = req.protocol || 'http';
      let host = agentReqHost;
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
        host = getServerLanIp();
      }
      responseSfuUrl = `${protocol}://${host}:${sfuPort}`;
    }

    // Build alternate SFU URLs from all server LAN IPs for cross-subnet fallback
    const allServerIps = getAllServerLanIps();
    const sfuHost = (() => { try { return new URL(responseSfuUrl).hostname; } catch (_) { return null; } })();
    const alternateSfuUrls = allServerIps
      .filter(ip => ip !== sfuHost)
      .map(ip => `${(req.protocol || 'http')}://${ip}:${sfuPort}`);

    // Return broadcast info for the device
    res.json({
      success: true,
      broadcast: {
        sessionId: broadcast.sessionId,
        teacherName: broadcast.teacherName,
        status: broadcast.status,
        startTime: broadcast.startTime,
        deviceCount: broadcast.deviceIds.length,
        autoConnect: broadcast.autoConnect !== false,
        deviceIds: broadcast.deviceIds.map(id => String(id)),
        sfuUrl: responseSfuUrl,
        alternateSfuUrls,
        exitPin: broadcast.exitPin || undefined,
        broadcastToken
      }
    });
  } catch (error) {
    logger.error('Get active broadcast for device error:', error);
    res.status(500).json({ 
      success: false, 
      error: 'Failed to check broadcast status' 
    });
  }
};

/**
 * Status broadcast - alias for getActiveBroadcast (backwards compatibility)
 */
exports.statusBroadcast = exports.getActiveBroadcast;

/**
 * Validate exit PIN against the active broadcast's current PIN.
 * Agents call this to ensure they always check the latest PIN set by the teacher.
 */
exports.validatePin = async (req, res) => {
  try {
    const { sessionId, pin } = req.body;
    if (!sessionId || !pin) {
      return res.status(400).json({ valid: false, error: 'sessionId and pin are required' });
    }
    const { Broadcast } = loadModels();
    const broadcast = await Broadcast.findOne({ sessionId, status: 'active' }).select('exitPin').lean();
    if (!broadcast) {
      return res.json({ valid: false, error: 'No active broadcast found' });
    }
    const currentPin = broadcast.exitPin ? broadcast.exitPin.toString() : null;
    if (!currentPin) {
      return res.json({ valid: false, error: 'No exit PIN configured for this broadcast' });
    }
    const valid = pin.toString().trim() === currentPin;
    res.json({ valid });
  } catch (error) {
    logger.error('Validate PIN error:', error);
    res.status(500).json({ valid: false, error: 'Server error' });
  }
};

/**
 * Debug list broadcasts - returns all active broadcasts
 */
exports.debugListBroadcasts = async (req, res) => {
  try {
    const { Broadcast } = loadModels();
    const broadcasts = await Broadcast.find({ status: 'active' })
      .populate('teacherId', 'name email')
      .sort({ startTime: -1 })
      .lean();

    res.json({
      success: true,
      data: { broadcasts }
    });
  } catch (error) {
    logger.error('Debug list broadcasts error:', error);
    res.status(500).json({ success: false, error: 'Failed to list broadcasts' });
  }
};
