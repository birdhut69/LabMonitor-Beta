const { EventEmitter } = require('events');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Small helper: safe JSON parse
function safeJsonParse(s) {
  try { return JSON.parse(s); } catch (e) { return null; }
}

// Atomic write helper (best-effort)
function atomicWriteFile(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, data, { encoding: 'utf8' });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) {}
  }
}

class SocketService extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.url = opts.url; // base ws(s) URL, e.g. wss://host/ws
    this.deviceId = opts.deviceId;
    if (!this.url) throw new Error('SocketService requires `url`');
    if (!this.deviceId) throw new Error('SocketService requires `deviceId`');

    // token provider: async function () => token string
    this.getToken = opts.getToken || (async () => opts.token || process.env.DEVICE_TOKEN || null);

    // Reconnect strategy
    this.reconnectBaseMs = opts.reconnectBaseMs || 1000; // 1s
    this.reconnectMaxMs = opts.reconnectMaxMs || 30000; // 30s
    this.reconnectFactor = opts.reconnectFactor || 1.8;
    this.reconnectAttempts = 0;
    this.connected = false;

    // Heartbeat — 15s default to survive inter-VLAN router idle timeouts
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs || 15000;
    this._heartbeatTimer = null;
    this._lastPong = 0;

    // Outgoing queue (persisted)
    const defaultDir = path.join(os.tmpdir(), 'labmonitor-agent');
    try { if (!fs.existsSync(defaultDir)) fs.mkdirSync(defaultDir, { recursive: true }); } catch (e) {}
    this.queueFile = opts.queueFile || path.join(defaultDir, `outbox_${this.deviceId}.json`);
    this.maxQueue = opts.maxQueue || 10000; // cap messages in queue
    this._queue = this._loadQueue();
    this._writingQueue = false;
    this._flushing = false;  // guard against concurrent flushQueue calls

    // Track SIGKILL fallback timers for cleanup
    this._killTimers = [];

    // Child process tracking for cleanup
    this._children = new Set();

    // LAN binding: when set, WebSocket connections bind to this local address
    // so traffic stays on the wired LAN even if WiFi/hotspot is also connected.
    this._localAddress = opts.localAddress || null;

    // WS instance reference
    this.ws = null;
    this._closing = false;
  }

  _loadQueue() {
    try {
      if (fs.existsSync(this.queueFile)) {
        const raw = fs.readFileSync(this.queueFile, 'utf8');
        const parsed = safeJsonParse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {}
    return [];
  }

  _persistQueue() {
    if (this._writingQueue) return;
    this._writingQueue = true;
    try {
      atomicWriteFile(this.queueFile, JSON.stringify(this._queue || []));
    } catch (e) {}
    this._writingQueue = false;
  }

  async connect() {
    if (this._closing) return;
    // Cancel any pending reconnect timer to prevent duplicate connections
    if (this._reconnectTimeout) { clearTimeout(this._reconnectTimeout); this._reconnectTimeout = null; }
    // If already connected, skip
    if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) return;
    // If a connection attempt is in progress, skip
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) return;
    // Clean up any stale ws reference
    if (this.ws) {
      try { this.ws.terminate(); } catch (e) {}
      this._cleanupWs();
    }
    this._closing = false;
    try {
      const token = await this.getToken();
      if (!token) throw new Error('No token available from getToken()');

      // Build URL with deviceId and token as query params (server expects these)
      const url = new URL(this.url);
      // Ensure the path is /ws — backend wsUpgradeRouter rejects any other path
      if (!url.pathname || url.pathname === '/' || url.pathname === '') {
        url.pathname = '/ws';
      } else if (!url.pathname.endsWith('/ws')) {
        url.pathname = url.pathname.replace(/\/+$/, '') + '/ws';
      }
      url.searchParams.set('deviceId', String(this.deviceId));
      url.searchParams.set('token', token);

      this._connectWithUrl(String(url));
    } catch (err) {
      this._scheduleReconnect(err);
    }
  }

  _connectWithUrl(fullUrl) {
    this.emit('debug', `connecting ${fullUrl}`);
    const wsOpts = { handshakeTimeout: 5000, maxPayload: 5 * 1024 * 1024 };
    // LAN binding: force WebSocket to use the preferred LAN interface
    if (this._localAddress) {
      const http = require('http');
      const https = require('https');
      const isSecure = fullUrl.startsWith('wss://');
      const Agent = isSecure ? https.Agent : http.Agent;
      wsOpts.agent = new Agent({ localAddress: this._localAddress });
      this.emit('debug', `LAN binding WS to ${this._localAddress}`);
    }
    this.ws = new WebSocket(fullUrl, wsOpts);

    this.ws.on('open', () => {
      this.reconnectAttempts = 0;
      this.connected = true;
      this.emit('connect');
      this._startHeartbeat();
      this._flushQueue().catch(() => {});
    });

    this.ws.on('message', (msg) => this._handleRawMessage(msg));

    this.ws.on('pong', () => {
      this._lastPong = Date.now();
    });

    this.ws.on('close', (code, reason) => {
      this.emit('disconnect', { code, reason: reason && reason.toString ? reason.toString() : reason });
      this._cleanupWs();
      if (!this._closing) this._scheduleReconnect(new Error(`closed ${code}`));
    });

    this.ws.on('error', (err) => {
      this.emit('error', err);
      // WS 'error' is often followed by 'close', let close handle reconnect
    });
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this._lastPong = Date.now();
    this._heartbeatTimer = setInterval(() => {
      try {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        // If we haven't seen a pong recently, assume broken
        const now = Date.now();
        if (this._lastPong && now - this._lastPong > this.heartbeatIntervalMs * 2) {
          this.emit('warn', 'heartbeat missed, force-closing socket');
          try { this.ws.terminate(); } catch (e) {}
          return;
        }
        this.ws.ping();
      } catch (e) {}
    }, Math.max(10000, this.heartbeatIntervalMs));
  }

  _stopHeartbeat() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
  }

  _handleRawMessage(raw) {
    let msg = raw;
    if (Buffer.isBuffer(raw)) msg = raw.toString('utf8');
    const data = safeJsonParse(msg);
    if (!data || typeof data !== 'object') {
      this.emit('invalid', raw);
      return;
    }

    // Basic validation of message shape
    if (!data.type) {
      this.emit('invalid', data);
      return;
    }

    // Special-case 'command' delivery from server to agent
    if (data.type === 'command') {
      // Stronger validation for commands
      const valid = validateCommandPayload(data);
      if (!valid.valid) {
        this.emit('invalid_command', { reason: valid.reason, data });
        return;
      }
      // Emit 'command' for app to handle; listener should call reportCommandResult()
      try { this.emit('command', data); } catch (e) { this.emit('error', e); }
      return;
    }

    // Forward other messages to listeners
    this.emit('message', data);
  }

  async send(type, payload = {}) {
    // Normalize message envelope
    const envelope = { type, ...payload };

    // Validate basic shape
    if (typeof envelope.type !== 'string') throw new Error('type must be a string');

    if (this._canSendNow()) {
      try {
        this.ws.send(JSON.stringify(envelope));
        return true;
      } catch (err) {
        // Fallback to queue
        this._enqueue(envelope);
        return false;
      }
    }

    this._enqueue(envelope);
    return false;
  }

  _canSendNow() {
    return this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  _enqueue(item) {
    if (!item) return;
    if (this._queue.length >= this.maxQueue) {
      // drop oldest to make room (avoid unbounded growth)
      this._queue.shift();
    }
    this._queue.push({ ts: Date.now(), payload: item });
    this._persistQueue();
    this.emit('queue_length', this._queue.length);
  }

  async _flushQueue() {
    if (!this._canSendNow()) return;
    if (!this._queue || this._queue.length === 0) return;
    // Prevent concurrent flush calls from racing each other
    if (this._flushing) return;
    this._flushing = true;

    // Discard stale messages older than 5 minutes before flushing
    const STALE_TTL_MS = 5 * 60 * 1000;
    const now = Date.now();
    this._queue = this._queue.filter(item => !item.ts || (now - item.ts) < STALE_TTL_MS);
    if (this._queue.length === 0) { this._persistQueue(); this._flushing = false; return; }

    // Send in batches to avoid saturating socket or server
    const BATCH = 50;
    while (this._queue.length > 0 && this._canSendNow()) {
      const batch = this._queue.splice(0, BATCH);
      try {
        // send as discrete messages to conform with server expectations
        for (const item of batch) {
          try { this.ws.send(JSON.stringify(item.payload)); } catch (e) { throw e; }
        }
      } catch (err) {
        // Prepend batch back into queue (preserve order)
        this._queue = batch.concat(this._queue);
        break;
      }
      // Persist after successful batch send
      this._persistQueue();
      // Small pause between batches
      await new Promise(r => setTimeout(r, 25));
    }
    this._flushing = false;
    this.emit('queue_length', this._queue.length);
  }

  _scheduleReconnect(err) {
    if (this._closing) return;
    this.reconnectAttempts += 1;
    // Never stop reconnecting — agent must always try to reach backend
    const base = this.reconnectBaseMs * Math.pow(this.reconnectFactor, Math.min(this.reconnectAttempts - 1, 10));
    // Full-range jitter (0-100% of base) prevents thundering herd when 50+ agents reconnect
    const jitter = Math.random() * base;
    const wait = Math.min(this.reconnectMaxMs, Math.floor(base + jitter));
    this.emit('reconnect_scheduled', { attempt: this.reconnectAttempts, wait, err: err && err.message ? err.message : err });
    this._reconnectTimeout = setTimeout(() => {
      if (this._closing) return;
      this.connect().catch(() => {});
    }, wait);
  }

  /**
   * Force an immediate reconnect (e.g. on network change).
   * Cancels any pending backoff timer and resets attempts.
   */
  forceReconnect() {
    if (this._closing) return;
    // Clear any pending reconnect timer
    if (this._reconnectTimeout) { clearTimeout(this._reconnectTimeout); this._reconnectTimeout = null; }
    // Tear down current ws if any
    if (this.ws) {
      try { this.ws.terminate(); } catch (e) {}
      this._cleanupWs();
    }
    // Reset attempts so we start with a fast first reconnect
    this.reconnectAttempts = 0;
    this.connect().catch(() => {});
  }

  /**
   * Update the backend URL at runtime (e.g. when admin changes server IP).
   * After calling setUrl(), call forceReconnect() to connect to the new server.
   * @param {string} newUrl - new ws:// or wss:// base URL
   */
  setUrl(newUrl) {
    if (!newUrl || typeof newUrl !== 'string') return;
    this.url = newUrl;
    this.emit('debug', `URL updated to ${newUrl}`);
  }

  /**
   * Set the local address to bind WebSocket connections to.
   * Used by FORCE_LAN_ONLY to keep WS traffic on the wired LAN interface.
   * @param {string|null} ip
   */
  setLocalAddress(ip) {
    this._localAddress = ip || null;
    if (ip) this.emit('debug', `LAN bind address set to ${ip}`);
  }

  // Reports command result back to server (guaranteed queued if offline)
  // Status lifecycle: 'received' -> 'executing' -> 'completed' | 'failed'
  async reportCommandResult({ id, status = 'completed', result = null, error = null }) {
    if (!id) throw new Error('reportCommandResult requires `id`');
    return this.send('command_result', { id, status, result, error, timestamp: Date.now() });
  }

  // Report command received (acknowledgment)
  async reportCommandReceived(commandId) {
    if (!commandId) throw new Error('reportCommandReceived requires commandId');
    return this.send('command_result', { 
      id: commandId, 
      status: 'received', 
      result: null, 
      error: null,
      timestamp: Date.now() 
    });
  }

  // Report command is now executing
  async reportCommandExecuting(commandId) {
    if (!commandId) throw new Error('reportCommandExecuting requires commandId');
    return this.send('command_result', { 
      id: commandId, 
      status: 'executing', 
      result: null, 
      error: null,
      timestamp: Date.now() 
    });
  }

  // Report command completed successfully
  async reportCommandCompleted(commandId, result = null) {
    if (!commandId) throw new Error('reportCommandCompleted requires commandId');
    return this.send('command_result', { 
      id: commandId, 
      status: 'completed', 
      result, 
      error: null,
      timestamp: Date.now() 
    });
  }

  // Report command failed with error
  async reportCommandFailed(commandId, errorMessage) {
    if (!commandId) throw new Error('reportCommandFailed requires commandId');
    return this.send('command_result', { 
      id: commandId, 
      status: 'failed', 
      result: null, 
      error: errorMessage,
      timestamp: Date.now() 
    });
  }

  // Convenience: send logs (they will be queued while offline)
  async sendLog(level, message, meta = {}) {
    const payload = { level, message, meta, timestamp: Date.now() };
    return this.send('log', payload);
  }

  // Send error log to backend for remote debugging
  async sendErrorLog(errorMessage, context = {}) {
    return this.sendLog('error', errorMessage, {
      ...context,
      stack: new Error().stack,
      deviceId: this.deviceId
    });
  }

  // Send warning log to backend
  async sendWarningLog(message, context = {}) {
    return this.sendLog('warn', message, {
      ...context,
      deviceId: this.deviceId
    });
  }

  // Send info log to backend
  async sendInfoLog(message, context = {}) {
    return this.sendLog('info', message, {
      ...context,
      deviceId: this.deviceId
    });
  }

  registerChild(childProc) {
    try {
      if (childProc && typeof childProc.kill === 'function') {
        this._children.add(childProc);
        const cleanup = () => { this._children.delete(childProc); };
        childProc.once('exit', cleanup);
        childProc.once('close', cleanup);
      }
    } catch (e) {}
  }

  async gracefulShutdown({ flushTimeout = 3000 } = {}) {
    this._closing = true;
    this._stopHeartbeat();
    // Try to flush queued messages quickly
    const flushPromise = this._flushQueue();
    const t = new Promise(res => setTimeout(res, flushTimeout));
    await Promise.race([flushPromise, t]).catch(() => {});

    // Close ws
    try {
      if (this.ws) {
        try { this.ws.close(1000, 'shutdown'); } catch (e) { try { this.ws.terminate(); } catch (e2) {} }
        this._cleanupWs();
      }
    } catch (e) {}

    // Kill registered child processes
    for (const child of Array.from(this._children)) {
      try {
        // Prefer graceful SIGTERM then SIGKILL fallback
        child.removeAllListeners('exit');
        child.kill('SIGTERM');
        const killTimer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch (e) {}
        }, 2000);
        killTimer.unref();  // Don't prevent process exit
        this._killTimers.push(killTimer);
      } catch (e) {}
    }
    this._children.clear();

    // Persist queue on shutdown
    this._persistQueue();
    this.emit('shutdown');
  }

  _cleanupWs() {
    this.connected = false;
    this._flushing = false;  // Reset flush guard on disconnect
    if (this.ws) {
      try { this.ws.removeAllListeners && this.ws.removeAllListeners(); } catch (e) {}
      this.ws = null;
    }
    this._stopHeartbeat();
    // Persist queue on disconnect so messages survive process crashes
    try { this._persistQueue(); } catch (e) {}
  }
}

module.exports = SocketService;

// --- Lightweight validators (avoid new deps; optional zod integration can be added later) ---
function validateCommandPayload(obj) {
  if (!obj || typeof obj !== 'object') return { valid: false, reason: 'not_object' };
  if (!obj.id || (typeof obj.id !== 'string' && typeof obj.id !== 'number')) return { valid: false, reason: 'missing_id' };
  if (!obj.command || typeof obj.command !== 'string') return { valid: false, reason: 'missing_command' };
  // args optional but if present must be object or null
  if ('args' in obj && obj.args !== null && typeof obj.args !== 'object') return { valid: false, reason: 'invalid_args' };
  // optional timestamp
  if ('ts' in obj && typeof obj.ts !== 'number') return { valid: false, reason: 'invalid_ts' };
  return { valid: true };
}
