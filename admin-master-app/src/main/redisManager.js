/**
 * Icywall LockStep — Redis Manager
 *
 * Manages a bundled or system Redis instance for pub/sub and caching.
 * Follows the same pattern as MongoManager.
 *
 * Flow:
 *   1. Check if system Redis is already running (port 6379)
 *   2. If running → use it, set REDIS_URL in backend .env
 *   3. If not running → start bundled redis-server from resources/portable/
 *   4. Auto-restart on crash, graceful shutdown on app exit
 *
 * Redis is optional — the backend works without it in single-instance mode.
 * When available, it enables cross-process pub/sub, caching, and rate limiting.
 */

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const EventEmitter = require('events');
const { createLogger, captureChildLogs } = require('./logger');

const log = createLogger('RedisManager');

const DEFAULTS = {
  PORT: 6379,
  CONNECT_TIMEOUT_MS: 2000,
  STARTUP_DELAY_MS: 2000,
  MAX_RESTART_ATTEMPTS: 5,
  INITIAL_BACKOFF_MS: 2000,
  MAX_BACKOFF_MS: 30000,
};

/**
 * Check if something is listening on a TCP port.
 */
function isPortListening(port, host = '127.0.0.1', timeoutMs = DEFAULTS.CONNECT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('error', () => { sock.destroy(); resolve(false); });
    sock.once('timeout', () => { sock.destroy(); resolve(false); });
    sock.connect(port, host);
  });
}

/**
 * Find the redis-server executable.
 * Check: bundled portable → system PATH → common install locations.
 */
function findRedisServer() {
  const resourcesPath = process.resourcesPath || '';

  // 1. Bundled portable in resources/portable/
  if (process.platform === 'win32') {
    const bundled = path.join(resourcesPath, 'portable', 'redis-server.exe');
    if (fs.existsSync(bundled)) return { path: bundled, source: 'bundled' };
    const bundled2 = path.join(resourcesPath, 'redis-server.exe');
    if (fs.existsSync(bundled2)) return { path: bundled2, source: 'bundled' };
  } else {
    const bundled = path.join(resourcesPath, 'portable', 'redis-server');
    if (fs.existsSync(bundled)) return { path: bundled, source: 'bundled' };
  }

  // 2. System PATH
  if (process.platform === 'win32') {
    try {
      const systemRedis = execSync('where redis-server.exe', {
        encoding: 'utf-8', windowsHide: true, timeout: 3000, shell: true,
      }).trim().split(/\r?\n/)[0];
      if (systemRedis && fs.existsSync(systemRedis)) return { path: systemRedis, source: 'system' };
    } catch { /* not on PATH */ }
    // Check WSL redis
    try {
      execSync('wsl redis-server --version', { encoding: 'utf-8', windowsHide: true, timeout: 3000 });
      return { path: 'wsl', source: 'wsl' };
    } catch { /* no WSL redis */ }
  } else {
    try {
      const systemRedis = execSync('which redis-server', { encoding: 'utf-8', timeout: 3000 }).trim();
      if (systemRedis && fs.existsSync(systemRedis)) return { path: systemRedis, source: 'system' };
    } catch { /* not on PATH */ }
  }

  // 3. Common install locations (platform-aware)
  const commonPaths = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Redis\\redis-server.exe',
        'C:\\Redis\\redis-server.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Redis', 'redis-server.exe'),
      ]
    : process.platform === 'linux'
    ? [
        '/usr/bin/redis-server',
        '/usr/local/bin/redis-server',
      ]
    : [
        '/opt/homebrew/bin/redis-server',
        '/usr/local/bin/redis-server',
      ];
  for (const p of commonPaths) {
    if (p && fs.existsSync(p)) return { path: p, source: 'installed' };
  }

  return { path: null, source: null };
}

class RedisManager extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.port = opts.port || DEFAULTS.PORT;
    this.process = null;
    this.pid = null;
    this.state = 'stopped'; // stopped | starting | running | error | system | unavailable
    this.usingSystem = false;
    this.restartCount = 0;
    this._backoffTimer = null;
    this._redisInfo = findRedisServer();
  }

  _setState(newState) {
    const prev = this.state;
    this.state = newState;
    if (prev !== newState) {
      log.info(`Redis: ${prev} → ${newState}`);
      this.emit('stateChange', { prev, state: newState, service: 'redis' });
    }
  }

  getStatus() {
    return {
      state: this.state,
      port: this.port,
      pid: this.pid,
      usingSystem: this.usingSystem,
      available: this._redisInfo.path !== null,
      source: this._redisInfo.source,
      execPath: this._redisInfo.path,
      restartCount: this.restartCount,
      url: this.state === 'running' || this.state === 'system'
        ? `redis://127.0.0.1:${this.port}` : null,
    };
  }

  async isRunning() {
    return isPortListening(this.port);
  }

  /**
   * Start Redis:
   *   1. If already running on port → use system instance
   *   2. If not running → start bundled/system redis-server
   *   3. If no redis-server found → return unavailable
   */
  async start() {
    if (this.state === 'running' || this.state === 'system') {
      return { ok: true, source: this.usingSystem ? 'system' : 'managed' };
    }

    // 1. Check if Redis is already running
    const alreadyRunning = await isPortListening(this.port);
    if (alreadyRunning) {
      log.info('System Redis detected on port ' + this.port);
      this.usingSystem = true;
      this._setState('system');
      return { ok: true, source: 'system' };
    }

    // 2. Try to start redis-server
    if (!this._redisInfo.path) {
      log.info('Redis not available — optional for single-instance deployments');
      this._setState('unavailable');
      return {
        ok: false,
        source: null,
        error: 'Redis is not installed. Optional — backend works without it in single-instance mode.',
      };
    }

    return this._startManaged();
  }

  async _startManaged() {
    this._setState('starting');

    const redisPath = this._redisInfo.path;
    const args = ['--port', String(this.port), '--bind', '127.0.0.1', '--protected-mode', 'yes'];

    // If WSL, use a different spawn strategy
    if (this._redisInfo.source === 'wsl') {
      return this._startViaWsl();
    }

    log.info('Starting Redis', { redisPath, port: this.port });

    try {
      this.process = spawn(redisPath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      log.error('Failed to spawn redis-server', { error: err.message });
      this._setState('error');
      return { ok: false, source: 'managed', error: `Failed to start Redis: ${err.message}` };
    }

    this.pid = this.process.pid;
    captureChildLogs(this.process, 'redis');

    this.process.on('exit', (code, signal) => {
      log.warn('redis-server exited', { code, signal, restarts: this.restartCount });
      this.process = null;
      this.pid = null;
      if (this.state !== 'stopped') {
        this._setState('error');
        this._scheduleRestart();
      }
    });

    this.process.on('error', (err) => {
      log.error('redis-server process error', { error: err.message });
    });

    // Wait for Redis to become ready
    const ready = await this._waitForReady();
    if (ready) {
      this._setState('running');
      this.usingSystem = false;
      this.restartCount = 0;
      log.info('Redis is ready on port ' + this.port);
      return { ok: true, source: 'managed' };
    } else {
      log.error('Redis did not become ready in time');
      this._setState('error');
      return { ok: false, source: 'managed', error: 'Redis failed to start within timeout' };
    }
  }

  async _startViaWsl() {
    log.info('Starting Redis via WSL');
    try {
      this.process = spawn('wsl', ['redis-server', '--port', String(this.port), '--bind', '127.0.0.1', '--daemonize', 'no'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.pid = this.process.pid;
      captureChildLogs(this.process, 'redis-wsl');

      this.process.on('exit', (code) => {
        this.process = null;
        this.pid = null;
        if (this.state !== 'stopped') {
          this._setState('error');
          this._scheduleRestart();
        }
      });

      this.process.on('error', (err) => {
        log.error('WSL redis-server process error', { error: err.message });
        this.process = null;
        this.pid = null;
        if (this.state !== 'stopped') {
          this._setState('error');
        }
      });

      const ready = await this._waitForReady();
      if (ready) {
        this._setState('running');
        this.usingSystem = false;
        return { ok: true, source: 'wsl' };
      }
      this._setState('error');
      return { ok: false, source: 'wsl', error: 'Redis (WSL) failed to start' };
    } catch (err) {
      this._setState('error');
      return { ok: false, source: 'wsl', error: err.message };
    }
  }

  async _waitForReady(maxWaitMs = 10000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      if (await isPortListening(this.port, '127.0.0.1', 1000)) return true;
      await new Promise(r => setTimeout(r, 500));
    }
    return false;
  }

  _scheduleRestart() {
    if (this.restartCount >= DEFAULTS.MAX_RESTART_ATTEMPTS) {
      log.error('Redis max restart attempts reached');
      this.emit('maxRestartsReached', { service: 'Redis' });
      return;
    }
    const delay = Math.min(
      DEFAULTS.INITIAL_BACKOFF_MS * Math.pow(2, this.restartCount),
      DEFAULTS.MAX_BACKOFF_MS,
    );
    this.restartCount++;
    log.info(`Redis restarting in ${delay}ms (attempt ${this.restartCount})`);

    this._backoffTimer = setTimeout(async () => {
      const systemUp = await isPortListening(this.port);
      if (systemUp) {
        this.usingSystem = true;
        this._setState('system');
        return;
      }
      await this._startManaged();
    }, delay);
  }

  async stop() {
    if (this._backoffTimer) clearTimeout(this._backoffTimer);

    if (this.usingSystem) {
      this._setState('stopped');
      return;
    }

    this._setState('stopped');

    if (this.process && this.pid) {
      log.info('Stopping Redis (pid ' + this.pid + ')');
      return new Promise((resolve) => {
        try {
          if (process.platform === 'win32') {
            execSync(`taskkill /PID ${this.pid} /T /F`, { windowsHide: true, timeout: 5000 });
          } else {
            this.process.kill('SIGTERM');
          }
        } catch { /* ignore */ }

        const timer = setTimeout(() => {
          if (this.process && this.pid) {
            try {
              if (process.platform === 'win32') {
                execSync(`taskkill /PID ${this.pid} /T /F`, { windowsHide: true, timeout: 5000 });
              } else {
                this.process.kill('SIGKILL');
              }
            } catch { /* ignore */ }
          }
          this.process = null;
          this.pid = null;
          resolve();
        }, 5000);

        if (this.process) {
          this.process.once('exit', () => {
            clearTimeout(timer);
            this.process = null;
            this.pid = null;
            resolve();
          });
        } else {
          clearTimeout(timer);
          resolve();
        }
      });
    }
  }

  async restart() {
    await this.stop();
    this.restartCount = 0;
    return this.start();
  }
}

RedisManager.findRedisServer = findRedisServer;
RedisManager.isPortListening = isPortListening;
RedisManager.DEFAULTS = DEFAULTS;

module.exports = RedisManager;
