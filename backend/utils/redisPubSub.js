const { createClient } = require('redis');
const EventEmitter = require('events');
const os = require('os');
const metrics = require('./metrics');

const emitter = new EventEmitter();

// Cross-platform safe logging
const isWindows = os.platform() === 'win32';
const safeLog = {
  info: (msg, ...args) => {
    const safeMsg = isWindows ? String(msg).replace(/[\u{1F300}-\u{1F9FF}]/gu, '[*]') : msg;
    console.log(safeMsg, ...args);
  },
  warn: (msg, ...args) => {
    const safeMsg = isWindows ? String(msg).replace(/[\u{1F300}-\u{1F9FF}]/gu, '[!]') : msg;
    console.warn(safeMsg, ...args);
  },
  error: (msg, ...args) => {
    const safeMsg = isWindows ? String(msg).replace(/[\u{1F300}-\u{1F9FF}]/gu, '[X]') : msg;
    console.error(safeMsg, ...args);
  }
};

let publisher = null;
let subscriber = null;

async function initRedis() {
  // Guard against double-init: if already connected, skip
  if (publisher && subscriber) {
    safeLog.info('Redis pub/sub already initialized — skipping');
    return;
  }
  const url = process.env.REDIS_URL || process.env.REDIS || null;
  // Allow disabling Redis explicitly (useful for test environments)
  if (process.env.REDIS_ENABLED && String(process.env.REDIS_ENABLED).toLowerCase() !== 'true') {
    safeLog.warn('REDIS_ENABLED is not true — skipping Redis pub/sub initialization');
    return;
  }
  if (!url) {
    safeLog.warn('⚠️ REDIS_URL not configured — running without Redis pub/sub (single-node mode)');
    // Leave publisher/subscriber null to indicate Redis not configured.
    return;
  }

  try {
    publisher = createClient({ url });
    subscriber = createClient({ url });

    publisher.on('error', (err) => safeLog.error('Redis publisher error', err));
    subscriber.on('error', (err) => safeLog.error('Redis subscriber error', err));

    // connect both clients and once both are connected emit a connected event
    await Promise.all([publisher.connect(), subscriber.connect()]);

    // Defensive null-check: if connect race-condition left subscriber null, bail
    if (!subscriber) {
      safeLog.warn('Redis subscriber became null after connect — aborting initialization');
      try { if (publisher) publisher.quit().catch(() => {}); } catch (_) {}
      publisher = null;
      return;
    }

    // mark metrics and notify listeners
    try {
      if (metrics && metrics.redisConnected) metrics.redisConnected.set(1);
    } catch (e) {}
    emitter.emit('redis:connected');

    // subscribe to patterns for device channels and broadcast channels
    await subscriber.pSubscribe('device:*', (message, channel) => {
      try {
        const payload = JSON.parse(message);
        // channel is like 'device:<deviceId>'
        const [, deviceId] = channel.split(':');
        emitter.emit('message', { deviceId, payload });
      } catch (err) {
        safeLog.error('Error parsing redis pubsub message', err);
      }
    });

    await subscriber.pSubscribe('broadcast:*', (message, channel) => {
      try {
        const payload = JSON.parse(message);
        // channel is like 'broadcast:<broadcastId>'
        const [, broadcastId] = channel.split(':');
        emitter.emit('broadcast', { broadcastId, payload });
      } catch (err) {
        safeLog.error('Error parsing redis pubsub message', err);
      }
    });

    // Subscribe to signaling channels (signaling:<roomId>) so signaling servers
    // can route messages across cluster nodes.
    await subscriber.pSubscribe('signaling:*', (message, channel) => {
      try {
        const payload = JSON.parse(message);
        const [, roomId] = channel.split(':');
        emitter.emit('signaling', { roomId, payload });
      } catch (err) {
        safeLog.error('Error parsing redis signaling message', err);
      }
    });

    safeLog.info('✅ Redis pub/sub connected and subscribed to device:*');
    // ensure we monitor disconnects and auto-reconnect
    publisher.on('end', () => {
      try { if (metrics && metrics.redisConnected) metrics.redisConnected.set(0); } catch (e) {}
      safeLog.warn('Redis publisher connection ended');
      emitter.emit('redis:disconnected');
      _scheduleReconnect();
    });
    subscriber.on('end', () => {
      try { if (metrics && metrics.redisConnected) metrics.redisConnected.set(0); } catch (e) {}
      safeLog.warn('Redis subscriber connection ended');
      emitter.emit('redis:disconnected');
      _scheduleReconnect();
    });
  } catch (err) {
    safeLog.error('❌ Failed to initialize Redis client:', err);
    // Clean up dangling references so isReady()/publishToDevice() fall back correctly
    try { if (publisher) publisher.quit().catch(() => {}); } catch (e) {}
    try { if (subscriber) subscriber.quit().catch(() => {}); } catch (e) {}
    publisher = null;
    subscriber = null;
    try { if (metrics && metrics.redisConnected) metrics.redisConnected.set(0); } catch (e) {}
    emitter.emit('redis:error', err);
  }
}

async function publishToDevice(deviceId, payload) {
  if (!publisher) {
    // No Redis configured: emit locally
    emitter.emit('message', { deviceId, payload });
    return;
  }

  try {
    const channel = `device:${deviceId}`;
    await publisher.publish(channel, JSON.stringify(payload));
  } catch (err) {
    safeLog.error('❌ Failed to publish to redis channel', err);
  }
}

async function publishChannel(channel, payload) {
  if (!publisher) {
    // Emit locally on the broadcast event so single-node setups still work
    if (channel.startsWith('broadcast:')) {
      const [, broadcastId] = channel.split(':');
      emitter.emit('broadcast', { broadcastId, payload });
      return;
    }
    // If channel represents a device channel (device:<id>), emit with deviceId
    if (channel.startsWith('device:')) {
      const [, deviceId] = channel.split(':');
      emitter.emit('message', { deviceId, payload });
      return;
    }
    // generic fallback
    emitter.emit('message', { channel, payload });
    return;
  }

  try {
    await publisher.publish(channel, JSON.stringify(payload));
  } catch (err) {
    safeLog.error('❌ Failed to publish to redis channel', channel, err);
  }
}

function isReady() {
  // If Redis was never configured, consider it "ready" because pub/sub is optional.
  if (!publisher && !subscriber) return true;
  try {
    const pubOpen = !!publisher && (typeof publisher.isOpen === 'boolean' ? publisher.isOpen : true);
    const subOpen = !!subscriber && (typeof subscriber.isOpen === 'boolean' ? subscriber.isOpen : true);
    return pubOpen && subOpen;
  } catch (e) {
    return false;
  }
}

async function close() {
  const proms = [];
  try {
    if (publisher) {
      try { proms.push(publisher.quit()); } catch (e) { try { proms.push(publisher.disconnect()); } catch (e) {} }
    }
  } catch (e) {}
  try {
    if (subscriber) {
      try { proms.push(subscriber.quit()); } catch (e) { try { proms.push(subscriber.disconnect()); } catch (e) {} }
    }
  } catch (e) {}
  await Promise.allSettled(proms);
  publisher = null;
  subscriber = null;
}

function getClients() {
  return { publisher, subscriber };
}

// Auto-reconnect with exponential backoff
let _reconnectTimer = null;
let _reconnectAttempt = 0;
const MAX_RECONNECT_DELAY = 60000;

function _scheduleReconnect() {
  if (_reconnectTimer) return;
  const url = process.env.REDIS_URL || process.env.REDIS || null;
  if (!url) return;

  _reconnectAttempt++;
  const delay = Math.min(2000 * Math.pow(2, _reconnectAttempt - 1), MAX_RECONNECT_DELAY);
  safeLog.info(`Redis reconnect scheduled in ${delay}ms (attempt ${_reconnectAttempt})`);

  _reconnectTimer = setTimeout(async () => {
    _reconnectTimer = null;
    try {
      // Clean up old clients
      try { if (publisher) publisher.quit().catch(() => {}); } catch (_) {}
      try { if (subscriber) subscriber.quit().catch(() => {}); } catch (_) {}
      publisher = null;
      subscriber = null;
      await initRedis();
      if (isReady()) {
        _reconnectAttempt = 0;
        safeLog.info('Redis reconnected successfully');
      }
    } catch (err) {
      safeLog.error('Redis reconnect failed', err);
      _scheduleReconnect();
    }
  }, delay);
  if (_reconnectTimer.unref) _reconnectTimer.unref();
}

module.exports = { initRedis, publishToDevice, publishChannel, emitter, isReady, isConnected: isReady, safeLog, getClients, close };
