/**
 * Icywall LockStep — Portable MongoDB Manager
 *
 * Manages a bundled MongoDB instance when no system MongoDB is available.
 * The bundled `mongod.exe` runs as a child process (or Windows service)
 * with its data directory in the app's user data folder.
 *
 * Flow:
 *   1. Check if system MongoDB is already running (port 27017)
 *   2. If running → use it, skip starting bundled mongod
 *   3. If not running → start bundled mongod.exe from resources/portable/
 *   4. Auto-restart on crash, graceful shutdown on app exit
 *
 * The bundled mongod is completely optional — if it doesn't exist in
 * resources, the manager simply reports "no bundled MongoDB available"
 * and the user must install MongoDB themselves.
 */

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const net = require('net');
const EventEmitter = require('events');
const { createLogger, captureChildLogs } = require('./logger');

const log = createLogger('MongoManager');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const DEFAULTS = {
  PORT: 27017,
  DATA_DIR_NAME: 'mongodb-data',
  LOG_FILE_NAME: 'mongod.log',
  CONNECT_TIMEOUT_MS: 2000,
  STARTUP_DELAY_MS: 3000,
  MAX_RESTART_ATTEMPTS: 5,
  INITIAL_BACKOFF_MS: 2000,
  MAX_BACKOFF_MS: 30000,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Check if something is listening on a TCP port. Fast check.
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
 * Find the mongod executable path.
 * Check: bundled portable → system PATH → common install locations.
 */
function findMongod() {
  const resourcesPath = process.resourcesPath || '';
  const ext = process.platform === 'win32' ? '.exe' : '';

  // 1. Bundled portable in resources/portable/
  const bundled = path.join(resourcesPath, 'portable', `mongod${ext}`);
  if (fs.existsSync(bundled)) return { path: bundled, source: 'bundled' };

  // 2. Bundled directly in resources/
  const bundled2 = path.join(resourcesPath, `mongod${ext}`);
  if (fs.existsSync(bundled2)) return { path: bundled2, source: 'bundled' };

  // 3. System PATH
  if (process.platform === 'win32') {
    try {
      const systemMongod = execSync('where mongod.exe', {
        encoding: 'utf-8',
        windowsHide: true,
        timeout: 3000,
        shell: true,
      }).trim().split(/\r?\n/)[0];
      if (systemMongod && fs.existsSync(systemMongod)) return { path: systemMongod, source: 'system' };
    } catch { /* not on PATH */ }
  } else {
    try {
      const systemMongod = execSync('which mongod', { encoding: 'utf-8', timeout: 3000 }).trim();
      if (systemMongod && fs.existsSync(systemMongod)) return { path: systemMongod, source: 'system' };
    } catch { /* not on PATH */ }
  }

  // 4. Common install locations (platform-aware)
  const commonPaths = process.platform === 'win32'
    ? [
        'C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe',
        'C:\\Program Files\\MongoDB\\Server\\7.0\\bin\\mongod.exe',
        'C:\\Program Files\\MongoDB\\Server\\6.0\\bin\\mongod.exe',
        'C:\\Program Files\\MongoDB\\Server\\5.0\\bin\\mongod.exe',
      ]
    : process.platform === 'linux'
    ? [
        '/usr/bin/mongod',
        '/usr/local/bin/mongod',
        '/usr/lib/mongodb-mms/bin/mongod',
      ]
    : [
        '/opt/homebrew/bin/mongod',
        '/usr/local/bin/mongod',
      ];

  for (const p of commonPaths) {
    if (fs.existsSync(p)) return { path: p, source: 'installed' };
  }

  return { path: null, source: null };
}

// ---------------------------------------------------------------------------
// MongoManager class
// ---------------------------------------------------------------------------
class MongoManager extends EventEmitter {
  /**
   * @param {object} opts
   * @param {number}  opts.port      - MongoDB port (default: 27017)
   * @param {string}  opts.dataDir   - Custom data directory (default: appData/mongodb-data)
   * @param {string}  opts.appDataPath - App user data directory (Electron app.getPath('userData'))
   */
  constructor(opts = {}) {
    super();
    this.port = opts.port || DEFAULTS.PORT;
    this.appDataPath = opts.appDataPath || '';
    this.dataDir = opts.dataDir || path.join(this.appDataPath, DEFAULTS.DATA_DIR_NAME);
    this.logFile = path.join(this.dataDir, DEFAULTS.LOG_FILE_NAME);

    this.process = null;
    this.pid = null;
    this.state = 'stopped'; // stopped | starting | running | error | system
    this.usingSystem = false; // True if system MongoDB is being used (we didn't start it)
    this.restartCount = 0;
    this._backoffTimer = null;
    this._mongodInfo = findMongod();
  }

  // -----------------------------------------------------------------------
  // State
  // -----------------------------------------------------------------------

  _setState(newState) {
    const prev = this.state;
    this.state = newState;
    if (prev !== newState) {
      log.info(`MongoDB: ${prev} → ${newState}`);
      this.emit('stateChange', { prev, state: newState });
    }
  }

  // -----------------------------------------------------------------------
  // Status
  // -----------------------------------------------------------------------

  getStatus() {
    return {
      state: this.state,
      port: this.port,
      pid: this.pid,
      usingSystem: this.usingSystem,
      bundledAvailable: this._mongodInfo.path !== null,
      mongodSource: this._mongodInfo.source,
      mongodPath: this._mongodInfo.path,
      dataDir: this.dataDir,
      restartCount: this.restartCount,
    };
  }

  /**
   * Check if MongoDB is currently reachable on the configured port.
   */
  async isRunning() {
    return isPortListening(this.port);
  }

  // -----------------------------------------------------------------------
  // Start
  // -----------------------------------------------------------------------

  /**
   * Ensure MongoDB is running:
   *   1. If already running on configured port → use system instance
   *   2. If not running → start bundled mongod
   *   3. If no bundled mongod → return error status
   *
   * @returns {{ ok: boolean, source: string, error?: string }}
   */
  async start() {
    // Already running?
    if (this.state === 'running' || this.state === 'system') {
      return { ok: true, source: this.usingSystem ? 'system' : 'bundled' };
    }

    // 1. Check if system MongoDB is already running
    const systemRunning = await isPortListening(this.port);
    if (systemRunning) {
      log.info('System MongoDB detected on port ' + this.port);
      this.usingSystem = true;
      this._setState('system');
      return { ok: true, source: 'system' };
    }

    // 2. Try to start bundled mongod
    if (!this._mongodInfo.path) {
      log.warn('No MongoDB available — bundled mongod not found and system MongoDB not running');
      this._setState('error');
      return {
        ok: false,
        source: null,
        error: 'MongoDB is not installed and no bundled MongoDB is available. Please install MongoDB.',
      };
    }

    return this._startBundled();
  }

  /**
   * Start the bundled mongod process.
   */
  async _startBundled() {
    this._setState('starting');

    // Ensure data directory exists
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
    } catch (err) {
      log.error('Failed to create MongoDB data directory', { path: this.dataDir, error: err.message });
      this._setState('error', `Cannot create data dir: ${err.message}`);
      return;
    }

    const mongodPath = this._mongodInfo.path;
    const args = [
      '--dbpath', this.dataDir,
      '--port', String(this.port),
      '--bind_ip', '127.0.0.1',
      '--logpath', this.logFile,
      '--logappend',
      '--directoryperdb',
    ];

    log.info('Starting bundled MongoDB', { mongodPath, port: this.port, dataDir: this.dataDir });

    try {
      this.process = spawn(mongodPath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: process.platform === 'win32',
      });
    } catch (err) {
      log.error('Failed to spawn mongod', { error: err.message });
      this._setState('error');
      return { ok: false, source: 'bundled', error: `Failed to start MongoDB: ${err.message}` };
    }

    this.pid = this.process.pid;
    captureChildLogs(this.process, 'mongod');

    // Handle exit
    this.process.on('exit', (code, signal) => {
      log.warn('mongod exited', { code, signal, restarts: this.restartCount });
      this.process = null;
      this.pid = null;

      if (this.state !== 'stopped') {
        this._setState('error');
        this._scheduleRestart();
      }
    });

    this.process.on('error', (err) => {
      log.error('mongod process error', { error: err.message });
    });

    // Wait for MongoDB to become ready
    const ready = await this._waitForReady();
    if (ready) {
      this._setState('running');
      this.usingSystem = false;
      this.restartCount = 0;
      log.info('Bundled MongoDB is ready on port ' + this.port);
      return { ok: true, source: 'bundled' };
    } else {
      log.error('MongoDB did not become ready in time');
      this._setState('error');
      return { ok: false, source: 'bundled', error: 'MongoDB failed to start within timeout' };
    }
  }

  /**
   * Wait for MongoDB to accept connections (poll every 500ms, max 15s).
   */
  async _waitForReady(maxWaitMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      if (await isPortListening(this.port, '127.0.0.1', 1000)) return true;
      await new Promise(r => setTimeout(r, 500));
    }
    return false;
  }

  /**
   * Restart with exponential backoff.
   */
  _scheduleRestart() {
    if (this.restartCount >= DEFAULTS.MAX_RESTART_ATTEMPTS) {
      log.error('MongoDB max restart attempts reached');
      this.emit('maxRestartsReached', { service: 'MongoDB' });
      return;
    }

    const delay = Math.min(
      DEFAULTS.INITIAL_BACKOFF_MS * Math.pow(2, this.restartCount),
      DEFAULTS.MAX_BACKOFF_MS,
    );
    this.restartCount++;
    log.info(`MongoDB restarting in ${delay}ms (attempt ${this.restartCount})`);

    this._backoffTimer = setTimeout(async () => {
      // Check if system mongo came online in the meantime
      const systemUp = await isPortListening(this.port);
      if (systemUp) {
        this.usingSystem = true;
        this._setState('system');
        return;
      }
      await this._startBundled();
    }, delay);
  }

  // -----------------------------------------------------------------------
  // Stop
  // -----------------------------------------------------------------------

  async stop() {
    if (this._backoffTimer) clearTimeout(this._backoffTimer);

    // Don't stop system MongoDB — it's not ours
    if (this.usingSystem) {
      this._setState('stopped');
      return;
    }

    this._setState('stopped');

    if (this.process && this.pid) {
      log.info('Stopping bundled MongoDB (pid ' + this.pid + ')');

      return new Promise((resolve) => {
        // Try graceful shutdown via admin command
        try {
          if (process.platform === 'win32') {
            execSync(`taskkill /PID ${this.pid} /T /F`, { windowsHide: true, timeout: 5000 });
          } else {
            this.process.kill('SIGTERM');
          }
        } catch { /* ignore */ }

        // Force after 10s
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
        }, 10000);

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

  // -----------------------------------------------------------------------
  // Restart
  // -----------------------------------------------------------------------

  async restart() {
    await this.stop();
    this.restartCount = 0;
    return this.start();
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------
MongoManager.findMongod = findMongod;
MongoManager.isPortListening = isPortListening;
MongoManager.DEFAULTS = DEFAULTS;

module.exports = MongoManager;
