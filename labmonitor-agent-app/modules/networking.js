/**
 * HTTP Client & Backend Discovery Module
 *
 * Provides axios-based HTTP helpers, backend auto-discovery, enrollment,
 * and agent-config fetching. Centralises all HTTP communication with
 * the LabMonitor backend.
 *
 * Usage:
 *   const networking = require('./modules/networking');
 *   networking.init(ctx);
 *   const client = networking.createAxiosClient(baseUrl, allowInsecure);
 *   const url = await networking.autoDiscoverBackend();
 */

'use strict';

const os = require('os');
const https = require('https');
const axios = require('axios');

const net = require('net');

// --- Module state ---
let _store = null;
let _log = console.log;
let _CONFIG = {};
let _tokenManager = null;

// Preferred LAN IP: once the agent successfully connects to the backend,
// we record which local IP was used. All subsequent HTTP/WS connections
// bind to this IP so that even if a student adds a WiFi/hotspot network,
// traffic stays on the original LAN.
let _preferredLanIp = null;

// Mutable references to shared globals (set via setters)
let _getDeviceId = () => null;
let _getDeviceToken = () => null;
let _getBackendUrl = () => null;

/**
 * Initialise the module.
 * @param {Object} ctx  - AgentContext
 * @param {Object} opts - Extra options
 * @param {Object} opts.CONFIG - Runtime CONFIG object
 * @param {Object} opts.tokenManager - tokenManager module reference
 * @param {Function} opts.getDeviceId
 * @param {Function} opts.getDeviceToken
 * @param {Function} opts.getBackendUrl
 */
function init(ctx, opts = {}) {
  if (ctx) {
    _store = ctx.store || null;
    if (typeof ctx.logToFile === 'function') _log = ctx.logToFile;
  }
  if (opts.CONFIG) _CONFIG = opts.CONFIG;
  if (opts.tokenManager) _tokenManager = opts.tokenManager;
  if (opts.getDeviceId) _getDeviceId = opts.getDeviceId;
  if (opts.getDeviceToken) _getDeviceToken = opts.getDeviceToken;
  if (opts.getBackendUrl) _getBackendUrl = opts.getBackendUrl;
}

/**
 * Normalise a URL (add scheme, strip trailing slash).
 */
function normalizeUrl(url) {
  if (!url) return '';
  let u = url.trim();
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  if (u.endsWith('/')) u = u.slice(0, -1);
  return u;
}

/**
 * Create a pre-configured axios instance.
 * When FORCE_LAN_ONLY is enabled and a wired ethernet interface is available,
 * binds outgoing requests to the LAN IP via localAddress.
 * @param {string} baseUrl
 * @param {boolean} [allowInsecure=false]
 * @returns {import('axios').AxiosInstance}
 */
function createAxiosClient(baseUrl, allowInsecure = false) {
  const httpsAgent =
    allowInsecure && baseUrl.startsWith('https://')
      ? new https.Agent({ rejectUnauthorized: false })
      : undefined;

  // LAN binding: when FORCE_LAN_ONLY is active, bind outgoing HTTP requests
  // to the preferred LAN IP so traffic stays on the wired/original interface
  // even if a student connects WiFi or a personal hotspot.
  // Skip LAN binding for localhost/127.0.0.1 targets (always reachable).
  let httpAgent = undefined;
  const isLocalTarget = /^https?:\/\/(localhost|127\.0\.0\.1|::1)(:|\/|$)/i.test(baseUrl);
  if (_CONFIG.forceLanOnly && !isLocalTarget) {
    const lanIp = _resolveBindAddress();
    if (lanIp) {
      const http = require('http');
      httpAgent = new http.Agent({ localAddress: lanIp });
      if (httpsAgent) httpsAgent.options.localAddress = lanIp;
    }
  }

  const instance = axios.create({
    baseURL: baseUrl,
    timeout: _CONFIG.requestTimeout || 15000,
    httpAgent,
    httpsAgent,
    headers: { 'Content-Type': 'application/json' },
  });

  // Workaround for axios v1.x: setting instance.defaults.headers['x-device-token']
  // adds a plain JS property that AxiosHeaders' internal merge doesn't include in
  // outgoing requests. This interceptor reads that property and sets it properly
  // on each request's config headers so the backend always receives it.
  instance.interceptors.request.use((config) => {
    const dt = instance.defaults.headers['x-device-token'];
    if (dt) {
      if (config.headers && typeof config.headers.set === 'function') {
        config.headers.set('x-device-token', dt);
      } else {
        config.headers = config.headers || {};
        config.headers['x-device-token'] = dt;
      }
    }
    return config;
  });

  return instance;
}

/**
 * Resolve the local IP to bind outgoing connections to.
 * Priority: 1) Preferred LAN IP (set after successful connection)
 *           2) Ethernet interface detection (fallback)
 * Skips APIPA (169.254.x.x) addresses.
 * @returns {string|null}
 */
function _resolveBindAddress() {
  // 1. Use the preferred LAN IP if it's still valid on a local interface
  if (_preferredLanIp) {
    if (_isLocalIpStillValid(_preferredLanIp)) return _preferredLanIp;
    // Preferred IP disappeared (cable unplugged?) — clear it
    _log('[LAN] Preferred LAN IP ' + _preferredLanIp + ' no longer available — falling back to detection');
    _preferredLanIp = null;
  }

  // 2. Scan for wired ethernet interfaces
  try {
    const nets = os.networkInterfaces();
    for (const [name, addrs] of Object.entries(nets)) {
      const nl = (name || '').toLowerCase();
      const isEthernet = nl.includes('ethernet') || nl.includes('local area') || nl.match(/^eth\d/) || nl.match(/^en[1-9]/) || nl.includes('enp') || nl.includes('eno');
      if (isEthernet) {
        for (const addr of addrs) {
          if (addr.family === 'IPv4' && !addr.internal && !addr.address.startsWith('169.254.')) {
            return addr.address;
          }
        }
      }
    }
  } catch (_) {}
  return null;
}

/**
 * Check if a local IP address is still assigned to any interface.
 */
function _isLocalIpStillValid(ip) {
  try {
    const nets = os.networkInterfaces();
    for (const addrs of Object.values(nets)) {
      for (const addr of addrs) {
        if (addr.address === ip) return true;
      }
    }
  } catch (_) {}
  return false;
}

/**
 * Discover which local IP the OS uses to reach a given remote host.
 * Does a quick TCP connect and reads socket.localAddress.
 * @param {string} host - remote hostname or IP
 * @param {number} port - remote port
 * @returns {Promise<string|null>} local IP address or null
 */
function discoverLocalAddress(host, port) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port, timeout: 3000 }, () => {
      const addr = sock.localAddress;
      sock.destroy();
      resolve(addr && !addr.startsWith('169.254.') ? addr : null);
    });
    sock.on('error', () => { sock.destroy(); resolve(null); });
    sock.on('timeout', () => { sock.destroy(); resolve(null); });
  });
}

/**
 * Set the preferred LAN IP for all future HTTP/WS connections.
 * Called after a successful backend connection to lock traffic to that interface.
 * @param {string|null} ip
 */
function setPreferredLanIp(ip) {
  if (ip && ip !== '127.0.0.1' && !ip.startsWith('169.254.')) {
    _preferredLanIp = ip;
    _log('[LAN] Locked to preferred LAN IP: ' + ip);
  } else {
    _preferredLanIp = null;
  }
}

/** @returns {string|null} */
function getPreferredLanIp() {
  return _preferredLanIp;
}

/**
 * Test whether a URL responds as a LabMonitor backend.
 */
async function testBackendUrl(url) {
  if (!url) return false;
  try {
    const allowInsecureTLS = _store ? _store.get('allowInsecureTLS', false) : false;
    const client = createAxiosClient(url, allowInsecureTLS);
    const res = await client.get('/api/health');
    return res && (res.status === 200 || res.status === 204 || res.status === 201);
  } catch (_err) {
    return false;
  }
}

/**
 * Discover the backend by probing a list of likely addresses.
 * @returns {Promise<string|null>} Discovered URL or null
 */
async function autoDiscoverBackend() {
  _log('🔎 Starting backend auto-discovery');
  const tried = new Set();
  const candidates = [];

  const saved = _store && _store.get('backendUrl');
  if (saved) candidates.push(normalizeUrl(saved));
  if (process.env.BACKEND_URL) candidates.push(normalizeUrl(process.env.BACKEND_URL));

  // CROSS-SUBNET: Include previously cached server IPs as high-priority candidates.
  // These were stored after a successful connection, so they are known-good addresses
  // that may be on a different subnet than the agent.
  try {
    const knownIps = (_store && _store.get('knownServerIps')) || [];
    for (const ip of knownIps) {
      candidates.push(`http://${ip}:4000`);
      candidates.push(`http://${ip}:5001`);
    }
  } catch (_) {}

  candidates.push('http://127.0.0.1:4000', 'http://localhost:4000');
  // Also probe port 5001 in case backend was started with legacy PM2 config
  candidates.push('http://127.0.0.1:5001', 'http://localhost:5001');

  // LAN addresses — probe common gateway/server IPs on the agent's own subnet(s)
  // AND common cross-subnet patterns (e.g., 10.0.1.x from 10.0.2.x agent)
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
        const parts = net.address.split('.');
        if (parts.length === 4) {
          const base = parts.slice(0, 3).join('.');
          // Probe both port 4000 (default) and 5001 (legacy PM2) for each address
          candidates.push(
            `http://${base}.1:4000`,
            `http://${base}.1:5001`,
            `http://${base}.254:4000`,
            `http://${base}.254:5001`,
            `http://${base}.100:4000`,
            `http://${base}.100:5001`,
            `http://${base}.10:4000`,
            `http://${base}.10:5001`,
            `http://${net.address}:4000`,
            `http://${net.address}:5001`,
          );
          
          // CROSS-SUBNET: If agent is on e.g. 10.0.2.x or 192.168.2.x, also probe
          // adjacent subnets (x.x.1.y, x.x.0.y) where servers commonly reside
          const thirdOctet = parseInt(parts[2], 10);
          if (thirdOctet > 0) {
            const adjBase = `${parts[0]}.${parts[1]}.0`;
            candidates.push(`http://${adjBase}.1:4000`, `http://${adjBase}.1:5001`);
            const adjBase1 = `${parts[0]}.${parts[1]}.1`;
            candidates.push(`http://${adjBase1}.1:4000`, `http://${adjBase1}.1:5001`);
            candidates.push(`http://${adjBase1}.100:4000`, `http://${adjBase1}.254:4000`);
          }
          if (thirdOctet !== 1 && thirdOctet > 0) {
            // Also probe subnet .1 where servers typically live
            const svrBase = `${parts[0]}.${parts[1]}.1`;
            candidates.push(`http://${svrBase}.1:4000`, `http://${svrBase}.10:4000`, `http://${svrBase}.100:4000`);
          }
        }
      }
    }
  }

  const uniq = [];
  for (const c of candidates) {
    const n = normalizeUrl(c);
    if (!n || tried.has(n)) continue;
    tried.add(n);
    uniq.push(n);
    if (uniq.length >= 40) break; // Support more candidates for cross-subnet scanning
  }

  // Probe all candidates in parallel with an overall timeout (30s).
  // The first successful hit wins; remaining probes are abandoned.
  const OVERALL_TIMEOUT_MS = 30000;
  try {
    const controller = { done: false };
    const probes = uniq.map(c => (async () => {
      try {
        if (controller.done) return null;
        _log(`🔎 Testing candidate backend: ${c}`);
        if (await testBackendUrl(c)) {
          controller.done = true;
          return c;
        }
      } catch (err) {
        _log(`Candidate ${c} failed: ${err && err.message ? err.message : String(err)}`);
      }
      return null;
    })());

    const timeoutPromise = new Promise(resolve =>
      setTimeout(() => resolve('__timeout__'), OVERALL_TIMEOUT_MS)
    );

    // Wait for first non-null result or all to complete
    const raceResult = await Promise.race([
      Promise.all(probes).then(results => results.find(r => r) || null),
      timeoutPromise
    ]);

    if (raceResult && raceResult !== '__timeout__') {
      _log(`✅ Discovered backend at ${raceResult}`);
      // Persist discovered URL for faster startup next time
      if (_store && typeof _store.set === 'function') {
        try { _store.set('backendUrl', raceResult); } catch (e) {}
        // Cache the server IP for cross-subnet discovery on next boot
        try {
          const discoveredHost = new URL(raceResult).hostname;
          if (discoveredHost && discoveredHost !== 'localhost' && discoveredHost !== '127.0.0.1') {
            const known = _store.get('knownServerIps') || [];
            if (!known.includes(discoveredHost)) {
              known.unshift(discoveredHost); // Most recent first
              _store.set('knownServerIps', known.slice(0, 10)); // Keep last 10
            }
          }
        } catch (_) {}
        // Also fetch and cache all server IPs from the /api/health endpoint
        // so cross-subnet agents can try alternate addresses
        try {
          const allowInsecureTLS = _store ? _store.get('allowInsecureTLS', false) : false;
          const client = createAxiosClient(raceResult, allowInsecureTLS);
          const healthResp = await client.get('/api/health', { timeout: 5000 });
          if (healthResp && healthResp.data && Array.isArray(healthResp.data.serverIps)) {
            const knownIps = _store.get('knownServerIps') || [];
            for (const ip of healthResp.data.serverIps) {
              if (ip && !knownIps.includes(ip) && ip !== '127.0.0.1') {
                knownIps.push(ip);
              }
            }
            _store.set('knownServerIps', knownIps.slice(0, 10));
            _log(`📋 Cached ${knownIps.length} server IPs for cross-subnet: ${knownIps.join(', ')}`);
          }
        } catch (_) { /* health endpoint may not expose serverIps yet */ }
      }
      return raceResult;
    }
  } catch (err) {
    _log(`Auto-discovery error: ${err && err.message ? err.message : String(err)}`);
  }

  _log('❌ Auto-discovery failed to find a backend');
  return null;
}

/**
 * Enroll this device with the backend.
 * @param {string} name - Device name
 * @returns {Promise<{ deviceId: string }>}
 */
async function performEnrollment(name) {
  const configured =
    (_store && _store.get('backendUrl')) || process.env.BACKEND_URL || null;
  const url = configured || (await autoDiscoverBackend());
  if (!url) throw new Error('No backend configured or discovered');

  const allowInsecureTLS = _store ? _store.get('allowInsecureTLS', false) : false;
  const client = createAxiosClient(url, allowInsecureTLS);
  const res = await client.post('/api/devices/enroll', { name, ip: '' });
  if (res && res.data && res.data.token && res.data.deviceId) {
    _store && _store.set('deviceId', res.data.deviceId);
    try {
      if (_tokenManager) await _tokenManager.saveToken(res.data.token);
    } catch (e) {
      try { _store && _store.set('deviceToken', res.data.token); } catch (_) {}
    }
    _log('✅ Enrollment successful: ' + res.data.deviceId);
    return { deviceId: res.data.deviceId };
  }
  throw new Error('Invalid enroll response');
}

/**
 * Fetch and apply agent-specific configuration from the server.
 * @param {Object} agentConfig - Mutable agentConfig object to update
 * @param {Object} callbacks - Optional lifecycle callbacks
 * @param {Function} callbacks.onConfigApplied - Called with new config
 * @returns {Promise<Object|null>}
 */
async function fetchAndApplyAgentConfig(agentConfig, callbacks = {}) {
  try {
    const allowInsecureTLS = _store ? _store.get('allowInsecureTLS', false) : false;
    const base = _getBackendUrl() || (_store && _store.get('backendUrl'));
    if (!base) return null;
    const client = createAxiosClient(base, allowInsecureTLS);

    const token = _getDeviceToken() || (_tokenManager && (await _tokenManager.getToken()));
    if (token) client.defaults.headers['x-device-token'] = token;

    const resp = await client.get('/api/agents/self/config', { timeout: 5000 });
    if (!resp || !resp.data || !resp.data.success || !resp.data.config) return null;

    const cfg = resp.data.config || {};
    if (cfg.heartbeatInterval && cfg.heartbeatInterval < 1000) cfg.heartbeatInterval *= 1000;
    if (cfg.commandPollInterval && cfg.commandPollInterval < 1000) cfg.commandPollInterval *= 1000;
    Object.assign(agentConfig, cfg);

    if (callbacks.onConfigApplied) callbacks.onConfigApplied(cfg);
    return cfg;
  } catch (err) {
    console.warn('fetchAndApplyAgentConfig failed:', err && err.message ? err.message : err);
    return null;
  }
}

/**
 * Report an agent lifecycle event to the backend (best-effort).
 */
async function reportAgentEvent(eventName, details = {}) {
  try {
    const allowInsecureTLS = _store ? _store.get('allowInsecureTLS', false) : false;
    const base = _getBackendUrl() || (_store && _store.get('backendUrl')) || 'http://127.0.0.1:4000';
    const client = createAxiosClient(base, allowInsecureTLS);
    const payload = {
      agentEvent: eventName,
      agentDetails: details,
      timestamp: new Date().toISOString(),
    };
    const token = _getDeviceToken() || (_store && _store.get('deviceToken'));
    if (token) client.defaults.headers['x-device-token'] = token;
    const id = _getDeviceId() || (_store && _store.get('deviceId'));
    if (!id) return false;
    await client.post(`/api/devices/${id}/status`, payload).catch(() => {});
    return true;
  } catch (e) {
    try {
      _log('Failed to report agent event: ' + (e && e.message ? e.message : String(e)));
    } catch (_) {}
    return false;
  }
}

/**
 * Listen for UDP LAN discovery broadcasts from the backend server.
 * When a broadcast is received, auto-configure the backendUrl in the store
 * and optionally call onDiscovered(url) so the caller can reconnect.
 *
 * @param {Function} [onDiscovered] - Called with the discovered URL string
 * @returns {Function} stop - Call to stop listening
 */
function startUdpDiscoveryListener(onDiscovered) {
  const dgram = require('dgram');
  const DISCOVERY_PORT = 41234;
  let sock = null;

  try {
    sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    sock.on('error', (err) => {
      _log('UDP discovery listener error: ' + (err && err.message ? err.message : String(err)));
      try { sock.close(); } catch (_) {}
    });

    sock.on('message', (msg) => {
      try {
        const data = JSON.parse(msg.toString('utf8'));
        if (data && data.type === 'labmonitor-server' && data.url) {
          const url = normalizeUrl(data.url);
          if (!url) return;

          // Only update if url differs from current stored value
          const stored = _store && _store.get('backendUrl');
          if (stored === url) return;

          _log(`[UDP Discovery] Discovered backend at ${url}`);
          if (_store && typeof _store.set === 'function') {
            _store.set('backendUrl', url);
            // Cache all reported IPs
            if (Array.isArray(data.ips)) {
              const known = (_store.get('knownServerIps') || []);
              for (const ip of data.ips) {
                if (ip && !known.includes(ip) && ip !== '127.0.0.1') known.unshift(ip);
              }
              _store.set('knownServerIps', known.slice(0, 10));
            }
          }
          if (typeof onDiscovered === 'function') {
            try { onDiscovered(url); } catch (_) {}
          }
        }
      } catch (_) {}
    });

    sock.bind(DISCOVERY_PORT, () => {
      try { sock.setBroadcast(true); } catch (_) {}
      _log(`[UDP Discovery] Listening for server broadcasts on UDP port ${DISCOVERY_PORT}`);
    });
  } catch (err) {
    _log('Could not start UDP discovery listener: ' + (err && err.message ? err.message : String(err)));
  }

  return function stop() {
    if (sock) { try { sock.close(); } catch (_) {} sock = null; }
  };
}

module.exports = {
  init,
  createAxiosClient,
  testBackendUrl,
  autoDiscoverBackend,
  startUdpDiscoveryListener,
  performEnrollment,
  fetchAndApplyAgentConfig,
  reportAgentEvent,
  normalizeUrl,
  discoverLocalAddress,
  setPreferredLanIp,
  getPreferredLanIp,
};
