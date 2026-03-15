/**
 * Icywall LockStep — Windows Service Manager
 *
 * Installs, uninstalls, starts, stops, and monitors the Backend and SFU
 * as native Windows services using `sc.exe`. Services run independently
 * of the Electron app — they persist across reboots and app restarts.
 *
 * Architecture:
 *   • Each service is a "node.exe <script>" command wrapped by a tiny
 *     Node-based service wrapper (win-svc-wrapper.js) that speaks the
 *     Windows Service Control Manager protocol via `node-windows`-style
 *     event handling OR a simple self-contained approach using `child_process`.
 *   • We bundle a lightweight wrapper script that the service runs.
 *   • sc.exe is used for native service management (always available on Windows).
 *
 * Service names:
 *   • LabMonitorBackend  — Express API server (:4000)
 *   • LabMonitorSFU      — Mediasoup SFU server (:4002)
 */

const { execSync, execFileSync, spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const EventEmitter = require('events');
const { createLogger } = require('./logger');

const log = createLogger('ServiceManager');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const SERVICE_PREFIX = 'LabMonitor';
const SERVICES = {
  backend: {
    name: `${SERVICE_PREFIX}Backend`,
    displayName: 'Icywall LockStep Backend API',
    description: 'Icywall LockStep backend server — Express API, WebSocket gateway, and dashboard.',
    script: 'index.js',
    portEnv: 'PORT',
  },
  sfu: {
    name: `${SERVICE_PREFIX}SFU`,
    displayName: 'Icywall LockStep SFU Server',
    description: 'Icywall LockStep Mediasoup SFU — screen broadcast relay.',
    script: path.join('sfu', 'server.js'),
    portEnv: 'PORT',
  },
};

const RECOVERY_ACTIONS = 'restart/5000/restart/10000/restart/30000';
// On 1st failure restart after 5s, 2nd after 10s, 3rd after 30s
const RECOVERY_RESET_PERIOD = 86400; // Reset failure count after 24h

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const isWin = process.platform === 'win32';

function execSilent(cmd, opts = {}) {
  try {
    return execSync(cmd, { encoding: 'utf-8', windowsHide: true, ...opts }).trim();
  } catch (err) {
    return null;
  }
}

/**
 * Run sc.exe directly (no shell) to avoid quoting issues with paths that
 * contain spaces.  Returns the stdout string on success, null on failure.
 */
function scExec(args) {
  try {
    return execFileSync('sc.exe', args, {
      encoding: 'utf-8',
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Check whether the current process has administrator privileges.
 * Uses `net session` which only succeeds when elevated.
 */
function isElevated() {
  if (!isWin) return true; // Non-Windows: no elevation concept
  try {
    execSync('net session', { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Query a Windows service state via `sc query`.
 * Returns: 'RUNNING', 'STOPPED', 'START_PENDING', 'STOP_PENDING', 'NOT_FOUND', or 'UNKNOWN'
 */
function queryServiceState(serviceName) {
  if (!isWin) return 'NOT_FOUND';
  const output = execSilent(`sc query "${serviceName}"`);
  if (!output) return 'NOT_FOUND';
  const match = output.match(/STATE\s+:\s+\d+\s+(\w+)/);
  return match ? match[1] : 'UNKNOWN';
}

/**
 * Check if a service is installed (exists in SCM).
 */
function isServiceInstalled(serviceName) {
  const state = queryServiceState(serviceName);
  return state !== 'NOT_FOUND';
}

// ---------------------------------------------------------------------------
// Async helpers — avoid blocking the Electron main thread
// ---------------------------------------------------------------------------
function queryServiceStateAsync(serviceName) {
  if (!isWin) return Promise.resolve('NOT_FOUND');
  return new Promise((resolve) => {
    execFile('sc.exe', ['query', serviceName], { windowsHide: true, timeout: 5000, encoding: 'utf-8' }, (err, stdout) => {
      if (err) return resolve('NOT_FOUND');
      const match = stdout.match(/STATE\s+:\s+\d+\s+(\w+)/);
      resolve(match ? match[1] : 'UNKNOWN');
    });
  });
}

function scExecAsync(args) {
  return new Promise((resolve) => {
    execFile('sc.exe', args, { windowsHide: true, timeout: 10000, encoding: 'utf-8' }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(stdout.trim());
    });
  });
}

function isElevatedAsync() {
  if (!isWin) return Promise.resolve(true);
  return new Promise((resolve) => {
    execFile('net', ['session'], { windowsHide: true, timeout: 5000 }, (err) => {
      resolve(!err);
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolve the Node.js executable path.
 * In packaged mode, use the bundled Electron node; in dev, use system node.
 */
function resolveNodeExe() {
  // For packaged Electron apps, process.execPath points to the Electron executable.
  // We need actual Node.js for running scripts as services.
  // First check for a bundled node.exe
  const resourcesPath = process.resourcesPath || '';
  const bundledPortable = path.join(resourcesPath, 'portable', 'node.exe');
  if (fs.existsSync(bundledPortable)) return bundledPortable;

  const bundledNode = path.join(resourcesPath, 'node.exe');
  if (fs.existsSync(bundledNode)) return bundledNode;

  // Check system PATH for node.exe
  if (isWin) {
    const systemNode = execSilent('where node.exe');
    if (systemNode) return systemNode.split('\n')[0].trim();
  } else {
    const systemNode = execSilent('which node');
    if (systemNode) return systemNode;
  }

  // Fallback to process.execPath — works in both dev and packaged mode
  // (service wrapper .bat sets ELECTRON_RUN_AS_NODE=1 automatically)
  return process.execPath;
}

/**
 * Resolve the backend directory path.
 */
function resolveBackendDir() {
  const packaged = path.join(process.resourcesPath || '', 'backend');
  if (fs.existsSync(packaged)) return packaged;
  return path.resolve(__dirname, '..', '..', '..', 'backend');
}

/**
 * Build the environment block string for the service wrapper.
 */
function buildEnvString(backendDir, overrides = {}) {
  const envPath = path.join(backendDir, '.env');
  const env = {};

  // Load from .env file
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, 'utf-8');
    for (const line of content.split('\n')) {
      const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (m) env[m[1]] = m[2];
    }
  }

  // Apply overrides
  Object.assign(env, overrides);

  return env;
}

// ---------------------------------------------------------------------------
// Service wrapper script generator
// ---------------------------------------------------------------------------
/**
 * Creates a wrapper batch script that runs the Node.js service.
 * This is what the Windows Service actually executes.
 * The wrapper restarts the Node process if it crashes.
 */
function createServiceWrapper(wrapperPath, opts) {
  const { nodeExe, scriptPath, cwd, envVars, serviceName } = opts;

  // Build env SET lines
  const envLines = Object.entries(envVars || {})
    .map(([k, v]) => `set "${k}=${v}"`)
    .join('\r\n');

  // Create a wrapper .js script that handles service lifecycle
  // and auto-restarts the target process
  const jsWrapperPath = wrapperPath.replace(/\.bat$/i, '.js');

  const jsContent = `/**
 * Icywall LockStep Windows Service Wrapper — ${serviceName}
 * Auto-generated. Do not edit manually.
 *
 * Runs the target script and restarts it on crash.
 * Handles SIGTERM/SIGINT for graceful shutdown.
 */
const { spawn } = require('child_process');
const path = require('path');

const NODE_EXE = ${JSON.stringify(nodeExe)};
const SCRIPT = ${JSON.stringify(scriptPath)};
const CWD = ${JSON.stringify(cwd)};
const SERVICE = ${JSON.stringify(serviceName)};

const MAX_RESTARTS = 100;
const MIN_RESTART_DELAY = 2000;
const MAX_RESTART_DELAY = 60000;

let child = null;
let restartCount = 0;
let stopping = false;
let restartTimer = null;

function timestamp() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

function log(msg) {
  console.log('[' + timestamp() + '] [' + SERVICE + '] ' + msg);
}

function startChild() {
  if (stopping) return;

  log('Starting: ' + NODE_EXE + ' ' + SCRIPT);
  child = spawn(NODE_EXE, [SCRIPT], {
    cwd: CWD,
    stdio: 'inherit',
    windowsHide: true,
    env: process.env,
  });

  child.on('exit', function(code, signal) {
    child = null;
    if (stopping) {
      log('Service stopped (code=' + code + ')');
      process.exit(0);
      return;
    }

    restartCount++;
    if (restartCount > MAX_RESTARTS) {
      log('Max restarts exceeded (' + MAX_RESTARTS + '). Giving up.');
      process.exit(1);
      return;
    }

    var delay = Math.min(MIN_RESTART_DELAY * Math.pow(1.5, restartCount - 1), MAX_RESTART_DELAY);
    log('Process exited (code=' + code + ', signal=' + signal + '). Restarting in ' + Math.round(delay) + 'ms (attempt ' + restartCount + ')');
    restartTimer = setTimeout(startChild, delay);
  });

  child.on('error', function(err) {
    log('Spawn error: ' + err.message);
  });

  // Reset restart count after 5 minutes of stable running
  setTimeout(function() {
    if (child && !stopping) {
      restartCount = 0;
    }
  }, 300000);
}

function shutdown() {
  if (stopping) return;
  stopping = true;
  log('Shutting down...');

  if (restartTimer) clearTimeout(restartTimer);

  if (child) {
    try {
      // Send SIGTERM on Unix, taskkill on Windows
      if (process.platform === 'win32') {
        try { require('child_process').execSync('taskkill /PID ' + child.pid + ' /T /F', { windowsHide: true }); } catch(e) {}
      } else {
        child.kill('SIGTERM');
      }
    } catch(e) {}

    // Force kill after 10s
    setTimeout(function() {
      if (child) {
        try {
          if (process.platform === 'win32') {
            require('child_process').execSync('taskkill /PID ' + child.pid + ' /T /F', { windowsHide: true, timeout: 5000 });
          } else {
            child.kill('SIGKILL');
          }
        } catch(e) {}
      }
      process.exit(0);
    }, 10000);
  } else {
    process.exit(0);
  }
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGBREAK', shutdown); // Windows Ctrl+Break

startChild();
`;

  fs.writeFileSync(jsWrapperPath, jsContent, 'utf-8');

  // Create batch file that sets environment and runs the JS wrapper
  const batContent = `@echo off
REM Icywall LockStep Windows Service Wrapper — ${serviceName}
REM Auto-generated. Do not edit manually.

cd /d "${cwd}"
${envLines}
set "NODE_ENV=production"
set "ELECTRON_RUN_AS_NODE=1"
"${nodeExe}" "${jsWrapperPath}"
`;

  fs.writeFileSync(wrapperPath, batContent, 'utf-8');
  log.info(`Service wrapper created: ${wrapperPath}`);
  return { bat: wrapperPath, js: jsWrapperPath };
}

// ---------------------------------------------------------------------------
// ServiceManager class
// ---------------------------------------------------------------------------
class ServiceManager extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.backendDir = opts.backendDir || resolveBackendDir();
    this.backendPort = opts.backendPort || 4000;
    this.sfuPort = opts.sfuPort || 4002;
    this.mongoUri = opts.mongoUri || 'mongodb://localhost:27017/labmonitor';
    this.nodeExe = opts.nodeExe || resolveNodeExe();

    // Service wrapper directory
    this.wrapperDir = path.join(this.backendDir, '.service-wrappers');
  }

  // -----------------------------------------------------------------------
  // Status queries
  // -----------------------------------------------------------------------

  /**
   * Get the state of all managed services.
   * @returns {{ backend: ServiceStatus, sfu: ServiceStatus }}
   */
  async getStatus() {
    return {
      backend: await this._getServiceStatus('backend'),
      sfu: await this._getServiceStatus('sfu'),
    };
  }

  async _getServiceStatus(key) {
    const svc = SERVICES[key];
    const state = isWin ? await queryServiceStateAsync(svc.name) : 'NOT_FOUND';

    return {
      name: svc.displayName,
      serviceName: svc.name,
      installed: state !== 'NOT_FOUND',
      state: this._mapState(state),
      windowsState: state,
    };
  }

  _mapState(winState) {
    switch (winState) {
      case 'RUNNING': return 'running';
      case 'STOPPED': return 'stopped';
      case 'START_PENDING': return 'starting';
      case 'STOP_PENDING': return 'stopping';
      case 'PAUSED': return 'paused';
      case 'NOT_FOUND': return 'not-installed';
      default: return 'unknown';
    }
  }

  /**
   * Check if services are installed.
   */
  isInstalled() {
    if (!isWin) return false;
    return isServiceInstalled(SERVICES.backend.name);
  }

  // -----------------------------------------------------------------------
  // Install services
  // -----------------------------------------------------------------------

  /**
   * Install the Backend and SFU as Windows services.
   * Requires administrator privileges.
   * @returns {{ ok: boolean, errors: string[] }}
   */
  async install(progressCb) {
    if (!isWin) {
      return { ok: false, errors: ['Windows services are only supported on Windows'] };
    }

    if (!(await isElevatedAsync())) {
      return {
        ok: false,
        errors: ['Administrator privileges required. Right-click the app and select "Run as Administrator", then try again.'],
      };
    }

    const cb = progressCb || (() => {});
    const errors = [];

    try {
      // Ensure wrapper directory exists
      fs.mkdirSync(this.wrapperDir, { recursive: true });

      // Build environment
      const env = buildEnvString(this.backendDir, {
        PORT: String(this.backendPort),
        MONGODB_URI: this.mongoUri,
        NODE_ENV: 'production',
      });

      // Install Backend service
      cb({ stage: 'install-backend', status: 'running', message: 'Installing Backend service...' });
      const backendResult = await this._installService('backend', {
        envVars: { ...env, PORT: String(this.backendPort) },
      });
      if (!backendResult.ok) {
        errors.push(`Backend: ${backendResult.error}`);
        cb({ stage: 'install-backend', status: 'error', message: backendResult.error });
      } else {
        cb({ stage: 'install-backend', status: 'done', message: 'Backend service installed' });
      }

      // Install SFU service
      const sfuScript = path.join(this.backendDir, SERVICES.sfu.script);
      if (fs.existsSync(sfuScript)) {
        cb({ stage: 'install-sfu', status: 'running', message: 'Installing SFU service...' });
        const sfuResult = await this._installService('sfu', {
          envVars: { ...env, PORT: String(this.sfuPort) },
        });
        if (!sfuResult.ok) {
          errors.push(`SFU: ${sfuResult.error}`);
          cb({ stage: 'install-sfu', status: 'error', message: sfuResult.error });
        } else {
          cb({ stage: 'install-sfu', status: 'done', message: 'SFU service installed' });
        }
      } else {
        cb({ stage: 'install-sfu', status: 'done', message: 'SFU not available — skipped' });
      }

      // Configure recovery (auto-restart)
      cb({ stage: 'configure-recovery', status: 'running', message: 'Configuring auto-recovery...' });
      await this._configureRecovery(SERVICES.backend.name);
      await this._configureRecovery(SERVICES.sfu.name);
      cb({ stage: 'configure-recovery', status: 'done', message: 'Auto-recovery configured' });

      // Start services
      cb({ stage: 'start-services', status: 'running', message: 'Starting services...' });
      await this.startAll();
      cb({ stage: 'start-services', status: 'done', message: 'Services started' });

      return { ok: errors.length === 0, errors };
    } catch (err) {
      log.error('Service installation failed', { error: err.message });
      return { ok: false, errors: [err.message] };
    }
  }

  async _installService(key, opts) {
    const svc = SERVICES[key];
    const scriptPath = path.join(this.backendDir, svc.script);

    if (!fs.existsSync(scriptPath)) {
      return { ok: false, error: `Script not found: ${scriptPath}` };
    }

    // Remove existing service first if present
    const existingState = await queryServiceStateAsync(svc.name);
    if (existingState !== 'NOT_FOUND') {
      log.info(`Removing existing service: ${svc.name}`);
      await scExecAsync(['stop', svc.name]);
      await scExecAsync(['delete', svc.name]);
      // Wait for deletion to complete (non-blocking)
      for (let i = 0; i < 10; i++) {
        if ((await queryServiceStateAsync(svc.name)) === 'NOT_FOUND') break;
        await sleep(1000);
      }
    }

    // Create wrapper
    const wrapperBat = path.join(this.wrapperDir, `${svc.name}-wrapper.bat`);
    createServiceWrapper(wrapperBat, {
      nodeExe: this.nodeExe,
      scriptPath: svc.script,
      cwd: this.backendDir,
      envVars: opts.envVars,
      serviceName: svc.name,
    });

    // Create the service using sc.exe (non-blocking) to avoid
    // quoting issues when paths contain spaces (e.g. C:\Program Files\...).
    const binPath = `cmd.exe /c "${wrapperBat}"`;
    const scResult = await scExecAsync([
      'create', svc.name,
      `binPath=`, binPath,
      'start=', 'auto',
      `DisplayName=`, svc.displayName,
    ]);

    if (scResult === null) {
      return { ok: false, error: `sc create failed for ${svc.name}. Ensure the app is running as Administrator.` };
    }

    // Set description
    await scExecAsync(['description', svc.name, svc.description]);

    log.info(`Service installed: ${svc.name}`, { binPath });
    return { ok: true };
  }

  // -----------------------------------------------------------------------
  // Configure auto-recovery
  // -----------------------------------------------------------------------

  async _configureRecovery(serviceName) {
    if (!isWin) return;
    // sc failure <name> reset= <seconds> actions= restart/<ms>/restart/<ms>/restart/<ms>
    await scExecAsync(['failure', serviceName, `reset=`, String(RECOVERY_RESET_PERIOD), `actions=`, RECOVERY_ACTIONS]);
    log.info(`Recovery configured for ${serviceName}: ${RECOVERY_ACTIONS}`);
  }

  // -----------------------------------------------------------------------
  // Uninstall services
  // -----------------------------------------------------------------------

  /**
   * Uninstall both services.
   * @returns {{ ok: boolean, errors: string[] }}
   */
  async uninstall(progressCb) {
    if (!isWin) {
      return { ok: false, errors: ['Windows services are only supported on Windows'] };
    }

    if (!(await isElevatedAsync())) {
      return {
        ok: false,
        errors: ['Administrator privileges required. Right-click the app and select "Run as Administrator", then try again.'],
      };
    }

    const cb = progressCb || (() => {});
    const errors = [];

    for (const key of ['backend', 'sfu']) {
      const svc = SERVICES[key];
      cb({ stage: `uninstall-${key}`, status: 'running', message: `Stopping & removing ${svc.displayName}...` });

      try {
        await scExecAsync(['stop', svc.name]);

        // Wait for stop (non-blocking)
        for (let i = 0; i < 15; i++) {
          const state = await queryServiceStateAsync(svc.name);
          if (state === 'STOPPED' || state === 'NOT_FOUND') break;
          await sleep(1000);
        }

        const stillInstalled = (await queryServiceStateAsync(svc.name)) !== 'NOT_FOUND';
        if (stillInstalled) {
          const delResult = await scExecAsync(['delete', svc.name]);
          if (delResult === null) {
            errors.push(`Failed to delete ${svc.name}`);
            cb({ stage: `uninstall-${key}`, status: 'error', message: `Failed to remove ${svc.displayName}` });
            continue;
          }
        }

        cb({ stage: `uninstall-${key}`, status: 'done', message: `${svc.displayName} removed` });
      } catch (err) {
        errors.push(`${svc.displayName}: ${err.message}`);
        cb({ stage: `uninstall-${key}`, status: 'error', message: err.message });
      }
    }

    // Clean up wrapper files
    try {
      if (fs.existsSync(this.wrapperDir)) {
        fs.rmSync(this.wrapperDir, { recursive: true, force: true });
      }
    } catch (e) {
      log.warn('Could not clean wrapper directory', { error: e.message });
    }

    return { ok: errors.length === 0, errors };
  }

  // -----------------------------------------------------------------------
  // Start / Stop / Restart
  // -----------------------------------------------------------------------

  async startAll() {
    if (!isWin) return;
    await this._startService(SERVICES.backend.name);
    const sfuState = await queryServiceStateAsync(SERVICES.sfu.name);
    if (sfuState !== 'NOT_FOUND') {
      await this._startService(SERVICES.sfu.name);
    }
    this.emit('stateChange', { action: 'startAll' });
  }

  async stopAll() {
    if (!isWin) return;
    await this._stopService(SERVICES.sfu.name);
    await this._stopService(SERVICES.backend.name);
    this.emit('stateChange', { action: 'stopAll' });
  }

  async restartAll() {
    await this.stopAll();
    await sleep(2000);
    await this.startAll();
  }

  async restartService(key) {
    const svc = SERVICES[key === 'Backend' ? 'backend' : 'sfu'];
    if (!svc) return;
    await this._stopService(svc.name);
    await sleep(2000);
    await this._startService(svc.name);
    this.emit('stateChange', { action: 'restart', service: key });
  }

  async _startService(serviceName) {
    if (!isWin) return;
    const state = await queryServiceStateAsync(serviceName);
    if (state === 'RUNNING' || state === 'START_PENDING') return;
    log.info(`Starting service: ${serviceName}`);
    await scExecAsync(['start', serviceName]);
  }

  async _stopService(serviceName) {
    if (!isWin) return;
    const state = await queryServiceStateAsync(serviceName);
    if (state === 'STOPPED' || state === 'NOT_FOUND') return;
    log.info(`Stopping service: ${serviceName}`);
    await scExecAsync(['stop', serviceName]);
  }
}

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------
ServiceManager.SERVICES = SERVICES;
ServiceManager.queryServiceState = queryServiceState;
ServiceManager.isServiceInstalled = isServiceInstalled;
ServiceManager.resolveNodeExe = resolveNodeExe;
ServiceManager.isElevated = isElevated;

module.exports = ServiceManager;
