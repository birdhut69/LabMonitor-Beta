const { emitter: redisEmitter } = require('../utils/redisPubSub');

// MetricsThrottler: topic-based subscriptions with per-device 2s flush
class MetricsThrottler {
  constructor() {
    // topic -> Set of WebSocket connections
    this.subscribers = new Map();
    // deviceId -> latest metrics object
    this.deviceData = new Map();
    // deviceId -> intervalId
    this.timers = new Map();
    this.flushIntervalMs = parseInt(process.env.METRICS_FLUSH_MS || '2000', 10);

    // Listen to raw device messages from redisPubSub
    try {
      redisEmitter.on('message', ({ deviceId, payload }) => {
        try {
          if (!deviceId || !payload) return;
          // Accept metrics in payload.metrics or payload.device.metrics or entire device object
          const metrics = payload.metrics || (payload.device && payload.device.metrics) || null;
          // Also support device_status that contains cpu/memory directly
          if (!metrics) {
            // Extract fields if present on payload.device
            const maybe = payload.device || payload;
            const candidate = {};
            if (typeof maybe.cpu === 'number') candidate.cpu = maybe.cpu;
            if (typeof maybe.memory === 'number') candidate.memory = maybe.memory;
            if (typeof maybe.networkBytesSent === 'number') candidate.networkBytesSent = maybe.networkBytesSent;
            if (typeof maybe.networkBytesReceived === 'number') candidate.networkBytesReceived = maybe.networkBytesReceived;
            if (Object.keys(candidate).length === 0) return;
            this.deviceData.set(String(deviceId), { ...(this.deviceData.get(String(deviceId)) || {}), ...candidate, ts: Date.now() });
            return;
          }

          // Merge metrics
          const cur = this.deviceData.get(String(deviceId)) || {};
          this.deviceData.set(String(deviceId), { ...cur, ...metrics, ts: Date.now() });
        } catch (e) {
          // swallow
        }
      });
    } catch (e) {}
  }

  _topicForDevice(deviceId) {
    return `metrics:device:${deviceId}`;
  }

  subscribe(ws, topic) {
    if (!topic || !ws) return;
    if (!this.subscribers.has(topic)) this.subscribers.set(topic, new Set());
    this.subscribers.get(topic).add(ws);

    // If topic matches device metrics, ensure a timer exists
    const m = topic.match(/^metrics:device:(.+)$/);
    if (m) {
      const deviceId = m[1];
      if (!this.timers.has(deviceId)) {
        const id = setInterval(() => this.flushDevice(deviceId), this.flushIntervalMs);
        this.timers.set(deviceId, id);
      }
    }
  }

  unsubscribe(ws, topic) {
    if (!topic || !ws) return;
    const set = this.subscribers.get(topic);
    if (set) {
      set.delete(ws);
      if (set.size === 0) this.subscribers.delete(topic);
    }

    const m = topic.match(/^metrics:device:(.+)$/);
    if (m) {
      const deviceId = m[1];
      // If no more subscribers for this device, clear timer
      const deviceTopic = this._topicForDevice(deviceId);
      const s = this.subscribers.get(deviceTopic);
      if (!s || s.size === 0) {
        const t = this.timers.get(deviceId);
        if (t) {
          clearInterval(t);
          this.timers.delete(deviceId);
        }
      }
    }
  }

  unsubscribeAll(ws) {
    if (!ws) return;
    for (const [topic, set] of this.subscribers) {
      if (set.has(ws)) {
        set.delete(ws);
        if (set.size === 0) this.subscribers.delete(topic);
      }
    }
    // Clean timers for devices with no subscribers
    for (const [deviceId, timerId] of this.timers) {
      const topic = this._topicForDevice(deviceId);
      const s = this.subscribers.get(topic);
      if (!s || s.size === 0) {
        clearInterval(timerId);
        this.timers.delete(deviceId);
      }
    }
  }

  flushDevice(deviceId) {
    try {
      const topic = this._topicForDevice(deviceId);
      const subs = this.subscribers.get(topic);
      if (!subs || subs.size === 0) return;
      const data = this.deviceData.get(String(deviceId)) || {};

      // Build digest: keep only numeric CPU, memory and network fields
      const digest = {
        deviceId: String(deviceId),
        cpu: typeof data.cpu === 'number' ? data.cpu : null,
        memory: typeof data.memory === 'number' ? data.memory : null,
        networkBytesSent: typeof data.networkBytesSent === 'number' ? data.networkBytesSent : (typeof data.networkSent === 'number' ? data.networkSent : null),
        networkBytesReceived: typeof data.networkBytesReceived === 'number' ? data.networkBytesReceived : (typeof data.networkRecv === 'number' ? data.networkRecv : null),
        ts: data.ts || Date.now()
      };

      const message = JSON.stringify({ topic, type: 'metrics:update', payload: digest });
      for (const ws of subs) {
        try {
          if (ws && ws.readyState === ws.OPEN) ws.send(message);
        } catch (e) {}
      }
    } catch (e) {}
  }
}

module.exports = new MetricsThrottler();
