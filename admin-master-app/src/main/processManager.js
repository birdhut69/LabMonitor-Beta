/**
 * Icywall LockStep — Process Manager
 *
 * Orchestrates backend (Express :4000) and SFU (Mediasoup :4002) as
 * child processes. Implements a state-machine for each service:
 *
 *   stopped → starting → running → (degraded | crash → recovering → starting)
 *
 * Features:
 *   • Exponential-backoff restart on crash
 *   • Port-conflict detection
 *   • Graceful shutdown with tree-kill
 *   • Environment generation (.env auto-creation)
 *   • Event emitter for health-monitor & renderer
 */

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const net = require('net');
const os = require('os');
const EventEmitter = require('events');
const treeKill = require('tree-kill');
const { createLogger, captureChildLogs } = require('./logger');
const ServiceManager = require('./serviceManager');

const log = createLogger('ProcessManager');

// ---------------------------------------------------------------------------
// Service states
// ---------------------------------------------------------------------------
const STATE = {
  STOPPED: 'stopped',
  STARTING: 'starting',
  RUNNING: 'running',
  DEGRADED: 'degraded',
  CRASH: 'crash',
  RECOVERING: 'recovering',
};

// ---------------------------------------------------------------------------
// Default config — ports, paths, backoff
// ---------------------------------------------------------------------------
const DEFAULTS = {
  BACKEND_PORT: 4000,
  SFU_PORT: 4002,
  MAX_RESTART_ATTEMPTS: 10,
  INITIAL_BACKOFF_MS: 1000,
  MAX_BACKOFF_MS: 60000,
  STARTUP_GRACE_MS: 30000, // Time before first health-check after spawn (backend needs ~30s to fully boot)
};

// ---------------------------------------------------------------------------
// Resolve paths — works for both dev and packaged app
// ---------------------------------------------------------------------------
function resolveBackendDir() {
  // Packaged: resources/backend/  Dev: ../backend/
  const packaged = path.join(process.resourcesPath || '', 'backend');
  if (fs.existsSync(packaged)) return packaged;
  return path.resolve(__dirname, '..', '..', '..', 'backend');
}

function resolveFrontendDist() {
  const packaged = path.join(process.resourcesPath || '', 'frontend-dist');
  if (fs.existsSync(packaged)) return packaged;
  // Dev: try ../frontend/dist first, then local frontend-dist
  const feDist = path.resolve(__dirname, '..', '..', '..', 'frontend', 'dist');
  if (fs.existsSync(feDist)) return feDist;
  return path.resolve(__dirname, '..', '..', 'frontend-dist');
}

function resolveFrontendDir() {
  // Packaged: resources/frontend/  Dev: ../frontend/
  const packaged = path.join(process.resourcesPath || '', 'frontend');
  if (fs.existsSync(packaged)) return packaged;
  return path.resolve(__dirname, '..', '..', '..', 'frontend');
}

// ---------------------------------------------------------------------------
// npm command helper — cross-platform
// ---------------------------------------------------------------------------
function npmCmd() {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function npxCmd() {
  return process.platform === 'win32' ? 'npx.cmd' : 'npx';
}

// ---------------------------------------------------------------------------
// Packaged-app detection
// ---------------------------------------------------------------------------
/**
 * Returns true when running from a packaged Electron app (electron-builder).
 * In packaged mode, all dependencies are pre-bundled — no npm install needed.
 */
function isPackaged() {
  const packaged = path.join(process.resourcesPath || '', 'backend');
  return fs.existsSync(packaged);
}

/**
 * Resolve a writable path for the .env file.
 *
 * On Windows (and other OSes) packaged installs live under Program Files
 * which is read-only. We store the .env in Electron's userData dir instead
 * (e.g. %APPDATA%/Icywall LockStep/.env) so it survives updates too.
 *
 * In dev mode, .env stays in the backend directory as before.
 */
function resolveEnvPath(backendDir) {
  if (isPackaged()) {
    try {
      const { app } = require('electron');
      const userDir = app.getPath('userData');
      fs.mkdirSync(userDir, { recursive: true });
      return path.join(userDir, '.env');
    } catch (_) {
      // Fallback: try a writable location next to home dir
      const fallback = path.join(os.homedir(), '.icywall-lockstep');
      fs.mkdirSync(fallback, { recursive: true });
      return path.join(fallback, '.env');
    }
  }
  return path.join(backendDir, '.env');
}

/**
 * Resolve the Node.js executable for spawning backend/SFU servers.
 *
 * Priority:
 *   1. Bundled portable node.exe in resources/portable/
 *   2. Bundled node.exe in resources/
 *   3. System Node.js on PATH
 *   4. Electron binary with ELECTRON_RUN_AS_NODE=1 (always available)
 *
 * The Electron fallback (#4) is *guaranteed* to work because Electron
 * ships a full Node.js runtime. Setting ELECTRON_RUN_AS_NODE=1 makes it
 * behave exactly like standalone Node.js.
 */
function resolveNodeExe() {
  const resourcesPath = process.resourcesPath || '';

  // 1. Bundled node.exe in resources/portable/ (full-pack build)
  const bundledPortable = path.join(resourcesPath, 'portable', 'node.exe');
  if (fs.existsSync(bundledPortable)) {
    log.info('Using bundled portable Node.js', { path: bundledPortable });
    return { exe: bundledPortable, electronAsNode: false };
  }

  // 2. Bundled node.exe directly in resources/
  const bundledDirect = path.join(resourcesPath, 'node.exe');
  if (fs.existsSync(bundledDirect)) {
    log.info('Using bundled Node.js', { path: bundledDirect });
    return { exe: bundledDirect, electronAsNode: false };
  }

  // 3. System Node.js on PATH
  try {
    if (process.platform === 'win32') {
      const systemNode = execSync('where node.exe', {
        encoding: 'utf-8',
        windowsHide: true,
        timeout: 5000,
        shell: true,
      }).trim().split(/\r?\n/)[0];
      if (systemNode && fs.existsSync(systemNode)) {
        log.info('Using system Node.js', { path: systemNode });
        return { exe: systemNode, electronAsNode: false };
      }
    } else {
      const systemNode = execSync('which node', {
        encoding: 'utf-8',
        timeout: 5000,
      }).trim();
      if (systemNode && fs.existsSync(systemNode)) {
        log.info('Using system Node.js', { path: systemNode });
        return { exe: systemNode, electronAsNode: false };
      }
    }
  } catch {
    // No system node found
  }

  // 4. Use Electron's own binary as Node.js (ALWAYS available)
  //    ELECTRON_RUN_AS_NODE=1 makes the Electron binary behave as plain Node.js.
  //    This works in both dev and packaged mode.
  log.info('Using Electron as Node.js (ELECTRON_RUN_AS_NODE=1)', { path: process.execPath });
  return { exe: process.execPath, electronAsNode: true };
}

// ---------------------------------------------------------------------------
// Port helpers
// ---------------------------------------------------------------------------
function isPortAvailable(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => { srv.close(); resolve(true); });
    srv.listen(port, '0.0.0.0');
  });
}

async function findAvailablePort(preferred, range = 20) {
  for (let p = preferred; p < preferred + range; p++) {
    if (await isPortAvailable(p)) return p;
  }
  throw new Error(`No available port found in range ${preferred}-${preferred + range - 1}`);
}

/**
 * Kill whatever process is listening on the given port.
 * Returns true if a process was found and killed, false otherwise.
 */
async function killProcessOnPort(port) {
  try {
    let pid;
    if (process.platform === 'win32') {
      // netstat -ano | findstr :PORT  → pick LISTENING lines
      const out = execSync(
        `netstat -ano | findstr ":${port}"`, { encoding: 'utf-8', timeout: 5000, windowsHide: true }
      ).trim();
      for (const line of out.split('\n')) {
        if (/LISTENING/i.test(line)) {
          const parts = line.trim().split(/\s+/);
          pid = parseInt(parts[parts.length - 1], 10);
          break;
        }
      }
    } else {
      // lsof -ti :PORT
      const out = execSync(
        `lsof -ti :${port}`, { encoding: 'utf-8', timeout: 5000 }
      ).trim();
      pid = parseInt(out.split('\n')[0], 10);
    }
    if (!pid || isNaN(pid)) return false;
    log.info(`Killing PID ${pid} occupying port ${port}`);
    if (process.platform === 'win32') {
      try { execSync(`taskkill /PID ${pid} /T /F`, { windowsHide: true, timeout: 5000 }); } catch {}
    } else {
      process.kill(pid, 'SIGKILL');
    }
    // Brief wait for OS to release the port
    await new Promise((r) => setTimeout(r, 1000));
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// SFU dependency installer
// ---------------------------------------------------------------------------
/**
 * Ensures SFU node_modules exist. The SFU has its own package.json with
 * dependencies (socket.io, mediasoup, etc.) separate from the backend.
 * During build, build-full.js installs them, but this provides a runtime
 * fallback for edge cases.
 */
function ensureSfuDeps(backendDir) {
  const sfuDir = path.join(backendDir, 'sfu');
  const sfuPkg = path.join(sfuDir, 'package.json');
  const sfuNodeModules = path.join(sfuDir, 'node_modules');

  if (!fs.existsSync(sfuPkg)) return; // no SFU
  if (fs.existsSync(sfuNodeModules)) return; // already installed

  // In packaged mode, if deps are missing they should have been bundled.
  // Don't try npm install — npm might not be available.
  if (isPackaged()) {
    log.warn('SFU node_modules missing in packaged app — SFU may not start');
    return;
  }

  log.info('SFU node_modules missing — installing dependencies');
  try {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execSync(`${npmBin} install --omit=dev --no-audit --no-fund`, {
      cwd: sfuDir,
      stdio: 'pipe',
      timeout: 120000,
      env: { ...process.env, NODE_ENV: 'production' },
    });
    log.info('SFU dependencies installed successfully');
  } catch (err) {
    log.warn('Failed to install SFU dependencies — SFU may not start', {
      error: err.message,
    });
  }
}

// ---------------------------------------------------------------------------
// LAN IP helper (for ALLOWED_ORIGINS / cross-subnet access)
// ---------------------------------------------------------------------------
function _getLanIp() {
  const nets = os.networkInterfaces();
  for (const addrs of Object.values(nets)) {
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) return addr.address;
    }
  }
  return '127.0.0.1';
}

// ---------------------------------------------------------------------------
// .env generator
// ---------------------------------------------------------------------------
function ensureEnvFile(backendDir, overrides = {}) {
  const envPath = resolveEnvPath(backendDir);
  const envLines = [];

  const port = overrides.backendPort || DEFAULTS.BACKEND_PORT;
  const lanIp = _getLanIp();

  const defaults = {
    NODE_ENV: 'production',
    PORT: String(port),
    HOST: '0.0.0.0',
    JWT_SECRET: crypto.randomBytes(48).toString('hex'),
    SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
    ENCRYPTION_KEY: crypto.randomBytes(16).toString('hex'),
    MONGODB_URI: overrides.mongoUri || 'mongodb://localhost:27017/labmonitor',
    SFU_PORT: String(overrides.sfuPort || DEFAULTS.SFU_PORT),
    REDIS_URL: 'redis://127.0.0.1:6379',
    SEED_ADMIN_USERNAME: 'IT_ADMIN',
    SEED_ADMIN_PASSWORD: 'PES_ADMIN_IT@2026!',
    SERVE_FRONTEND_PROD: 'true',
    ALLOWED_ORIGINS: `http://localhost:${port},http://127.0.0.1:${port},http://${lanIp}:${port},http://localhost:5173,http://127.0.0.1:5173`,
    LAN_TESTING: 'true',
    OFFLINE_MODE: 'true',
    ALLOW_OPEN_REGISTRATION: 'true',
    FORCE_HTTPS: 'false',
    REFRESH_COOKIE_SECURE: 'false',
    REFRESH_COOKIE_PATH: '/',
    REFRESH_COOKIE_SAMESITE: 'lax',
    RUN_SFU_INTEGRATED: 'false',
    ...overrides.env,
  };

  // If .env already exists, load it and only fill missing keys
  const existing = {};
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf-8');
    for (const line of content.split('\n')) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (m) existing[m[1]] = m[2];
    }
  }

  for (const [key, val] of Object.entries(defaults)) {
    if (!existing[key]) {
      envLines.push(`${key}=${val}`);
      existing[key] = val;
    }
  }

  if (envLines.length > 0) {
    const sep = fs.existsSync(envPath) ? '\n' : '';
    fs.appendFileSync(envPath, sep + envLines.join('\n') + '\n');
    log.info(`Updated .env with ${envLines.length} new keys`, { keys: envLines.map(l => l.split('=')[0]) });
  }

  return existing;
}

// ---------------------------------------------------------------------------
// Copy frontend dist → backend/public for serving
// ---------------------------------------------------------------------------
function ensureFrontendCopy(backendDir) {
  const distDir = resolveFrontendDist();

  if (!fs.existsSync(distDir)) {
    log.warn('Frontend dist not found — dashboard will not be served', { expected: distDir });
    return false;
  }

  // In packaged mode, both source and target are in read-only Program Files.
  // Skip the copy — we pass FRONTEND_DIST_PATH env var to the backend instead.
  if (isPackaged()) {
    log.info('Packaged mode — skipping frontend copy, using FRONTEND_DIST_PATH env var');
    return true;
  }

  // Dev mode: copy from frontend/dist → frontend/dist next to backend
  const targetDir = path.join(backendDir, '..', 'frontend', 'dist');

  // Only copy if missing or older
  const markerSrc = path.join(distDir, 'index.html');
  const markerDst = path.join(targetDir, 'index.html');
  const srcTime = fs.existsSync(markerSrc) ? fs.statSync(markerSrc).mtimeMs : 0;
  const dstTime = fs.existsSync(markerDst) ? fs.statSync(markerDst).mtimeMs : 0;

  if (dstTime >= srcTime && dstTime > 0) return true;

  log.info('Copying frontend dist → frontend/dist for backend serving');
  fs.cpSync(distDir, targetDir, { recursive: true, force: true });
  return true;
}

// ---------------------------------------------------------------------------
// Service class
// ---------------------------------------------------------------------------
class Service extends EventEmitter {
  constructor(name, opts) {
    super();
    this.name = name;
    this.command = opts.command;       // e.g. 'node' or electron path
    this.args = opts.args;             // e.g. ['index.js']
    this.cwd = opts.cwd;
    this.envOverrides = opts.env || {};
    this.port = opts.port;
    this.healthUrl = opts.healthUrl;
    this.electronAsNode = opts.electronAsNode || false;
    this.enableIpc = opts.enableIpc || false; // Enable Node IPC channel for child→parent messages
    this.neverGiveUp = opts.neverGiveUp || false; // If true, retry after max restarts with long delay

    this.state = STATE.STOPPED;
    this.process = null;
    this.pid = null;
    this.restartCount = 0;
    this.lastCrashTime = null;
    this._backoffTimer = null;
    this._startupTimer = null;
    this._stabilityTimer = null; // Resets restartCount after stable running
  }

  _setState(s) {
    const prev = this.state;
    this.state = s;
    if (prev !== s) {
      log.info(`[${this.name}] ${prev} → ${s}`);
      this.emit('stateChange', { service: this.name, prev, state: s });
    }
  }

  async start() {
    if (this.state === STATE.RUNNING || this.state === STATE.STARTING) return;

    // Port check — kill any existing process on our port so we always start on the configured port
    const available = await isPortAvailable(this.port);
    if (!available) {
      log.warn(`[${this.name}] Port ${this.port} in use — killing existing process`);
      const killed = await killProcessOnPort(this.port);
      if (killed) {
        // Verify port is now free
        const nowFree = await isPortAvailable(this.port);
        if (!nowFree) {
          log.error(`[${this.name}] Port ${this.port} still in use after kill — cannot start`);
          this._setState(STATE.STOPPED);
          return;
        }
        log.info(`[${this.name}] Port ${this.port} freed successfully`);
      } else {
        log.error(`[${this.name}] Could not kill process on port ${this.port} — cannot start`);
        this._setState(STATE.STOPPED);
        return;
      }
    }

    this._setState(STATE.STARTING);

    const env = {
      ...process.env,
      ...this.envOverrides,
      PORT: String(this.port),
      NODE_ENV: 'production',
    };

    // When using Electron as Node.js, set the magic env var
    if (this.electronAsNode) {
      env.ELECTRON_RUN_AS_NODE = '1';
    }
    log.info(`[${this.name}] Spawning on port ${this.port}`, {
      cmd: this.command,
      args: this.args,
      cwd: this.cwd,
    });

    try {
      // On Windows with shell: true, cmd.exe splits unquoted paths at spaces
      // (e.g. "C:\Program Files\nodejs\node.exe" → 'C:\Program' not found).
      // Quote the command when it contains spaces.
      const useShell = process.platform === 'win32';
      const cmd = (useShell && this.command.includes(' '))
        ? `"${this.command}"`
        : this.command;

      // Use IPC channel when enableIpc is set, so child can send messages
      // (e.g. SFU reporting actual listening port after EADDRINUSE fallback)
      const stdio = this.enableIpc
        ? ['ignore', 'pipe', 'pipe', 'ipc']
        : ['ignore', 'pipe', 'pipe'];

      this.process = spawn(cmd, this.args, {
        cwd: this.cwd,
        env,
        stdio,
        windowsHide: true,
        shell: useShell,
      });
    } catch (err) {
      log.error(`[${this.name}] Spawn failed`, { error: err.message });
      this._setState(STATE.STOPPED);
      return;
    }

    this.pid = this.process.pid;
    captureChildLogs(this.process, this.name);

    // Listen for IPC messages from the child process
    if (this.enableIpc && this.process.channel) {
      this.process.on('message', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        this.emit('ipc', msg);
      });
    }

    // Handle crash
    this.process.on('exit', (code, signal) => {
      log.warn(`[${this.name}] Exited`, { code, signal, restarts: this.restartCount });
      this.process = null;
      this.pid = null;
      if (this._startupTimer) clearTimeout(this._startupTimer);

      if (this.state !== STATE.STOPPED) {
        this.lastCrashTime = Date.now();
        this._setState(STATE.CRASH);
        this._scheduleRestart();
      }
    });

    this.process.on('error', (err) => {
      log.error(`[${this.name}] Process error`, { error: err.message });
      // ENOENT = binary not found — stop retrying, it will never work
      if (err.code === 'ENOENT') {
        log.error(`[${this.name}] Command not found: ${this.command} — stopping retries`);
        this.restartCount = DEFAULTS.MAX_RESTART_ATTEMPTS;
      }
    });

    // After grace period, assume running (health monitor will degrade if needed)
    this._startupTimer = setTimeout(() => {
      if (this.state === STATE.STARTING) {
        this._setState(STATE.RUNNING);
        this.restartCount = 0;
      }
    }, DEFAULTS.STARTUP_GRACE_MS);

    // Stability timer: if process stays alive for 5 minutes, reset restart
    // counter so future crashes get a fresh budget of restart attempts.
    if (this._stabilityTimer) clearTimeout(this._stabilityTimer);
    this._stabilityTimer = setTimeout(() => {
      if (this.state === STATE.RUNNING || this.state === STATE.STARTING) {
        if (this.restartCount > 0) {
          log.info(`[${this.name}] Stable for 5 min — resetting restart counter (was ${this.restartCount})`);
          this.restartCount = 0;
        }
      }
    }, 5 * 60 * 1000);
  }

  _scheduleRestart() {
    if (this.restartCount >= DEFAULTS.MAX_RESTART_ATTEMPTS) {
      log.error(`[${this.name}] Max restart attempts reached (${DEFAULTS.MAX_RESTART_ATTEMPTS})`);
      if (this.neverGiveUp) {
        // For critical services (SFU), don't give up permanently.
        // Wait 2 minutes then reset counter and try again.
        log.info(`[${this.name}] neverGiveUp enabled — will retry after 120s cooldown`);
        this._setState(STATE.RECOVERING);
        this.emit('maxRestartsReached', { service: this.name, willRetry: true });
        this._backoffTimer = setTimeout(() => {
          this.restartCount = 0;
          log.info(`[${this.name}] Cooldown complete — attempting fresh restart cycle`);
          this.start();
        }, 120000);
        return;
      }
      this._setState(STATE.STOPPED);
      this.emit('maxRestartsReached', { service: this.name });
      return;
    }

    this._setState(STATE.RECOVERING);
    const delay = Math.min(
      DEFAULTS.INITIAL_BACKOFF_MS * Math.pow(2, this.restartCount),
      DEFAULTS.MAX_BACKOFF_MS
    );
    this.restartCount++;
    log.info(`[${this.name}] Restarting in ${delay}ms (attempt ${this.restartCount})`);

    this._backoffTimer = setTimeout(() => {
      this.start();
    }, delay);
  }

  async stop() {
    this._setState(STATE.STOPPED);
    if (this._backoffTimer) clearTimeout(this._backoffTimer);
    if (this._startupTimer) clearTimeout(this._startupTimer);
    if (this._stabilityTimer) clearTimeout(this._stabilityTimer);

    if (this.process && this.pid) {
      log.info(`[${this.name}] Killing process tree (pid ${this.pid})`);
      return new Promise((resolve) => {
        treeKill(this.pid, 'SIGTERM', (err) => {
          if (err) log.warn(`[${this.name}] tree-kill error`, { error: err.message });
          this.process = null;
          this.pid = null;
          resolve();
        });
      });
    }
  }

  async restart() {
    const originalPort = this.port;
    await this.stop();
    this.restartCount = 0;
    // Wait for the OS to release the port after killing the process tree.
    // Without this, the new process may detect the port still in use and
    // switch to a different port, breaking agents connected to the original.
    for (let i = 0; i < 10; i++) {
      const free = await isPortAvailable(originalPort);
      if (free) break;
      await new Promise(r => setTimeout(r, 500));
    }
    // Reset port to original in case a previous start switched it
    this.port = originalPort;
    this.envOverrides.PORT = String(originalPort);
    await this.start();
  }

  getStatus() {
    return {
      name: this.name,
      state: this.state,
      pid: this.pid,
      port: this.port,
      restartCount: this.restartCount,
      lastCrashTime: this.lastCrashTime,
    };
  }
}

// ---------------------------------------------------------------------------
// ProcessManager — orchestrates backend + SFU
// ---------------------------------------------------------------------------
class ProcessManager extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.backendDir = resolveBackendDir();
    this.backendPort = opts.backendPort || DEFAULTS.BACKEND_PORT;
    this.sfuPort = opts.sfuPort || DEFAULTS.SFU_PORT;
    this.mongoUri = opts.mongoUri || 'mongodb://localhost:27017/labmonitor';

    // Resolve Node.js — returns { exe, electronAsNode }
    const nodeInfo = opts.nodeExecutable
      ? { exe: opts.nodeExecutable, electronAsNode: false }
      : resolveNodeExe();
    this.nodeExecutable = nodeInfo.exe;
    this._electronAsNode = nodeInfo.electronAsNode;

    // Service Manager for Windows service mode
    this.serviceManager = new ServiceManager({
      backendDir: this.backendDir,
      backendPort: this.backendPort,
      sfuPort: this.sfuPort,
      mongoUri: this.mongoUri,
    });

    // Detect if services are installed as Windows services
    this._serviceMode = this.serviceManager.isInstalled();
    if (this._serviceMode) {
      log.info('Windows service mode detected — services managed via SCM');
    }

    // Ensure .env & frontend copy
    this.envConfig = ensureEnvFile(this.backendDir, {
      backendPort: this.backendPort,
      sfuPort: this.sfuPort,
      mongoUri: this.mongoUri,
    });

    ensureFrontendCopy(this.backendDir);
    ensureSfuDeps(this.backendDir);

    // Create services — pass ALL .env config so the backend child process
    // has JWT_SECRET, SESSION_SECRET, ENCRYPTION_KEY, etc. without relying
    // on dotenv finding the .env file (which can fail in packaged apps).
    this.backend = new Service('Backend', {
      command: this.nodeExecutable,
      args: ['index.js'],
      cwd: this.backendDir,
      port: this.backendPort,
      electronAsNode: this._electronAsNode,
      env: {
        ...this.envConfig,          // ALL parsed .env vars
        PORT: String(this.backendPort),
        MONGODB_URI: this.mongoUri,
        NODE_ENV: 'production',
        SFU_PORT: String(this.sfuPort),
        FRONTEND_DIST_PATH: resolveFrontendDist(),
        // Writable screenshots directory (C:\Program Files is read-only on Windows)
        SCREENSHOTS_DIR: (() => {
          try {
            const { app: _app } = require('electron');
            return path.join(_app.getPath('userData'), 'data', 'screenshots');
          } catch (_) {
            return path.join(os.homedir(), '.icywall-lockstep', 'data', 'screenshots');
          }
        })(),
        // NOTE: Do NOT set SFU_URL here — let the backend derive it dynamically
        // from the request host so it works when accessed via IP-based URLs.
        // The backend will use SFU_PORT to construct the correct URL.
      },
      healthUrl: `http://127.0.0.1:${this.backendPort}/api/health`,
    });

    const sfuEntry = fs.existsSync(path.join(this.backendDir, 'sfu', 'server.js'))
      ? path.join('sfu', 'server.js')
      : null;

    // Check if mediasoup native worker binary exists (required for SFU).
    // This binary must be compiled per-platform (C++) and cannot be
    // cross-compiled. If missing, SFU starts in degraded mode (no broadcasting).
    let sfuWorkerBinPath = null;
    if (sfuEntry) {
      const workerDir = path.join(this.backendDir, 'sfu', 'node_modules', 'mediasoup', 'worker', 'out', 'Release');
      const workerBin = process.platform === 'win32' ? 'mediasoup-worker.exe' : 'mediasoup-worker';
      const fullWorkerPath = path.join(workerDir, workerBin);
      if (fs.existsSync(fullWorkerPath)) {
        sfuWorkerBinPath = fullWorkerPath;
      } else {
        log.warn('mediasoup-worker binary not found — SFU will start in degraded mode (no broadcast)', {
          expected: fullWorkerPath,
        });
      }
    }

    // Always start SFU if server.js exists — it handles degraded mode gracefully
    if (sfuEntry) {
      const sfuEnv = {
        PORT: String(this.sfuPort),
        SFU_PORT: String(this.sfuPort),
        MEDIASOUP_WORKERS: '7',
        // Pass JWT_SECRET so SFU can authenticate WebSocket connections
        JWT_SECRET: this.envConfig.JWT_SECRET || '',
      };
      // Explicitly tell mediasoup where the worker binary is so it doesn't
      // rely on require.resolve (which can fail in packaged Electron apps)
      if (sfuWorkerBinPath) {
        sfuEnv.MEDIASOUP_WORKER_BIN = sfuWorkerBinPath;
      }
      this.sfu = new Service('SFU', {
        command: this.nodeExecutable,
        args: [sfuEntry],
        cwd: this.backendDir,
        port: this.sfuPort,
        electronAsNode: this._electronAsNode,
        env: sfuEnv,
        healthUrl: `http://127.0.0.1:${this.sfuPort}/health`,
        enableIpc: true,     // Receive port/recovery messages from SFU child
        neverGiveUp: true,   // SFU is critical for broadcasts — always retry
      });

      // Handle IPC messages from SFU child process
      this.sfu.on('ipc', (msg) => {
        if (msg.type === 'sfu:listening' && msg.port) {
          // SFU started on a different port (e.g. EADDRINUSE fallback)
          const newPort = parseInt(msg.port, 10);
          if (newPort && newPort !== this.sfu.port) {
            log.info(`SFU reported actual listening port: ${this.sfu.port} → ${newPort}`);
            this.sfu.port = newPort;
            this.sfu.healthUrl = `http://127.0.0.1:${newPort}/health`;
            this.sfuPort = newPort;
          }
        } else if (msg.type === 'sfu:recovered') {
          log.info('SFU reports mediasoup workers recovered — broadcast capability restored');
          this.emit('stateChange', { service: 'SFU', state: 'running', recovered: true });
        }
      });
    } else {
      this.sfu = null;
      if (!sfuEntry) log.warn('SFU server.js not found — SFU will not be started');
    }

    // Relay events
    for (const svc of [this.backend, this.sfu].filter(Boolean)) {
      svc.on('stateChange', (e) => this.emit('stateChange', e));
      svc.on('maxRestartsReached', (e) => this.emit('maxRestartsReached', e));
    }
  }

  /** Whether services are running as Windows system services */
  get serviceMode() {
    return this._serviceMode;
  }

  async startAll() {
    // Guard against multiple rapid calls (renderer + health-monitor both trigger this)
    if (this._startingAll) {
      log.warn('startAll already in progress — skipping duplicate call');
      return;
    }
    this._startingAll = true;

    try {
      if (this._serviceMode) {
        log.info('Starting all services via Windows SCM');
        await this.serviceManager.startAll();
        return;
      }

      log.info('Starting all services');
      // Reset restart counters — user-initiated start should always work
      this.backend.restartCount = 0;
      await this.backend.start();

      // Sync backendPort with the actual port after potential conflict resolution
      if (this.backend.port !== this.backendPort) {
        log.info(`Backend actual port updated: ${this.backendPort} → ${this.backend.port}`);
        this.backendPort = this.backend.port;
      }

      // Prevent SFU from colliding with the backend's actual port
      if (this.sfu && this.sfu.port === this.backend.port) {
        const newSfuPort = await findAvailablePort(this.sfu.port + 1).catch(() => null);
        if (newSfuPort) {
          log.warn(`SFU port ${this.sfu.port} conflicts with Backend — switching to ${newSfuPort}`);
          this.sfu.port = newSfuPort;
          this.sfu.envOverrides.PORT = String(newSfuPort);
          this.sfu.envOverrides.SFU_PORT = String(newSfuPort);
        }
      }

      if (this.sfu) {
        this.sfu.restartCount = 0;
        await this.sfu.start();
      }
    } finally {
      this._startingAll = false;
    }
  }

  async stopAll() {
    if (this._serviceMode) {
      log.info('Stopping all services via Windows SCM');
      await this.serviceManager.stopAll();
      return;
    }
    log.info('Stopping all services');
    const promises = [];
    if (this.sfu) promises.push(this.sfu.stop());
    promises.push(this.backend.stop());
    await Promise.all(promises);
  }

  async restartService(name) {
    if (this._serviceMode) {
      await this.serviceManager.restartService(name);
      return;
    }
    const svc = name === 'Backend' ? this.backend : this.sfu;
    if (svc) await svc.restart();
  }

  async getStatus() {
    if (this._serviceMode) {
      const svcStatus = await this.serviceManager.getStatus();
      return {
        serviceMode: true,
        backend: {
          name: 'Backend',
          state: svcStatus.backend.state,
          port: this.backendPort,
          installed: svcStatus.backend.installed,
          windowsState: svcStatus.backend.windowsState,
          pid: null,
          restartCount: 0,
          lastCrashTime: null,
        },
        sfu: svcStatus.sfu.installed ? {
          name: 'SFU',
          state: svcStatus.sfu.state,
          port: this.sfuPort,
          installed: svcStatus.sfu.installed,
          windowsState: svcStatus.sfu.windowsState,
          pid: null,
          restartCount: 0,
          lastCrashTime: null,
        } : { name: 'SFU', state: 'unavailable' },
      };
    }
    return {
      serviceMode: false,
      backend: this.backend.getStatus(),
      sfu: this.sfu ? this.sfu.getStatus() : { name: 'SFU', state: 'unavailable' },
    };
  }

  /**
   * Install backend + SFU as Windows services (auto-start on boot, auto-restart on crash).
   * After install, switches to service mode.
   */
  async installServices(progressCb) {
    const result = await this.serviceManager.install(progressCb);
    if (result.ok) {
      // Stop child processes since services now handle them
      if (this.backend.state !== STATE.STOPPED) await this.backend.stop();
      if (this.sfu && this.sfu.state !== STATE.STOPPED) await this.sfu.stop();
      this._serviceMode = true;
      log.info('Switched to Windows service mode');
    }
    return result;
  }

  /**
   * Uninstall Windows services and switch back to child-process mode.
   */
  async uninstallServices(progressCb) {
    const result = await this.serviceManager.uninstall(progressCb);
    if (result.ok) {
      this._serviceMode = false;
      log.info('Switched back to child-process mode');
    }
    return result;
  }

  /** Install backend npm deps if node_modules missing */
  async ensureDependencies(progressCb) {
    const nmDir = path.join(this.backendDir, 'node_modules');
    if (fs.existsSync(nmDir)) {
      if (progressCb) progressCb({ stage: 'backend-deps', status: 'skipped', message: 'Backend dependencies already installed' });
      return true;
    }

    log.info('Installing backend dependencies (npm install --production)...');
    if (progressCb) progressCb({ stage: 'backend-deps', status: 'running', message: 'Installing backend dependencies...' });

    return new Promise((resolve) => {
      const npm = spawn(npmCmd(), ['install', '--production'], {
        cwd: this.backendDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: process.platform === 'win32',
      });
      captureChildLogs(npm, 'npm-install-backend');
      npm.on('exit', (code) => {
        if (code === 0) {
          log.info('Backend npm install completed');
          if (progressCb) progressCb({ stage: 'backend-deps', status: 'done', message: 'Backend dependencies installed' });
          resolve(true);
        } else {
          log.error(`Backend npm install failed with code ${code}`);
          if (progressCb) progressCb({ stage: 'backend-deps', status: 'error', message: `npm install failed (exit code ${code})` });
          resolve(false);
        }
      });
      npm.on('error', (err) => {
        log.error('Backend npm install spawn error', { error: err.message });
        if (progressCb) progressCb({ stage: 'backend-deps', status: 'error', message: `npm not found: ${err.message}` });
        resolve(false);
      });
    });
  }

  /** Install frontend npm deps if node_modules missing */
  async ensureFrontendDependencies(progressCb) {
    const frontendDir = resolveFrontendDir();
    if (!fs.existsSync(frontendDir)) {
      log.warn('Frontend directory not found', { expected: frontendDir });
      if (progressCb) progressCb({ stage: 'frontend-deps', status: 'error', message: 'Frontend directory not found' });
      return false;
    }

    const nmDir = path.join(frontendDir, 'node_modules');
    if (fs.existsSync(nmDir)) {
      if (progressCb) progressCb({ stage: 'frontend-deps', status: 'skipped', message: 'Frontend dependencies already installed' });
      return true;
    }

    log.info('Installing frontend dependencies (npm install)...');
    if (progressCb) progressCb({ stage: 'frontend-deps', status: 'running', message: 'Installing frontend dependencies (this may take a few minutes)...' });

    return new Promise((resolve) => {
      const npm = spawn(npmCmd(), ['install'], {
        cwd: frontendDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: process.platform === 'win32',
      });
      captureChildLogs(npm, 'npm-install-frontend');
      npm.on('exit', (code) => {
        if (code === 0) {
          log.info('Frontend npm install completed');
          if (progressCb) progressCb({ stage: 'frontend-deps', status: 'done', message: 'Frontend dependencies installed' });
          resolve(true);
        } else {
          log.error(`Frontend npm install failed with code ${code}`);
          if (progressCb) progressCb({ stage: 'frontend-deps', status: 'error', message: `Frontend npm install failed (exit code ${code})` });
          resolve(false);
        }
      });
      npm.on('error', (err) => {
        log.error('Frontend npm install spawn error', { error: err.message });
        if (progressCb) progressCb({ stage: 'frontend-deps', status: 'error', message: `npm not found: ${err.message}` });
        resolve(false);
      });
    });
  }

  /** Run vite build in frontend dir to produce dist/ */
  async buildFrontend(progressCb) {
    const frontendDir = resolveFrontendDir();
    const distDir = path.join(frontendDir, 'dist');

    // Skip if dist already exists and is recent (< 1 hour old)
    if (fs.existsSync(path.join(distDir, 'index.html'))) {
      const age = Date.now() - fs.statSync(path.join(distDir, 'index.html')).mtimeMs;
      if (age < 3600000) {
        log.info('Frontend dist exists and is recent — skipping build');
        if (progressCb) progressCb({ stage: 'frontend-build', status: 'skipped', message: 'Frontend already built (recent)' });
        return true;
      }
    }

    // Check that node_modules exists before building
    if (!fs.existsSync(path.join(frontendDir, 'node_modules'))) {
      log.error('Frontend node_modules not found — cannot build. Run ensureFrontendDependencies first.');
      if (progressCb) progressCb({ stage: 'frontend-build', status: 'error', message: 'Frontend dependencies not installed' });
      return false;
    }

    log.info('Building frontend (npx vite build)...');
    if (progressCb) progressCb({ stage: 'frontend-build', status: 'running', message: 'Building frontend dashboard (this may take 1-2 minutes)...' });

    return new Promise((resolve) => {
      const npx = spawn(npxCmd(), ['vite', 'build'], {
        cwd: frontendDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: process.platform === 'win32',
        env: { ...process.env, NODE_ENV: 'production' },
      });
      captureChildLogs(npx, 'vite-build');
      npx.on('exit', (code) => {
        if (code === 0) {
          log.info('Frontend build completed');
          if (progressCb) progressCb({ stage: 'frontend-build', status: 'done', message: 'Frontend dashboard built successfully' });
          resolve(true);
        } else {
          log.error(`Frontend build failed with code ${code}`);
          if (progressCb) progressCb({ stage: 'frontend-build', status: 'error', message: `Vite build failed (exit code ${code})` });
          resolve(false);
        }
      });
      npx.on('error', (err) => {
        log.error('Vite build spawn error', { error: err.message });
        if (progressCb) progressCb({ stage: 'frontend-build', status: 'error', message: `npx not found: ${err.message}` });
        resolve(false);
      });
    });
  }

  /** Copy frontend dist → backend/public for serving */
  copyFrontendDist(progressCb) {
    if (progressCb) progressCb({ stage: 'copy-dist', status: 'running', message: 'Copying dashboard to backend...' });
    const ok = ensureFrontendCopy(this.backendDir);
    if (ok) {
      if (progressCb) progressCb({ stage: 'copy-dist', status: 'done', message: 'Dashboard files copied to backend' });
    } else {
      if (progressCb) progressCb({ stage: 'copy-dist', status: 'error', message: 'Failed to copy dashboard files' });
    }
    return ok;
  }

  /**
   * Full setup: installs all dependencies, builds frontend, copies dist.
   * Calls progressCb({ stage, status, message, percent }) at each step.
   * Returns { ok: boolean, errors: string[] }
   *
   * When running from a packaged app (full-pack exe), all dependencies are
   * pre-bundled — we skip npm install / vite build and only do env + copy.
   */
  async ensureAllDependencies(progressCb) {
    const errors = [];
    const cb = progressCb || (() => {});

    // ── Packaged mode: everything is pre-bundled ──
    if (isPackaged()) {
      log.info('Packaged mode detected — skipping dependency installation (pre-bundled)');

      // Mark npm/deps stages as skipped
      cb({ stage: 'check-npm', status: 'done', message: 'Packaged mode — npm not needed', percent: 10 });
      cb({ stage: 'backend-deps', status: 'done', message: 'Pre-bundled with installer', percent: 30 });
      cb({ stage: 'frontend-deps', status: 'done', message: 'Pre-bundled with installer', percent: 55 });
      cb({ stage: 'frontend-build', status: 'done', message: 'Pre-built with installer', percent: 80 });

      // Still need to copy frontend dist → backend/public
      cb({ stage: 'copy-dist', status: 'running', message: 'Copying dashboard files...', percent: 85 });
      this.copyFrontendDist((p) => cb({ ...p, percent: 90 }));

      // Generate .env if needed
      cb({ stage: 'env-config', status: 'running', message: 'Ensuring configuration...', percent: 92 });
      ensureEnvFile(this.backendDir, {
        backendPort: this.backendPort,
        sfuPort: this.sfuPort,
        mongoUri: this.mongoUri,
      });
      cb({ stage: 'env-config', status: 'done', message: 'Configuration ready', percent: 95 });

      // Install Visual C++ Redistributable if missing (required for mediasoup-worker.exe)
      if (process.platform === 'win32') {
        const vcRuntimePath = path.join(process.env.SYSTEMROOT || 'C:\\Windows', 'System32', 'vcruntime140.dll');
        if (!fs.existsSync(vcRuntimePath)) {
          cb({ stage: 'vcredist', status: 'running', message: 'Installing Visual C++ Runtime...', percent: 96 });
          const vcRedistExe = path.join(this.backendDir, '..', 'portable', 'vc_redist.x64.exe');
          if (fs.existsSync(vcRedistExe)) {
            try {
              await new Promise((resolve, reject) => {
                const child = spawn(vcRedistExe, ['/install', '/quiet', '/norestart'], {
                  stdio: 'pipe',
                  windowsHide: true,
                });
                const timer = setTimeout(() => { try { child.kill(); } catch (_) {} reject(new Error('VC++ install timed out')); }, 120000);
                child.on('exit', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`VC++ install exited with code ${code}`)); });
                child.on('error', (err) => { clearTimeout(timer); reject(err); });
              });
              log.info('Visual C++ Redistributable installed successfully');
              cb({ stage: 'vcredist', status: 'done', message: 'Visual C++ Runtime installed', percent: 97 });
            } catch (e) {
              log.warn('Failed to install VC++ Redistributable', { error: e.message });
              cb({ stage: 'vcredist', status: 'warning', message: 'VC++ Runtime install failed — SFU may not work', percent: 97 });
            }
          } else {
            log.warn('VC++ Redistributable not bundled — SFU may not start if VC++ is not installed');
            cb({ stage: 'vcredist', status: 'warning', message: 'VC++ Runtime not bundled', percent: 97 });
          }
        } else {
          log.info('Visual C++ Runtime already installed');
        }
      }

      cb({ stage: 'complete', status: 'done', message: 'All dependencies ready (pre-bundled)', percent: 100 });
      return { ok: true, errors: [] };
    }

    // ── Development / unpacked mode: install everything at runtime ──

    // Step 1: Check npm availability
    cb({ stage: 'check-npm', status: 'running', message: 'Checking npm availability...', percent: 5 });
    const npmAvailable = await this._checkNpmAvailable();

    // Offline mode: if node_modules exist, skip npm install even without npm
    const backendNodeModules = path.join(this.backendDir, 'node_modules');
    const frontendDir = resolveFrontendDir(this.backendDir);
    const frontendNodeModules = frontendDir ? path.join(frontendDir, 'node_modules') : null;
    const hasBackendDeps = fs.existsSync(backendNodeModules) && fs.readdirSync(backendNodeModules).length > 5;
    const hasFrontendDeps = frontendNodeModules && fs.existsSync(frontendNodeModules) && fs.readdirSync(frontendNodeModules).length > 5;

    if (!npmAvailable && hasBackendDeps) {
      log.info('npm not available but node_modules exist — OFFLINE mode, skipping installs');
      cb({ stage: 'check-npm', status: 'done', message: 'Offline mode — using existing dependencies', percent: 10 });
    } else if (!npmAvailable) {
      cb({ stage: 'check-npm', status: 'error', message: 'npm is not available. Please install Node.js first.', percent: 5 });
      return { ok: false, errors: ['npm not found — install Node.js (https://nodejs.org)'] };
    } else {
      cb({ stage: 'check-npm', status: 'done', message: 'npm is available', percent: 10 });
    }

    // Step 2: Backend dependencies (skip if offline + existing)
    if (npmAvailable && !hasBackendDeps) {
      cb({ stage: 'backend-deps', status: 'running', message: 'Installing backend dependencies...', percent: 15 });
      const backendOk = await this.ensureDependencies((p) => cb({ ...p, percent: 30 }));
      if (!backendOk) errors.push('Backend dependency installation failed');
    } else if (hasBackendDeps) {
      cb({ stage: 'backend-deps', status: 'done', message: 'Backend dependencies already installed', percent: 30 });
    } else {
      cb({ stage: 'backend-deps', status: 'error', message: 'Backend dependencies missing and npm unavailable', percent: 30 });
      errors.push('Backend deps missing (no npm, no internet)');
    }

    // Step 3: Frontend dependencies (skip if offline + existing)
    if (npmAvailable && !hasFrontendDeps) {
      cb({ stage: 'frontend-deps', status: 'running', message: 'Installing frontend dependencies...', percent: 35 });
      const frontendOk = await this.ensureFrontendDependencies((p) => cb({ ...p, percent: 55 }));
      if (!frontendOk) errors.push('Frontend dependency installation failed');
    } else if (hasFrontendDeps) {
      cb({ stage: 'frontend-deps', status: 'done', message: 'Frontend dependencies already installed', percent: 55 });
    } else {
      cb({ stage: 'frontend-deps', status: 'warning', message: 'Frontend dependencies missing — dashboard may not work', percent: 55 });
    }

    // Step 4: Build frontend (skip if dist already exists)
    const distDir = frontendDir ? path.join(frontendDir, 'dist') : null;
    const hasDistBuilt = distDir && fs.existsSync(distDir) && fs.existsSync(path.join(distDir, 'index.html'));
    if (hasFrontendDeps && !hasDistBuilt && npmAvailable) {
      cb({ stage: 'frontend-build', status: 'running', message: 'Building frontend dashboard...', percent: 60 });
      const buildOk = await this.buildFrontend((p) => cb({ ...p, percent: 80 }));
      if (!buildOk) errors.push('Frontend build failed');

      // Step 5: Copy dist to backend
      if (buildOk) {
        cb({ stage: 'copy-dist', status: 'running', message: 'Copying dashboard files...', percent: 85 });
        this.copyFrontendDist((p) => cb({ ...p, percent: 90 }));
      }
    } else if (hasDistBuilt) {
      cb({ stage: 'frontend-build', status: 'done', message: 'Frontend already built', percent: 80 });
      cb({ stage: 'copy-dist', status: 'running', message: 'Copying dashboard files...', percent: 85 });
      this.copyFrontendDist((p) => cb({ ...p, percent: 90 }));
    }

    // Step 6: Generate .env if needed
    cb({ stage: 'env-config', status: 'running', message: 'Ensuring configuration...', percent: 92 });
    ensureEnvFile(this.backendDir, {
      backendPort: this.backendPort,
      sfuPort: this.sfuPort,
      mongoUri: this.mongoUri,
    });
    cb({ stage: 'env-config', status: 'done', message: 'Configuration ready', percent: 95 });

    const ok = errors.length === 0;
    cb({ stage: 'complete', status: ok ? 'done' : 'error', message: ok ? 'All dependencies ready' : `Setup completed with errors: ${errors.join('; ')}`, percent: 100 });

    return { ok, errors };
  }

  /** Check if npm is available on the system */
  async _checkNpmAvailable() {
    return new Promise((resolve) => {
      const npm = spawn(npmCmd(), ['--version'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: process.platform === 'win32',
      });
      npm.on('exit', (code) => resolve(code === 0));
      npm.on('error', () => resolve(false));
    });
  }
}

// Export for testing
ProcessManager.STATE = STATE;
ProcessManager.DEFAULTS = DEFAULTS;
ProcessManager.isPortAvailable = isPortAvailable;
ProcessManager.findAvailablePort = findAvailablePort;
ProcessManager.Service = Service;
ProcessManager.resolveFrontendDir = resolveFrontendDir;
ProcessManager.resolveBackendDir = resolveBackendDir;
ProcessManager.isPackaged = isPackaged;
ProcessManager.resolveNodeExe = resolveNodeExe;
ProcessManager.npmCmd = npmCmd;
ProcessManager.npxCmd = npxCmd;
ProcessManager.ensureEnvFile = ensureEnvFile;
ProcessManager.ensureFrontendCopy = ensureFrontendCopy;
ProcessManager.ensureSfuDeps = ensureSfuDeps;
ProcessManager.resolveEnvPath = resolveEnvPath;

module.exports = ProcessManager;
