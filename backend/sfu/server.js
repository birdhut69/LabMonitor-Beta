require('dotenv').config();
const os = require('os');
const fs = require('fs');
const express = require('express');
const http = require('http');
const https = require('https');
const { Server } = require('socket.io');

// Auto-detect ALL LAN IPs for mediasoup announcedIp (critical for cross-subnet deployments)
// Returns an array of all non-internal IPv4 addresses so WebRTC ICE candidates
// include all server interfaces — clients from any subnet can connect.
function getAnnouncedIps() {
  if (process.env.ANNOUNCED_IP) return [process.env.ANNOUNCED_IP];
  const ips = [];
  try {
    const interfaces = os.networkInterfaces();
    for (const iface of Object.values(interfaces)) {
      for (const alias of iface) {
        if (alias.family === 'IPv4' && !alias.internal && !ips.includes(alias.address)) {
          ips.push(alias.address);
        }
      }
    }
  } catch (_) {}
  return ips.length > 0 ? ips : ['127.0.0.1'];
}
// Single IP for backward compat / logging
function getAnnouncedIp() {
  return getAnnouncedIps()[0];
}
const ANNOUNCED_IPS = getAnnouncedIps();
const ANNOUNCED_IP = ANNOUNCED_IPS[0];
// Build listenIps array with all server interfaces for cross-subnet WebRTC
const LISTEN_IPS = ANNOUNCED_IPS.map(ip => ({ ip: '0.0.0.0', announcedIp: ip }));
console.log(`[SFU] Detected server IPs for WebRTC: ${ANNOUNCED_IPS.join(', ')}`);

// ICE servers for cross-subnet NAT traversal (STUN + optional TURN)
// STUN enables clients to discover their public/reflexive IP.
// TURN relays media when direct UDP is blocked across subnets.
function buildIceServers() {
  const servers = [];
  // STUN — free Google servers by default, override with STUN_URLS env
  const stunUrls = (process.env.STUN_URLS || 'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302')
    .split(',').map(s => s.trim()).filter(Boolean);
  if (stunUrls.length > 0) {
    servers.push({ urls: stunUrls });
  }
  // TURN — optional, for relaying when direct UDP fails across subnets
  // Only add TURN if URL AND credentials are all provided — empty username
  // or credential causes RTCPeerConnection to throw on the client side.
  const turnUrl = (process.env.TURN_URL || '').trim();
  const turnUsername = (process.env.TURN_USERNAME || '').trim();
  const turnCredential = (process.env.TURN_CREDENTIAL || '').trim();
  if (turnUrl && turnUsername && turnCredential) {
    servers.push({
      urls: turnUrl,
      username: turnUsername,
      credential: turnCredential
    });
  } else if (turnUrl) {
    console.warn('[SFU] TURN_URL is set but TURN_USERNAME or TURN_CREDENTIAL is missing — skipping TURN server');
  }
  return servers;
}
const ICE_SERVERS = buildIceServers();
if (ICE_SERVERS.length > 0) {
  console.log(`[SFU] ICE servers configured: ${ICE_SERVERS.map(s => JSON.stringify(s.urls)).join(', ')}`);
}
let mediasoup;
let mediasoupLoadError = null;
try {
  mediasoup = require('mediasoup');
} catch (err) {
  mediasoupLoadError = err;
  console.error('\n⚠️  mediasoup module failed to load — SFU will run in degraded mode (no broadcast capability).');
  console.error('   Error:', err.message);
  console.error('   If you need broadcasting, install mediasoup: cd backend/sfu && npm install mediasoup');
  console.error('   Note: mediasoup requires Python 3 and a C++ compiler (GCC/Clang/MSVC) to build.\n');
}
const cors = require('cors');

const app = express();

// Guard against EPIPE / IPC disconnect when spawned as a child process.
// process.send() can throw asynchronously if the parent closes the IPC channel.
process.on('disconnect', () => {
  console.log('[SFU] IPC channel disconnected from parent — process.send() disabled');
});

// Enable CORS for frontend - dynamic origin support with LAN auto-detection
const SFU_CORS_ORIGINS = process.env.SFU_CORS_ORIGINS
  ? process.env.SFU_CORS_ORIGINS.split(',').map(s => s.trim())
  : (() => {
      const origins = [
        'http://localhost:5173', 'http://localhost:3000', 'http://localhost:4000',
        'http://127.0.0.1:5173', 'http://127.0.0.1:3000', 'http://127.0.0.1:4000'
      ];
      // Auto-detect LAN IPs so agents/browsers on the same network can reach SFU
      try {
        const interfaces = os.networkInterfaces();
        for (const iface of Object.values(interfaces)) {
          for (const alias of iface) {
            if (alias.family === 'IPv4' && !alias.internal) {
              origins.push(`http://${alias.address}:4000`);
              origins.push(`http://${alias.address}:5173`);
              origins.push(`http://${alias.address}:3000`);
            }
          }
        }
      } catch (_e) { /* ignore interface detection errors */ }
      return origins;
    })();

// Dynamic CORS handler: allow explicit origins + all private/LAN IPs
function sfuCorsOriginHandler(origin, callback) {
  // Allow non-browser requests (curl, server-to-server, agents)
  if (!origin) return callback(null, true);
  // Allow Electron agent origins
  if (typeof origin === 'string' && (origin.startsWith('file://') || origin.startsWith('app://') || origin === 'null')) {
    return callback(null, true);
  }
  // Allow localhost / 127.0.0.1
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return callback(null, true);
  // Allow private/LAN IPs (10.x, 172.16-31.x, 192.168.x)
  if (/^https?:\/\/(10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+)(:\d+)?$/.test(origin)) {
    return callback(null, true);
  }
  // Allow explicitly configured origins
  if (SFU_CORS_ORIGINS.includes(origin)) return callback(null, true);
  console.warn(`[SFU] CORS blocked origin: ${origin}`);
  callback(new Error('CORS not allowed'));
}

app.use(cors({
  origin: sfuCorsOriginHandler,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, { 
  pingTimeout: 15000, 
  pingInterval: 10000,  // Balanced keepalive — fast disconnect detection without overwhelming 200 clients
  transports: ['websocket', 'polling'],
  perMessageDeflate: false,  // Disable compression for lower latency
  maxHttpBufferSize: 1e6,    // 1MB max for signaling messages
  cors: {
    origin: sfuCorsOriginHandler,
    credentials: true,
    methods: ['GET', 'POST']
  }
});
const jwt = require('jsonwebtoken');
const metrics = require('../utils/metrics');
const redisPubSub = require('../utils/redisPubSub');

const REDIS_URL = process.env.REDIS_URL || process.env.REDIS_ENDPOINT || null;
const SFU_JWT_SECRET = (process.env.NODE_ENV === 'test' ? null : (process.env.JWT_SECRET || process.env.SFU_JWT_SECRET)) || null;
const MAX_CONN_PER_IP = parseInt(process.env.MAX_SFU_CONNECTIONS_PER_IP || '10', 10);
const MAX_ROOM_PARTICIPANTS = parseInt(process.env.MAX_ROOM_PARTICIPANTS || '200', 10);

const config = {
  // Mediasoup configuration optimized for 200 concurrent devices on LAN
  mediasoup: {
    // Workers: scale to CPU count minus 1 (minimum 2, cap at 12)
    // Each worker handles ~40-60 consumers at high quality on modern hardware
    // For 200 devices: 4-8 workers recommended (auto-scales to CPU count)
    numWorkers: process.env.MEDIASOUP_WORKERS
      ? Math.max(1, Math.min(12, parseInt(process.env.MEDIASOUP_WORKERS, 10)))
      : Math.max(2, Math.min(12, os.cpus().length - 1)),
    worker: {
      rtcMinPort: parseInt(process.env.MEDIASOUP_RTC_MIN_PORT || '10000', 10),
      rtcMaxPort: parseInt(process.env.MEDIASOUP_RTC_MAX_PORT || '12000', 10), // 2000 ports for 200+ devices (3-5 ports per device + headroom)
      logLevel: process.env.MEDIASOUP_LOG_LEVEL || 'warn',
      logTags: ['info', 'ice', 'dtls', 'rtp', 'srtp', 'rtcp', 'rtx', 'bwe', 'score'],
      // Optimize for high concurrent connections
      dtlsCertificateFile: undefined,
      dtlsPrivateKeyFile: undefined
    },
    routerOptions: {
      mediaCodecs: [
        {
          kind: 'audio',
          mimeType: 'audio/opus',
          clockRate: 48000,
          channels: 2
        },
        {
          kind: 'video',
          // H.264 Constrained Baseline for maximum HW compatibility (all GPUs)
          mimeType: 'video/H264',
          clockRate: 90000,
          parameters: {
            'packetization-mode': 1,
            'profile-level-id': '42e01f', // Constrained Baseline L3.1
            'level-asymmetry-allowed': 1
          }
        },
        {
          kind: 'video',
          // H.264 Main profile for higher quality on capable devices
          mimeType: 'video/H264',
          clockRate: 90000,
          parameters: {
            'packetization-mode': 1,
            'profile-level-id': '4d0032', // Main profile L5.0 — 1080p60 capable
            'level-asymmetry-allowed': 1
          }
        },
        {
          kind: 'video',
          // H.264 High profile for maximum quality on LAN (best compression + quality)
          mimeType: 'video/H264',
          clockRate: 90000,
          parameters: {
            'packetization-mode': 1,
            'profile-level-id': '640032', // High profile L5.0 — best quality for LAN
            'level-asymmetry-allowed': 1
          }
        },
        {
          kind: 'video',
          // VP9 for better compression (software encoding fallback)
          mimeType: 'video/VP9',
          clockRate: 90000,
          parameters: {
            'profile-id': 0
          }
        },
        {
          kind: 'video',
          // VP8 as final fallback
          mimeType: 'video/VP8',
          clockRate: 90000,
          parameters: {}
        }
      ]
    }
  }
};

// Stale room cleanup interval (ms) — garbage-collect empty rooms periodically
const STALE_ROOM_CHECK_INTERVAL = parseInt(process.env.SFU_STALE_ROOM_INTERVAL || '60000', 10);
// Rooms with no producer AND no consumers for this long are removed (ms)
const STALE_ROOM_MAX_AGE = parseInt(process.env.SFU_STALE_ROOM_MAX_AGE || '120000', 10);
// Periodic room health log interval (ms) — logs room/consumer/producer counts
const ROOM_HEALTH_LOG_INTERVAL = parseInt(process.env.SFU_HEALTH_LOG_INTERVAL || '30000', 10);

// Multi-worker pool for 100+ device scaling
const workerPool = []; // Array of mediasoup workers
let nextWorkerIndex = 0; // Round-robin worker selection

// Router pool: each room gets its own router for isolation
// Map: roomId -> { worker, router, producerTransport, producer, consumers: Map(), createdAt, lastActivity }
const rooms = new Map();

// connection tracking by IP to guard floods
const ipConnections = new Map(); // ip -> count

// --- Stale room garbage collection ---
function cleanupStaleRooms() {
  const now = Date.now();
  let cleaned = 0;
  for (const [roomId, room] of rooms) {
    const hasProducer = !!room.producer;
    const hasConsumers = room.consumers && room.consumers.size > 0;
    const age = now - (room.lastActivity || room.createdAt || now);
    if (!hasProducer && !hasConsumers && age > STALE_ROOM_MAX_AGE) {
      console.log(`🗑️ Cleaning up stale room ${roomId} (empty for ${Math.round(age / 1000)}s)`);
      try { if (room.producerTransport) room.producerTransport.close(); } catch (_) {}
      try { if (room.router) room.router.close(); } catch (_) {}
      rooms.delete(roomId);
      cleaned++;
    }
  }
  if (cleaned > 0) {
    console.log(`🗑️ Cleaned ${cleaned} stale room(s), ${rooms.size} remaining`);
    updateSfuMetrics();
  }
}

// --- Periodic room health log ---
function logRoomHealth() {
  if (rooms.size === 0) return;
  let totalConsumers = 0;
  let totalProducers = 0;
  const roomDetails = [];
  for (const [roomId, room] of rooms) {
    const consumerCount = room.consumers ? room.consumers.size : 0;
    const hasProducer = !!room.producer;
    totalConsumers += consumerCount;
    if (hasProducer) totalProducers++;
    roomDetails.push(`${roomId.substring(0, 8)}…(p:${hasProducer ? 1 : 0} c:${consumerCount})`);
  }
  console.log(`📊 [SFU Health] rooms=${rooms.size} producers=${totalProducers} consumers=${totalConsumers} workers=${workerPool.length} | ${roomDetails.join(', ')}`);
}

// Start periodic cleanup and health logging timers (guarded for test mode)
let _staleRoomTimer = null;
let _healthLogTimer = null;
function startPeriodicTimers() {
  if (process.env.NODE_ENV === 'test') return;
  _staleRoomTimer = setInterval(cleanupStaleRooms, STALE_ROOM_CHECK_INTERVAL);
  _healthLogTimer = setInterval(logRoomHealth, ROOM_HEALTH_LOG_INTERVAL);
  if (_staleRoomTimer.unref) _staleRoomTimer.unref();
  if (_healthLogTimer.unref) _healthLogTimer.unref();
}

// Helper: touch room activity timestamp
function touchRoom(room) {
  if (room) room.lastActivity = Date.now();
}

// Get next worker using round-robin load balancing
function getNextWorker() {
  if (workerPool.length === 0) {
    return null; // Degraded mode — no workers available
  }
  const worker = workerPool[nextWorkerIndex];
  nextWorkerIndex = (nextWorkerIndex + 1) % workerPool.length;
  console.log(`🔄 Selected worker ${nextWorkerIndex}/${workerPool.length} for new router`);
  return worker;
}

// Optional Redis adapter for scaling socket.io signaling across nodes
async function maybeConfigureRedisAdapter() {
  // Respect explicit REDIS_ENABLED flag to allow disabling Redis in tests/environments
  if (process.env.REDIS_ENABLED && String(process.env.REDIS_ENABLED).toLowerCase() !== 'true') {
    console.warn('REDIS_ENABLED is not true — skipping Socket.IO Redis adapter configuration');
    return;
  }
  if (!REDIS_URL) return;
  // If adapter already configured and clients appear open, skip
  try {
    if (io._redisClients && io._redisClients.pubClient && io._redisClients.pubClient.isOpen) {
      console.log('Redis adapter already configured and connected');
      return;
    }
  } catch (e) {}
  try {
    const { createAdapter } = require('@socket.io/redis-adapter');
    const { createClient } = require('redis');

    // Try to reuse existing clients from redisPubSub if available to avoid duplicate connections
    try {
      const existing = redisPubSub.getClients && redisPubSub.getClients();
      if (existing && existing.publisher && existing.subscriber && existing.publisher.isOpen) {
        io.adapter(createAdapter(existing.publisher, existing.subscriber));
        io._redisClients = { pubClient: existing.publisher, subClient: existing.subscriber };
        console.log('✅ Socket.IO Redis adapter configured reusing existing redisPubSub clients');
        return;
      }
    } catch (e) {
      // ignore and fall back to creating adapter-specific clients
    }

    // Create Redis clients with a reconnect strategy and sensible defaults.
    // Using socket.reconnectStrategy lets the client attempt reconnection with backoff.
    const pubClient = createClient({
      url: REDIS_URL,
      socket: {
        reconnectStrategy: retries => {
          // Exponential backoff capped at 30s
          const delay = Math.min(1000 * Math.pow(2, Math.min(retries, 6)), 30000);
          return delay;
        }
      }
    });

    const subClient = pubClient.duplicate();

    pubClient.on('error', (err) => console.error('[sfu][redis][pub] error', err && err.message ? err.message : err));
    subClient.on('error', (err) => console.error('[sfu][redis][sub] error', err && err.message ? err.message : err));

    pubClient.on('connect', () => console.log('[sfu][redis][pub] connect'));
    subClient.on('connect', () => console.log('[sfu][redis][sub] connect'));
    pubClient.on('end', () => console.warn('[sfu][redis][pub] connection ended'));
    subClient.on('end', () => console.warn('[sfu][redis][sub] connection ended'));

    // Attempt to connect both clients and only then configure the adapter. If connection
    // fails, log a warning and continue operating without a Redis adapter (in-memory only).
    await Promise.all([pubClient.connect(), subClient.connect()]);

    io.adapter(createAdapter(pubClient, subClient));
    console.log('✅ Socket.IO Redis adapter configured');

    // Keep references so we can inspect or reconfigure later if needed
    io._redisClients = { pubClient, subClient };
  } catch (err) {
    console.warn('⚠️ Failed to configure Redis adapter, continuing without it:', err && err.message ? err.message : err);
  }
}

// If redisPubSub signals that Redis became available later, attempt to configure the adapter
try {
  if (redisPubSub && redisPubSub.emitter && typeof redisPubSub.emitter.on === 'function') {
    redisPubSub.emitter.on('redis:connected', async () => {
      console.log('Detected Redis available via redisPubSub emitter — attempting to configure Socket.IO adapter');
      // increment adapter reconfiguration attempts metric
      try {
        if (metrics && metrics.adapterReconnectsTotal) {
          metrics.adapterReconnectsTotal.inc();
        }
      } catch (e) {}
      try {
        await maybeConfigureRedisAdapter();
      } catch (e) {
        try { if (metrics && metrics.adapterFailuresTotal) metrics.adapterFailuresTotal.inc(); } catch (ee) {}
        console.warn('Redis adapter reconfiguration attempt failed:', e && e.message ? e.message : e);
      }
    });

    redisPubSub.emitter.on('redis:disconnected', () => {
      console.warn('Redis pubsub disconnected — Socket.IO adapter may be degraded until redis reconnects');
    });
  }
} catch (e) {
  console.warn('Could not attach redisPubSub emitter listeners:', e && e.message ? e.message : e);
}

// Track whether mediasoup workers are available (degraded mode if not)
let mediasoupDegraded = false;

// Create multiple mediasoup workers for load distribution (100+ devices)
// Non-fatal: if all workers fail, SFU runs in degraded mode (HTTP alive, no broadcasting)
async function runMediasoupWithRetries(retries = 3) {
  // Early check: if the mediasoup-worker binary is missing, skip the retry loop entirely
  // to avoid spamming logs with 7×3 = 21 ENOENT failures.
  try {
    const msPath = require.resolve('mediasoup');
    // require.resolve returns the main entry (e.g. mediasoup/node/lib/index.js).
    // The worker binary is at the package root: mediasoup/worker/out/Release/
    // Walk up from the resolved path to find the mediasoup package root.
    const pathMod = require('path');
    let msDir = pathMod.dirname(msPath);
    while (msDir && pathMod.basename(msDir) !== 'mediasoup') {
      const parent = pathMod.dirname(msDir);
      if (parent === msDir) break; // filesystem root
      msDir = parent;
    }
    const workerBin = process.env.MEDIASOUP_WORKER_BIN ||
      pathMod.join(msDir, 'worker', 'out', 'Release',
        process.platform === 'win32' ? 'mediasoup-worker.exe' : 'mediasoup-worker');
    if (!require('fs').existsSync(workerBin)) {
      mediasoupDegraded = true;
      console.warn('⚠️ mediasoup-worker binary not found — SFU running in DEGRADED MODE (no broadcast capability)');
      console.warn(`   Expected at: ${workerBin}`);
      if (process.platform === 'win32') {
        console.warn('   💡 This usually means Visual C++ Redistributable is not installed,');
        console.warn('      or the binary was not compiled for this platform during build.');
      }
      return;
    }
  } catch (_) {
    // If we can't even resolve mediasoup, we'll catch it below
  }

  const numWorkers = config.mediasoup.numWorkers;
  console.log(`🚀 Creating ${numWorkers} mediasoup workers for high-capacity broadcasting...`);
  
  let totalFailures = 0;
  for (let i = 0; i < numWorkers; i++) {
    let attempt = 0;
    let backoff = 1000;
    let created = false;
    
    while (attempt < retries) {
      try {
        console.log(`  Worker ${i + 1}/${numWorkers} (attempt ${attempt + 1})...`);
        const worker = await mediasoup.createWorker({
          rtcMinPort: config.mediasoup.worker.rtcMinPort,
          rtcMaxPort: config.mediasoup.worker.rtcMaxPort,
          logLevel: config.mediasoup.worker.logLevel,
          logTags: config.mediasoup.worker.logTags
        });

        worker.on('died', async () => {
          console.error(`💀 Worker ${i + 1} died — removing from pool and attempting replacement`);
          try {
            await worker.close();
          } catch (e) {}
          
          // Remove dead worker from pool
          const index = workerPool.indexOf(worker);
          if (index > -1) {
            workerPool.splice(index, 1);
          }
          
          // Attempt to create a replacement worker
          try {
            const replacementWorker = await mediasoup.createWorker({
              rtcMinPort: config.mediasoup.worker.rtcMinPort,
              rtcMaxPort: config.mediasoup.worker.rtcMaxPort,
              logLevel: config.mediasoup.worker.logLevel,
              logTags: config.mediasoup.worker.logTags
            });
            workerPool.push(replacementWorker);
            console.log(`✅ Replacement worker created - pool size: ${workerPool.length}`);
          } catch (err) {
            console.error('❌ Failed to create replacement worker:', err.message);
          }
        });

        workerPool.push(worker);
        console.log(`  ✅ Worker ${i + 1}/${numWorkers} created`);
        created = true;
        break; // Success, move to next worker
      } catch (err) {
        console.warn(`  ❌ Failed to create worker ${i + 1}:`, err.message || err);
        attempt += 1;
        if (attempt >= retries) {
          console.warn(`  ⚠️ Giving up on worker ${i + 1} after ${retries} attempts`);
          totalFailures++;
          break;
        }
        await new Promise(r => setTimeout(r, backoff));
        backoff *= 2;
      }
    }
  }
  
  if (workerPool.length > 0) {
    console.log(`✅ ${workerPool.length}/${numWorkers} mediasoup workers created successfully`);
    console.log(`📊 Total RTC port capacity: ${config.mediasoup.worker.rtcMaxPort - config.mediasoup.worker.rtcMinPort} ports across ${workerPool.length} workers`);
    if (totalFailures > 0) {
      console.warn(`⚠️ ${totalFailures} worker(s) failed — broadcasting capacity reduced`);
    }
  } else {
    mediasoupDegraded = true;
    console.error('⚠️ All mediasoup workers failed to start — SFU running in DEGRADED MODE (no broadcast capability)');
    if (process.platform === 'win32') {
      console.error('   💡 This usually means Visual C++ Redistributable is not installed.');
      console.error('      Download and install: https://aka.ms/vs/17/release/vc_redist.x64.exe');
      console.error('      Then restart the application.');
    }
  }
}

// Update Prometheus gauges/counters for SFU state
function updateSfuMetrics(event) {
  try {
    // rooms
    metrics.client && metrics.client; // ensure client loaded
    const roomCount = rooms.size;
    if (metrics.sfuActiveRooms) metrics.sfuActiveRooms.set(roomCount);

    // producers: count rooms that currently have a producer
    let producers = 0;
    let consumers = 0;
    for (const r of rooms.values()) {
      if (r.producer) producers++;
      consumers += (r.consumers && r.consumers.size) || 0;
    }
    if (metrics.sfuProducersCurrent) metrics.sfuProducersCurrent.set(producers);
    if (metrics.sfuConsumersCurrent) metrics.sfuConsumersCurrent.set(consumers);

    // Counters for events
    if (event === 'producer_created' && metrics.sfuProducersTotal) metrics.sfuProducersTotal.inc();
    if (event === 'consumer_created' && metrics.sfuConsumersTotal) metrics.sfuConsumersTotal.inc();
  } catch (e) {
    console.warn('Metrics update failed:', e && e.message ? e.message : e);
  }
}

// Helper to get RTP capabilities - use first available room's router
app.get('/rtpCapabilities', (req, res) => {
  // Get router from first available room, or create a temporary one
  let routerToUse = null;
  for (const [roomId, room] of rooms) {
    if (room.router) {
      routerToUse = room.router;
      break;
    }
  }
  
  if (!routerToUse && workerPool && workerPool.length > 0) {
    // Return capabilities from first worker if no rooms exist yet
    const firstWorker = workerPool[0];
    // Mediasoup workers share same media codecs, so we can return capabilities
    // from a temporary router for capability negotiation
    return res.json({
      codecs: config.mediasoup.routerOptions.mediaCodecs
    });
  }
  
  if (!routerToUse) {
    return res.status(500).send('No router available');
  }
  
  res.json(routerToUse.rtpCapabilities);
});

// Health endpoint for orchestration
// Always returns ok:true so the process is considered alive (prevents crash-restart loops).
// The 'degraded' field indicates whether mediasoup workers are available for broadcasting.
app.get('/health', (req, res) => {
  const hasWorkers = workerPool && workerPool.length > 0;
  let redisReady = true;
  try { redisReady = redisPubSub.isReady(); } catch (e) { redisReady = false; }
  res.json({ 
    ok: hasWorkers && !mediasoupDegraded, 
    degraded: mediasoupDegraded || !hasWorkers,
    rooms: rooms.size, 
    workers: workerPool ? workerPool.length : 0,
    pid: process.pid, 
    redis: redisReady 
  });
});

// Readiness endpoint for orchestration: return 200 only when router/worker ready and Redis (if configured) is ready
app.get('/ready', (req, res) => {
  const hasWorkers = workerPool && workerPool.length > 0;
  const hasRooms = rooms && rooms.size > 0;
  let redisReady = true;
  try { redisReady = redisPubSub.isReady(); } catch (e) { redisReady = false; }
  const ready = hasWorkers && redisReady;
  res.status(ready ? 200 : 503).json({ ready, workers: hasWorkers, rooms: rooms.size, redis: redisReady });
});

// Global process-level handlers to surface issues in logs and avoid silent crashes
process.on('uncaughtException', (err) => {
  // EPIPE on IPC channel is expected when parent disconnects — suppress noise
  if (err && err.code === 'EPIPE') {
    console.warn('[SFU] IPC write EPIPE — parent process disconnected (non-fatal)');
    return;
  }
  // EADDRINUSE is handled by server 'error' event — suppress duplicate logging
  if (err && err.code === 'EADDRINUSE') {
    console.warn(`[SFU] Port ${err.port || 'unknown'} already in use (handled by fallback logic)`);
    return;
  }
  console.error('Uncaught exception in SFU process:', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection in SFU process:', reason);
});

// Expose Prometheus metrics for scraping (requires valid JWT in production)
app.get('/metrics', async (req, res) => {
  if (SFU_JWT_SECRET) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    try {
      jwt.verify(authHeader.slice(7), SFU_JWT_SECRET);
    } catch (_e) {
      return res.status(401).json({ error: 'Invalid token' });
    }
  }
  try {
    res.set('Content-Type', metrics.client.register.contentType);
    res.end(await metrics.client.register.metrics());
  } catch (e) {
    res.status(500).send('metrics error');
  }
});

// Detailed room/connection stats for broadcast controller and dashboard (requires valid JWT in production)
app.get('/stats', (req, res) => {
  if (SFU_JWT_SECRET) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    try {
      jwt.verify(authHeader.slice(7), SFU_JWT_SECRET);
    } catch (_e) {
      return res.status(401).json({ error: 'Invalid token' });
    }
  }
  const roomStats = [];
  let totalConsumers = 0;
  let totalProducers = 0;
  for (const [roomId, room] of rooms) {
    const consumerCount = room.consumers ? room.consumers.size : 0;
    const hasProducer = !!room.producer;
    totalConsumers += consumerCount;
    if (hasProducer) totalProducers++;
    roomStats.push({
      roomId,
      hasProducer,
      viewerCount: consumerCount,
      createdAt: room.createdAt,
      lastActivity: room.lastActivity || room.createdAt
    });
  }
  res.json({
    ok: true,
    workers: workerPool.length,
    totalRooms: rooms.size,
    totalProducers,
    totalConsumers,
    maxRoomParticipants: MAX_ROOM_PARTICIPANTS,
    maxConnPerIp: MAX_CONN_PER_IP,
    portRange: `${config.mediasoup.worker.rtcMinPort}-${config.mediasoup.worker.rtcMaxPort}`,
    rooms: roomStats
  });
});

// Socket.IO JWT authentication middleware
// All SFU connections require a valid JWT token (passed via handshake auth or query)
io.use((socket, next) => {
  if (!SFU_JWT_SECRET) {
    console.warn('[SFU] JWT_SECRET not configured — SFU authentication disabled (NOT SAFE FOR PRODUCTION)');
    return next();
  }
  const token = socket.handshake.auth?.token || socket.handshake.query?.token;
  if (!token) {
    return next(new Error('Authentication required'));
  }
  try {
    const decoded = jwt.verify(token, SFU_JWT_SECRET);
    socket.user = decoded;
    next();
  } catch (err) {
    next(new Error('Invalid or expired token'));
  }
});

io.on('connection', socket => {
  const ip = socket.handshake.address || socket.request.connection.remoteAddress || 'unknown';
  const origin = socket.handshake.headers?.origin || 'no-origin';
  const current = ipConnections.get(ip) || 0;
  if (current + 1 > MAX_CONN_PER_IP) {
    console.warn(`IP ${ip} exceeded max connections (${MAX_CONN_PER_IP}), rejecting socket ${socket.id}`);
    socket.emit('error', 'too_many_connections');
    socket.disconnect(true);
    return;
  }
  ipConnections.set(ip, current + 1);
  console.log(`Client connected id=${socket.id} ip=${ip} origin=${origin} transport=${socket.conn?.transport?.name || 'unknown'}`);

  // ===== COMPATIBILITY EVENTS FOR FRONTEND/AGENT =====
  // These are aliases/wrappers for the existing events to support
  // the naming conventions expected by useSFUBroadcast.js and agent broadcast.js
  
  // Get RTP Capabilities (frontend/agent expect this event)
  socket.on('getRouterRtpCapabilities', (data, cb) => {
    const roomId = socket._peerInfo?.roomId;
    const room = roomId ? rooms.get(roomId) : null;
    
    if (!room || !room.router) {
      // If room doesn't exist yet, try to find ANY room with a router to return valid capabilities.
      // The caller must have called 'join' first to ensure the room+router exist.
      for (const [, r] of rooms) {
        if (r.router) {
          console.warn(`[SFU] getRouterRtpCapabilities: socket ${socket.id} not in a room, using fallback router capabilities`);
          return cb(r.router.rtpCapabilities);
        }
      }
      console.error(`[SFU] getRouterRtpCapabilities: No router available for socket ${socket.id} — call 'join' first`);
      cb({ error: 'Router not ready - join a room first' });
      return;
    }
    cb(room.router.rtpCapabilities);
  });

  // Join room with role (supports producer/consumer or teacher/student)
  socket.on('join', async ({ roomId, role }, cb) => {
    // Normalize role: producer/teacher -> teacher, consumer/student -> student
    const normalizedRole = (role === 'producer' || role === 'teacher') ? 'teacher' : 'student';
    console.log(`👤 ${socket.id} joining room ${roomId} as ${normalizedRole} (original role: ${role})`);
    
    // Store peer info for later use
    if (!socket._peerInfo) socket._peerInfo = {};
    socket._peerInfo.roomId = roomId;
    socket._peerInfo.role = normalizedRole;
    
    // Create room if it doesn't exist (for first joiner)
    if (!rooms.has(roomId)) {
      console.log(`📦 Creating new room ${roomId} for first joiner`);
      const worker = getNextWorker();
      if (!worker) return cb({ error: 'no_workers' });
      
      try {
        const router = await worker.createRouter({ mediaCodecs: config.mediasoup.routerOptions.mediaCodecs });
        rooms.set(roomId, { router, producer: null, producerTransport: null, consumers: new Map(), createdAt: Date.now(), lastActivity: Date.now() });
        console.log(`✅ Room ${roomId} created with router on worker PID ${worker.pid}`);
      } catch (err) {
        console.error(`❌ Failed to create room ${roomId}:`, err);
        return cb({ error: 'room_creation_failed' });
      }
    }
    
    // Join socket.io room
    const room = rooms.get(roomId);
    if (!room) return cb({ error: 'no_room' });
    touchRoom(room);
    const localCount = io.sockets.adapter.rooms.get(roomId)?.size || 0;
    if (localCount + 1 > MAX_ROOM_PARTICIPANTS) return cb({ error: 'room_full' });
    socket.join(roomId);
    cb({ success: true });

    // CRITICAL: If this room already has a producer (teacher producing before
    // consumer joined), notify the new consumer so it can start consuming.
    // Without this, consumers that join after produce() miss the newProducer
    // broadcast and never receive the stream.
    if (room.producer && normalizedRole !== 'teacher') {
      console.log(`📢 Notifying late-joining consumer ${socket.id} about existing producer ${room.producer.id} in room ${roomId}`);
      socket.emit('newProducer', { producerId: room.producer.id, kind: room.producer.kind });
    }
  });

  // Create Producer Transport (teacher only)
  socket.on('createProducerTransport', async (data, cb) => {
    const roomId = socket._peerInfo?.roomId;
    if (!roomId) return cb({ error: 'Not in a room' });
    
    try {
      const room = rooms.get(roomId);
      if (!room || !room.router) {
        return cb({ error: 'room_not_ready' });
      }
      
      const transport = await room.router.createWebRtcTransport({
        listenIps: LISTEN_IPS,  // All server interfaces for cross-subnet connectivity
        enableUdp: true,
        enableTcp: true,
        preferUdp: true,
        // Producer: generous bitrate for 1080p60/1440p60 screen sharing on LAN
        initialAvailableOutgoingBitrate: 40000000,  // 40 Mbps start — teacher upload is a single stream
        minimumAvailableOutgoingBitrate: 8000000,   // Don't throttle below 8 Mbps — keeps text sharp
        maxSctpMessageSize: 262144,
        enableSctp: false,
        // Faster ICE connectivity checks for lower connection setup time
        iceConsentTimeout: 15
      });

      // Monitor transport state changes for robustness
      transport.on('icestatechange', (iceState) => {
        console.log(`📡 Producer transport ICE state: ${iceState} (socket: ${socket.id})`);
        if (iceState === 'disconnected' || iceState === 'closed') {
          socket.emit('transportStateChange', { type: 'producer', state: iceState });
        }
      });

      transport.on('dtlsstatechange', (dtlsState) => {
        console.log(`🔒 Producer transport DTLS state: ${dtlsState} (socket: ${socket.id})`);
        if (dtlsState === 'failed' || dtlsState === 'closed') {
          console.error(`❌ Producer DTLS ${dtlsState} for ${socket.id} — transport unusable`);
          socket.emit('transportStateChange', { type: 'producer', state: `dtls_${dtlsState}` });
        }
      });

      socket._producerTransport = transport;
      room.producerTransport = transport;

      cb({
        id: transport.id,
        iceParameters: transport.iceParameters,
        iceCandidates: transport.iceCandidates,
        dtlsParameters: transport.dtlsParameters,
        iceServers: ICE_SERVERS   // STUN/TURN for cross-subnet NAT traversal
      });
    } catch (err) {
      console.error('❌ createProducerTransport error:', err);
      cb({ error: err.message });
    }
  });

  // Create Consumer Transport (student only)
  socket.on('createConsumerTransport', async (data, cb) => {
    const roomId = socket._peerInfo?.roomId;
    if (!roomId) return cb({ error: 'Not in a room' });
    
    try {
      const room = rooms.get(roomId);
      if (!room || !room.router) {
        return cb({ error: 'room_not_ready' });
      }
      
      const transport = await room.router.createWebRtcTransport({
        listenIps: LISTEN_IPS,  // All server interfaces for cross-subnet connectivity
        enableUdp: true,
        enableTcp: true,
        preferUdp: true,
        // Consumer transports: generous buffers for smooth 1080p60 playback on LAN
        // With 200 consumers the per-consumer bitrate is limited by the single producer stream,
        // so set initial BWE high so mediasoup doesn't artificially throttle.
        initialAvailableOutgoingBitrate: 30000000,  // 30 Mbps — matches producer stream quality
        minimumAvailableOutgoingBitrate: 8000000,   // Never below 8 Mbps — keeps text readable on screen share
        enableSctp: false,
        iceConsentTimeout: 15
      });

      // Monitor consumer transport state for auto-recovery
      transport.on('icestatechange', (iceState) => {
        if (iceState === 'disconnected') {
          console.warn(`⚠️ Consumer transport ICE disconnected for ${socket.id}`);
          socket.emit('transportStateChange', { type: 'consumer', state: iceState });
        } else if (iceState === 'closed') {
          console.log(`🔌 Consumer transport ICE closed for ${socket.id}`);
        }
      });

      transport.on('dtlsstatechange', (dtlsState) => {
        if (dtlsState === 'failed' || dtlsState === 'closed') {
          console.error(`❌ Consumer DTLS ${dtlsState} for ${socket.id}`);
          socket.emit('transportStateChange', { type: 'consumer', state: `dtls_${dtlsState}` });
        }
      });

      socket._consumerTransport = transport;

      cb({
        id: transport.id,
        iceParameters: transport.iceParameters,
        iceCandidates: transport.iceCandidates,
        dtlsParameters: transport.dtlsParameters,
        iceServers: ICE_SERVERS   // STUN/TURN for cross-subnet NAT traversal
      });
    } catch (err) {
      console.error('❌ createConsumerTransport error:', err);
      cb({ error: err.message });
    }
  });

  // Connect Producer Transport
  socket.on('connectProducerTransport', async ({ dtlsParameters }, cb) => {
    try {
      const transport = socket._producerTransport;
      if (!transport) return cb({ error: 'No producer transport' });
      
      await transport.connect({ dtlsParameters });
      
      // Set high incoming bitrate cap for teacher's stream — maximize quality on LAN
      // For screen sharing at 1080p60: ~15-25 Mbps typical, spikes to 30+ on fast motion
      try {
        await transport.setMaxIncomingBitrate(50000000); // 50 Mbps cap — generous headroom for quality spikes
      } catch (e) {
        // setMaxIncomingBitrate may not be available in all mediasoup versions
        console.warn('Could not set maxIncomingBitrate on producer transport:', e.message);
      }
      
      cb({ success: true });
    } catch (err) {
      console.error('❌ connectProducerTransport error:', err);
      cb({ error: err.message });
    }
  });

  // Connect Consumer Transport
  socket.on('connectConsumerTransport', async ({ dtlsParameters }, cb) => {
    try {
      const transport = socket._consumerTransport;
      if (!transport) return cb({ error: 'No consumer transport' });
      
      await transport.connect({ dtlsParameters });
      cb({ success: true });
    } catch (err) {
      console.error('❌ connectConsumerTransport error:', err);
      cb({ error: err.message });
    }
  });

  // Consumer Resume (agent uses this name instead of "resume")
  socket.on('consumerResume', async ({ consumerId }, cb) => {
    const roomId = socket._peerInfo?.roomId;
    if (!roomId) return cb({ error: 'Not in a room' });
    
    const room = rooms.get(roomId);
    if (!room) return cb({ error: 'Room not found' });
    
    const entry = room.consumers.get(socket.id);
    if (!entry) return cb({ error: 'Consumer not found' });
    
    // entry is { consumer, transport } — we need the actual mediasoup consumer
    const consumer = entry.consumer || entry;
    
    try {
      await consumer.resume();
      console.log(`▶️ Consumer resumed for ${socket.id} in room ${roomId}`);
      cb({ success: true });
    } catch (err) {
      console.error('❌ consumerResume error:', err);
      cb({ error: err.message });
    }
  });

  // ===== END COMPATIBILITY EVENTS =====

  socket.on('createRoom', async ({ roomId }, cb) => {
    try {
      if (rooms.has(roomId)) {
        return cb({ error: 'room_exists' });
      }
      
      // Get next worker from pool (round-robin)
      const worker = getNextWorker();
      if (!worker) {
        return cb({ error: 'no_workers', message: 'SFU is running in degraded mode — no mediasoup workers available for broadcasting' });
      }
      
      // Create dedicated router for this room (isolation + scalability)
      const router = await worker.createRouter({ 
        mediaCodecs: config.mediasoup.routerOptions.mediaCodecs 
      });
      
      console.log(`📺 Room created: ${roomId} on worker ${workerPool.indexOf(worker) + 1}`);
      
      // Store room with its dedicated router
      rooms.set(roomId, {
        worker,
        router,
        producer: null,
        producerTransport: null,
        consumers: new Map(),
        createdAt: Date.now(),
        lastActivity: Date.now()
      });
      
      updateSfuMetrics();
      cb({ ok: true });
    } catch (err) {
      console.error('❌ Failed to create room:', err);
      cb({ error: err.message || 'Failed to create room' });
    }
  });

  socket.on('joinRoom', ({ roomId }, cb) => {
    const room = rooms.get(roomId);
    if (!room) return cb({ error: 'no_room' });
    touchRoom(room);
    // local participant limit (best-effort)
    const localCount = io.sockets.adapter.rooms.get(roomId)?.size || 0;
    if (localCount + 1 > MAX_ROOM_PARTICIPANTS) return cb({ error: 'room_full' });
    socket.join(roomId);
    cb({ ok: true });

    // Notify late-joining consumer about existing producer (same as join handler)
    if (room.producer) {
      console.log(`📢 [joinRoom] Notifying ${socket.id} about existing producer ${room.producer.id} in room ${roomId}`);
      socket.emit('newProducer', { producerId: room.producer.id, kind: room.producer.kind });
    }
  });

  socket.on('createWebRtcTransport', async ({ roomId }, cb) => {
    try {
      // Get room and use its dedicated router
      const room = rooms.get(roomId);
      if (!room || !room.router) {
        return cb({ error: 'room_not_ready' });
      }
      
      const transport = await room.router.createWebRtcTransport({
        listenIps: LISTEN_IPS,  // All server interfaces for cross-subnet connectivity
        enableUdp: true,
        enableTcp: true,
        preferUdp: true,
        // Match dedicated transport bitrates for consistent quality
        initialAvailableOutgoingBitrate: 30000000,  // 30 Mbps
        minimumAvailableOutgoingBitrate: 8000000,   // Never below 8 Mbps — keeps screen text sharp
        enableSctp: false,
        iceConsentTimeout: 15
      });

      const params = {
        id: transport.id,
        iceParameters: transport.iceParameters,
        iceCandidates: transport.iceCandidates,
        dtlsParameters: transport.dtlsParameters
      };

      // store per-socket temporary transport
      socket.data.webRtcTransport = transport;
      console.log('Created transport for', socket.id);
      cb(params);
    } catch (err) {
      console.error(err);
      cb({ error: err.message });
    }
  });

  socket.on('connectTransport', async ({ dtlsParameters }, cb) => {
    try {
      const transport = socket.data.webRtcTransport;
      if (!transport) return cb({ error: 'no_transport' });
      await transport.connect({ dtlsParameters });
      cb({ ok: true });
    } catch (err) {
      console.error('connectTransport error', err);
      cb({ error: err.message });
    }
  });

  socket.on('produce', async ({ kind, rtpParameters, roomId }, cb) => {
    try {
      // Get roomId from parameter or from stored peer info (for compatibility)
      const targetRoomId = roomId || socket._peerInfo?.roomId;
      if (!targetRoomId) {
        return cb({ error: 'Room ID required' });
      }

      // Use producer transport if available (from createProducerTransport)
      // Otherwise fall back to generic webRtcTransport (for legacy clients)
      const transport = socket._producerTransport || socket.data.webRtcTransport;
      if (!transport) return cb({ error: 'no_transport' });
      
      const producer = await transport.produce({ kind, rtpParameters, appData: { socketId: socket.id } });
      const room = rooms.get(targetRoomId);
      if (room) {
        room.producer = producer;
        room.producerTransport = transport;
        touchRoom(room);
      }
      console.log('📹 Producer created in room', targetRoomId);
      updateSfuMetrics('producer_created');
      
      // Notify all room members that producer is ready so consumers can start
      console.log('📢 Broadcasting newProducer event to room:', targetRoomId);
      socket.to(targetRoomId).emit('newProducer', { producerId: producer.id, kind });
      io.to(targetRoomId).emit('producer_ready', { 
        producerId: producer.id, 
        roomId: targetRoomId,
        kind 
      });
      
      cb({ id: producer.id });
    } catch (err) {
      console.error('produce error', err);
      cb({ error: err.message });
    }
  });

  socket.on('consume', async ({ roomId, producerId, rtpCapabilities }, cb) => {
    try {
      // Get roomId from parameter or from stored peer info (for compatibility)
      const targetRoomId = roomId || socket._peerInfo?.roomId;
      if (!targetRoomId) {
        return cb({ error: 'Room ID required' });
      }

      const room = rooms.get(targetRoomId);
      if (!room || !room.producer) {
        console.log(`⏳ No producer yet in room ${targetRoomId} — consumer ${socket.id} will retry`);
        return cb({ error: 'no_producer' });
      }

      // Use consumer transport if available (from createConsumerTransport)
      // Otherwise fall back to generic webRtcTransport (for legacy clients)
      const transport = socket._consumerTransport || socket.data.webRtcTransport;
      if (!transport) return cb({ error: 'no_transport' });

      // Support both producerId parameter and auto-detection
      const targetProducerId = producerId || room.producer.id;

      // Verify the router can consume with the given RTP capabilities
      if (!room.router.canConsume({ producerId: targetProducerId, rtpCapabilities })) {
        console.warn(`⚠️ Router cannot consume producer ${targetProducerId} for ${socket.id} — codec mismatch`);
        return cb({ error: 'cannot_consume', detail: 'Router cannot consume with given RTP capabilities' });
      }

      // Create consumer paused initially, then resume after client confirms receipt
      const consumer = await transport.consume({
        producerId: targetProducerId,
        rtpCapabilities,
        paused: true  // Start paused — client resumes after setup
      });

      // Monitor consumer score for quality diagnostics
      consumer.on('score', (score) => {
        // Only log significant quality drops
        if (score.score < 5) {
          console.warn(`⚠️ Consumer quality low for ${socket.id}: score=${score.score} producerScore=${score.producerScore}`);
        }
      });

      consumer.on('layerschange', (layers) => {
        if (layers) {
          console.log(`🎚️ Consumer layers changed for ${socket.id}: spatial=${layers.spatialLayer} temporal=${layers.temporalLayer}`);
        }
      });

      room.consumers.set(socket.id, { consumer, transport });
      touchRoom(room);
      updateSfuMetrics('consumer_created');

      // Broadcast updated viewer count to room
      const viewerCount = room.consumers.size;
      io.to(targetRoomId).emit('viewerCount', { roomId: targetRoomId, count: viewerCount });

      const params = {
        id: consumer.id,
        producerId: targetProducerId,
        kind: consumer.kind,
        rtpParameters: consumer.rtpParameters
      };

      cb(params);
    } catch (err) {
      console.error('consume error', err);
      cb({ error: err.message });
    }
  });

  socket.on('resume', async ({ consumerId }, cb) => {
    try {
      const roomEntry = Array.from(rooms.values()).find(r => r.consumers.has(socket.id));
      if (!roomEntry) return cb({ error: 'not_found' });
      const { consumer } = roomEntry.consumers.get(socket.id);
      await consumer.resume();
      cb({ ok: true });
    } catch (err) {
      console.error('resume error', err);
      cb({ error: err.message });
    }
  });

  // --- Per-consumer simulcast layer selection ---
  // Frontend/agent can request a specific spatial/temporal layer for their consumer
  socket.on('setPreferredLayers', async ({ spatialLayer, temporalLayer }, cb) => {
    try {
      const roomId = socket._peerInfo?.roomId;
      if (!roomId) return cb && cb({ error: 'Not in a room' });
      const room = rooms.get(roomId);
      if (!room) return cb && cb({ error: 'Room not found' });
      const entry = room.consumers.get(socket.id);
      if (!entry || !entry.consumer) return cb && cb({ error: 'No consumer found' });
      await entry.consumer.setPreferredLayers({
        spatialLayer: spatialLayer != null ? spatialLayer : 2,
        temporalLayer: temporalLayer != null ? temporalLayer : 2
      });
      console.log(`🎚️ Set preferred layers for ${socket.id}: spatial=${spatialLayer} temporal=${temporalLayer}`);
      cb && cb({ success: true });
    } catch (err) {
      console.error('setPreferredLayers error:', err);
      cb && cb({ error: err.message });
    }
  });

  // --- ICE Restart ---
  // Client requests ICE restart when connection degrades (disconnected state)
  socket.on('restartIce', async ({ transportType }, cb) => {
    try {
      const transport = transportType === 'producer'
        ? socket._producerTransport
        : socket._consumerTransport || socket.data.webRtcTransport;

      if (!transport) {
        return cb && cb({ error: 'No transport found for restart' });
      }

      const iceParameters = await transport.restartIce();
      console.log(`🔄 ICE restarted for ${socket.id} (${transportType})`);
      cb && cb({ iceParameters });
    } catch (err) {
      console.error('restartIce error:', err);
      cb && cb({ error: err.message });
    }
  });

  // --- Producer stats ---
  // Teacher can request detailed producer stats for diagnostics
  socket.on('getProducerStats', async (data, cb) => {
    try {
      const roomId = socket._peerInfo?.roomId;
      if (!roomId) return cb && cb({ error: 'Not in a room' });
      const room = rooms.get(roomId);
      if (!room || !room.producer) return cb && cb({ error: 'No producer' });
      const stats = await room.producer.getStats();
      cb && cb({ stats: Array.from(stats) });
    } catch (err) {
      cb && cb({ error: err.message });
    }
  });

  // --- Consumer stats ---
  socket.on('getConsumerStats', async (data, cb) => {
    try {
      const roomId = socket._peerInfo?.roomId;
      if (!roomId) return cb && cb({ error: 'Not in a room' });
      const room = rooms.get(roomId);
      if (!room) return cb && cb({ error: 'No room' });
      const entry = room.consumers.get(socket.id);
      if (!entry || !entry.consumer) return cb && cb({ error: 'No consumer' });
      const stats = await entry.consumer.getStats();
      cb && cb({ stats: Array.from(stats) });
    } catch (err) {
      cb && cb({ error: err.message });
    }
  });

  // --- Room stats (viewer count, producer status) ---
  socket.on('getRoomStats', (data, cb) => {
    const roomId = (data && data.roomId) || socket._peerInfo?.roomId;
    if (!roomId) return cb && cb({ error: 'No room' });
    const room = rooms.get(roomId);
    if (!room) return cb && cb({ error: 'Room not found' });
    cb && cb({
      roomId,
      hasProducer: !!room.producer,
      viewerCount: room.consumers.size,
      createdAt: room.createdAt,
      lastActivity: room.lastActivity || room.createdAt
    });
  });

  // Application-level keepalive from agents/consumers — just acknowledge
  socket.on('keepalive', (data) => {
    // Update room activity if the socket is in a room
    for (const [, room] of rooms) {
      if (room.consumers.has(socket.id) || (room.producer && room.producer.appData && room.producer.appData.socketId === socket.id)) {
        room.lastActivity = Date.now();
        break;
      }
    }
  });

  // Explicit room close from the teacher (producer) — immediately clean up the room
  // so stale rooms don't persist and block new broadcasts.
  socket.on('closeRoom', ({ roomId }, cb) => {
    const room = rooms.get(roomId);
    if (!room) {
      console.log(`[SFU] closeRoom: room ${roomId} not found (already cleaned)`);
      return cb && cb({ ok: true });
    }
    console.log(`🗑️ Teacher explicitly closing room ${roomId}`);
    // Close all consumers in the room
    for (const [sid, entry] of room.consumers) {
      try {
        const consumer = entry?.consumer || entry;
        if (consumer && typeof consumer.close === 'function') consumer.close();
      } catch (_) {}
      try {
        const transport = entry?.transport;
        if (transport && typeof transport.close === 'function') transport.close();
      } catch (_) {}
    }
    // Close the producer (singular per room)
    if (room.producer) {
      try { room.producer.close(); } catch (_) {}
    }
    if (room.producerTransport) {
      try { room.producerTransport.close(); } catch (_) {}
    }
    // Close the router
    try { if (room.router) room.router.close(); } catch (_) {}
    // Notify remaining sockets in the room
    io.to(roomId).emit('roomClosed', { roomId });
    rooms.delete(roomId);
    console.log(`✅ Room ${roomId} closed and cleaned. Remaining rooms: ${rooms.size}`);
    if (cb) cb({ ok: true });
  });

  socket.on('disconnect', (reason) => {
    // decrement IP connection counter
    const ip = socket.handshake.address || socket.request.connection.remoteAddress || 'unknown';
    const current = ipConnections.get(ip) || 1;
    if (current <= 1) ipConnections.delete(ip); else ipConnections.set(ip, current - 1);

    console.log(`Client disconnected ${socket.id} (reason: ${reason})`);
    // cleanup consumers and producers, then garbage-collect empty rooms
    for (const [roomId, room] of rooms) {
      let roomChanged = false;
      if (room.consumers.has(socket.id)) {
        const { consumer, transport } = room.consumers.get(socket.id);
        try { consumer.close(); } catch (e) {}
        // Only close the consumer's transport — don't close a shared/generic transport
        if (transport && transport !== room.producerTransport) {
          try { transport.close(); } catch (e) {}
        }
        room.consumers.delete(socket.id);
        roomChanged = true;
      }
      if (room.producer && room.producer.appData && room.producer.appData.socketId === socket.id) {
        try { room.producer.close(); } catch(e) {}
        room.producer = null;
        // Close the producer transport as well
        if (room.producerTransport) {
          try { room.producerTransport.close(); } catch (e) {}
          room.producerTransport = null;
        }
        roomChanged = true;
        // Notify remaining consumers that producer left
        io.to(roomId).emit('producerClosed', { roomId });
        console.log(`📹 Producer disconnected from room ${roomId}, ${room.consumers.size} consumers remaining`);
      }
      if (roomChanged) {
        touchRoom(room);
        updateSfuMetrics();
        // Broadcast updated viewer count to remaining room members
        const viewerCount = room.consumers.size;
        io.to(roomId).emit('viewerCount', { roomId, count: viewerCount });
        // If room is completely empty, mark it for stale cleanup
        if (!room.producer && room.consumers.size === 0) {
          room.lastActivity = Date.now(); // will be cleaned after STALE_ROOM_MAX_AGE
          console.log(`📭 Room ${roomId} is now empty, will be cleaned after ${STALE_ROOM_MAX_AGE / 1000}s`);
        }
      }
    }
  });
});

// Initialize SFU-specific metrics definitions if not already present
try {
  if (!metrics.sfuActiveRooms) metrics.sfuActiveRooms = new metrics.client.Gauge({ name: 'labmonitor_sfu_active_rooms', help: 'Active SFU rooms' });
  if (!metrics.sfuProducersCurrent) metrics.sfuProducersCurrent = new metrics.client.Gauge({ name: 'labmonitor_sfu_producers_current', help: 'Current number of producers' });
  if (!metrics.sfuConsumersCurrent) metrics.sfuConsumersCurrent = new metrics.client.Gauge({ name: 'labmonitor_sfu_consumers_current', help: 'Current number of consumers' });
  if (!metrics.sfuProducersTotal) metrics.sfuProducersTotal = new metrics.client.Counter({ name: 'labmonitor_sfu_producers_total', help: 'Total producers created' });
  if (!metrics.sfuConsumersTotal) metrics.sfuConsumersTotal = new metrics.client.Counter({ name: 'labmonitor_sfu_consumers_total', help: 'Total consumers created' });
} catch (e) {
  console.warn('Could not initialize SFU metrics:', e && e.message ? e.message : e);
}

const PORT = parseInt(process.env.SFU_PORT || process.env.PORT || '4002', 10);

// initialize redis adapter if configured, start mediasoup and listen
async function startServer() {
  try {
    // allow skipping mediasoup for tests or when explicitly requested
    const skipMediasoup = (process.env.SKIP_MEDIASOUP || 'false').toLowerCase() === 'true' || process.env.NODE_ENV === 'test';
    await maybeConfigureRedisAdapter();
    if (!skipMediasoup && mediasoup && !mediasoupLoadError) {
      // runMediasoupWithRetries is non-fatal: if workers fail, SFU enters degraded mode
      await runMediasoupWithRetries();
    } else {
      mediasoupDegraded = true;
      console.log('⚠️ SKIP_MEDIASOUP active — starting SFU HTTP/Socket endpoints without mediasoup worker');
    }
  } catch (err) {
    // Catch-all: mark degraded but keep going
    mediasoupDegraded = true;
    console.error('⚠️ SFU startup error — running in degraded mode (no broadcast capability)');
    console.error('   Error:', err.message);
  }

  // Always start periodic timers and HTTP server regardless of worker status.
  // This prevents crash-restart loops when the native worker binary fails
  // (e.g. missing Visual C++ Runtime on Windows → 0xC0000005 ACCESS_VIOLATION).
  startPeriodicTimers();

  if (process.env.NODE_ENV === 'test') {
    server.listen(0, () => {
      const assigned = server.address() && server.address().port;
      if (assigned) process.env.SFU_PORT = String(assigned);
      console.log(`Mediasoup SFU server listening on ${assigned} (test mode)${mediasoupDegraded ? ' (degraded — no workers)' : ''}`);
    });
  } else {
    // Helper: notify parent process (ProcessManager) of the actual listening port
    // so health checks target the correct port even after EADDRINUSE fallback.
    // Track the actual HTTP port so HTTPS uses the correct offset
    let actualHttpPort = PORT;

    function notifyParentPort(listeningPort) {
      try {
        if (typeof process.send === 'function' && process.connected) {
          process.send({ type: 'sfu:listening', port: listeningPort });
        }
      } catch (_) { /* IPC channel already closed or not spawned with IPC */ }
    }

    // Helper: start HTTPS server alongside HTTP on actualHttpPort + 1
    function startHttpsServer(httpPort) {
      const httpsPort = parseInt(process.env.SFU_HTTPS_PORT || String(httpPort + 1), 10);
      try {
        const { loadCertBuffers } = require('../utils/selfSignedCert');
        const tlsOpts = loadCertBuffers();
        if (tlsOpts) {
          const httpsServer = https.createServer(tlsOpts, app);
          // Attach the SAME socket.io instance to the HTTPS server so HTTP
          // and HTTPS clients share rooms, producers, and consumers.
          io.attach(httpsServer, {
            pingTimeout: 10000,
            pingInterval: 5000,
            transports: ['websocket', 'polling'],
            cors: { origin: sfuCorsOriginHandler, credentials: true, methods: ['GET', 'POST'] }
          });
          httpsServer.on('error', (err) => {
            if (err.code === 'EADDRINUSE') {
              console.warn(`⚠️ SFU HTTPS port ${httpsPort} in use — skipping HTTPS`);
            } else {
              console.warn(`⚠️ SFU HTTPS error: ${err.message}`);
            }
          });
          httpsServer.listen(httpsPort, () => {
            console.log(`\uD83D\uDD12 SFU HTTPS listening on ${httpsPort} (self-signed — secure context)`);
          });
        }
      } catch (_) { /* HTTPS on SFU is best-effort */ }
    }

    server.listen(PORT, () => {
      actualHttpPort = PORT;
      console.log(`Mediasoup SFU server listening on ${PORT} (announcedIp: ${ANNOUNCED_IP})${mediasoupDegraded ? ' [DEGRADED — no broadcast]' : ''}`);
      notifyParentPort(PORT);
      startHttpsServer(PORT);
    });

    server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        const altPort = PORT + 2;
        console.warn(`⚠️ SFU port ${PORT} in use — retrying on ${altPort}`);
        server.listen(altPort, () => {
          actualHttpPort = altPort;
          console.log(`Mediasoup SFU server listening on ${altPort} (fallback) (announcedIp: ${ANNOUNCED_IP})${mediasoupDegraded ? ' [DEGRADED — no broadcast]' : ''}`);
          notifyParentPort(altPort);
          startHttpsServer(altPort);
        });
      } else {
        console.error('SFU server error:', err.message);
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Periodic mediasoup worker recovery
// If all workers died and mediasoup is available, attempt to re-create them.
// Runs every 60s so SFU can self-heal without external restart.
// ---------------------------------------------------------------------------
let _workerRecoveryTimer = null;
function startWorkerRecovery() {
  if (process.env.NODE_ENV === 'test') return;
  _workerRecoveryTimer = setInterval(async () => {
    if (workerPool.length > 0) return; // workers alive, nothing to do
    if (!mediasoup || mediasoupLoadError) return; // mediasoup not available
    console.log('🔄 [SFU] Attempting periodic mediasoup worker recovery...');
    try {
      await runMediasoupWithRetries(2);
      if (workerPool.length > 0) {
        mediasoupDegraded = false;
        console.log(`✅ [SFU] Worker recovery succeeded — ${workerPool.length} workers active, broadcast capability restored`);
        try {
          if (typeof process.send === 'function' && process.connected) {
            process.send({ type: 'sfu:recovered' });
          }
        } catch (_) {}
      }
    } catch (e) {
      console.warn('⚠️ [SFU] Worker recovery attempt failed:', e.message);
    }
  }, 60000);
  if (_workerRecoveryTimer.unref) _workerRecoveryTimer.unref();
}

// Start server only when executed directly. Tests can require this module without listening.
if (require.main === module && process.env.SFU_AUTOSTART !== 'false') {
  startServer().then(() => startWorkerRecovery());
}

// Graceful shutdown handler
async function gracefulShutdown(signal) {
  console.log(`\n🛑 SFU received ${signal} — shutting down gracefully...`);
  
  // Stop accepting new connections
  if (server && server.listening) {
    server.close(() => console.log('  ✅ HTTP server closed'));
  }
  
  // Close all rooms (producers, consumers, transports)
  for (const [roomId, room] of rooms) {
    try {
      for (const [, { consumer, transport }] of room.consumers) {
        try { consumer.close(); } catch (_) {}
        try { transport.close(); } catch (_) {}
      }
      if (room.producer) try { room.producer.close(); } catch (_) {}
      if (room.producerTransport) try { room.producerTransport.close(); } catch (_) {}
      if (room.router) try { room.router.close(); } catch (_) {}
      rooms.delete(roomId);
    } catch (e) { console.warn(`  ⚠️ Error closing room ${roomId}:`, e.message); }
  }
  console.log('  ✅ All rooms closed');
  
  // Close all mediasoup workers
  for (const worker of workerPool) {
    try { worker.close(); } catch (_) {}
  }
  workerPool.length = 0;
  console.log('  ✅ All workers closed');
  
  // Stop worker recovery timer
  if (_workerRecoveryTimer) {
    clearInterval(_workerRecoveryTimer);
    _workerRecoveryTimer = null;
  }
  
  // Close Socket.IO
  if (io) {
    io.disconnectSockets(true);
    io.close();
    console.log('  ✅ Socket.IO closed');
  }
  
  console.log('👋 SFU shutdown complete');
  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Export objects for tests and integration usage
module.exports = { app, server, io, rooms, updateSfuMetrics, maybeConfigureRedisAdapter, startServer, cleanupStaleRooms, logRoomHealth, mediasoupDegraded };
