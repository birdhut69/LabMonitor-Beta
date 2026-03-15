/**
 * Icywall LockStep — Health Monitor
 *
 * Periodically polls backend and SFU health endpoints.
 * Degrades service state when unhealthy, auto-recovers when back online.
 * Also checks MongoDB connectivity via the backend /api/health response.
 */

const http = require('http');
const EventEmitter = require('events');
const { createLogger } = require('./logger');

const log = createLogger('HealthMonitor');

const POLL_INTERVAL_MS = 10000;   // 10s normal polling
const FAST_POLL_MS = 5000;        // 5s when degraded (give backend time)
const REQUEST_TIMEOUT_MS = 5000;  // 5s HTTP timeout
const UNHEALTHY_THRESHOLD = 6;    // Miss 6 checks → degraded (30s at fast-poll)
const HEALTHY_THRESHOLD = 2;      // Pass 2 checks → running
const SFU_AUTO_RESTART_THRESHOLD = 18; // 18 consecutive fails (~90s) → auto-restart SFU
const SFU_AUTO_RESTART_COOLDOWN = 120000; // Min 2 min between auto-restarts
const BACKEND_AUTO_RESTART_THRESHOLD = 12; // 12 consecutive fails (~60s) → auto-restart backend
const BACKEND_AUTO_RESTART_COOLDOWN = 180000; // Min 3 min between backend auto-restarts

/**
 * Quick HTTP GET that resolves { ok: boolean, data?: object }
 */
function httpGet(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, data });
        } catch {
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, data: { raw: body } });
        }
      });
    });
    req.on('error', () => resolve({ ok: false }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false }); });
  });
}

class HealthMonitor extends EventEmitter {
  constructor(processManager) {
    super();
    this.pm = processManager;
    this._timer = null;
    this._checks = {};  // { serviceName: { fails: 0, passes: 0 } }
    this._lastHealth = {};
    this._lastSfuAutoRestart = 0; // Timestamp of last SFU auto-restart
    this._lastBackendAutoRestart = 0; // Timestamp of last backend auto-restart
  }

  start() {
    if (this._timer) return;
    log.info('Health monitor started');
    this._poll(); // immediate first check
  }

  stop() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    log.info('Health monitor stopped');
  }

  _scheduleNext() {
    const anyDegraded = Object.values(this._lastHealth).some(h => !h.healthy);
    const interval = anyDegraded ? FAST_POLL_MS : POLL_INTERVAL_MS;
    this._timer = setTimeout(() => this._poll(), interval);
  }

  async _poll() {
    try {
      const results = {};

      // Check backend — skip health checks during startup grace period
      const backendState = this.pm.backend.state;
      if (backendState === 'starting') {
        // During startup, report state but don't count as healthy or unhealthy
        results.backend = { healthy: false, state: 'starting', reason: 'service starting up' };
      } else if (backendState === 'running' || backendState === 'degraded') {
        const backendHealth = await this._checkService(
          'Backend',
          this.pm.backend,
          `http://127.0.0.1:${this.pm.backend.port}/api/health`
        );
        results.backend = backendHealth;

        // Auto-restart backend if degraded for too long
        const backendChecks = this._checks['Backend'];
        if (backendChecks && backendChecks.fails >= BACKEND_AUTO_RESTART_THRESHOLD) {
          const now = Date.now();
          if (now - this._lastBackendAutoRestart > BACKEND_AUTO_RESTART_COOLDOWN) {
            this._lastBackendAutoRestart = now;
            backendChecks.fails = 0;
            log.warn('[Backend] Auto-restarting after prolonged degradation');
            this.pm.backend.restart().catch(e => log.error('Backend auto-restart failed', { error: e.message }));
            results.backend = { healthy: false, state: 'recovering', reason: 'auto-restarting' };
          }
        }
      } else if (backendState === 'stopped' || backendState === 'crash') {
        // Backend is down — attempt auto-restart
        const now = Date.now();
        if (now - this._lastBackendAutoRestart > BACKEND_AUTO_RESTART_COOLDOWN) {
          this._lastBackendAutoRestart = now;
          log.warn(`[Backend] Auto-restarting from ${backendState} state`);
          this.pm.backend.restartCount = 0;
          this.pm.backend.start().catch(e => log.error('Backend auto-start failed', { error: e.message }));
          results.backend = { healthy: false, state: 'recovering', reason: 'auto-restarting from stopped' };
        } else {
          results.backend = { healthy: false, state: backendState, reason: 'not running (cooldown before retry)' };
        }
      } else {
        results.backend = { healthy: false, state: backendState, reason: 'not running' };
      }

      // Check SFU
      if (this.pm.sfu) {
        const sfuState = this.pm.sfu.state;
        if (sfuState === 'starting' || sfuState === 'recovering') {
          results.sfu = { healthy: false, state: sfuState, reason: 'service starting up' };
        } else if (sfuState === 'running' || sfuState === 'degraded') {
          const sfuHealth = await this._checkService(
            'SFU',
            this.pm.sfu,
            `http://127.0.0.1:${this.pm.sfu.port}/health`
          );
          results.sfu = sfuHealth;

          // Auto-restart SFU if degraded for too long
          const sfuChecks = this._checks['SFU'];
          if (sfuChecks && sfuChecks.fails >= SFU_AUTO_RESTART_THRESHOLD) {
            const now = Date.now();
            if (now - this._lastSfuAutoRestart > SFU_AUTO_RESTART_COOLDOWN) {
              this._lastSfuAutoRestart = now;
              sfuChecks.fails = 0;
              log.warn('[SFU] Auto-restarting after prolonged degradation');
              this.pm.sfu.restart().catch(e => log.error('SFU auto-restart failed', { error: e.message }));
              results.sfu = { healthy: false, state: 'recovering', reason: 'auto-restarting' };
            }
          }
        } else if (sfuState === 'stopped' || sfuState === 'crash') {
          // SFU is down — attempt auto-restart
          const now = Date.now();
          if (now - this._lastSfuAutoRestart > SFU_AUTO_RESTART_COOLDOWN) {
            this._lastSfuAutoRestart = now;
            log.warn(`[SFU] Auto-restarting from ${sfuState} state`);
            this.pm.sfu.restartCount = 0;
            this.pm.sfu.start().catch(e => log.error('SFU auto-start failed', { error: e.message }));
            results.sfu = { healthy: false, state: 'recovering', reason: 'auto-restarting from stopped' };
          } else {
            results.sfu = { healthy: false, state: sfuState, reason: 'not running (cooldown before retry)' };
          }
        } else {
          results.sfu = { healthy: false, state: sfuState, reason: 'not running' };
        }
      } else {
        // SFU not available (mediasoup-worker binary missing) — report permanently unavailable
        results.sfu = { healthy: false, state: 'unavailable', reason: 'mediasoup-worker not found — broadcast fallback mode' };
      }

      // Check MongoDB — derive from backend health response, or fallback to
      // MongoManager status (which knows about system/bundled mongo)
      const dbField = results.backend?.data?.database;
      const statusField = results.backend?.data?.status;
      if (dbField === 'connected' || statusField === 'ok') {
        results.mongo = { healthy: true, state: 'connected' };
      } else if (backendState === 'starting') {
        // While backend is still booting, don't report mongo as disconnected —
        // it just hasn't connected yet. Use a neutral 'connecting' state.
        results.mongo = { healthy: false, state: 'connecting' };
      } else if (this._lastHealth.mongo && this._lastHealth.mongo.healthy) {
        // Preserve last known good state during transient health check failures
        results.mongo = { ...this._lastHealth.mongo };
      } else {
        results.mongo = { healthy: false, state: dbField || 'disconnected' };
      }

      // Check Redis — optional service, TCP port check
      try {
        const net = require('net');
        const redisUp = await new Promise((resolve) => {
          const sock = new net.Socket();
          sock.setTimeout(2000);
          sock.once('connect', () => { sock.destroy(); resolve(true); });
          sock.once('error', () => { sock.destroy(); resolve(false); });
          sock.once('timeout', () => { sock.destroy(); resolve(false); });
          sock.connect(6379, '127.0.0.1');
        });
        results.redis = { healthy: redisUp, state: redisUp ? 'running' : 'stopped' };
      } catch {
        results.redis = { healthy: false, state: 'unknown' };
      }

      // Check Nginx — optional service, HTTP health endpoint
      try {
        const nginxHealth = await httpGet('http://127.0.0.1:8080/nginx-health', 2000);
        results.nginx = { healthy: nginxHealth.ok, state: nginxHealth.ok ? 'running' : 'stopped' };
      } catch {
        results.nginx = { healthy: false, state: 'stopped' };
      }

      this._lastHealth = results;
      this.emit('health', results);
    } catch (err) {
      log.error('Health poll error', { error: err.message });
    }

    this._scheduleNext();
  }

  async _checkService(name, service, url) {
    if (!this._checks[name]) this._checks[name] = { fails: 0, passes: 0 };
    const counter = this._checks[name];

    const { ok, data } = await httpGet(url);

    if (ok) {
      counter.fails = 0;
      counter.passes++;
      if (counter.passes >= HEALTHY_THRESHOLD && service.state === 'degraded') {
        service._setState('running');
        log.info(`[${name}] Recovered — back to running`);
      }
      return { healthy: true, state: service.state, data };
    } else {
      counter.passes = 0;
      counter.fails++;
      if (counter.fails >= UNHEALTHY_THRESHOLD && service.state === 'running') {
        service._setState('degraded');
        log.warn(`[${name}] Degraded — ${counter.fails} consecutive health check failures`);
      }
      return { healthy: false, state: service.state, reason: `health check failed (${counter.fails}x)` };
    }
  }

  getLastHealth() {
    return { ...this._lastHealth };
  }
}

module.exports = HealthMonitor;
