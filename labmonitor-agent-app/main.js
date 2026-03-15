// ============================================================================
// SINGLE INSTANCE LOCK - MUST BE FIRST THING IN THE FILE
// ============================================================================
const { app, BrowserWindow, ipcMain, Tray, Menu, globalShortcut, nativeImage, dialog, shell, session, safeStorage } = require('electron');
// NOTE: editable marker to verify file write permissions

// --- Memory Safety: cap V8 heap to prevent runaway memory usage ---
// Without this, each Electron process can grow to 10+ GB on macOS.
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=256 --expose-gc --optimize-for-size');

// --- Performance: reduce GPU/renderer overhead for background agent ---
app.commandLine.appendSwitch('disable-gpu-compositing');
app.commandLine.appendSwitch('disable-software-rasterizer');
// Limit renderer process memory to prevent bloat on lab machines
app.commandLine.appendSwitch('renderer-process-limit', '2');
// Reduce animation/paint overhead since the agent window is mostly hidden
app.commandLine.appendSwitch('wm-window-animations-disabled');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
// Lower IPC overhead with fewer renderer processes
app.commandLine.appendSwitch('disable-renderer-backgrounding');

// Service / background mode detection (before single instance lock)
// --service flag: Windows Service (NSIS sc create) — runs in Session 0 (SYSTEM), fully headless.
// --hidden --autostart: background autostart via scheduled tasks / registry / login items.
// ALL background-mode instances skip the single-instance lock so the user can always open
// the UI by double-clicking the desktop shortcut or running `icywall-open` from a terminal.
const _isServiceModeEarly = process.argv.includes('--service') ||
  (process.argv.includes('--hidden') && process.argv.includes('--autostart'));

// Request single instance lock IMMEDIATELY before any other code runs.
// Background instances (service / autostart) skip the lock — they are headless workers and
// must NOT prevent the user from opening the UI to configure the agent or view status.
const gotTheLock = _isServiceModeEarly ? true : app.requestSingleInstanceLock();

if (!gotTheLock) {
  console.log('⚠️ Another instance is already running. Exiting immediately...');
  app.quit();
  process.exit(0);
}

// ============================================================================
// IMPORTS AND SETUP (only runs if we got the lock)
// ============================================================================
const { v4: uuidv4 } = require('uuid');

// ---------------------------------------------------------------------------
// Extracted Modules — see ./modules/ for implementations
// ---------------------------------------------------------------------------
const _modules = require('./modules');
const _shortcutsModule = _modules.shortcuts;
const _shellUtils = _modules.shellUtils;
const _validation = _modules.validation;
const _loggingModule = _modules.logging;
const _tokenManager = _modules.tokenManager;
const _signatureVerifier = _modules.signatureVerifier;
const _networking = _modules.networking;

// Shortcut aliases (preserving original function names for all call sites)
function registerShortcutFor(feature, accelerator, callback) {
  return _shortcutsModule.registerFor(feature, accelerator, callback);
}
function unregisterShortcutsFor(feature) {
  return _shortcutsModule.unregisterFor(feature);
}
const _shortcutRegistry = _shortcutsModule._registry;

// Import security module for protected agent
const security = require('./security');

// Monkey-patch child_process to auto-register spawned children with socketService for cleanup
try {
  const childProcess = require('child_process');
  if (!global._pendingChildRegs) global._pendingChildRegs = [];
  const origSpawn = childProcess.spawn;
  const origExec = childProcess.exec;
  const origFork = childProcess.fork;

  function registerChildIfPossible(proc) {
    try {
      if (!proc || typeof proc.kill !== 'function') return;
      if (global && global.socketService && typeof global.socketService.registerChild === 'function') {
        global.socketService.registerChild(proc);
      } else {
        global._pendingChildRegs.push(proc);
      }
    } catch (e) {}
  }

  childProcess.spawn = function() {
    const proc = origSpawn.apply(this, arguments);
    registerChildIfPossible(proc);
    return proc;
  };

  childProcess.exec = function() {
    const ret = origExec.apply(this, arguments);
    // exec returns a ChildProcess as well
    registerChildIfPossible(ret);
    return ret;
  };

  childProcess.fork = function() {
    const proc = origFork.apply(this, arguments);
    registerChildIfPossible(proc);
    return proc;
  };
} catch (e) {
  console.warn('Failed to monkey-patch child_process for auto-registration:', e && e.message ? e.message : e);
}

// If CI or installer sets this env var, we skip signature enforcement (beta builds)
// SECURITY: Only allow in non-production AND non-packaged builds
if (process.env.LABMONITOR_SKIP_SIGNATURE_ENFORCEMENT === 'true') {
  if (process.env.NODE_ENV === 'production' || app.isPackaged) {
    console.error('❌ LABMONITOR_SKIP_SIGNATURE_ENFORCEMENT is NOT allowed in production/packaged builds — ignoring');
    delete process.env.LABMONITOR_SKIP_SIGNATURE_ENFORCEMENT;
  } else {
    console.warn('⚠️ LABMONITOR_SKIP_SIGNATURE_ENFORCEMENT is set — signature verification will be skipped for this run');
  }
}

// Run basic integrity and signature checks as early as possible
try {
  if (typeof security.checkFileIntegrity === 'function') {
    const ok = security.checkFileIntegrity();
    if (!ok) {
      console.error('❌ File integrity check failed - aborting startup');
      process.exit(1);
    }
  }
  if (typeof security.verifyCodeSignature === 'function') {
    const sigOk = security.verifyCodeSignature();
    if (!sigOk) {
      console.error('❌ Code signature verification failed - aborting startup');
      process.exit(1);
    }
  }
} catch (e) {
  console.error('Error while performing early security checks:', e && e.message ? e.message : String(e));
  // Fail-safe: continue only if in development
  if (process.env.NODE_ENV === 'production') process.exit(1);
}

// Forward declarations for windows
var mainWindow = null;
var setupWizardWindow = null;

// Detect service mode (--service flag set by Windows SCM via NSIS installer)
const _isServiceMode = process.argv.includes('--service');

// Detect if running with admin/elevated privileges (Windows)
let _isRunningElevated = false;
if (process.platform === 'win32') {
  try {
    require('child_process').execSync('net session >nul 2>&1', { timeout: 3000 });
    _isRunningElevated = true;
  } catch (_) {
    _isRunningElevated = false;
  }
}

// Log privilege level for debugging
if (process.platform === 'win32') {
  console.log(`Agent startup: elevated=${_isRunningElevated}, service=${_isServiceMode}, args=${process.argv.slice(1).join(' ')}`);
}

// NOTE: Auto-elevation via scheduled task was removed because the scheduled task
// runs with --hidden --autostart flags which force background mode. When a user
// double-clicks the agent to access Settings or Setup Wizard, auto-elevation would
// relaunch as hidden and the user would never see any UI. Instead:
// - Service handles auto-start on boot (headless, SYSTEM, Session 0)
// - Scheduled tasks handle auto-start on logon (user session, hidden mode)
// - User double-click runs normally with full UI (may lack admin rights for
//   IFEO/firewall but everything else works fine)

// Handle second instance attempt - show the agent window so user can interact
// This fires when: user opens shortcut, runs `icywall-open`, or passes --open-ui flag
app.on('second-instance', (event, commandLine, workingDirectory) => {
  const args = Array.isArray(commandLine) ? commandLine : [];
  const isOpenRequest = args.includes('--open-ui') || args.includes('--show') ||
    (!args.includes('--hidden') && !args.includes('--autostart') && !args.includes('--service') && !args.includes('--headless'));
  const isSetupReopen = args.includes('--setup');
  console.log('🔒 Second instance detected - showing agent window (open-request=' + isOpenRequest + ', setup=' + isSetupReopen + ')');

  // --setup flag: re-open setup wizard to reconfigure backend URL
  if (isSetupReopen) {
    try {
      if (setupWizardWindow && !setupWizardWindow.isDestroyed()) {
        setupWizardWindow.show();
        setupWizardWindow.focus();
      } else {
        createSetupWizard();
      }
    } catch (e) { console.error('Failed to open setup wizard:', e); }
    return;
  }

  // Helper: bring a window to front reliably on Windows
  function bringToFront(win) {
    if (!win || win.isDestroyed()) return;
    win.show();
    win.setSkipTaskbar(false);
    win.focus();
    if (process.platform === 'win32') {
      win.setAlwaysOnTop(true);
      setTimeout(() => { if (win && !win.isDestroyed()) win.setAlwaysOnTop(false); }, 600);
    }
  }

  // Priority: show setup wizard if in progress, then main window, then login
  if (setupWizardWindow && !setupWizardWindow.isDestroyed()) {
    bringToFront(setupWizardWindow);
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    bringToFront(mainWindow);
  } else if (loginWindow && !loginWindow.isDestroyed()) {
    bringToFront(loginWindow);
  } else {
    // No window open — always create one so the user can interact with the agent
    const setupDone = store && store.get('setupCompleted', false);
    if (setupDone) {
      try {
        createMainWindow();
        if (mainWindow && !mainWindow.isDestroyed()) bringToFront(mainWindow);
      } catch (e) {
        try { createLoginWindow(); } catch (e2) { console.error('Failed to create any window:', e2); }
      }
    } else {
      try { createLoginWindow(); } catch (e) { console.error('Failed to create login window:', e); }
    }
  }
});

// ============================================================================
// SECURITY: Content Security Policy & Headers
// ============================================================================

const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss: http: https: blob:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

function setupSecurityHeaders() {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [CSP_POLICY],
        'X-Content-Type-Options': ['nosniff'],
        'X-Frame-Options': ['DENY'],
        'X-XSS-Protection': ['1; mode=block']
      }
    });
  });
  console.log('✅ Security headers configured');
}

function blockDevTools(window) {
  if (process.env.NODE_ENV === 'production') {
    window.webContents.on('devtools-opened', () => {
      window.webContents.closeDevTools();
      console.warn('🚫 DevTools blocked in production');
    });
    window.webContents.on('before-input-event', (event, input) => {
      if ((input.control && input.shift && input.key.toLowerCase() === 'i') ||
          (input.control && input.shift && input.key.toLowerCase() === 'j') ||
          (input.key === 'F12')) {
        event.preventDefault();
      }
    });
  }
}

// Global enforcement for newly created BrowserWindows
app.on('browser-window-created', (event, window) => {
  try {
    // Always block devtools in production
    if (process.env.NODE_ENV === 'production') {
      window.webContents.on('devtools-opened', () => {
        window.webContents.closeDevTools();
      });
    }

    // Detect insecure webPreferences at runtime and fail-safe in production
    const prefs = window.webContents.getLastWebPreferences ? window.webContents.getLastWebPreferences() : window.webContents.getWebPreferences ? window.webContents.getWebPreferences() : null;
    if (prefs) {
      if (process.env.NODE_ENV === 'production') {
        if (prefs.nodeIntegration === true || prefs.enableRemoteModule === true || prefs.webviewTag === true || prefs.contextIsolation === false) {
          console.error('❌ Insecure BrowserWindow preferences detected in production:', prefs);
          dialog.showErrorBox('Security Violation', 'Insecure window configuration detected. The application will exit.');
          app.quit();
          process.exit(1);
        }
      }
    }

    // Attach diagnostic listeners to capture renderer console messages and
    // load/crash events into the main agent logfile for post-mortem analysis.
    try {
      const wc = window.webContents;
      if (wc) {
        wc.on('console-message', (event, level, message, line, sourceId) => {
          try { logToFile(`Renderer console [level=${level}] ${sourceId}:${line} -> ${message}`); } catch (e) {}
        });

        wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
          try { logToFile(`Renderer failed to load: code=${errorCode} desc=${errorDescription} url=${validatedURL} mainFrame=${!!isMainFrame}`); } catch (e) {}
        });

        wc.on('render-process-gone', (event, details) => {
          try { logToFile(`Renderer process gone: reason=${details.reason} exitCode=${details.exitCode || 'N/A'}`); } catch (e) {}
        });

        wc.on('crashed', () => { try { logToFile('Renderer process crashed'); } catch (e) {} });
      }
    } catch (e) {}
  } catch (err) {
    console.warn('⚠️ Error enforcing BrowserWindow security:', err && err.message ? err.message : String(err));
  }
});

function preventUntrustedNavigation(window) {
  window.webContents.on('will-navigate', (event, navigationUrl) => {
    try {
      const parsedUrl = new URL(navigationUrl);
      if (parsedUrl.protocol !== 'file:') {
        console.warn(`🚫 Blocked navigation to: ${navigationUrl}`);
        event.preventDefault();
      }
    } catch (e) {
      // Malformed URL (e.g. javascript:, data:) — block it
      console.warn(`🚫 Blocked malformed navigation: ${navigationUrl}`);
      event.preventDefault();
    }
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsedUrl = new URL(url);
      if (parsedUrl.protocol !== 'file:') {
        console.warn(`🚫 Blocked window.open to: ${url}`);
        return { action: 'deny' };
      }
      return { action: 'allow' };
    } catch (e) {
      console.warn(`🚫 Blocked malformed window.open: ${url}`);
      return { action: 'deny' };
    }
  });
}

function detectDebugger() {
  if (process.env.NODE_ENV === 'production') {
    const isDebuggerAttached = 
      typeof v8debug !== 'undefined' ||
      /--inspect/.test(process.execArgv.join(' ')) ||
      /--debug/.test(process.execArgv.join(' '));
    
    if (isDebuggerAttached) {
      console.error('⚠️ Debugger detected in production!');
      dialog.showErrorBox('Debug Mode Detected', 'This application cannot run in debug mode.');
      app.quit();
      process.exit(1);
    }
  }
}

// ============================================================================
// FILE SYSTEM SECURITY: Path Validation
// ============================================================================

function validateFilePath(filePath, mode = 'read') {
  try {
    const normalizedPath = path.normalize(filePath);
    const allowedPaths = mode === 'write' 
      ? [app.getPath('userData'), app.getPath('logs')]
      : [app.getPath('userData'), app.getPath('logs'), app.getPath('temp')];
    // Also allow read access to application resources (packaged app directory)
    // so packaged assets inside app.asar or the resources folder can be loaded.
    try {
      const appPath = app.getAppPath && app.getAppPath();
      const resourcesPath = process.resourcesPath || null;
      if (appPath) allowedPaths.push(path.normalize(appPath));
      if (resourcesPath) allowedPaths.push(path.normalize(resourcesPath));
    } catch (e) {}
    
    // Check if path is within allowed directories
    const isAllowed = allowedPaths.some(allowedPath =>
      normalizedPath.startsWith(path.normalize(allowedPath))
    );

    // If the path is within one of our explicitly allowed paths, allow read
    // operations immediately. For write operations we still run the dangerous
    // extension checks below. This permits packaged app resources (app.asar
    // and resources folder) to be read even when installed under system
    // directories like "C:\\Program Files".
    if (isAllowed && mode === 'read') {
      return true;
    }

    if (!isAllowed) {
      console.error(`🚫 File access denied (${mode}): ${normalizedPath}`);
      return false;
    }
    
    // Block dangerous file types
    const dangerousExtensions = ['.exe', '.dll', '.so', '.dylib', '.app', '.dmg', '.pkg'];
    const ext = path.extname(normalizedPath).toLowerCase();
    if (mode === 'write' && dangerousExtensions.includes(ext)) {
      console.error(`🚫 Dangerous file type blocked: ${ext}`);
      return false;
    }
    
    // Block path traversal attempts
    if (normalizedPath.includes('..')) {
      console.error(`🚫 Path traversal attempt blocked: ${normalizedPath}`);
      return false;
    }
    
    // Block access to sensitive system directories
    const blockedPaths = [
      '/etc',
      '/var',
      '/root',
      '/System',
      'C:\\Windows',
      'C:\\Program Files',
      '/usr/bin',
      '/usr/sbin',
      '.ssh',
      '.gnupg'
    ];
    
    const isBlocked = blockedPaths.some(blockedPath =>
      normalizedPath.toLowerCase().includes(blockedPath.toLowerCase())
    );
    
    if (isBlocked) {
      console.error(`🚫 System directory access blocked: ${normalizedPath}`);
      return false;
    }
    
    return true;
  } catch (error) {
    console.error('❌ File path validation error:', error);
    return false;
  }
}

// Load centralized configuration
const path = require('path');
const fs = require('fs');
let config = null;
try {
  const defaults = {
    URLS: { BACKEND_URL: 'http://localhost:4000', SFU_URL: 'http://localhost:4002' },
    AGENT: { REPORT_INTERVAL: 30000, COMMAND_POLL_INTERVAL: 5000, RETRY_ATTEMPTS: 3, RETRY_DELAY: 2000, LOG_LEVEL: 'INFO' }
  };

  // Load developer-supplied config (repo-level)
  let fileConfig = {};
  const configPath = path.join(__dirname, '..', 'labmonitor.config.js');
  if (fs.existsSync(configPath)) {
    try { fileConfig = require(configPath); console.log('✅ Loaded centralized config:', fileConfig && fileConfig.URLS && fileConfig.URLS.BACKEND_URL); } catch (e) { console.warn('⚠️ Failed to parse labmonitor.config.js:', e && e.message); }
  }

  // Load system installer-provided config (installer writes this file)
  let systemConfig = {};
  try {
    if (process.platform === 'win32') {
      const sysPath = path.join(process.env.ProgramData || 'C:\\ProgramData', 'LabMonitor', 'config.json');
      if (fs.existsSync(sysPath)) systemConfig = JSON.parse(fs.readFileSync(sysPath, 'utf8'));
    } else {
      // Linux/macOS: check multiple config locations in priority order
      const linuxConfigPaths = [
        process.env.ICYWALL_CONFIG_DIR ? path.join(process.env.ICYWALL_CONFIG_DIR, 'config.json') : null,
        process.env.ICYWALL_CONFIG_DIR ? path.join(process.env.ICYWALL_CONFIG_DIR, 'backend.json') : null,
        '/etc/icywall-lockstep/config.json',
        '/etc/icywall-lockstep/backend.json',
        '/etc/labmonitor/config.json',
        '/etc/labmonitor/backend.json',
      ].filter(Boolean);
      for (const sysPath of linuxConfigPaths) {
        try {
          if (fs.existsSync(sysPath)) {
            const parsed = JSON.parse(fs.readFileSync(sysPath, 'utf8'));
            // backend.json uses { backendUrl, sfuUrl } format — normalize to config format
            if (parsed.backendUrl && !parsed.URLS) {
              parsed.URLS = { BACKEND_URL: parsed.backendUrl, SFU_URL: parsed.sfuUrl || parsed.backendUrl.replace(/:4000/, ':4002') };
              if (parsed.labName) parsed.LAB_NAME = parsed.labName;
            }
            systemConfig = parsed;
            console.log('✅ Loaded system config from:', sysPath);
            break;
          }
        } catch (e) { console.warn('⚠️ Failed to parse ' + sysPath + ':', e && e.message); }
      }
    }
  } catch (e) { console.warn('⚠️ Failed to read system config:', e && e.message); }

  // Merge: defaults <- fileConfig <- systemConfig
  config = Object.assign({}, defaults, fileConfig || {}, systemConfig || {});

  // Expose convenient env fallbacks for ADMIN_IP and LAB_NAME if provided
  if (systemConfig && systemConfig.ADMIN_IP && !process.env.ADMIN_IP) process.env.ADMIN_IP = systemConfig.ADMIN_IP;
  if (systemConfig && systemConfig.LAB_NAME && !process.env.LAB_NAME) process.env.LAB_NAME = systemConfig.LAB_NAME;

} catch (e) {
  console.error('Failed to load config, using defaults:', e);
  config = {
    URLS: { BACKEND_URL: 'http://localhost:4000', SFU_URL: 'http://localhost:4002' },
    AGENT: { REPORT_INTERVAL: 30000, COMMAND_POLL_INTERVAL: 5000, RETRY_ATTEMPTS: 3, RETRY_DELAY: 2000, LOG_LEVEL: 'INFO' }
  };
}

// --- INTERNAL HEARTBEAT: send heartbeat to parent watchdog via IPC ---

/**
 * Helper: Get the best available backend URL.
 */
function _getResolvedBackendUrl() {
  return backendUrl
    || (typeof store !== 'undefined' && store.get('backendUrl'))
    || (config && config.URLS && config.URLS.BACKEND_URL)
    || process.env.BACKEND_URL
    || 'http://127.0.0.1:4000';
}

// NOTE: Disk-based heartbeat file is written by the consolidated handler near end of file (writeHeartbeat @ 3s).
// This interval only handles the IPC process.send() path for watchdog communication.
let _watchdogHeartbeatInterval = null;
try {
  const HEARTBEAT_INTERVAL_MS = parseInt(process.env.AGENT_HEARTBEAT_INTERVAL_MS || '5000', 10);
  _watchdogHeartbeatInterval = setInterval(() => {
    try {
      if (typeof process.send === 'function') {
        process.send({ type: 'heartbeat', ts: Date.now() });
      }
      // Disk heartbeat is handled by the consolidated writeHeartbeat() at end of file
    } catch (e) {}
  }, HEARTBEAT_INTERVAL_MS);
} catch (e) {
  console.warn('Heartbeat setup failed:', e && e.message ? e.message : e);
}

// Agent signing key support - if provided, the agent will verify HMAC-SHA256
// signatures attached to incoming command payloads. This must match the
// server-side `agent.signingKey` (env AGENT_SIGNING_KEY) if signing is enabled.
const AGENT_SIGNING_KEY = process.env.AGENT_SIGNING_KEY || (config && config.AGENT && (config.AGENT.signingKey || config.AGENT.SIGNING_KEY));
// Allow configurable signature max age for agents (ms). Default to server-friendly 5 minutes.
const AGENT_SIGNATURE_MAX_AGE_MS = parseInt(process.env.AGENT_SIGNATURE_MAX_AGE_MS || String((config && config.AGENT && (config.AGENT.signatureMaxAgeMs || config.AGENT.SIGNATURE_MAX_AGE_MS)) || 300000), 10);

// Privileged commands that REQUIRE signing in production/packaged builds.
// If AGENT_SIGNING_KEY is not set & app is packaged, these commands are REJECTED.
const PRIVILEGED_COMMANDS = new Set([
  'shutdown_system', 'restart_system', 'lock_screen', 'logoff_user',
  'enable_exam_mode', 'start_exam_mode', 'disable_exam_mode', 'stop_exam_mode',
  'kill_process', 'block_websites', 'unblock_websites',
  'block_input', 'unblock_input', 'apply_blocked_apps', 'apply_allowed_apps',
  'execute_script', 'run_command', 'deploy_file', 'update_agent'
]);
// Log a prominent warning at startup if signing key is not configured
if (!AGENT_SIGNING_KEY) {
  const isPackaged = app.isPackaged || (typeof process.resourcesPath === 'string' && !process.resourcesPath.includes('node_modules'));
  if (isPackaged) {
    console.warn('⚠️ AGENT_SIGNING_KEY is not set in a packaged build.');
    console.warn('⚠️ Privileged commands (shutdown, exam mode, kill process, etc.) will run WITHOUT signature verification.');
    console.warn('⚠️ For production security, set the AGENT_SIGNING_KEY env var to match the backend signing key.');
  } else {
    console.warn('⚠️ AGENT_SIGNING_KEY is not set — privileged command signing is disabled in development.');
  }
}

const crypto = require('crypto');
// Signature verification — extracted to modules/signatureVerifier.js
const verifySignatureForPayload = _signatureVerifier.verifySignatureForPayload;

let broadcastProxyWs = null;
let broadcastProxySessionId = null;
let broadcastProxyAttempts = 0;
let broadcastProxyReconnectTimer = null;
let broadcastProxyPingInterval = null; // keepalive ping interval
let _lastBroadcastParams = null; // store params for window close recovery
let _broadcastRecoveryState = null; // circuit breaker: { count, firstCrashAt }

// Capture throttling state (used to request renderer to lower capture fps on high CPU)
let captureThrottleState = {
  throttled: false,
  currentFps: null,
  lastChangedAt: 0
};

async function startBroadcastProxy(sessionId, options = {}) {
  if (!sessionId) {
    throw new Error('No sessionId provided to startBroadcastProxy');
  }
  // close existing if any
  try { await closeBroadcastProxy(); } catch (_) {}

  // Get device token or generate legacy fallback token
  let wsToken = deviceToken || await getToken();
  if (isUnauthorized) throw new Error('Agent unauthorized - broadcast proxy disabled');
  
  // If no persisted token, fail instead of using insecure legacy fallback
  if (!wsToken) {
    logToFile('❌ No device token available for broadcast proxy — cannot connect without valid token');
    throw new Error('No device token available — register this agent with the backend first');
  }

  // ALWAYS prefer the agent's own stored backendUrl — it has the correct server IP
  // from device registration. The wsBase from START_BROADCAST params often contains
  // localhost (from teacher's browser), which remote agents can't reach.
  let backend = normalizeUrl(backendUrl || store.get('backendUrl'));
  if (!backend && options && options.wsBase) {
    try {
      let candidate = options.wsBase;
      if (/^wss?:\/\//i.test(candidate)) {
        candidate = candidate.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
      }
      backend = normalizeUrl(candidate);
      logToFile('Using wsBase from command params (agent has no stored backendUrl): ' + backend);
    } catch (e) {
      // no backend available
    }
  }
  if (!backend) throw new Error('No backendUrl configured');
  logToFile('Broadcast proxy using backend: ' + backend);
  
  // Allow HTTP/WS for localhost, 127.0.0.1, and local network IPs in development
  const isLocalOrLan = /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(backend);
  if (!isLocalOrLan && !/^https:/i.test(backend)) {
    logToFile('Warning: Non-HTTPS backend for broadcast proxy: ' + backend + ' — allowing for development');
  }

  // Derive ws base safely (preserve scheme, host and port) and ensure we use the origin
  let wsBaseOrigin = backend;
  try {
    const parsed = new URL(backend);
    wsBaseOrigin = parsed.origin;
  } catch (e) {
    // If URL parsing fails, fall back to raw backend value
    wsBaseOrigin = backend;
  }
  const wsBase = wsBaseOrigin.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
  // Do NOT put token in URL (can leak via logs/referer). Send via header instead.
  const _proxyDeviceName = store.get('deviceName') || require('os').hostname() || '';
  const wsUrl = `${wsBase}/broadcast?broadcastId=${encodeURIComponent(sessionId)}&type=student&deviceId=${encodeURIComponent(deviceId)}&deviceName=${encodeURIComponent(_proxyDeviceName)}`;

  const WebSocket = require('ws');
  try {
    logToFile('🔗 Broadcast proxy connecting to: ' + wsUrl);
    // avoid creating duplicate connections for same session
    if (broadcastProxyWs && broadcastProxySessionId === sessionId && broadcastProxyWs.readyState === 1) {
      logToFile('Broadcast proxy already connected for this session');
      return;
    }
    // Pass device token via WebSocket headers (server should read x-device-token header)
    broadcastProxyWs = new WebSocket(wsUrl, { headers: { 'x-device-token': wsToken } });
    broadcastProxySessionId = sessionId;
  } catch (e) {
    logToFile('Failed to create broadcast proxy websocket: ' + (e && e.message ? e.message : String(e)));
    // schedule a retry with backoff
    broadcastProxyAttempts = (broadcastProxyAttempts || 0) + 1;
    const delay = Math.min(30000, 1000 * Math.pow(2, broadcastProxyAttempts));
    broadcastProxyReconnectTimer = setTimeout(() => {
      startBroadcastProxy(sessionId).catch(err => logToFile('Broadcast proxy reconnect failed: ' + String(err)));
    }, delay);
    return;
  }

  // Return a promise that resolves when the proxy socket opens so callers
  // can await proxy readiness and avoid races where the renderer starts
  // before the proxy is available.
  let timer = null;
  const openPromise = new Promise((resolve, reject) => {
    const openHandler = () => {
      try { logToFile(`📡 Broadcast proxy connected for session ${sessionId}`); } catch(_) {}
      broadcastProxyAttempts = 0;
      if (broadcastProxyReconnectTimer) { clearTimeout(broadcastProxyReconnectTimer); broadcastProxyReconnectTimer = null; }
      // remove temporary handlers
      broadcastProxyWs.removeListener('open', openHandler);
      broadcastProxyWs.removeListener('error', errorHandler);
      try { if (timer) clearTimeout(timer); } catch (_) {}
      // If a broadcast window already exists, notify it that the proxy is now open
      try {
        if (broadcastWindow && !broadcastWindow.isDestroyed()) {
          // inform renderer that proxy is available (helps renderer prefer fast path)
          broadcastWindow.webContents.send('broadcast-proxy-open', { sessionId, proxyAvailable: true });
        }
      } catch (e) {
        logToFile('Failed to notify broadcast window of proxy open: ' + (e && e.message ? e.message : String(e)));
      }
      
      // Start keepalive ping every 20s — prevents server stale-connection pruning
      // and keeps the connection alive across NATs/firewalls/load balancers
      if (broadcastProxyPingInterval) clearInterval(broadcastProxyPingInterval);
      broadcastProxyPingInterval = setInterval(() => {
        try {
          if (broadcastProxyWs && broadcastProxyWs.readyState === 1) {
            broadcastProxyWs.ping();
          } else {
            clearInterval(broadcastProxyPingInterval);
            broadcastProxyPingInterval = null;
          }
        } catch (_) {}
      }, 20000);
      
      resolve(true);
    };

    const errorHandler = (err) => {
      // Do not reject immediately; we still want the caller to be able to continue
      // if the proxy fails to open within a short timeout. But expose the error
      // for diagnosis.
      logToFile('Broadcast proxy connection error (will retry): ' + (err && err.message ? err.message : String(err)));
      // keep unresolved; leave reconnection logic to existing handlers
    };

    broadcastProxyWs.on('open', openHandler);
    broadcastProxyWs.on('error', errorHandler);

    // Safety timeout: resolve after a short delay even if not opened so callers
    // don't wait indefinitely. The proxy will keep trying to reconnect.
    timer = setTimeout(() => {
      try { logToFile('Broadcast proxy open timeout; proceeding without proxy (renderer may fallback)'); } catch(_) {}
      // Clean up listeners to avoid leaks
      try { broadcastProxyWs.removeListener('open', openHandler); } catch(_) {}
      try { broadcastProxyWs.removeListener('error', errorHandler); } catch(_) {}
      resolve(false);
    }, 5000);
  });

  broadcastProxyWs.on('message', (message, isBinary) => {
    try {
      let data = message;
      // Use isBinary flag (ws v8+) to distinguish binary vs text frames.
      // Fallback: if isBinary is undefined, inspect buffer content.
      const isBinaryFrame = isBinary === true || (isBinary === undefined && Buffer.isBuffer(message) && (
        (message.length > 2 && message[0] === 0xFF && message[1] === 0xD8) ||
        (message.length > 6 && message[4] === 0xFF && message[5] === 0xD8)
      ));
      
      if (isBinaryFrame && Buffer.isBuffer(message)) {
          // OPTIMIZED: Forward binary frame directly without base64 conversion
          // This is much faster for large frames
          if (broadcastWindow && !broadcastWindow.isDestroyed()) {
            try {
              // Send binary buffer directly to renderer for fastest path
              broadcastWindow.webContents.send('broadcast-proxy-binary', message);
            } catch (e) {
              logToFile('❌ Failed to forward binary frame: ' + (e && e.message ? e.message : String(e)));
            }
          }
          return; // Early return - skip the rest of processing for binary frames
      }
      
      // Text frame (JSON control message) — parse from Buffer or string
      const textContent = Buffer.isBuffer(message) ? message.toString('utf8') : String(message);
      try {
        data = JSON.parse(textContent);
        // Successfully parsed as JSON - this is a text message
        try { logToFile(`🔸 Broadcast proxy: received JSON message (type=${data.type})`); } catch(_) {}
      } catch (e) {
        // Not parseable JSON - treat as raw data
        try { logToFile(`🔸 Broadcast proxy: received unparseable message (${textContent.length} chars)`); } catch(_) {}
        data = { type: 'text', data: textContent };
      }
      
      // SAFETY NET: If main process receives a stop message, call stopBroadcast directly
      // This ensures the broadcast stops even if renderer IPC fails
      const stopMessageTypes = ['broadcast-stop', 'teacher-left', 'teacher_disconnected', 
                                'room-force-stop', 'broadcast-force-stop', 'peer_disconnected'];
      if (data && data.type && stopMessageTypes.includes(data.type)) {
        logToFile(`📴 Main process received stop message via proxy: ${data.type} - stopping broadcast`);
        // Use setImmediate to ensure message is forwarded first before stopping
        setImmediate(() => {
          stopBroadcast();
        });
      }
      
      if (broadcastWindow && !broadcastWindow.isDestroyed()) {
          try { logToFile(`🔸 Broadcast proxy: forwarding message to broadcast window (type=${data && data.type})`); } catch(_) {}
          try {
            broadcastWindow.webContents.send('broadcast-proxy-message', data);
            try { logToFile('🔸 Broadcast proxy: forwarded message to broadcast window.webContents.send'); } catch(_) {}
          } catch (e) {
            logToFile('❌ Failed to forward proxy message to broadcast window: ' + (e && e.message ? e.message : String(e)));
          }
      }
    } catch (e) { logToFile('Error parsing broadcast proxy message: ' + String(e)); }
  });

  broadcastProxyWs.on('close', (code, reason) => {
    logToFile(`Broadcast proxy closed (code=${code})`);
    const sid = broadcastProxySessionId || sessionId;
    try { if (broadcastWindow && !broadcastWindow.isDestroyed()) broadcastWindow.webContents.send('broadcast-proxy-closed', { code, reason: String(reason) }); } catch (_) {}
    broadcastProxyWs = null;
    broadcastProxySessionId = null;
    // clear keepalive ping
    if (broadcastProxyPingInterval) { clearInterval(broadcastProxyPingInterval); broadcastProxyPingInterval = null; }
    
    // Only stop reconnecting if broadcast was intentionally stopped
    if (!isBroadcasting) {
      logToFile('Broadcast proxy closed but isBroadcasting=false — not reconnecting');
      broadcastProxyAttempts = 0;
      return;
    }
    
    // Unlimited reconnection attempts while broadcast is active
    // Uses exponential backoff capped at 30s, resets on success
    broadcastProxyAttempts = (broadcastProxyAttempts || 0) + 1;
    const delay = Math.min(30000, 1000 * Math.pow(2, Math.min(broadcastProxyAttempts, 5))); // cap exponent at 5 → max 32s
    logToFile(`Broadcast proxy will attempt reconnect #${broadcastProxyAttempts} in ${Math.round(delay/1000)}s (unlimited while broadcasting)`);
    broadcastProxyReconnectTimer = setTimeout(() => {
      startBroadcastProxy(sid).catch(e => logToFile('Broadcast proxy reconnect failed: ' + String(e)));
    }, delay);
  });

  broadcastProxyWs.on('error', (err) => {
    logToFile('Broadcast proxy WS error: ' + (err && err.message ? err.message : String(err)));
  });
  return openPromise;
}

async function closeBroadcastProxy() {
  // clear keepalive ping
  if (broadcastProxyPingInterval) {
    clearInterval(broadcastProxyPingInterval);
    broadcastProxyPingInterval = null;
  }
  if (broadcastProxyWs) {
    try { broadcastProxyWs.close(); } catch (_) {}
    broadcastProxyWs = null;
    broadcastProxySessionId = null;
  }
  // clear any pending reconnect timer
  if (broadcastProxyReconnectTimer) {
    clearTimeout(broadcastProxyReconnectTimer);
    broadcastProxyReconnectTimer = null;
  }
}

// Receive send requests from renderer and forward to backend via proxy
ipcMain.on('broadcast-proxy-send', (event, payload) => {
  try {
    if (!broadcastProxyWs || broadcastProxyWs.readyState !== 1) {
      logToFile('broadcast-proxy-send: proxy not connected');
      return;
    }
    // Basic validation: payload may be object or string, but avoid huge payloads
    if (typeof payload === 'string') {
      if (payload.length > 2000000) return logToFile('Rejected broadcast-proxy-send: payload too large');
      broadcastProxyWs.send(payload);
      return;
    }
    if (typeof payload === 'object') {
      const safe = sanitizeObjectMain(payload, 0);
      broadcastProxyWs.send(JSON.stringify(safe));
      return;
    }
    logToFile('Rejected broadcast-proxy-send: invalid payload type');
  } catch (e) {
    logToFile('Error forwarding broadcast-proxy-send: ' + String(e));
  }
});

// Handle broadcast ended event from renderer (when teacher stops or disconnects)
ipcMain.on('broadcast-ended', (event, data) => {
  try {
    const reason = (data && data.reason) || 'unknown';
    logToFile(`📴 Broadcast ended from renderer, reason: ${reason}`);
    stopBroadcast();
    if (reason === 'pin-exit') {
      _exitedViaPIN = true;
      logToFile('User exited broadcast with correct PIN - blocking auto-reconnect');
    } else {
      currentBroadcastSession = null;
    }
  } catch (e) {
    logToFile('Error handling broadcast-ended IPC: ' + String(e));
  }
});

// Renderer notifies main when it has rendered the first frame — useful
// for telemetry and debugging so the main process can log guarantees that
// visual content actually arrived in the window.
ipcMain.on('first-frame', (event, info) => {
  try {
    const payload = info || {};
    const sid = payload.sessionId || broadcastProxySessionId || 'unknown';
    logToFile('🟢 First frame displayed (renderer): ' + JSON.stringify(Object.assign({ sessionId: sid, ts: Date.now() }, payload)));
    // Forward to broadcastWindow if present so any UI overlay can react
    try {
      if (broadcastWindow && !broadcastWindow.isDestroyed()) {
        broadcastWindow.webContents.send('first-frame', payload);
      }
    } catch (e) {}
  } catch (e) {
    try { logToFile('Error handling first-frame IPC: ' + String(e)); } catch (_) {}
  }
});

// ----------------------
// Signaling proxy (for /webrtc-signal) - so renderer never needs token
// ----------------------
let signalingProxyWs = null;
let signalingProxySessionId = null;
let signalingProxyAttempts = 0;
let _signalingProxyReconnectTimer = null;

async function startSignalingProxy(sessionId) {
  if (!sessionId) throw new Error('No sessionId for signaling proxy');
  try { await closeSignalingProxy(); } catch (_) {}

  const token = deviceToken || await getToken();
  if (isUnauthorized) throw new Error('Agent unauthorized - signaling proxy disabled');
  if (!token) throw new Error('No device token available for signaling proxy');

  const backend = normalizeUrl(backendUrl || store.get('backendUrl'));
  if (!backend) throw new Error('No backendUrl configured');

  // Ensure we use origin only (no extra path segments)
  let signalingOrigin = backend;
  try { signalingOrigin = new URL(backend).origin; } catch (e) { signalingOrigin = backend; }
  const wsBase = signalingOrigin.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
  // Avoid placing token in URL (may leak). Server should accept `x-device-token` header.
  const wsUrl = `${wsBase}/webrtc-signal?roomId=${encodeURIComponent(sessionId)}&type=student&deviceId=${encodeURIComponent(deviceId)}`;

  const WebSocket = require('ws');
  try {
    logToFile('🔁 Signaling proxy connecting to: ' + wsUrl);
    // Prevent duplicate proxies for same session
    if (signalingProxyWs && signalingProxySessionId === sessionId && signalingProxyWs.readyState === 1) {
      logToFile('Signaling proxy already connected for this session');
      return;
    }
    // Pass device token in the WebSocket headers rather than query string
    signalingProxyWs = new WebSocket(wsUrl, { headers: { 'x-device-token': token } });
    signalingProxySessionId = sessionId;
  } catch (e) {
    logToFile('Failed to create signaling proxy websocket: ' + (e && e.message ? e.message : String(e)));
    signalingProxyAttempts = (signalingProxyAttempts || 0) + 1;
    const delay = Math.min(30000, 1000 * Math.pow(2, signalingProxyAttempts));
    _signalingProxyReconnectTimer = setTimeout(() => { _signalingProxyReconnectTimer = null; startSignalingProxy(sessionId).catch(err => logToFile('Reconnect failed: ' + String(err))); }, delay);
    return;
  }

  signalingProxyWs.on('open', () => {
    logToFile(`🔁 Signaling proxy connected for session ${sessionId}`);
    signalingProxyAttempts = 0;
    try { if (broadcastWindow && !broadcastWindow.isDestroyed()) broadcastWindow.webContents.send('signaling-proxy-open', { sessionId }); } catch (_) {}
  });

  signalingProxyWs.on('message', (message) => {
    try {
      let data = message;
      if (Buffer.isBuffer(message)) {
        data = { type: 'binary', data: message.toString('base64') };
      } else if (typeof message === 'string') {
        try { data = JSON.parse(message); } catch (e) { data = { type: 'text', data: message }; }
      }
      try { if (broadcastWindow && !broadcastWindow.isDestroyed()) broadcastWindow.webContents.send('signaling-proxy-message', data); } catch (_) {}
    } catch (e) { logToFile('Error parsing signaling proxy message: ' + String(e)); }
  });

  signalingProxyWs.on('close', (code, reason) => {
    logToFile(`Signaling proxy closed (code=${code})`);
    const sid = signalingProxySessionId || sessionId;
    try { if (broadcastWindow && !broadcastWindow.isDestroyed()) broadcastWindow.webContents.send('signaling-proxy-closed', { code, reason: String(reason) }); } catch (_) {}
    signalingProxyWs = null;
    signalingProxySessionId = null;
    signalingProxyAttempts = (signalingProxyAttempts || 0) + 1;
    if (signalingProxyAttempts <= 5 && sid) {
      const delay = Math.min(30000, 1000 * Math.pow(2, signalingProxyAttempts));
      logToFile(`Signaling proxy will attempt reconnect #${signalingProxyAttempts} in ${Math.round(delay/1000)}s`);
      _signalingProxyReconnectTimer = setTimeout(() => { _signalingProxyReconnectTimer = null; startSignalingProxy(sid).catch(e => logToFile('Reconnect failed: ' + String(e))); }, delay);
    } else { signalingProxyAttempts = 0; }
  });

  signalingProxyWs.on('error', (err) => { logToFile('Signaling proxy WS error: ' + (err && err.message ? err.message : String(err))); });
}

async function closeSignalingProxy() {
  // Cancel pending reconnect timer to prevent orphaned connections
  if (_signalingProxyReconnectTimer) { clearTimeout(_signalingProxyReconnectTimer); _signalingProxyReconnectTimer = null; }
  if (signalingProxyWs) {
    try { signalingProxyWs.close(); } catch (_) {}
    signalingProxyWs = null;
    signalingProxySessionId = null;
    signalingProxyAttempts = 0;
  }
}

// IPC handlers to start/stop signaling proxy and forward messages from renderer
ipcMain.handle('start-signaling-proxy', async (event, payload) => {
  try {
    const sessionId = payload && payload.sessionId ? payload.sessionId : null;
    if (!isValidSessionId(sessionId)) throw new Error('invalid_sessionId');
    await startSignalingProxy(sessionId);
    return { success: true };
  } catch (e) {
    logToFile('start-signaling-proxy failed: ' + String(e));
    return { success: false, error: String(e) };
  }
});

ipcMain.handle('stop-signaling-proxy', async () => {
  try {
    await closeSignalingProxy();
    return { success: true };
  } catch (e) {
    return { success: false, error: String(e) };
  }
});

ipcMain.on('signaling-proxy-send', (event, payload) => {
  try {
    if (!signalingProxyWs || signalingProxyWs.readyState !== 1) {
      logToFile('signaling-proxy-send: proxy not connected');
      return;
    }
    if (typeof payload === 'string') {
      if (payload.length > 500000) return logToFile('Rejected signaling-proxy-send: payload too large');
      signalingProxyWs.send(payload);
      return;
    }
    if (typeof payload === 'object') {
      const safe = sanitizeObjectMain(payload, 0);
      signalingProxyWs.send(JSON.stringify(safe));
      return;
    }
    logToFile('Rejected signaling-proxy-send: invalid payload type');
  } catch (e) {
    logToFile('Error forwarding signaling-proxy-send: ' + String(e));
  }
});
// IPC handlers for screen viewing control from renderer (optional)
ipcMain.handle('start-screen-viewing', async (event, params) => {
  try {
    // sanitize and validate params
    const p = typeof params === 'object' && params ? sanitizeObjectMain(params) : {};
    if (p.sessionId && !isValidSessionId(p.sessionId)) throw new Error('invalid_sessionId');
    await startScreenViewing(p);
    return { success: true };
  } catch (e) {
    logToFile('start-screen-viewing failed: ' + String(e));
    return { success: false, error: String(e) };
  }
});

ipcMain.handle('stop-screen-viewing', async () => {
  try {
    await stopScreenViewing();
    return { success: true };
  } catch (e) {
    logToFile('stop-screen-viewing failed: ' + String(e));
    return { success: false, error: String(e) };
  }
});

const Store = require('electron-store');
// systeminformation is somewhat heavy; lazy-load it when needed to keep startup lightweight
let si = null;
function getSystemInformation() {
  if (!si) {
    try {
      si = require('systeminformation');
    } catch (e) {
      console.warn('systeminformation module not available:', e && e.message ? e.message : e);
      si = null;
    }
  }
  return si;
}
const axios = require('axios');
const os = require('os');
const https = require('https');
const { spawn, exec } = require('child_process');
let robot = null;
function _getRobot() {
  if (robot === undefined) return null;
  if (!robot) {
    try {
      robot = require('robotjs');
    } catch (_) {
      robot = undefined; // Mark as permanently unavailable
      return null;
    }
  }
  return robot;
}

// --- Secure token storage (keytar) helpers ---
// (Extracted to modules/tokenManager.js — keytar init + saveToken/getToken/deleteStoredToken/migrateTokenToKeychain)
// tokenManager.init() is called later during app.whenReady()
const saveToken = _tokenManager.saveToken;
const getToken = _tokenManager.getToken;
const deleteStoredToken = _tokenManager.deleteStoredToken;
const migrateTokenToKeychain = _tokenManager.migrateTokenToKeychain;

// Flag indicating the agent has been marked unauthorized by the server
let isUnauthorized = false;

// Handle unauthorized state: stop services, clear token, notify backend and UI
async function handleUnauthorized(reason) {
  try {
    if (isUnauthorized) return;
    isUnauthorized = true;
    logToFile('🚫 Agent entering UNAUTHORIZED state: ' + String(reason));

    // Delete stored token immediately
    try { await deleteStoredToken(); } catch (e) { logToFile('Failed to delete stored token: ' + String(e)); }

    // Stop heartbeat
    try { if (heartbeatInterval) { clearInterval(heartbeatInterval); heartbeatInterval = null; } if (heartbeatBackoffTimer) { clearTimeout(heartbeatBackoffTimer); heartbeatBackoffTimer = null; } } catch (e) {}

    // Stop monitoring and command polling
    try { stopMonitoring(); } catch (e) {}
    try { if (commandPollingInterval) { clearInterval(commandPollingInterval); commandPollingInterval = null; } } catch (e) {}

    // Stop any active broadcasts and close proxy
    try { await stopBroadcast(); } catch (e) {}
    try { if (broadcastProxyWs) { try { broadcastProxyWs.terminate(); } catch(_) { try { broadcastProxyWs.close(); } catch(_) {} } broadcastProxyWs = null; } } catch (e) {}

    // Best-effort notify backend (status route accepts unauthenticated updates)
    try {
      const allowInsecureTLS = store.get('allowInsecureTLS', false);
      const client = createAxiosClient(backendUrl, allowInsecureTLS);
      await client.post(`/api/devices/${deviceId}/status`, { agentEvent: 'unauthorized', agentDetails: { reason: String(reason) } });
    } catch (e) { logToFile('Failed to notify backend of unauthorized state: ' + String(e)); }

    // Notify renderer UI so dashboard can surface an alert
    try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('agent-unauthorized', { deviceId, reason: String(reason) }); } catch (e) {}

    // Inform the local user
    try {
      dialog.showMessageBox({ type: 'error', title: 'Agent Unauthorized', message: 'This device is no longer authorized. Agent services have been stopped. Please re-enroll the device or contact your administrator.', detail: String(reason || ''), buttons: ['Open Settings','Close'], alwaysOnTop: true }).then((resp) => {
        if (resp.response === 0) {
          createLoginWindow();
        }
      }).catch(()=>{});
    } catch (e) {}

    // If we detect install issues, render a friendly help page first
    try {
      const issue = detectInstallIssues();
      if (issue) {
        const html = `<!doctype html><html><head><meta charset="utf-8"><title>${issue.title}</title><style>body{font-family:Segoe UI,Roboto,Arial;margin:32px;color:#222}h1{font-size:20px}p{margin-top:12px}button{margin-top:18px;padding:10px 14px;border-radius:6px;border:0;background:#0078d4;color:#fff;font-weight:600} .secondary{background:#eee;color:#111;border:1px solid #ccc;margin-left:8px}</style></head><body><h1>${issue.title}</h1><p>${issue.message}</p><div><button id="open">${issue.actionText}</button>${issue.showProceedAnyway?'<button id="proceed" class="secondary">Proceed to Setup</button>':''}</div><script>const send=window && window?.ipcRenderer?window.ipcRenderer:null;function open(){window.electronAPI && window.electronAPI.openInstallerFolder?window.electronAPI.openInstallerFolder():fetch('about:blank')}document.getElementById('open')?.addEventListener('click',()=>{try{window.electronAPI && window.electronAPI.openInstallerFolder && window.electronAPI.openInstallerFolder();}catch(e){alert('Could not open installer folder')}});const p=document.getElementById('proceed');if(p){p.addEventListener('click',()=>{location.href='setup-wizard.html'});}</script></body></html>`;
        try {
          await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
          win.show();
          return true;
        } catch (e) {
          // continue to normal load if data URL fails
        }
      }
    } catch (e) {}

  } catch (e) {
    logToFile('handleUnauthorized fatal: ' + (e && e.message ? e.message : String(e)));
  }
}

// migrateTokenToKeychain — aliased from modules/tokenManager.js (see top of file)

// Error logging
let logDir;
let logFile;

// --- Buffered logging: batches writes to reduce disk I/O and only prints to
// stdout when AGENT_DEBUG is enabled.  Flushes every 2 seconds or when the
// buffer exceeds 8 KB, whichever comes first. ---
let _logBuffer = '';
let _logFlushTimer = null;
const _LOG_FLUSH_INTERVAL = 2000; // ms
const _LOG_FLUSH_SIZE = 8192; // bytes
const _LOG_DEBUG = (process.env.AGENT_DEBUG === '1' || process.env.AGENT_DEBUG === 'true');

function _flushLogBuffer() {
  if (!_logBuffer || !logFile) return;
  const buf = _logBuffer;
  _logBuffer = '';
  fs.appendFile(logFile, buf, (err) => {
    if (err) console.error('Failed to write log:', err);
  });
}

function logToFile(message) {
  if (!logFile) {
    if (_LOG_DEBUG) console.log('Log file not initialized yet:', message);
    return;
  }
  const timestamp = new Date().toISOString();
  _logBuffer += `[${timestamp}] ${message}\n`;
  // Print to stdout only in debug mode to save CPU
  if (_LOG_DEBUG) console.log(message);
  // Flush immediately if buffer is large, otherwise schedule a flush
  if (_logBuffer.length >= _LOG_FLUSH_SIZE) {
    if (_logFlushTimer) { clearTimeout(_logFlushTimer); _logFlushTimer = null; }
    _flushLogBuffer();
  } else if (!_logFlushTimer) {
    _logFlushTimer = setTimeout(() => { _logFlushTimer = null; _flushLogBuffer(); }, _LOG_FLUSH_INTERVAL);
  }
}

// Global error handlers
// NOTE: The main uncaughtException handler is at the end of this file (consolidated).
// Only register unhandledRejection here early.
process.on('unhandledRejection', (reason, promise) => {
  logToFile(`UNHANDLED REJECTION: ${reason}`);
});

// Try to load electron-updater's autoUpdater safely (optional)
let autoUpdater = null;
try {
  // prefer electron-updater for auto-update functionality
  const { autoUpdater: euAutoUpdater } = require('electron-updater');
  autoUpdater = euAutoUpdater;
} catch (e) {
  logToFile('⚠️ electron-updater not installed or unavailable — auto-update disabled.');
}

const store = new Store();
logToFile('=== Lockstep Agent Starting ===');

// On startup, clean up leftover exam-mode firewall rules ONLY if exam is NOT actively persisted
async function cleanupExamModeOnStartup() {
  try {
    // Check if exam mode is intentionally active (reboot persistence)
    const examState = store.get('examMode');
    const examActive = (examState === true) || (examState && typeof examState === 'object' && examState.isExamActive === true);
    
    if (examActive) {
      logToFile('🔒 Exam mode is active (persisted). Skipping firewall cleanup to preserve reboot persistence.');
      return; // Let ExamManager re-apply lockdown instead of tearing it down
    }
    
    logToFile('🧹 Cleaning up any leftover exam mode restrictions...');
    const { exec, execFile } = require('child_process');
    const util = require('util');
    const execPromise = util.promisify(exec);
    const execFilePromise = util.promisify(execFile);
    const { validateFirewallRuleName, validateRegDword } = _shellUtils;
    
    if (process.platform === 'win32') {
      // --- Windows: Unblock input in case agent crashed during broadcast mode ---
      try {
        await execPromise('powershell -NoProfile -NonInteractive -Command "Add-Type -TypeDefinition @\\"\nusing System; using System.Runtime.InteropServices;\npublic class InputCtrl { [DllImport(\\\"user32.dll\\\")] public static extern bool BlockInput(bool block); }\n\\"@; [InputCtrl]::BlockInput($false)"', { timeout: 5000 });
        logToFile('✅ BlockInput(false) called — keyboard/mouse unblocked');
      } catch (e) { /* Non-critical — only relevant if agent crashed during broadcast */ }

      // --- Windows: Re-enable Task Manager (may have been left disabled) ---
      try {
        await execFilePromise('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', '/v', 'DisableTaskMgr', '/f']);
        logToFile('✅ Task Manager re-enabled');
      } catch (e) { /* Acceptable if key didn't exist */ }

      // --- Windows: netsh firewall rules ---
      // Delete both timestamped and generic rule names
      const storedBlockRule = store.get('exam_firewall_rule');
      const storedAllowRule = store.get('exam_firewall_allow_rule');
      
      // Delete stored timestamped rules (validate rule names to prevent injection)
      if (storedBlockRule) {
        const safeName = validateFirewallRuleName(storedBlockRule);
        if (safeName) {
          try {
            await execFilePromise('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${safeName}`, 'dir=out']);
            logToFile('✅ Deleted stored block rule: ' + safeName);
          } catch (e) { logToFile('ℹ️ Stored block rule not found: ' + safeName); }
        } else {
          logToFile('⚠️ Stored block rule name failed validation — skipping: ' + String(storedBlockRule).slice(0, 50));
        }
      }
      if (storedAllowRule) {
        const safeName = validateFirewallRuleName(storedAllowRule);
        if (safeName) {
          try {
            await execFilePromise('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${safeName}`, 'dir=out']);
            logToFile('✅ Deleted stored allow rule: ' + safeName);
          } catch (e) { logToFile('ℹ️ Stored allow rule not found: ' + safeName); }
        } else {
          logToFile('⚠️ Stored allow rule name failed validation — skipping: ' + String(storedAllowRule).slice(0, 50));
        }
      }
      
      // Also try generic fallback names (these are hardcoded safe values)
      try {
        await execFilePromise('netsh', ['advfirewall', 'firewall', 'delete', 'rule', 'name=ExamModeBlock', 'dir=out']);
        logToFile('✅ Deleted generic ExamModeBlock firewall rules');
      } catch (e) {
        logToFile('ℹ️ No generic ExamModeBlock firewall rules found (this is normal)');
      }
      try {
        await execFilePromise('netsh', ['advfirewall', 'firewall', 'delete', 'rule', 'name=ExamModeAllow', 'dir=out']);
        logToFile('✅ Deleted generic ExamModeAllow firewall rules');
      } catch (e) {
        logToFile('ℹ️ No generic ExamModeAllow firewall rules found (this is normal)');
      }
      
      // Also scan for any orphaned ExamMode* rules by listing all rules
      try {
        const rulesOutput = await execPromise('netsh advfirewall firewall show rule name=all dir=out');
        const ruleLines = (rulesOutput.stdout || '').split('\n');
        for (const line of ruleLines) {
          const match = line.match(/Rule Name:\s+(ExamMode(?:Block|Allow)_\d+)/i);
          if (match) {
            const safeName = validateFirewallRuleName(match[1]);
            if (safeName) {
              try {
                await execFilePromise('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${safeName}`, 'dir=out']);
                logToFile('✅ Deleted orphaned firewall rule: ' + safeName);
              } catch (_) {}
            }
          }
        }
      } catch (e) {
        logToFile('ℹ️ Could not scan for orphaned firewall rules: ' + String(e));
      }
      
      // Read any leftover settings BEFORE clearing them, so we can restore if needed
      const prevTask = store.get('exam_prev_DisableTaskMgr');
      const prevUsb = store.get('exam_prev_USBSTOR_Start');
      const prevProxy = store.get('exam_prev_winhttp_proxy');
      
      // If there were leftover registry settings, restore them individually
      // (Do NOT call stopExamMode() here as it reads these same keys)
      if (prevTask !== undefined && prevTask !== null) {
        try {
          const val = parseInt(String(prevTask).replace(/^0x/i, ''), prevTask.startsWith && prevTask.startsWith('0x') ? 16 : 10);
          const safeVal = validateRegDword(val);
          if (safeVal !== null) {
            await execFilePromise('reg', ['add', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', '/v', 'DisableTaskMgr', '/t', 'REG_DWORD', '/d', String(safeVal), '/f']);
          } else {
            await execFilePromise('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', '/v', 'DisableTaskMgr', '/f']).catch(() => {});
          }
          logToFile('✅ Restored Task Manager setting');
        } catch (e) { logToFile('⚠️ Failed to restore Task Manager: ' + String(e)); }
      }
      if (prevUsb !== undefined && prevUsb !== null) {
        try {
          const val = parseInt(String(prevUsb).replace(/^0x/i, ''), prevUsb.startsWith && prevUsb.startsWith('0x') ? 16 : 10);
          const restoreVal = validateRegDword((!isNaN(val) && val >= 0 && val <= 4) ? val : 3);
          if (restoreVal !== null) {
            await execFilePromise('reg', ['add', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\USBSTOR', '/v', 'Start', '/t', 'REG_DWORD', '/d', String(restoreVal), '/f']);
          }
          logToFile('✅ Restored USB storage setting');
        } catch (e) { logToFile('⚠️ Failed to restore USB storage: ' + String(e)); }
      }
      // Also clean up additional USB blocking strategies (WriteProtect, DeviceInstall)
      try {
        if (store.get('exam_prev_WriteProtect') !== undefined) {
          await execFilePromise('reg', ['delete', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\StorageDevicePolicies', '/v', 'WriteProtect', '/f']).catch(() => {});
          store.delete('exam_prev_WriteProtect');
          logToFile('✅ Cleaned up USB WriteProtect policy');
        }
      } catch (e) { logToFile('⚠️ Failed to cleanup WriteProtect: ' + String(e)); }
      try {
        if (store.get('exam_usb_deny_class')) {
          await execFilePromise('reg', ['delete', 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Restrictions\\DenyDeviceClasses', '/f']).catch(() => {});
          await execFilePromise('reg', ['delete', 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Restrictions', '/v', 'DenyDeviceClasses', '/f']).catch(() => {});
          store.delete('exam_usb_deny_class');
          logToFile('✅ Cleaned up USB DeviceInstall class restriction');
        }
      } catch (e) { logToFile('⚠️ Failed to cleanup DeviceInstall restriction: ' + String(e)); }
      if (prevProxy) {
        try {
          await execFilePromise('netsh', ['winhttp', 'reset', 'proxy']);
          logToFile('✅ Reset WinHTTP proxy');
        } catch (e) { logToFile('⚠️ Failed to reset proxy: ' + String(e)); }
      }
      
      // Flush DNS to restore network
      try { await execFilePromise('ipconfig', ['/flushdns']); } catch (_) {}

      // --- Windows: Remove IFEO (Image File Execution Options) blocks ---
      // These prevent blocked apps from launching — must be cleaned up on startup
      const ifeoExes = store.get('exam_ifeo_blocked_exes', []);
      if (ifeoExes.length > 0) {
        for (const exe of ifeoExes) {
          try {
            const regPath = `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\${exe}`;
            // Only remove if the Debugger value is our sentinel "nul"
            let debuggerVal = '';
            try {
              const qResult = await execPromise(`reg query "${regPath}" /v Debugger 2>nul`).catch(() => ({ stdout: '' }));
              debuggerVal = (qResult.stdout || '').toLowerCase();
            } catch (_) {}
            if (debuggerVal.includes('nul')) {
              await execFilePromise('reg', ['delete', regPath, '/v', 'Debugger', '/f']).catch(() => {});
              // Only delete the key if it has no other values
              try {
                const keyQ = await execPromise(`reg query "${regPath}" 2>nul`).catch(() => ({ stdout: '' }));
                const keyLines = (keyQ.stdout || '').split(/\r?\n/).filter(l => l.trim() && !l.includes('(Default)') && !l.startsWith('HKLM'));
                if (keyLines.length === 0) {
                  await execFilePromise('reg', ['delete', regPath, '/f']).catch(() => {});
                }
              } catch (_) {}
            }
          } catch (_) {}
        }
        store.delete('exam_ifeo_blocked_exes');
        logToFile(`✅ Cleared ${ifeoExes.length} IFEO blocks from startup cleanup`);
      }
      // Safety scan: remove any leftover IFEO Debugger="nul" entries
      try {
        const ifeoScan = await execPromise(
          'reg query "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options" /s /v Debugger 2>nul'
        ).catch(() => ({ stdout: '' }));
        if (ifeoScan && ifeoScan.stdout) {
          const scanLines = ifeoScan.stdout.split(/\r?\n/);
          let curKey = '';
          for (const sl of scanLines) {
            const km = sl.match(/^HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\(.+)/i);
            if (km) { curKey = km[0]; continue; }
            // Use precise match: value must be exactly "nul" (not "null", "nullsoft", etc.)
            if (sl.includes('Debugger') && /REG_SZ\s+nul\s*$/i.test(sl) && curKey) {
              try { await execFilePromise('reg', ['delete', curKey, '/v', 'Debugger', '/f']); } catch (_) {}
              logToFile(`✅ Startup cleanup: removed leftover IFEO block: ${curKey}`);
            }
          }
        }
      } catch (_) {}

      // Clear stored previous debugger values and blockedProcesses
      store.delete('exam_ifeo_prev_debuggers');
      store.set('blockedProcesses', []);

      // --- Windows: Restore UWP apps removed during exam mode ---
      const blockedUWP = store.get('exam_blocked_uwp', []);
      if (blockedUWP && blockedUWP.length > 0) {
        try {
          for (const uwpName of blockedUWP) {
            try {
              const script = `
                $pkg = Get-AppxPackage -AllUsers -Name "*${uwpName}*" | Select-Object -First 1;
                if ($pkg) { Add-AppxPackage -DisableDevelopmentMode -Register "$($pkg.InstallLocation)\\AppxManifest.xml" -ErrorAction SilentlyContinue 2>$null }
              `;
              await execPromise(`powershell -NoProfile -NonInteractive -Command "${script.replace(/"/g, '\\"')}"`, { timeout: 15000 });
            } catch (_) {}
          }
          logToFile(`✅ Startup cleanup: restored ${blockedUWP.length} UWP apps`);
        } catch (_) {}
        store.delete('exam_blocked_uwp');
      }

      // --- Windows: Remove per-app firewall block rules ---
      const appFwRules = store.get('exam_app_firewall_rules', []);
      if (appFwRules && appFwRules.length > 0) {
        for (const ruleName of appFwRules) {
          try {
            await execFilePromise('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${ruleName}`]).catch(() => {});
          } catch (_) {}
        }
        store.delete('exam_app_firewall_rules');
        logToFile(`✅ Startup cleanup: removed ${appFwRules.length} per-app firewall rules`);
      }
      // Also scan for any orphaned ExamAppBlock_* rules
      try {
        const rulesOutput = await execPromise('netsh advfirewall firewall show rule name=all dir=out');
        const ruleLines = (rulesOutput.stdout || '').split('\n');
        for (const line of ruleLines) {
          const match = line.match(/Rule Name:\s+(ExamAppBlock_[^\s]+)/i);
          if (match) {
            try {
              await execFilePromise('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${match[1]}`]).catch(() => {});
              logToFile('✅ Startup cleanup: removed orphaned ExamAppBlock rule: ' + match[1]);
            } catch (_) {}
          }
        }
      } catch (_) {}
      
    } else if (process.platform === 'darwin') {
      // --- macOS: pf firewall anchor ---
      try {
        await execPromise('sudo pfctl -a com.labmonitor/exam -F all 2>/dev/null || true');
        logToFile('✅ Flushed macOS pf exam anchor');
      } catch (e) {
        logToFile('ℹ️ No macOS pf exam anchor to flush (this is normal)');
      }
      try { require('fs').unlinkSync('/tmp/labmonitor_exam_pf.conf'); } catch (_) {}
      
      // Restore CUPS printing
      try { await execPromise('cupsenable -a 2>/dev/null || true'); } catch (_) {}
      
    } else if (process.platform === 'linux') {
      // --- Linux: iptables rules ---
      try {
        // Remove labmonitor-exam rules (reverse order: DROP first, then ACCEPTs)
        const cmds = [
          'sudo iptables -D OUTPUT -j DROP -m comment --comment "labmonitor-exam" 2>/dev/null || true',
          'sudo iptables -D OUTPUT -d 224.0.0.0/4 -j ACCEPT -m comment --comment "labmonitor-exam-allow" 2>/dev/null || true',
          'sudo iptables -D OUTPUT -d 169.254.0.0/16 -j ACCEPT -m comment --comment "labmonitor-exam-allow" 2>/dev/null || true',
          'sudo iptables -D OUTPUT -d 192.168.0.0/16 -j ACCEPT -m comment --comment "labmonitor-exam-allow" 2>/dev/null || true',
          'sudo iptables -D OUTPUT -d 172.16.0.0/12 -j ACCEPT -m comment --comment "labmonitor-exam-allow" 2>/dev/null || true',
          'sudo iptables -D OUTPUT -d 10.0.0.0/8 -j ACCEPT -m comment --comment "labmonitor-exam-allow" 2>/dev/null || true',
          'sudo iptables -D OUTPUT -d 127.0.0.0/8 -j ACCEPT -m comment --comment "labmonitor-exam-allow" 2>/dev/null || true'
        ].join(' ; ');
        await execPromise(cmds);
        logToFile('✅ Removed Linux iptables exam rules');
      } catch (e) {
        logToFile('ℹ️ No Linux iptables exam rules to remove (this is normal)');
      }
      
      // Restore USB storage module
      try {
        await execPromise('sudo rm -f /etc/modprobe.d/labmonitor-exam-usb.conf && sudo modprobe usb_storage 2>/dev/null || true');
      } catch (_) {}
    }
    
    // Clear ALL stored exam mode references (cross-platform)
    store.delete('exam_firewall_rule');
    store.delete('exam_firewall_allow_rule');
    store.delete('exam_firewall_dns_rule');
    store.delete('exam_prev_DisableTaskMgr');
    store.delete('exam_prev_USBSTOR_Start');
    store.delete('exam_prev_winhttp_proxy');
    store.delete('exam_prev_NoLogoff');
    store.delete('exam_prev_DisableLockWorkstation');
    store.delete('exam_applied_restrictions');
    store.delete('exam_ifeo_blocked_exes');
    store.delete('exam_ifeo_prev_debuggers');
    store.delete('exam_blocked_uwp');
    store.delete('exam_app_firewall_rules');
    
    logToFile('✅ Exam mode cleanup completed');
  } catch (e) {
    logToFile('Error during exam-mode cleanup: ' + String(e));
  }
}

// Run cleanup in background (do not block startup)
cleanupExamModeOnStartup().catch(e => logToFile('Startup cleanup error: ' + String(e)));

// Restore practical enforcement if there was an active session
// Safety: clear sessions older than 8 hours to prevent stale watchdogs after restarts
try {
  const activePractical = store.get('activePracticalSession');
  if (activePractical && activePractical.sessionId) {
    const expiresAt = activePractical.expiresAt ? new Date(activePractical.expiresAt).getTime() : null;
    const startedAt = activePractical.startedAt ? new Date(activePractical.startedAt).getTime() : 0;
    const MAX_SESSION_AGE_MS = 8 * 60 * 60 * 1000; // 8 hours max

    const isExpired = expiresAt && Date.now() > expiresAt;
    const isTooOld = startedAt && (Date.now() - startedAt) > MAX_SESSION_AGE_MS;

    if (isExpired || isTooOld) {
      logToFile(`Stored practical session is ${isExpired ? 'expired' : 'too old (>8h)'}, clearing`);
      store.delete('activePracticalSession');
    } else {
      logToFile('Restoring practical enforcement from stored session on startup');
      // Defer to allow app to fully initialize
      setTimeout(() => {
        try { startPracticalEnforcement(activePractical); } catch (e) { logToFile('Failed to restore practical enforcement: ' + String(e)); }
      }, 5000);
    }
  }
} catch (e) { logToFile('Practical restore check error: ' + String(e)); }

// App state (mainWindow and setupWizardWindow declared at top for single-instance lock)
var deviceId = null;
var backendUrl = null;
var deviceToken = null;

/**
 * Resolve backendUrl from config files across multiple known locations.
 * AppImage __dirname points inside squashfs mount, so we must also check
 * well-known system paths and the ICYWALL_CONFIG_DIR env var.
 * Returns the first found backendUrl string, or '' if none found.
 */
function resolveBackendUrlFromConfig() {
  const searchPaths = [
    process.env.ICYWALL_CONFIG_DIR ? path.join(process.env.ICYWALL_CONFIG_DIR, 'backend.json') : null,
    '/etc/icywall-lockstep/backend.json',
    '/etc/labmonitor/backend.json',
    process.platform === 'win32' ? path.join(process.env.ProgramData || 'C:\\ProgramData', 'LabMonitor', 'backend.json') : null,
    // Written by the installer after user enters IP in the setup prompt
    process.platform === 'win32' && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'LabMonitor', 'backend.json') : null,
    path.join(__dirname, 'config', 'backend.json'),
    path.join(__dirname, '..', 'config', 'backend.json'),
  ].filter(Boolean);

  for (const cfgPath of searchPaths) {
    try {
      if (fs.existsSync(cfgPath)) {
        const raw = fs.readFileSync(cfgPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.backendUrl) {
          try { logToFile('Loaded backendUrl from config: ' + cfgPath + ' -> ' + parsed.backendUrl); } catch (_) { console.log('Loaded backendUrl from:', cfgPath); }
          return parsed.backendUrl;
        }
      }
    } catch (e) {
      try { logToFile('Failed to parse ' + cfgPath + ': ' + String(e)); } catch (_) {}
    }
  }
  return '';
}
var broadcastWindow = null;
var tray = null;
var securityTray = null; // Security module tray
var statusWindow = null;
// Current agent configuration fetched from server
var agentConfig = {};

// Connection state management
var connectionState = 'disconnected'; // disconnected | connecting | connected | reconnecting
var reconnectTimer = null;
var heartbeatInterval = null;
var trayMenu = null;
var loginWindow = null;
// appMode: 'headless' (service), 'user-agent' (agent client), 'ui' (normal UI)
var appMode = 'ui';
// Retry/backoff counters
var backendRetryAttempts = 0;
var ipcRetryAttempts = 0;
// Backoff timers for rate-limit handling
var commandBackoffTimer = null;
var heartbeatBackoffTimer = null;
var commandBackoffAttempts = 0;
var heartbeatBackoffAttempts = 0;

function getRetryDelay(attempt) {
  // exponential backoff with cap and small jitter
  // Fast initial retries for boot scenarios (3s for first 3 attempts)
  if (attempt <= 3) return 3000 + Math.floor(Math.random() * 500);
  const capped = Math.min(attempt, 8); // 2^8 = 256s
  const base = Math.pow(2, capped) * 1000; // milliseconds
  const jitter = Math.floor(Math.random() * 1000); // up to 1s
  const delay = Math.min(3 * 60 * 1000, base + jitter); // cap at 3 min
  return delay;
}

// Report agent lifecycle events to backend (best-effort)
// (Extracted to modules/networking.js — alias preserved)
const reportAgentEvent = _networking.reportAgentEvent;

// Best-effort reporting when app quits
app.on('before-quit', (e) => {
  try {
    // fire-and-forget
    reportAgentEvent('closed', { reason: 'before-quit' });
  } catch (_) {}
});

// Also attempt to report on unexpected exit
process.on('exit', (code) => {
  try { reportAgentEvent('closed', { reason: 'process.exit', code }); } catch (_) {}
});
// NOTE: uncaughtException handler is registered once at top of file (L1089) and
// consolidated at the bottom of the file (L10454). Do NOT add another here.
// REMOVE pythonAgent and Python agent management variables and logic
// (Removed pythonAgent variable, startPythonAgent, stopPythonAgent, lines with logs, and IPC handlers for python agent management)
var isMonitoring = false;
var isBroadcasting = false;
var _exitedViaPIN = false; // Flag: prevent auto-reconnect after PIN exit
var inputBlocked = false;
var monitoringInterval = null;
var thumbnailInterval = null;
var commandPollingInterval = null;
var _lastCommandPollTime = 0; // Track last poll timestamp for adaptive WS/HTTP polling
var inputBlockerInterval = null;
var isServiceInstalled = false;
var lastStatusUpdate = null;
var lastStatus = {};
var reportCounter = 0; // counts monitoring cycles for periodic full reports
var inputOverlayWindow = null;
// Broadcast auto-poll state (moved from renderer to main for improved security)
let broadcastPollInterval = null;
let _broadcastPollRestoreTimer = null;
const BROADCAST_POLL_MS = 10000; // 10s polling from main (reduced from 5s to save CPU/network)
let currentBroadcastSession = null;

// Configurable SFU fallback timeout (ms). Increase when SFU negotiation is slow.
const SFU_FALLBACK_TIMEOUT_MS = parseInt(process.env.SFU_FALLBACK_TIMEOUT_MS || String(25000), 10);
// Active probe timers used when we attempt additional SFU probes before fallback
let sfuProbeTimeouts = [];

async function startBroadcastAutoPoll() {
  if (broadcastPollInterval) return;
  logToFile('🔎 Starting main-process broadcast auto-poll');
  // run immediately then set interval
  await checkAndNotifyActiveBroadcast();
  broadcastPollInterval = setInterval(() => checkAndNotifyActiveBroadcast().catch(err => logToFile('Broadcast poll error: ' + String(err))), BROADCAST_POLL_MS);
}

function stopBroadcastAutoPoll() {
  if (!broadcastPollInterval) return;
  clearInterval(broadcastPollInterval);
  broadcastPollInterval = null;
  currentBroadcastSession = null;
  logToFile('🛑 Stopped main-process broadcast auto-poll');
}

async function checkAndNotifyActiveBroadcast() {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    const devId = deviceId || store.get('deviceId');
    const backend = backendUrl || store.get('backendUrl');
    if (!devId || !backend) return null;

    const client = createAxiosClient(backend, store.get('allowInsecureTLS', false));
    
    // Get device token for authentication
    const token = deviceToken || await getToken();
    if (token) {
      client.defaults.headers.common['Authorization'] = `Bearer ${token}`;
    }
    
    let resp;
    try {
      resp = await client.get(`/api/broadcast/active/${encodeURIComponent(devId)}`);
    } catch (err) {
      // Treat 404 as no active broadcast (normal). For other errors, back off and log concisely.
      const msg = err && err.response && err.response.status ? `status ${err.response.status}` : (err && err.message ? err.message : String(err));
      if (err && err.response && err.response.status === 404) {
        // no active broadcast — clear session if one was present
        if (currentBroadcastSession) {
          try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stop-broadcast', { sessionId: currentBroadcastSession }); } catch (_) {}
          currentBroadcastSession = null;
        }
        return null;
      }
      // For rate-limiting (429) or connection issues, increase the polling interval briefly to avoid spamming
      logToFile('Warning: failed to poll active broadcast: ' + msg);
      // small exponential backoff: double the poll interval for a short period
      try {
        if (broadcastPollInterval) {
          clearInterval(broadcastPollInterval);
          broadcastPollInterval = setInterval(() => checkAndNotifyActiveBroadcast().catch(err => logToFile('Broadcast poll error: ' + String(err))), BROADCAST_POLL_MS * 2);
          // Cancel any previous restore timer before scheduling a new one
          if (_broadcastPollRestoreTimer) { clearTimeout(_broadcastPollRestoreTimer); _broadcastPollRestoreTimer = null; }
          _broadcastPollRestoreTimer = setTimeout(() => {
            _broadcastPollRestoreTimer = null;
            if (broadcastPollInterval) {
              clearInterval(broadcastPollInterval);
              broadcastPollInterval = setInterval(() => checkAndNotifyActiveBroadcast().catch(err => logToFile('Broadcast poll error: ' + String(err))), BROADCAST_POLL_MS);
            }
          }, 30000); // back to normal after 30s
        }
      } catch (e) {}
      return null;
    }

    // Diagnostic: log the polling URL and response status for debugging
    try { logToFile(`Polling active broadcast URL: ${client.defaults.baseURL}/api/broadcast/active/${encodeURIComponent(devId)} - status: ${resp.status}`); } catch (e) {}
    if (!resp || !resp.data) return null;
    const body = resp.data;
    if (body && body.success && body.broadcast) {
      const b = body.broadcast;
      // If this is a new session, notify renderer
      if ((!currentBroadcastSession || currentBroadcastSession !== b.sessionId) && !_exitedViaPIN) {
        currentBroadcastSession = b.sessionId;
        logToFile('➡️ Active broadcast detected (main) - notifying renderer: ' + currentBroadcastSession);
        // Prefer SFU consumption when available. If backend did not provide
        // explicit SFU params via a command, derive a sensible default from
        // the configured backend URL or environment variable. This makes the
        // active-poll flow behave like the command-based flow and allows the
        // renderer to attempt SFU consume directly.
        const derivedSfuUrl = b.sfuUrl || process.env.SFU_URL || (backend ? backend.replace(/:\d+$/, ':4002') : null);
        const params = {
          sessionId: b.sessionId,
          backendUrl: backend,
          deviceId: devId,
          sfu: true,
          sfuUrl: derivedSfuUrl,
          alternateSfuUrls: b.alternateSfuUrls || [],
          exitPin: b.exitPin || undefined,
          broadcastToken: b.broadcastToken || null,
          autoConnect: b.autoConnect !== false
        };
        try {
          // Respect agent configuration whether to auto-join broadcasts.
          // Order of precedence:
          // 1. environment variable AGENT_AUTO_JOIN (true/false)
          // 2. persisted user setting `autoJoinBroadcast` (defaults to false)
          const envAuto = process.env.AGENT_AUTO_JOIN;
          // Default to the persisted setting (false by default) unless the
          // environment explicitly overrides it. However, if the active
          // broadcast explicitly targets this device, auto-join immediately
          // so the device shows the broadcast and input is blocked.
          let autoJoin = (typeof envAuto !== 'undefined')
            ? (String(envAuto).toLowerCase() === 'true')
            : store.get('autoJoinBroadcast', false);

          // If the broadcast explicitly targets this device, force auto-join
          // regardless of persisted setting (this improves UX for targeted broadcasts).
          const targeted = Array.isArray(b.deviceIds) && b.deviceIds.some(d => String(d) === String(devId));
          if (!autoJoin && targeted) {
            logToFile('ℹ️ Broadcast targets this device — forcing auto-join for instant view');
            autoJoin = true;
          }

          // If the teacher enabled "Auto Connect" when starting the broadcast,
          // override the local agent setting and auto-join immediately.
          if (!autoJoin && b.autoConnect) {
            logToFile('ℹ️ Teacher enabled auto-connect for this broadcast — forcing auto-join');
            autoJoin = true;
          }

          logToFile(`Auto-join resolved: env=${envAuto} -> autoJoin=${autoJoin} (targeted=${targeted}, teacherAutoConnect=${!!b.autoConnect})`);

          if (autoJoin) {
            // Start broadcast handling in main process so we can enforce view-only and start the proxy
            await startBroadcast(params);
          } else {
            // Do not auto-join — notify renderer that an active broadcast is available
            logToFile('ℹ️ Active broadcast available but auto-join disabled; notifying renderer only');
            try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('broadcast-available', params); } catch (ex) { logToFile('Failed to send broadcast-available to renderer: ' + String(ex)); }
          }
        } catch (e) {
          logToFile('Failed to start broadcast in main process: ' + String(e));
          // Fallback: notify renderer to attempt client-side handling (less secure)
          try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('start-broadcast', params); } catch (ex) { logToFile('Failed to send start-broadcast to renderer: ' + String(ex)); }
        }
      }
    } else {
      // No active broadcast
      if (currentBroadcastSession) {
        // broadcast ended - notify renderer to stop
        try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stop-broadcast', { sessionId: currentBroadcastSession }); } catch (e) { logToFile('Failed to send stop-broadcast to renderer: ' + String(e)); }
        currentBroadcastSession = null;
      }
    }
  } catch (err) {
    // log but don't throw to avoid interval crashing
    logToFile('Error while polling active broadcast: ' + (err && err.message ? err.message : String(err)));
  }
}
// Screen viewing state
var screenViewingWs = null;
var screenViewingIntervalId = null;
var screenViewingIntervalMs = null;
// keep simple frame diff state for the screen viewing capture loop
var _sv_lastFrameHash = null;
var _sv_unchangedFrameCount = 0;
// Reconnection state for screen viewing WS
var _svReconnectAttempts = 0;
var _svReconnectTimer = null;
var _svReconnectParams = null; // stash the params so reconnect can re-use them
var _svStoppedIntentionally = false; // true when stopScreenViewing() is called

// Global message window (always-on-top)
var messageWindow = null;

function createMessageWindow() {
  if (messageWindow && !messageWindow.isDestroyed()) return;
  messageWindow = new BrowserWindow({
    width: 480,
    height: 260,
    alwaysOnTop: true,
    skipTaskbar: true,
    frame: false,
    transparent: false,
    resizable: false,
    movable: true,
    focusable: true,
    center: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      enableRemoteModule: false,
      allowRunningInsecureContent: false,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false
    }
  });

  messageWindow.loadFile(path.join(__dirname, 'renderer', 'message.html'));

  messageWindow.on('closed', () => {
    messageWindow = null;
  });
}

function showMessageWindow(payload) {
  try {
    createMessageWindow();
    if (!messageWindow) return;
    // Ensure window is focused and visible above everything
    messageWindow.setAlwaysOnTop(true, 'screen-saver');
    messageWindow.show();
    messageWindow.focus();
    // Send payload to renderer
    messageWindow.webContents.once('did-finish-load', () => {
      try { messageWindow.webContents.send('display-message', payload); } catch (e) { logToFile('Failed send display-message first time: ' + String(e)); }
      // Retry sending payload a couple times in case the renderer listener registers slightly later
      setTimeout(() => { try { if (messageWindow && !messageWindow.isDestroyed()) messageWindow.webContents.send('display-message', payload); } catch (e) { logToFile('Retry1 display-message failed: ' + String(e)); } }, 150);
      setTimeout(() => { try { if (messageWindow && !messageWindow.isDestroyed()) messageWindow.webContents.send('display-message', payload); } catch (e) { logToFile('Retry2 display-message failed: ' + String(e)); } }, 600);

      // SECURITY: Removed executeJavaScript() fallback — Electron security best practice.
      // The IPC send() approach above with retries is sufficient and safe.
    });
  } catch (err) {
    logToFile('Error showing message window: ' + (err && err.message ? err.message : String(err)));
  }
}

// Roll number prompt window (modal used to capture student roll number)
var rollNumberWindow = null;
var rollNumberClosable = false;
function createRollNumberWindow() {
  if (rollNumberWindow && !rollNumberWindow.isDestroyed()) return;
  rollNumberWindow = new BrowserWindow({
    width: 420,
    height: 200,
    alwaysOnTop: true,
    modal: true,
    frame: false,
    resizable: false,
    center: true,
    focusable: true,
    skipTaskbar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      enableRemoteModule: false,
      allowRunningInsecureContent: false,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false
    }
  });

  // Prevent closing the prompt while active; we'll allow close after successful submit
  rollNumberClosable = false;
  rollNumberWindow.on('close', (e) => {
    if (!rollNumberClosable) {
      e.preventDefault();
      try { rollNumberWindow.focus(); } catch (_) {}
    }
  });

  rollNumberWindow.loadFile(path.join(__dirname, 'renderer', 'rollnumber.html'));
  rollNumberWindow.on('closed', () => { 
    rollNumberWindow = null; 
    // Unregister rollcall-specific shortcuts on close
    try {
      const { globalShortcut } = require('electron');
      ['Alt+F4', 'Alt+Tab', 'CommandOrControl+W'].forEach(sc => {
        try { globalShortcut.unregister(sc); } catch (_) {}
      });
    } catch (_) {}
    rollNumberClosable = false;
  });
}

async function showRollNumberWindow(opts = {}) {
  try {
    createRollNumberWindow();
    if (!rollNumberWindow) return;

    rollNumberWindow.setAlwaysOnTop(true, 'screen-saver');
    rollNumberWindow.show();
    rollNumberWindow.focus();

    // NOTE: Do NOT call blockInput() here — it blocks ALL keyboard/mouse on Windows
    // via BlockInput($true), which prevents the student from typing their roll number.
    // The rollNumberWindow is already modal, alwaysOnTop, and close-protected.
    // Only block dangerous escape shortcuts (not system-wide input).
    try {
      const { globalShortcut } = require('electron');
      const rollcallShortcuts = ['Alt+F4', 'Alt+Tab', 'CommandOrControl+W'];
      for (const sc of rollcallShortcuts) {
        try { globalShortcut.register(sc, () => { /* blocked during rollcall */ }); } catch (_) {}
      }
    } catch (_) {}

    // Prepare deviceId for assign endpoint
    const targetDeviceId = opts.deviceId || deviceId;

    // Ensure backend client configured
    const allowInsecureTLS = store.get('allowInsecureTLS', false);
    const client = createAxiosClient(backendUrl || store.get('backendUrl'), allowInsecureTLS);
    const token = deviceToken || await getToken();
    if (token) client.defaults.headers['x-device-token'] = token;

    // Send initial payload to renderer
    rollNumberWindow.webContents.once('did-finish-load', () => {
      try { rollNumberWindow.webContents.send('show-input-overlay', { prompt: opts.prompt || 'Enter roll number', placeholder: opts.placeholder || 'Roll number' }); } catch (e) {}
    });

    // Wait for submission event from renderer
    // Remove any stale listener from a previous uncompleted prompt
    ipcMain.removeAllListeners('rollnumber-submitted');
    ipcMain.once('rollnumber-submitted', async (event, payload) => {
      try {
        const rollNumber = String((payload && payload.rollNumber) || payload || '').trim();
        if (!rollNumber) {
          try { rollNumberWindow.webContents.send('assign-result', { success: false, error: 'Roll number required' }); } catch (_) {}
          return;
        }

        // Block UI and indicate progress
        try { rollNumberWindow.webContents.send('assign-result', { success: null, pending: true }); } catch (_) {}

        // POST to backend assign endpoint
        const res = await client.post(`/api/devices/${targetDeviceId}/assign`, { rollNumber });
        if (res && res.data && res.data.success) {
          // Persist locally and notify main window
          try { store.set('currentUser', rollNumber); } catch (_) {}
          try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('assignment-updated', { assignedTo: rollNumber }); } catch (_) {}
          try { rollNumberWindow.webContents.send('assign-result', { success: true }); } catch (_) {}
          // Allow closing the window and unblock input after a short delay
          rollNumberClosable = true;
          setTimeout(() => {
            try { if (rollNumberWindow && !rollNumberWindow.isDestroyed()) rollNumberWindow.close(); } catch (_) {}
            // Unregister rollcall-specific shortcuts
            try {
              const { globalShortcut } = require('electron');
              ['Alt+F4', 'Alt+Tab', 'CommandOrControl+W'].forEach(sc => {
                try { globalShortcut.unregister(sc); } catch (_) {}
              });
            } catch (_) {}
            rollNumberClosable = false;
          }, 700);
        } else {
          const errMsg = (res && res.data && res.data.error) ? res.data.error : 'Assignment failed';
          try { rollNumberWindow.webContents.send('assign-result', { success: false, error: errMsg }); } catch (_) {}
        }
      } catch (err) {
        console.error('Assign POST error:', err && err.message ? err.message : err);
        try { rollNumberWindow.webContents.send('assign-result', { success: false, error: err && err.message ? err.message : 'Assign failed' }); } catch (_) {}
      }
    });
  } catch (err) {
    console.error('showRollNumberWindow error:', err && err.message ? err.message : err);
  }
}

// Configuration - Optimized for 50+ devices in real lab environment
const CONFIG = {
  reportInterval: 30000, // 30 seconds - balance between real-time and server load
  // Poll less frequently by default to reduce CPU/network on low-power devices
  commandPollInterval: 8000, // 8 seconds - responsive to commands without thrashing CPU
  heartbeatInterval: 15000, // 15 seconds - keep connection alive
  thumbnailInterval: 10000, // 10 seconds - smart capture (skips when no viewer)
  autoStart: true,
  autoUpdate: true,
  pythonAgentPath: path.join(__dirname, '..', 'lab_agent_complete.py'),
  serviceName: 'LabMonitorAgent',

  // Connection settings - optimized for reliability (never stop reconnecting)
  connectionRetryAttempts: Infinity,
  connectionRetryDelay: 2000, // Initial delay (ms)
  connectionRetryMaxDelay: 30000, // Max delay between retries
  requestTimeout: 15000, // Request timeout (15s)
  
  // Screenshot settings - optimized for network efficiency
  screenshotQuality: 70, // JPEG quality (1-100)
  screenshotMaxWidth: 1280, // Max width in pixels
  screenshotThrottle: 2000, // Min time between screenshots

  // Memory management — periodic cleanup to keep footprint low on lab machines
  memoryCleanupIntervalMs: 60 * 1000, // run GC hint every 60 seconds
  memoryWarnThresholdMB: 200, // log a warning if RSS exceeds this (lowered for lab machines)

  // LAN enforcement — when true, only use ethernet/wired interfaces for backend communication
  // WiFi/hotspot IPs will be ignored when a wired LAN connection is available
  forceLanOnly: (process.env.FORCE_LAN_ONLY || 'true').toLowerCase() === 'true',
};
// Allow overriding command poll interval via environment (ms)
if (process.env.AGENT_COMMAND_POLL_INTERVAL_MS) {
  const v = parseInt(process.env.AGENT_COMMAND_POLL_INTERVAL_MS, 10);
  if (!Number.isNaN(v) && v > 0) {
    CONFIG.commandPollInterval = v;
    console.log('Using AGENT_COMMAND_POLL_INTERVAL_MS from env:', v);
  }
}

// --- Periodic memory cleanup ---
// Only trigger GC when memory is above threshold to avoid unnecessary GC pauses.
let _memoryCleanupTimer = null;
function startMemoryCleanup() {
  if (_memoryCleanupTimer) return;
  _memoryCleanupTimer = setInterval(() => {
    try {
      const memMB = Math.round(process.memoryUsage.rss() / 1024 / 1024);
      if (memMB > CONFIG.memoryWarnThresholdMB) {
        console.warn(`⚠️ Agent RSS ${memMB} MB exceeds ${CONFIG.memoryWarnThresholdMB} MB threshold`);
        // Only trigger GC when memory is actually high (avoids unnecessary 50-200ms GC pauses)
        if (typeof global.gc === 'function') {
          global.gc();
        }
        // Clear Chromium cache when memory is over threshold
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.session.clearCache().catch(() => {});
        }
      }
    } catch (e) {
      // best-effort — never crash for memory bookkeeping
    }
  }, CONFIG.memoryCleanupIntervalMs);
}

function stopMemoryCleanup() {
  if (_memoryCleanupTimer) {
    clearInterval(_memoryCleanupTimer);
    _memoryCleanupTimer = null;
  }
}

// --- IPC sanitization & lightweight validation helpers ---
// (Extracted to modules/validation.js — aliases preserved for backward compat)
const sanitizeStringMain = _validation.sanitizeString;
const sanitizeObjectMain = _validation.sanitizeObject;
const isValidSessionId = _validation.isValidSessionId;
const validateCommandResultPayload = _validation.validateCommandResultPayload;
const normalizeUrl = _validation.normalizeUrl;

// HTTP client & backend discovery — extracted to modules/networking.js
const createAxiosClient = _networking.createAxiosClient;
const testBackendUrl = _networking.testBackendUrl;
const autoDiscoverBackend = _networking.autoDiscoverBackend;
const performEnrollment = _networking.performEnrollment;

// PERF: Cache a single Axios instance per backendUrl to avoid creating a new
// one on every heartbeat/command-poll/status-report tick (reduces GC pressure).
let _cachedAxiosClient = null;
let _cachedAxiosUrl = null;
function getCachedAxiosClient() {
  const url = backendUrl;
  const allowInsecureTLS = store.get('allowInsecureTLS', false);
  if (_cachedAxiosClient && _cachedAxiosUrl === url) return _cachedAxiosClient;
  _cachedAxiosClient = createAxiosClient(url, allowInsecureTLS);
  _cachedAxiosUrl = url;
  return _cachedAxiosClient;
}

// Fetch agent-specific configuration from server and apply it
// (kept inline due to deep coupling with monitoring state)
async function fetchAndApplyAgentConfig() {
  try {
    const allowInsecureTLS = store.get('allowInsecureTLS', false);
    const base = backendUrl || store.get('backendUrl');
    if (!base) return null;
    const client = createAxiosClient(base, allowInsecureTLS);
    const token = deviceToken || await getToken();
    if (token) client.defaults.headers['x-device-token'] = token;

    const resp = await client.get('/api/agents/self/config');
    if (!resp || !resp.data || !resp.data.success || !resp.data.config) return null;
    const cfg = resp.data.config || {};
    // Normalize numeric intervals (ensure ms)
    if (cfg.heartbeatInterval && cfg.heartbeatInterval < 1000) cfg.heartbeatInterval = cfg.heartbeatInterval * 1000;
    if (cfg.commandPollInterval && cfg.commandPollInterval < 1000) cfg.commandPollInterval = cfg.commandPollInterval * 1000;
    // assign to runtime config
    agentConfig = Object.assign({}, agentConfig, cfg);

    // If monitoring already running, restart intervals to pick up new timings
    if (isMonitoring) {
      try {
        // stop and restart monitoring to apply new intervals
        if (monitoringInterval) { clearInterval(monitoringInterval); monitoringInterval = null; }
        if (thumbnailInterval) { clearInterval(thumbnailInterval); thumbnailInterval = null; }
        isMonitoring = false;
        startMonitoring();
        console.log('✅ Applied updated agent config and restarted monitoring');
      } catch (e) { console.warn('Failed to restart monitoring after config update', e && e.message ? e.message : e); }
    }
    // CROSS-SUBNET: Also fetch lab config to get serverIps for failover caching.
    // This ensures the agent always has server IPs stored for cross-subnet fallback.
    try {
      const labResp = await client.get('/api/config/lab');
      if (labResp.data && Array.isArray(labResp.data.serverIps) && labResp.data.serverIps.length > 0) {
        store.set('knownServerIps', labResp.data.serverIps);
        logToFile('📡 Updated knownServerIps from /api/config/lab: ' + labResp.data.serverIps.join(', '));
      }
    } catch (_) { /* best-effort */ }

    return cfg;
  } catch (err) {
    console.warn('fetchAndApplyAgentConfig failed:', err && err.message ? err.message : err);
    return null;
  }
}

// testBackendUrl, autoDiscoverBackend, performEnrollment — aliased from modules/networking.js (see top)

ipcMain.handle('enroll-device', async (ev, name) => {
  // Basic validation to avoid unexpected inputs from the renderer
  try {
    if (!name || typeof name !== 'string') throw new Error('invalid_name');
    const safe = name.trim().slice(0, 128);
    return await performEnrollment(safe);
  } catch (err) {
    logToFile('enroll-device validation error: ' + (err && err.message ? err.message : String(err)));
    throw err;
  }
});

// ============================================================================ 
// Network Adapter Power Management Fix (Windows)
// Prevents disconnections on both WiFi and Ethernet (LAN) connections
// ============================================================================

async function fixNetworkPowerManagement() {
  if (process.platform !== 'win32') return;
  
  try {
    logToFile('🔧 Configuring network adapter power settings to prevent disconnections...');
    const { exec } = require('child_process');
    const util = require('util');
    const execPromise = util.promisify(exec);
    
    // Disable WiFi adapter power saving in all power plans
    const powerSchemes = [
      '381b4222-f694-41f0-9685-ff5bb260df2e', // Balanced
      '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c', // High Performance
      'a1841308-3541-4fab-bc81-f71556f20b4a'  // Power Saver
    ];
    
    for (const scheme of powerSchemes) {
      try {
        // WiFi adapter power saving: plugged in (AC)
        await execPromise(`powercfg /setacvalueindex ${scheme} 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1 12bbebe6-58d6-4636-95bb-3217ef867c1a 0`);
        // WiFi adapter power saving: on battery (DC)
        await execPromise(`powercfg /setdcvalueindex ${scheme} 19cbb8fa-5279-450e-9fac-8a3d5fedd0c1 12bbebe6-58d6-4636-95bb-3217ef867c1a 0`);
      } catch (e) {
        // Scheme might not exist, continue
      }
    }
    
    // Disable USB selective suspend (affects USB WiFi adapters and some USB Ethernet adapters)
    for (const scheme of powerSchemes) {
      try {
        await execPromise(`powercfg /setacvalueindex ${scheme} 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0`);
        await execPromise(`powercfg /setdcvalueindex ${scheme} 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0`);
      } catch (e) {
        // Continue on error
      }
    }
    
    // Disable "Allow the computer to turn off this device to save power" for ALL network adapters
    // This affects both WiFi and Ethernet adapters
    try {
      const psCommand = `
        Get-NetAdapter | Where-Object {$_.Status -eq 'Up'} | ForEach-Object {
          $adapter = Get-NetAdapterPowerManagement -Name $_.Name -ErrorAction SilentlyContinue
          if ($adapter) {
            Disable-NetAdapterPowerManagement -Name $_.Name -Confirm:$false -ErrorAction SilentlyContinue
            Write-Host "Disabled power management for: $($_.Name)"
          }
        }
      `;
      await execPromise(`powershell -Command "${psCommand.replace(/\n/g, ' ')}"`);
      logToFile('✅ Disabled power management for all active network adapters (WiFi + Ethernet)');
    } catch (e) {
      logToFile('⚠️ PowerShell network adapter config failed (may require admin): ' + e.message);
    }
    
    // Apply the current scheme to activate changes
    await execPromise('powercfg /setactive SCHEME_CURRENT');
    
    logToFile('✅ Network power management configured - disconnections should be prevented for WiFi and LAN');
    console.log('✅ Network power management configured for WiFi and Ethernet (LAN)');
  } catch (error) {
    logToFile('⚠️ Failed to configure network power settings: ' + error.message);
    console.warn('⚠️ Network power configuration failed:', error.message);
  }
}

// ============================================================================ 
// App Lifecycle
// ============================================================================ 

// Flag to prevent multiple initializations
let appInitialized = false;

app.whenReady().then(async () => {
  // CRITICAL: Prevent multiple initializations
  if (appInitialized) {
    console.log('⚠️ App already initialized, skipping...');
    return;
  }
  appInitialized = true;

  // ---- Initialize extracted modules ----
  const _moduleCtx = {
    app,
    BrowserWindow,
    ipcMain,
    dialog,
    shell,
    session,
    globalShortcut,
    nativeImage,
    mainWindow,
    config,
    store,
    logToFile,
  };
  _shortcutsModule.init(_moduleCtx);
  _shellUtils.init(_moduleCtx);
  _loggingModule.init(_moduleCtx);
  _tokenManager.init(_moduleCtx, { getDeviceId: () => deviceId });
  _signatureVerifier.init({ config, logToFile });
  _networking.init(_moduleCtx, {
    CONFIG,
    tokenManager: _tokenManager,
    getDeviceId: () => deviceId,
    getDeviceToken: () => deviceToken,
    getBackendUrl: () => backendUrl,
  });

  // Start UDP LAN discovery listener — auto-configure backendUrl when server broadcasts
  try {
    if (typeof _networking.startUdpDiscoveryListener === 'function') {
      _networking.startUdpDiscoveryListener((discoveredUrl) => {
        if (!backendUrl || backendUrl === 'http://localhost:4000' || backendUrl === 'http://127.0.0.1:4000') {
          logToFile(`[UDP Discovery] Auto-configured backend URL: ${discoveredUrl}`);
          backendUrl = discoveredUrl;
          if (store) store.set('backendUrl', discoveredUrl);
        }
      });
    }
  } catch (e) { logToFile('UDP discovery listener error: ' + (e && e.message)); }
  // ---- End module initialization ----
  
  // Initialize security features
  console.log('🔒 Initializing security system...');
  detectDebugger();
  setupSecurityHeaders();
  
  // Hide dock icon on macOS - app runs in menu bar only
  if (process.platform === 'darwin') {
    try {
      app.dock.hide();
    } catch (e) {
      logToFile('Failed to hide dock icon: ' + String(e));
    }
  }
  
  logDir = path.join(app.getPath('userData'), 'logs');
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }
  logFile = path.join(logDir, `agent-${Date.now()}.log`);

  console.log('✅ Security system initialized');
  
  // Resume process block enforcement if any blocked processes from previous session
  if (store.get('blockedProcesses', []).length > 0) {
    _startProcessBlockWatchdog();
  }
  
  // Fix network adapter power management on Windows to prevent disconnections
  // Works for both WiFi and Ethernet (LAN) connections
  // PERF: Run non-blocking to avoid startup lag (was await)
  if (process.platform === 'win32') {
    fixNetworkPowerManagement().catch(e => logToFile('⚠️ Network PM fix error: ' + String(e)));
  }
  
  initializeApp();
  setupAutoUpdater();
  // --- SocketService integration: production-ready agent WebSocket client ---
  try {
    const SocketService = require('./socketService');
    // Derive WebSocket URL from the resolved backendUrl (which reads backend.json correctly)
    // Convert http(s):// to ws(s):// for WebSocket connection
    const wsBaseUrl = (() => {
      // Priority: env var > resolved backendUrl > config > fallback
      const base = process.env.BACKEND_WS_URL || _getResolvedBackendUrl();
      return base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
    })();
    const socket = new SocketService({
      url: wsBaseUrl,
      // Use the registered MongoDB ObjectId (stored after /api/devices/register response)
      // Falls back to env vars / hostname only if deviceId is not yet available
      deviceId: deviceId || store.get('deviceId') || process.env.DEVICE_ID || process.env.COMPUTERNAME || require('os').hostname(),
      // Provide token getter that will attempt common envs, files, and secure store
      getToken: async () => {
        // Prefer explicit env var
        if (process.env.DEVICE_TOKEN) return process.env.DEVICE_TOKEN;
        // Try reading token file in userData (written by saveToken)
        try {
          const p = path.join(app.getPath('userData'), 'device.token');
          if (fs.existsSync(p)) {
            const t = fs.readFileSync(p, 'utf8').trim();
            if (t) return t;
          }
        } catch (e) {}
        // Fallback: try the main getToken() which reads keytar/electron-store
        try {
          const t = await getToken();
          if (t) return t;
        } catch (e) {}
        // Last resort: use the in-memory deviceToken if available
        if (deviceToken) return deviceToken;
        return null;
      }
    });

    // Expose for other modules to register children or send logs
    global.socketService = socket;
    // Drain any pending child registrations captured earlier
    try {
      if (global._pendingChildRegs && Array.isArray(global._pendingChildRegs) && global._pendingChildRegs.length > 0) {
        for (const c of global._pendingChildRegs) {
          try { socket.registerChild(c); } catch (e) {}
        }
        global._pendingChildRegs = [];
      }
    } catch (e) {}

    // Forward incoming 'command' messages to renderer and auto-ack if handler absent
    // Attach ExamManager to handle exam-specific commands
    try {
      const ExamManager = require('./src/services/examManager');
      const examManager = new ExamManager({ mainWindow, logger: console });
      global.examManager = examManager;
      if (mainWindow) examManager.setMainWindow(mainWindow);

      // Register a fail-safe global shortcut to unlock (password protected)
      try {
        const prompt = require('electron-prompt');
        const SECURITY = require('./security');
        const registered = globalShortcut.register('CommandOrControl+Shift+L', async () => {
          try {
            const ok = await SECURITY.showExitPasswordDialog(mainWindow);
            if (ok) {
              // Use the unified stopExamMode() to properly restore ALL restrictions
              // (firewall rules, registry settings, USB, shortcuts, etc.)
              try {
                await stopExamMode();
              } catch (e) {
                logToFile('Fail-safe: stopExamMode error: ' + (e && e.message ? e.message : String(e)));
                // Fallback: at least disable ExamManager timers
                try { await examManager.disableExamMode(); } catch (_) {}
              }
              try { dialog.showMessageBox({ type: 'info', message: 'Exam Mode disabled — all restrictions removed', buttons: ['OK'] }); } catch (e) {}
            }
          } catch (e) {
            logToFile('Fail-safe shortcut error: ' + (e && e.message ? e.message : String(e)));
          }
        });
        if (registered) console.log('ExamManager: fail-safe unlock shortcut registered');
      } catch (e) {}
    } catch (e) {
      console.warn('ExamManager: failed to initialize', e && e.message ? e.message : e);
    }

    socket.on('command', async (cmd) => {
      try {
        // --- Command signature verification ---
        // When AGENT_SIGNING_KEY is configured, ALL commands must carry a valid signature.
        // When signing key is not configured but app is packaged, PRIVILEGED commands are rejected.
        const isPackaged = app.isPackaged || (typeof process.resourcesPath === 'string' && !process.resourcesPath.includes('node_modules'));
        const cmdName = cmd.command || cmd.type || '';
        const isPrivileged = PRIVILEGED_COMMANDS.has(cmdName);

        if (AGENT_SIGNING_KEY) {
          // Signing key is set — enforce signature on ALL commands
          if (!cmd._signature || !cmd._signedAt) {
            logToFile(`❌ Rejecting unsigned command: ${cmdName} (signing key configured)`);
            socket.sendLog('warn', 'Rejected unsigned command — signature required', { id: cmd.id });
            socket.reportCommandResult({ id: cmd.id, status: 'failed', result: { reason: 'signature_required' } }).catch(() => {});
            return;
          }
          const ok = verifySignatureForPayload(cmd.command || cmd.params || {}, cmd._signature, cmd._signedAt, AGENT_SIGNING_KEY, AGENT_SIGNATURE_MAX_AGE_MS);
          if (!ok) {
            logToFile(`❌ Rejected command with invalid signature: ${cmdName}`);
            socket.sendLog('warn', 'Rejected command due to invalid signature', { id: cmd.id });
            socket.reportCommandResult({ id: cmd.id, status: 'failed', result: { reason: 'invalid_signature' } }).catch(() => {});
            return;
          }
        } else if (isPackaged && isPrivileged) {
          // No signing key in packaged build — allow privileged commands but log a warning.
          // In local LAN deployments, the signing key is often not configured on either side.
          // Commands are still delivered over authenticated WebSocket connections from the backend.
          logToFile(`⚠️ Allowing privileged command without signing key (LAN mode): ${cmdName}`);
        }

        // Handle exam commands locally in main process
        try { socket.send('acknowledgement', { commandId: cmd.id, status: 'received' }); } catch (e) {}

        if (cmd && (cmd.command === 'enable_exam_mode' || cmd.command === 'start_exam_mode')) {
          try {
            // Use the unified startExamMode which handles all platforms + ExamManager
            await startExamMode(cmd.params || {});
            await socket.reportCommandResult({ id: cmd.id, status: 'completed', result: { applied: true } });
          } catch (err) {
            await socket.reportCommandResult({ id: cmd.id, status: 'failed', result: { error: err && err.message ? err.message : String(err) } }).catch(() => {});
          }
          return;
        }

        if (cmd && (cmd.command === 'disable_exam_mode' || cmd.command === 'stop_exam_mode')) {
          try {
            // Use the unified stopExamMode which handles all platforms + ExamManager
            await stopExamMode();
            await socket.reportCommandResult({ id: cmd.id, status: 'completed', result: { applied: true } });
          } catch (err) {
            await socket.reportCommandResult({ id: cmd.id, status: 'failed', result: { error: err && err.message ? err.message : String(err) } }).catch(() => {});
          }
          return;
        }

        if (cmd && cmd.command === 'extend_exam_time') {
          try {
            const additionalMinutes = cmd.params?.additionalMinutes || cmd.params?.minutes || 0;
            const currentStartTime = store.get('examStartTime');
            const currentSettings = store.get('examSettings') || {};
            const currentDuration = currentSettings.examDuration || currentSettings.duration || 0;

            if (additionalMinutes > 0 && currentDuration > 0) {
              // Extend the duration in stored settings
              const newDuration = currentDuration + additionalMinutes;
              store.set('examSettings', { ...currentSettings, examDuration: newDuration, duration: newDuration });
              logToFile(`Exam time extended by ${additionalMinutes} min → new duration: ${newDuration} min`);

              // Also update ExamManager's persisted state if it uses object format
              const examModeState = store.get('examMode');
              if (examModeState && typeof examModeState === 'object' && examModeState.isExamActive) {
                const updatedSettings = { ...(examModeState.settings || {}), examDuration: newDuration, duration: newDuration };
                store.set('examMode', { ...examModeState, settings: updatedSettings });
              }
            } else {
              logToFile(`Exam time extend: additionalMinutes=${additionalMinutes}, currentDuration=${currentDuration} — no change`);
            }

            // Show notification to student
            try {
              const { Notification: ElNotification } = require('electron');
              if (ElNotification.isSupported()) {
                new ElNotification({
                  title: 'Exam Time Extended',
                  body: `${additionalMinutes} additional minutes have been added.`,
                  silent: false
                }).show();
              }
            } catch (_) {}

            await socket.reportCommandResult({ id: cmd.id, status: 'completed', result: { applied: true, additionalMinutes } });
          } catch (err) {
            await socket.reportCommandResult({ id: cmd.id, status: 'failed', result: { error: err && err.message ? err.message : String(err) } }).catch(() => {});
          }
          return;
        }

        // Route practical/service commands directly to handleCommand so enforcement actually starts
        const SERVICE_COMMANDS = [
          'apply_blocked_apps', 'apply_allowed_apps', 'revoke_blocklist',
          'practical_distribute_file', 'request_submission', 'distribute_file',
          'block_process', 'unblock_process', 'block_websites', 'unblock_websites',
          'start_mcq_test', 'stop_mcq_test', 'emergency_override', 'emergency_reset',
          'kill_process', 'restart'
        ];
        if (cmd && cmd.command && SERVICE_COMMANDS.includes(cmd.command)) {
          try {
            await handleCommand(cmd);
            await socket.reportCommandResult({ id: cmd.id, status: 'completed', result: { applied: true } });
          } catch (err) {
            logToFile(`SocketService: error executing ${cmd.command}: ${err && err.message ? err.message : String(err)}`);
            await socket.reportCommandResult({ id: cmd.id, status: 'failed', result: { error: err && err.message ? err.message : String(err) } }).catch(() => {});
          }
          return;
        }

        // Deliver remaining UI-bound commands to renderer if available, else ack
        if (mainWindow && mainWindow.webContents && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('agent:command', cmd);
        } else {
          // No UI - do a default no-op accept and ack execution
          socket.reportCommandResult({ id: cmd.id, status: 'completed', result: { accepted: true } }).catch(() => {});
          try { socket.send('acknowledgement', { commandId: cmd.id, status: 'executed' }); } catch (e) {}
        }
      } catch (err) {
        socket.sendLog('error', 'Error handling incoming command', { err: err && err.message ? err.message : String(err), id: cmd && cmd.id });
      }
    });

    socket.on('connect', () => socket.sendLog('info', 'Agent socket connected').catch(() => {}));
    socket.on('disconnect', (info) => socket.sendLog('warn', 'Agent socket disconnected', info).catch(() => {}));
    socket.on('reconnect_scheduled', (info) => socket.sendLog('info', 'Agent socket reconnect scheduled', info).catch(() => {}));
    socket.on('error', (err) => socket.sendLog('error', 'Agent socket error', { err: err && err.message ? err.message : String(err) }).catch(() => {}));

    // Start connection (non-blocking)
    socket.connect().catch(() => {});

    // =========================================================================
    // NETWORK CHANGE DETECTION: Force-reconnect on network status changes
    // Uses Electron's powerMonitor and net module to detect link-up events.
    // =========================================================================
    try {
      const { powerMonitor, net } = require('electron');
      // When resuming from sleep/hibernate, network likely changed
      powerMonitor.on('resume', () => {
        logToFile('🔌 System resumed from sleep — force-reconnecting WebSocket & backend');
        socket.forceReconnect();
        // Also retry the HTTP connection
        if (connectionState !== 'connected') {
          reconnectTimer && clearTimeout(reconnectTimer);
          backendRetryAttempts = 0;
          connectionState = 'disconnected';
          connectToBackend().catch(() => {});
        }
      });
      // Electron 'net' module emits 'online' when OS reports network available
      if (net && typeof net.isOnline === 'function') {
        // poll-based: check every 30s for online status change (reduced from 10s)
        let _wasOnline = net.isOnline();
        setInterval(() => {
          const nowOnline = net.isOnline();
          if (nowOnline && !_wasOnline) {
            logToFile('🔌 Network came online — force-reconnecting');
            socket.forceReconnect();
            if (connectionState !== 'connected') {
              reconnectTimer && clearTimeout(reconnectTimer);
              backendRetryAttempts = 0;
              connectionState = 'disconnected';
              connectToBackend().catch(() => {});
            }
          }
          _wasOnline = nowOnline;
        }, 30000);
      }
      logToFile('✅ Network change detection enabled (resume + online poll 30s)');
    } catch (e) {
      logToFile('⚠️ Network change detection setup failed: ' + String(e));
    }
    // On connect, fetch server-driven agent config
    try {
      socket.on('connect', () => { fetchAndApplyAgentConfig().catch(() => {}); });
      // Listen for server-pushed config updates
      socket.on('message', (data) => {
        try {
          if (data && data.type === 'config:update') {
            console.log('🔁 Received config:update from server, reloading config');
            fetchAndApplyAgentConfig().catch(() => {});
          }
        } catch (e) {}
      });
    } catch (e) {}

    // Hook graceful shutdown so we persist outbox and kill children
    const shutdown = async () => {
      try {
        await socket.gracefulShutdown({ flushTimeout: 2000 });
      } catch (e) {}
    };
    app.on('before-quit', shutdown);
    process.on('SIGINT', async () => { await shutdown(); process.exit(0); });
    process.on('SIGTERM', async () => { await shutdown(); process.exit(0); });
  } catch (e) {
    console.warn('SocketService integration failed:', e && e.message ? e.message : String(e));
  }
});

// IPC: display a global always-on-top message
ipcMain.on('show-global-message', (event, payload) => {
  showMessageWindow(payload);
});

ipcMain.on('close-global-message', () => {
  try {
    if (messageWindow && !messageWindow.isDestroyed()) {
      messageWindow.close();
    }
  } catch (e) {}
});

app.on('window-all-closed', (e) => {
  // Don't quit on window close - keep running in tray (especially in background mode)
  e.preventDefault();
  
  if (isBackgroundMode) {
    logToFile('📍 All windows closed - continuing in background mode (tray only)');
  } else {
    logToFile('📍 Main window closed - agent continues running in system tray');
  }
});

app.on('activate', () => {
  // On macOS, require admin auth to access settings window
  if (setupWizardWindow && !setupWizardWindow.isDestroyed()) {
    setupWizardWindow.show();
    setupWizardWindow.focus();
  } else if (mainWindow === null && appInitialized) {
    createMainWindow();
  } else {
    // Require admin auth instead of directly showing mainWindow
    createLoginWindow();
  }
});

// Flags and protection state for quitting/uninstalling
let quitAuthorized = false;
let allowQuit = false; // explicit allow flag for quit flow

// Admin password for protected operations (should be set during setup)
const ADMIN_PASSWORD_HASH = store.get('adminPassword', null) || store.get('adminPasswordHash', null);

// Admin auth rate-limiting / lockout state
const adminAuthState = {
  failures: 0,
  firstFailureAt: 0,
  lockedUntil: 0
};

const ADMIN_MAX_FAILURES = 5;
const ADMIN_FAILURE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const ADMIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes

// Prevent unauthorized quit attempts
app.on('before-quit', (e) => {
  // Block unauthorized quit when admin password is set (any mode, not just production)
  const currentAdminHash = store.get('adminPassword', null) || store.get('adminPasswordHash', null);
  const currentAdminPw = store.get('adminPassword', null);
  const hasAdminProtection = !!(currentAdminHash || currentAdminPw);
  const now = Date.now();
  if (!quitAuthorized && hasAdminProtection) {
    // If admin auth is currently locked out, also block attempts
    if (adminAuthState.lockedUntil && now < adminAuthState.lockedUntil) {
      e.preventDefault();
      logToFile('🚫 Quit attempt blocked during admin lockout');
      return;
    }

    e.preventDefault();
    logToFile('🚫 Unauthorized quit attempt blocked — admin password required');

    // Show login window for exit authorization
    _loginContext = { isExitAuth: true, title: 'Exit Agent', message: 'Enter admin password to exit the agent.' };
    createLoginWindow();

    // Show notification about blocked quit (best-effort)
    if (tray) {
      try { tray.displayBalloon({ title: 'Lockstep Agent', content: 'Agent cannot be stopped without admin authorization.', iconType: 'warning' }); } catch (err) {}
    }
    return;
  }

  logToFile('🛑 Agent quitting...');
  app.isQuiting = true;
  stopMonitoring();
  // REMOVE stopPythonAgent();
  if (tray) tray.destroy();
  if (securityTray) {
    try {
      securityTray.destroy();
      logToFile('🔐 Security tray cleaned up');
    } catch (err) {
      logToFile('Error cleaning up security tray: ' + String(err));
    }
  }
});

// ============================================================================ 
// Auto-Updater (extracted to modules/updates.js — legacy aliases kept)
// ============================================================================ 

function setupAutoUpdater() {
  if (!CONFIG.autoUpdate || process.env.NODE_ENV === 'development') {
    return;
  }
  // Delegate to the updates module which handles all event wiring
  try {
    const ctx = {
      app,
      ipcMain,
      mainWindow,
      logToFile,
    };
    _modules.updatesModule.init(ctx);
  } catch (err) {
    logToFile('Auto-updater initialization error: ' + (err && err.message ? err.message : String(err)));
  }
}

function safeCheckForUpdates() {
  try {
    if (autoUpdater && typeof autoUpdater.checkForUpdatesAndNotify === 'function') {
      autoUpdater.checkForUpdatesAndNotify();
    } else {
      logToFile('Auto-updater not available or checkForUpdatesAndNotify missing — skip.');
    }
  } catch (err) {
    logToFile('safeCheckForUpdates error: ' + (err && err.message ? err.message : String(err)));
  }
}

// ============================================================================ 
// Service Management
// ============================================================================ 

async function installService() {
  try {
    const platform = process.platform;
    logToFile(`🔧 Installing service for ${platform}...`);

    if (platform === 'win32') {
      await installWindowsService();
    } else if (platform === 'darwin') {
      await installMacOSService();
    } else if (platform === 'linux') {
      await installLinuxService();
    }

    isServiceInstalled = true;
    logToFile('✅ Service installed successfully');
    return true;
  } catch (error) {
    logToFile(`❌ Service installation failed: ${error.message}`);
    return false;
  }
}

async function installMacOSService() {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(__dirname, 'install_macos_service.sh');
    exec(`chmod +x "${scriptPath}" && "${scriptPath}"`, (error, stdout, stderr) => {
      if (error) {
        logToFile(`macOS service install stdout: ${stdout}`);
        logToFile(`macOS service install stderr: ${stderr}`);
        reject(error);
      } else {
        logToFile(`macOS service installed: ${stdout}`);
        resolve();
      }
    });
  });
}

async function installLinuxService() {
  return new Promise((resolve, reject) => {
    const scriptPath = path.join(__dirname, 'install_linux_service.sh');
    exec(`chmod +x "${scriptPath}" && sudo "${scriptPath}"`, (error, stdout, stderr) => {
      if (error) {
        logToFile(`Linux service install stdout: ${stdout}`);
        logToFile(`Linux service install stderr: ${stderr}`);
        reject(error);
      } else {
        logToFile(`Linux service installed: ${stdout}`);
        resolve();
      }
    });
  });
}

async function installWindowsService() {
  const { execSync } = require('child_process');
  const exePath = process.execPath;
  const installDir = path.dirname(exePath);
  const serviceName = 'LabMonitorAgent';
  const displayName = 'LabMonitor Agent Service';
  const backendUrlForService = backendUrl || store.get('backendUrl') || 'http://127.0.0.1:4000';

  logToFile(`🔧 Installing Windows service inline (no .bat dependency)...`);
  logToFile(`   ExePath: ${exePath}`);
  logToFile(`   InstallDir: ${installDir}`);
  logToFile(`   BackendURL: ${backendUrlForService}`);

  // 1) Copy app to C:\Program Files\LabMonitor if not already there
  const targetDir = 'C:\\Program Files\\LabMonitor';
  let serviceExePath = exePath;
  try {
    if (!installDir.startsWith(targetDir)) {
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      // Copy entire directory contents
      execSync(`xcopy "${installDir}\\*" "${targetDir}\\" /E /I /Y /Q`, { timeout: 30000 });
      serviceExePath = path.join(targetDir, path.basename(exePath));
      logToFile(`✅ Copied agent to ${targetDir}`);
    }
  } catch (e) {
    logToFile(`⚠️ Could not copy to Program Files (using current location): ${e.message}`);
    serviceExePath = exePath;
  }

  // 2) Write backend config for service mode
  try {
    const configDir = path.join(targetDir, 'config');
    if (!fs.existsSync(configDir)) fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'backend.json'), JSON.stringify({
      backendUrl: backendUrlForService,
      installedAt: new Date().toISOString()
    }, null, 2));
    logToFile('✅ Service config written');
  } catch (e) {
    logToFile('⚠️ Could not write service config: ' + e.message);
  }

  // 3) Stop & delete any existing service
  try { execSync(`sc stop ${serviceName} 2>nul`, { timeout: 10000 }); } catch (_) {}
  try { execSync(`sc delete ${serviceName} 2>nul`, { timeout: 10000 }); } catch (_) {}
  // Wait for service to fully stop
  await new Promise(r => setTimeout(r, 2000));

  // 4) Create the Windows service
  //    Use sc.exe create with auto start, running as LocalSystem
  //    The agent detects --headless flag to run in service mode
  try {
    const binPath = `"${serviceExePath}" --headless --autostart`;
    execSync(`sc create ${serviceName} binPath= "${binPath}" start= auto DisplayName= "${displayName}" obj= LocalSystem`, { timeout: 15000 });
    logToFile('✅ Windows service created');
  } catch (e) {
    // Fallback: try nssm if available (for Electron apps that need a wrapper)
    logToFile(`⚠️ sc create failed: ${e.message}. Trying nssm fallback...`);
    try {
      // Check for nssm in PATH or alongside the app
      const nssmPath = fs.existsSync(path.join(installDir, 'nssm.exe'))
        ? path.join(installDir, 'nssm.exe')
        : 'nssm';
      execSync(`"${nssmPath}" install ${serviceName} "${serviceExePath}" --headless --autostart`, { timeout: 15000 });
      execSync(`"${nssmPath}" set ${serviceName} AppDirectory "${path.dirname(serviceExePath)}"`, { timeout: 5000 });
      execSync(`"${nssmPath}" set ${serviceName} DisplayName "${displayName}"`, { timeout: 5000 });
      execSync(`"${nssmPath}" set ${serviceName} Start SERVICE_AUTO_START`, { timeout: 5000 });
      execSync(`"${nssmPath}" set ${serviceName} AppStdout "${path.join(targetDir, 'logs', 'service-stdout.log')}"`, { timeout: 5000 });
      execSync(`"${nssmPath}" set ${serviceName} AppStderr "${path.join(targetDir, 'logs', 'service-stderr.log')}"`, { timeout: 5000 });
      logToFile('✅ Windows service created via nssm');
    } catch (e2) {
      throw new Error(`Failed to create service (sc: ${e.message}, nssm: ${e2.message})`);
    }
  }

  // 5) Set service description
  try {
    execSync(`sc description ${serviceName} "LabMonitor Agent - Automated lab monitoring and management service"`, { timeout: 5000 });
  } catch (_) {}

  // 6) Configure service recovery: restart on 1st, 2nd, and 3rd failure
  try {
    execSync(`sc failure ${serviceName} reset= 86400 actions= restart/5000/restart/10000/restart/30000`, { timeout: 5000 });
    logToFile('✅ Service recovery policy set (auto-restart on failure)');
  } catch (e) {
    logToFile('⚠️ Could not set service recovery: ' + e.message);
  }

  // 7) Set restrictive ACLs on install directory
  try {
    // Deny delete/modify for Users group, allow Read+Execute
    execSync(`icacls "${targetDir}" /deny "Users:(OI)(CI)(D,DC,WDAC,WO,WD,AD,WA)" /T /Q`, { timeout: 15000 });
    execSync(`icacls "${targetDir}" /grant "Users:(OI)(CI)(RX)" /T /Q`, { timeout: 15000 });
    // Full control for Administrators and SYSTEM
    execSync(`icacls "${targetDir}" /grant "Administrators:(OI)(CI)(F)" /T /Q`, { timeout: 15000 });
    execSync(`icacls "${targetDir}" /grant "SYSTEM:(OI)(CI)(F)" /T /Q`, { timeout: 15000 });
    logToFile('✅ Directory ACLs hardened');
  } catch (e) {
    logToFile('⚠️ ACL hardening failed: ' + e.message);
  }

  // 8) Harden service DACL (deny stop/delete for Users)
  try {
    const sdCmd = `sc sdset ${serviceName} D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;SU)`;
    execSync(sdCmd, { timeout: 5000 });
    logToFile('✅ Service DACL hardened (deny stop/delete for Users)');
  } catch (e) {
    logToFile('⚠️ Service DACL hardening failed: ' + e.message);
  }

  // 9) Hide from Add/Remove Programs
  try {
    execSync(`reg add "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\LabMonitor" /v SystemComponent /t REG_DWORD /d 1 /f`, { timeout: 5000 });
    logToFile('✅ Hidden from Add/Remove Programs');
  } catch (e) {
    logToFile('⚠️ Could not hide from Add/Remove Programs: ' + e.message);
  }

  // 10) Start the service
  try {
    execSync(`sc start ${serviceName}`, { timeout: 15000 });
    logToFile('✅ Windows service started');
  } catch (e) {
    logToFile('⚠️ Service start failed (will start on next boot): ' + e.message);
  }

  logToFile('✅ Windows service installation complete');
}

// ============================================================================ 
// Initialization
// ============================================================================ 

const WebSocket = require('ws');
const IPC_PORT = 4099; // Port for internal IPC between service and user-agent (must not conflict with backend WS port 4001)
var ipcServer = null;
var userAgentSocket = null;

// ============================================================================
// PRODUCTION MODE: Background Service & Process Protection
// ============================================================================

let isBackgroundMode = false;
let isFirstRun = false;

// Prevent students from killing the process (fully async — never blocks main thread)
async function setupProcessProtection() {
  const util = require('util');
  const execPromise = util.promisify(require('child_process').exec);
  
  if (process.platform === 'win32') {
    // 1) Set process priority to High to resist casual Task Manager kills
    try {
      await execPromise(`powershell -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process -Filter \\"ProcessId=${process.pid}\\" | Invoke-CimMethod -MethodName SetPriority -Arguments @{Priority=128}"`, { timeout: 8000 });
      logToFile('✅ Process priority set to High');
    } catch (e) {
      try {
        await execPromise('wmic process where processid="' + process.pid + '" CALL setpriority 128', { timeout: 5000 });
        logToFile('✅ Process priority set to High (wmic fallback)');
      } catch (e2) {
        logToFile('⚠️ Could not set process priority: ' + String(e2));
      }
    }
    
    // 2) Deny PROCESS_TERMINATE rights to non-admin users via PowerShell
    try {
      const ps = `
$proc = Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue
if ($proc) {
  $handle = $proc.Handle
  $rule = New-Object System.Security.AccessControl.ProcessAccessRule(
    [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-545'),
    [System.Security.AccessControl.ProcessAccessRights]::Terminate,
    [System.Security.AccessControl.AccessControlType]::Deny
  )
  try {
    $sec = $proc.GetAccessControl()
    $sec.AddAccessRule($rule)
    $proc.SetAccessControl($sec)
  } catch { }
}`;
      await execPromise(`powershell -NoProfile -NonInteractive -Command "${ps.replace(/"/g, '\\"').replace(/\n/g, '; ')}"`, { timeout: 10000 });
      logToFile('✅ Process DACL protection applied (deny terminate for Users)');
    } catch (e) {
      logToFile('⚠️ DACL process protection failed (may need admin): ' + String(e));
    }
    
    // 3) Register as a critical process (BSOD on kill — USE WITH CAUTION)
    if (process.env.LABMONITOR_CRITICAL_PROCESS === 'true') {
      try {
        await execPromise(`powershell -NoProfile -Command "[System.Diagnostics.Process]::GetCurrentProcess().PriorityClass = 'RealTime'"`, { timeout: 5000 });
        logToFile('⚠️ Critical process mode enabled (RealTime priority)');
      } catch (e) {}
    }
  } else if (process.platform === 'linux') {
    try { await execPromise(`renice -n -20 -p ${process.pid} 2>/dev/null || true`, { timeout: 3000 }); } catch (e) {}
    try { await require('fs').promises.writeFile(`/proc/${process.pid}/oom_score_adj`, '-1000'); logToFile('✅ OOM protection enabled'); } catch (e) {}
  } else if (process.platform === 'darwin') {
    try { await execPromise(`renice -n -20 -p ${process.pid} 2>/dev/null || true`, { timeout: 3000 }); } catch (e) {}
  }
  
  logToFile('✅ Process protection enabled');
}

// ── IFEO Self-Protection ──
// Prevents students from using Image File Execution Options (IFEO) debugger
// redirection to block the agent executable from launching.
// Also periodically checks and cleans any IFEO entries targeting the agent.
async function protectAgainstIFEO() {
  if (process.platform !== 'win32') return;
  const util = require('util');
  const execPromise = util.promisify(require('child_process').exec);
  const agentExeName = path.basename(process.execPath).toLowerCase();
  const protectedNames = [agentExeName, 'labmonitor.exe', 'icywall-lockstep.exe', 'lockstep-agent.exe'];

  async function cleanIFEOEntries() {
    for (const exeName of protectedNames) {
      try {
        const keyPath = `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\${exeName}`;
        const { stdout: result } = await execPromise(`reg query "${keyPath}" /v Debugger 2>nul`, { encoding: 'utf8', timeout: 5000 });
        if (result && result.includes('Debugger')) {
          await execPromise(`reg delete "${keyPath}" /v Debugger /f 2>nul`, { timeout: 5000 });
          logToFile(`🛡️ IFEO: Removed malicious Debugger entry for ${exeName}`);
          reportActivityEvent('tamper_attempt', {
            action: 'ifeo_debugger_removed',
            targetExe: exeName,
            timestamp: new Date().toISOString()
          }).catch(() => {});
        }
      } catch (_) {
        // Key doesn't exist — that's good, no tampering
      }
    }
  }

  // Clean on startup
  await cleanIFEOEntries();

  // Protect our IFEO key with deny-write ACL for Users group
  for (const exeName of protectedNames) {
    try {
      const keyPath = `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\${exeName}`;
      await execPromise(`reg add "${keyPath}" /f 2>nul`, { timeout: 5000 });
      const ps = `
$key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\${exeName.replace(/'/g, "''")}', $true)
if ($key) {
  $acl = $key.GetAccessControl()
  $rule = New-Object System.Security.AccessControl.RegistryAccessRule(
    [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-545'),
    [System.Security.AccessControl.RegistryRights]::SetValue,
    [System.Security.AccessControl.AccessControlType]::Deny
  )
  $acl.AddAccessRule($rule)
  $key.SetAccessControl($acl)
  $key.Close()
}`;
      await execPromise(`powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(ps, 'utf16le').toString('base64')}`, { timeout: 10000 });
      logToFile(`✅ IFEO key protected for ${exeName}`);
    } catch (e) {
      logToFile(`⚠️ IFEO key protection for ${exeName} failed: ${e.message}`);
    }
  }

  // Periodic check every 2 minutes
  const ifeoGuardInterval = setInterval(() => {
    cleanIFEOEntries().catch(e => logToFile('IFEO guard error: ' + String(e)));
  }, 120000);
  if (ifeoGuardInterval.unref) ifeoGuardInterval.unref();
  logToFile('✅ IFEO self-protection active');
}

// ── Registry Key ACL Protection ──
// Prevents students from deleting auto-start registry keys (Run keys, scheduled tasks)
async function protectRegistryKeys() {
  if (process.platform !== 'win32') return;
  const util = require('util');
  const execPromise = util.promisify(require('child_process').exec);

  // Protect HKLM Run key entry for LabMonitorAgent
  try {
    const ps = `
$runKeyPath = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run'
$key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($runKeyPath, $true)
if ($key) {
  $acl = $key.GetAccessControl()
  $rule = New-Object System.Security.AccessControl.RegistryAccessRule(
    [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-545'),
    [System.Security.AccessControl.RegistryRights]::Delete,
    [System.Security.AccessControl.AccessControlType]::Deny
  )
  $acl.AddAccessRule($rule)
  $key.SetAccessControl($acl)
  $key.Close()
}`;
    await execPromise(`powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(ps, 'utf16le').toString('base64')}`, { timeout: 10000 });
    logToFile('✅ HKLM Run key protected (deny delete for Users)');
  } catch (e) {
    logToFile('⚠️ HKLM Run key protection failed: ' + e.message);
  }

  // Protect scheduled task from deletion by non-admins
  try {
    await execPromise(`schtasks /change /tn "LabMonitorAgent" /ru "SYSTEM" 2>nul`, { timeout: 5000 });
    logToFile('✅ Scheduled task ownership set to SYSTEM');
  } catch (e) {
    // Task may not exist yet, that's fine
  }

  logToFile('✅ Registry key protection applied');
}

// Auto-restart on crash — uses SINGLE consolidated handler at end of file (L10454)
// Do not register duplicate handlers here.
function setupAutoRestart() {
  // Removed duplicate process.on('unhandledRejection') — already registered at line ~1031
}

// Check if running in production background mode
async function checkBackgroundMode() {
  if (process.platform === 'win32') {
    try {
      const util = require('util');
      const execPromise = util.promisify(require('child_process').exec);
      const { stdout: result } = await execPromise('reg query "HKLM\\Software\\LabMonitor\\Agent" /v BackgroundMode 2>nul', { encoding: 'utf8', timeout: 5000 });
      if (result.includes('0x1')) {
        isBackgroundMode = true;
        logToFile('✅ Running in BACKGROUND MODE (system tray only)');
      }
      
      const { stdout: firstRunResult } = await execPromise('reg query "HKLM\\Software\\LabMonitor\\Agent" /v FirstRun 2>nul', { encoding: 'utf8', timeout: 5000 });
      if (firstRunResult.includes('0x1')) {
        isFirstRun = true;
        logToFile('🔧 FIRST RUN detected - setup required');
      }
    } catch (e) {
      logToFile('⚠️ Not installed via NSIS installer - running in standard mode');
    }
  }
}

// Set system-wide auto-start (requires admin privileges)
async function enableSystemAutoStart() {
  // 1) Electron login item (cross-platform)
  try {
    app.setLoginItemSettings({
      openAtLogin: true,
      openAsHidden: true,
      // --service keeps this background instance from holding the single-instance lock
      // so the user can always open the UI by clicking the desktop shortcut.
      args: ['--hidden', '--autostart', '--service']
    });
    logToFile('✅ Electron login item auto-start enabled');
  } catch (e) {
    logToFile('⚠️ Electron login item failed: ' + String(e));
  }

  const exePath = process.execPath;
  const util = require('util');
  const execPromise = util.promisify(require('child_process').exec);
  
  if (process.platform === 'win32') {
    try {
      await execPromise(`reg add "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "LabMonitorAgent" /t REG_SZ /d "\\"${exePath}\\" --hidden --autostart --service" /f`, { timeout: 5000 });
      logToFile('✅ HKLM\\Run auto-start key set');
    } catch (e) {
      logToFile('⚠️ HKLM Run key write failed (needs admin): ' + String(e));
    }
    try {
      await execPromise(`reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "LabMonitorAgent" /t REG_SZ /d "\\"${exePath}\\" --hidden --autostart --service" /f`, { timeout: 5000 });
      logToFile('✅ HKCU\\Run auto-start key set');
    } catch (e) {
      logToFile('⚠️ HKCU Run key write failed: ' + String(e));
    }
    // Scheduled task on user logon (runs in user session with UI access)
    try {
      // NOTE: --service flag so this background instance does NOT hold the single-instance
      // lock, allowing the user to open the UI at any time via shortcut or `icywall-open`.
      await execPromise(`schtasks /create /tn "LabMonitorAgent" /tr "\\"${exePath}\\" --hidden --autostart --service" /sc onlogon /rl highest /f`, { timeout: 10000 });
      logToFile('✅ Scheduled Task (onlogon) auto-start created');
    } catch (e) {
      logToFile('⚠️ Scheduled Task (onlogon) creation failed: ' + String(e));
    }
    // Scheduled task on system boot (runs as SYSTEM before any user logs in)
    // This ensures the agent is ready as soon as the machine powers on
    try {
      await execPromise(`schtasks /create /tn "LabMonitorAgentBoot" /tr "\\"${exePath}\\" --hidden --autostart --service" /sc onstart /ru SYSTEM /rl highest /f`, { timeout: 10000 });
      logToFile('✅ Scheduled Task (onstart/SYSTEM) boot-level auto-start created');
    } catch (e) {
      logToFile('⚠️ Scheduled Task (onstart) creation failed: ' + String(e));
    }
    // Also create a startup shortcut in the All Users Startup folder as belt-and-suspenders
    try {
      const startupDir = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
      if (fs.existsSync(startupDir)) {
        // Create a VBS launcher that starts the agent hidden (avoids cmd flash)
        const vbsPath = path.join(startupDir, 'LabMonitorAgent.vbs');
        // --service prevents this instance from holding the single-instance lock
        const vbsContent = `Set WshShell = CreateObject("WScript.Shell")\r\nWshShell.Run """${exePath.replace(/\\/g, '\\\\')}""" & " --hidden --autostart --service", 0, False\r\n`;
        fs.writeFileSync(vbsPath, vbsContent, 'utf8');
        logToFile('✅ All Users Startup folder shortcut created');
      }
    } catch (e) {
      logToFile('⚠️ Startup folder shortcut creation failed: ' + String(e));
    }
  } else if (process.platform === 'darwin') {
    // 3) macOS: create a LaunchAgent plist (user-level, survives reboot)
    try {
      const plistDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
      if (!fs.existsSync(plistDir)) fs.mkdirSync(plistDir, { recursive: true });
      const plistPath = path.join(plistDir, 'com.labmonitor.agent.plist');
      const plistContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.labmonitor.agent</string>
  <key>ProgramArguments</key>
  <array>
    <string>${exePath}</string>
    <string>--hidden</string>
    <string>--autostart</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>ThrottleInterval</key>
  <integer>10</integer>
</dict>
</plist>`;
      fs.writeFileSync(plistPath, plistContent, 'utf8');
      try { await execPromise(`launchctl bootstrap gui/$(id -u) "${plistPath}"`, { timeout: 5000 }); } catch (e) {
        try { await execPromise(`launchctl load -w "${plistPath}"`, { timeout: 5000 }); } catch (e2) {
          // May already be loaded, that's fine
        }
      }
      logToFile('✅ macOS LaunchAgent plist created and loaded');
    } catch (e) {
      logToFile('⚠️ macOS LaunchAgent setup failed: ' + String(e));
    }
  } else if (process.platform === 'linux') {
    // 4) Linux: XDG autostart desktop entry + systemd user service
    try {
      const autostartDir = path.join(os.homedir(), '.config', 'autostart');
      if (!fs.existsSync(autostartDir)) fs.mkdirSync(autostartDir, { recursive: true });
      const desktopEntry = `[Desktop Entry]
Type=Application
Name=LabMonitor Agent
Exec=${exePath} --hidden --autostart
Hidden=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
StartupNotify=false
Terminal=false
`;
      fs.writeFileSync(path.join(autostartDir, 'labmonitor-agent.desktop'), desktopEntry, 'utf8');
      logToFile('✅ Linux XDG autostart desktop entry created');
    } catch (e) {
      logToFile('⚠️ Linux autostart entry failed: ' + String(e));
    }
    // systemd user service
    try {
      const serviceDir = path.join(os.homedir(), '.config', 'systemd', 'user');
      if (!fs.existsSync(serviceDir)) fs.mkdirSync(serviceDir, { recursive: true });
      const serviceContent = `[Unit]
Description=LabMonitor Agent
After=graphical-session.target

[Service]
ExecStart=${exePath} --hidden --autostart
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;
      fs.writeFileSync(path.join(serviceDir, 'labmonitor-agent.service'), serviceContent, 'utf8');
      try { await execPromise('systemctl --user daemon-reload && systemctl --user enable labmonitor-agent.service', { timeout: 10000 }); } catch (e) {}
      logToFile('✅ Linux systemd user service enabled');
    } catch (e) {
      logToFile('⚠️ Linux systemd service setup failed: ' + String(e));
    }
  }
  
  logToFile('✅ System-wide auto-start enabled (all available methods)');
}

// Periodic auto-start integrity: re-apply auto-start if removed externally (every 5 min)
let _autoStartGuardInterval = null;
function startAutoStartGuard() {
  if (_autoStartGuardInterval) return;
  _autoStartGuardInterval = setInterval(async () => {
    try {
      const settings = app.getLoginItemSettings();
      if (!settings.openAtLogin) {
        logToFile('⚠️ Auto-start was removed externally — re-applying');
        await enableSystemAutoStart();
      }
      // Windows: verify registry keys
      if (process.platform === 'win32') {
        try {
          const util = require('util');
          const execPromise = util.promisify(require('child_process').exec);
          const { stdout: out } = await execPromise('reg query "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "LabMonitorAgent" 2>nul', { encoding: 'utf8', timeout: 5000 });
          if (!out.includes('LabMonitorAgent')) {
            logToFile('⚠️ HKLM Run key missing — re-applying');
            await enableSystemAutoStart();
          }
        } catch (e) {
          await enableSystemAutoStart();
        }
      }
    } catch (e) {
      logToFile('Auto-start guard error: ' + String(e));
    }
  }, 5 * 60 * 1000);
}

// Disable system-wide auto-start
async function disableSystemAutoStart() {
  app.setLoginItemSettings({
    openAtLogin: false,
    openAsHidden: false,
    args: []
  });
  
  if (process.platform === 'win32') {
    const util = require('util');
    const execPromise = util.promisify(require('child_process').exec);
    try {
      await execPromise('reg delete "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "LabMonitorAgent" /f', { timeout: 5000 });
      logToFile('✅ HKLM auto-start entry removed');
    } catch (e) {
      logToFile('⚠️ HKLM auto-start removal: ' + String(e));
    }
    try {
      await execPromise('reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "LabMonitorAgent" /f', { timeout: 5000 });
      logToFile('✅ HKCU auto-start entry removed');
    } catch (e) {}
    try {
      await execPromise('schtasks /delete /tn "LabMonitorAgent" /f', { timeout: 5000 });
      logToFile('✅ Scheduled task (onlogon) auto-start removed');
    } catch (e) {}
    try {
      await execPromise('schtasks /delete /tn "LabMonitorAgentBoot" /f', { timeout: 5000 });
      logToFile('✅ Scheduled task (onstart) auto-start removed');
    } catch (e) {}
    // Remove startup folder VBS launcher
    try {
      const startupDir = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
      const vbsPath = path.join(startupDir, 'LabMonitorAgent.vbs');
      if (fs.existsSync(vbsPath)) fs.unlinkSync(vbsPath);
    } catch (e) {}
    logToFile('✅ System-wide auto-start disabled');
  } else if (process.platform === 'linux') {
    try {
      const autoStartPath = path.join(os.homedir(), '.config', 'autostart', 'labmonitor-agent.desktop');
      if (fs.existsSync(autoStartPath)) fs.unlinkSync(autoStartPath);
      logToFile('✅ Linux auto-start desktop file removed');
    } catch (e) {}
    try {
      const util = require('util');
      const execPromise = util.promisify(require('child_process').exec);
      await execPromise('systemctl --user disable labmonitor-agent.service 2>/dev/null || true', { timeout: 5000 });
    } catch (e) {}
  } else if (process.platform === 'darwin') {
    try {
      const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.labmonitor.agent.plist');
      if (fs.existsSync(plistPath)) {
        const util = require('util');
        const execPromise = util.promisify(require('child_process').exec);
        await execPromise(`launchctl unload "${plistPath}" 2>/dev/null || true`, { timeout: 5000 });
        fs.unlinkSync(plistPath);
        logToFile('✅ macOS LaunchAgent plist removed');
      }
    } catch (e) {}
  }
}

// Deferred heavy protection — called AFTER setup completes and the UI is visible.
// Staggered with setTimeout to avoid blocking the event loop on startup.
let _deferredProtectionStarted = false;
function startDeferredProtection() {
  if (_deferredProtectionStarted) return;
  _deferredProtectionStarted = true;
  logToFile('🔒 Starting deferred protection (staggered)...');

  // 1) Process protection — 2s after app is running
  setTimeout(() => {
    try { setupProcessProtection(); } catch (e) { logToFile('⚠️ Deferred process protection error: ' + String(e)); }
  }, 2000);

  // 2) Auto-start — 5s after app is running
  setTimeout(() => {
    try { enableSystemAutoStart(); } catch (e) { logToFile('⚠️ Deferred auto-start error: ' + String(e)); }
  }, 5000);

  // 3) Auto-start guard — 10s after app is running
  setTimeout(() => {
    try { startAutoStartGuard(); } catch (e) { logToFile('⚠️ Deferred auto-start guard error: ' + String(e)); }
  }, 10000);

  // 3b) IFEO self-protection — 6s after app is running
  // Prevents students from using Image File Execution Options to block the agent
  setTimeout(() => {
    try { protectAgainstIFEO(); } catch (e) { logToFile('⚠️ Deferred IFEO protection error: ' + String(e)); }
  }, 6000);

  // 3c) Registry key ACL protection — 7s after app is running
  // Protects auto-start registry keys from deletion by students
  setTimeout(() => {
    try { protectRegistryKeys(); } catch (e) { logToFile('⚠️ Deferred registry protection error: ' + String(e)); }
  }, 7000);

  // 4) File protection — 8s after app is running
  setTimeout(() => {
    try {
      const FileProtection = require('./src/modules/fileProtection');
      global.fileProtection = new FileProtection({
        log: logToFile,
        onTamper: (details) => {
          logToFile('🔐 FILE TAMPER DETECTED: ' + JSON.stringify(details));
          reportActivityEvent('tamper_attempt', {
            action: 'file_tamper',
            details,
            timestamp: new Date().toISOString()
          }).catch(() => {});
        }
      });
      const criticalFiles = [
        path.join(__dirname, 'main.js'),
        path.join(__dirname, 'preload.js'),
        path.join(__dirname, 'security.js'),
        path.join(__dirname, 'socketService.js'),
        path.join(__dirname, 'agent-watchdog.js'),
        path.join(__dirname, 'package.json')
      ].filter(f => fs.existsSync(f));
      global.fileProtection.protect(criticalFiles);
      global.fileProtection.protectInstallDir(path.dirname(process.execPath));
      logToFile('✅ File protection active for ' + criticalFiles.length + ' files');
    } catch (e) {
      logToFile('⚠️ Deferred file protection error: ' + String(e));
    }
  }, 8000);

  // 5) Anti-uninstall — 12s after app is running
  setTimeout(() => {
    try {
      const AntiUninstall = require('./src/modules/antiUninstall');
      global.antiUninstall = new AntiUninstall({
        log: logToFile,
        onAttempt: (details) => {
          logToFile('🛡️ UNINSTALL ATTEMPT DETECTED: ' + JSON.stringify(details));
          reportActivityEvent('tamper_attempt', {
            action: 'uninstall_attempt',
            details,
            timestamp: new Date().toISOString()
          }).catch(() => {});
          try { enableSystemAutoStart(); } catch (e) {}
        }
      });
      global.antiUninstall.activate();
      logToFile('✅ Anti-uninstall protection active');
    } catch (e) {
      logToFile('⚠️ Deferred anti-uninstall error: ' + String(e));
    }
  }, 12000);
}

// Clear first run flag after setup
function clearFirstRunFlag() {
  if (process.platform === 'win32') {
    try {
      const { execSync } = require('child_process');
      execSync('reg add "HKLM\\Software\\LabMonitor\\Agent" /v FirstRun /t REG_DWORD /d 0 /f');
      isFirstRun = false;
      logToFile('✅ First run flag cleared');
    } catch (e) {
      logToFile('⚠️ Could not clear first run flag: ' + String(e));
    }
  }
}

// Flag to prevent multiple initializeApp calls
let initializeAppCalled = false;

async function initializeApp() {
  // CRITICAL: Prevent multiple initializations
  if (initializeAppCalled) {
    console.log('⚠️ initializeApp already called, skipping...');
    return;
  }
  initializeAppCalled = true;
  
  const isHeadless = process.argv.includes('--headless');
  const isUserAgent = process.argv.includes('--user-agent');
  const isAutoStart = process.argv.includes('--autostart') || _isServiceMode;
  const isHidden = process.argv.includes('--hidden') || _isServiceMode;
  // --open-ui: launched by user shortcut, `icywall-open` terminal command, or tray "Open" action.
  // Force UI mode even if --hidden / --autostart are present.
  const isOpenUiRequest = process.argv.includes('--open-ui') || process.argv.includes('--show');
  // --setup: force the setup wizard to open (e.g., post-install, or `icywall-open --setup`)
  const isSetupRequest = process.argv.includes('--setup');
  
  // Lightweight startup: only register unhandled rejection handler and check mode.
  // Heavy protection (process protection, auto-start, file watchers, anti-uninstall)
  // is deferred to AFTER setup completes and the app is actually running, to avoid
  // lag and blocking the UI on startup.
  setupAutoRestart();
  checkBackgroundMode();

  // --hidden or --autostart flags (set by registry Run keys, scheduled tasks,
  // login items, and XDG autostart entries) should force background mode so the
  // agent connects silently without showing windows after a device reboot.
  // Exception: --open-ui overrides and forces the UI to be shown.
  if ((isAutoStart || isHidden) && !isHeadless && !isUserAgent && !isOpenUiRequest) {
    if (!isBackgroundMode) {
      isBackgroundMode = true;
      logToFile('📍 Forcing background mode due to --autostart/--hidden flag (device reboot auto-start)');
    }
  }

  // Perform security checks on startup
  logToFile('🔒 Running security checks...');
  
  // Check file integrity
  if (!security.checkFileIntegrity()) {
    logToFile('❌ File integrity check failed! Agent may be compromised.');
    if (security.SECURITY_CONFIG.ENABLE_INTEGRITY_CHECK) {
      dialog.showErrorBox('Security Alert', 'File integrity check failed. The agent may have been tampered with. Please reinstall.');
      app.quit();
      return;
    }
  }
  
  // Verify code signature (production only)
  if (!security.verifyCodeSignature()) {
    logToFile('⚠️ Code signature verification failed!');
  }

  // Ensure admin passwords are set and both systems are in sync.
  // Bump CURRENT_PW_VERSION whenever the password hashing changes so all
  // agents automatically re-hash on next startup.
  {
    const CURRENT_PW_VERSION = 4;
    const defaultPassword = 'LabMonitor@2026!';
    const storedVersion = store.get('adminPasswordVersion');

    if (storedVersion !== CURRENT_PW_VERSION) {
      // Version mismatch (or first run) — force-reset to known default
      try {
        const hashed = hashPassword(defaultPassword);
        // Self-test: immediately verify the hash we just produced
        if (!verifyPassword(defaultPassword, hashed)) {
          logToFile('❌ CRITICAL: hashPassword produced a hash that fails self-test!');
        }
        store.set('adminPassword', hashed);
        store.set('adminPasswordHash', hashAdminPassword(defaultPassword));
        // Also set exit password hash so security.js showExitPasswordDialog works
        // with the same password (they share the same default password)
        store.set('exitPasswordHash', hashed);
        store.set('exit_password_hash', hashed);
        store.set('adminPasswordVersion', CURRENT_PW_VERSION);
        logToFile('🔑 Admin password set/reset to default (v' + CURRENT_PW_VERSION + '). Please change it for security.');
      } catch (e) {
        logToFile('❌ Failed to reset admin password: ' + String(e));
      }
    }
  }

  // Start periodic memory cleanup to keep the agent lightweight on lab machines
  startMemoryCleanup();

  // Attempt to migrate any existing stored token into secure keychain and load into memory.
  try {
    await migrateTokenToKeychain();
  } catch (e) { logToFile('Token migration (startup) error: ' + String(e)); }
  try {
    deviceToken = await getToken();
  } catch (e) { deviceToken = null; }

  if (isHeadless) {
    // --- SERVICE MODE ---
    logToFile('🚀 Starting in Service Mode');
    appMode = 'headless';
    // Ensure deviceId is available for registration
    deviceId = store.get('deviceId') || generateDeviceId();
    store.set('deviceId', deviceId);

    // Determine backendUrl for service mode.
    // Priority: env var > user-saved (persisted) > config file (multiple paths) > system config > localhost default
    try {
      let fileBackend = '';
      // Check multiple config file locations (AppImage __dirname is inside squashfs mount)
      const configSearchPaths = [
        process.env.ICYWALL_CONFIG_DIR ? path.join(process.env.ICYWALL_CONFIG_DIR, 'backend.json') : null,
        '/etc/icywall-lockstep/backend.json',
        '/etc/labmonitor/backend.json',
        path.join(__dirname, 'config', 'backend.json'),
        path.join(__dirname, '..', 'config', 'backend.json'),
      ].filter(Boolean);
      for (const cfgPath of configSearchPaths) {
        try {
          if (fs.existsSync(cfgPath)) {
            const raw = fs.readFileSync(cfgPath, 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed && parsed.backendUrl) {
              fileBackend = parsed.backendUrl;
              logToFile('Loaded backendUrl from config: ' + cfgPath + ' -> ' + fileBackend);
              break;
            }
          }
        } catch (e) {
          logToFile('Failed to parse ' + cfgPath + ' (service mode): ' + String(e));
        }
      }
      // Also check merged system config (from /etc/icywall-lockstep/config.json loaded at startup)
      const systemUrl = (config && config.URLS && config.URLS.BACKEND_URL) || '';

      const persisted = store.get('backendUrl');
      const defaultBackend = 'http://127.0.0.1:4000';
  backendUrl = normalizeUrl(process.env.BACKEND_URL || persisted || fileBackend || systemUrl || defaultBackend);
  // Ensure stored backendUrl is the API base (strip any trailing /api to avoid double /api paths)
  backendUrl = backendUrl.replace(/\/api$/i, '');
  if (backendUrl) store.set('backendUrl', backendUrl);
      logToFile(`🔌 Service will connect to backend: ${backendUrl}`);
    } catch (e) {
      logToFile('Error determining backend URL for service mode: ' + String(e));
    }

    setupIpcServer();
    connectToBackend(); // The service connects to the main backend
  } else if (isUserAgent) {
    // --- USER AGENT MODE ---
    logToFile('🚀 Starting in User Agent Mode');
    appMode = 'user-agent';
    connectToIpcServer(); // The user agent connects to the local service
  } else {
    // --- NORMAL (UI) MODE ---
    logToFile('🚀 Starting in Normal UI Mode');
    appMode = 'ui';
    try {
  // Load configuration
  deviceId = store.get('deviceId') || generateDeviceId();
  store.set('deviceId', deviceId);
  
  // Check if setup wizard needs to be shown:
  // 1. Setup was never completed
  // 2. First run detected (Windows registry)
  // 3. Backend URL or device token are missing (user needs to configure)
  const setupCompleted = store.get('setupCompleted', false);
  // Check ALL sources for a backend URL: electron-store, env var, AND config files
  const configFileUrl = resolveBackendUrlFromConfig();
  const systemConfigUrl = (config && config.URLS && config.URLS.BACKEND_URL) || '';
  const rawBackendUrl = store.get('backendUrl') || process.env.BACKEND_URL || configFileUrl || systemConfigUrl;
  // Treat the default localhost placeholder as "not configured" — the user needs to set a real server IP.
  const _isDefaultPlaceholder = rawBackendUrl && (rawBackendUrl === 'http://127.0.0.1:4000' || rawBackendUrl === 'http://localhost:4000');
  const hasBackendUrl = !!rawBackendUrl && !_isDefaultPlaceholder;
  const needsSetup = !setupCompleted || isFirstRun || !hasBackendUrl || isSetupRequest;
  
  // On --autostart (device reboot), skip setup wizard if backend URL is available
  // from ANY source. The agent must connect silently without user intervention.
  // Exception: --setup always forces the wizard.
  if (needsSetup && isAutoStart && hasBackendUrl && !isSetupRequest) {
    logToFile('🔄 Setup wizard skipped on --autostart (backend URL available from config/env)');
    // Mark setup as completed so future normal launches also skip the wizard
    store.set('setupCompleted', true);
    clearFirstRunFlag();
  } else if (needsSetup) {
    logToFile('🔧 Setup required - launching setup wizard (setupCompleted=' + setupCompleted + ', isFirstRun=' + isFirstRun + ', hasBackendUrl=' + hasBackendUrl + ', isSetupRequest=' + isSetupRequest + ')');
    createSetupWizard();
    return; // Don't proceed with normal initialization
  }
  
  // BACKGROUND MODE: Skip creating main window, only create tray
  // Exception: --open-ui flag forces the UI to show even in background mode
  if (isBackgroundMode && !isOpenUiRequest) {
    logToFile('📍 Background mode active - system tray only (no main window)');
    
    // Priority: env var > user-saved (persisted) > config file (multi-path) > system config > default
    const fileBackend = resolveBackendUrlFromConfig();
    const systemUrl = (config && config.URLS && config.URLS.BACKEND_URL) || '';

    const defaultBackend = 'http://127.0.0.1:4000';
    const persisted = store.get('backendUrl');
    backendUrl = normalizeUrl(process.env.BACKEND_URL || persisted || fileBackend || systemUrl || defaultBackend);
    backendUrl = backendUrl.replace(/\/api$/i, '');
    if (backendUrl) store.set('backendUrl', backendUrl);

    // Create system tray ONLY
    createTray();
    
    // Enable system-wide auto-start
    enableSystemAutoStart();
    startAutoStartGuard();

    // Initialize security features in background
    try {
      logToFile('🔐 Initializing security features (background mode)...');
      // Initialize security without main window
      const securityResult = security.initializeSecurity(null);
      if (securityResult && securityResult.tray) {
        securityTray = securityResult.tray;
        logToFile('✅ Security features initialized successfully');
      }
    } catch (err) {
      logToFile('⚠️ Security initialization error: ' + (err && err.message ? err.message : String(err)));
    }

    // AUTO-CONNECT: Connect to backend and start monitoring
    (async () => {
      try {
        connectToIpcServer();
        
        // BOOT SCENARIO: Wait for network to come online before wasting connect attempts.
        // On device reboot, the agent auto-starts before the network stack is ready.
        // Poll for up to 30s (15 checks × 2s) for network availability.
        if (isAutoStart || process.argv.includes('--hidden')) {
          try {
            const { net } = require('electron');
            if (net && typeof net.isOnline === 'function' && !net.isOnline()) {
              logToFile('⏳ Boot mode: waiting for network to come online...');
              for (let i = 0; i < 15; i++) {
                await new Promise(r => setTimeout(r, 2000));
                if (net.isOnline()) {
                  logToFile('✅ Network is online after ' + ((i + 1) * 2) + 's');
                  break;
                }
              }
              if (!net.isOnline()) {
                logToFile('⚠️ Network still offline after 30s — proceeding anyway (will retry)');
              }
            }
          } catch (_) {}
        }
        
        // Auto-discovery if no backend URL configured
        if (!backendUrl) {
          logToFile('🔍 No backend URL found - attempting auto-discovery...');
          const discovered = await autoDiscoverBackend();
          if (discovered) {
            backendUrl = discovered;
            store.set('backendUrl', backendUrl);
            logToFile(`✅ Auto-discovered backend: ${backendUrl}`);
          }
        }

        // AUTO-CONNECT: Always attempt to connect if backend URL is available
        // Retry up to 5 times at startup with exponential backoff before
        // falling back to the socketService reconnect loop.
        if (backendUrl) {
          let connectAttempt = 0;
          const maxStartupAttempts = 5;
          let connected = false;
          while (connectAttempt < maxStartupAttempts) {
            try {
              logToFile(`🔌 AUTO-CONNECT (Background Mode, attempt ${connectAttempt + 1}/${maxStartupAttempts}): Connecting to ${backendUrl}...`);
              await connectToBackend();
              logToFile('✅ AUTO-CONNECT successful - background monitoring active');
              connected = true;
              break;
            } catch (connErr) {
              connectAttempt++;
              if (connectAttempt < maxStartupAttempts) {
                const delay = Math.min(30000, 2000 * Math.pow(2, connectAttempt - 1));
                logToFile(`⚠️ AUTO-CONNECT attempt ${connectAttempt} failed: ${connErr.message || connErr}. Retrying in ${delay}ms...`);
                await new Promise(r => setTimeout(r, delay));
              } else {
                logToFile(`⚠️ AUTO-CONNECT failed after ${maxStartupAttempts} fast attempts. Starting persistent retry loop...`);
              }
            }
          }

          // PERSISTENT RETRY: If initial fast attempts all failed, keep retrying
          // every 60s indefinitely until the backend comes online. This ensures
          // the agent ALWAYS eventually connects even if the backend starts later
          // than the agent (common on reboot when both are on same machine or
          // when network takes a long time to stabilize).
          if (!connected) {
            const _persistentRetryLoop = async () => {
              let retryCount = 0;
              while (true) {
                retryCount++;
                await new Promise(r => setTimeout(r, 60000)); // Wait 60s between retries
                // Check if we got connected by some other mechanism (e.g. user action)
                if (connectionState === 'connected') {
                  logToFile('✅ Persistent retry: connection established by another path, stopping retry loop');
                  break;
                }
                try {
                  logToFile(`🔌 Persistent retry #${retryCount}: Attempting to connect to ${backendUrl}...`);
                  connectionState = 'disconnected'; // Reset state so connectToBackend() doesn't skip
                  await connectToBackend();
                  logToFile(`✅ Persistent retry #${retryCount} successful - background monitoring active`);
                  break; // Success — exit the infinite loop
                } catch (err) {
                  logToFile(`⚠️ Persistent retry #${retryCount} failed: ${err.message || err}. Will retry in 60s...`);
                }
              }
            };
            _persistentRetryLoop().catch(e => logToFile('Persistent retry loop error: ' + String(e)));
          }
        } else {
          logToFile('⚠️ No backend URL configured in background mode');
        }
      } catch (err) {
        logToFile('Background mode initialization error: ' + String(err));
      }

      // Start deferred protection after background mode is up
      startDeferredProtection();
    })();
    
    return; // Skip normal UI initialization
  }
  
  // NORMAL MODE: Standard UI initialization
  // Priority: env var > user-saved (persisted) > config file (multi-path) > system config > default
      const fileBackend = resolveBackendUrlFromConfig();
      const systemUrl = (config && config.URLS && config.URLS.BACKEND_URL) || '';

      const defaultBackend = 'http://127.0.0.1:4000';
      const persisted = store.get('backendUrl');
    backendUrl = normalizeUrl(process.env.BACKEND_URL || persisted || fileBackend || systemUrl || defaultBackend);
    // Ensure stored backendUrl is the API base (strip any trailing /api to avoid double /api paths)
    backendUrl = backendUrl.replace(/\/api$/i, '');
  // Persist the chosen backend so UI/service restarts keep the value
  if (backendUrl) store.set('backendUrl', backendUrl);

      createTray();
      createMainWindow();

      // Show login window on launch so the user sees the app is running
      // (Without this, the app is invisible — only in the system tray)
      createLoginWindow();

      // Initialize security features (password protection, auto-start, etc.)
      try {
        logToFile('🔐 Initializing security features...');
        const securityResult = security.initializeSecurity(mainWindow);
        if (securityResult && securityResult.tray) {
          securityTray = securityResult.tray;
          logToFile('✅ Security features initialized successfully');
        }
        
        // Setup stealth mode if enabled
        security.setupStealthMode(mainWindow);
        
      } catch (err) {
        logToFile('⚠️ Security initialization error: ' + (err && err.message ? err.message : String(err)));
      }

      // This now launches the agent as hidden/autostart on login (consistent with enableSystemAutoStart)
      // Use the FULL enableSystemAutoStart() to register registry keys, scheduled tasks, etc.
      enableSystemAutoStart();
      startAutoStartGuard();

      // AUTO-CONNECT: Attempt to connect on every app start
      (async () => {
        try {
          // Try to connect to local service (so UI can receive relayed commands)
          connectToIpcServer();

          // BOOT SCENARIO: Wait for network before connecting (if auto-started)
          if (isAutoStart || process.argv.includes('--hidden')) {
            try {
              const { net: electronNet } = require('electron');
              if (electronNet && typeof electronNet.isOnline === 'function' && !electronNet.isOnline()) {
                logToFile('⏳ Boot mode (UI): waiting for network...');
                for (let i = 0; i < 15; i++) {
                  await new Promise(r => setTimeout(r, 2000));
                  if (electronNet.isOnline()) { logToFile('✅ Network online after ' + ((i + 1) * 2) + 's'); break; }
                }
              }
            } catch (_) {}
          }

          // Auto-discovery if no backend URL configured
          if (!backendUrl) {
            logToFile('🔍 No backend URL found - attempting auto-discovery...');
            const discovered = await autoDiscoverBackend();
            if (discovered) {
              backendUrl = discovered;
              store.set('backendUrl', backendUrl);
              logToFile(`✅ Auto-discovered backend: ${backendUrl}`);
            }
          }

          // AUTO-CONNECT: Always attempt to connect if backend URL is available.
          // Retry up to 5 times at startup with exponential backoff before
          // falling back to the socketService reconnect loop.
          if (backendUrl) {
            logToFile(`🔌 AUTO-CONNECT: Connecting to backend at ${backendUrl}...`);
            
            // Before connecting, migrate any stored token into the OS keychain and load into memory
            try {
              await migrateTokenToKeychain();
            } catch (e) {
              logToFile('Token migration error: ' + String(e));
            }
            try {
              deviceToken = await getToken();
            } catch (e) { deviceToken = null; }
            
            // Connect to backend with retry
            let connectAttempt = 0;
            const maxStartupAttempts = 5;
            let connected = false;
            while (connectAttempt < maxStartupAttempts) {
              try {
                await connectToBackend();
                connected = true;
                break;
              } catch (connErr) {
                connectAttempt++;
                if (connectAttempt < maxStartupAttempts) {
                  const delay = Math.min(30000, 2000 * Math.pow(2, connectAttempt - 1));
                  logToFile(`⚠️ AUTO-CONNECT attempt ${connectAttempt} failed: ${connErr.message || connErr}. Retrying in ${delay}ms...`);
                  await new Promise(r => setTimeout(r, delay));
                } else {
                  logToFile(`⚠️ AUTO-CONNECT failed after ${maxStartupAttempts} attempts. Starting persistent retry loop...`);
                }
              }
            }
            
            // Fetch agent-specific configuration from backend and subscribe to settings stream
            if (connected) {
              try {
                await fetchAndApplyAgentConfig();
                subscribeToSettingsStream();
                logToFile('✅ AUTO-CONNECT successful - agent is online');
              } catch (err) {
                logToFile('Failed to fetch/subscribe to agent settings: ' + (err && err.message ? err.message : String(err)));
              }
            } else {
              // PERSISTENT RETRY: Keep trying every 60s until backend comes online
              const _persistentRetryUI = async () => {
                let retryCount = 0;
                while (true) {
                  retryCount++;
                  await new Promise(r => setTimeout(r, 60000));
                  if (connectionState === 'connected') {
                    logToFile('✅ UI persistent retry: already connected, stopping loop');
                    break;
                  }
                  try {
                    logToFile(`🔌 UI persistent retry #${retryCount}: Connecting to ${backendUrl}...`);
                    connectionState = 'disconnected';
                    await connectToBackend();
                    logToFile(`✅ UI persistent retry #${retryCount} successful`);
                    try {
                      await fetchAndApplyAgentConfig();
                      subscribeToSettingsStream();
                    } catch (_) {}
                    break;
                  } catch (err) {
                    logToFile(`⚠️ UI persistent retry #${retryCount} failed: ${err.message || err}. Will retry in 60s...`);
                  }
                }
              };
              _persistentRetryUI().catch(e => logToFile('UI persistent retry error: ' + String(e)));
            }
          } else {
            // No backend found; agent runs in background, accessible via tray
            logToFile('⚠️ No backend configured. Agent running in background. Use system tray to configure.');
          }
        } catch (err) {
          logToFile('Auto-connect error: ' + (err && err.message ? err.message : String(err)));
          // Don't show window on error - let it run in background, accessible via tray
        }

        // Start deferred protection AFTER the UI is visible and connections are established
        startDeferredProtection();
      })();
    } catch (error) {
      logToFile(`❌ UI Mode Initialization error: ${error.message}`);
      dialog.showErrorBox('Lockstep Agent Error', `Failed to start: ${error.message}\n\nLog file: ${logFile}`);
    }
  }
}

// Fetch agent-specific configuration from backend (settings endpoint fallback)
async function fetchAndApplyAgentConfigFromSettings() {
  try {
    if (!backendUrl) return;
    // Ensure base does not include trailing /api to avoid double paths
    const base = backendUrl.replace(/\/api$/i, '');
    const client = createAxiosClient(base, true);
    // Include device token so backend can authenticate without JWT
    const token = deviceToken || await getToken();
    const headers = {};
    if (token) headers['x-device-token'] = token;
    const res = await client.get('/api/settings/agent-config', { headers });
    if (res && res.data) {
      const cfg = res.data;
      logToFile('Fetched agent config from backend: ' + JSON.stringify(cfg));
      // Apply to CONFIG and persistent store where relevant
      if (cfg.reportInterval) CONFIG.reportInterval = cfg.reportInterval * 1000;
      if (cfg.commandPollInterval) CONFIG.commandPollInterval = cfg.commandPollInterval * 1000;
      if (typeof cfg.autoStart !== 'undefined') CONFIG.autoStart = !!cfg.autoStart;
      if (cfg.logLevel) CONFIG.logLevel = cfg.logLevel;
  // persist some settings locally
  // Ensure we store the normalized base (without trailing /api)
  backendUrl = base;
  store.set('backendUrl', backendUrl);
      store.set('agentConfig', cfg);
      // Notify renderer
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('settings-updated', cfg);
      }
      // Re-apply environment overrides so operator can force agent behaviour locally
      if (process.env.AGENT_COMMAND_POLL_INTERVAL_MS) {
        const v = parseInt(process.env.AGENT_COMMAND_POLL_INTERVAL_MS, 10);
        if (!Number.isNaN(v) && v > 0) {
          CONFIG.commandPollInterval = v;
          console.log('Re-applied AGENT_COMMAND_POLL_INTERVAL_MS from env after backend config:', v);
        }
      }
    }
  } catch (err) {
    logToFile('Error fetching agent config: ' + (err && err.message ? err.message : String(err)));
  }
}

// Subscribe to SSE settings stream and apply updates on receipt
function subscribeToSettingsStream() {
  try {
  if (!backendUrl) return;
  const base = backendUrl.replace(/\/api$/, '');
  // Append device token as query param for auth (EventSource doesn't support custom headers)
  const token = deviceToken || store.get('deviceToken') || '';
  const sep = '?';
  const streamUrl = base.replace(/\/$/, '') + '/api/settings/stream' + (token ? sep + 'token=' + encodeURIComponent(token) : '');
    logToFile('Subscribing to settings stream: ' + streamUrl.replace(/token=[^&]+/, 'token=***'));
    try {
      // Use EventSource if available (renderer), otherwise use Node's http/https
      const EventSource = require('eventsource');
      const es = new EventSource(streamUrl);
      es.onopen = () => logToFile('Settings SSE connected');
      es.onerror = (err) => {
        // Better formatting for EventSource errors which can be plain objects
        const msg = (err && err.message) ? err.message : (typeof err === 'object' ? JSON.stringify(err) : String(err));
        logToFile('Settings SSE error: ' + msg);
      };
      es.addEventListener('settings-update', (e) => {
        try {
          const payload = JSON.parse(e.data);
          logToFile('Received settings-update via SSE');
          if (payload && payload.settings) {
            const cfg = payload.settings.agent || payload.settings;
            // Apply agent-related settings
            if (cfg.reportInterval) CONFIG.reportInterval = cfg.reportInterval * 1000;
            if (cfg.commandPollInterval) CONFIG.commandPollInterval = cfg.commandPollInterval * 1000;
            if (typeof cfg.autoStart !== 'undefined') CONFIG.autoStart = !!cfg.autoStart;
            if (cfg.logLevel) CONFIG.logLevel = cfg.logLevel;
            store.set('agentConfig', cfg);
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('settings-updated', cfg);
            }
            // Re-apply env override if present
            if (process.env.AGENT_COMMAND_POLL_INTERVAL_MS) {
              const v = parseInt(process.env.AGENT_COMMAND_POLL_INTERVAL_MS, 10);
              if (!Number.isNaN(v) && v > 0) {
                CONFIG.commandPollInterval = v;
                console.log('Re-applied AGENT_COMMAND_POLL_INTERVAL_MS from env after SSE update:', v);
              }
            }
          }
        } catch (err) {
          logToFile('Error processing settings-update SSE event: ' + (err && err.message ? err.message : String(err)));
        }
      });
    } catch (e) {
      logToFile('SSE EventSource not available or failed: ' + (e && e.message ? e.message : String(e)));
    }
  } catch (err) {
    logToFile('Failed to subscribe to settings stream: ' + (err && err.message ? err.message : String(err)));
  }
}

// ============================================================================ 
// Windows
// ============================================================================ 

function createMainWindow() {
  // CRITICAL: Prevent creating multiple main windows
  if (mainWindow && !mainWindow.isDestroyed()) {
    console.log('⚠️ Main window already exists, skipping creation');
    return;
  }
  
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 700,
    show: false, // Hidden by default - access via system tray
    skipTaskbar: true, // Don't show in taskbar/dock
    paintWhenInitiallyHidden: false, // Skip initial paint since window starts hidden
    backgroundThrottling: false, // Keep running efficiently in background
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true, // Enable sandbox for security
      enableRemoteModule: false,
      allowRunningInsecureContent: false,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      spellcheck: false, // Disable spellcheck to save CPU/memory
      enableWebSQL: false, // Disable deprecated WebSQL
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false // Keep WebSocket connections alive
    },
    icon: (function() {
      const iconPath = path.join(__dirname, 'icon.png');
      try { if (fs.existsSync(iconPath)) { return iconPath; } } catch (_) {}
      return nativeImage.createEmpty();
    })()
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  
  // Apply security measures
  blockDevTools(mainWindow);
  preventUntrustedNavigation(mainWindow);
  
  mainWindow.on('close', (e) => {
    if (!app.isQuiting) {
      e.preventDefault();
      mainWindow.hide();
      mainWindow.setSkipTaskbar(true); // Re-hide from taskbar/dock when closed
      clearAdminSession(); // Auto-logout when window is closed
    }
  });

  // If ExamManager was initialized earlier, give it the window reference
  try {
    if (global.examManager && typeof global.examManager.setMainWindow === 'function') {
      global.examManager.setMainWindow(mainWindow);
    }
  } catch (e) {}
}

function createBroadcastWindow() {
  try {
    // Support a debug mode to disable kiosk/fullscreen so developers can
    // visually inspect the broadcast window. Set env AGENT_DEBUG_NO_KIOSK=1
    // to disable kiosk and fullscreen for easier debugging.
    const NO_KIOSK = (process.env.AGENT_DEBUG_NO_KIOSK === '1' || process.env.AGENT_DEBUG_NO_KIOSK === 'true');
    if (NO_KIOSK) console.log('⚠️ AGENT_DEBUG_NO_KIOSK enabled — creating non-kiosk broadcast window for debugging');
    broadcastWindow = new BrowserWindow({
      fullscreen: !NO_KIOSK,
      kiosk: !NO_KIOSK,
      frame: NO_KIOSK ? true : false,
      autoHideMenuBar: true,
      backgroundColor: '#000000',
      alwaysOnTop: !NO_KIOSK, // Keep on top during broadcast
      skipTaskbar: !NO_KIOSK, // Hide from taskbar in kiosk mode
      show: false, // Don't show until loaded
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true, // Enable sandbox for security
        enableRemoteModule: false,
        allowRunningInsecureContent: false,
        webviewTag: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        preload: path.join(__dirname, 'preload.js'),
        // Video quality: prevent DPI scaling blur and enable GPU acceleration
        zoomFactor: 1.0,
        backgroundThrottling: false  // Keep video decoder at full speed
      }
    });
    console.log('📺 broadcastWindow created');
    
    // Apply security measures (skip in debug mode)
    if (!NO_KIOSK && process.env.NODE_ENV === 'production') {
      blockDevTools(broadcastWindow);
      preventUntrustedNavigation(broadcastWindow);
    }
    
    // Open DevTools in debug mode for troubleshooting
    if (NO_KIOSK || process.env.AGENT_DEBUG_DEVTOOLS === '1') {
      console.log('🔧 Opening DevTools for broadcast window debugging');
      broadcastWindow.webContents.openDevTools({ mode: 'detach' });
    }
    
    // Register ready-to-show BEFORE loadFile so the event isn't missed
    broadcastWindow.once('ready-to-show', () => {
      try { 
        if (broadcastWindow && !broadcastWindow.isDestroyed()) {
          broadcastWindow.show();
          broadcastWindow.focus();
        }
      } catch (_) {}
    });

    // load and ensure it is shown when ready
    broadcastWindow.loadFile(path.join(__dirname, 'renderer', 'broadcast.html')).then(() => {
      try {
        // Show immediately after load
        if (broadcastWindow && !broadcastWindow.isDestroyed()) {
          broadcastWindow.show();
          broadcastWindow.focus();
          broadcastWindow.setAlwaysOnTop(true);
          // Set fullscreen again to ensure it takes effect
          if (!NO_KIOSK) {
            broadcastWindow.setFullScreen(true);
          }
          console.log('📺 broadcastWindow shown and focused');
        }
      } catch (e) { console.warn('Error showing broadcastWindow after load:', e && e.message ? e.message : e); }
    }).catch((err) => {
      console.error('Failed to load broadcast window HTML:', err && err.message ? err.message : err);
    });

    broadcastWindow.on('closed', () => {
      console.log('📴 broadcastWindow closed');
      broadcastWindow = null;
      try { unblockInput(); } catch (_) {}
      
      // If broadcast is still active (window closed unexpectedly e.g. crash, GPU error),
      // re-create the window and resume. This makes the broadcast resilient to window
      // crashes on Windows (common with GPU-accelerated rendering).
      if (isBroadcasting && _lastBroadcastParams) {
        // Circuit breaker: max 3 recoveries in 60 seconds
        const now = Date.now();
        if (!_broadcastRecoveryState) {
          _broadcastRecoveryState = { count: 0, firstCrashAt: now };
        }
        if (now - _broadcastRecoveryState.firstCrashAt > 60000) {
          _broadcastRecoveryState = { count: 0, firstCrashAt: now };
        }
        _broadcastRecoveryState.count++;
        if (_broadcastRecoveryState.count > 3) {
          console.error('🚫 Broadcast window crash limit exceeded (3 in 60s) — stopping broadcast');
          isBroadcasting = false;
          _lastBroadcastParams = null;
          _broadcastRecoveryState = null;
          return;
        }
        console.log(`⚠️ broadcastWindow closed while broadcasting — recovery attempt ${_broadcastRecoveryState.count}/3`);
        try {
          // Small delay to let resources clean up before re-creating
          setTimeout(() => {
            if (!isBroadcasting || broadcastWindow) return; // already stopped or re-created
            try {
              createBroadcastWindow();
              // Wait for load, then send start params again
              if (broadcastWindow) {
                broadcastWindow.webContents.once('did-finish-load', () => {
                  try {
                    if (broadcastWindow && !broadcastWindow.isDestroyed()) {
                      const _dn = store.get('deviceName') || require('os').hostname() || deviceId;
                      broadcastWindow.webContents.send('start-broadcast', {
                        ..._lastBroadcastParams,
                        deviceId,
                        deviceName: _dn,
                        backendUrl,
                        wsToken: deviceToken || null,
                        proxyAvailable: !!(broadcastProxyWs && broadcastProxyWs.readyState === 1)
                      });
                      blockInput();
                      console.log('✅ broadcastWindow recovered after unexpected close');
                    }
                  } catch (e) { console.error('Recovery start-broadcast send error:', e); }
                });
              }
            } catch (e) { 
              console.error('broadcastWindow recovery failed:', e);
              isBroadcasting = false;
            }
          }, 1000);
        } catch (e) {
          console.error('broadcastWindow recovery error:', e);
          isBroadcasting = false;
        }
      } else {
        isBroadcasting = false;
      }
    });
    
    // Handle renderer crashes (GPU process died, etc.)
    broadcastWindow.webContents.on('render-process-gone', (event, details) => {
      console.error('💥 broadcastWindow renderer crashed:', details && details.reason);
      // Close and let the 'closed' handler re-create
      try { if (broadcastWindow && !broadcastWindow.isDestroyed()) broadcastWindow.close(); } catch (_) {}
    });
    
    broadcastWindow.webContents.on('unresponsive', () => {
      console.warn('⚠️ broadcastWindow became unresponsive — will recover if it doesn\'t respond');
      setTimeout(() => {
        try {
          if (broadcastWindow && !broadcastWindow.isDestroyed() && broadcastWindow.webContents.isCurrentlyAudible && broadcastWindow.webContents.isCurrentlyAudible()) return;
          // If still stuck, force restart
          if (broadcastWindow && !broadcastWindow.isDestroyed()) broadcastWindow.close();
        } catch (_) {}
      }, 10000);
    });
  } catch (err) {
    console.error('Failed to create broadcastWindow:', err && err.message ? err.message : err);
    broadcastWindow = null;
  }
}

function createLoginWindow() {
  if (loginWindow) {
    loginWindow.focus();
    return;
  }

  // On macOS, temporarily show dock so the login window is visible
  if (process.platform === 'darwin') {
    try { app.dock.show(); } catch (_) {}
  }

  loginWindow = new BrowserWindow({
    width: 480,
    height: 320,
    frame: false,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    center: true,
    skipTaskbar: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      enableRemoteModule: false,
      allowRunningInsecureContent: false,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  loginWindow.loadFile(path.join(__dirname, 'renderer', 'login.html'));
  
  // Apply security measures
  if (process.env.NODE_ENV === 'production') {
    blockDevTools(loginWindow);
    preventUntrustedNavigation(loginWindow);
  }

  loginWindow.on('closed', () => {
    loginWindow = null;
    // Re-hide dock on macOS if no other visible window
    if (process.platform === 'darwin') {
      const anyVisible = (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) ||
                         (_practicalPopupWindow && !_practicalPopupWindow.isDestroyed());
      if (!anyVisible) {
        try { app.dock.hide(); } catch (_) {}
      }
    }
  });
}

function setupIpcServer() {
  ipcServer = new WebSocket.Server({ port: IPC_PORT });
  try { logToFile(`IPC: Server listening on port ${IPC_PORT}`); } catch (_) {}
  ipcServer.on('connection', (ws) => {
    logToFile('IPC: User Agent connected.');
    userAgentSocket = ws;
    ws.on('close', () => {
      logToFile('IPC: User Agent disconnected.');
      userAgentSocket = null;
    });
    ws.on('error', (error) => {
      logToFile(`IPC: User Agent socket error: ${error.message}`);
    });
  });
  ipcServer.on('error', (error) => {
    logToFile(`IPC: Server error: ${error.message}`);
  });
}

// Renderer readiness notification (useful for debugging ordering)
ipcMain.on('renderer-ready', (event, info) => {
  try {
    logToFile('Renderer reports ready: ' + JSON.stringify(info));
    // If proxy is already connected, inform the renderer explicitly
    if (broadcastProxyWs && broadcastProxyWs.readyState === 1) {
      try {
        const sid = broadcastProxySessionId;
        if (broadcastWindow && !broadcastWindow.isDestroyed()) {
          broadcastWindow.webContents.send('broadcast-proxy-open', { sessionId: sid });
        }
      } catch (e) { logToFile('Failed to forward proxy-open on renderer-ready: ' + String(e)); }
    }
  } catch (e) { logToFile('renderer-ready handler error: ' + String(e)); }
});

// Broadcast-specific renderer readiness — used to solve the IPC timing bug
// where start-broadcast was sent before broadcast.js loaded. The renderer
// sends this IPC at the end of broadcast.js module initialization.
ipcMain.on('broadcast-renderer-ready', () => {
  // Handled by the per-session once() handler registered in startBroadcast().
  // This on() is here just so ipcMain doesn't warn about unhandled events.
});

function connectToIpcServer() {
  const ws = new WebSocket(`ws://127.0.0.1:${IPC_PORT}`);

  ws.on('open', () => {
    logToFile('IPC: Connected to service.');
    // Save the socket so we can relay commands from backend to user agent
    userAgentSocket = ws;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('connection-status', 'user-agent-connected');
    }
    // reset ipc retry counter on successful connect
    ipcRetryAttempts = 0;
  });

  ws.on('message', async (message) => {
    try {
      const command = JSON.parse(message);
      logToFile(`IPC: Received command from service: ${command.command}`);
      // User agent executes the command
      await handleUserSessionCommand(command);
    } catch (error) {
      logToFile(`IPC: Error processing command: ${error.message}`);
    }
  });

  ws.on('close', () => {
    logToFile('IPC: Disconnected from service. Scheduling reconnect');
    userAgentSocket = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('connection-status', 'user-agent-disconnected');
    }
    ipcRetryAttempts += 1;
    const delay = getRetryDelay(ipcRetryAttempts);
    logToFile(`IPC: reconnecting in ${Math.round(delay/1000)}s (attempt ${ipcRetryAttempts})`);
    setTimeout(connectToIpcServer, delay);
  });

  ws.on('error', (error) => {
    // Suppress noisy ECONNREFUSED stack messages; keep a concise note so logs are readable
    if (error && error.code === 'ECONNREFUSED') {
      logToFile('IPC: Connection to service refused (no local service listening on port ' + IPC_PORT + ')');
    } else {
      logToFile(`IPC: Connection to service error: ${error.message}`);
    }
    // The close event will handle reconnection
  });
}

function createTray() {
  let trayIcon;
  try {
    const iconPath = path.join(__dirname, 'icon.png');
    trayIcon = fs.existsSync(iconPath) ? iconPath : nativeImage.createEmpty();
  } catch (_) {
    trayIcon = nativeImage.createEmpty();
  }
  tray = new Tray(trayIcon);
  
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Lockstep Agent',
      enabled: false
    },
    { type: 'separator' },
    {
      label: 'Status: Connecting...', 
      enabled: false,
      id: 'status'
    },
    { type: 'separator' },
    {
      label: 'Show Dashboard',
      click: () => {
        createLoginWindow();
      }
    },
    {
      label: 'Settings',
      click: () => {
        createLoginWindow();
      }
    },
    {
      label: 'Install Service',
      click: async () => {
        const result = await dialog.showMessageBox(null, {
          type: 'question',
          buttons: ['Yes', 'No'],
          defaultId: 0,
          message: 'Install Lockstep Agent as a system service?',
          detail: 'This will allow the agent to start automatically on system boot.'
        });
        
        if (result.response === 0) {
          await installService();
          store.set('serviceInstalled', true);
          updateTrayStatus('Service Installed', 'green');
        }
      },
      visible: !isServiceInstalled
    },
    {
      label: 'Service Installed ✓',
      enabled: false,
      visible: isServiceInstalled
    },
    { type: 'separator' },
    {
      label: 'Re-run Setup',
      click: () => {
        if (isAdminAuthenticated()) {
          createSetupWizard();
        } else {
          _loginContext = { isExitAuth: true, title: 'Re-run Setup', message: 'Enter admin password to re-run setup wizard.', callback: () => { createSetupWizard(); } };
          createLoginWindow();
        }
      }
    },
    {
      label: 'Restart Agent',
      click: () => {
        if (isAdminAuthenticated()) {
          quitAuthorized = true;
          app.isQuiting = true;
          app.relaunch();
          app.quit();
        } else {
          _loginContext = { isExitAuth: true, isRestart: true, title: 'Restart Agent', message: 'Enter admin password to restart the agent.' };
          createLoginWindow();
        }
      }
    },
    {
      label: 'Check for Updates',
      click: () => {
        if (CONFIG.autoUpdate) {
          safeCheckForUpdates();
        }
      }
    },
    { type: 'separator' },
    {
      label: '📤 Submit Practical Work',
      id: 'submitWork',
      visible: !!store.get('activePracticalSession'),
      click: async () => {
        try {
          const session = store.get('activePracticalSession');
          if (session) {
            showPracticalPopup('submit', { sessionId: session.sessionId, sessionName: session.sessionName || 'Practical Work' });
          } else {
            const result = await dialog.showMessageBox(null, {
              type: 'question',
              buttons: ['Submit', 'Cancel'],
              defaultId: 0,
              message: 'Submit your practical work?',
              detail: 'This will zip your working files and upload them.',
              alwaysOnTop: true,
            });
            if (result.response === 0) {
              logToFile('User initiated work submission from tray');
              const res = await submitStudentWork();
              if (!res.success) {
                dialog.showErrorBox('Submission Failed', res.error || 'Unknown error');
              }
            }
          }
        } catch (err) {
          logToFile(`Error opening submit popup from tray: ${err.message}`);
        }
      }
    },
    { type: 'separator' },
    {
      label: 'View Logs',
      click: () => {
        shell.openPath(logDir);
      }
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        if (isAdminAuthenticated()) {
          quitAuthorized = true;
          app.isQuiting = true;
          app.quit();
        } else {
          _loginContext = { isExitAuth: true, title: 'Exit Agent', message: 'Enter admin password to exit the agent.' };
          createLoginWindow();
        }
      }
    }
  ]);

  trayMenu = contextMenu;
  tray.setContextMenu(trayMenu);
  tray.setToolTip('Lockstep Agent');
  
  tray.on('click', () => {
    // Require admin auth before showing the settings window
    createLoginWindow();
  });
}

function updateTrayStatus(status, color = 'green') {
  if (!tray || !trayMenu) return;
  const statusItem = trayMenu.getMenuItemById('status');
  if (statusItem) {
    statusItem.label = `Status: ${status}`;
    // Re-apply the menu so changes reflect on some platforms
    tray.setContextMenu(trayMenu);
  }
  // Update icon based on status (you can add different icons)
  tray.setToolTip(`Lockstep Agent - ${status}`);
}

// Rebuild tray menu to reflect dynamic state changes (e.g., Submit Work visibility)
function rebuildTrayMenu() {
  if (!tray) return;
  const isServiceInstalled = store.get('serviceInstalled', false);
  const hasPractical = !!store.get('activePracticalSession');

  const contextMenu = Menu.buildFromTemplate([
    { label: 'Lockstep Agent', enabled: false },
    { type: 'separator' },
    { label: trayMenu ? (trayMenu.getMenuItemById('status')?.label || 'Status: Connected') : 'Status: Connected', enabled: false, id: 'status' },
    { type: 'separator' },
    { label: 'Show Dashboard', click: () => { createLoginWindow(); } },
    { label: 'Settings', click: () => { createLoginWindow(); } },
    { label: 'Install Service', click: async () => { await installService(); store.set('serviceInstalled', true); updateTrayStatus('Service Installed', 'green'); }, visible: !isServiceInstalled },
    { label: 'Service Installed ✓', enabled: false, visible: isServiceInstalled },
    { type: 'separator' },
    { label: 'Restart Agent', click: () => {
      if (isAdminAuthenticated()) { quitAuthorized = true; app.isQuiting = true; app.relaunch(); app.quit(); }
      else { _loginContext = { isExitAuth: true, isRestart: true, title: 'Restart Agent', message: 'Enter admin password to restart.' }; createLoginWindow(); }
    } },
    { label: 'Check for Updates', click: () => { if (CONFIG.autoUpdate) safeCheckForUpdates(); } },
    { type: 'separator' },
    {
      label: '📤 Submit Practical Work',
      id: 'submitWork',
      visible: hasPractical,
      click: async () => {
        const activeSess = store.get('activePracticalSession');
        if (activeSess && activeSess.sessionId) {
          showPracticalPopup('submit', { sessionId: activeSess.sessionId });
        } else {
          const result = await dialog.showMessageBox(null, {
            type: 'question',
            buttons: ['Submit', 'Cancel'],
            defaultId: 0,
            message: 'Submit your practical work?',
            detail: 'This will zip your working files and upload them.',
            alwaysOnTop: true,
          });
          if (result.response === 0) {
            logToFile('User initiated work submission');
            const res = await submitStudentWork();
            if (!res.success) {
              dialog.showErrorBox('Submission Failed', res.error || 'Unknown error');
            }
          }
        }
      }
    },
    { type: 'separator' },
    { label: 'View Logs', click: () => { shell.openPath(logDir); } },
    { type: 'separator' },
    { label: 'Quit', click: () => {
      if (isAdminAuthenticated()) { quitAuthorized = true; app.isQuiting = true; app.quit(); }
      else { _loginContext = { isExitAuth: true, title: 'Exit Agent', message: 'Enter admin password to exit the agent.' }; createLoginWindow(); }
    } }
  ]);

  trayMenu = contextMenu;
  tray.setContextMenu(trayMenu);
}

// ============================================================================ 
// Backend Connection
// ============================================================================ 

async function connectToBackend() {
  try {
    // === CONNECTION STATE TRACKING ===
    if (connectionState === 'connecting' || connectionState === 'connected') {
      logToFile('⚠️ Already connecting or connected, skipping duplicate connection attempt');
      return connectionState === 'connected';
    }
    
    // Cancel any pending reconnect timer
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    
    connectionState = 'connecting';
    console.log(`🔌 Connecting to backend: ${backendUrl}`);
    updateTrayStatus('Connecting...', 'yellow');
    const allowInsecureTLS = store.get('allowInsecureTLS', false);
    const client = createAxiosClient(backendUrl, allowInsecureTLS);

    // Send stored device token for re-registration auth (allows re-register without enrollment token)
    const existingToken = deviceToken || await getToken().catch(() => null);
    if (existingToken) {
      try { client.defaults.headers['x-device-token'] = existingToken; } catch (e) {}
    }

    // Register device with lab information
    const deviceInfo = await getDeviceInfo();
    const deviceName = store.get('deviceName') || deviceInfo.hostname;
    const labName = store.get('labName') || 'Default Lab';
    
    // Include enrollment token if available (from env, config, or store)
    const enrollmentToken = process.env.ENROLLMENT_TOKEN
      || store.get('enrollmentToken')
      || (typeof mergedConfig !== 'undefined' && mergedConfig.enrollmentToken)
      || null;
    
    const registerPayload = {
      deviceId,
      name: deviceName,
      lab: labName,
      type: 'computer',
      platform: process.env.AGENT_PLATFORM || process.platform,
      version: app.getVersion(),
      ...deviceInfo
    };
    
    // Include network interface info for cross-subnet awareness
    try {
      const netState = await _getNetworkState();
      if (netState.ip) {
        registerPayload.networkInfo = {
          primaryIp: netState.ip,
          interfaceType: netState.type,
          interfaceName: netState.interfaceName,
          allInterfaces: netState.allInterfaces || []
        };
      }
    } catch (_) { /* best-effort */ }
    
    // Only add enrollmentToken if present (backend requires it when open registration is disabled)
    if (enrollmentToken) {
      registerPayload.enrollmentToken = enrollmentToken;
      logToFile('📋 Using enrollment token for device registration');
    }
    
    const response = await client.post(`/api/devices/register`, registerPayload);
    
    // Use the deviceId returned by backend
    if (response.data && response.data.deviceId) {
      deviceId = response.data.deviceId;
      store.set('deviceId', deviceId);
      console.log('✅ Device registered successfully. Device ID:', deviceId);
    }
    // Persist device token if backend provided one
    if (response.data && (response.data.deviceToken || response.data.token)) {
      deviceToken = response.data.deviceToken || response.data.token;
      try {
        await saveToken(deviceToken);
      } catch (e) {
        // saveToken handles all fallback paths internally (safeStorage, electron-store, file)
        console.warn('Token save error (all fallbacks attempted):', e.message);
      }
      // attach token to axios client defaults for subsequent calls
      try { client.defaults.headers['x-device-token'] = deviceToken; } catch (e) {}
      console.log('🔐 Device token stored for authenticated operations (secure)');
    } else {
      // Try to load previously persisted token from secure store
      try {
        deviceToken = await getToken();
      } catch (e) { deviceToken = null; }
      if (deviceToken) try { client.defaults.headers['x-device-token'] = deviceToken; } catch (e) {}
    }
    
    console.log('✅ Device registered successfully');
    connectionState = 'connected';
    updateTrayStatus('Online', 'green');
    
    // Update main window if visible
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('connection-status', 'online');
    }

    // CRITICAL: After HTTP registration obtains/refreshes the device token,
    // force the SocketService WebSocket to reconnect. On first run, the initial
    // socket.connect() call likely failed because no token was available yet.
    // This ensures the WebSocket connects with the valid token.
    if (global.socketService) {
      // Also update the WebSocket URL in case backendUrl changed
      const currentWsUrl = backendUrl
        .replace(/^https:\/\//i, 'wss://')
        .replace(/^http:\/\//i, 'ws://');
      global.socketService.setUrl(currentWsUrl);

      // LAN-STICKY BINDING: Discover which local IP actually routes to the backend
      // and lock all future HTTP + WebSocket connections to that IP. This prevents
      // students from bypassing monitoring by connecting a personal hotspot/WiFi.
      if (CONFIG.forceLanOnly) {
        try {
          const bUrl = new URL(backendUrl);
          const bHost = bUrl.hostname;
          const bPort = parseInt(bUrl.port) || (bUrl.protocol === 'https:' ? 443 : 80);
          const localIp = await _networking.discoverLocalAddress(bHost, bPort);
          if (localIp) {
            _networking.setPreferredLanIp(localIp);
            global.socketService.setLocalAddress(localIp);
            logToFile('[LAN] Sticky LAN binding active: all connections locked to ' + localIp);
          } else {
            logToFile('[LAN] Could not discover local address for backend — LAN binding skipped');
          }
        } catch (lanErr) {
          logToFile('[LAN] LAN discovery failed: ' + String(lanErr));
        }
      }

      // Only force reconnect if the socket is not already connected
      if (!global.socketService.connected) {
        logToFile('Triggering SocketService reconnect after successful registration');
        global.socketService.forceReconnect();
      }
    }
    
    // Start heartbeat mechanism (10-second interval)
    startHeartbeat();
    
    // Start monitoring
    startMonitoring();
    
    // Start command polling
    startCommandPolling();
    // Start main-process broadcast auto-poll so renderer doesn't need to hold tokens
    try {
      startBroadcastAutoPoll();
    } catch (e) {
      logToFile('Failed to start broadcast auto-poll: ' + String(e));
    }
    // reset retry attempts on success
    backendRetryAttempts = 0;
    
    // Cache server IPs for cross-subnet failover (best-effort, async)
    // Fetch server IPs after successful connection to store all server IPs
    // so next connection failure can immediately try alternate subnets.
    // Try /api/server-info first, fallback to /health which also exposes serverIps.
    try {
      const infoClient = createAxiosClient(backendUrl, store.get('allowInsecureTLS', false));
      infoClient.get('/api/server-info', { timeout: 5000 }).then(resp => {
        if (resp.data && Array.isArray(resp.data.serverIps) && resp.data.serverIps.length > 0) {
          store.set('knownServerIps', resp.data.serverIps);
          logToFile('📡 Cached ' + resp.data.serverIps.length + ' server IPs for cross-subnet failover');
        }
      }).catch(() => {
        // Fallback: /health endpoint also exposes serverIps
        infoClient.get('/health', { timeout: 5000 }).then(resp => {
          if (resp.data && Array.isArray(resp.data.serverIps) && resp.data.serverIps.length > 0) {
            store.set('knownServerIps', resp.data.serverIps);
            logToFile('📡 Cached ' + resp.data.serverIps.length + ' server IPs from /health for cross-subnet failover');
          }
        }).catch(() => {}); // best-effort
      });
    } catch (_) {}
    
    return true;
  } catch (error) {
    logToFile(`❌ Failed to connect to backend: ${error.message}`);
    if (error.code) logToFile(`Error code: ${error.code}`);

    // Clear sticky LAN binding on network errors so retry doesn't bind to a dead interface
    if (error.code === 'EHOSTUNREACH' || error.code === 'ENETUNREACH' || error.code === 'EADDRNOTAVAIL') {
      _networking.setPreferredLanIp(null);
      if (global.socketService) global.socketService.setLocalAddress(null);
      logToFile('[LAN] Cleared sticky LAN binding due to network error: ' + error.code);
    }
    if (error.response) logToFile(`Response: ${JSON.stringify(error.response.data)}`);
    // If using https and TLS error occurred, attempt http fallback once
    if (backendUrl && backendUrl.startsWith && backendUrl.startsWith('https://')) {
      try {
        const httpUrl = backendUrl.replace('https://', 'http://');
        logToFile(`Retrying over HTTP: ${httpUrl}`);
        const client = createAxiosClient(httpUrl, false);
        // Send stored device token for re-registration auth
        const fallbackToken = deviceToken || await getToken().catch(() => null);
        if (fallbackToken) {
          try { client.defaults.headers['x-device-token'] = fallbackToken; } catch (e) {}
        }
        const deviceInfo = await getDeviceInfo();
        const deviceName = store.get('deviceName') || deviceInfo.hostname;
        const labName = store.get('labName') || 'Default Lab';
        
        const response = await client.post(`/api/devices/register`, {
          deviceId,
          name: deviceName,
          lab: labName,
          type: 'computer',
          platform: process.env.AGENT_PLATFORM || process.platform,
          version: app.getVersion(),
          ...deviceInfo
        });
        if (response.data && response.data.deviceId) {
          deviceId = response.data.deviceId;
          store.set('deviceId', deviceId);
        }
        // Persist device token from registration response (HTTP fallback)
        if (response.data && (response.data.deviceToken || response.data.token)) {
          deviceToken = response.data.deviceToken || response.data.token;
          try { await saveToken(deviceToken); } catch (e) {
            console.warn('Token save error (all fallbacks attempted):', e.message);
          }
          try { client.defaults.headers['x-device-token'] = deviceToken; } catch (e) {}
          logToFile('🔐 Device token stored (HTTP fallback)');
        }
        backendUrl = httpUrl;
        // Don't persist HTTP fallback URL — session-only downgrade.
        // The original HTTPS URL remains in store for next restart.
        logToFile('⚠️ Using HTTP fallback (session-only, not persisted)');
        connectionState = 'connected';
        updateTrayStatus('Online', 'green');
        startHeartbeat();
        startMonitoring();
        startCommandPolling();
        // Start main-process broadcast auto-poll so renderer doesn't need to hold tokens
        try {
          startBroadcastAutoPoll();
        } catch (e) {
          logToFile('Failed to start broadcast auto-poll: ' + String(e));
        }
        return true;
      } catch (e2) {
        logToFile(`HTTP fallback failed: ${e2.message}`);
      }
    }
    
    // ─── Cross-subnet failover: try alternative server IPs ───
    // If the primary backendUrl failed, try discovering the server on other subnets.
    // Strategy: use stored knownServerIps FIRST (fast, no extra request to failed host),
    // then try /api/server-info as a secondary discovery mechanism.
    try {
      const parsedUrl = new URL(backendUrl);
      const port = parsedUrl.port || '4000';
      const proto = parsedUrl.protocol; // 'http:' or 'https:'
      const currentHost = parsedUrl.hostname;
      
      // Collect candidate IPs: stored IPs first (immediate), then try server-info
      let serverIps = [];
      const storedIps = store.get('knownServerIps') || [];
      if (storedIps.length > 0) {
        serverIps = [...storedIps];
        logToFile(`🔄 Cross-subnet failover: ${storedIps.length} stored IPs available`);
      }
      
      // Also try /api/server-info on the current URL (may work if host is up but
      // registration endpoint failed for a different reason)
      try {
        const altClient = createAxiosClient(backendUrl, store.get('allowInsecureTLS', false));
        const infoResp = await altClient.get('/api/server-info', { timeout: 3000 });
        if (infoResp.data && Array.isArray(infoResp.data.serverIps)) {
          // Merge with stored IPs, deduplicate
          for (const ip of infoResp.data.serverIps) {
            if (!serverIps.includes(ip)) serverIps.push(ip);
          }
        }
      } catch (_) {
        // Expected: primary URL is unreachable, stored IPs are our fallback
      }
      
      // Try each alternative IP (skip the current host)
      for (const altIp of serverIps) {
        if (altIp === currentHost) continue;
        const altUrl = `${proto}//${altIp}:${port}`;
        logToFile(`🔄 Trying alternative server IP: ${altUrl}`);
        try {
          const testClient = createAxiosClient(altUrl, store.get('allowInsecureTLS', false));
          const healthResp = await testClient.get('/api/health', { timeout: 4000 });
          if (healthResp.data && healthResp.data.status === 'ok') {
            logToFile(`✅ Server reachable at alternative IP: ${altUrl}`);
            // Update backendUrl to use the working IP
            backendUrl = altUrl;
            store.set('backendUrl', altUrl);
            // Also store all known server IPs for future failover
            if (serverIps.length > 0) store.set('knownServerIps', serverIps);
            // Retry connection with the new URL
            connectionState = 'disconnected';
            backendRetryAttempts = 0;
            return connectToBackend();
          }
        } catch (_) {
          logToFile(`   ❌ Alternative IP ${altIp} not reachable`);
        }
      }
    } catch (e) {
      logToFile(`Cross-subnet failover check: ${e.message}`);
    }
    
    connectionState = 'disconnected';
    updateTrayStatus('Offline', 'red');
    
    // Update main window if visible
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('connection-status', 'offline');
    }
    
    // Stop heartbeat if running
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
    
    // CRITICAL: Reset isMonitoring so startMonitoring() can restart after reconnect
    // Without this, monitoring intervals become orphaned on connection failure
    if (isMonitoring) {
      try { stopMonitoring(); } catch (e) { logToFile('stopMonitoring on disconnect error: ' + String(e)); }
    }
    
    // exponential backoff retry
    backendRetryAttempts += 1;
    const delay = getRetryDelay(backendRetryAttempts);
    logToFile(`Retrying connectToBackend in ${Math.round(delay/1000)}s (attempt ${backendRetryAttempts})`);
    connectionState = 'reconnecting';
    reconnectTimer = setTimeout(() => connectToBackend(), delay);
    
    return false;
  }
}

// ============================================================================ 
// Device Monitoring
// ============================================================================ 

async function getDeviceInfo() {
  try {
    const system = getSystemInformation();
    if (!system) return {};
    const [cpu, mem, os, disk] = await Promise.all([
      system.cpu(),
      system.mem(),
      system.osInfo(),
      system.fsSize()
    ]);

    const totalDisk = disk.reduce((acc, d) => acc + d.size, 0);
    const usedDisk = disk.reduce((acc, d) => acc + d.used, 0);

    return {
      hostname: os.hostname,
      platform: os.platform,
      distro: os.distro,
      release: os.release,
      arch: os.arch,
      cpu: {
        manufacturer: cpu.manufacturer,
        brand: cpu.brand,
        cores: cpu.cores,
        speed: cpu.speed
      },
      memory: {
        total: mem.total,
        free: mem.free,
        used: mem.used
      },
      disk: {
        total: totalDisk,
        used: usedDisk,
        free: totalDisk - usedDisk
      }
    };
  } catch (error) {
    console.error('Error getting device info:', error);
    return {};
  }
}

// ============================================================================ 
// Heartbeat Mechanism (keeps agent showing as online)
// ============================================================================ 

function startHeartbeat() {
  // Clear any existing heartbeat
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
  
  const interval = CONFIG.heartbeatInterval || 15000;
  logToFile(`💓 Starting heartbeat (${interval/1000}s interval)`);
  
  // Use a scheduled loop with jitter so multiple agents don't synchronize
  // Add optional env override: AGENT_HEARTBEAT_JITTER_MS (default 2000ms)
  const jitterMs = parseInt(process.env.AGENT_HEARTBEAT_JITTER_MS, 10) || 2000;

  // Internal function that sends a heartbeat and schedules the next one with jitter
  const sendHeartbeatOnce = async () => {
    try {
      if (connectionState !== 'connected') {
        logToFile('⚠️ Heartbeat skipped: not connected');
      } else {
        const client = getCachedAxiosClient();
        if (deviceToken) client.defaults.headers['x-device-token'] = deviceToken;
        await client.post(`/api/devices/${deviceId}/heartbeat`);
        // Silent success - reset any backoff state
        heartbeatBackoffAttempts = 0;
        if (heartbeatBackoffTimer) {
          clearTimeout(heartbeatBackoffTimer);
          heartbeatBackoffTimer = null;
        }
      }
    } catch (error) {
      logToFile(`❌ Heartbeat failed: ${error.message}`);
      try {
        const status = error.response && error.response.status;
        if (status === 401 || status === 403) {
          await handleUnauthorized(error.response && error.response.data ? (error.response.data.error || error.response.data.message) : 'Device token rejected');
          return; // stop further heartbeat handling
        }
      } catch (e) { /* best-effort */ }

      try {
        if (error.response && error.response.status === 429) {
          heartbeatBackoffAttempts = Math.min(heartbeatBackoffAttempts + 1, 8);
          const retryAfter = error.response.headers && (error.response.headers['retry-after'] || error.response.headers['Retry-After']);
          let waitMs = 60000;
          if (retryAfter) {
            const asInt = parseInt(retryAfter, 10);
            if (!Number.isNaN(asInt)) {
              waitMs = asInt * 1000;
            } else {
              const d = Date.parse(retryAfter);
              if (!Number.isNaN(d)) waitMs = Math.max(1000, d - Date.now());
            }
          } else {
            waitMs = Math.min(5 * 60 * 1000, Math.pow(2, heartbeatBackoffAttempts) * 1000);
          }

          if (heartbeatInterval) {
            clearTimeout(heartbeatInterval);
            heartbeatInterval = null;
          }

          if (heartbeatBackoffTimer) clearTimeout(heartbeatBackoffTimer);
          heartbeatBackoffTimer = setTimeout(() => {
            heartbeatBackoffTimer = null;
            startHeartbeat();
          }, waitMs);
          logToFile(`💤 Heartbeat backoff due to 429 - pausing for ${waitMs}ms`);
          return;
        }
      } catch (e) { /* best-effort handling */ }
    }

    // Schedule next heartbeat with jitter
    try {
      const nextDelay = interval + Math.floor(Math.random() * jitterMs);
      if (heartbeatInterval) clearTimeout(heartbeatInterval);
      heartbeatInterval = setTimeout(sendHeartbeatOnce, nextDelay);
    } catch (e) { /* ignore scheduling errors */ }
  };

  // Initial randomized start delay so agents don't align after startup
  const initialDelay = Math.floor(Math.random() * Math.min(interval, jitterMs));
  if (heartbeatInterval) clearTimeout(heartbeatInterval);
  heartbeatInterval = setTimeout(sendHeartbeatOnce, initialDelay);
}

// --- Foreground window tracking for Activity Logs ---
let _lastForegroundApp = null;
let _lastForegroundReportedAt = 0;
let _cachedForegroundTitle = null; // Cached title from foreground poller
let _lastBrowserUrl = null;
let _lastBrowserUrlReportedAt = 0;

// --- Network change tracking ---
let _lastNetworkState = null; // { ip, mac, type, ssid }

// --- USB device tracking ---
let _knownUsbDevices = new Map(); // key -> device info
let _usbMonitorInterval = null;

// --- Network change monitoring ---
let _networkMonitorInterval = null;

// --- Process tracking ---
let _processMonitorInterval = null;
let _foregroundPollInterval = null;
let _lastProcessSet = new Set(); // track running process names to detect start/stop

// Known browser process names (lower-cased)
const BROWSER_PROCESS_NAMES = new Set([
  'chrome', 'google chrome', 'chromium', 'msedge', 'microsoft edge',
  'firefox', 'safari', 'opera', 'brave', 'vivaldi', 'arc',
  'chrome.exe', 'msedge.exe', 'firefox.exe', 'opera.exe', 'brave.exe', 'vivaldi.exe',
  'chromium-browser', 'google-chrome', 'google-chrome-stable',
  'iexplore', 'iexplore.exe'
]);

function _isBrowserProcess(processName) {
  if (!processName) return false;
  return BROWSER_PROCESS_NAMES.has(processName.toLowerCase());
}

// ── PERF: Combined Windows foreground query cache ──
// Instead of spawning 2-4 separate PowerShell processes to get app name + title,
// we use a single PS call that returns both and cache the result for 5 seconds.
let _winFgCache = { app: null, title: null, ts: 0 };
const _WIN_FG_CACHE_TTL = 8000; // 8s — cache must be < foreground poll interval (10s) for fresh data

async function _getWinForegroundBoth() {
  const now = Date.now();
  if (now - _winFgCache.ts < _WIN_FG_CACHE_TTL) return _winFgCache;
  
  try {
    const { execFile: fileExec } = require('child_process');
    // Single combined P/Invoke call: get foreground window PID + title in one shot
    const psScript = `Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class FGInfo {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int n);
}
"@
$hwnd = [FGInfo]::GetForegroundWindow()
$pid = 0
[FGInfo]::GetWindowThreadProcessId($hwnd, [ref]$pid) | Out-Null
$name = ""
if ($pid -gt 0) { $name = (Get-Process -Id $pid -ErrorAction SilentlyContinue).ProcessName }
$sb = New-Object System.Text.StringBuilder 512
[FGInfo]::GetWindowText($hwnd, $sb, 512) | Out-Null
$title = $sb.ToString()
"$name|||$title"`;
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const result = await new Promise((resolve) => {
      fileExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { timeout: 5000, windowsHide: true },
        (err, stdout) => {
          if (err) return resolve(null);
          resolve(stdout.trim() || null);
        }
      );
    });
    if (result && result.includes('|||')) {
      const [appName, title] = result.split('|||', 2);
      const cleanApp = (appName && appName.toLowerCase() !== 'electron' && appName.toLowerCase() !== 'labmonitor-agent') ? appName : null;
      _winFgCache = { app: cleanApp, title: title || null, ts: now };
    } else {
      _winFgCache = { app: null, title: null, ts: now };
    }
  } catch (e) {
    _winFgCache = { app: null, title: null, ts: now };
  }
  return _winFgCache;
}

async function _getForegroundApp() {
  try {
    const { exec: shellExec, execFile: fileExec } = require('child_process');
    const isMac = process.platform === 'darwin';
    const isWin = process.platform === 'win32';
    
    if (isMac) {
      return await new Promise((resolve) => {
        shellExec(
          `osascript -e 'tell application "System Events" to get name of first application process whose frontmost is true'`,
          { timeout: 3000 },
          (err, stdout) => {
            if (err) return resolve(null);
            resolve(stdout.trim() || null);
          }
        );
      });
    } else if (isWin) {
      // PERF: Use combined cached query — single PS call for both app + title
      const cached = await _getWinForegroundBoth();
      return cached.app || null;
    } else {
      // Linux: Try multiple methods
      // Method 1: xdotool (X11)
      const xdotoolResult = await new Promise((resolve) => {
        shellExec('xdotool getactivewindow getwindowpid 2>/dev/null | xargs -I{} ps -p {} -o comm= 2>/dev/null', { timeout: 3000 }, (err, stdout) => {
          if (err || !stdout || !stdout.trim()) return resolve(null);
          resolve(stdout.trim());
        });
      });
      if (xdotoolResult) return xdotoolResult;
      
      // Method 2: xprop (X11 fallback)
      const xpropResult = await new Promise((resolve) => {
        shellExec('xprop -root _NET_ACTIVE_WINDOW 2>/dev/null | grep -oP "0x[0-9a-fA-F]+" | head -1 | xargs -I{} xprop -id {} WM_CLASS 2>/dev/null | grep -oP \'"[^"]+"\' | tail -1 | tr -d \'"\'', { timeout: 3000 }, (err, stdout) => {
          if (err || !stdout || !stdout.trim()) return resolve(null);
          resolve(stdout.trim());
        });
      });
      if (xpropResult) return xpropResult;
      
      // Method 3: gdbus for GNOME (Wayland compatible)
      const gdbusResult = await new Promise((resolve) => {
        shellExec('gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell --method org.gnome.Shell.Eval "global.display.focus_window ? global.display.focus_window.get_wm_class() : null" 2>/dev/null | grep -oP \'"[^"]+"\' | head -1 | tr -d \'"\'', { timeout: 3000 }, (err, stdout) => {
          if (err || !stdout || !stdout.trim()) return resolve(null);
          resolve(stdout.trim());
        });
      });
      if (gdbusResult) return gdbusResult;
      
      return null;
    }
  } catch (e) {
    console.log('[ForegroundApp] Error:', e.message);
    return null;
  }
}

// Get the window title of the foreground window (used to extract browser URLs)
async function _getForegroundWindowTitle() {
  try {
    const { exec: shellExec, execFile: fileExec } = require('child_process');
    const isWin = process.platform === 'win32';
    const isMac = process.platform === 'darwin';

    if (isWin) {
      // PERF: Use combined cached query — single PS call for both app + title
      const cached = await _getWinForegroundBoth();
      return cached.title || null;
    } else if (isMac) {
      // On macOS, get the window title of the frontmost app
      return await new Promise((resolve) => {
        shellExec(
          `osascript -e 'tell application "System Events" to get the title of the first window of (first application process whose frontmost is true)' 2>/dev/null`,
          { timeout: 3000 },
          (err, stdout) => {
            if (err) return resolve(null);
            resolve(stdout.trim() || null);
          }
        );
      });
    } else {
      // Linux: Try multiple methods
      // Method 1: xdotool (X11)
      const xdotoolResult = await new Promise((resolve) => {
        shellExec('xdotool getactivewindow getwindowname 2>/dev/null', { timeout: 3000 }, (err, stdout) => {
          if (err || !stdout || !stdout.trim()) return resolve(null);
          resolve(stdout.trim());
        });
      });
      if (xdotoolResult) return xdotoolResult;
      
      // Method 2: xprop (X11 fallback)
      const xpropResult = await new Promise((resolve) => {
        shellExec('xprop -root _NET_ACTIVE_WINDOW 2>/dev/null | grep -oP "0x[0-9a-fA-F]+" | head -1 | xargs -I{} xprop -id {} _NET_WM_NAME 2>/dev/null | grep -oP \'"[^"]+"\' | head -1 | tr -d \'"\'', { timeout: 3000 }, (err, stdout) => {
          if (err || !stdout || !stdout.trim()) return resolve(null);
          resolve(stdout.trim());
        });
      });
      if (xpropResult) return xpropResult;
      
      // Method 3: gdbus for GNOME (Wayland compatible)
      const gdbusResult = await new Promise((resolve) => {
        shellExec('gdbus call --session --dest org.gnome.Shell --object-path /org/gnome/Shell --method org.gnome.Shell.Eval "global.display.focus_window ? global.display.focus_window.get_title() : null" 2>/dev/null | grep -oP \'"[^"]+"\' | head -1 | tr -d \'"\'', { timeout: 3000 }, (err, stdout) => {
          if (err || !stdout || !stdout.trim()) return resolve(null);
          resolve(stdout.trim());
        });
      });
      if (gdbusResult) return gdbusResult;
      
      return null;
    }
  } catch (e) {
    console.log('[ForegroundTitle] Error:', e.message);
    return null;
  }
}

// Get the active browser URL (platform-specific)
// Cache for Windows/Linux URL extraction (PS/AT-SPI are slow — 3-5s)
let _browserUrlCache = { url: null, ts: 0 };
const _BROWSER_URL_CACHE_TTL = 5000; // 5s cache

async function _getBrowserUrl(processName) {
  try {
    const { exec: shellExec } = require('child_process');
    const isMac = process.platform === 'darwin';
    const isWin = process.platform === 'win32';
    const lowerName = (processName || '').toLowerCase();

    // For Windows/Linux, use cache to avoid spawning expensive child processes too often
    if (!isMac && Date.now() - _browserUrlCache.ts < _BROWSER_URL_CACHE_TTL) {
      return _browserUrlCache.url;
    }

    if (isMac) {
      // Use AppleScript to get URL from Chrome, Safari, Firefox, Edge, Arc, Brave
      let script = null;
      if (lowerName.includes('chrome') || lowerName.includes('chromium')) {
        script = `osascript -e 'tell application "Google Chrome" to get URL of active tab of front window' 2>/dev/null`;
      } else if (lowerName.includes('safari')) {
        script = `osascript -e 'tell application "Safari" to get URL of current tab of front window' 2>/dev/null`;
      } else if (lowerName.includes('firefox')) {
        return null; // Firefox doesn't support AppleScript URL access
      } else if (lowerName.includes('edge') || lowerName === 'microsoft edge') {
        script = `osascript -e 'tell application "Microsoft Edge" to get URL of active tab of front window' 2>/dev/null`;
      } else if (lowerName.includes('arc')) {
        script = `osascript -e 'tell application "Arc" to get URL of active tab of front window' 2>/dev/null`;
      } else if (lowerName.includes('brave')) {
        script = `osascript -e 'tell application "Brave Browser" to get URL of active tab of front window' 2>/dev/null`;
      }
      if (!script) return null;
      return await new Promise((resolve) => {
        shellExec(script, { timeout: 3000 }, (err, stdout) => {
          if (err) return resolve(null);
          const url = (stdout || '').trim();
          resolve(url && url.startsWith('http') ? url : null);
        });
      });
    } else if (isWin) {
      // Windows: Use UI Automation via PowerShell to read the browser address bar
      const psScript = [
        'Add-Type -AssemblyName UIAutomationClient',
        'Add-Type -AssemblyName UIAutomationTypes',
        '$root=[System.Windows.Automation.AutomationElement]::RootElement',
        '$fg=[System.Windows.Automation.AutomationElement]::FocusedElement',
        'if(-not $fg){exit 1}',
        '$w=[System.Windows.Automation.TreeWalker]::ControlViewWalker',
        '$top=$fg',
        'for($i=0;$i -lt 20;$i++){',
        '  if($top.Current.ClassName -eq "Chrome_WidgetWin_1" -or $top.Current.ClassName -eq "MozillaWindowClass"){break}',
        '  $p=$w.GetParent($top)',
        '  if(-not $p -or $p -eq $root){break}',
        '  $top=$p',
        '}',
        '$cond=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Edit)',
        '$edits=$top.FindAll([System.Windows.Automation.TreeScope]::Descendants,$cond)',
        'foreach($e in $edits){',
        '  try{',
        '    $vp=$e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)',
        '    $v=$vp.Current.Value',
        '    if($v -match "^https?://"){$v;exit 0}',
        '    if($v -match "^[a-zA-Z0-9][-a-zA-Z0-9]*(\\.[a-zA-Z0-9][-a-zA-Z0-9]*)+"){"https://$v";exit 0}',
        '  }catch{}',
        '}'
      ].join('\r\n');
      const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
      return await new Promise((resolve) => {
        const { execFile: fileExec } = require('child_process');
        fileExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
          { timeout: 5000, windowsHide: true },
          (err, stdout) => {
            if (err) { _browserUrlCache = { url: null, ts: Date.now() }; return resolve(null); }
            const url = (stdout || '').trim();
            const result = url && url.startsWith('http') ? url : null;
            _browserUrlCache = { url: result, ts: Date.now() };
            resolve(result);
          }
        );
      });
    } else {
      // Linux: Try AT-SPI accessibility interface to read browser URL bar
      // Falls back to window title extraction via _extractDomainFromTitle
      return await new Promise((resolve) => {
        // Use xdotool to get window name, then try to extract URL
        // xdg-open browsers typically show URL in title or accessible widgets
        const script = `python3 -c "
import sys, re
try:
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
    desktop = Atspi.get_desktop(0)
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        if not app: continue
        nm = (app.get_name() or '').lower()
        if not any(b in nm for b in ['chrome','chromium','firefox','edge','brave','opera','vivaldi']): continue
        def find_url(o, d=0):
            if d > 8: return None
            try:
                r = o.get_role()
                if r in (Atspi.Role.ENTRY, Atspi.Role.TEXT):
                    t = o.get_text(0, -1) if hasattr(o, 'get_text') else ''
                    if t and ('http' in t or '.' in t):
                        if t.startswith('http'): return t
                        if re.match(r'^[a-zA-Z0-9].*[.].*', t): return 'https://'+t
            except: pass
            try:
                for c in range(o.get_child_count()):
                    ch = o.get_child_at_index(c)
                    if ch:
                        r = find_url(ch, d+1)
                        if r: return r
            except: pass
            return None
        for w in range(app.get_child_count()):
            win = app.get_child_at_index(w)
            if win:
                r = find_url(win)
                if r: print(r); sys.exit(0)
except: pass
" 2>/dev/null`;
        shellExec(script, { timeout: 4000 }, (err, stdout) => {
          if (!err && stdout && stdout.trim().startsWith('http')) {
            const result = stdout.trim();
            _browserUrlCache = { url: result, ts: Date.now() };
            return resolve(result);
          }
          _browserUrlCache = { url: null, ts: Date.now() };
          resolve(null);
        });
      });
    }
  } catch (e) {
    return null;
  }
}

// Extract domain from a URL string
function _extractDomain(urlStr) {
  try {
    if (!urlStr) return null;
    // Try to parse as URL
    if (urlStr.startsWith('http://') || urlStr.startsWith('https://')) {
      const u = new URL(urlStr);
      return u.hostname;
    }
    return null;
  } catch (e) {
    return null;
  }
}

// Extract website domain from a browser window title
// Browsers usually show: "Page Title - Domain - Browser" or "Page Title - Browser"
function _extractDomainFromTitle(windowTitle, processName) {
  if (!windowTitle) return null;
  try {
    // Remove browser name suffixes
    const browserSuffixes = [
      ' - Google Chrome', ' - Chrome', ' — Google Chrome',
      ' - Microsoft Edge', ' — Microsoft Edge', ' - Edge',
      ' - Mozilla Firefox', ' — Mozilla Firefox', ' - Firefox',
      ' - Opera', ' - Brave', ' - Vivaldi', ' - Arc',
      ' - Safari', ' — Safari',
      ' - Internet Explorer'
    ];
    let title = windowTitle;
    for (const suffix of browserSuffixes) {
      if (title.endsWith(suffix)) {
        title = title.slice(0, -suffix.length);
        break;
      }
    }
    // Many pages show "Title - domain.com" or just the URL in the title
    // Try to find a domain-like pattern in the remaining title
    const domainMatch = title.match(/(?:https?:\/\/)?([a-zA-Z0-9][-a-zA-Z0-9]*(?:\.[a-zA-Z0-9][-a-zA-Z0-9]*)+)/);
    if (domainMatch && domainMatch[1]) {
      const domain = domainMatch[1].toLowerCase();
      // Filter out obvious non-domains
      if (domain.includes('.') && domain.length > 3) return domain;
    }
    // Return the cleaned-up title as the page info
    return null;
  } catch (e) {
    return null;
  }
}

// Report activity events (foreground app changes, websites) to backend
// Uses a batch queue to coalesce events and reduce HTTP requests.
// Events are buffered for up to 5s and flushed in a single batch POST.
const _offlineActivityQueue = [];
const MAX_OFFLINE_QUEUE = 200;
let _activityBatch = [];
let _activityFlushTimer = null;
const _ACTIVITY_FLUSH_INTERVAL = 5000; // flush every 5s

async function _flushActivityBatch() {
  if (_activityBatch.length === 0) return;
  const batch = _activityBatch.splice(0);
  try {
    const client = getCachedAxiosClient();
    const token = deviceToken || await getToken();
    if (token) client.defaults.headers['x-device-token'] = token;
    // Try batch endpoint first (server may support it), fall back to individual sends
    try {
      await client.post(`/api/devices/${deviceId}/activity`, batch.length === 1 ? batch[0] : batch[0]);
      // Send remaining one by one (batch endpoint may not exist yet)
      for (let i = 1; i < batch.length; i++) {
        await client.post(`/api/devices/${deviceId}/activity`, batch[i]);
      }
    } catch (e) {
      // On failure, re-queue for offline delivery
      for (const ev of batch) {
        if (_offlineActivityQueue.length < MAX_OFFLINE_QUEUE) _offlineActivityQueue.push(ev);
      }
      return;
    }
    // Flush offline queue on success
    if (_offlineActivityQueue.length > 0) {
      const offline = _offlineActivityQueue.splice(0);
      for (const queued of offline) {
        try {
          await client.post(`/api/devices/${deviceId}/activity`, queued);
        } catch (_) {
          _offlineActivityQueue.unshift(queued);
          break;
        }
      }
    }
  } catch (e) {
    // Re-queue everything on failure
    for (const ev of batch) {
      if (_offlineActivityQueue.length < MAX_OFFLINE_QUEUE) _offlineActivityQueue.push(ev);
    }
  }
}

async function reportActivityEvent(type, details) {
  const event = { type, details, timestamp: new Date().toISOString() };
  _activityBatch.push(event);
  // Schedule a flush if not already pending
  if (!_activityFlushTimer) {
    _activityFlushTimer = setTimeout(() => {
      _activityFlushTimer = null;
      _flushActivityBatch().catch(() => {});
    }, _ACTIVITY_FLUSH_INTERVAL);
  }
}
// Expose globally so ExamManager can report USB violations
global.reportActivityEvent = reportActivityEvent;

// ─────────────────────────────────────────────────────────────────────────────
// USB DEVICE MONITORING — detect connect/disconnect of USB devices
// ─────────────────────────────────────────────────────────────────────────────
async function _getUsbDevices() {
  // PERF: Use async exec instead of execSync to avoid blocking the event loop
  const _execAsync = (cmd, opts = {}) => new Promise((resolve) => {
    require('child_process').exec(cmd, { timeout: 10000, encoding: 'utf8', ...opts }, (err, stdout) => {
      resolve(err ? '' : stdout);
    });
  });
  try {
    if (process.platform === 'darwin') {
      const out = await _execAsync('system_profiler SPUSBDataType -json 2>/dev/null');
      if (!out) return [];
      const data = JSON.parse(out);
      const devices = [];
      function walkUsb(items) {
        if (!Array.isArray(items)) return;
        for (const item of items) {
          if (item._name && item._name !== 'USB Bus' && item._name !== 'Root Hub') {
            devices.push({
              name: item._name,
              vendor: item.manufacturer || item.vendor_id || '',
              product: item.product_id || '',
              serial: item.serial_num || '',
              type: (item._name || '').toLowerCase().includes('storage') || (item._name || '').toLowerCase().includes('disk') ? 'storage' : 'other'
            });
          }
          if (item._items) walkUsb(item._items);
        }
      }
      walkUsb(data.SPUSBDataType || []);
      return devices;
    } else if (process.platform === 'win32') {
      const out = await _execAsync('powershell -NoProfile -Command "Get-PnpDevice -Class USB -Status OK 2>$null | Select-Object FriendlyName,InstanceId,Class | ConvertTo-Json -Compress"');
      if (!out) return [];
      const parsed = JSON.parse(out || '[]');
      const items = Array.isArray(parsed) ? parsed : [parsed];
      return items.filter(d => d && d.FriendlyName).map(d => ({
        name: d.FriendlyName,
        vendor: '',
        product: d.InstanceId || '',
        serial: '',
        type: (d.FriendlyName || '').toLowerCase().includes('storage') || (d.FriendlyName || '').toLowerCase().includes('mass') ? 'storage' : 'other'
      }));
    } else {
      const out = await _execAsync('lsusb 2>/dev/null', { timeout: 5000 });
      return out.split('\n').filter(l => l.trim()).map(l => {
        const m = l.match(/Bus \d+ Device \d+: ID ([0-9a-f:]+)\s*(.*)/i);
        return { name: m ? m[2] : l.trim(), vendor: m ? m[1] : '', product: '', serial: '', type: 'other' };
      });
    }
  } catch (e) {
    return [];
  }
}

function _usbDeviceKey(d) {
  return `${(d.name || '').toLowerCase()}|${d.vendor || ''}|${d.product || ''}`;
}

async function _checkUsbChanges() {
  try {
    const current = await _getUsbDevices();
    const currentMap = new Map();
    for (const d of current) currentMap.set(_usbDeviceKey(d), d);

    // Detect newly connected devices
    for (const [key, d] of currentMap) {
      if (!_knownUsbDevices.has(key)) {
        logToFile(`🔌 USB connected: ${d.name} (${d.vendor})`);
        reportActivityEvent('usb_connected', {
          action: 'connected',
          deviceName: d.name,
          vendor: d.vendor,
          product: d.product,
          serial: d.serial,
          deviceType: d.type,
          timestamp: new Date().toISOString()
        }).catch(() => {});
      }
    }

    // Detect disconnected devices
    for (const [key, d] of _knownUsbDevices) {
      if (!currentMap.has(key)) {
        logToFile(`⏏️ USB disconnected: ${d.name}`);
        reportActivityEvent('usb_disconnected', {
          action: 'disconnected',
          deviceName: d.name,
          vendor: d.vendor,
          product: d.product,
          serial: d.serial,
          deviceType: d.type,
          timestamp: new Date().toISOString()
        }).catch(() => {});
      }
    }

    _knownUsbDevices = currentMap;
  } catch (e) { /* best-effort */ }
}

// ─────────────────────────────────────────────────────────────────────────────
// NETWORK CHANGE MONITORING — detect IP/WiFi/interface changes
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Classify a network interface name into a type and priority.
 * Lower priority number = preferred (Ethernet > WiFi > Hotspot > Unknown).
 */
function _classifyInterface(name) {
  const nl = (name || '').toLowerCase();
  // Ethernet interfaces
  if (nl.includes('ethernet') || nl.includes('local area') || nl.match(/^eth\d/) || nl.match(/^en\d/) || nl.includes('enp') || nl.includes('eno')) {
    // On macOS en0 is often WiFi, en1+ are Ethernet; handle explicitly
    if (process.platform === 'darwin' && nl === 'en0') return { type: 'wifi', priority: 2 };
    return { type: 'ethernet', priority: 1 };
  }
  // WiFi interfaces
  if (nl.includes('wi-fi') || nl.includes('wlan') || nl.includes('wlp') || nl.includes('wl')) {
    return { type: 'wifi', priority: 2 };
  }
  // Personal hotspot / tethering (usually USB or Bluetooth PAN)
  if (nl.includes('hotspot') || nl.includes('tether') || nl.includes('bluetooth') || nl.match(/\bpan/) || nl.includes('bridge')) {
    return { type: 'hotspot', priority: 3 };
  }
  // VPN / tunnel interfaces — check BEFORE virtual to avoid 'tap' matching 'ap'
  if (nl.includes('tun') || nl.includes('tap') || nl.includes('vpn') || nl.includes('utun')) {
    return { type: 'vpn', priority: 4 };
  }
  // macOS specific: virtual interfaces (Apple p2p, AWDL, Low Latency WLAN)
  if (nl.includes('bridge') || nl.match(/^ap\d/) || nl.includes('awdl') || nl.includes('llw')) {
    return { type: 'virtual', priority: 5 };
  }
  return { type: 'unknown', priority: 10 };
}

/**
 * Get all available network interfaces sorted by priority (LAN first).
 */
function _getAllNetworkInterfaces() {
  const nets = require('os').networkInterfaces();
  const interfaces = [];
  for (const [name, addrs] of Object.entries(nets)) {
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const classification = _classifyInterface(name);
        interfaces.push({
          name,
          ip: addr.address,
          mac: addr.mac,
          ...classification
        });
      }
    }
  }
  // Sort by priority (lower = preferred): ethernet > wifi > hotspot > vpn > unknown
  interfaces.sort((a, b) => a.priority - b.priority);
  return interfaces;
}

async function _getNetworkState() {
  try {
    let interfaces = _getAllNetworkInterfaces();
    
    // === LAN-ONLY ENFORCEMENT ===
    // When forceLanOnly is true AND an ethernet interface is available,
    // ONLY report ethernet interfaces. This ensures the agent uses
    // the wired LAN connection even if WiFi/hotspot is also connected.
    if (CONFIG.forceLanOnly) {
      const ethernetInterfaces = interfaces.filter(i => i.type === 'ethernet');
      if (ethernetInterfaces.length > 0) {
        interfaces = ethernetInterfaces;
        // Log once when LAN enforcement filters out non-LAN interfaces
        if (interfaces.length < _getAllNetworkInterfaces().length) {
          logToFile('[LAN-ONLY] Enforcing wired LAN connection — ignoring WiFi/hotspot interfaces');
        }
      } else {
        // No ethernet available — fall back to any available interface
        // but log a warning for admin visibility
        logToFile('[LAN-ONLY] Warning: No wired ethernet detected — using best available interface');
      }
    }
    
    // Prefer LAN/Ethernet interface — fall back to WiFi, then hotspot
    const preferred = interfaces[0] || null;
    if (!preferred) {
      return { ip: null, mac: null, type: 'unknown', ssid: null, interfaceName: '', allInterfaces: [] };
    }

    // Get WiFi SSID (best-effort, async to avoid blocking main thread)
    let ssid = null;
    try {
      const util = require('util');
      const execPromise = util.promisify(require('child_process').exec);
      if (process.platform === 'darwin') {
        const { stdout: out } = await execPromise('/System/Library/PrivateFrameworks/Apple80211.framework/Versions/Current/Resources/airport -I 2>/dev/null', { timeout: 3000, encoding: 'utf8' });
        const m = out.match(/\s+SSID:\s+(.+)/);
        if (m) ssid = m[1].trim();
      } else if (process.platform === 'win32') {
        const { stdout: out } = await execPromise('netsh wlan show interfaces 2>nul', { timeout: 3000, encoding: 'utf8' });
        const m = out.match(/\s+SSID\s+:\s+(.+)/);
        if (m) ssid = m[1].trim();
      } else {
        const { stdout: out } = await execPromise('iwgetid -r 2>/dev/null || nmcli -t -f active,ssid dev wifi 2>/dev/null | grep ^yes', { timeout: 3000, encoding: 'utf8' });
        ssid = out.trim().replace(/^yes:/, '') || null;
      }
    } catch (e) { /* WiFi SSID not available */ }

    // Log if hotspot/WiFi is active but Ethernet is also available (helps debugging)
    const hasEthernet = interfaces.some(i => i.type === 'ethernet');
    const hasWifi = interfaces.some(i => i.type === 'wifi');
    if (hasEthernet && hasWifi && preferred.type === 'ethernet') {
      // Using LAN as preferred — good
    } else if (!hasEthernet && hasWifi) {
      // Only WiFi available — that's fine
    }

    return {
      ip: preferred.ip,
      mac: preferred.mac, 
      type: preferred.type,
      ssid,
      interfaceName: preferred.name,
      allInterfaces: interfaces.map(i => ({ name: i.name, ip: i.ip, type: i.type }))
    };
  } catch (e) {
    return { ip: null, mac: null, type: 'unknown', ssid: null, interfaceName: '', allInterfaces: [] };
  }
}

async function _checkNetworkChanges() {
  try {
    const current = await _getNetworkState();
    if (!_lastNetworkState) {
      // First check — store baseline, report current state
      _lastNetworkState = current;
      if (current.ip) {
        reportActivityEvent('network_change', {
          action: 'initial',
          ip: current.ip,
          type: current.type,
          ssid: current.ssid || null,
          interfaceName: current.interfaceName,
          allInterfaces: current.allInterfaces || [],
          timestamp: new Date().toISOString()
        }).catch(() => {});
      }
      // Enforce LAN preference on first network check
      _enforceLanPreference(current);
      return;
    }

    const changes = [];
    if (current.ip !== _lastNetworkState.ip) changes.push(`IP: ${_lastNetworkState.ip} → ${current.ip || 'disconnected'}`);
    if (current.ssid !== _lastNetworkState.ssid) changes.push(`WiFi: ${_lastNetworkState.ssid || 'none'} → ${current.ssid || 'none'}`);
    if (current.type !== _lastNetworkState.type) changes.push(`Type: ${_lastNetworkState.type} → ${current.type}`);

    if (changes.length > 0) {
      logToFile(`🌐 Network changed: ${changes.join(', ')}`);
      reportActivityEvent('network_change', {
        action: 'changed',
        previousIp: _lastNetworkState.ip,
        currentIp: current.ip,
        previousSsid: _lastNetworkState.ssid,
        currentSsid: current.ssid,
        connectionType: current.type,
        interfaceName: current.interfaceName,
        allInterfaces: current.allInterfaces || [],
        changes: changes,
        timestamp: new Date().toISOString()
      }).catch(() => {});
      
      // Re-enforce LAN preference when network changes
      _enforceLanPreference(current);

      // AUTO-RECONNECT on network change: if the IP changed or we were disconnected,
      // force-reconnect WebSocket and HTTP backend to maintain connectivity
      if (current.ip && current.ip !== _lastNetworkState.ip) {
        logToFile('🔌 IP changed — triggering auto-reconnect to backend');
        try {
          if (global.socketService && typeof global.socketService.forceReconnect === 'function') {
            global.socketService.forceReconnect();
          }
          if (connectionState !== 'connected') {
            if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
            backendRetryAttempts = 0;
            connectionState = 'disconnected';
            connectToBackend().catch(() => {});
          }
        } catch (e) { logToFile('Network change reconnect error: ' + String(e)); }
      }
    }

    _lastNetworkState = current;
  } catch (e) { /* best-effort */ }
}

/**
 * Enforce LAN preference: when Ethernet is available alongside WiFi/hotspot,
 * adjust OS routing to prefer Ethernet. This ensures agent traffic uses LAN
 * even when the device is connected to a personal hotspot or WiFi.
 * 
 * Controlled by PREFER_LAN env var or store setting (default: true).
 */
function _enforceLanPreference(networkState) {
  const preferLan = process.env.PREFER_LAN !== 'false' && store.get('preferLan', true);
  if (!preferLan) return;
  
  const allInterfaces = networkState.allInterfaces || [];
  const hasEthernet = allInterfaces.find(i => i.type === 'ethernet');
  const hasWifi = allInterfaces.find(i => i.type === 'wifi');
  const hasHotspot = allInterfaces.find(i => i.type === 'hotspot');
  
  if (!hasEthernet) return; // No Ethernet available, nothing to enforce
  if (!hasWifi && !hasHotspot) return; // Only Ethernet available, already preferred
  
  logToFile(`🔌 LAN enforcement: Ethernet (${hasEthernet.ip}) available alongside ${hasWifi ? 'WiFi' : 'Hotspot'}. Boosting LAN priority.`);
  
  const { execSync } = require('child_process');
  
  // Aggressive FORCE_LAN_ONLY mode: when enabled and Ethernet is available,
  // actively disable WiFi adapter to prevent any non-LAN traffic.
  // This ensures agents always use the wired connection, preventing students
  // from bypassing monitoring via personal hotspot or college WiFi.
  const aggressiveForce = CONFIG.forceLanOnly && (process.env.FORCE_LAN_DISABLE_WIFI !== 'false');
  
  try {
    if (process.platform === 'win32') {
      // Windows: Set lower interface metric for Ethernet (lower = preferred)
      // and higher metric for WiFi/hotspot
      try {
        // Set Ethernet to metric 10 (highest priority)
        execSync(`netsh interface ip set interface "${hasEthernet.name}" metric=10`, { timeout: 5000, encoding: 'utf8' });
        logToFile(`✅ Set Ethernet "${hasEthernet.name}" metric to 10 (high priority)`);
      } catch (e) {
        // Try PowerShell if netsh fails
        try {
          const idx = execSync(`powershell -Command "(Get-NetAdapter -Name '${hasEthernet.name}').ifIndex"`, { timeout: 5000, encoding: 'utf8' }).trim();
          if (idx) {
            execSync(`powershell -Command "Set-NetIPInterface -InterfaceIndex ${idx} -InterfaceMetric 10"`, { timeout: 5000 });
            logToFile(`✅ Set Ethernet metric via PowerShell (index ${idx})`);
          }
        } catch (e2) {
          logToFile(`⚠️ Could not set Ethernet metric: ${e2.message}`);
        }
      }
      
      // Set WiFi/hotspot to very high metric (low priority) or disable entirely
      const wifiIface = hasWifi || hasHotspot;
      if (wifiIface) {
        if (aggressiveForce) {
          // Aggressively disable WiFi adapter when Ethernet is available
          try {
            execSync(`netsh interface set interface "${wifiIface.name}" admin=disable`, { timeout: 5000, encoding: 'utf8' });
            logToFile(`🔒 FORCE_LAN: Disabled WiFi adapter "${wifiIface.name}" (Ethernet available)`);
          } catch (e) {
            // Try PowerShell as fallback
            try {
              execSync(`powershell -Command "Disable-NetAdapter -Name '${wifiIface.name}' -Confirm:\\$false"`, { timeout: 8000 });
              logToFile(`🔒 FORCE_LAN: Disabled WiFi via PowerShell "${wifiIface.name}"`);
            } catch (_) {
              // Fall back to high metric
              try {
                execSync(`netsh interface ip set interface "${wifiIface.name}" metric=9999`, { timeout: 5000, encoding: 'utf8' });
                logToFile(`✅ Set WiFi/Hotspot "${wifiIface.name}" metric to 9999 (very low priority)`);
              } catch (__) {}
            }
          }
        } else {
          try {
            execSync(`netsh interface ip set interface "${wifiIface.name}" metric=100`, { timeout: 5000, encoding: 'utf8' });
            logToFile(`✅ Set WiFi/Hotspot "${wifiIface.name}" metric to 100 (low priority)`);
          } catch (_) {
            // Best effort
          }
        }
      }
      
    } else if (process.platform === 'darwin') {
      // macOS: Set network service order to prefer Ethernet
      try {
        const services = execSync('networksetup -listnetworkserviceorder 2>/dev/null', { timeout: 5000, encoding: 'utf8' });
        let ethService = null;
        let wifiService = null;
        const serviceMatches = services.matchAll(/\((\d+)\)\s+(.+)/g);
        for (const m of serviceMatches) {
          const svcName = m[2].trim();
          const svcLower = svcName.toLowerCase();
          if (svcLower.includes('ethernet') || svcLower.includes('thunderbolt') || svcLower.includes('usb lan')) {
            ethService = svcName;
          } else if (svcLower.includes('wi-fi') || svcLower.includes('wifi') || svcLower.includes('airport')) {
            wifiService = svcName;
          }
        }
        
        if (ethService && wifiService) {
          // Set Ethernet as primary service
          try {
            execSync(`networksetup -ordernetworkservices "${ethService}" "${wifiService}" 2>/dev/null`, { timeout: 5000 });
            logToFile(`✅ macOS: Set "${ethService}" as primary over "${wifiService}"`);
          } catch (e) {
            try {
              execSync(`sudo networksetup -ordernetworkservices "${ethService}" "${wifiService}" 2>/dev/null`, { timeout: 5000 });
              logToFile(`✅ macOS: Set service order via sudo`);
            } catch (_) {
              logToFile(`⚠️ macOS: Could not reorder network services (needs admin). Ethernet is still preferred by interface priority.`);
            }
          }
          
          // Aggressive mode: turn off WiFi when Ethernet is available
          if (aggressiveForce && wifiService) {
            try {
              // Get WiFi device name (usually en0)
              const wifiDev = execSync(`networksetup -listallhardwareports 2>/dev/null | awk '/Wi-Fi/{getline; print $2}'`, { timeout: 5000, encoding: 'utf8' }).trim();
              if (wifiDev) {
                execSync(`networksetup -setairportpower ${wifiDev} off 2>/dev/null`, { timeout: 5000 });
                logToFile(`🔒 FORCE_LAN: Turned off WiFi (${wifiDev}) — Ethernet "${ethService}" is active`);
              }
            } catch (e) {
              logToFile(`⚠️ macOS: Could not disable WiFi: ${e.message}`);
            }
          }
        }
      } catch (e) {
        logToFile(`⚠️ macOS: Could not detect network services: ${e.message}`);
      }
      
    } else {
      // Linux: Lower Ethernet route metric
      try {
        execSync(`sudo ip route replace default via $(ip route | grep "dev ${hasEthernet.name}" | head -1 | awk '{print $3}') dev ${hasEthernet.name} metric 100 2>/dev/null`, { timeout: 5000 });
        logToFile(`✅ Linux: Set Ethernet "${hasEthernet.name}" as preferred route`);
      } catch (e) {
        try {
          execSync(`nmcli connection modify "${hasEthernet.name}" ipv4.route-metric 100 2>/dev/null && nmcli connection modify "${(hasWifi || hasHotspot).name}" ipv4.route-metric 600 2>/dev/null`, { timeout: 5000 });
          logToFile(`✅ Linux: Set route metrics via nmcli`);
        } catch (_) {
          logToFile(`⚠️ Linux: Could not adjust route metrics`);
        }
      }
      
      // Aggressive mode: disable WiFi on Linux
      if (aggressiveForce) {
        const wifiIfaceName = (hasWifi || hasHotspot).name;
        try {
          execSync(`sudo ip link set ${wifiIfaceName} down 2>/dev/null || nmcli device disconnect ${wifiIfaceName} 2>/dev/null`, { timeout: 5000 });
          logToFile(`🔒 FORCE_LAN: Disabled WiFi interface "${wifiIfaceName}" on Linux`);
        } catch (e) {
          logToFile(`⚠️ Linux: Could not disable WiFi: ${e.message}`);
        }
      }
    }
    
    // After LAN enforcement, verify the agent's backendUrl resolves through LAN.
    // If backendUrl is set and we just enforced LAN, reconnect using Ethernet IP.
    _verifyBackendRouteViaLan(hasEthernet);
    
  } catch (e) {
    logToFile(`⚠️ LAN enforcement error: ${e.message}`);
  }
}

/**
 * After LAN enforcement, verify backend connectivity goes through LAN interface.
 * If backendUrl points to localhost but we have a real Ethernet IP, hint for reconnect.
 */
function _verifyBackendRouteViaLan(ethernetInfo) {
  try {
    if (!backendUrl) return;
    const urlObj = new URL(backendUrl);
    // If backend is on localhost, no need to verify routing
    if (urlObj.hostname === 'localhost' || urlObj.hostname === '127.0.0.1') return;
    
    // Log the enforced route for debugging cross-subnet issues
    logToFile(`[LAN-ROUTE] Agent Ethernet IP: ${ethernetInfo.ip}, Backend: ${backendUrl}`);
  } catch (_) {}
}

// ─────────────────────────────────────────────────────────────────────────────
// PROCESS START/STOP TRACKING — detect new/closed applications
// ─────────────────────────────────────────────────────────────────────────────
async function _checkProcessChanges() {
  try {
    let currentProcesses = new Set();
    const { exec: asyncExec } = require('child_process');
    const execAsync = (cmd, opts) => new Promise((resolve) => {
      asyncExec(cmd, opts, (err, stdout) => resolve(err ? '' : stdout));
    });
    if (process.platform === 'darwin' || process.platform === 'linux') {
      const out = await execAsync('ps -eo comm= | sort -u', { timeout: 5000, encoding: 'utf8' });
      out.split('\n').filter(Boolean).forEach(p => {
        const name = path.basename(p.trim());
        if (name && name.length > 1) currentProcesses.add(name);
      });
    } else if (process.platform === 'win32') {
      const out = await execAsync('tasklist /NH /FO CSV 2>nul', { timeout: 8000, encoding: 'utf8' });
      out.split('\n').filter(Boolean).forEach(l => {
        const m = l.match(/"([^"]+)"/);
        if (m && m[1]) currentProcesses.add(m[1]);
      });
    }

    // Skip system/low-level processes
    const SKIP_PROCS = new Set(['svchost.exe','csrss.exe','wininit.exe','services.exe','lsass.exe',
      'System','System Idle Process','conhost.exe','dwm.exe','fontdrvhost.exe','smss.exe',
      'kernel_task','launchd','WindowServer','loginwindow','mdworker','mds','mds_stores',
      'systemd','kworker','ksoftirqd','migration','rcu_sched','rcu_bh']);

    if (_lastProcessSet.size === 0) {
      // First run — just store baseline, no events
      _lastProcessSet = currentProcesses;
      return;
    }

    // New processes (started)
    for (const proc of currentProcesses) {
      if (!_lastProcessSet.has(proc) && !SKIP_PROCS.has(proc)) {
        reportActivityEvent('process_start', {
          processName: proc,
          action: 'started',
          timestamp: new Date().toISOString()
        }).catch(() => {});
      }
    }

    // Stopped processes
    for (const proc of _lastProcessSet) {
      if (!currentProcesses.has(proc) && !SKIP_PROCS.has(proc)) {
        reportActivityEvent('process_stop', {
          processName: proc,
          action: 'stopped',
          timestamp: new Date().toISOString()
        }).catch(() => {});
      }
    }

    _lastProcessSet = currentProcesses;
  } catch (e) { /* best-effort */ }
}

// Track browser URL/tab changes and report as website activity events
async function _trackBrowserActivity(foregroundApp) {
  if (!foregroundApp || !_isBrowserProcess(foregroundApp)) return;
  const now = Date.now();
  // Throttle browser URL checks (minimum 2s between reports)
  if (now - _lastBrowserUrlReportedAt < 2000) return;

  try {
    let url = null;
    let domain = null;
    let pageTitle = null;

    // Try to get URL directly (platform-specific: AppleScript/UI Automation/AT-SPI)
    url = await _getBrowserUrl(foregroundApp);
    domain = _extractDomain(url);

    // Get window title for page info and fallback domain detection
    const windowTitle = await _getForegroundWindowTitle();
    pageTitle = windowTitle;

    // If we couldn't get URL directly, try to extract domain from window title
    if (!domain && windowTitle) {
      domain = _extractDomainFromTitle(windowTitle, foregroundApp);
    }

    // Build a unique key to avoid duplicate reports for same page
    const urlKey = domain || url || windowTitle;
    if (!urlKey || urlKey === _lastBrowserUrl) return;

    _lastBrowserUrl = urlKey;
    _lastBrowserUrlReportedAt = now;

    // Report as website/domain activity event
    const details = {
      browser: foregroundApp,
      domain: domain || null,
      url: url || null,
      pageTitle: pageTitle || null,
      timestamp: new Date().toISOString()
    };

    // Hash the domain for privacy-preserving storage (server expects domainHash)
    if (domain) {
      try {
        const crypto = require('crypto');
        details.domainHash = crypto.createHash('sha256').update(domain).digest('hex');
      } catch (e) {}
    }

    reportActivityEvent('network_domain', details).catch(() => {});
  } catch (e) {
    // best-effort
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// INSTALLED APPLICATIONS ENUMERATION
// Returns a list of user-installed applications (NOT running processes).
// Cached for 5 minutes because enumeration can be slow.
// ─────────────────────────────────────────────────────────────────────────────
let _installedAppsCache = null;
let _installedAppsCacheTime = 0;
const INSTALLED_APPS_CACHE_MS = 5 * 60 * 1000; // 5 minutes

async function getInstalledApplications() {
  // Return cache if fresh
  if (_installedAppsCache && (Date.now() - _installedAppsCacheTime) < INSTALLED_APPS_CACHE_MS) {
    return _installedAppsCache;
  }
  try {
    let apps = [];
    if (process.platform === 'darwin') {
      apps = await _macGetInstalledApps();
    } else if (process.platform === 'win32') {
      apps = await _winGetInstalledApps();
    } else {
      apps = await _linuxGetInstalledApps();
    }
    // Deduplicate by normalized name
    const seen = new Set();
    const unique = [];
    for (const app of apps) {
      const key = (app.name || '').toLowerCase().replace(/\.exe$/i, '').replace(/\.app$/i, '').trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      unique.push(app);
    }
    unique.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    _installedAppsCache = unique;
    _installedAppsCacheTime = Date.now();
    return unique;
  } catch (e) {
    logToFile('getInstalledApplications error: ' + String(e));
    return _installedAppsCache || [];
  }
}

// macOS: scan /Applications and ~/Applications for .app bundles
async function _macGetInstalledApps() {
  const fsP = require('fs').promises;
  const pathMod = require('path');
  const apps = [];
  const dirs = ['/Applications'];
  // Also scan user Applications folder
  try {
    const home = require('os').homedir();
    if (home) dirs.push(pathMod.join(home, 'Applications'));
  } catch (e) {}

  for (const dir of dirs) {
    try {
      const entries = await fsP.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.endsWith('.app')) {
          const appName = entry.name.replace(/\.app$/, '');
          // Skip Apple system utility apps that aren't real "applications"
          const lower = appName.toLowerCase();
          if (['utilities', 'system preferences', 'system settings',
               'migration assistant', 'disk utility', 'boot camp assistant',
               'bluetooth file exchange', 'directory utility', 'keychain access',
               'system information', 'airport utility', 'audio midi setup',
               'colorsync utility', 'digital color meter', 'grapher',
               'voiceover utility', 'console', 'activity monitor'].includes(lower)) continue;
          apps.push({ name: appName, path: pathMod.join(dir, entry.name) });
        }
        // Also scan subdirectories (e.g., /Applications/Utilities/) for non-system apps
        if (entry.isDirectory() && !entry.name.endsWith('.app') && entry.name !== 'Utilities') {
          try {
            const subEntries = await fsP.readdir(pathMod.join(dir, entry.name), { withFileTypes: true });
            for (const sub of subEntries) {
              if (sub.name.endsWith('.app')) {
                const subAppName = sub.name.replace(/\.app$/, '');
                apps.push({ name: subAppName, path: pathMod.join(dir, entry.name, sub.name) });
              }
            }
          } catch (e) { /* ignore permission errors */ }
        }
      }
    } catch (e) { /* directory doesn't exist or permission error */ }
  }
  return apps;
}

// Windows: query installed programs from registry, UWP/Store apps, and Start Menu
async function _winGetInstalledApps() {
  const { execFile } = require('child_process');
  const apps = [];

  // Helper: run PowerShell and return stdout
  const runPS = (script, timeout = 15000) => new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout, maxBuffer: 5 * 1024 * 1024, windowsHide: true },
      (err, stdout) => err ? reject(err) : resolve(stdout)
    );
  });

  // Windows system component filter — skip updates, runtime libs, drivers, system UWP, etc.
  // This must be aggressive to hide non-user-facing apps from the "Load Apps" feature.
  const SYSTEM_APP_EXACT = new Set([
    'cortana', 'copilot', 'widgets', 'get help', 'gethelp', 'get started',
    'tips', 'people', 'maps', 'weather', 'news',
    'your phone', 'phone link', 'quick assist',
    'feedback hub', 'mixed reality portal', 'mixed reality viewer',
    'xbox', 'xbox game bar', 'xbox console companion', 'xbox identity provider',
    'xbox game speech window', 'xbox networking',
    'microsoft store', 'store experience host', 'store purchase app',
    'game bar', 'game services', 'gaming services',
    'windows security', 'windows defender', 'windows firewall',
    'settings', 'control panel',
    'device manager', 'task manager', 'resource monitor',
    'event viewer', 'registry editor', 'services',
    'disk management', 'disk cleanup', 'defragment and optimize drives',
    'connect', 'remote desktop connection', 'clipboard',
    'narrator', 'magnifier', 'on-screen keyboard', 'ease of access',
    'character map', 'private character editor', 'steps recorder',
    'system information', 'system configuration', 'msconfig',
    'web media extensions', 'webp image extensions', 'heif image extensions',
    'hevc video extensions', 'av1 video extension', 'vp9 video extensions',
    'raw image extension', 'mpeg-2 video extension', 'avc (h.264) video extension',
    'media extensions', 'hei fi ma ge ex te ns io n',
    'web media extensions', 'webp image extension',
    'app installer', 'desktop app installer',
    'windows package manager source', 'winget source (winget)',
    'windows terminal', 'windows terminal preview',
    'windows subsystem for linux', 'wsl',
    'microsoft solitaire collection',
    'application compatibility', 'crossdevice', 'cross device',
    'widgets platform runtime', 'windows web experience pack',
    'print 3d', '3d viewer', '3d builder', 'paint 3d',
    'dolby audio', 'dolby access', 'realtek audio console',
    'intel', 'amd', 'nvidia',
  ]);

  const SYSTEM_APP_PATTERNS = [
    /^update for /i, /hotfix/i, /security update/i, /service pack/i,
    /^microsoft visual c\+\+ 20/i, /redistributable/i,
    /\.net framework/i, /windows sdk/i, /windows driver/i, /microsoft \.net/i,
    /vs setup/i, /vs buildtools/i, /windows software development kit/i,
    /^osfx_/i, /^kb\d/i,
    /^microsoft\.windows\./i, /^microsoft\.ui\./i, /^microsoft\.services\./i,
    /^windows\./i, /^microsoft\.(net|vclibs|directx)/i,
    /\bruntime\b.*microsoft/i, /microsoft.*\bruntime\b/i,
    // Platform /system UWP patterns
    /extension$/i, /extensions$/i,
    /^windows .*(extension|codec|decoder|encoder)/i,
    /host$/i,  // e.g. "CompFramework Host", "Application Frame Host"
    /\bdriver\b/i, /\bcodec\b/i, /\bframework\b/i,
    // Hardware vendor system tray tools
    /^(intel|amd|nvidia|realtek|dolby|qualcomm|broadcom)\b/i,
    // Windows internal UWP apps
    /^(microsoft|windows)\b.*(experience|provision|infrastructure|package|installer|identity|connectivity)/i,
    /xaml|appruntime|windowsappclient/i,
    /purchase app|store experience/i,
  ];

  const isSystemComponent = (name) => {
    const lower = name.toLowerCase().trim();
    if (!lower) return true;
    // Exact match
    if (SYSTEM_APP_EXACT.has(lower)) return true;
    // Pattern match
    for (const pat of SYSTEM_APP_PATTERNS) {
      if (pat.test(lower)) return true;
    }
    // Very short names are usually system cruft (e.g., "hwid", "dxc")
    if (lower.length <= 3) return true;
    return false;
  };

  // ──────────────────────────────────────────────────────────────────────
  // PERF: Run all 4 strategies in PARALLEL with Promise.allSettled.
  // Previously sequential (~8-12s total). Now completes in ~3s (wall-clock).
  // ──────────────────────────────────────────────────────────────────────

  // Strategy 1: Registry Uninstall keys (traditional Win32 desktop apps)
  const strategy1 = async () => {
    const result = [];
    try {
      const psScript = `
        $apps = @();
        $regPaths = @(
          'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
          'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
          'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
        );
        foreach ($path in $regPaths) {
          try {
            Get-ItemProperty $path -ErrorAction SilentlyContinue |
              Where-Object { $_.DisplayName -and $_.DisplayName.Trim() -ne '' -and (-not $_.SystemComponent) -and (-not $_.ParentKeyName) } |
              ForEach-Object {
                $apps += [PSCustomObject]@{
                  Name = $_.DisplayName.Trim()
                  Version = if ($_.DisplayVersion) { $_.DisplayVersion } else { '' }
                  Publisher = if ($_.Publisher) { $_.Publisher } else { '' }
                  Path = if ($_.InstallLocation) { $_.InstallLocation } else { '' }
                }
              }
          } catch {}
        }
        $apps | Sort-Object Name -Unique | ConvertTo-Json -Compress
      `;
      const stdout = await runPS(psScript);
      const parsed = JSON.parse(stdout || '[]');
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const p of list) {
        if (p && p.Name && !isSystemComponent(p.Name)) {
          result.push({ name: p.Name, version: p.Version || null, publisher: p.Publisher || null, path: p.Path || null });
        }
      }
    } catch (e) {
      logToFile('_winGetInstalledApps registry query failed: ' + String(e));
      // Fallback: Get-CimInstance (Windows 11 24H2+ where wmic is removed)
      try {
        const stdout = await runPS(
          'Get-CimInstance Win32_Product | Select-Object Name,Version | ConvertTo-Csv -NoTypeInformation',
          45000
        );
        for (const line of stdout.split('\n').slice(1)) {
          const match = line.match(/"([^"]*?)","([^"]*?)"/);
          if (match && match[1] && match[1].trim() && !isSystemComponent(match[1])) {
            result.push({ name: match[1].trim(), version: match[2]?.trim() || null });
          }
        }
      } catch (e2) {
        // Final fallback: legacy wmic
        try {
          const wmicResult = await new Promise((resolve, reject) => {
            execFile('wmic', ['product', 'get', 'Name,Version', '/format:csv'],
              { timeout: 30000, maxBuffer: 5 * 1024 * 1024, windowsHide: true },
              (err, stdout2) => err ? reject(err) : resolve(stdout2)
            );
          });
          for (const line of wmicResult.split('\n')) {
            const parts = line.split(',');
            if (parts.length >= 3 && parts[1] && parts[1].trim() && !isSystemComponent(parts[1])) {
              result.push({ name: parts[1].trim(), version: parts[2]?.trim() || null });
            }
          }
        } catch (e3) {
          logToFile('_winGetInstalledApps all registry fallbacks failed: ' + String(e3));
        }
      }
    }
    return result;
  };

  // Strategy 2: UWP / Microsoft Store apps via Get-AppxPackage
  const strategy2 = async () => {
    const result = [];
    try {
      const uwpScript = `
        $sysPatterns = @(
          '^Microsoft\\.NET', '^Microsoft\\.VCLibs', '^Microsoft\\.UI\\.',
          '^Microsoft\\.Services', '^Microsoft\\.DirectX',
          '^Microsoft\\.WindowsAppRuntime', '^Microsoft\\.WindowsAppClient',
          '^Microsoft\\.WinJS', '^Microsoft\\.Advertising',
          '^Microsoft\\.DesktopAppInstaller', '^Microsoft\\.StorePurchaseApp',
          '^Microsoft\\.WindowsStore$',
          '^Microsoft\\.Windows\\.(?!Calculator|Photos|ScreenSketch|Notepad$)',
          '^Microsoft\\.Xbox', '^Microsoft\\.Gaming',
          '^Microsoft\\.549981C3F5F10', '^Microsoft\\.Copilot',
          '^Microsoft\\.WidgetsPlatformRuntime', '^Microsoft\\.MicrosoftEdge\\.Stable$',
          '^Microsoft\\.HEIFImageExtension', '^Microsoft\\.WebMediaExtensions',
          '^Microsoft\\.WebpImageExtension', '^Microsoft\\.VP9VideoExtensions',
          '^Microsoft\\.AV1VideoExtension', '^Microsoft\\.RawImageExtension',
          '^Microsoft\\.HEVCVideoExtension', '^Microsoft\\.MPEG2VideoExtension',
          '^MicrosoftWindows\\.Client', '^MicrosoftWindows\\.CrossDevice',
          '^Microsoft\\.ScreenSketch$', '^Microsoft\\.MicrosoftStickyNotes',
          '^Microsoft\\.People$', '^Microsoft\\.WindowsMaps',
          '^Microsoft\\.WindowsFeedback', '^Microsoft\\.GetHelp',
          '^Microsoft\\.Getstarted', '^Microsoft\\.WindowsAlarms$',
          '^Microsoft\\.BingWeather', '^Microsoft\\.BingNews',
          '^Microsoft\\.MicrosoftSolitaire',
          '^Microsoft\\.MixedReality', '^Microsoft\\.Print3D',
          '^Microsoft\\.Microsoft3DViewer', '^Microsoft\\.MSPaint',
          '^Microsoft\\.WindowsSoundRecorder', '^Microsoft\\.WindowsCamera',
          '^Microsoft\\.YourPhone', '^Microsoft\\.WindowsTerminal',
          '^Microsoft\\.SecHealthUI', '^Microsoft\\.QuickAssist',
          '^Windows\\.', '^windows\\.', '^InputApp',
          '^DolbyLaboratories', '^Qualcomm', '^RealTek', '^Intel\\.',
          '^AppUp\\.', '^NVIDIACorp', '^AD2F1837'
        );
        $combinedPattern = ($sysPatterns -join '|');
        Get-AppxPackage -PackageTypeFilter Main | Where-Object {
          $_.IsFramework -eq $false -and
          $_.SignatureKind -ne 'System' -and
          $_.NonRemovable -ne $true -and
          $_.Name -notmatch $combinedPattern
        } | ForEach-Object {
          $manifest = $null;
          try { $manifest = Get-AppxPackageManifest $_ -ErrorAction SilentlyContinue } catch {}
          $displayName = '';
          if ($manifest) {
            $displayName = $manifest.Package.Properties.DisplayName;
            if ($displayName -match '^ms-resource:') { $displayName = '' }
          }
          if (-not $displayName) {
            $displayName = ($_.Name -replace '^.*\\.', '' -replace '([a-z])([A-Z])', '$1 $2').Trim()
          }
          [PSCustomObject]@{
            Name = $displayName
            Version = $_.Version
            Publisher = ($_.PublisherId -replace 'CN=', '')
            Path = $_.InstallLocation
          }
        } | Where-Object { $_.Name -and $_.Name.Trim() -ne '' } | ConvertTo-Json -Compress
      `;
      const uwpResult = await runPS(uwpScript, 20000);
      const uwpParsed = JSON.parse(uwpResult || '[]');
      const uwpList = Array.isArray(uwpParsed) ? uwpParsed : [uwpParsed];
      for (const p of uwpList) {
        if (p && p.Name && !isSystemComponent(p.Name)) {
          result.push({ name: p.Name.trim(), version: p.Version || null, publisher: p.Publisher || null, path: p.Path || null });
        }
      }
      logToFile(`_winGetInstalledApps: found ${uwpList.length} UWP/Store apps`);
    } catch (e) {
      logToFile('_winGetInstalledApps UWP enumeration failed (non-critical): ' + String(e));
    }
    return result;
  };

  // Strategy 3: Start Menu shortcuts scanning
  const strategy3 = async () => {
    const result = [];
    try {
      const startMenuScript = `
        $shortcuts = @();
        $dirs = @(
          [Environment]::GetFolderPath('CommonStartMenu') + '\\Programs',
          [Environment]::GetFolderPath('StartMenu') + '\\Programs'
        );
        $shell = New-Object -ComObject WScript.Shell;
        foreach ($dir in $dirs) {
          if (Test-Path $dir) {
            Get-ChildItem $dir -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {
              try {
                $lnk = $shell.CreateShortcut($_.FullName);
                $target = $lnk.TargetPath;
                if ($target -and $target.EndsWith('.exe')) {
                  $name = [System.IO.Path]::GetFileNameWithoutExtension($_.Name);
                  if ($name -and $name.Trim() -ne '' -and $name -notmatch '^(Uninstall|Setup|Install|Update|Updater|README)') {
                    $shortcuts += [PSCustomObject]@{
                      Name = $name.Trim()
                      Path = $target
                    }
                  }
                }
              } catch {}
            }
          }
        }
        [System.Runtime.Interopservices.Marshal]::ReleaseComObject($shell) | Out-Null;
        $shortcuts | Sort-Object Name -Unique | ConvertTo-Json -Compress
      `;
      const smResult = await runPS(startMenuScript, 15000);
      const smParsed = JSON.parse(smResult || '[]');
      const smList = Array.isArray(smParsed) ? smParsed : [smParsed];
      for (const p of smList) {
        if (p && p.Name && !isSystemComponent(p.Name)) {
          result.push({ name: p.Name.trim(), path: p.Path || null });
        }
      }
      logToFile(`_winGetInstalledApps: found ${smList.length} Start Menu apps`);
    } catch (e) {
      logToFile('_winGetInstalledApps Start Menu scan failed (non-critical): ' + String(e));
    }
    return result;
  };

  // Strategy 4: Program Files scanning for .exe files (catches portable installs)
  const strategy4 = async () => {
    const result = [];
    try {
      const pfScript = [
        '$exes = @();',
        '$dirs = @($env:ProgramFiles);',
        'if ($env:ProgramW6432) { $dirs += $env:ProgramW6432 }',
        '$x86 = [Environment]::GetFolderPath("ProgramFilesX86");',
        'if ($x86) { $dirs += $x86 }',
        'foreach ($dir in ($dirs | Select-Object -Unique)) {',
        '  if (-not (Test-Path $dir)) { continue }',
        '  Get-ChildItem $dir -Directory -ErrorAction SilentlyContinue | ForEach-Object {',
        '    $folderName = $_.Name;',
        '    $mainExe = Get-ChildItem $_.FullName -Filter "*.exe" -ErrorAction SilentlyContinue | Select-Object -First 1;',
        '    if ($mainExe -and $folderName -notmatch "^(Common Files|WindowsApps|Windows|Microsoft|dotnet|Reference|PackageManagement)") {',
        '      $exes += [PSCustomObject]@{ Name = $folderName; Path = $mainExe.FullName }',
        '    }',
        '  }',
        '}',
        '$exes | Sort-Object Name -Unique | ConvertTo-Json -Compress'
      ].join('\n');
      const pfResult = await runPS(pfScript, 15000);
      const pfParsed = JSON.parse(pfResult || '[]');
      const pfList = Array.isArray(pfParsed) ? pfParsed : [pfParsed];
      for (const p of pfList) {
        if (p && p.Name && !isSystemComponent(p.Name)) {
          result.push({ name: p.Name.trim(), path: p.Path || null });
        }
      }
      logToFile(`_winGetInstalledApps: found ${pfList.length} Program Files apps`);
    } catch (e) {
      logToFile('_winGetInstalledApps Program Files scan failed (non-critical): ' + String(e));
    }
    return result;
  };

  // Run all strategies in parallel — cuts wall-clock from ~12s to ~3s
  const results = await Promise.allSettled([strategy1(), strategy2(), strategy3(), strategy4()]);
  for (const r of results) {
    if (r.status === 'fulfilled' && Array.isArray(r.value)) {
      apps.push(...r.value);
    }
  }

  logToFile(`_winGetInstalledApps: total raw apps found: ${apps.length}`);
  return apps;
}

// Linux: query installed packages via dpkg, rpm, snap, flatpak
async function _linuxGetInstalledApps() {
  const { exec } = require('child_process');
  const apps = [];
  // Helper to run a command and return stdout
  const runCmd = (cmd) => new Promise((resolve) => {
    exec(cmd, { timeout: 10000, maxBuffer: 5 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? '' : stdout);
    });
  });

  // Check .desktop files for GUI applications
  try {
    const result = await runCmd('find /usr/share/applications /usr/local/share/applications ~/.local/share/applications -maxdepth 1 -name "*.desktop" -exec grep -l "Type=Application" {} \\; 2>/dev/null');
    for (const filepath of result.split('\n').filter(Boolean)) {
      try {
        const content = await runCmd(`grep "^Name=" "${filepath}" | head -1`);
        const name = (content || '').replace(/^Name=/, '').trim();
        if (name && !name.toLowerCase().includes('settings') && !name.toLowerCase().includes('system')) {
          apps.push({ name, path: filepath });
        }
      } catch (e) {}
    }
  } catch (e) {}

  // Flatpak apps
  try {
    const result = await runCmd('flatpak list --app --columns=name 2>/dev/null');
    for (const line of result.split('\n').filter(Boolean)) {
      const name = line.trim();
      if (name && name !== 'Name') apps.push({ name });
    }
  } catch (e) {}

  // Snap apps
  try {
    const result = await runCmd('snap list 2>/dev/null');
    for (const line of result.split('\n').slice(1).filter(Boolean)) {
      const name = line.split(/\s+/)[0];
      if (name && name !== 'Name' && !['core', 'core18', 'core20', 'core22', 'snapd', 'bare', 'gnome-'].some(s => name.startsWith(s))) {
        apps.push({ name });
      }
    }
  } catch (e) {}

  return apps;
}

async function getDeviceStatus(opts = {}) {
  const { includeInstalledApps = true } = opts;
  try {
    const system = getSystemInformation();
    if (!system) return {};
    const [cpu, mem, disk, processes] = await Promise.all([
      system.currentLoad(),
      system.mem(),
      system.fsSize(),
      system.processes()
    ]);

    const totalDisk = disk.reduce((acc, d) => acc + d.size, 0);
    const usedDisk = disk.reduce((acc, d) => acc + d.used, 0);

    const diskPercent = totalDisk > 0 ? Math.round((usedDisk / totalDisk) * 100) : 0;

    // Build a lightweight top-N process snapshot for UI and backend storage.
    const procList = Array.isArray(processes && processes.list) ? processes.list : [];
    const normalizeCpu = (p) => (typeof p.pcpu === 'number' ? p.pcpu : (typeof p.cpu === 'number' ? p.cpu : 0));
    const normalizeMem = (p) => (typeof p.pmem === 'number' ? p.pmem : (typeof p.mem === 'number' ? p.mem : 0));
    const TOP_N = 12;
    const topProcesses = procList
      .slice() // copy
      .sort((a, b) => {
        const ca = normalizeCpu(a), cb = normalizeCpu(b);
        if (cb !== ca) return cb - ca;
        return normalizeMem(b) - normalizeMem(a);
      })
      .slice(0, TOP_N)
      .map(p => ({ pid: p.pid, name: p.name || p.command || p.processName || '', cpu: Math.round((normalizeCpu(p) || 0) * 100) / 100, mem: Math.round((normalizeMem(p) || 0) * 100) / 100 }));

    // Provide actual installed applications only on full reports (or when explicitly requested).
    // On diff reports we skip the expensive enumeration entirely to save ~4 PowerShell spawns.
    let installedApplications;
    if (includeInstalledApps) {
      try {
        const realApps = await getInstalledApplications();
        if (realApps && realApps.length > 0) {
          installedApplications = realApps.slice(0, 200).map(a => ({
            name: a.name,
            version: a.version || null,
            publisher: a.publisher || null,
            path: a.path || null
          }));
        } else {
          // Fallback: derive from running process names (legacy behavior)
          installedApplications = Array.from(new Set(topProcesses.map(p => p.name).filter(Boolean))).slice(0, TOP_N).map(n => ({ name: n }));
        }
    } catch (e) {
      installedApplications = Array.from(new Set(topProcesses.map(p => p.name).filter(Boolean))).slice(0, TOP_N).map(n => ({ name: n }));
    }
    } // end includeInstalledApps

    return {
      cpu: Math.round(cpu.currentLoad),
      memory: Math.round((mem.used / mem.total) * 100),
      disk: diskPercent,
      diskUsage: diskPercent,
      // `processes` contains a short list so payloads stay small but useful for UI
      processes: topProcesses,
      // keep the existing aggregate count for lightweight diffs
      processesCount: processes && typeof processes.all === 'number' ? processes.all : (procList.length || 0),
      // useful for backend that expects `installedApplications` (omitted on diff reports)
      ...(installedApplications ? { installedApplications } : {}),
      uptime: os.uptime(),
      // Reuse cached foreground data from the 8s foreground poller instead of
      // spawning new PowerShell processes here (major perf optimization)
      foregroundApp: _lastForegroundApp || null,
      foregroundWindowTitle: _cachedForegroundTitle || null,
    };
  } catch (error) {
    console.error('Error getting device status:', error);
    return {};
  }
}

function startMonitoring() {
  if (isMonitoring) return;
  if (isUnauthorized) {
    logToFile('startMonitoring skipped: agent is unauthorized');
    return;
  }
  
  isMonitoring = true;
  console.log('📊 Starting system monitoring...');
  
  // Capture initial thumbnail quickly (short delay) to populate UI thumbnails
  setTimeout(() => {
    takeScreenshot({ type: 'thumbnail' }).catch(err => 
      console.log('Initial thumbnail capture failed:', err && err.message ? err.message : err)
    );
  }, 1000); // Wait 1 second after connection

  // Start periodic thumbnail capture (interval configurable via server)
  // PERF: Only capture thumbnails when an admin is actively viewing the dashboard.
  // When no admin SSE subscriber is connected, skip the capture to save 10-15% CPU
  // across 100+ devices. Use a longer interval (10s) as baseline; server can override.
  const thumbnailIntervalMs = (agentConfig && (agentConfig.thumbnailInterval || agentConfig.screenshotInterval)) || 10000;
  let _thumbnailSkipCount = 0;
  thumbnailInterval = setInterval(async () => {
    try {
      // Smart thumbnail: skip every other capture if no screen viewing session is active
      // This halves CPU usage when no admin is watching individual devices
      const hasActiveViewer = !!(screenViewingWs && screenViewingWs.readyState === 1);
      if (!hasActiveViewer) {
        _thumbnailSkipCount++;
        // When no viewer: only send every 3rd tick (30s effective) to keep dashboard alive
        if (_thumbnailSkipCount % 3 !== 0) return;
      } else {
        _thumbnailSkipCount = 0;
      }
      await takeScreenshot({ type: 'thumbnail' });
    } catch (error) {
      logToFile('Periodic thumbnail capture failed: ' + error.message);
    }
  }, thumbnailIntervalMs);
  
  const monitoringIntervalMs = (agentConfig && (agentConfig.metricsInterval || agentConfig.screenshotInterval || agentConfig.reportInterval)) || 30000;
  const fullReportEvery = (agentConfig && agentConfig.fullReportEvery) || 6; // send a full status at least every N reports
  monitoringInterval = setInterval(async () => {
    try {
      // Determine early if this will be a full report so we can skip expensive
      // installed-apps enumeration on diff-only cycles (saves ~4 PowerShell spawns)
      const willBeFullReport = ((reportCounter || 0) + 1) % fullReportEvery === 0 || (reportCounter || 0) === 0;
      const status = await getDeviceStatus({ includeInstalledApps: willBeFullReport });
      const client = getCachedAxiosClient();
      // attach device token if available for auth-protected endpoints
  const token = deviceToken || await getToken();
      if (token) client.defaults.headers['x-device-token'] = token;
      // Compute shallow diff vs lastStatus to reduce payloads
      try {
        reportCounter = (reportCounter || 0) + 1;
        const changes = {};
        const keysToCompare = ['cpu','memory','disk','diskUsage','processesCount','uptime','currentUser','foregroundApp','foregroundWindowTitle'];
        for (const k of keysToCompare) {
          const a = lastStatus && typeof lastStatus[k] !== 'undefined' ? lastStatus[k] : undefined;
          const b = typeof status[k] !== 'undefined' ? status[k] : undefined;
          if (Array.isArray(a) || Array.isArray(b)) {
            if (JSON.stringify(a) !== JSON.stringify(b)) changes[k] = b;
          } else if (a !== b) {
            changes[k] = b;
          }
        }

        // also include lightweight process list length change
        if ((!('processes' in lastStatus) && status.processes && status.processes.length) ||
            (lastStatus.processes && status.processes && lastStatus.processes.length !== status.processes.length)) {
          changes.processes = { count: status.processes ? status.processes.length : 0 };
        }

        // Decide whether to send diff or full status
        // First report (reportCounter===1) is always full so installed apps reach the server immediately
        const sendFull = (reportCounter % fullReportEvery) === 0 || reportCounter === 1;
        if (Object.keys(changes).length === 0 && !sendFull) {
          // No meaningful changes and not time for a full report: skip network call
        } else {
          const payload = sendFull ? status : { diff: true, changes, timestamp: Date.now() };
          await client.post(`/api/devices/${deviceId}/status`, payload);
          if (sendFull) reportCounter = 0; // reset after full report
          // Update lastStatus only when we actually sent something
          lastStatus = Object.assign({}, lastStatus, status);
        }
      } catch (e) {
        // Best-effort: if diffing fails, fall back to full send
        try { await client.post(`/api/devices/${deviceId}/status`, status); lastStatus = status; } catch(_) {}
      }
      
      // Update UI
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('status-update', status);
      }

      // Report foreground app change as an activity event
      try {
        if (status.foregroundApp && status.foregroundApp !== _lastForegroundApp) {
          const now = Date.now();
          // Report app change (throttle to once per 2 seconds minimum for more responsive tracking)
          if (now - _lastForegroundReportedAt > 2000) {
            _lastForegroundApp = status.foregroundApp;
            _lastForegroundReportedAt = now;
            reportActivityEvent('foreground', {
              app: status.foregroundApp,
              foregroundApp: status.foregroundApp,
              name: status.foregroundApp,
              timestamp: new Date().toISOString()
            }).catch(() => {});
          }
        }
        // Track browser URL/website changes when a browser is in the foreground
        if (status.foregroundApp) {
          _trackBrowserActivity(status.foregroundApp).catch(() => {});
        }
      } catch (e) { /* best-effort */ }

      // Dynamic capture FPS throttling based on CPU
      try {
        const cpu = typeof status.cpu === 'number' ? status.cpu : 0;
        const HIGH_CPU = store.get('throttleCpuHigh', 85); // percent
        const LOW_CPU = store.get('throttleCpuLow', 60); // percent
        const THROTTLE_FPS = store.get('throttleFps', 5); // fps when throttled
        const NORMAL_FPS = store.get('normalFps', 15);

        if (cpu >= HIGH_CPU && !captureThrottleState.throttled) {
          captureThrottleState.throttled = true;
          captureThrottleState.currentFps = THROTTLE_FPS;
          captureThrottleState.lastChangedAt = Date.now();
          try {
            if (broadcastWindow && !broadcastWindow.isDestroyed()) {
              broadcastWindow.webContents.send('set-capture-fps', { fps: THROTTLE_FPS, reason: 'cpu_high', cpu });
              try { adjustScreenViewingIntervalForFps(THROTTLE_FPS); } catch (e) { logToFile('adjustScreenViewingIntervalForFps failed: ' + String(e)); }
              logToFile(`Requested capture FPS throttle -> ${THROTTLE_FPS}fps due to high CPU (${cpu}%)`);
            }
          } catch (e) { logToFile('Failed to send set-capture-fps to broadcastWindow: ' + String(e)); }
        } else if (cpu <= LOW_CPU && captureThrottleState.throttled) {
          captureThrottleState.throttled = false;
          captureThrottleState.currentFps = NORMAL_FPS;
          captureThrottleState.lastChangedAt = Date.now();
          try {
            if (broadcastWindow && !broadcastWindow.isDestroyed()) {
              broadcastWindow.webContents.send('set-capture-fps', { fps: NORMAL_FPS, reason: 'cpu_normalized', cpu });
              try { adjustScreenViewingIntervalForFps(NORMAL_FPS); } catch (e) { logToFile('adjustScreenViewingIntervalForFps failed: ' + String(e)); }
              logToFile(`Requested capture FPS restore -> ${NORMAL_FPS}fps (cpu ${cpu}%)`);
            }
          } catch (e) { logToFile('Failed to send set-capture-fps restore: ' + String(e)); }
        }
      } catch (e) { /* best-effort throttling; do not affect monitoring loop */ }
      
    } catch (error) {
      console.error('Error sending status:', error.message);
      logToFile(`Status send error: ${error.message}`);
    }
  }, CONFIG.reportInterval);

  // ── USB Device Monitoring (check every 30s — USB events are rare) ──
  try {
    _checkUsbChanges().catch(() => {}); // Initial scan
    _usbMonitorInterval = setInterval(() => {
      _checkUsbChanges().catch(() => {});
    }, 30000);
    logToFile('🔌 USB monitoring started (30s interval)');
  } catch (e) { logToFile('USB monitoring init failed: ' + String(e)); }

  // ── Network Change Monitoring (check every 30s — network changes rarely) ──
  try {
    _checkNetworkChanges(); // Initial baseline
    _networkMonitorInterval = setInterval(() => {
      _checkNetworkChanges();
    }, 30000);
    logToFile('🌐 Network change monitoring started (30s interval)');
  } catch (e) { logToFile('Network monitoring init failed: ' + String(e)); }

  // ── Process Start/Stop Tracking (check every 60s — reduced from 30s to save CPU) ──
  try {
    _checkProcessChanges().catch(() => {}); // Initial baseline
    _processMonitorInterval = setInterval(() => {
      _checkProcessChanges().catch(() => {});
    }, 60000);
    logToFile('📦 Process tracking started (60s interval)');
  } catch (e) { logToFile('Process tracking init failed: ' + String(e)); }

  // ── Real-time Foreground App Tracking (check every 10s) ──
  // Detects foreground app changes independently of the main 30s monitoring loop
  // and immediately reports them so the dashboard DeviceCard updates in real-time.
  // Also tracks browser URL/tab changes for website activity logging.
  // Combined with 8s cache TTL, this means at most 1 PS call per 10s cycle.
  try {
    _foregroundPollInterval = setInterval(async () => {
      try {
        const currentApp = await _getForegroundApp();
        // Always update the cached title so getDeviceStatus() can reuse it
        const currentTitle = await _getForegroundWindowTitle();
        _cachedForegroundTitle = currentTitle;
        if (currentApp && currentApp !== _lastForegroundApp) {
          const now = Date.now();
          // Respect the 3s throttle to avoid flooding
          if (now - _lastForegroundReportedAt > 3000) {
            _lastForegroundApp = currentApp;
            _lastForegroundReportedAt = now;

            // Send via WebSocket if screen viewing WS is connected (fastest path)
            if (screenViewingWs && screenViewingWs.readyState === 1) {
              try {
                screenViewingWs.send(JSON.stringify({
                  type: 'active_window',
                  app: currentApp,
                  title: currentTitle || '',
                  timestamp: new Date().toISOString()
                }));
              } catch (e) { /* best-effort */ }
            }

            // Always report as activity event via HTTP (backend will update device.activeWindow)
            reportActivityEvent('foreground', {
              app: currentApp,
              foregroundApp: currentApp,
              name: currentApp,
              title: currentTitle || '',
              timestamp: new Date().toISOString()
            }).catch(() => {});
          }
        }

        // Track browser URL/tab changes even when the same browser stays in foreground
        // (user may navigate to different websites without switching apps)
        if (currentApp) {
          _trackBrowserActivity(currentApp).catch(() => {});
        }
      } catch (e) { /* best-effort: don't let foreground polling crash agent */ }
    }, 15000);
    logToFile('🖥️ Foreground app tracking started (15s interval)');
  } catch (e) { logToFile('Foreground app tracking init failed: ' + String(e)); }
}

function stopMonitoring() {
  if (monitoringInterval) {
    clearInterval(monitoringInterval);
    monitoringInterval = null;
  }
  if (thumbnailInterval) {
    clearInterval(thumbnailInterval);
    thumbnailInterval = null;
  }
  if (_usbMonitorInterval) {
    clearInterval(_usbMonitorInterval);
    _usbMonitorInterval = null;
  }
  if (_networkMonitorInterval) {
    clearInterval(_networkMonitorInterval);
    _networkMonitorInterval = null;
  }
  if (_processMonitorInterval) {
    clearInterval(_processMonitorInterval);
    _processMonitorInterval = null;
  }
  if (_foregroundPollInterval) {
    clearInterval(_foregroundPollInterval);
    _foregroundPollInterval = null;
  }
  isMonitoring = false;
  stopMemoryCleanup();
  console.log('📊 Monitoring stopped');
}

// ============================================================================ 
// Command Polling
// ============================================================================ 

// Track in-flight commands to prevent duplicate execution when both WS push
// and HTTP polling deliver the same command. Entries auto-expire after 60 seconds.
const _inFlightCommands = new Map(); // cmd._id -> timestamp
function _cleanInFlightCommands() {
  const now = Date.now();
  for (const [id, ts] of _inFlightCommands) {
    if (now - ts > 60_000) _inFlightCommands.delete(id);
  }
}

function startCommandPolling() {
  if (commandPollingInterval) return;
  if (isUnauthorized) {
    logToFile('startCommandPolling skipped: agent is unauthorized');
    return;
  }
  
  console.log('⚡ Starting command polling...');
  
  commandPollingInterval = setInterval(async () => {
    if (!deviceId || !backendUrl) {
      return; // silently skip — no need to log every tick
    }

    // PERF: When an active WebSocket screen-viewing session exists, the server
    // can push commands directly. Reduce HTTP polling to once every 30s as a
    // fallback instead of the default 8s, saving ~75% of poll requests.
    const hasWsPush = !!(screenViewingWs && screenViewingWs.readyState === 1);
    if (hasWsPush && (Date.now() - _lastCommandPollTime) < 30000) {
      return; // WS is active — rely on push, skip this tick
    }
    _lastCommandPollTime = Date.now();
    
    try {
      const client = getCachedAxiosClient();
      // attach device token for authenticated operations
      const token = deviceToken || await getToken();
      if (token) client.defaults.headers['x-device-token'] = token;
      
      const response = await client.get(`/api/devices/${deviceId}/commands`);
      const data = response.data;
      
      // Handle both formats: { commands: [...] } or [...] 
      const commands = data.commands || data;
      // Reset any backoff state on successful poll
      commandBackoffAttempts = 0;
      if (commandBackoffTimer) { clearTimeout(commandBackoffTimer); commandBackoffTimer = null; }
      
      if (commands && commands.length > 0) {
        _cleanInFlightCommands();
        logToFile(`Received ${commands.length} command(s) via HTTP poll`);
        
        for (const cmd of commands) {
          // Skip commands already being processed (e.g., delivered via WS push)
          if (cmd._id && _inFlightCommands.has(String(cmd._id))) {
            console.log(`⏭️ Skipping duplicate command: ${cmd.command} (${cmd._id})`);
            continue;
          }
          if (cmd._id) _inFlightCommands.set(String(cmd._id), Date.now());
          console.log(`🎯 Handling command: ${cmd.command}`, cmd);
          await handleCommand(cmd);
          
          // Mark as completed
          await client.post(`/api/devices/${deviceId}/commands/${cmd._id}/complete`, {
            status: 'completed'
          });
          console.log(`✅ Command ${cmd.command} completed`);
        }
      }
    } catch (error) {
      // Silently fail - backend might be temporarily unavailable
      if (error.response) {
        console.error('❌ Command polling error:', error.response.status, error.response.data);
        try {
          if (error.response.status === 429) {
            // honor Retry-After header when present, otherwise exponential backoff
            commandBackoffAttempts = Math.min(commandBackoffAttempts + 1, 8);
            const retryAfter = error.response.headers && (error.response.headers['retry-after'] || error.response.headers['Retry-After']);
            let waitMs = 60000;
            if (retryAfter) {
              const asInt = parseInt(retryAfter, 10);
              if (!Number.isNaN(asInt)) {
                waitMs = asInt * 1000;
              } else {
                const d = Date.parse(retryAfter);
                if (!Number.isNaN(d)) waitMs = Math.max(1000, d - Date.now());
              }
            } else {
              waitMs = Math.min(5 * 60 * 1000, Math.pow(2, commandBackoffAttempts) * 1000);
            }

            // stop the regular polling interval and schedule a restart
            if (commandPollingInterval) {
              clearInterval(commandPollingInterval);
              commandPollingInterval = null;
            }
            if (commandBackoffTimer) clearTimeout(commandBackoffTimer);
            commandBackoffTimer = setTimeout(() => {
              commandBackoffTimer = null;
              startCommandPolling();
            }, waitMs);
            logToFile(`💤 Command polling backoff due to 429 - pausing for ${waitMs}ms`);
          }
        } catch (e) { /* best-effort */ }
      } else {
        console.error('❌ Command polling error:', error.message);
      }
    }
  }, CONFIG.commandPollInterval);
}

// ============================================================================ 
// Command Handling
// ============================================================================ 

// Executes commands that require access to the user's interactive session
async function handleUserSessionCommand(command) {
  const { command: cmdType, params } = command;
  logToFile(`Executing user session command: ${cmdType}`);

  // If agent signing key is configured, enforce signature verification
  try {
    if (AGENT_SIGNING_KEY) {
      const signature = command._signature || command.signature || null;
      const signedAt = command._signedAt || command.signedAt || null;
      const payloadForVerify = {
        type: command.type,
        id: command.id,
        command: command.command,
        params: command.params,
        createdAt: command.createdAt
      };
      if (!signature || !signedAt) {
        logToFile('❌ Received unsigned command while agent requires signing - rejecting');
        return;
      }
      const ok = verifySignatureForPayload(payloadForVerify, signature, signedAt, AGENT_SIGNING_KEY);
      if (!ok) {
        logToFile('❌ Command signature verification failed - rejecting command');
        return;
      }
      logToFile('✅ Command signature verified');
    }
  } catch (e) {
    logToFile('Error while verifying command signature: ' + (e && e.message ? e.message : String(e)));
    return;
  }

  try {
    switch (cmdType) {
      case 'START_WEBRTC_BROADCAST':
      case 'START_BROADCAST':
        console.log('🎥 START_BROADCAST command received!', params);
        await startBroadcast(params);
        break;
      
      case 'STOP_BROADCAST':
        console.log('🛑 STOP_BROADCAST command received');
        await stopBroadcast();
        break;
      
      case 'start_screen_viewing':
        await startScreenViewing(params);
        break;
      
      case 'stop_screen_viewing':
        await stopScreenViewing();
        break;

      case 'take_screenshot':
        await takeScreenshot(params);
        break;
      
      case 'show_message':
        await showMessage(params);
        break;
      case 'send_message':
        // compatibility: treat 'send_message' same as 'show_message'
        await showMessage(params);
        break;

      case 'lock_screen':
      case 'lock':
        await lockScreen();
        break;

      // Exam mode commands that affect the user session
      case 'block_input':
        blockInput();
        break;
      
      case 'unblock_input':
        unblockInput();
        break;

      case 'request_roll_number':
        // Prompt local student UI to enter roll number and POST to backend
        try {
          await showRollNumberWindow({ prompt: params && params.prompt, deviceId: deviceId });
        } catch (e) {
          logToFile('Failed to show roll number prompt: ' + String(e));
        }
        break;

      default:
        logToFile(`⚠️ Unknown user session command: ${cmdType}`);
    }
  } catch (error) {
    logToFile(`❌ Error executing user session command ${cmdType}: ${error.message}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Practical Mode App Enforcement — MINIMIZE-BASED (no process killing!)
//
// Instead of killing processes (which can accidentally destroy system daemons),
// this approach HIDES banned application windows. The apps stay running in the
// background but their windows are hidden/minimized. When the student tries to
// bring a banned app to the foreground, it gets hidden again within a few
// seconds. This is 100% safe because:
//   • System daemons don't have GUI windows — they're never affected.
//   • No process.kill() or kill -9 is ever called.
//   • Student work is preserved (just hidden, not lost).
//
// macOS:  Uses AppleScript via `osascript` to list visible GUI apps and hide
//         banned ones (`set visible of process "X" to false`).
// Windows: Uses PowerShell to minimize windows of banned processes
//          (ShowWindow SW_MINIMIZE via user32.dll).
// Linux:  Uses `wmctrl` if available to minimize windows.
// ─────────────────────────────────────────────────────────────────────────────
let _practicalWatchdogTimer = null;
// Tracks IFEO-blocked exe names so we can clean up when enforcement stops
let _practicalIFEOExes = [];
const { execFile, exec: execShell } = require('child_process');

// ---- Windows: Minimize ALL non-whitelisted visible windows via Win32 EnumWindows ----
// Uses C# P/Invoke with EnumWindows to enumerate ALL visible top-level windows
// (not just MainWindowHandle). Maps each window to its owning process via
// GetWindowThreadProcessId, then force-minimizes non-whitelisted windows.
// Returns a Promise resolving to an array of process names that were minimized.
// Catches: secondary windows, popups, dialogs, multi-window apps, UWP apps.
function _winMinimizeBatchNonWhitelisted(allowedNames, alwaysVisibleFn) {
  return new Promise((resolve) => {
    const alwaysSafe = [
      'labmonitor', 'electron', 'explorer', 'dwm', 'csrss', 'svchost',
      'winlogon', 'lsass', 'services', 'conhost', 'sihost', 'taskhostw', 'cmd',
      'powershell', 'pwsh', 'ctfmon', 'shellexperiencehost', 'startmenuexperiencehost',
      'runtimebroker', 'applicationframehost', 'textinputhost', 'searchhost',
      'smartscreen', 'securityhealthservice', 'securityhealthsystray', 'msmpeng',
      'fontdrvhost', 'audiodg', 'spoolsv', 'searchindexer', 'dllhost', 'tasklist',
      'taskkill', 'reg', 'netsh', 'net', 'net1', 'sc', 'wmic', 'msiexec', 'rundll32',
      'systemsettings', 'lockapp', 'logonui', 'settingsynchost', 'searchui',
      'widgets', 'backgroundtaskhost', 'compositehost', 'wmiprvse', 'wininit',
      'smss', 'lsaiso', 'msedgewebview2', 'windowsterminal', 'wt',
      'gamebar', 'gamebarpresencewriter', 'gamebarftserver',
      'sgrmbroker', 'searchapp', 'openssh', 'sshd'
    ];
    const allSafe = [...new Set([...allowedNames.map(n => n.toLowerCase().trim()), ...alwaysSafe])];
    const safeListLiteral = allSafe.map(n => "'" + n.replace(/'/g, "''") + "'").join(',');

    // PowerShell script with inline C# using EnumWindows for comprehensive window detection.
    // @'...'@ is a PowerShell single-quoted here-string — no variable expansion, perfect for C#.
    // SW_FORCEMINIMIZE (11) works on non-foreground windows unlike SW_MINIMIZE (6).
    // IsIconic check skips already-minimized windows. WS_EX_TOOLWINDOW filter skips tooltips.
    const ps = [
      "Add-Type @'",
      "using System;",
      "using System.Runtime.InteropServices;",
      "using System.Collections.Generic;",
      "using System.Diagnostics;",
      "public class WinEnf {",
      "    public delegate bool EWP(IntPtr h, IntPtr l);",
      '    [DllImport("user32.dll")] public static extern bool EnumWindows(EWP cb, IntPtr l);',
      '    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);',
      '    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);',
      '    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);',
      '    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);',
      '    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);',
      '    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);',
      "    static Dictionary<uint, string> _c = new Dictionary<uint, string>();",
      "    static string GP(uint pid) {",
      "        if (!_c.ContainsKey(pid)) {",
      "            try { _c[pid] = Process.GetProcessById((int)pid).ProcessName.ToLower(); }",
      '            catch { _c[pid] = ""; }',
      "        }",
      "        return _c[pid];",
      "    }",
      "    public static List<string> Run(HashSet<string> ok) {",
      "        var found = new HashSet<string>();",
      "        EnumWindows((h, l) => {",
      "            try {",
      "                if (!IsWindowVisible(h) || IsIconic(h)) return true;",
      "                if (GetWindowTextLength(h) == 0) return true;",
      "                int ex = GetWindowLong(h, -20);",
      "                if ((ex & 0x80) != 0 && (ex & 0x40000) == 0) return true;",
      "                uint pid; GetWindowThreadProcessId(h, out pid);",
      "                string n = GP(pid);",
      '                if (n == "") return true;',
      "                bool a = ok.Contains(n);",
      '                if (!a) { foreach (var s in ok) { if (n.Contains(s) || (s.Length >= 4 && s.Contains(n))) { a = true; break; } } }',
      "                if (!a) { ShowWindow(h, 11); found.Add(n); }",
      "            } catch {}",
      "            return true;",
      "        }, IntPtr.Zero);",
      "        return new List<string>(found);",
      "    }",
      "}",
      "'@",
      "$ok = New-Object 'System.Collections.Generic.HashSet[string]'",
      "@(" + safeListLiteral + ") | ForEach-Object { $ok.Add($_) | Out-Null }",
      "$r = [WinEnf]::Run($ok)",
      "($r -join ',')"
    ].join('\r\n');

    // Use -EncodedCommand (Base64 of UTF-16LE) to avoid cmd.exe quoting/escaping issues
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    execShell(`powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encoded}`,
      { timeout: 12000, windowsHide: true }, (err, stdout) => {
      if (!err && stdout && stdout.trim()) {
        const minimized = stdout.trim().split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        resolve(minimized);
        return;
      }
      if (!err) { resolve([]); return; }
      // Fallback: simpler Get-Process approach if C# compilation fails (.NET version issue etc.)
      logToFile('\u26a0\ufe0f EnumWindows approach failed \u2014 falling back to Get-Process for batch minimize');
      const regexPattern = '^(' + allSafe.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')$';
      const fallbackPs = [
        "Add-Type 'using System;using System.Runtime.InteropServices;public class MinW{[DllImport(\"user32.dll\")]public static extern bool ShowWindow(IntPtr h,int c);[DllImport(\"user32.dll\")]public static extern bool IsIconic(IntPtr h);}'",
        "$r = @()",
        "Get-Process -EA 0 | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne '' -and $_.ProcessName -notmatch '" + regexPattern.replace(/'/g, "''") + "' } | ForEach-Object {",
        "  if (-not [MinW]::IsIconic($_.MainWindowHandle)) { [MinW]::ShowWindow($_.MainWindowHandle, 11); $r += $_.ProcessName.ToLower() }",
        "}",
        "($r | Select-Object -Unique) -join ','"
      ].join('\r\n');
      const fbEncoded = Buffer.from(fallbackPs, 'utf16le').toString('base64');
      execShell(`powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${fbEncoded}`,
        { timeout: 8000, windowsHide: true }, (err2, stdout2) => {
        const minimized = (stdout2 || '').trim().split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        resolve(minimized);
      });
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Windows IFEO (Image File Execution Options) — prevents blocked EXEs from launching
// Sets a Debugger key that redirects the exe to a non-existent program,
// effectively blocking the application at the OS level before it even starts.
// ─────────────────────────────────────────────────────────────────────────────

// Map of common display names → actual executable names on Windows
const DISPLAY_NAME_TO_EXE = {
  // Browsers
  'chrome': ['chrome.exe'],
  'google chrome': ['chrome.exe'],
  'firefox': ['firefox.exe'],
  'mozilla firefox': ['firefox.exe'],
  'msedge': ['msedge.exe'],
  'microsoft edge': ['msedge.exe'],
  'edge': ['msedge.exe'],
  'opera': ['opera.exe', 'launcher.exe'],
  'brave': ['brave.exe'],
  'brave browser': ['brave.exe'],
  'vivaldi': ['vivaldi.exe'],
  'internet explorer': ['iexplore.exe'],
  'safari': ['safari.exe'],
  'arc': ['arc.exe'],
  // Communication
  'discord': ['discord.exe', 'update.exe'],
  'telegram': ['telegram.exe'],
  'telegram desktop': ['telegram.exe'],
  'whatsapp': ['whatsapp.exe'],
  'slack': ['slack.exe'],
  'microsoft teams': ['teams.exe', 'ms-teams.exe'],
  'teams': ['teams.exe', 'ms-teams.exe'],
  'zoom': ['zoom.exe'],
  'zoom.us': ['zoom.exe'],
  'skype': ['skype.exe'],
  // Media
  'spotify': ['spotify.exe'],
  'vlc': ['vlc.exe'],
  'vlc media player': ['vlc.exe'],
  'itunes': ['itunes.exe'],
  // Editors & IDEs
  'visual studio code': ['code.exe'],
  'vs code': ['code.exe'],
  'vscode': ['code.exe'],
  'code': ['code.exe'],
  'notepad++': ['notepad++.exe'],
  'sublime text': ['sublime_text.exe', 'subl.exe'],
  'atom': ['atom.exe'],
  'intellij idea': ['idea64.exe', 'idea.exe'],
  'pycharm': ['pycharm64.exe', 'pycharm.exe'],
  'webstorm': ['webstorm64.exe', 'webstorm.exe'],
  'android studio': ['studio64.exe', 'studio.exe'],
  // System / Productivity
  'task manager': ['taskmgr.exe'],
  'command prompt': ['cmd.exe'],
  'powershell': ['powershell.exe', 'pwsh.exe'],
  'windows terminal': ['windowsterminal.exe', 'wt.exe'],
  'file explorer': ['explorer.exe'],
  'calculator': ['calculator.exe', 'calc.exe'],
  'paint': ['mspaint.exe'],
  'snipping tool': ['snippingtool.exe', 'screenclippinghost.exe'],
  'notepad': ['notepad.exe'],
  // Office
  'word': ['winword.exe'],
  'microsoft word': ['winword.exe'],
  'excel': ['excel.exe'],
  'microsoft excel': ['excel.exe'],
  'powerpoint': ['powerpnt.exe'],
  'microsoft powerpoint': ['powerpnt.exe'],
  'outlook': ['outlook.exe'],
  'onenote': ['onenote.exe'],
  // Dev tools
  'postman': ['postman.exe'],
  'docker desktop': ['docker.exe'],
  'github desktop': ['githubdesktop.exe'],
  // Gaming
  'steam': ['steam.exe', 'steamwebhelper.exe'],
  'epic games': ['epicgameslauncher.exe', 'epicgames.exe'],
  'epic games launcher': ['epicgameslauncher.exe'],
  'roblox': ['robloxplayerbeta.exe', 'robloxplayerlauncher.exe'],
  'minecraft': ['minecraft.exe', 'javaw.exe'],
  'valorant': ['valorant.exe', 'valorant-win64-shipping.exe'],
  'fortnite': ['fortniteclient-win64-shipping.exe'],
  'league of legends': ['leagueclient.exe', 'league of legends.exe'],
  // Misc
  'obs studio': ['obs64.exe', 'obs.exe'],
  'obs': ['obs64.exe', 'obs.exe'],
  'photos': ['microsoft.photos.exe'],
  // Torrent / File sharing
  'qbittorrent': ['qbittorrent.exe'],
  'utorrent': ['utorrent.exe'],
  'bittorrent': ['bittorrent.exe'],
  'dropbox': ['dropbox.exe'],
  'onedrive': ['onedrive.exe'],
  'google drive': ['googledrivesync.exe', 'googledrivefshost.exe'],
  // Misc productivity
  'notion': ['notion.exe'],
  'obsidian': ['obsidian.exe'],
  'anydesk': ['anydesk.exe'],
  'teamviewer': ['teamviewer.exe'],
  'putty': ['putty.exe'],
  'winscp': ['winscp.exe'],
  'filezilla': ['filezilla.exe'],
  '7-zip': ['7zfm.exe', '7zg.exe', '7z.exe'],
  'winrar': ['winrar.exe'],
  'bluestacks': ['bluestacks.exe', 'hd-player.exe'],
};

/**
 * Resolve a list of app display names into actual Windows .exe filenames.
 * Returns a de-duplicated array of exe names (all lowercase, with .exe suffix).
 */
function _resolveBlockedExeNames(appNames) {
  const exes = new Set();
  for (const name of appNames) {
    const lower = String(name).toLowerCase().trim();
    // If name already looks like an exe, add directly
    if (lower.endsWith('.exe')) {
      exes.add(lower);
      continue;
    }
    // Lookup in display name map
    const mapped = DISPLAY_NAME_TO_EXE[lower];
    if (mapped) {
      for (const e of mapped) exes.add(e.toLowerCase());
    }
    // Also add name.exe as fallback (process name often matches)
    const normalized = lower.replace(/[^a-z0-9_.-]/g, '');
    if (normalized) {
      exes.add(normalized.endsWith('.exe') ? normalized : normalized + '.exe');
    }
  }
  return [...exes];
}

// Critical system executables that must NEVER be IFEO-blocked
// All entries MUST have .exe suffix since _resolveBlockedExeNames always returns .exe names
// IMPORTANT: Includes shell/command tools the agent uses to enforce restrictions.
// Blocking cmd.exe, powershell.exe, reg.exe, netsh.exe, taskkill.exe etc. via IFEO
// would prevent the agent from executing its own enforcement commands (taskkill, netsh, reg).
const IFEO_NEVER_BLOCK = new Set([
  // OS kernel / session infrastructure
  'explorer.exe', 'csrss.exe', 'svchost.exe', 'services.exe',
  'lsass.exe', 'smss.exe', 'winlogon.exe', 'wininit.exe',
  'dwm.exe', 'conhost.exe', 'sihost.exe', 'ctfmon.exe',
  'fontdrvhost.exe', 'audiodg.exe', 'spoolsv.exe',
  'searchindexer.exe', 'searchui.exe', 'runtimebroker.exe',
  'dllhost.exe', 'system.exe', 'registry.exe', 'idle.exe',
  'taskhostw.exe', 'shellexperiencehost.exe', 'textinputhost.exe',
  'applicationframehost.exe', 'startmenuexperiencehost.exe',
  // Our own agent processes
  'labmonitor-agent.exe', 'electron.exe', 'node.exe',
  // Shell / CLI tools the agent depends on — MUST NOT be blocked
  'cmd.exe', 'powershell.exe', 'pwsh.exe',
  'reg.exe', 'netsh.exe', 'taskkill.exe', 'tasklist.exe',
  'net.exe', 'net1.exe', 'sc.exe',
  'wmic.exe', 'ipconfig.exe', 'ping.exe',
  'msiexec.exe', 'rundll32.exe', 'regsvr32.exe',
  // Windows security & defender
  'msmpeng.exe', 'securityhealthservice.exe', 'securityhealthsystray.exe',
  'smartscreen.exe', 'mrt.exe',
  // Windows Update
  'wuauclt.exe', 'tiworker.exe', 'trustedinstaller.exe',
]);

/**
 * Block executables using Windows IFEO (Image File Execution Options).
 * Sets a Debugger key that prevents the exe from launching.
 */
async function _winApplyIFEO(exeNames) {
  const applied = [];
  for (const exe of exeNames) {
    // Safety: never block critical system processes or ourselves
    if (IFEO_NEVER_BLOCK.has(exe.toLowerCase())) {
      logToFile(`⚠️ IFEO: Skipping critical system process ${exe}`);
      continue;
    }
    const regPath = `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\${exe}`;
    try {
      // Save previous debugger value (if any) for restoration
      let prevDebugger = null;
      try {
        prevDebugger = await _shellUtils.readRegistryValue(
          `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\${exe}`,
          'Debugger'
        );
      } catch (_) {}
      // Set debugger to a non-existent path to block execution
      await _shellUtils.executeCommand(`reg add "${regPath}" /v Debugger /t REG_SZ /d "nul" /f`);
      applied.push({ exe, prevDebugger });
    } catch (e) {
      logToFile(`⚠️ IFEO: Could not block ${exe}: ${e.message}`);
    }
  }
  // Persist the previous debugger values alongside exe names
  // so they can be restored when exam mode ends
  try {
    const prevMap = {};
    for (const entry of applied) {
      if (entry.prevDebugger) prevMap[entry.exe] = entry.prevDebugger;
    }
    if (Object.keys(prevMap).length > 0) {
      store.set('exam_ifeo_prev_debuggers', prevMap);
    }
  } catch (_) {}
  return applied;
}

/**
 * Remove IFEO blocks for the given exe names.
 * Only removes keys where the Debugger is set to our sentinel "nul".
 */
async function _winRemoveIFEO(exeNames) {
  for (const exe of exeNames) {
    const regPath = `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\${exe}`;
    try {
      // Check if the Debugger value is our sentinel before removing
      let currentDebugger = null;
      try {
        currentDebugger = await _shellUtils.readRegistryValue(
          `HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\${exe}`,
          'Debugger'
        );
      } catch (_) {}
      
      if (currentDebugger && String(currentDebugger).trim().toLowerCase() === 'nul') {
        // Check if there was a legitimate previous debugger value that should be restored
        const prevMap = store.get('exam_ifeo_prev_debuggers', {});
        const prevValue = prevMap[exe] || prevMap[exe.toLowerCase()];
        if (prevValue && String(prevValue).trim().toLowerCase() !== 'nul') {
          // Restore the original debugger value
          await _shellUtils.executeCommand(`reg add "${regPath}" /v Debugger /t REG_SZ /d "${prevValue}" /f`).catch(() => {});
          logToFile(`✅ IFEO: Restored original Debugger for ${exe}: ${prevValue}`);
        } else {
          // No previous value — delete our block
          await _shellUtils.executeCommand(`reg delete "${regPath}" /v Debugger /f`).catch(() => {});
          // Try to delete the key only if empty (no other values)
          try {
            const keyContents = await _shellUtils.executeCommand(`reg query "${regPath}" 2>nul`).catch(() => '');
            // If the key only has "(Default)" or is empty, delete the whole key
            const lines = (keyContents || '').split(/\r?\n/).filter(l => l.trim() && !l.includes('(Default)') && !l.startsWith('HKLM'));
            if (lines.length === 0) {
              await _shellUtils.executeCommand(`reg delete "${regPath}" /f`).catch(() => {});
            }
          } catch (_) {}
        }
      }
    } catch (_) {}
  }
}

/**
 * Display-name → UWP package name patterns for common apps.
 * Used to disable UWP apps via Get-AppxPackage during exam mode.
 */
const DISPLAY_NAME_TO_UWP = {
  'spotify': 'SpotifyAB.SpotifyMusic',
  'netflix': 'Netflix',
  'disney+': 'Disney',
  'amazon prime video': 'AmazonVideo',
  'whatsapp': 'WhatsApp',
  'telegram': 'Telegram',
  'messenger': 'Facebook.Messenger',
  'instagram': 'Instagram',
  'tiktok': 'TikTok',
  'twitter': 'Twitter',
  'discord': 'Discord',
  'minecraft': 'Microsoft.MinecraftUWP',
  'roblox': 'ROBLOXCORPORATION.ROBLOX',
  'xbox': 'Microsoft.Xbox',
  'calculator': 'Microsoft.WindowsCalculator',
  'photos': 'Microsoft.Windows.Photos',
  'paint': 'Microsoft.Paint',
  'notepad': 'Microsoft.WindowsNotepad',
  'camera': 'Microsoft.WindowsCamera',
};

/**
 * Block UWP/Store apps via PowerShell — sets them as disabled for the current user.
 * Uses Get-AppxPackage + Remove-AppxPackage (per-user remove; can be re-added on cleanup).
 */
async function _winBlockUWPApps(appNames) {
  if (process.platform !== 'win32') return;
  const { execFile } = require('child_process');
  const runPS = (script, timeout = 15000) => new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (err, stdout) => err ? reject(err) : resolve(stdout)
    );
  });
  const blockedUWP = [];
  for (const name of appNames) {
    const lower = String(name).toLowerCase().trim();
    const uwpName = DISPLAY_NAME_TO_UWP[lower];
    if (!uwpName) continue;
    try {
      // Remove UWP package for current user (non-destructive — can be reinstated)
      const script = `Get-AppxPackage -Name "*${uwpName}*" | Remove-AppxPackage -ErrorAction SilentlyContinue 2>$null; Write-Output "done"`;
      await runPS(script, 10000);
      blockedUWP.push(uwpName);
      logToFile(`✅ UWP blocked: ${uwpName} (${name})`);
    } catch (e) {
      logToFile(`⚠️ Failed to block UWP ${uwpName}: ${e.message}`);
    }
  }
  if (blockedUWP.length > 0) {
    store.set('exam_blocked_uwp', blockedUWP);
  }
}

/**
 * Restore UWP apps that were removed during exam mode.
 * Re-registers them from the system store.
 */
async function _winUnblockUWPApps() {
  if (process.platform !== 'win32') return;
  const { execFile } = require('child_process');
  const runPS = (script, timeout = 20000) => new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (err, stdout) => err ? reject(err) : resolve(stdout)
    );
  });
  const blockedUWP = store.get('exam_blocked_uwp', []);
  if (!blockedUWP || blockedUWP.length === 0) return;
  for (const uwpName of blockedUWP) {
    try {
      // Re-register UWP app from system depot
      const script = `
        $pkg = Get-AppxPackage -AllUsers -Name "*${uwpName}*" | Select-Object -First 1;
        if ($pkg) {
          Add-AppxPackage -DisableDevelopmentMode -Register "$($pkg.InstallLocation)\\AppxManifest.xml" -ErrorAction SilentlyContinue 2>$null
        }
      `;
      await runPS(script, 15000);
      logToFile(`✅ UWP restored: ${uwpName}`);
    } catch (e) {
      logToFile(`⚠️ Failed to restore UWP ${uwpName}: ${e.message}`);
    }
  }
  store.delete('exam_blocked_uwp');
}

/**
 * Add Windows Firewall outbound block rules for each blocked exe.
 * Prevents blocked apps from communicating even if they somehow start.
 */
async function _winAddAppFirewallBlocks(exeNames) {
  if (process.platform !== 'win32') return;
  const blocked = [];
  for (const exe of exeNames) {
    // Skip system processes
    if (IFEO_NEVER_BLOCK.has(exe.toLowerCase())) continue;
    const ruleName = `ExamAppBlock_${exe.replace(/\.exe$/i, '')}`;
    try {
      // Find exe path on disk for firewall rule — use where.exe for fast lookup
      let exePath = '';
      try {
        const { execFileSync } = require('child_process');
        const result = execFileSync('where.exe', [exe], { timeout: 3000, windowsHide: true, encoding: 'utf8' }).trim();
        // Take the first result
        const first = result.split(/\r?\n/)[0]?.trim();
        if (first && first.toLowerCase().endsWith('.exe')) exePath = first;
      } catch (_) {}
      
      if (!exePath) {
        // Try common paths
        const fs = require('fs');
        const paths = [
          `C:\\Program Files\\${exe}`, `C:\\Program Files (x86)\\${exe}`,
          `${process.env.LOCALAPPDATA}\\${exe}`, `${process.env.APPDATA}\\${exe}`,
        ];
        for (const p of paths) {
          try { if (fs.existsSync(p)) { exePath = p; break; } } catch (_) {}
        }
      }
      
      if (exePath) {
        await _shellUtils.executeCommand(
          `netsh advfirewall firewall add rule name="${ruleName}" dir=out action=block program="${exePath}" enable=yes`
        );
        blocked.push(ruleName);
      }
    } catch (e) {
      logToFile(`⚠️ Firewall block for ${exe} failed: ${e.message}`);
    }
  }
  if (blocked.length > 0) {
    store.set('exam_app_firewall_rules', blocked);
    logToFile(`✅ Added ${blocked.length} per-app firewall block rules`);
  }
}

/**
 * Remove per-app firewall block rules created during exam mode.
 */
async function _winRemoveAppFirewallBlocks() {
  if (process.platform !== 'win32') return;
  const rules = store.get('exam_app_firewall_rules', []);
  if (!rules || rules.length === 0) return;
  for (const ruleName of rules) {
    try {
      await _shellUtils.executeCommand(`netsh advfirewall firewall delete rule name="${ruleName}"`).catch(() => {});
    } catch (_) {}
  }
  store.delete('exam_app_firewall_rules');
  logToFile(`✅ Removed ${rules.length} per-app firewall block rules`);
}

/**
 * Fast Windows process detection using tasklist (no PowerShell).
 * Returns an array of objects: { name, pid, windowTitle }.
 * Also fetches window titles via a lightweight PowerShell call for better matching.
 */
function _winFastGetRunningProcesses() {
  return new Promise((resolve) => {
    execShell('tasklist /FO CSV /NH /V 2>nul', { timeout: 8000, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) {
        // Fallback to basic tasklist without /V if verbose mode fails
        execShell('tasklist /FO CSV /NH 2>nul', { timeout: 5000, windowsHide: true }, (err2, stdout2) => {
          if (err2 || !stdout2) { resolve([]); return; }
          const procs = new Set();
          for (const line of stdout2.split(/\r?\n/)) {
            const m = line.match(/^"([^"]+)"/);
            if (m) procs.add(m[1].toLowerCase().replace(/\.exe$/i, ''));
          }
          resolve([...procs]);
        });
        return;
      }
      // /V mode returns: "Image Name","PID","Session Name","Session#","Mem Usage","Status","User Name","CPU Time","Window Title"
      const seen = new Map(); // name → { name, windowTitle }
      for (const line of stdout.split(/\r?\n/)) {
        if (!line.startsWith('"')) continue;
        // Parse CSV fields — handle embedded commas in quoted fields
        const fields = [];
        let curr = '', inQuotes = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') { inQuotes = !inQuotes; continue; }
          if (ch === ',' && !inQuotes) { fields.push(curr); curr = ''; continue; }
          curr += ch;
        }
        if (curr) fields.push(curr);
        if (fields.length < 1) continue;
        const procName = fields[0].toLowerCase().replace(/\.exe$/i, '');
        const windowTitle = (fields.length >= 9 ? fields[8] : '').toLowerCase().trim();
        if (!procName) continue;
        // Keep the first occurrence that has a window title, or the first one if none have titles
        const existing = seen.get(procName);
        if (!existing || (windowTitle && windowTitle !== 'n/a' && !existing.windowTitle)) {
          seen.set(procName, {
            name: procName,
            windowTitle: (windowTitle && windowTitle !== 'n/a') ? windowTitle : (existing?.windowTitle || '')
          });
        }
      }
      resolve([...seen.values()]);
    });
  });
}

// Normalize a name for matching
function _normalizeAppName(name) {
  return String(name).toLowerCase().replace(/\.exe$/i, '').replace(/\.app$/i, '').trim();
}

// ---- macOS: get visible GUI app names via AppleScript ----
// Returns array of { original: 'Google Chrome', normalized: 'google chrome' }
function _macGetVisibleApps() {
  return new Promise((resolve) => {
    const script = 'tell application "System Events" to get name of every process whose visible is true and background only is false';
    execFile('osascript', ['-e', script], { timeout: 5000 }, (err, stdout) => {
      if (err) {
        // Fallback: use ps to list GUI apps if Accessibility permission is missing
        execShell('ps -eo comm= | grep -i "\\.app/" | sed "s|.*/||" | sed "s|\\.app$||" | sort -u', { timeout: 5000 }, (err2, stdout2) => {
          if (err2) { resolve([]); return; }
          const apps = stdout2.trim().split('\n').map(s => {
            const original = s.trim();
            return { original, normalized: original.toLowerCase() };
          }).filter(a => a.original);
          resolve(apps);
        });
        return;
      }
      // Output is comma-separated: "Finder, Google Chrome, Terminal, ..."
      const apps = stdout.trim().split(',').map(s => {
        const original = s.trim();
        return { original, normalized: original.toLowerCase() };
      }).filter(a => a.original);
      resolve(apps);
    });
  });
}

// ---- macOS: get ALL running GUI app names (including hidden) via AppleScript ----
// This catches apps that were hidden but are still running
function _macGetAllRunningApps() {
  return new Promise((resolve) => {
    const script = 'tell application "System Events" to get name of every process whose background only is false';
    execFile('osascript', ['-e', script], { timeout: 5000 }, (err, stdout) => {
      if (err) {
        // Fallback: use ps to list GUI apps if AppleScript/Accessibility fails
        logToFile('⚠️ AppleScript app listing failed (Accessibility permission needed?) — falling back to ps');
        execShell('ps -eo comm= | grep -i "\\.app/" | sed "s|.*/||" | sed "s|\\.app$||" | sort -u', { timeout: 5000 }, (err2, stdout2) => {
          if (err2) { resolve([]); return; }
          const apps = stdout2.trim().split('\n').map(s => {
            const original = s.trim();
            return { original, normalized: original.toLowerCase() };
          }).filter(a => a.original);
          resolve(apps);
        });
        return;
      }
      const apps = stdout.trim().split(',').map(s => {
        const original = s.trim();
        return { original, normalized: original.toLowerCase() };
      }).filter(a => a.original);
      resolve(apps);
    });
  });
}

// ---- macOS: FORCE QUIT an app via AppleScript (graceful, then force) ----
function _macQuitApp(appName) {
  return new Promise((resolve) => {
    // Use "quit app" which sends Apple Events quit — doesn't need Accessibility permissions
    // Escape quotes in app name to prevent AppleScript injection
    const safeName = String(appName).replace(/["\\]/g, '');
    const script = `tell application "${safeName}" to quit`;
    execFile('osascript', ['-e', script], { timeout: 3000 }, (err) => {
      if (err) {
        // If graceful quit fails, force kill via pkill
        const safeForShell = safeName.replace(/[^a-zA-Z0-9 _-]/g, '');
        execShell(`pkill -9 -fi "${safeForShell}" 2>/dev/null`, { timeout: 3000 }, () => {
          resolve(true);
        });
      } else {
        resolve(true);
      }
    });
  });
}

// ---- macOS: force kill by process name using pkill ----
function _macForceKillApp(appName) {
  return new Promise((resolve) => {
    const safeName = String(appName).replace(/[^a-zA-Z0-9 _.-]/g, '');
    // pkill -fi does case-insensitive full match
    execShell(`pkill -9 -fi "${safeName}" 2>/dev/null`, { timeout: 3000 }, () => {
      resolve(true);
    });
  });
}

// ---- macOS: hide a specific app (softer alternative — like pressing Cmd+H) ----
function _macHideApp(appName) {
  return new Promise((resolve) => {
    const safeName = String(appName).replace(/["\\]/g, '');
    const script = `tell application "System Events"\n  set visible of process "${safeName}" to false\nend tell`;
    execFile('osascript', ['-e', script], { timeout: 3000 }, (err) => {
      resolve(!err);
    });
  });
}

// ---- Windows: FORCE KILL a process by name via taskkill ----
function _winKillApp(processName) {
  return new Promise((resolve) => {
    const safeName = String(processName).replace(/[^a-zA-Z0-9_.-]/g, '');
    // taskkill requires .exe suffix; add it if missing
    const exeName = safeName.toLowerCase().endsWith('.exe') ? safeName : `${safeName}.exe`;
    // /F = force, /T = tree kill (kill child processes too), /IM = image name
    execShell(`taskkill /F /T /IM "${exeName}" 2>nul`, { timeout: 5000 }, (err) => {
      if (err) {
        // Try without .exe as fallback (some processes listed without it)
        execShell(`taskkill /F /T /IM "${safeName}" 2>nul`, { timeout: 3000 }, () => {
          resolve(true);
        });
      } else {
        resolve(true);
      }
    });
  });
}

// ---- Windows: minimize ALL windows of a process by name ----
// Uses SW_FORCEMINIMIZE (11) which works even on non-foreground windows.
// Checks IsIconic() to skip already-minimized windows for efficiency.
// Uses -EncodedCommand for safe parameter passing on Windows cmd.exe.
function _winMinimizeApp(processName) {
  return new Promise((resolve) => {
    const safeName = String(processName).toLowerCase().replace(/[^a-z0-9_.-]/g, '');
    if (!safeName) { resolve(false); return; }
    const ps = [
      "Add-Type 'using System;using System.Runtime.InteropServices;public class W32{[DllImport(\"user32.dll\")]public static extern bool ShowWindow(IntPtr h,int c);[DllImport(\"user32.dll\")]public static extern bool IsIconic(IntPtr h);}'",
      "Get-Process -EA 0 | Where-Object { $_.ProcessName -match '" + safeName + "' -and $_.MainWindowHandle -ne 0 } | ForEach-Object {",
      "  if (-not [W32]::IsIconic($_.MainWindowHandle)) { [W32]::ShowWindow($_.MainWindowHandle, 11) }",
      "}"
    ].join('\r\n');
    const encoded = Buffer.from(ps, 'utf16le').toString('base64');
    execShell(`powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encoded}`,
      { timeout: 6000, windowsHide: true }, (err) => {
      resolve(!err);
    });
  });
}

// ---- Windows: get list of processes that have a visible window ----
// Returns array of { original: 'chrome|Google Chrome - New Tab', normalized: 'chrome',
//                     processName: 'chrome', windowTitle: 'google chrome - new tab' }
function _winGetVisibleApps() {
  return new Promise((resolve) => {
    const ps = `Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne '' } | ForEach-Object { $_.ProcessName + '|' + $_.MainWindowTitle } | Out-String`;
    execShell(`powershell -NoProfile -Command "${ps}"`, { timeout: 8000 }, (err, stdout) => {
      if (err || !stdout || !stdout.trim()) {
        // Fallback: use tasklist if PowerShell fails (e.g., policy restrictions)
        logToFile('⚠️ PowerShell app listing failed — falling back to tasklist');
        execShell('tasklist /V /FO CSV /NH 2>nul', { timeout: 8000 }, (err2, stdout2) => {
          if (err2 || !stdout2) { resolve([]); return; }
          const apps = [];
          for (const line of stdout2.trim().split(/\r?\n/)) {
            try {
              // CSV format: "process.exe","PID","Session","SessionNum","MemUsage","Status","Username","CPU","WindowTitle"
              const parts = line.match(/"([^"]*)"/g);
              if (!parts || parts.length < 9) continue;
              const proc = parts[0].replace(/"/g, '').replace(/\.exe$/i, '');
              const title = parts[parts.length - 1].replace(/"/g, '');
              if (title && title !== 'N/A' && proc) {
                apps.push({
                  original: `${proc}|${title}`,
                  normalized: proc.toLowerCase(),
                  processName: proc.toLowerCase(),
                  windowTitle: title.toLowerCase()
                });
              }
            } catch (_) {}
          }
          resolve(apps);
        });
        return;
      }
      const apps = stdout.trim().split(/\r?\n/).map(s => {
        const line = s.trim();
        if (!line) return null;
        const pipeIdx = line.indexOf('|');
        const proc = pipeIdx >= 0 ? line.substring(0, pipeIdx).trim() : line;
        const title = pipeIdx >= 0 ? line.substring(pipeIdx + 1).trim() : '';
        return {
          original: line,
          normalized: proc.toLowerCase(),
          processName: proc.toLowerCase(),
          windowTitle: title.toLowerCase()
        };
      }).filter(Boolean);
      resolve(apps);
    });
  });
}

// ---- Windows: get ALL running processes (not just visible windows) ----
function _winGetAllRunningProcesses() {
  return new Promise((resolve) => {
    const ps = `Get-Process | Select-Object -ExpandProperty ProcessName -Unique | Out-String`;
    execShell(`powershell -NoProfile -Command "${ps}"`, { timeout: 8000 }, (err, stdout) => {
      if (err || !stdout || !stdout.trim()) {
        // Fallback: use tasklist if PowerShell fails
        execShell('tasklist /FO CSV /NH 2>nul', { timeout: 8000 }, (err2, stdout2) => {
          if (err2 || !stdout2) { resolve([]); return; }
          const procs = new Set();
          for (const line of stdout2.trim().split(/\r?\n/)) {
            const m = line.match(/^"([^"]+\.exe)"/i);
            if (m) procs.add(m[1].toLowerCase().replace(/\.exe$/i, ''));
          }
          resolve([...procs]);
        });
        return;
      }
      const procs = stdout.trim().split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(Boolean);
      resolve(procs);
    });
  });
}

// ---- Linux: minimize a window by process name (requires wmctrl) ----
function _linuxMinimizeApp(appName) {
  return new Promise((resolve) => {
    // First check if wmctrl is available
    execFile('which', ['wmctrl'], (err) => {
      if (err) { resolve(false); return; } // wmctrl not installed
      const safeAppName = appName.replace(/["'`$\\]/g, '');
      execShell(`wmctrl -l | grep -i "${safeAppName}" | awk '{print $1}' | xargs -I {} wmctrl -i -r {} -b add,hidden 2>/dev/null`, { timeout: 5000 }, (err2) => {
        resolve(!err2);
      });
    });
  });
}

// ---- Linux: kill a process by name ----
function _linuxKillApp(appName) {
  return new Promise((resolve) => {
    const safeName = String(appName).replace(/[^a-zA-Z0-9 _.-]/g, '');
    execShell(`pkill -9 -fi "${safeName}" 2>/dev/null`, { timeout: 3000 }, () => {
      resolve(true);
    });
  });
}

// ---- Linux: get visible windows via wmctrl ----
function _linuxGetVisibleApps() {
  return new Promise((resolve) => {
    execFile('which', ['wmctrl'], (err) => {
      if (err) { resolve([]); return; }
      execShell('wmctrl -l | awk \'{print $NF}\'', { timeout: 5000 }, (err2, stdout) => {
        if (err2) { resolve([]); return; }
        const apps = stdout.trim().split(/\r?\n/).map(s => {
          const original = s.trim();
          return { original, normalized: original.toLowerCase() };
        }).filter(a => a.original);
        resolve(apps);
      });
    });
  });
}


// Common display-name → process-name mapping for reliable matching
// Maps user-facing app names to actual process names on various platforms
const APP_NAME_ALIASES = {
  // Browsers
  'google chrome': ['chrome', 'google chrome'],
  'mozilla firefox': ['firefox'],
  'microsoft edge': ['msedge', 'microsoft edge'],
  'safari': ['safari'],
  'opera': ['opera'],
  'brave': ['brave'],
  'brave browser': ['brave'],
  'internet explorer': ['iexplore'],
  'vivaldi': ['vivaldi'],
  'arc': ['arc'],
  // Editors & IDEs
  'visual studio code': ['code', 'electron'],
  'vs code': ['code'],
  'notepad++': ['notepad++'],
  'sublime text': ['sublime_text', 'subl'],
  'atom': ['atom'],
  'intellij idea': ['idea', 'idea64'],
  'pycharm': ['pycharm', 'pycharm64'],
  'webstorm': ['webstorm'],
  'android studio': ['studio', 'studio64'],
  // System tools
  'file explorer': ['explorer'],
  'task manager': ['taskmgr'],
  'command prompt': ['cmd'],
  'windows terminal': ['windowsterminal', 'wt'],
  'powershell': ['powershell', 'pwsh'],
  'terminal': ['terminal'],
  'iterm': ['iterm2', 'iterm'],
  'activity monitor': ['activity monitor'],
  // Communication
  'discord': ['discord'],
  'telegram': ['telegram'],
  'telegram desktop': ['telegram'],
  'whatsapp': ['whatsapp'],
  'slack': ['slack'],
  'microsoft teams': ['teams', 'ms-teams'],
  'zoom': ['zoom', 'zoom.us'],
  'skype': ['skype'],
  // Media
  'spotify': ['spotify'],
  'vlc media player': ['vlc'],
  'vlc': ['vlc'],
  'itunes': ['itunes'],
  'apple music': ['music'],
  // Gaming
  'steam': ['steam', 'steamwebhelper'],
  'epic games': ['epicgameslauncher'],
  // Productivity
  'obs studio': ['obs64', 'obs'],
  'obs': ['obs64', 'obs'],
  'word': ['winword'],
  'microsoft word': ['winword'],
  'excel': ['excel'],
  'microsoft excel': ['excel'],
  'powerpoint': ['powerpnt'],
  'microsoft powerpoint': ['powerpnt'],
  'outlook': ['outlook'],
  'onenote': ['onenote'],
  'notepad': ['notepad'],
  'paint': ['mspaint'],
  // Dev tools
  'postman': ['postman'],
  'docker desktop': ['docker', 'docker desktop'],
  'github desktop': ['github desktop', 'githubdesktop'],
  // Dev tools (additional for labs)
  'eclipse': ['eclipse', 'javaw'],
  'eclipse ide': ['eclipse', 'javaw'],
  'netbeans': ['netbeans', 'netbeans64'],
  'dev-c++': ['devcpp', 'devcppportable'],
  'codeblocks': ['codeblocks'],
  'code::blocks': ['codeblocks'],
  'jupyter': ['jupyter-notebook', 'jupyter-lab', 'jupyter'],
  'jupyter notebook': ['jupyter-notebook', 'jupyter'],
  'python': ['python', 'python3', 'pythonw'],
  'idle': ['pythonw', 'idle'],
  'node.js': ['node'],
  'node': ['node'],
  'npm': ['npm'],
  'gcc': ['gcc', 'g++', 'cc1', 'collect2'],
  'g++': ['g++', 'gcc'],
  'mingw': ['mingw', 'gcc', 'g++'],
  'java': ['java', 'javaw', 'javac'],
  'mysql workbench': ['mysqlworkbench'],
  'mysql': ['mysql', 'mysqld'],
  'pgadmin': ['pgadmin4'],
  'pgadmin 4': ['pgadmin4'],
  'mongodb compass': ['mongodbcompass'],
  'wireshark': ['wireshark', 'tshark'],
  'cisco packet tracer': ['packettracer'],
  'packet tracer': ['packettracer'],
  'putty': ['putty'],
  'winscp': ['winscp'],
  'filezilla': ['filezilla'],
  'gimp': ['gimp', 'gimp-2.10'],
  'blender': ['blender'],
  'autocad': ['acad', 'autocad'],
  'matlab': ['matlab'],
  // Misc
  'calculator': ['calculator', 'calc'],
  'photos': ['photos', 'microsoft.photos'],
  'snipping tool': ['snippingtool', 'screenclippinghost'],
  // Torrent / File sharing
  'qbittorrent': ['qbittorrent'],
  'utorrent': ['utorrent'],
  'bittorrent': ['bittorrent'],
  'anydesk': ['anydesk'],
  'teamviewer': ['teamviewer'],
};

// Names we should NEVER kill/hide — our own agent + essential OS components
// Uses EXACT match for short names (≤3 chars) and substring match for longer names
const ALWAYS_VISIBLE = [
  // Our agent
  'labmonitor', 'lockstep', 'electron',
  // macOS essentials
  'finder', 'dock', 'systemuiserver', 'talagent', 'loginwindow',
  'windowmanager', 'windowserver', 'spotlight', 'notificationcenter',
  'controlcenter', 'airplayuiagent', 'coreservicesuiagent',
  'universalcontrol', 'textinputmenuagent', 'screencapturekit',
  // Windows essentials — kernel/session
  'explorer', 'desktop window manager', 'dwm', 'csrss', 'winlogon',
  'lsass', 'services', 'svchost', 'conhost', 'sihost', 'taskhostw',
  'shellexperiencehost', 'startmenuexperiencehost', 'searchui',
  'runtimebroker', 'applicationframehost', 'textinputhost',
  // Windows essentials — agent dependencies (shell/CLI)
  'cmd', 'powershell', 'pwsh', 'reg', 'netsh', 'taskkill', 'tasklist',
  'net', 'net1', 'sc', 'wmic', 'ipconfig', 'ping',
  // Windows essentials — UI infrastructure
  'ctfmon', 'fontdrvhost', 'audiodg', 'searchindexer', 'dllhost',
  'wininit', 'smss', 'wmiprvse', 'spoolsv', 'lsaiso',
  'securityhealthservice', 'securityhealthsystray', 'msmpeng',
  'smartscreen', 'searchhost', 'widgets',
  'msiexec', 'rundll32', 'regsvr32', 'trustedinstaller',
  // Linux essentials
  'gnome-shell', 'plasmashell', 'xfce4-panel', 'cinnamon',
  'nautilus', 'dolphin', 'thunar',
];

// Safe matching: for very short names (≤3 chars), require exact match to avoid false positives.
// For longer names, allow substring matching but only in one direction (safe.includes is removed).
function _isAlwaysVisible(appName) {
  for (const safe of ALWAYS_VISIBLE) {
    if (safe.length <= 3) {
      // Exact match for short names like 'cmd', 'reg', 'net', 'dwm', 'sc'
      if (appName === safe) return true;
    } else {
      // Substring match for longer names — only check if appName contains the safe name
      if (appName.includes(safe)) return true;
    }
  }
  return false;
}

function startPracticalEnforcement(params = {}) {
  // Stop any existing enforcement first
  stopPracticalEnforcement();

  const mode = params.mode || 'blocklist';
  // Expand display names to include process-name aliases (all lowercased)
  // Uses BOTH APP_NAME_ALIASES (practical aliases) and DISPLAY_NAME_TO_EXE (exe mappings)
  const expandNames = (names) => {
    const expanded = new Set();
    for (const n of names) {
      const norm = _normalizeAppName(n);
      if (norm) expanded.add(norm);
      const lower = n.toLowerCase().trim();
      if (lower) expanded.add(lower);
      // Check APP_NAME_ALIASES mapping
      const aliasEntry = APP_NAME_ALIASES[norm] || APP_NAME_ALIASES[lower];
      if (aliasEntry) {
        const aliases = Array.isArray(aliasEntry) ? aliasEntry : [aliasEntry];
        for (const a of aliases) expanded.add(a.toLowerCase());
      }
      // Also check DISPLAY_NAME_TO_EXE mapping for exe process names (strip .exe)
      const exeEntry = DISPLAY_NAME_TO_EXE[lower] || DISPLAY_NAME_TO_EXE[norm];
      if (exeEntry) {
        const exes = Array.isArray(exeEntry) ? exeEntry : [exeEntry];
        for (const e of exes) {
          const exeNorm = e.toLowerCase().replace(/\.exe$/i, '').trim();
          if (exeNorm) expanded.add(exeNorm);
        }
      }
    }
    return [...expanded];
  };
  const blockedApps = expandNames(params.blockedApplications || []);
  const allowedApps = expandNames(params.allowedApplications || []);
  const expiresAt = params.expiresAt ? new Date(params.expiresAt).getTime() : null;
  const isMac = process.platform === 'darwin';
  const isWin = process.platform === 'win32';
  const isLinux = process.platform === 'linux';

  if (mode === 'blocklist' && blockedApps.length === 0) {
    logToFile('Practical enforcement: no apps to block, skipping watchdog');
    return;
  }
  if (mode === 'whitelist' && allowedApps.length === 0) {
    logToFile('Practical enforcement: no apps whitelisted, skipping watchdog');
    return;
  }

  // ── Whitelist Mode ── Minimize-first approach: minimize non-whitelisted windows,
  // block new non-whitelisted apps at OS level (Windows IFEO), escalate to kill
  // only if the user keeps un-minimizing the same app > 5 times.
  // ── Blocklist Mode ── Kill blocked apps immediately (existing behavior).
  const isWhitelistMode = mode === 'whitelist';
  const MINIMIZE_ESCALATION_THRESHOLD = 5; // after this many minimize attempts, force-kill

  logToFile(`🔒 Starting practical enforcement: mode=${mode}${isWhitelistMode ? ' (MINIMIZE+BLOCK)' : ' (KILL)'}, ${mode === 'blocklist' ? 'blocked' : 'allowed'}=[${(mode === 'blocklist' ? blockedApps : allowedApps).join(', ')}]`);

  // ── Windows IFEO: block apps from launching at OS level ──
  // Works for BOTH whitelist AND blocklist modes:
  // - Whitelist: block ALL known exes that are NOT on the allowed list
  // - Blocklist: block ONLY the exes that are on the blocked list
  // IFEO (Image File Execution Options) redirects the app's debugger to a non-existent
  // executable, preventing it from even starting. This is the most reliable enforcement.
  if (isWin) {
    (async () => {
      try {
        let exesToBlock = [];

        if (isWhitelistMode) {
          // Whitelist: resolve allowed apps to exe names, block everything else
          const allowedExeSet = new Set();
          for (const name of allowedApps) {
            const exeEntry = DISPLAY_NAME_TO_EXE[name];
            if (exeEntry) {
              for (const e of exeEntry) allowedExeSet.add(e.toLowerCase());
            }
            const exeName = name.replace(/[^a-z0-9_.-]/g, '');
            if (exeName) allowedExeSet.add(exeName.endsWith('.exe') ? exeName : exeName + '.exe');
          }
          const allKnownExes = new Set();
          for (const exes of Object.values(DISPLAY_NAME_TO_EXE)) {
            for (const e of exes) allKnownExes.add(e.toLowerCase());
          }
          exesToBlock = [...allKnownExes].filter(e => !allowedExeSet.has(e));
        } else {
          // Blocklist: resolve blocked app names to exe names and block ONLY those
          const blockedExeSet = new Set();
          for (const name of blockedApps) {
            const exeEntry = DISPLAY_NAME_TO_EXE[name];
            if (exeEntry) {
              for (const e of exeEntry) blockedExeSet.add(e.toLowerCase());
            }
            // Also add name.exe as a possible match
            const exeName = name.replace(/[^a-z0-9_.-]/g, '');
            if (exeName) blockedExeSet.add(exeName.endsWith('.exe') ? exeName : exeName + '.exe');
          }
          exesToBlock = [...blockedExeSet];
        }

        if (exesToBlock.length > 0) {
          logToFile(`🛡️ Applying IFEO blocks for ${exesToBlock.length} ${isWhitelistMode ? 'non-whitelisted' : 'blocked'} executables`);
          const results = await _winApplyIFEO(exesToBlock);
          _practicalIFEOExes = exesToBlock;
          logToFile(`✅ IFEO blocks applied: ${results.length} executables blocked at OS level`);
        }
      } catch (ifeoErr) {
        logToFile(`⚠️ IFEO application failed (enforcement continues via watchdog): ${ifeoErr.message}`);
      }

      // Whitelist initial sweep: immediately minimize all non-whitelisted visible windows
      if (isWhitelistMode) {
        try {
          logToFile('🔽 Initial sweep: minimizing all non-whitelisted windows...');
          await _winMinimizeBatchNonWhitelisted(allowedApps, _isAlwaysVisible);
        } catch (sweepErr) {
          logToFile(`⚠️ Initial minimize sweep failed: ${sweepErr.message}`);
        }
      }

      // Blocklist initial sweep: immediately kill all currently running blocked apps
      if (!isWhitelistMode) {
        try {
          logToFile('🚫 Initial sweep: killing all currently running blocked apps...');
          for (const name of blockedApps) {
            await _winKillApp(name);
          }
        } catch (sweepErr) {
          logToFile(`⚠️ Initial blocklist sweep failed: ${sweepErr.message}`);
        }
      }
    })();
  }

  // macOS whitelist mode: immediately hide non-whitelisted apps on start
  if (isMac && isWhitelistMode) {
    (async () => {
      try {
        const visibleApps = await _macGetAllRunningApps();
        for (const appInfo of visibleApps) {
          const appName = (appInfo.normalized || '').toLowerCase();
          if (!appName || _isAlwaysVisible(appName)) continue;
          const isAllowed = allowedApps.some(a => appName.includes(a) || a.includes(appName));
          if (!isAllowed) {
            await _macHideApp(appInfo.original || appName);
          }
        }
        logToFile('🔽 Initial sweep: hid all non-whitelisted macOS apps');
      } catch (e) {
        logToFile(`⚠️ macOS initial sweep failed: ${e.message}`);
      }
    })();
  }

  // Disable ExamManager's process watchdog to avoid dual-watchdog CPU waste + kill races
  if (global.examManager && global.examManager._watchdogTimer) {
    clearInterval(global.examManager._watchdogTimer);
    global.examManager._watchdogTimer = null;
    logToFile('ℹ️ Disabled ExamManager watchdog (main.js watchdog takes over)');
  }

  // Track which apps we've already notified about (avoid spamming notifications)
  const notifiedApps = new Set();
  // Track enforcement attempts per app to escalate from minimize → kill
  const killAttempts = new Map();
  // Concurrency guard — prevent overlapping iterations if tasklist is slow
  let _watchdogRunning = false;

  // Improved matching: avoid false positives from bidirectional includes()
  // For short names (≤3 chars), require exact match. For longer names, use substring.
  const _matchesAppList = (appName, windowTitle, appList) => {
    return appList.some(b => {
      if (b.length <= 3) {
        // Exact match for short entries like 'vlc', 'cmd', 'obs'
        if (appName === b) return true;
        if (windowTitle && windowTitle === b) return true;
        return false;
      }
      // Substring match — only check if the running process name CONTAINS the blocked/allowed entry
      // (not the reverse, which caused false positives like "edge" matching "wedge")
      if (appName.includes(b)) return true;
      if (windowTitle && windowTitle.includes(b)) return true;
      // Also check if blocked entry contains the full process name (for cases like
      // blocked="google chrome" and process="chrome")
      if (appName.length >= 4 && b.includes(appName)) return true;
      return false;
    });
  };

  _practicalWatchdogTimer = setInterval(async () => {
    // Concurrency guard — skip this tick if the previous one is still running
    if (_watchdogRunning) return;
    _watchdogRunning = true;
    try {
      // Check expiry
      if (expiresAt && Date.now() > expiresAt) {
        logToFile('Practical enforcement: session expired, stopping watchdog');
        stopPracticalEnforcement();
        store.delete('activePracticalSession');
        try { rebuildTrayMenu(); } catch (e) {}
        // Notify student that the session has expired
        try {
          const { Notification } = require('electron');
          if (Notification.isSupported()) {
            new Notification({
              title: 'Practical Session Expired',
              body: 'The practical session time has ended. All applications are now accessible.'
            }).show();
          }
        } catch (e) {}
        return;
      }

      // ── Windows whitelist: comprehensive Win32 EnumWindows pass ──
      // Single efficient call that: (1) enumerates ALL visible top-level windows via
      // EnumWindows, (2) maps each to its owning process, (3) force-minimizes non-whitelisted
      // windows, (4) returns which process names were minimized for escalation tracking.
      // This replaces the slower tasklist + per-process minimize approach.
      if (isWin && isWhitelistMode) {
        try {
          const minimizedProcs = await _winMinimizeBatchNonWhitelisted(allowedApps, _isAlwaysVisible);
          for (const procName of minimizedProcs) {
            if (_isAlwaysVisible(procName)) continue;
            const attempts = (killAttempts.get(procName) || 0) + 1;
            killAttempts.set(procName, attempts);

            if (attempts === 1) {
              logToFile(`\ud83d\udd3d Minimizing non-whitelisted app: ${procName} (whitelist mode)`);
            }

            // Escalate: force kill after repeated un-minimizations
            if (attempts > MINIMIZE_ESCALATION_THRESHOLD) {
              logToFile(`\ud83d\udeab Force-killing persistent non-whitelisted app: ${procName} (un-minimized ${attempts} times)`);
              await _winKillApp(procName);
            }

            // Notify student once per app
            if (!notifiedApps.has(procName)) {
              notifiedApps.add(procName);
              try {
                const { Notification } = require('electron');
                if (Notification.isSupported()) {
                  new Notification({
                    title: 'Application Not Allowed',
                    body: `"${procName}" is not allowed during this practical session and has been minimized.`,
                    silent: false
                  }).show();
                }
              } catch (e) {}
            }
          }
        } catch (batchErr) {
          logToFile(`Batch minimize error: ${batchErr.message}`);
        }
        return; // Batch handled everything for Windows whitelist — skip per-process loop
      }

      // Get list of ALL running GUI applications (not just visible — catch hidden ones too)
      let runningApps = [];
      if (isMac) {
        // Get all running GUI apps (visible + hidden) to catch apps that were hidden but are still running
        runningApps = await _macGetAllRunningApps();
      } else if (isWin) {
        // Use enhanced tasklist with window titles for better matching
        const allProcs = await _winFastGetRunningProcesses();
        for (const proc of allProcs) {
          // allProcs may be strings (fallback) or objects { name, windowTitle }
          if (typeof proc === 'string') {
            runningApps.push({ original: proc, normalized: proc, processName: proc, windowTitle: '' });
          } else {
            runningApps.push({
              original: proc.name,
              normalized: proc.name,
              processName: proc.name,
              windowTitle: proc.windowTitle || ''
            });
          }
        }
      } else if (isLinux) {
        runningApps = await _linuxGetVisibleApps();
        if (runningApps.length === 0) { _watchdogRunning = false; return; } // wmctrl not installed or no windows
      }

      for (const appInfo of runningApps) {
        // appInfo is { original, normalized, processName?, windowTitle? }
        const appName = appInfo.normalized || '';
        const originalName = appInfo.original || '';
        const windowTitle = (appInfo.windowTitle || '').toLowerCase();
        if (!appName) continue;

        // Never touch our own agent or essential OS components
        if (_isAlwaysVisible(appName)) continue;
        if (windowTitle && _isAlwaysVisible(windowTitle)) continue;

        let shouldEnforce = false;

        if (mode === 'blocklist') {
          // Blocklist: enforce on apps that match the blocked list
          shouldEnforce = _matchesAppList(appName, windowTitle, blockedApps);
        } else {
          // Whitelist: enforce on anything NOT on the allowed list
          const isAllowed = _matchesAppList(appName, windowTitle, allowedApps);
          shouldEnforce = !isAllowed;
        }

        if (shouldEnforce) {
          const attempts = (killAttempts.get(appName) || 0) + 1;
          killAttempts.set(appName, attempts);

          if (isWhitelistMode) {
            // ── WHITELIST MODE: Minimize first, kill only after repeated violations ──
            if (attempts <= MINIMIZE_ESCALATION_THRESHOLD) {
              // Minimize the window (don't kill the process)
              if (isMac) {
                await _macHideApp(originalName);
              } else if (isWin) {
                const procName = appInfo.processName || appName;
                await _winMinimizeApp(procName);
              } else if (isLinux) {
                await _linuxMinimizeApp(appName);
              }
              if (attempts === 1) {
                logToFile(`🔽 Minimizing non-whitelisted app: ${originalName} (whitelist mode)`);
              }
            } else {
              // App keeps getting un-minimized — escalate to force kill
              logToFile(`🚫 Force-killing persistent non-whitelisted app: ${originalName} (un-minimized ${attempts} times)`);
              if (isMac) {
                await _macForceKillApp(originalName);
              } else if (isWin) {
                const procName = appInfo.processName || appName;
                await _winKillApp(procName);
              } else if (isLinux) {
                await _linuxKillApp(appName);
              }
            }

            // Show notification once per app
            if (!notifiedApps.has(appName)) {
              notifiedApps.add(appName);
              try {
                const { Notification } = require('electron');
                if (Notification.isSupported()) {
                  new Notification({
                    title: 'Application Not Allowed',
                    body: `"${originalName}" is not allowed during this practical session and has been minimized.`,
                    silent: false
                  }).show();
                }
              } catch (e) {}
            }
          } else {
            // ── BLOCKLIST MODE: Kill immediately (existing behavior) ──
            logToFile(`🚫 Killing blocked app: ${originalName} (attempt #${attempts})`);
            if (isMac) {
              if (attempts <= 2) {
                await _macQuitApp(originalName);
              } else {
                await _macForceKillApp(originalName);
              }
            } else if (isWin) {
              const procName = appInfo.processName || appName;
              await _winKillApp(procName);
            } else if (isLinux) {
              if (attempts <= 2) {
                await _linuxMinimizeApp(appName);
              } else {
                await _linuxKillApp(appName);
              }
            }

            // Show notification once per app
            if (!notifiedApps.has(appName)) {
              notifiedApps.add(appName);
              try {
                const { Notification } = require('electron');
                if (Notification.isSupported()) {
                  new Notification({
                    title: 'Application Blocked',
                    body: `"${originalName}" is not allowed during this practical session and has been closed.`,
                    silent: false
                  }).show();
                }
              } catch (e) {}
            }
          }
        } else {
          // App is allowed - reset attempts counter
          killAttempts.delete(appName);
        }
      }
    } catch (err) {
      logToFile(`Practical enforcement watchdog error: ${err.message}`);
    } finally {
      _watchdogRunning = false;
    }
  }, 800); // 800ms — fast enforcement; concurrency guard prevents overlap if tasklist is slow
}

function stopPracticalEnforcement() {
  if (_practicalWatchdogTimer) {
    clearInterval(_practicalWatchdogTimer);
    _practicalWatchdogTimer = null;
    logToFile('🔓 Practical enforcement watchdog stopped — all apps are now accessible');
  }

  // Clean up IFEO blocks that were applied during whitelist enforcement
  if (_practicalIFEOExes.length > 0 && process.platform === 'win32') {
    const exesToClean = [..._practicalIFEOExes];
    _practicalIFEOExes = [];
    logToFile(`🧹 Removing ${exesToClean.length} IFEO blocks...`);
    _winRemoveIFEO(exesToClean).then(() => {
      logToFile('✅ IFEO blocks removed — all applications can now launch normally');
    }).catch((err) => {
      logToFile(`⚠️ IFEO cleanup error: ${err.message}`);
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Practical Popup Window — a lightweight standalone popup for file download
// and submission prompts. Does NOT show the admin/settings mainWindow.
// ─────────────────────────────────────────────────────────────────────────────
let _practicalPopupWindow = null;

function _createPracticalPopupHtml(type, data) {
  const { sessionId, filename, size } = data || {};
  const sizeStr = size ? (size > 1048576 ? (size / 1048576).toFixed(1) + ' MB' : (size / 1024).toFixed(0) + ' KB') : '';

  if (type === 'file') {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Practical File</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:rgba(0,0,0,0.0);display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px}
  .titlebar{-webkit-app-region:drag;position:fixed;top:0;left:0;right:0;height:32px;display:flex;align-items:center;justify-content:flex-end;padding:0 8px;z-index:10;border-radius:16px 16px 0 0;cursor:move}
  .titlebar .close-btn{-webkit-app-region:no-drag;width:24px;height:24px;border:none;background:transparent;color:#999;font-size:18px;cursor:pointer;border-radius:50%;display:flex;align-items:center;justify-content:center;line-height:1}
  .titlebar .close-btn:hover{background:#fee;color:#d32f2f}
  .card{background:#fff;border-radius:16px;padding:32px;padding-top:40px;max-width:420px;width:100%;box-shadow:0 8px 32px rgba(0,0,0,0.25);text-align:center;border:1px solid #e2e8f0;position:relative}
  .icon{font-size:48px;margin-bottom:16px}
  h2{margin:0 0 8px;font-size:20px;color:#1a1a1a}
  .desc{color:#555;margin:0 0 4px;font-size:14px}
  .fname{color:#1976d2;font-weight:600;margin:0 0 4px;font-size:16px;word-break:break-all}
  .fsize{color:#888;margin:0 0 20px;font-size:13px}
  .actions{display:flex;gap:12px;justify-content:center}
  .btn{padding:10px 28px;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;transition:all .2s;border:none}
  .btn-cancel{border:2px solid #ccc;background:#fff;color:#555}
  .btn-cancel:hover{background:#f5f5f5;border-color:#999}
  .btn-download{background:linear-gradient(135deg,#1976d2,#1565c0);color:#fff;box-shadow:0 2px 8px rgba(25,118,210,.3)}
  .btn-download:hover{background:linear-gradient(135deg,#1565c0,#0d47a1)}
</style></head><body>
<div class="titlebar"><button class="close-btn" onclick="window.close()">&times;</button></div>
<div class="card">
  <div class="icon">📄</div>
  <h2>Practical File Available</h2>
  <p class="desc">Your teacher has sent a file:</p>
  <p class="fname">${(filename || 'Practical File').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</p>
  ${sizeStr ? `<p class="fsize">${sizeStr}</p>` : '<div style="height:20px"></div>'}
  <div class="actions">
    <button class="btn btn-cancel" onclick="window.electronAPI.rejectPracticalFile('${sessionId}');setTimeout(()=>window.close(),200)">Cancel</button>
    <button class="btn btn-download" onclick="window.electronAPI.acceptPracticalFile('${sessionId}');this.textContent='Downloading…';this.disabled=true;setTimeout(()=>window.close(),500)">Download</button>
  </div>
</div>
<script>
  // Auto-close after 2 minutes if no action
  setTimeout(() => { try { window.close(); } catch(e){} }, 120000);
</script>
</body></html>`;
  }

  // type === 'submit'
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Submit Work</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box}
  body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:rgba(0,0,0,0.0);display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px}
  .titlebar{-webkit-app-region:drag;position:fixed;top:0;left:0;right:0;height:32px;display:flex;align-items:center;justify-content:flex-end;padding:0 8px;z-index:10;border-radius:16px 16px 0 0;cursor:move}
  .titlebar .close-btn{-webkit-app-region:no-drag;width:24px;height:24px;border:none;background:transparent;color:#999;font-size:18px;cursor:pointer;border-radius:50%;display:flex;align-items:center;justify-content:center;line-height:1}
  .titlebar .close-btn:hover{background:#fee;color:#d32f2f}
  .card{background:#fff;border-radius:16px;padding:32px;padding-top:40px;max-width:420px;width:100%;box-shadow:0 8px 32px rgba(0,0,0,0.25);text-align:center;border:1px solid #e2e8f0;position:relative}
  .icon{font-size:48px;margin-bottom:16px}
  h2{margin:0 0 8px;font-size:20px;color:#1a1a1a}
  .desc{color:#555;margin:0 0 20px;font-size:14px}
  .actions{display:flex;gap:12px;justify-content:center}
  .btn{padding:10px 28px;border-radius:8px;font-size:14px;font-weight:600;cursor:pointer;transition:all .2s;border:none}
  .btn-cancel{border:2px solid #ccc;background:#fff;color:#555}
  .btn-cancel:hover{background:#f5f5f5;border-color:#999}
  .btn-submit{background:linear-gradient(135deg,#2e7d32,#1b5e20);color:#fff;box-shadow:0 2px 8px rgba(46,125,50,.3)}
  .btn-submit:hover{background:linear-gradient(135deg,#1b5e20,#0a3d0a)}
  .status{margin-top:16px;font-size:13px;color:#888;min-height:20px}
</style></head><body>
<div class="titlebar"><button class="close-btn" onclick="window.close()">&times;</button></div>
<div class="card">
  <div class="icon">📤</div>
  <h2>Submit Your Work</h2>
  <p class="desc">Your teacher has requested your work submission.<br>Choose a file from your computer to upload.</p>
  <div class="actions">
    <button class="btn btn-cancel" id="cancelBtn" onclick="window.close()">Cancel</button>
    <button class="btn btn-submit" id="chooseBtn">Choose File</button>
  </div>
  <div class="status" id="status"></div>
</div>
<script>
  const chooseBtn = document.getElementById('chooseBtn');
  const statusEl = document.getElementById('status');
  chooseBtn.addEventListener('click', async () => {
    try {
      chooseBtn.textContent = 'Choosing…';
      chooseBtn.disabled = true;
      const result = await window.electronAPI.choosePracticalFile('${sessionId}');
      if (result && result.success) {
        statusEl.style.color = '#2e7d32';
        statusEl.textContent = '✓ Work submitted successfully!';
        setTimeout(() => window.close(), 1500);
      } else if (result && result.cancelled) {
        chooseBtn.textContent = 'Choose File';
        chooseBtn.disabled = false;
      } else {
        statusEl.style.color = '#d32f2f';
        statusEl.textContent = 'Submission failed: ' + (result?.error || 'Unknown error');
        chooseBtn.textContent = 'Try Again';
        chooseBtn.disabled = false;
      }
    } catch(e) {
      statusEl.style.color = '#d32f2f';
      statusEl.textContent = 'Error: ' + e.message;
      chooseBtn.textContent = 'Try Again';
      chooseBtn.disabled = false;
    }
  });
  setTimeout(() => { try { window.close(); } catch(e){} }, 120000);
</script>
</body></html>`;
}

/**
 * Show a standalone practical popup window (NOT the admin/settings window).
 * @param {'file'|'submit'} type - popup type
 * @param {object} data - { sessionId, filename, size, fileUrl }
 */
function showPracticalPopup(type, data) {
  try {
    // Close any existing practical popup
    if (_practicalPopupWindow && !_practicalPopupWindow.isDestroyed()) {
      try { _practicalPopupWindow.close(); } catch (_) {}
    }

    // On macOS, hide the main window BEFORE showing dock to prevent it
    // from becoming visible when the app activates for the popup
    if (process.platform === 'darwin') {
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
        try { mainWindow.hide(); } catch (_) {}
      }
      try { app.dock.show(); } catch (_) {}
    }

    _practicalPopupWindow = new BrowserWindow({
      width: 460,
      height: 340,
      frame: false,
      movable: true,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: false,
      center: true,
      transparent: false,
      backgroundColor: '#f8fafc',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        preload: path.join(__dirname, 'preload.js')
      },
      icon: (function() {
        const iconPath = path.join(__dirname, 'icon.png');
        try { if (fs.existsSync(iconPath)) return iconPath; } catch (_) {}
        return nativeImage.createEmpty();
      })()
    });

    const html = _createPracticalPopupHtml(type, data);
    _practicalPopupWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));

    _practicalPopupWindow.show();
    _practicalPopupWindow.focus();
    try { _practicalPopupWindow.flashFrame(true); } catch (_) {}

    _practicalPopupWindow.on('closed', () => {
      _practicalPopupWindow = null;
      // Re-hide dock on macOS if no other window is visible
      if (process.platform === 'darwin') {
        const anyVisible = (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) ||
                           (loginWindow && !loginWindow.isDestroyed());
        if (!anyVisible) {
          try { app.dock.hide(); } catch (_) {}
        }
      }
    });

    logToFile(`Practical popup shown: type=${type}, sessionId=${data?.sessionId}`);
  } catch (e) {
    logToFile(`Failed to create practical popup: ${e.message}`);
    // Fall through to auto-download / native dialog fallback
    if (type === 'file') {
      handlePracticalFileDownload(data).catch(err => logToFile('fallback download error: ' + String(err)));
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Practical File Distribution — downloads teacher-uploaded files and extracts
// them to C:\LabMonitor\Practical_Files (or ~/LabMonitor/Practical_Files on
// macOS/Linux).
// ─────────────────────────────────────────────────────────────────────────────
async function handlePracticalFileDownload(params = {}) {
  const { sessionId, fileUrl, filename, size } = params;
  if (!fileUrl || !sessionId) {
    logToFile('practical_distribute_file: missing fileUrl or sessionId');
    return;
  }

  logToFile(`📂 Practical file distribution: session=${sessionId}, file=${filename || 'unknown'}, size=${size || '?'}`);

  const os = require('os');
  const fsP = require('fs').promises;
  const pathMod = require('path');

  // Determine target directory
  const isWindows = process.platform === 'win32';
  const baseDir = isWindows
    ? pathMod.join(process.env.ProgramData || 'C:\\ProgramData', 'LabMonitor', 'Practical_Files')
    : pathMod.join(os.homedir(), 'LabMonitor', 'Practical_Files');
  const sessionDir = pathMod.join(baseDir, String(sessionId));
  await fsP.mkdir(sessionDir, { recursive: true });

  // Build full download URL
  const base = _getResolvedBackendUrl();
  const fullUrl = fileUrl.startsWith('http') ? fileUrl : `${base}${fileUrl}`;

  try {
    const allowInsecure = store.get('allowInsecureTLS', false);
    const client = createAxiosClient(base, allowInsecure);
    const response = await client.get(fileUrl, { responseType: 'arraybuffer', timeout: 120000 });
    const destFile = pathMod.join(sessionDir, filename || 'practical_file');
    await fsP.writeFile(destFile, Buffer.from(response.data));
    logToFile(`✅ Practical file saved to: ${destFile} (${response.data.byteLength} bytes)`);

    // Auto-extract if it's a zip
    const ext = pathMod.extname(destFile).toLowerCase();
    if (ext === '.zip') {
      try {
        const { execFile } = require('child_process');
        const { promisify } = require('util');
        const execFileAsync = promisify(execFile);
        if (isWindows) {
          // Use PowerShell Expand-Archive
          await execFileAsync('powershell', [
            '-NoProfile', '-Command',
            `Expand-Archive -Path '${destFile}' -DestinationPath '${sessionDir}' -Force`
          ], { timeout: 60000 });
        } else {
          await execFileAsync('unzip', ['-o', destFile, '-d', sessionDir], { timeout: 60000 });
        }
        logToFile(`📦 Extracted zip to: ${sessionDir}`);
      } catch (extractErr) {
        logToFile(`⚠️ Auto-extract failed (file still available): ${extractErr.message}`);
      }
    }

    // Notify user via system tray
    const { Notification } = require('electron');
    if (Notification.isSupported()) {
      new Notification({
        title: 'Practical Files Ready',
        body: `Files for the practical have been downloaded to ${sessionDir}`
      }).show();
    }
  } catch (err) {
    logToFile(`❌ Practical file download failed: ${err.message}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Submit Student Work — zips working directory and uploads to backend
// ─────────────────────────────────────────────────────────────────────────────
let _submitting = false; // Guard against duplicate concurrent submissions
async function submitStudentWork() {
  // Prevent duplicate concurrent submissions
  if (_submitting) {
    logToFile('submitStudentWork: submission already in progress, skipping');
    return { success: false, error: 'Submission already in progress' };
  }
  _submitting = true;
  try {
    return await _doSubmitStudentWork();
  } finally {
    _submitting = false;
  }
}

async function _doSubmitStudentWork() {
  const session = store.get('activePracticalSession');
  if (!session || !session.sessionId) {
    logToFile('submitStudentWork: no active practical session');
    return { success: false, error: 'No active practical session' };
  }

  const os = require('os');
  const fsP = require('fs').promises;
  const pathMod = require('path');
  const archiver = require('archiver');

  const isWindows = process.platform === 'win32';
  const baseDir = isWindows
    ? pathMod.join(process.env.ProgramData || 'C:\\ProgramData', 'LabMonitor', 'Practical_Files')
    : pathMod.join(os.homedir(), 'LabMonitor', 'Practical_Files');
  const sessionDir = pathMod.join(baseDir, String(session.sessionId));

  // Check if directory exists — if not, create it so the student can still submit
  // (they may have worked in the session dir without receiving a distributed file)
  try {
    await fsP.access(sessionDir);
  } catch {
    // Try the base dir — maybe student worked there
    try {
      await fsP.access(baseDir);
      // Base dir exists but session-specific dir doesn't — nothing to submit
      logToFile('submitStudentWork: practical files directory does not exist, nothing to submit');
      return { success: false, error: 'No practical files found. Make sure you saved your work in the LabMonitor Practical Files folder.' };
    } catch {
      logToFile('submitStudentWork: neither session dir nor base dir exist');
      return { success: false, error: 'No practical files found. The Practical Files folder does not exist.' };
    }
  }

  // Check if directory has any files
  const dirContents = await fsP.readdir(sessionDir);
  if (dirContents.length === 0) {
    logToFile('submitStudentWork: practical files directory is empty');
    return { success: false, error: 'Practical files directory is empty. Save your work before submitting.' };
  }

  logToFile(`📤 Submitting student work from: ${sessionDir}`);

  // Create a zip of the entire session directory
  const tmpZip = pathMod.join(os.tmpdir(), `labmonitor_submission_${session.sessionId}_${Date.now()}.zip`);
  const output = require('fs').createWriteStream(tmpZip);
  const archive = archiver('zip', { zlib: { level: 5 } });

  await new Promise((resolve, reject) => {
    output.on('close', resolve);
    archive.on('error', reject);
    archive.pipe(output);
    archive.directory(sessionDir, false);
    archive.finalize();
  });

  logToFile(`📦 Created submission zip: ${tmpZip}`);

  // Upload to backend
  try {
    const base = _getResolvedBackendUrl();
    const allowInsecure = store.get('allowInsecureTLS', false);
    const client = createAxiosClient(base, allowInsecure);
    const FormData = require('form-data');
    const form = new FormData();
    form.append('submissionFile', require('fs').createReadStream(tmpZip), {
      filename: `submission_${os.hostname()}_${Date.now()}.zip`,
      contentType: 'application/zip'
    });

    const deviceId = store.get('deviceId') || '';
    const studentName = store.get('studentName') || os.hostname();
    const deviceName = os.hostname();
    const url = `/api/sessions/${session.sessionId}/submit?deviceId=${encodeURIComponent(deviceId)}&studentName=${encodeURIComponent(studentName)}&deviceName=${encodeURIComponent(deviceName)}`;

    const res = await client.post(url, form, {
      headers: { ...form.getHeaders() },
      timeout: 120000,
      maxContentLength: Infinity,
      maxBodyLength: Infinity
    });

    logToFile(`✅ Submission uploaded successfully: ${JSON.stringify(res.data)}`);

    // Notify user
    const { Notification } = require('electron');
    if (Notification.isSupported()) {
      new Notification({
        title: 'Work Submitted',
        body: 'Your practical work has been submitted successfully.'
      }).show();
    }

    // Cleanup tmp zip
    try { await fsP.unlink(tmpZip); } catch {}

    return { success: true };
  } catch (err) {
    logToFile(`❌ Submission upload failed: ${err.message}`);
    // Cleanup tmp zip on error too
    try { require('fs').unlinkSync(tmpZip); } catch {}
    return { success: false, error: err.message };
  }
}

// Receives commands from the backend and either executes them (if service)
// or relays them to the user agent via IPC.
async function handleCommand(command) {
  const { command: cmdType, params, _id: commandId, createdAt } = command;
  
  // === COMMAND AGE VALIDATION ===
  // Ignore commands older than 5 minutes to prevent execution of stale commands
  if (createdAt) {
    const commandAge = Date.now() - new Date(createdAt).getTime();
    // Allow commands to be considered valid for a longer window by default.
    // Default changed from 5 seconds (too short for network/poll timing) to 5 minutes.
    const MAX_COMMAND_AGE = (config && config.AGENT && config.AGENT.COMMAND_MAX_AGE_MS) || parseInt(process.env.COMMAND_MAX_AGE_MS) || (5 * 60 * 1000); // default 5 minutes
    if (commandAge > MAX_COMMAND_AGE) {
      logToFile(`⏰ Ignoring stale command: ${cmdType} (age: ${Math.round(commandAge / 1000)}s)`);
      return;
    }
  }
  
  // === COMMAND IDEMPOTENCY ===
  // Track executed commands to prevent duplicates
  if (commandId) {
    const executedCommands = store.get('executed_commands', []);
    if (executedCommands.includes(commandId)) {
      logToFile(`🔁 Skipping duplicate command: ${cmdType} (id: ${commandId})`);
      return;
    }
    // Add to executed list (keep last 100)
    executedCommands.push(commandId);
    if (executedCommands.length > 100) {
      executedCommands.splice(0, executedCommands.length - 100);
    }
    store.set('executed_commands', executedCommands);
  }
  
  logToFile(`⚡ Handling command: ${cmdType}`);

  // --- Command signature verification ---
  // When AGENT_SIGNING_KEY is configured, enforce signature on ALL commands.
  // When signing key is not configured but app is packaged, reject PRIVILEGED commands.
  const isPackaged = app.isPackaged || (typeof process.resourcesPath === 'string' && !process.resourcesPath.includes('node_modules'));
  const isPrivileged = PRIVILEGED_COMMANDS.has(cmdType);

  if (AGENT_SIGNING_KEY) {
    try {
      const signature = command._signature || command.signature || null;
      const signedAt = command._signedAt || command.signedAt || null;
      const payloadForVerify = {
        type: command.type,
        id: command.id || command._id,
        command: command.command,
        params: command.params,
        createdAt: command.createdAt
      };
      if (!signature || !signedAt) {
        logToFile(`❌ Rejecting unsigned command: ${cmdType} (signing key configured)`);
        return;
      }
      const ok = verifySignatureForPayload(payloadForVerify, signature, signedAt, AGENT_SIGNING_KEY);
      if (!ok) {
        logToFile('❌ Incoming command signature invalid - rejecting');
        return;
      }
      logToFile('✅ Incoming command signature verified');
    } catch (e) {
      logToFile('Error verifying incoming command signature: ' + (e && e.message ? e.message : String(e)));
      return;
    }
  } else if (isPackaged && isPrivileged) {
    // No signing key — allow privileged commands in LAN mode.
    // The WebSocket connection itself is authenticated via device token.
    logToFile(`⚠️ Allowing privileged command without signing key (LAN mode): ${cmdType}`);
  }

  const userSessionCommands = [
    'START_WEBRTC_BROADCAST', 'START_BROADCAST', 'STOP_BROADCAST',
    'start_screen_viewing', 'stop_screen_viewing', 'take_screenshot',
    'show_message', 'send_message', 'lock_screen', 'lock',
    'block_input', 'unblock_input'
  ];

  // Add request_roll_number as a user-session command to prompt the student
  if (!userSessionCommands.includes('request_roll_number')) userSessionCommands.push('request_roll_number');

  if (userSessionCommands.includes(cmdType)) {
    // If the roll-number prompt is active and not yet closable, skip other user-session commands
    if (typeof rollNumberWindow !== 'undefined' && rollNumberWindow && !rollNumberClosable && cmdType !== 'request_roll_number') {
      logToFile(`⚠️ Skipping user-session command ${cmdType} while roll number prompt active`);
      return;
    }

    // This is a user-session command. Relay it to the user agent process.
    if (userAgentSocket && userAgentSocket.readyState === WebSocket.OPEN) {
      logToFile(`Relaying command to user agent: ${cmdType}`);
      try {
        userAgentSocket.send(JSON.stringify(command));
        // notify UI that relay was attempted
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('user-session-result', { command: cmdType, relayed: true });
        }
      } catch (err) {
        logToFile(`❌ Failed to send to user agent: ${err.message}`);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('user-session-result', { command: cmdType, relayed: false, error: err.message });
        }
      }
    } else {
      // If we're running as UI (single-process), execute the user-session command locally
      if (appMode === 'ui') {
        logToFile(`ℹ️ Executing user-session command locally: ${cmdType}`);
        try {
          await handleUserSessionCommand(command);
        } catch (err) {
          logToFile(`❌ Local execution failed: ${err && err.message ? err.message : String(err)}`);
        }
      } else {
        logToFile(`❌ Cannot relay command: User Agent not connected.`);
      }
    }
    return; // Stop further execution in the service
  }

  // --- Execute Service-Level Commands Below ---
  try {
    switch (cmdType) {
      case 'restart':
        app.relaunch();
        app.quit();
        break;
      
      case 'shutdown_system':
      case 'shutdown':
        await shutdownSystem(params);
        break;
      
      case 'cancel_shutdown':
        await cancelShutdown();
        break;
      
      case 'kill_process':
        await killProcess(params);
        break;
      
      case 'block_process':
        await blockProcess(params);
        break;
      
      case 'unblock_process':
        await unblockProcess(params);
        break;
      
      case 'block_websites':
        await blockWebsites(params);
        break;
      
      case 'unblock_websites':
        await unblockWebsites(params);
        break;

      case 'get_installed_apps':
        // On-demand installed apps enumeration — bypass cache so we get fresh data
        logToFile('Received get_installed_apps command — enumerating installed applications');
        try {
          _installedAppsCache = null; // bust cache
          _installedAppsCacheTime = 0;
          const freshApps = await getInstalledApplications();
          logToFile(`get_installed_apps: found ${freshApps.length} apps`);
          // Report fresh apps to server via the status endpoint so Device.installedApplications is updated
          try {
            const allowInsecureTLS = store.get('allowInsecureTLS', false);
            const client = createAxiosClient(backendUrl, allowInsecureTLS);
            const token = deviceToken || await getToken();
            if (token) client.defaults.headers['x-device-token'] = token;
            await client.post(`/api/devices/${deviceId}/status`, {
              installedApplications: freshApps.slice(0, 200).map(a => ({
                name: a.name,
                version: a.version || null,
                publisher: a.publisher || null,
                path: a.path || null,
              })),
            });
            logToFile('get_installed_apps: reported to server successfully');
          } catch (reportErr) {
            logToFile('get_installed_apps: failed to report to server: ' + String(reportErr));
          }
        } catch (e) {
          logToFile('get_installed_apps error: ' + String(e));
        }
        break;
      
      case 'start_exam_mode':
      case 'enable_exam_mode':
        // Backend may send either 'start_exam_mode' or 'enable_exam_mode'
        await startExamMode(params);
        break;
      
      case 'stop_exam_mode':
      case 'disable_exam_mode':
        // Backend may send either 'stop_exam_mode' or 'disable_exam_mode'
        await stopExamMode();
        break;
      
      case 'start_mcq_test':
        await startMCQTest(params);
        break;
      
      case 'stop_mcq_test':
        await stopMCQTest(params);
        break;
      
      case 'emergency_override':
      case 'emergency_reset':
        logToFile('🚨 Received emergency reset command — running emergencyForceRestore()');
        try {
          await emergencyForceRestore();
          await stopMCQTest({});
        } catch (e) {
          logToFile('Emergency force restore failed, falling back to stopExamMode(force=true): ' + String(e));
          try { await stopExamMode(true); } catch (_) {}
          try { await stopMCQTest({}); } catch (_) {}
        }
        break;

      case 'distribute_file':
        // Teacher file distribution — download file from backend securely
        logToFile(`📂 distribute_file: distributionId=${params.distributionId}, file=${params.fileName}`);
        try {
          const _fileDistHandler = require('./src/modules/fileDistributionHandler');

          // Build full download URL — prefer downloadPath (relative) + agent's own backendUrl
          // This ensures cross-subnet agents use their OWN reachable server address
          const _distBase = _getResolvedBackendUrl();
          let _fullDownloadUrl = null;
          if (params.downloadPath) {
            // CROSS-SUBNET FIX: use agent's own backendUrl + relative path
            _fullDownloadUrl = `${_distBase}${params.downloadPath}`;
          } else if (params.downloadUrl) {
            _fullDownloadUrl = params.downloadUrl.startsWith('http') ? params.downloadUrl : `${_distBase}${params.downloadUrl}`;
          }
          // Store alternate URLs for retry if primary fails
          const _altDownloadUrls = params.alternateDownloadUrls || [];

          if (!_fullDownloadUrl) {
            logToFile('distribute_file: No download URL provided, cannot proceed');
            break;
          }

          // Map backend command format to handler's expected format
          const _distCommand = {
            distributionId: params.distributionId,
            files: [{
              fileName: params.fileName,
              downloadUrl: _fullDownloadUrl,
              checksum: params.checksum || null,
              checksumAlgorithm: params.checksumAlgorithm || 'sha256',
              targetPath: params.destination ? params.destination.path : '{DOWNLOADS}',
              overwrite: params.destination ? params.destination.overwrite !== false : true,
              executeAfterDownload: params.destination ? !!params.destination.execute : false,
              executeArgs: params.destination ? (params.destination.executeArgs || []) : []
            }],
            options: {}
          };

          const _distResult = await _fileDistHandler.handleDistribution(_distCommand);
          logToFile(`distribute_file result: success=${_distResult.success}, files=${_distResult.files?.length || 0}`);

          // Send acknowledgement back to backend via HTTP
          try {
            const _distAckBase = _getResolvedBackendUrl();
            const _distClient = createAxiosClient(_distAckBase, store.get('allowInsecureTLS', false));
            const _distToken = deviceToken || await getToken();
            if (_distToken) _distClient.defaults.headers['x-device-token'] = _distToken;
            await _distClient.post('/api/distributions/webhook/ack', {
              distributionId: params.distributionId,
              deviceId: deviceId,
              success: _distResult.success,
              error: _distResult.success ? null : (_distResult.files?.[0]?.error || 'Unknown error')
            });
            logToFile('distribute_file: ack sent to backend');
          } catch (ackErr) {
            logToFile('distribute_file: failed to send ack: ' + String(ackErr));
          }
        } catch (distErr) {
          logToFile(`distribute_file error: ${distErr.message}`);
          // Try to send failure ack
          try {
            const _failBase = _getResolvedBackendUrl();
            const _failClient = createAxiosClient(_failBase, store.get('allowInsecureTLS', false));
            const _failToken = deviceToken || await getToken();
            if (_failToken) _failClient.defaults.headers['x-device-token'] = _failToken;
            await _failClient.post('/api/distributions/webhook/ack', {
              distributionId: params.distributionId,
              deviceId: deviceId,
              success: false,
              error: distErr.message
            });
          } catch (_) {}
        }
        break;

      case 'practical_distribute_file':
        // Show popup to student for file download
        logToFile('practical_distribute_file: notifying student for file download');
        try {
          // Store params for download after student accepts
          _pendingPracticalFiles.set(params.sessionId, params);

          // Also store a lightweight practical session reference so request_submission
          // works even if apply_blocked_apps hasn't arrived yet
          if (params.sessionId && !store.get('activePracticalSession')) {
            store.set('activePracticalSession', {
              sessionId: params.sessionId,
              startedAt: new Date().toISOString()
            });
          }

          // Show a native OS notification — visible even if no window is open
          try {
            const { Notification: ElNotification } = require('electron');
            if (ElNotification.isSupported()) {
              const notif = new ElNotification({
                title: 'Practical File Available',
                body: `Your teacher has shared: ${params.filename || 'file'}. Click to download.`,
                urgency: 'critical',
                silent: false
              });
              notif.on('click', () => {
                // Open the standalone practical popup (not the admin window)
                showPracticalPopup('file', params);
              });
              notif.show();
            }
          } catch (_) {}

          // Show a standalone practical popup window — does NOT expose admin settings
          showPracticalPopup('file', params);

        } catch (e) {
          logToFile('practical_distribute_file popup failed, falling back to auto-download: ' + String(e));
          await handlePracticalFileDownload(params);
        }
        break;

      case 'request_submission':
        logToFile('Received request_submission command from teacher');
        try {
          // Use sessionId from params, or fall back to stored session
          const activeSess = store.get('activePracticalSession');
          const submissionSessionId = (params && params.sessionId) || (activeSess && activeSess.sessionId);

          if (submissionSessionId) {
            // If no activePracticalSession stored yet, create one from the command params
            if (!activeSess || !activeSess.sessionId) {
              store.set('activePracticalSession', {
                sessionId: submissionSessionId,
                startedAt: new Date().toISOString()
              });
            }

            // Show a native OS notification — always visible
            try {
              const { Notification: ElNotification } = require('electron');
              if (ElNotification.isSupported()) {
                const notif = new ElNotification({
                  title: 'Submit Your Work',
                  body: 'Your teacher is requesting you to submit your practical work. Click to submit.',
                  urgency: 'critical',
                  silent: false
                });
                notif.on('click', () => {
                  showPracticalPopup('submit', { sessionId: submissionSessionId });
                });
                notif.show();
              }
            } catch (_) {}

            // Show standalone practical popup — does NOT show admin window
            showPracticalPopup('submit', { sessionId: submissionSessionId });

          } else {
            logToFile('request_submission: no active practical session to submit — showing native dialog as fallback');
            // Even without a stored session, show a native dialog so the student can pick a file
            try {
              const { dialog: dlg } = require('electron');
              const { response } = await dlg.showMessageBox({
                type: 'question',
                title: 'Submit Practical Work',
                message: 'Your teacher is requesting you to submit your work. Submit now?',
                buttons: ['Submit', 'Cancel'],
                defaultId: 0,
                alwaysOnTop: true
              });
              if (response === 0) {
                const result = await submitStudentWork();
                if (result.success) {
                  logToFile('Submission completed successfully via native dialog');
                } else {
                  logToFile(`Submission failed: ${result.error}`);
                }
              }
            } catch (dlgErr) {
              logToFile('Native submission dialog error: ' + String(dlgErr));
            }
          }
        } catch (e) { logToFile('request_submission error: ' + String(e)); }
        break;

      case 'apply_blocked_apps':
      case 'apply_allowed_apps':
        logToFile(`Received ${cmdType} command – sessionId=${params.sessionId || 'n/a'}, mode=${params.mode || 'blocklist'}`);
        // Store the active session info for potential submit_work later
        if (params.sessionId) {
          store.set('activePracticalSession', {
            sessionId: params.sessionId,
            mode: params.mode,
            blockedApplications: params.blockedApplications || [],
            allowedApplications: params.allowedApplications || [],
            expiresAt: params.expiresAt,
            startedAt: new Date().toISOString()
          });
        }
        // Start practical-mode app enforcement (process watchdog)
        startPracticalEnforcement(params);
        // Rebuild tray so "Submit Practical Work" becomes visible
        try { rebuildTrayMenu(); } catch (e) { logToFile('Tray rebuild failed: ' + String(e)); }
        break;

      case 'revoke_blocklist':
        logToFile('Received revoke_blocklist – clearing active practical session');
        // IMPORTANT: Stop enforcement IMMEDIATELY so students regain app access right away
        stopPracticalEnforcement();
        {
          // Save session info before clearing, so auto-submit can still use it
          const activeSess = store.get('activePracticalSession');
          store.delete('activePracticalSession');
          // Rebuild tray so "Submit Practical Work" is hidden
          try { rebuildTrayMenu(); } catch (e) { logToFile('Tray rebuild failed: ' + String(e)); }
          // Auto-submit student work in background (best-effort, truly non-blocking)
          if (activeSess && activeSess.sessionId) {
            // Temporarily re-store session for submitStudentWork to use, then clean up
            store.set('activePracticalSession', { sessionId: activeSess.sessionId, startedAt: activeSess.startedAt });
            submitStudentWork().then(autoResult => {
              store.delete('activePracticalSession');
              if (autoResult.success) {
                logToFile('✅ Auto-submission completed successfully');
                try {
                  const { Notification } = require('electron');
                  if (Notification.isSupported()) {
                    new Notification({
                      title: 'Practical Session Ended',
                      body: 'Your work has been automatically submitted to the teacher.'
                    }).show();
                  }
                } catch (e) {}
              } else {
                logToFile(`⚠️ Auto-submission failed: ${autoResult.error}`);
                try {
                  const { Notification } = require('electron');
                  if (Notification.isSupported()) {
                    new Notification({
                      title: 'Practical Session Ended',
                      body: `Session ended. Auto-submission failed: ${autoResult.error}. You may need to submit manually.`
                    }).show();
                  }
                } catch (e) {}
              }
            }).catch(autoErr => {
              store.delete('activePracticalSession');
              logToFile('Auto-submit error: ' + String(autoErr));
            });
          }
        }
        break;
      
      case 'show_agent_ui':
        // Remotely show the agent's main settings window on the student machine
        logToFile('📱 Received show_agent_ui command — showing main window');
        try {
          if (!mainWindow || mainWindow.isDestroyed()) {
            createMainWindow();
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.show();
            mainWindow.setSkipTaskbar(false);
            mainWindow.focus();
            // On Windows, bring window to front even if another app has focus
            if (process.platform === 'win32') {
              mainWindow.setAlwaysOnTop(true);
              setTimeout(() => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                  mainWindow.setAlwaysOnTop(false);
                }
              }, 500);
            }
            logToFile('✅ Agent UI window shown successfully');
          }
        } catch (showErr) {
          logToFile('❌ Failed to show agent UI: ' + String(showErr));
        }
        break;

      default:
        logToFile(`⚠️ Unknown service-level command: ${cmdType}`);
    }
  } catch (error) {
    logToFile(`❌ Error executing service-level command ${cmdType}: ${error.message}`);
  }
}

// Start sending screenshots over WebSocket to backend /ws
async function startScreenViewing(params = {}) {
  try {
    const interval = params.interval || 2000;
    _svReconnectParams = params; // stash for auto-reconnect
    _svStoppedIntentionally = false;

    if (screenViewingWs && screenViewingWs.readyState === 1) {
      // If already connected but interval changed, update capture rate dynamically
      if (params.interval && params.interval !== screenViewingIntervalMs) {
        _updateScreenViewingInterval(params.interval);
      }
      console.log('📺 Screen viewing already active');
      return;
    }

    const allowInsecureTLS = store.get('allowInsecureTLS', false);
    const backendBase = backendUrl || store.get('backendUrl');
    if (!backendBase) {
      console.error('❌ Backend URL not configured');
      return;
    }

    // Prefer using a persisted device token for WS auth (DB-backed tokens)
    const token = deviceToken || await getToken();
    let wsToken = null;
    if (token) {
      wsToken = token;
    } else {
      // No device token — fail instead of using insecure legacy fallback
      logToFile('❌ No device token available for screen viewing — register agent with backend first');
      console.error('❌ No device token available. Register this agent with the backend before starting screen viewing.');
      return;
    }

    // Allow HTTP/WS for localhost, 127.0.0.1, and private/LAN IPs in development.
    // LabMonitor is designed for LAN use — strict HTTPS enforcement is only needed
    // for public-facing deployments set via allowInsecureTLS=false.
    const isLocalOrLAN = /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})(:|\/|$)/i.test(backendBase);
    if (!isLocalOrLAN && !allowInsecureTLS && !/^https:/i.test(backendBase)) {
      console.error('❌ Insecure backend configured for screen viewing. Require HTTPS/WSS (or localhost/LAN IP for dev). Set allowInsecureTLS=true to override.');
      return;
    }
    // Avoid including tokens in the URL (can leak via logs/referer). Send via header instead.
    const wsBase = backendBase.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    const wsUrl = `${wsBase}/ws?deviceId=${deviceId}`;
    console.log('🔌 Connecting screen viewing WS:', wsUrl);

    const WebSocket = require('ws');
    // Pass auth token via header; server must accept `x-device-token` header for ws auth
    screenViewingWs = new WebSocket(wsUrl, {
      headers: { 'x-device-token': wsToken },
      handshakeTimeout: 10000, // 10s handshake timeout
    });

    screenViewingWs.on('open', () => {
      console.log('✅ Screen viewing WS open');
      // Reset reconnect state on successful connection
      _svReconnectAttempts = 0;
      if (_svReconnectTimer) { clearTimeout(_svReconnectTimer); _svReconnectTimer = null; }

      // Start periodic screenshots with optimized interval using reusable capture function
      if (screenViewingIntervalId) clearInterval(screenViewingIntervalId);
      // Cache heavy module references once per connection (avoid per-frame require lookups)
      const screenshotLib = require('screenshot-desktop');
      let _sharpModule = null;
      try { _sharpModule = require('sharp'); } catch (_) {}
      const _crypto = require('crypto');

      // initialize module-scope frame diff state
      _sv_lastFrameHash = _sv_lastFrameHash || null;
      _sv_unchangedFrameCount = _sv_unchangedFrameCount || 0;

      // determine starting interval (ms): prefer active throttle fps if present
      const startingFps = captureThrottleState && captureThrottleState.currentFps ? captureThrottleState.currentFps : null;
      screenViewingIntervalMs = startingFps ? Math.max(Math.round(1000 / startingFps), 200) : Math.max(interval, 200);

      // Track consecutive capture failures to avoid infinite error loops
      let _captureFailures = 0;
      const MAX_CAPTURE_FAILURES = 10;

      async function _sendScreenViewingScreenshot() {
        try {
          const img = await screenshotLib({ format: 'jpg' });
          _captureFailures = 0; // Reset on success

          // Resize screenshot to 1280×720 to reduce payload size (~100-200KB vs 1-3MB full-res)
          let compressed = img;
          try {
            if (_sharpModule) {
              compressed = await _sharpModule(img)
                .resize(1280, 720, { fit: 'inside', withoutEnlargement: true })
                .jpeg({ quality: 75 })
                .toBuffer();
            }
          } catch (_sharpErr) {
            compressed = img;
          }

          // Fast frame-diff: hash first 8KB to detect changes (reuse cached crypto module)
          const hashLen = Math.min(compressed.length, 8192);
          const currentHash = _crypto.createHash('md5').update(compressed.subarray(0, hashLen)).digest('hex');

          // Skip sending if frame unchanged (optimization)
          if (currentHash === _sv_lastFrameHash) {
            _sv_unchangedFrameCount++;
            // Only send every 5th unchanged frame to maintain connection
            if (_sv_unchangedFrameCount % 5 !== 0) {
              return;
            }
          } else {
            _sv_unchangedFrameCount = 0;
            _sv_lastFrameHash = currentHash;
          }

          if (screenViewingWs && screenViewingWs.readyState === 1) {
            // Send as binary frame with a small JSON header length prefix.
            // This avoids the expensive base64 encoding (saves ~33% bandwidth + 2x memory).
            // Protocol: [4-byte header-length LE][JSON header bytes][JPEG binary data]
            const header = Buffer.from(JSON.stringify({
              type: 'screenshot',
              timestamp: Date.now(),
              unchanged: _sv_unchangedFrameCount > 0
            }));
            const lengthBuf = Buffer.allocUnsafe(4);
            lengthBuf.writeUInt32LE(header.length, 0);
            screenViewingWs.send(Buffer.concat([lengthBuf, header, compressed]));
          }
        } catch (err) {
          _captureFailures++;
          // Only log occasionally to avoid spamming on persistent failures
          if (_captureFailures <= 3 || _captureFailures % 10 === 0) {
            console.error(`❌ Screenshot capture error (${_captureFailures}/${MAX_CAPTURE_FAILURES}):`, err.message || err);
          }
          // If too many consecutive failures (e.g. display disconnected), pause captures
          // but keep WS open so reconnection isn't needed when display comes back
          if (_captureFailures >= MAX_CAPTURE_FAILURES) {
            console.error('❌ Too many consecutive screenshot capture failures — pausing captures for 10s');
            if (screenViewingIntervalId) { clearInterval(screenViewingIntervalId); screenViewingIntervalId = null; }
            setTimeout(() => {
              _captureFailures = 0;
              if (screenViewingWs && screenViewingWs.readyState === 1) {
                screenViewingIntervalId = setInterval(_sendScreenViewingScreenshot, screenViewingIntervalMs || 1000);
                console.log('🔄 Resuming screenshot captures after pause');
              }
            }, 10000);
          }
        }
      }

      // start interval
      // expose for dynamic interval adjustments
      try { global._sendScreenViewingScreenshot = _sendScreenViewingScreenshot; } catch (e) {}
      screenViewingIntervalId = setInterval(_sendScreenViewingScreenshot, screenViewingIntervalMs);
      // Send first screenshot immediately for faster initial display
      _sendScreenViewingScreenshot();
    });

    screenViewingWs.on('message', (message) => {
      try {
        const data = JSON.parse(message);
        if (data.type === 'viewing_forced_stop') {
          console.log('🛑 Viewing forced stop by server');
          stopScreenViewing();
          return;
        }

        // Handle dynamic interval changes from the server/viewer
        if (data.type === 'set_interval' && data.interval) {
          const newInterval = Math.max(200, Math.min(10000, data.interval));
          _updateScreenViewingInterval(newInterval);
          return;
        }

        // Handle server-pushed commands delivered via WebSocket
        if (data.type === 'command') {
          (async () => {
            try {
              // Deduplicate: mark as in-flight so HTTP poll skips it
              if (data.id) {
                if (_inFlightCommands.has(String(data.id))) {
                  console.log(`⏭️ Skipping duplicate WS command: ${data.command} (${data.id})`);
                  return;
                }
                _inFlightCommands.set(String(data.id), Date.now());
              }
              console.log(`📨 Received command via WS: ${data.command} (id=${data.id})`);
              // Construct a command-like object compatible with handleCommand
              const cmdObj = { _id: data.id, command: data.command, params: data.params };
              // Execute using existing handler
              await handleCommand(cmdObj);

              // Send back command_result over WS so server can ACK delivery
              const resultMsg = JSON.stringify({ type: 'command_result', id: data.id, status: 'completed', result: { message: 'OK' } });
              if (screenViewingWs && screenViewingWs.readyState === 1) {
                screenViewingWs.send(resultMsg);
              }
              console.log(`✅ Command ${data.id} completed and ACK sent`);
            } catch (err) {
              console.error('❌ Error executing WS command:', err && err.message ? err.message : err);
              try {
                const failMsg = JSON.stringify({ type: 'command_result', id: data.id, status: 'failed', result: { error: err && err.message ? err.message : String(err) } });
                if (screenViewingWs && screenViewingWs.readyState === 1) screenViewingWs.send(failMsg);
              } catch (_) {}
            }
          })();
        }
      } catch (e) {
        // ignore parse errors
      }
    });

    screenViewingWs.on('close', (code, reason) => {
      console.log(`📴 Screen viewing WS closed (code=${code}, reason=${reason || 'none'})`);
      if (screenViewingIntervalId) {
        clearInterval(screenViewingIntervalId);
        screenViewingIntervalId = null;
      }
      try { delete global._sendScreenViewingScreenshot; } catch (e) {}
      screenViewingWs = null;

      // Auto-reconnect unless intentionally stopped — infinite retries with capped backoff
      if (!_svStoppedIntentionally) {
        _svReconnectAttempts++;
        // Exponential backoff: 1s, 2s, 4s, 8s... capped at 30s; never gives up
        const delay = Math.min(30000, 1000 * Math.pow(1.8, Math.min(_svReconnectAttempts - 1, 12)));
        const jitter = delay * (0.5 + Math.random() * 0.5); // Add jitter to avoid thundering herd
        console.log(`Screen viewing reconnecting in ${Math.round(jitter/1000)}s (attempt ${_svReconnectAttempts})`);
        _svReconnectTimer = setTimeout(() => {
          _svReconnectTimer = null;
          if (!_svStoppedIntentionally) {
            startScreenViewing(_svReconnectParams || {}).catch(e => {
              console.error('Screen viewing reconnect failed:', e.message || e);
            });
          }
        }, jitter);
      }
    });

    screenViewingWs.on('error', (err) => {
      console.error('❌ Screen viewing WS error:', err.message || err);
      // The 'close' event will fire after error, triggering reconnection
    });

  } catch (error) {
    console.error('❌ startScreenViewing error:', error);
  }
}

// Dynamically update the screenshot capture interval without reconnecting
function _updateScreenViewingInterval(newInterval) {
  const clampedInterval = Math.max(200, Math.min(10000, newInterval));
  if (clampedInterval === screenViewingIntervalMs) return;
  console.log(`📺 Updating screen viewing interval: ${screenViewingIntervalMs}ms → ${clampedInterval}ms`);
  screenViewingIntervalMs = clampedInterval;
  if (screenViewingIntervalId) {
    clearInterval(screenViewingIntervalId);
    if (global._sendScreenViewingScreenshot) {
      screenViewingIntervalId = setInterval(global._sendScreenViewingScreenshot, screenViewingIntervalMs);
    }
  }
}

async function stopScreenViewing() {
  try {
    _svStoppedIntentionally = true;
    // Cancel any pending reconnect
    if (_svReconnectTimer) { clearTimeout(_svReconnectTimer); _svReconnectTimer = null; }
    _svReconnectAttempts = 0;
    _svReconnectParams = null;

    if (screenViewingIntervalId) {
      clearInterval(screenViewingIntervalId);
      screenViewingIntervalId = null;
    }
    if (screenViewingWs) {
      try { screenViewingWs.close(1000, 'Viewing stopped'); } catch (e) {}
      screenViewingWs = null;
    }
    try { delete global._sendScreenViewingScreenshot; } catch (e) {}
    // Reset frame diff state for clean restart
    _sv_lastFrameHash = null;
    _sv_unchangedFrameCount = 0;
    console.log('📴 Screen viewing stopped');
  } catch (error) {
    console.error('❌ stopScreenViewing error:', error);
  }
}

// Adjust the active screen viewing interval when FPS throttle changes.
function adjustScreenViewingIntervalForFps(fps) {
  try {
    if (!fps || !screenViewingIntervalId) return;
    const ms = Math.max(Math.round(1000 / fps), 200);
    if (ms === screenViewingIntervalMs) return; // no change
    screenViewingIntervalMs = ms;
    clearInterval(screenViewingIntervalId);
    // Reuse the existing capture function if present
    if (typeof global._sendScreenViewingScreenshot === 'function') {
      screenViewingIntervalId = setInterval(global._sendScreenViewingScreenshot, screenViewingIntervalMs);
    } else {
      // Fallback: create a lightweight wrapper that triggers the current interval function
      // If no global function exists, just reset to a safe interval and let the next tick handle capture.
      screenViewingIntervalId = setInterval(() => {}, screenViewingIntervalMs);
    }
    logToFile(`Adjusted screen viewing interval to ${screenViewingIntervalMs}ms for ${fps}fps`);
  } catch (e) {
    logToFile('adjustScreenViewingIntervalForFps error: ' + String(e));
  }
}

// ============================================================================ 
// Broadcast Handling
// ============================================================================ 

async function startBroadcast(params) {
  if (isBroadcasting) {
    console.log('⚠️ Already broadcasting');
    return;
  }
  
  console.log('🎥 Starting broadcast...');
  isBroadcasting = true;
  _lastBroadcastParams = params;
  _exitedViaPIN = false; // Reset PIN exit flag when broadcast starts

  // Correct sfuUrl if it points to localhost but we have a real backend server IP.
  // When teacher accesses dashboard via localhost, the backend derives sfuUrl from
  // req.host which gives localhost — unusable for remote agents.
  if (params) {
    // If no sfuUrl provided at all, derive from agent's backendUrl
    if (!params.sfuUrl) {
      const realBackend = _getResolvedBackendUrl();
      try {
        const bUrl = new URL(realBackend);
        params.sfuUrl = `${bUrl.protocol}//${bUrl.hostname}:4002`;
        logToFile(`🔧 Derived sfuUrl from backendUrl: ${params.sfuUrl}`);
      } catch (_) {}
    }
    // If sfuUrl is localhost/127.0.0.1 but we have a real backend IP, correct it
    if (params.sfuUrl && /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(params.sfuUrl)) {
      const realBackend = _getResolvedBackendUrl();
      if (realBackend) {
        try {
          const bUrl = new URL(realBackend);
          if (bUrl.hostname !== 'localhost' && bUrl.hostname !== '127.0.0.1') {
            const sUrl = new URL(params.sfuUrl);
            sUrl.hostname = bUrl.hostname;
            const corrected = sUrl.toString().replace(/\/$/, '');
            logToFile(`🔧 Corrected sfuUrl from ${params.sfuUrl} to ${corrected} (using agent backendUrl hostname)`);
            params.sfuUrl = corrected;
          }
        } catch (e) { logToFile('sfuUrl correction failed: ' + String(e)); }
      }
    }
  }
  
  // Create broadcast window first so the renderer can display an in-window
  // overlay and receive proxy-open events. This avoids creating a separate
  // fallback overlay window before the broadcast window exists.
  createBroadcastWindow();
  try {
    logToFile('Created broadcast window (will send start params once ready)');
  } catch (_) {}

  // When the broadcast window finishes loading, send the start params. Do
  // not wait for the proxy here; the proxy will notify the renderer later
  // via a 'broadcast-proxy-open' IPC event when it becomes available.
  // Buffer broadcast start params so we can send/resend them to the renderer.
  // The renderer's broadcast.js takes time to load (socket.io + mediasoup +
  // broadcast.js scripts); if we send IPC before they're loaded, the message
  // is lost. We use a handshake: the renderer sends 'broadcast-renderer-ready'
  // once its listeners are registered, and we respond with 'start-broadcast'.
  const _pendingStartParams = {
    ...params,
    deviceId,
    deviceName: store.get('deviceName') || require('os').hostname() || deviceId,
    backendUrl,
    wsToken: deviceToken || null,
    proxyAvailable: false
  };

  // Helper to send start-broadcast if window is alive
  const _sendStartBroadcast = (source) => {
    try {
      if (broadcastWindow && !broadcastWindow.isDestroyed()) {
        logToFile(`Sending start-broadcast to renderer (trigger: ${source})`);
        broadcastWindow.webContents.send('start-broadcast', _pendingStartParams);
      }
    } catch (e) { logToFile('Failed to send start-broadcast: ' + String(e)); }
  };

  // Listen for the renderer to signal its handlers are registered
  const _readyHandler = (event) => {
    try {
      // Only accept from the broadcast window
      if (broadcastWindow && !broadcastWindow.isDestroyed() &&
          event.sender === broadcastWindow.webContents) {
        _sendStartBroadcast('broadcast-renderer-ready');
      }
    } catch (e) { logToFile('broadcast-renderer-ready handler error: ' + String(e)); }
  };
  ipcMain.once('broadcast-renderer-ready', _readyHandler);

  if (broadcastWindow && !broadcastWindow.isDestroyed()) {
    // Also try sending after did-finish-load as a backup (in case
    // renderer-ready IPC fires before we register the handler above)
    broadcastWindow.webContents.once('did-finish-load', () => {
      // Small delay to let broadcast.js module code execute after DOM load
      setTimeout(() => _sendStartBroadcast('did-finish-load+250ms'), 250);
    });

    // Last-resort safety: send after generous timeout to cover slow machines
    setTimeout(() => {
      _sendStartBroadcast('safety-timeout-8s');
      // Clean up the once handler if it hasn't fired
      try { ipcMain.removeListener('broadcast-renderer-ready', _readyHandler); } catch (_) {}
    }, 8000);
  }

  // Set up a short deadline for SFU fallback: if the renderer does not
  // signal that SFU connected within 3s, instruct it to fallback to proxy.
  try {
    const sessionIdLocal = params && params.sessionId;
    let sfuTimer = null;

    const sfuHandler = (event, info) => {
      try {
        if (info && info.sessionId && sessionIdLocal && String(info.sessionId) !== String(sessionIdLocal)) {
          // unrelated session - ignore
          return;
        }
        // clear the initial deadline timer and any outstanding probe timers
        if (sfuTimer) { clearTimeout(sfuTimer); sfuTimer = null; }
        try { sfuProbeTimeouts.forEach(t => clearTimeout(t)); } catch (_) {}
        sfuProbeTimeouts = [];
        if (info && info.success) {
          try { logToFile('SFU reported connected within deadline for session ' + (sessionIdLocal || '<unknown>')); } catch (_) {}
          // nothing further to do - keep proxy running in background for resilience
        } else {
          try { logToFile('SFU reported failure - instructing renderer to fallback to proxy for session ' + (sessionIdLocal || '<unknown>')); } catch (_) {}
          try { if (broadcastWindow && !broadcastWindow.isDestroyed()) broadcastWindow.webContents.send('force-proxy', { sessionId: sessionIdLocal, reason: 'sfu_failed' }); } catch (e) { logToFile('Failed to send force-proxy: ' + String(e)); }
        }
      } catch (e) { logToFile('Error handling sfu-status: ' + String(e)); }
    };

    // listen once for the renderer to notify SFU status
    ipcMain.once('sfu-status', sfuHandler);

    // timer to start probe sequence if no SFU success reported in time
    sfuTimer = setTimeout(() => {
      try { logToFile(`SFU connect deadline reached (${SFU_FALLBACK_TIMEOUT_MS}ms) - starting probe sequence for session ${sessionIdLocal || '<unknown>'}`); } catch (_) {}

      const maxProbes = parseInt(process.env.SFU_PROBE_ATTEMPTS || '2', 10);
      const probeIntervalMs = parseInt(process.env.SFU_PROBE_INTERVAL_MS || '2000', 10);
      let probeCount = 0;

      const doProbe = () => {
        probeCount += 1;
        try { logToFile(`SFU probe attempt ${probeCount}/${maxProbes} for session ${sessionIdLocal || '<unknown>'}`); } catch (_) {}
        try { if (broadcastWindow && !broadcastWindow.isDestroyed()) broadcastWindow.webContents.send('probe-sfu', { sessionId: sessionIdLocal }); } catch (e) { logToFile('Failed to send probe-sfu: ' + String(e)); }

        if (probeCount < maxProbes) {
          const id = setTimeout(doProbe, probeIntervalMs);
          sfuProbeTimeouts.push(id);
        } else {
          // probes exhausted - instruct renderer to fallback
          try { logToFile('SFU probes exhausted - instructing renderer to fallback to proxy for session ' + (sessionIdLocal || '<unknown>')); } catch (_) {}
          try { if (broadcastWindow && !broadcastWindow.isDestroyed()) broadcastWindow.webContents.send('force-proxy', { sessionId: sessionIdLocal, reason: 'sfu_probe_failed' }); } catch (e) { logToFile('Failed to send force-proxy after probes: ' + String(e)); }
          try { ipcMain.removeListener('sfu-status', sfuHandler); } catch (e) {}
          try { sfuProbeTimeouts.forEach(t => clearTimeout(t)); } catch (_) {}
          sfuProbeTimeouts = [];
        }
      };

      // schedule first probe immediately
      const first = setTimeout(doProbe, 0);
      sfuProbeTimeouts.push(first);
      // clear the original timer handle
      sfuTimer = null;
    }, SFU_FALLBACK_TIMEOUT_MS);
  } catch (e) {
    logToFile('Failed to setup SFU fallback timer: ' + String(e));
  }

  // Start the broadcast proxy and wait briefly for it to be available so the
  // renderer can receive frames quickly. We still cap waiting using the
  // proxy's internal safety timeout (5s). If the proxy doesn't open, we
  // continue and let the renderer fallback as needed.
  try {
    const sid = params.sessionId || (params && params.sessionId);
    if (sid) {
      try {
        // Prefer websocketUrl from START_BROADCAST params if provided (helps when agent's stored backend is unset)
        const wsBase = params && params.websocketUrl ? params.websocketUrl : undefined;
        const proxyOpened = await startBroadcastProxy(sid, { wsBase }).catch(e => { logToFile('startBroadcastProxy error: ' + String(e)); return false; });
        try { logToFile('startBroadcastProxy returned: ' + String(proxyOpened)); } catch (_) {}
      } catch (e) { logToFile('Failed to start/await broadcast proxy: ' + String(e)); }
    }
  } catch (e) {
    logToFile('Unexpected error while starting broadcast proxy: ' + String(e));
  }

  // Now block input (this will request the renderer to show its in-window
  // overlay, avoiding the fallback overlay window creation when possible).
  blockInput();
}

async function stopBroadcast() {
  console.log('⏹️ Stopping broadcast...');
  
  isBroadcasting = false;
  _lastBroadcastParams = null; // clear so window-close recovery doesn't trigger
  
  // Unblock input
  unblockInput();

  // Close broadcast proxy WebSocket connections
  try { closeBroadcastProxy(); } catch (e) { console.debug('closeBroadcastProxy error:', e.message); }
  try { closeSignalingProxy(); } catch (e) { console.debug('closeSignalingProxy error:', e.message); }
  
  // Close broadcast window
  if (broadcastWindow && !broadcastWindow.isDestroyed()) {
    broadcastWindow.close();
  }
}

// ============================================================================ 
// Input Blocking
// ============================================================================ 

function blockInput() {
  // Allow disabling input blocking during local testing by setting
  // DISABLE_INPUT_BLOCKING=true in the environment. This prevents the
  // global 'Escape' shortcut and robotjs nudging from interfering with
  // automated tests or simulated teacher flows.
  if (process.env.DISABLE_INPUT_BLOCKING === 'true') {
    console.log('Input blocking disabled via DISABLE_INPUT_BLOCKING');
    return;
  }
  if (inputBlocked) return;
  
  console.log('Blocking input...');
  inputBlocked = true;
  
  // Unregister only broadcast shortcuts (preserves exam/mcq/failsafe shortcuts)
  unregisterShortcutsFor('broadcast');
  
  // Register Ctrl+Shift+E to focus the PIN/chat input in the broadcast window
  registerShortcutFor('broadcast', 'CommandOrControl+Shift+E', () => {
    try {
      if (broadcastWindow && !broadcastWindow.isDestroyed()) {
        broadcastWindow.show();
        broadcastWindow.focus();
        broadcastWindow.webContents.executeJavaScript(`
          (function() {
            var input = document.getElementById('chat-input');
            if (input) { input.focus(); input.value = '/pin '; input.setSelectionRange(5, 5); }
          })();
        `).catch(() => {});
      }
    } catch (e) { logToFile('Ctrl+Shift+E handler error: ' + String(e)); }
  });
  
  // On Windows, also block common keyboard shortcuts to prevent user from escaping
  if (process.platform === 'win32') {
    try {
      // Block Alt+Tab, Alt+F4, Windows key, Ctrl+Alt+Del shortcuts
      registerShortcutFor('broadcast', 'Alt+Tab', () => { /* blocked */ });
      registerShortcutFor('broadcast', 'Alt+F4', () => { /* blocked */ });
      registerShortcutFor('broadcast', 'Super', () => { /* blocked */ });
      registerShortcutFor('broadcast', 'CommandOrControl+Alt+Delete', () => { /* blocked */ });
      registerShortcutFor('broadcast', 'CommandOrControl+Shift+Escape', () => { /* blocked */ });
      registerShortcutFor('broadcast', 'Super+D', () => { /* blocked */ });
      registerShortcutFor('broadcast', 'Super+E', () => { /* blocked */ });
      registerShortcutFor('broadcast', 'Super+R', () => { /* blocked */ });
      registerShortcutFor('broadcast', 'Super+Tab', () => { /* blocked */ });
      // Block Alt+Esc (Cycle windows)
      registerShortcutFor('broadcast', 'Alt+Escape', () => { /* blocked */ });
      // Block Ctrl+Esc (Start Menu)
      registerShortcutFor('broadcast', 'CommandOrControl+Escape', () => { /* blocked */ });
      console.log('Windows keyboard shortcuts blocked for view-only broadcast');
    } catch (shortcutErr) {
      console.warn('Failed to register some Windows shortcuts:', shortcutErr.message);
    }
    
    // Disable Task Manager via registry (temporary during broadcast)
    try {
      const disableTaskMgrScript = `
        $ErrorActionPreference = 'SilentlyContinue'
        New-Item -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' -Force | Out-Null
        Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' -Name 'DisableTaskMgr' -Value 1 -Type DWord -Force
      `.replace(/\n/g, ' ');
      executeCommand('powershell -NoProfile -ExecutionPolicy Bypass -Command "' + disableTaskMgrScript + '"', { timeout: 5000 }).catch(e => {
        console.log('Could not disable Task Manager (may require admin):', e.message);
      });
    } catch (tmErr) {
      console.log('Task Manager disable not available:', tmErr.message);
    }
  } else if (process.platform === 'darwin') {
    // macOS-specific shortcuts
    try {
      globalShortcut.register('Command+Tab', () => { /* blocked */ });
      globalShortcut.register('Command+Q', () => { /* blocked */ });
      globalShortcut.register('Command+H', () => { /* blocked */ });
      globalShortcut.register('Command+M', () => { /* blocked */ });
      globalShortcut.register('Command+Space', () => { /* blocked - Spotlight */ });
      globalShortcut.register('Control+Up', () => { /* blocked - Mission Control */ });
      globalShortcut.register('Control+Down', () => { /* blocked */ });
      console.log('macOS keyboard shortcuts blocked for view-only broadcast');
    } catch (shortcutErr) {
      console.warn('Failed to register some macOS shortcuts:', shortcutErr.message);
    }
  } else {
    // Linux-specific shortcuts
    try {
      globalShortcut.register('Alt+Tab', () => { /* blocked */ });
      globalShortcut.register('Alt+F4', () => { /* blocked */ });
      globalShortcut.register('Super', () => { /* blocked */ });
      globalShortcut.register('Alt+F2', () => { /* blocked - Run dialog */ });
      console.log('Linux keyboard shortcuts blocked for view-only broadcast');
    } catch (shortcutErr) {
      console.warn('Failed to register some Linux shortcuts:', shortcutErr.message);
    }
  }
  
  // Make broadcast window capture all mouse/keyboard input
  if (broadcastWindow && !broadcastWindow.isDestroyed()) {
    try {
      // Set window to kiosk mode to prevent escaping
      broadcastWindow.setKiosk(true);
      broadcastWindow.setFullScreen(true);
      broadcastWindow.setAlwaysOnTop(true, 'screen-saver');
      broadcastWindow.focus();
      console.log('Broadcast window set to kiosk mode for view-only');
    } catch (kioskErr) {
      console.warn('Failed to set kiosk mode:', kioskErr.message);
    }
  }
  
  // Block mouse input using platform-specific methods
  if (process.platform === 'win32') {
    // Windows: Use PowerShell to block mouse input via BlockInput API
    try {
      const blockMouseScript = `
        Add-Type -TypeDefinition @'
        using System;
        using System.Runtime.InteropServices;
        public class InputBlocker {
          [DllImport("user32.dll")]
          public static extern bool BlockInput(bool fBlockIt);
        }
'@
        [InputBlocker]::BlockInput($true)
      `.replace(/\n/g, ' ').replace(/'/g, "''");
      
      executeCommand('powershell -NoProfile -ExecutionPolicy Bypass -Command "' + blockMouseScript + '"', { timeout: 3000 }).then(() => {
        console.log('Windows BlockInput enabled - mouse and keyboard blocked');
      }).catch(e => {
        console.log('BlockInput failed (may need admin):', e.message);
      });
    } catch (blockErr) {
      console.log('Could not use Windows BlockInput:', blockErr.message);
    }
  }
  
  // Fallback: Use robotjs to lock mouse position (works on all platforms)
  if (robot) {
    try {
      // Get screen dimensions to center the mouse
      const { screen } = require('electron');
      const primaryDisplay = screen.getPrimaryDisplay();
      const { width, height } = primaryDisplay.workAreaSize;
      const centerX = Math.floor(width / 2);
      const centerY = Math.floor(height / 2);
      
      // Lock mouse to center of screen during broadcast
      inputBlockerInterval = setInterval(() => {
        try {
          // Force mouse to center - prevents any movement
          robot.moveMouse(centerX, centerY);
        } catch (_) {
          // ignore robotjs runtime errors
        }
      }, 50); // More aggressive - every 50ms
      
      console.log('Mouse locked to center of screen');
    } catch (robotErr) {
      console.warn('robotjs mouse lock failed:', robotErr.message);
      inputBlockerInterval = null;
    }
  } else {
    // If robotjs not available, use interval to keep focus on broadcast window
    inputBlockerInterval = setInterval(() => {
      try {
        if (broadcastWindow && !broadcastWindow.isDestroyed()) {
          broadcastWindow.focus();
          broadcastWindow.setAlwaysOnTop(true, 'screen-saver');
        }
      } catch (_) {}
    }, 100);
  }
  
  // Create a fullscreen overlay window to capture input and prevent user actions while broadcasting
  try {
    // If a broadcast window exists, ask it to show an internal overlay instead
    if (broadcastWindow && !broadcastWindow.isDestroyed()) {
      try {
        broadcastWindow.webContents.send('show-input-overlay');
        console.log('🔒 Requested broadcast window to show input overlay (in-window)');
      } catch (e) {
        console.warn('Failed to request in-window overlay, falling back to separate overlay window:', e && e.message ? e.message : e);
      }
    } else {
      // Fallback: create a separate overlay window only when no broadcast window is present
      if (!inputOverlayWindow) {
        inputOverlayWindow = new BrowserWindow({
          width: 800,
          height: 600,
          frame: false,
          transparent: false,
          resizable: false,
          movable: false,
          skipTaskbar: true,
          focusable: true,
          alwaysOnTop: true,
          fullscreen: true,
          kiosk: false,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path.join(__dirname, 'preload.js')
          }
        });
        // Load a simple blank page or a message to the user
        inputOverlayWindow.loadFile(path.join(__dirname, 'renderer', 'broadcast_block.html')).catch(() => {});
        inputOverlayWindow.setAlwaysOnTop(true, 'screen-saver');
        inputOverlayWindow.show();
        inputOverlayWindow.focus();
        console.log('🔒 Input overlay created (fallback window)');
      }
    }
  } catch (err) {
    console.warn('Failed to create input overlay:', err && err.message ? err.message : err);
  }

  console.log('✅ Input blocked');
}

function unblockInput() {
  if (!inputBlocked) return;
  
  console.log('Unblocking input...');
  inputBlocked = false;
  
  // Only unregister broadcast shortcuts (preserves exam/mcq/failsafe shortcuts)
  unregisterShortcutsFor('broadcast');
  if (inputBlockerInterval) {
    clearInterval(inputBlockerInterval);
    inputBlockerInterval = null;
  }
  
  // Re-enable Task Manager and unblock input on Windows
  if (process.platform === 'win32') {
    // CRITICAL: Reverse BlockInput($true) that was set in blockInput()
    // Without this, ALL keyboard + mouse input stays blocked system-wide!
    try {
      const unblockInputPs = `
        Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public class W32Unblock{[DllImport("user32.dll")]public static extern bool BlockInput(bool b);}';
        [W32Unblock]::BlockInput($false)
      `.trim().replace(/\n/g, ' ');
      executeCommand('powershell -NoProfile -ExecutionPolicy Bypass -Command "' + unblockInputPs.replace(/"/g, '\\"') + '"').catch(e => {
        logToFile('WARNING: BlockInput(false) failed: ' + String(e));
      });
    } catch (e) { logToFile('Failed to call BlockInput(false): ' + String(e)); }
    
    // Re-enable Task Manager
    try {
      const enableTaskMgr = `
        Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' -Name 'DisableTaskMgr' -ErrorAction SilentlyContinue
      `.replace(/\n/g, ' ');
      executeCommand('powershell -NoProfile -ExecutionPolicy Bypass -Command "' + enableTaskMgr + '"').catch(() => {});
    } catch (e) {}
  }
  
  // Reset broadcast window from kiosk mode
  if (broadcastWindow && !broadcastWindow.isDestroyed()) {
    try {
      broadcastWindow.setKiosk(false);
      broadcastWindow.setAlwaysOnTop(false);
      console.log('Broadcast window kiosk mode disabled');
    } catch (kioskErr) {
      console.warn('Failed to disable kiosk mode:', kioskErr.message);
    }
  }
  
  // Destroy overlay if present
  try {
    // If broadcast window exists, ask it to hide its internal overlay
    if (broadcastWindow && !broadcastWindow.isDestroyed()) {
      try { broadcastWindow.webContents.send('hide-input-overlay'); } catch (_) {}
    }
    // Close separate overlay window if we created one as a fallback
    if (inputOverlayWindow && !inputOverlayWindow.isDestroyed()) {
      inputOverlayWindow.close();
      inputOverlayWindow = null;
      console.log('Input overlay window removed');
    }
  } catch (err) {
    console.warn('Failed to remove input overlay:', err && err.message ? err.message : err);
  }
  
  console.log('Input unblocked - device interaction restored');
}

// ============================================================================
// PIN Dialog for Broadcast Exit
// ============================================================================

// ============================================================================ 
// Command Handler Implementations
// ============================================================================ 

// Module-level cache for heavy screenshot/image modules (loaded once on first use)
let _cachedScreenshotDesktop = null;
let _cachedSharp = null;
function _getScreenshotDesktop() {
  if (!_cachedScreenshotDesktop) {
    try { _cachedScreenshotDesktop = require('screenshot-desktop'); } catch (e) { _cachedScreenshotDesktop = null; }
  }
  return _cachedScreenshotDesktop;
}
function _getSharp() {
  if (!_cachedSharp) {
    try { _cachedSharp = require('sharp'); } catch (e) { _cachedSharp = null; }
  }
  return _cachedSharp;
}

async function takeScreenshot(params = {}) {
  const startTime = Date.now();
  try {
    const screenshot = _getScreenshotDesktop();
    if (!screenshot) {
      logToFile('screenshot-desktop module not available');
      return { success: false, error: 'Screenshot module not available' };
    }
    
    let img;
    try {
      // On Windows, screenshot-desktop may need specific options
      if (process.platform === 'win32') {
        // Try with default options first
        img = await screenshot({ format: 'png' });
      } else {
        img = await screenshot();
      }
    } catch (captureErr) {
      logToFile('Screenshot capture failed: ' + captureErr.message);
      // Try Electron's native screenshot as fallback
      try {
        const { desktopCapturer } = require('electron');
        const sources = await desktopCapturer.getSources({ 
          types: ['screen'], 
          thumbnailSize: { width: 1920, height: 1080 } 
        });
        if (sources.length > 0) {
          img = sources[0].thumbnail.toPNG();
          logToFile('Used Electron desktopCapturer as fallback');
        } else {
          throw new Error('No screen sources available');
        }
      } catch (electronErr) {
        logToFile('Electron screenshot fallback failed: ' + electronErr.message);
        return { success: false, error: 'Screenshot capture failed: ' + captureErr.message };
      }
    }
    
    logToFile(`Screenshot captured (${img.length} bytes)`);
    
    // Compress/resize screenshot to reduce payload size and honor server-driven config
    let compressed;
    const isThumbnail = params.type === 'thumbnail';
    const thumbSize = (agentConfig && agentConfig.thumbnailSize) || 320;
    const maxWidth = (agentConfig && agentConfig.screenshotMaxWidth) || 1280;
    const quality = (agentConfig && agentConfig.screenshotQuality) || (isThumbnail ? 60 : 75);
    const preferFormat = (agentConfig && agentConfig.screenshotFormat) || 'jpeg'; // 'jpeg' or 'webp'

    try {
      const sharp = _getSharp();
      if (sharp) {
        let pipeline = sharp(img).rotate();
        if (isThumbnail) {
          pipeline = pipeline.resize({ width: thumbSize, fit: 'inside', withoutEnlargement: true });
        } else {
          pipeline = pipeline.resize({ width: maxWidth, fit: 'inside', withoutEnlargement: true });
        }

        if (preferFormat === 'webp') {
          pipeline = pipeline.webp({ quality });
        } else {
          pipeline = pipeline.jpeg({ quality });
        }

        compressed = await pipeline.toBuffer();
      } else {
        compressed = img;
      }
    } catch (sharpErr) {
      logToFile('Sharp compression failed, using raw image: ' + sharpErr.message);
      compressed = img; // Use raw image if sharp fails
    }
    
    const base64 = compressed.toString('base64');
    const compressionRatio = ((1 - compressed.length / img.length) * 100).toFixed(1);
    logToFile(`Screenshot compressed: ${img.length} -> ${compressed.length} bytes (${compressionRatio}% reduction)`);
    
    // Send to backend
    const allowInsecureTLS = store.get('allowInsecureTLS', false);
    const client = createAxiosClient(backendUrl, allowInsecureTLS);
    const token = deviceToken || await getToken();
    if (token) client.defaults.headers['x-device-token'] = token;
    
    // Attach optional command id so server can correlate uploads to commands
    const uploadPayload = {
      data: base64,
      timestamp: Date.now(),
      type: isThumbnail ? 'thumbnail' : 'manual',
      compressed: true
    };
    if (params && params.cmdId) uploadPayload.cmdId = params.cmdId;

    const uploadResp = await client.post(`/api/devices/${deviceId}/screenshot`, uploadPayload);

    // Auto-delete: free screenshot buffers immediately after successful upload
    // to reduce memory pressure on low-RAM lab machines
    img = null;
    compressed = null;
    uploadPayload.data = null;

    const duration = Date.now() - startTime;
    logToFile(`Screenshot uploaded (${duration}ms)`);

    // If a command id was provided, notify server that the command completed
    if (params && params.cmdId) {
      try {
        await client.post(`/api/devices/${deviceId}/commands/${params.cmdId}/complete`);
        console.log(`Reported command ${params.cmdId} as completed to server`);
      } catch (completeErr) {
        logToFile('Failed to report command completion: ' + (completeErr && completeErr.message ? completeErr.message : completeErr));
      }
    }

    return { success: true, duration, uploadResponse: uploadResp && uploadResp.data };
  } catch (error) {
    const duration = Date.now() - startTime;
    console.error(`Screenshot error after ${duration}ms:`, error);
    logToFile('Screenshot error: ' + error.message);
    return { success: false, error: error.message };
  }
}

async function showMessage(params) {
  try {
    const { message, title = 'LabMonitor Message' } = params;
    
    if (!message) {
      logToFile('⚠️ No message content provided');
      return { success: false, error: 'No message content' };
    }
    
    logToFile(`💬 Showing message: "${title}" - "${message.substring(0, 50)}..."`);
    
    // Escape special characters for shell commands
    const escapeForShell = (str) => {
      return str
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"')
        .replace(/'/g, "\\'")
        .replace(/\$/g, '\\$')
        .replace(/`/g, '\\`');
    };
    
    // Create dedicated message window for visibility (don't show hidden admin mainWindow)
    try {
      showMessageWindow({ message, title });
      logToFile('✅ Message window created');
    } catch (err) {
      logToFile(`⚠️ Failed to create message window: ${err.message}`);
    }
    
    // Also show system notification as fallback
    try {
      if (process.platform === 'win32') {
        // Windows: Use multiple methods for reliable notification
        const escapedMessage = escapeForShell(message);
        const escapedTitle = escapeForShell(title);
        
        try {
          // Method 1: PowerShell toast notification (most reliable on Windows 10/11)
          const psToast = `
            [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null;
            [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null;
            $template = '<toast><visual><binding template="ToastText02"><text id="1">${escapedTitle}</text><text id="2">${escapedMessage}</text></binding></visual></toast>';
            $xml = New-Object Windows.Data.Xml.Dom.XmlDocument;
            $xml.LoadXml($template);
            $toast = [Windows.UI.Notifications.ToastNotification]::new($xml);
            [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('LabMonitor').Show($toast)
          `.replace(/\n/g, ' ');
          await executeCommand(`powershell -Command "${psToast}"`, { timeout: 5000 });
          logToFile('Windows toast notification shown');
        } catch (toastErr) {
          logToFile('Toast failed, trying balloon notification: ' + toastErr.message);
          try {
            // Method 2: Balloon notification via NotifyIcon
            const psScript = `Add-Type -AssemblyName System.Windows.Forms; $ni = New-Object System.Windows.Forms.NotifyIcon; $ni.Icon = [System.Drawing.SystemIcons]::Information; $ni.Visible = $true; $ni.BalloonTipTitle = '${escapedTitle}'; $ni.BalloonTipText = '${escapedMessage}'; $ni.ShowBalloonTip(10000); Start-Sleep -Seconds 11; $ni.Dispose()`;
            executeCommand(`powershell -Command "${psScript}"`, { timeout: 15000 }).catch(() => {});
            logToFile('Windows balloon notification shown');
          } catch (balloonErr) {
            logToFile('Balloon failed, trying msg command: ' + balloonErr.message);
            try {
              // Method 3: msg command (works in user sessions)
              const username = process.env.USERNAME || '*';
              await executeCommand(`msg ${username} /TIME:10 "${escapedMessage}"`, { timeout: 3000 });
              logToFile('Windows msg notification shown');
            } catch (msgErr) {
              logToFile('All Windows notification methods failed: ' + msgErr.message);
            }
          }
        }
      } else if (process.platform === 'darwin') {
        // macOS: Use osascript with proper escaping
        const escapedMessage = message.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const escapedTitle = title.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        await executeCommand(`osascript -e 'display notification "${escapedMessage}" with title "${escapedTitle}"'`, { timeout: 3000 });
        logToFile('✅ macOS notification shown');
      } else {
        // Linux: Use notify-send
        const escapedMessage = escapeForShell(message);
        const escapedTitle = escapeForShell(title);
        await executeCommand(`notify-send "${escapedTitle}" "${escapedMessage}"`, { timeout: 3000 });
        logToFile('✅ Linux notification shown');
      }
    } catch (notifError) {
      logToFile(`⚠️ System notification failed: ${notifError.message}`);
    }
    
    return { success: true, method: 'multi-channel' };
  } catch (error) {
    logToFile(`❌ Show message error: ${error.message}`);
    return { success: false, error: error.message };
  }
}

async function lockScreen() {
  try {
    logToFile('🔒 Attempting to lock screen...');
    
    // Show immediate visual feedback
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.send('show-lockdown-overlay', {
          message: 'Screen is being locked by administrator',
          icon: '🔒'
        });
      } catch (e) {
        logToFile('Failed to show lockdown overlay: ' + (e && e.message ? e.message : String(e)));
      }
    }
    
    let lockResult = { success: false, method: null, error: null };
    const cmdOptions = { timeout: 8000 }; // Increased timeout
    
    if (process.platform === 'win32') {
      // Windows: Try multiple methods
      const winMethods = [
        { name: 'rundll32', cmd: 'rundll32.exe user32.dll,LockWorkStation' },
        { name: 'powershell', cmd: 'powershell -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState(\'Suspend\', $false, $false)"' },
        { name: 'tsdiscon', cmd: 'tsdiscon' } // Remote desktop disconnect
      ];
      
      for (const method of winMethods) {
        try {
          await executeCommand(method.cmd, cmdOptions);
          lockResult = { success: true, method: method.name, error: null };
          logToFile(`🔒 Screen locked successfully (Windows - ${method.name})`);
          break;
        } catch (err) {
          logToFile(`⚠️ Windows lock method ${method.name} failed: ${err.message}`);
          lockResult.error = err.message;
        }
      }
      
      if (!lockResult.success) {
        throw new Error(`All Windows lock methods failed. Last error: ${lockResult.error}`);
      }
      
    } else if (process.platform === 'darwin') {
      // macOS: Try multiple methods with OS version detection
      const macMethods = [
        { name: 'pmset', cmd: 'pmset displaysleepnow' },
        { name: 'osascript', cmd: 'osascript -e \'tell application "System Events" to keystroke "q" using {command down, control down}\'' },
        { name: 'CGSession', cmd: '/System/Library/CoreServices/Menu\\ Extras/User.menu/Contents/Resources/CGSession -suspend' }
      ];
      
      for (const method of macMethods) {
        try {
          await executeCommand(method.cmd, cmdOptions);
          lockResult = { success: true, method: method.name, error: null };
          logToFile(`🔒 Screen locked successfully (macOS - ${method.name})`);
          break;
        } catch (err) {
          logToFile(`⚠️ macOS lock method ${method.name} failed: ${err.message}`);
          lockResult.error = err.message;
        }
      }
      
      if (!lockResult.success) {
        throw new Error(`All macOS lock methods failed. Last error: ${lockResult.error}`);
      }
      
    } else {
      // Linux: Try multiple methods for different desktop environments
      const linuxMethods = [
        { name: 'loginctl', cmd: 'loginctl lock-session', de: 'systemd' },
        { name: 'gnome-screensaver', cmd: 'gnome-screensaver-command -l', de: 'GNOME' },
        { name: 'xdg-screensaver', cmd: 'xdg-screensaver lock', de: 'generic' },
        { name: 'dm-tool', cmd: 'dm-tool lock', de: 'LightDM' },
        { name: 'xscreensaver', cmd: 'xscreensaver-command -lock', de: 'XScreensaver' },
        { name: 'qdbus', cmd: 'qdbus org.freedesktop.ScreenSaver /ScreenSaver Lock', de: 'KDE' },
        { name: 'cinnamon', cmd: 'cinnamon-screensaver-command -l', de: 'Cinnamon' },
        { name: 'mate', cmd: 'mate-screensaver-command -l', de: 'MATE' }
      ];
      
      for (const method of linuxMethods) {
        try {
          await executeCommand(method.cmd, cmdOptions);
          lockResult = { success: true, method: `${method.name} (${method.de})`, error: null };
          logToFile(`🔒 Screen locked successfully (Linux - ${method.name})`);
          break;
        } catch (err) {
          logToFile(`⚠️ Linux lock method ${method.name} failed: ${err.message}`);
          lockResult.error = err.message;
        }
      }
      
      if (!lockResult.success) {
        throw new Error(`All Linux lock methods failed. Last error: ${lockResult.error}`);
      }
    }
    
    // Return result for command tracking
    return lockResult;
    
  } catch (error) {
    logToFile(`❌ Lock screen error: ${error.message}`);
    
    // Show detailed error feedback to user
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.send('show-notification', {
          type: 'error',
          message: 'Failed to lock screen: ' + error.message,
          duration: 5000
        });
      } catch (e) {
        // Ignore notification error
      }
    }
    
    // Return failure result
    return { success: false, method: null, error: error.message };
  }
}

async function shutdownSystem(params = {}) {
  try {
    const delay = params.delay || 30; // Default 30 second countdown
    const force = params.force || false;
    const message = params.message || 'System shutdown initiated by administrator';
    
    logToFile(`🔌 Initiating system shutdown (delay: ${delay}s, force: ${force})...`);
    
    // Show shutdown countdown overlay to user (standalone window — not the admin mainWindow)
    try {
      const canCancel = !force;
      const countdownHtml = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>System Shutdown</title>
<style>
*{margin:0;padding:0;box-sizing:border-box;}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#1a1a2e;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;overflow:hidden;}
.container{text-align:center;padding:40px;}
.icon{font-size:64px;margin-bottom:20px;}
h1{font-size:24px;color:#e74c3c;margin-bottom:12px;}
p{font-size:14px;color:#aaa;margin-bottom:24px;max-width:400px;}
.countdown{font-size:72px;font-weight:700;color:#e74c3c;margin:20px 0;font-variant-numeric:tabular-nums;}
.cancel-btn{padding:12px 32px;border:2px solid #555;background:transparent;color:#fff;border-radius:8px;cursor:pointer;font-size:14px;display:${canCancel ? 'inline-block' : 'none'};}
.cancel-btn:hover{background:#333;border-color:#888;}
</style></head><body>
<div class="container">
<div class="icon">⚠️</div>
<h1>System Shutting Down</h1>
<p>${message.replace(/</g,'&lt;').replace(/>/g,'&gt;')}</p>
<div class="countdown" id="cd">${delay}</div>
${canCancel ? '<button class="cancel-btn" onclick="window.close()">Cancel</button>' : ''}
</div>
<script>
let s=${delay};const el=document.getElementById('cd');
const t=setInterval(()=>{s--;if(s<=0){clearInterval(t);el.textContent='0';}else{el.textContent=s;}},1000);
</script></body></html>`;

      const countdownWin = new BrowserWindow({
        width: 500,
        height: 380,
        frame: false,
        transparent: false,
        alwaysOnTop: true,
        center: true,
        resizable: false,
        movable: false,
        minimizable: false,
        closable: canCancel,
        skipTaskbar: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
      });
      countdownWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(countdownHtml));
      countdownWin.show();

      // Auto-close when shutdown executes
      setTimeout(() => {
        try { if (countdownWin && !countdownWin.isDestroyed()) countdownWin.close(); } catch (_) {}
      }, (delay + 2) * 1000);
    } catch (e) {
      logToFile('Failed to show shutdown countdown window: ' + String(e));
    }
    
    // Save any pending data before shutdown
    try {
      if (store) {
        store.set('lastShutdownTime', Date.now());
        store.set('shutdownInitiatedBy', 'remote-command');
      }
    } catch (e) {
      logToFile('Failed to save shutdown metadata: ' + String(e));
    }
    
    let cmd = '';
    let cmdOptions = { timeout: 10000 };
    
    if (process.platform === 'win32') {
      // Windows: shutdown command with delay
      // /s = shutdown, /t = time in seconds, /f = force close apps
      cmd = `shutdown /s /t ${delay}`;
      if (force) {
        cmd += ' /f';
      }
      if (message) {
        cmd += ` /c "${message.replace(/"/g, '\\"')}"`;
      }
      
    } else if (process.platform === 'darwin') {
      // macOS: shutdown command
      // Note: macOS requires admin privileges for shutdown
      if (delay > 0) {
        // macOS 'shutdown -h +N' takes minutes; for sub-minute precision use sleep
        const delayMinutes = Math.ceil(delay / 60);
        if (delayMinutes < 1) {
          cmd = `sleep ${delay} && shutdown -h now`;
        } else {
          cmd = `shutdown -h +${delayMinutes}`;
        }
      } else {
        cmd = 'shutdown -h now';
      }
      
    } else {
      // Linux: shutdown command
      // Most modern Linux uses systemd
      if (delay > 0) {
        // Linux 'shutdown -h +N' takes minutes; for sub-minute precision use sleep
        const delayMinutes = Math.ceil(delay / 60);
        if (delayMinutes < 1) {
          cmd = `sleep ${delay} && shutdown -h now`;
        } else {
          cmd = `shutdown -h +${delayMinutes}`;
        }
      } else {
        cmd = 'shutdown -h now';
      }
      
      // Alternative: use systemctl for systemd systems
      if (force && delay === 0) {
        cmd = 'systemctl poweroff --force --force'; // Force immediate poweroff
      }
    }
    
    // Execute shutdown command
    await executeCommand(cmd, cmdOptions);
    logToFile(`🔌 System shutdown command executed successfully (${cmd})`);
    
    // Notify backend of shutdown
    try {
      const allowInsecureTLS = store.get('allowInsecureTLS', false);
      const client = createAxiosClient(backendUrl, allowInsecureTLS);
      const token = deviceToken || await getToken();
      if (token) client.defaults.headers['x-device-token'] = token;
      
      await client.post(`/api/devices/${deviceId}/status`, {
        status: 'shutting_down',
        timestamp: Date.now(),
        shutdownDelay: delay
      });
    } catch (e) {
      logToFile('Failed to notify backend of shutdown: ' + String(e));
    }
    
  } catch (error) {
    logToFile(`❌ Shutdown error: ${error.message}`);
    
    // Show error feedback
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.send('show-notification', {
          type: 'error',
          message: 'Failed to shutdown system: ' + error.message
        });
      } catch (e) {
        // Ignore notification error
      }
    }
    
    throw error; // Re-throw for command tracking
  }
}

async function cancelShutdown() {
  try {
    logToFile('🛑 Attempting to cancel system shutdown...');
    
    let cmd = '';
    
    if (process.platform === 'win32') {
      // Windows: abort shutdown
      cmd = 'shutdown /a';
    } else if (process.platform === 'darwin') {
      // macOS: kill shutdown process
      cmd = 'killall shutdown';
    } else {
      // Linux: cancel shutdown
      cmd = 'shutdown -c';
    }
    
    await executeCommand(cmd, { timeout: 5000 });
    logToFile('🛑 System shutdown cancelled successfully.');
    
    // Notify user
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('shutdown-cancelled');
      mainWindow.webContents.send('show-notification', {
        type: 'success',
        message: 'System shutdown has been cancelled'
      });
    }
    
  } catch (error) {
    logToFile(`❌ Cancel shutdown error: ${error.message}`);
    throw error;
  }
}

async function killProcess(params) {
  try {
    const { process_name } = params;
    if (!process_name) {
      logToFile('killProcess: no process_name provided');
      return;
    }
    // Sanitize process name to prevent command injection
    const safeName = String(process_name).replace(/[;&|`$"'<>]/g, '');
    let cmd = '';
    if (process.platform === 'win32') {
      // taskkill requires .exe suffix for image name matching
      const exeName = safeName.toLowerCase().endsWith('.exe') ? safeName : `${safeName}.exe`;
      cmd = `taskkill /F /T /IM "${exeName}"`;
    } else {
      // pkill -fi for case-insensitive full command line match
      cmd = `pkill -9 -fi "${safeName}"`;
    }
    await executeCommand(cmd);
    logToFile(`💀 Process killed: ${process_name}`);
  } catch (error) {
    logToFile(`❌ Kill process error: ${error.message}`);
  }
}

// Process block enforcement watchdog
let _processBlockWatchdog = null;

function _startProcessBlockWatchdog() {
  if (_processBlockWatchdog) return;
  _processBlockWatchdog = setInterval(async () => {
    try {
      const blocked = store.get('blockedProcesses', []);
      if (blocked.length === 0) {
        _stopProcessBlockWatchdog();
        return;
      }
      for (const procName of blocked) {
        try {
          const safeName = String(procName).replace(/[;&|`$"'<>]/g, '');
          if (process.platform === 'win32') {
            const exeName = safeName.toLowerCase().endsWith('.exe') ? safeName : `${safeName}.exe`;
            await executeCommand(`taskkill /F /T /IM "${exeName}"`, { timeout: 3000 });
          } else {
            await executeCommand(`pkill -9 -fi "${safeName}"`, { timeout: 3000 });
          }
        } catch (_) { /* process not running — expected */ }
      }
    } catch (e) { console.error('Process block watchdog error:', e.message); }
  }, 3000);
}

function _stopProcessBlockWatchdog() {
  if (_processBlockWatchdog) {
    clearInterval(_processBlockWatchdog);
    _processBlockWatchdog = null;
  }
}

async function blockProcess(params) {
  try {
    const { process_name } = params;
    
    // Store blocked process in config
    const blockedProcesses = store.get('blockedProcesses', []);
    if (!blockedProcesses.includes(process_name)) {
      blockedProcesses.push(process_name);
      store.set('blockedProcesses', blockedProcesses);
    }
    
    // Kill immediately then start enforcement watchdog
    await killProcess({ process_name }).catch(() => {});
    _startProcessBlockWatchdog();
    
    console.log(`🚫 Process blocked: ${process_name}`);
  } catch (error) {
    console.error('❌ Block process error:', error);
  }
}

async function unblockProcess(params) {
  try {
    const { process_name } = params;
    
    // Remove from blocked processes
    const blockedProcesses = store.get('blockedProcesses', []);
    const filtered = blockedProcesses.filter(p => p !== process_name);
    store.set('blockedProcesses', filtered);
    
    // Stop watchdog if no more blocked processes
    if (filtered.length === 0) {
      _stopProcessBlockWatchdog();
    }
    
    console.log(`✅ Process unblocked: ${process_name}`);
  } catch (error) {
    console.error('❌ Unblock process error:', error);
  }
}

async function blockWebsites(params) {
  try {
    const { blocklist } = params;
    if (!Array.isArray(blocklist) || blocklist.length === 0) {
      logToFile('No websites to block');
      return { success: false, error: 'No websites provided' };
    }
    
    logToFile('Blocking websites: ' + blocklist.join(', '));
    
    if (process.platform === 'win32') {
      // Windows - Try multiple methods
      let blocked = 0;
      
      // Method 1: Try hosts file modification
      const hostsPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts');
      let hostsSuccess = false;
      
      try {
        // Read current hosts file
        let hostsContent = fs.readFileSync(hostsPath, 'utf8');
        
        // Add LabMonitor marker and blocked sites
        const marker = '# LabMonitor Blocked Sites';
        const newEntries = [];
        
        for (const site of blocklist) {
          const domain = site.trim();
          if (!domain) continue;
          
          // Support wildcards like *.google.com -> google.com and www.google.com
          if (domain.startsWith('*.')) {
            const baseDomain = domain.substring(2);
            if (!hostsContent.includes('127.0.0.1 ' + baseDomain)) {
              newEntries.push('127.0.0.1 ' + baseDomain);
            }
            if (!hostsContent.includes('127.0.0.1 www.' + baseDomain)) {
              newEntries.push('127.0.0.1 www.' + baseDomain);
            }
          } else {
            if (!hostsContent.includes('127.0.0.1 ' + domain)) {
              newEntries.push('127.0.0.1 ' + domain);
            }
            // Also block www variant
            if (!domain.startsWith('www.') && !hostsContent.includes('127.0.0.1 www.' + domain)) {
              newEntries.push('127.0.0.1 www.' + domain);
            }
          }
        }
        
        if (newEntries.length > 0) {
          // Add entries to hosts file
          if (!hostsContent.includes(marker)) {
            hostsContent += '\n\n' + marker + '\n';
          }
          hostsContent += newEntries.join('\n') + '\n';
          
          // Method 1: Try direct write first (fastest — works when agent runs elevated)
          try {
            fs.writeFileSync(hostsPath, hostsContent, 'utf8');
            hostsSuccess = true;
            blocked = newEntries.length;
            logToFile('Hosts file updated via direct write');
          } catch (directErr) {
            logToFile('Direct hosts write failed: ' + directErr.message);
          }
          
          // Method 2: Try PowerShell copy
          if (!hostsSuccess) {
            const tempFile = path.join(app.getPath('temp'), 'labmonitor_hosts_temp.txt');
            fs.writeFileSync(tempFile, hostsContent, 'utf8');
            
            const psScript = `
              $ErrorActionPreference = 'SilentlyContinue'
              Copy-Item -Path '${tempFile.replace(/\\/g, '\\\\')}' -Destination '${hostsPath.replace(/\\/g, '\\\\')}' -Force
              if ($?) { exit 0 } else { exit 1 }
            `.replace(/\n/g, ' ');
            
            try {
              await executeCommand('powershell -Command "' + psScript + '"', { timeout: 5000 });
              hostsSuccess = true;
              blocked = newEntries.length;
              logToFile('Hosts file updated via PowerShell');
            } catch (psErr) {
              logToFile('PowerShell hosts update failed, trying with elevation: ' + psErr.message);
              // Try with UAC elevation
              try {
                const tempPathEscaped = tempFile.replace(/\\/g, '\\\\').replace(/'/g, "''");
                const hostsPathEscaped = hostsPath.replace(/\\/g, '\\\\').replace(/'/g, "''");
                const elevatedScript = 'Start-Process powershell -Verb RunAs -Wait -ArgumentList "-Command Copy-Item -Path \'' + tempPathEscaped + '\' -Destination \'' + hostsPathEscaped + '\' -Force"';
                await executeCommand('powershell -Command "' + elevatedScript + '"', { timeout: 15000 });
                hostsSuccess = true;
                blocked = newEntries.length;
                logToFile('Hosts file updated with UAC elevation');
              } catch (elevErr) {
                logToFile('Elevated hosts update failed: ' + elevErr.message);
              }
            }
            
            // Cleanup temp file
            try { fs.unlinkSync(tempFile); } catch (_) {}
          }
        } else {
          hostsSuccess = true;
          logToFile('All websites already blocked in hosts file');
        }
      } catch (readError) {
        logToFile('Cannot read hosts file: ' + readError.message);
      }
      
      // Method 2: Try Windows Firewall rules as fallback
      if (!hostsSuccess) {
        logToFile('Trying Windows Firewall as fallback...');
        try {
          for (const site of blocklist) {
            const domain = site.trim().replace('*.', '');
            if (!domain) continue;
            
            // Create outbound firewall rule to block the domain
            const ruleName = 'LabMonitor_Block_' + domain.replace(/[^a-zA-Z0-9]/g, '_');
            const firewallCmd = 'netsh advfirewall firewall add rule name="' + ruleName + '" dir=out action=block remotehost=' + domain + ' enable=yes';
            
            try {
              await executeCommand(firewallCmd, { timeout: 5000 });
              blocked++;
              logToFile('Firewall rule created for: ' + domain);
            } catch (fwErr) {
              logToFile('Firewall rule failed for ' + domain + ': ' + fwErr.message);
            }
          }
        } catch (fwError) {
          logToFile('Firewall blocking failed: ' + fwError.message);
        }
      }
      
      // Flush DNS cache
      try {
        await executeCommand('ipconfig /flushdns', { timeout: 5000 });
        logToFile('DNS cache flushed');
      } catch (flushError) {
        logToFile('Failed to flush DNS: ' + flushError.message);
      }
      
      // Store blocked sites for unblock operation
      const currentBlocked = store.get('blocked_websites') || [];
      store.set('blocked_websites', [...new Set([...currentBlocked, ...blocklist])]);
      
      if (blocked > 0) {
        logToFile('Blocked ' + blocked + ' website entries');
        return { success: true, blocked: blocked };
      } else {
        return { success: false, error: 'Failed to block websites - requires administrator privileges' };
      }
      
    } else if (process.platform === 'darwin') {
      // macOS hosts file
      const hostsPath = '/etc/hosts';
      const marker = '# LabMonitor Blocked Sites';
      
      try {
        let hostsContent = fs.readFileSync(hostsPath, 'utf8');
        const newEntries = [];
        
        for (const site of blocklist) {
          const domain = site.trim();
          if (!domain) continue;
          // Support wildcards like *.google.com -> google.com and www.google.com
          if (domain.startsWith('*.')) {
            const baseDomain = domain.substring(2);
            if (!hostsContent.includes('127.0.0.1 ' + baseDomain)) {
              newEntries.push('127.0.0.1 ' + baseDomain);
            }
            if (!hostsContent.includes('127.0.0.1 www.' + baseDomain)) {
              newEntries.push('127.0.0.1 www.' + baseDomain);
            }
          } else {
            if (!hostsContent.includes('127.0.0.1 ' + domain)) {
              newEntries.push('127.0.0.1 ' + domain);
            }
            // Also block www variant
            if (!domain.startsWith('www.') && !hostsContent.includes('127.0.0.1 www.' + domain)) {
              newEntries.push('127.0.0.1 www.' + domain);
            }
          }
        }
        
        if (newEntries.length > 0) {
          if (!hostsContent.includes(marker)) {
            hostsContent += `\n\n${marker}\n`;
          }
          hostsContent += newEntries.join('\n') + '\n';
          
          const tempFile = path.join(app.getPath('temp'), 'labmonitor_hosts_temp.txt');
          fs.writeFileSync(tempFile, hostsContent, 'utf8');
          
          // Try multiple methods to write hosts file (agent may or may not have root)
          let writeSuccess = false;
          
          // Method 1: Try osascript with admin privileges (shows native macOS auth dialog)
          try {
            const escapedTemp = tempFile.replace(/'/g, "'\\''");
            const escapedHosts = hostsPath.replace(/'/g, "'\\''");
            await executeCommand(`osascript -e 'do shell script "cp '"'"'${escapedTemp}'"'"' '"'"'${escapedHosts}'"'"'" with administrator privileges'`, { timeout: 30000 });
            writeSuccess = true;
            logToFile('Hosts file updated via osascript admin privileges');
          } catch (e1) {
            logToFile('osascript admin method failed: ' + e1.message);
          }
          
          // Method 2: Try sudo (works if agent runs as root or NOPASSWD sudo is configured)
          if (!writeSuccess) {
            try {
              await executeCommand(`sudo -n cp "${tempFile}" "${hostsPath}"`, { timeout: 5000 });
              writeSuccess = true;
              logToFile('Hosts file updated via sudo -n');
            } catch (e2) {
              logToFile('sudo -n method failed: ' + e2.message);
            }
          }
          
          // Method 3: Direct write (works if agent process has write access to /etc/hosts)
          if (!writeSuccess) {
            try {
              fs.writeFileSync(hostsPath, hostsContent, 'utf8');
              writeSuccess = true;
              logToFile('Hosts file updated via direct write');
            } catch (e3) {
              logToFile('Direct write method failed: ' + e3.message);
            }
          }
          
          try { fs.unlinkSync(tempFile); } catch (_) {}
          
          if (writeSuccess) {
            // Flush DNS cache
            await executeCommand('dscacheutil -flushcache', { timeout: 5000 }).catch(() => {});
            await executeCommand('sudo -n killall -HUP mDNSResponder', { timeout: 5000 }).catch(() => {});
            logToFile(`✅ Blocked ${newEntries.length} websites on macOS`);
          } else {
            logToFile('❌ All hosts file write methods failed — cannot block websites without elevated privileges');
            store.set('blocked_websites', [...new Set([...(store.get('blocked_websites') || []), ...blocklist])]);
            return { success: false, error: 'Failed to write hosts file — requires administrator privileges' };
          }
        }
        
        store.set('blocked_websites', [...new Set([...(store.get('blocked_websites') || []), ...blocklist])]);
        return { success: true, blocked: newEntries.length };
      } catch (error) {
        logToFile(`❌ macOS block failed: ${error.message}`);
        return { success: false, error: error.message };
      }
      
    } else {
      // Linux/Ubuntu hosts file
      const hostsPath = '/etc/hosts';
      const marker = '# LabMonitor Blocked Sites';
      
      try {
        let hostsContent = fs.readFileSync(hostsPath, 'utf8');
        const newEntries = [];
        
        for (const site of blocklist) {
          const domain = site.trim();
          if (!domain) continue;
          // Support wildcards like *.google.com
          if (domain.startsWith('*.')) {
            const baseDomain = domain.substring(2);
            if (!hostsContent.includes('127.0.0.1 ' + baseDomain)) {
              newEntries.push('127.0.0.1 ' + baseDomain);
            }
            if (!hostsContent.includes('127.0.0.1 www.' + baseDomain)) {
              newEntries.push('127.0.0.1 www.' + baseDomain);
            }
          } else {
            if (!hostsContent.includes('127.0.0.1 ' + domain)) {
              newEntries.push('127.0.0.1 ' + domain);
            }
            // Also block www variant
            if (!domain.startsWith('www.') && !hostsContent.includes('127.0.0.1 www.' + domain)) {
              newEntries.push('127.0.0.1 www.' + domain);
            }
          }
        }
        
        if (newEntries.length > 0) {
          if (!hostsContent.includes(marker)) {
            hostsContent += `\n\n${marker}\n`;
          }
          hostsContent += newEntries.join('\n') + '\n';
          
          const tempFile = path.join(app.getPath('temp'), 'labmonitor_hosts_temp.txt');
          fs.writeFileSync(tempFile, hostsContent, 'utf8');
          
          // Try multiple methods to write hosts file
          let writeSuccess = false;
          
          // Method 1: pkexec (PolicyKit GUI elevation for Linux desktop)
          try {
            await executeCommand(`pkexec cp "${tempFile}" "${hostsPath}"`, { timeout: 30000 });
            writeSuccess = true;
            logToFile('Hosts file updated via pkexec');
          } catch (e1) {
            logToFile('pkexec method failed: ' + (e1.message || ''));
          }
          
          // Method 2: sudo -n (works if NOPASSWD configured or agent runs as root)
          if (!writeSuccess) {
            try {
              await executeCommand(`sudo -n cp "${tempFile}" "${hostsPath}"`, { timeout: 5000 });
              writeSuccess = true;
              logToFile('Hosts file updated via sudo -n');
            } catch (e2) {
              logToFile('sudo -n method failed: ' + (e2.message || ''));
            }
          }
          
          // Method 3: tee via sudo -n (alternative write method)
          if (!writeSuccess) {
            try {
              await executeCommand(`cat "${tempFile}" | sudo -n tee "${hostsPath}" > /dev/null`, { timeout: 5000 });
              writeSuccess = true;
              logToFile('Hosts file updated via sudo tee');
            } catch (e3) {
              logToFile('sudo tee method failed: ' + (e3.message || ''));
            }
          }
          
          // Method 4: Direct write (works if agent has write permissions)
          if (!writeSuccess) {
            try {
              fs.writeFileSync(hostsPath, hostsContent, 'utf8');
              writeSuccess = true;
              logToFile('Hosts file updated via direct write');
            } catch (e4) {
              logToFile('Direct write method failed: ' + (e4.message || ''));
            }
          }
          
          try { fs.unlinkSync(tempFile); } catch (_) {}
          
          if (writeSuccess) {
            // Flush DNS cache (try multiple methods for different Linux distros)
            await executeCommand('sudo -n systemctl restart systemd-resolved', { timeout: 5000 }).catch(() => {});
            await executeCommand('sudo -n resolvectl flush-caches', { timeout: 3000 }).catch(() => {});
            await executeCommand('sudo -n service nscd restart', { timeout: 3000 }).catch(() => {});
            logToFile(`✅ Blocked ${newEntries.length} websites on Linux`);
          } else {
            // Fallback: try iptables-based blocking
            logToFile('All hosts file write methods failed, trying iptables...');
            let iptablesBlocked = 0;
            for (const site of blocklist) {
              const domain = site.trim().replace(/^\*\./, '');
              if (!domain) continue;
              try {
                // Resolve domain to IPs and block via iptables
                const resolveCmd = `dig +short ${domain} A 2>/dev/null | head -5`;
                const ips = await new Promise((resolve) => {
                  require('child_process').exec(resolveCmd, { timeout: 3000 }, (err, stdout) => {
                    resolve(err ? '' : stdout);
                  });
                });
                for (const ip of (ips || '').split('\n').filter(Boolean)) {
                  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip.trim())) {
                    try {
                      await executeCommand(`sudo -n iptables -A OUTPUT -d ${ip.trim()} -j DROP`, { timeout: 3000 });
                      iptablesBlocked++;
                    } catch (_) {}
                  }
                }
              } catch (_) {}
            }
            if (iptablesBlocked > 0) {
              logToFile(`✅ Blocked ${iptablesBlocked} IPs via iptables`);
            } else {
              logToFile('❌ All blocking methods failed');
              store.set('blocked_websites', [...new Set([...(store.get('blocked_websites') || []), ...blocklist])]);
              return { success: false, error: 'Failed to block — requires elevated privileges' };
            }
          }
        }
        
        store.set('blocked_websites', [...new Set([...(store.get('blocked_websites') || []), ...blocklist])]);
        return { success: true, blocked: newEntries.length };
      } catch (error) {
        logToFile(`❌ Linux block failed: ${error.message}`);
        return { success: false, error: error.message };
      }
    }
  } catch (error) {
    logToFile(`❌ Block websites error: ${error.message}`);
    return { success: false, error: error.message };
  }
}

async function unblockWebsites(params) {
  try {
    const { unblocklist } = params || {};
    const blockedSites = store.get('blocked_websites') || [];
    
    if (!unblocklist || unblocklist.length === 0) {
      logToFile('⚠️ No websites specified for unblock, removing all LabMonitor blocks');
    }
    
    const sitesToUnblock = unblocklist && unblocklist.length > 0 ? unblocklist : blockedSites;
    
    if (sitesToUnblock.length === 0) {
      logToFile('ℹ️ No blocked websites to remove');
      return { success: true, message: 'No blocked websites' };
    }
    
    logToFile(`✅ Unblocking websites: ${sitesToUnblock.join(', ')}`);
    
    if (process.platform === 'win32') {
      const hostsPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts');
      
      try {
        let hostsContent = fs.readFileSync(hostsPath, 'utf8');
        const lines = hostsContent.split('\n');
        const filteredLines = [];
        let removedCount = 0;
        
        for (const line of lines) {
          let shouldKeep = true;
          
          // Remove lines that block our specified sites
          for (const site of sitesToUnblock) {
            const domain = site.trim().replace(/^\*\./, ''); // Remove wildcard
            if (line.includes(`127.0.0.1 ${domain}`) || line.includes(`127.0.0.1 www.${domain}`)) {
              shouldKeep = false;
              removedCount++;
              break;
            }
          }
          
          if (shouldKeep) {
            filteredLines.push(line);
          }
        }
        
        if (removedCount === 0) {
          logToFile('ℹ️ No matching entries found in hosts file');
          return { success: true, message: 'No entries to remove' };
        }
        
        const newContent = filteredLines.join('\n');
        
        // Try direct write first (fastest when agent runs elevated)
        let writeSuccess = false;
        try {
          fs.writeFileSync(hostsPath, newContent, 'utf8');
          writeSuccess = true;
          logToFile('✅ Hosts file updated (unblocked) - direct write');
        } catch (directErr) {
          logToFile('Direct write failed, trying elevated: ' + directErr.message);
        }
        
        if (!writeSuccess) {
          try {
            const tempFile = path.join(app.getPath('temp'), 'labmonitor_hosts_temp.txt');
            fs.writeFileSync(tempFile, newContent, 'utf8');
            
            const psCommand = `Start-Process powershell -Verb RunAs -ArgumentList "-Command \\"Copy-Item -Path '${tempFile}' -Destination '${hostsPath}' -Force\\"" -Wait`;
            await executeCommand(`powershell -Command "${psCommand}"`, { timeout: 10000 });
            
            logToFile('✅ Hosts file updated (unblocked) with elevation');
            try { fs.unlinkSync(tempFile); } catch (_) {}
          } catch (writeError) {
            logToFile('❌ All unblock write methods failed: ' + writeError.message);
          }
        }
        
        // Flush DNS
        await executeCommand('ipconfig /flushdns', { timeout: 5000 }).catch(() => {});
        
        // Also remove any firewall rules created by blockWebsites
        for (const site of sitesToUnblock) {
          const domain = site.trim().replace(/^\*\./, '');
          if (!domain) continue;
          const ruleName = 'LabMonitor_Block_' + domain.replace(/[^a-zA-Z0-9]/g, '_');
          try {
            await executeCommand(`netsh advfirewall firewall delete rule name="${ruleName}"`, { timeout: 3000 }).catch(() => {});
          } catch (_) {}
          // Also try www variant
          const wwwRuleName = 'LabMonitor_Block_www_' + domain.replace(/[^a-zA-Z0-9]/g, '_');
          try {
            await executeCommand(`netsh advfirewall firewall delete rule name="${wwwRuleName}"`, { timeout: 3000 }).catch(() => {});
          } catch (_) {}
        }
        
        // Update stored list
        const remaining = blockedSites.filter(site => !sitesToUnblock.includes(site));
        store.set('blocked_websites', remaining);
        
        logToFile(`✅ Unblocked ${removedCount} website entries`);
        return { success: true, unblocked: removedCount };
      } catch (error) {
        logToFile(`❌ Failed to unblock: ${error.message}`);
        return { success: false, error: error.message };
      }
    } else if (process.platform === 'darwin') {
      // macOS hosts file
      const hostsPath = '/etc/hosts';
      const marker = '# LabMonitor Blocked Sites';
      
      try {
        let hostsContent = fs.readFileSync(hostsPath, 'utf8');
        const lines = hostsContent.split('\n');
        const filteredLines = [];
        let removedCount = 0;
        
        for (const line of lines) {
          let shouldKeep = true;
          for (const site of sitesToUnblock) {
            const domain = site.trim().replace(/^\*\./, '');
            if (line.includes(`127.0.0.1 ${domain}`) || line.includes(`127.0.0.1 www.${domain}`)) {
              shouldKeep = false;
              removedCount++;
              break;
            }
          }
          if (shouldKeep) filteredLines.push(line);
        }
        
        if (removedCount > 0) {
          const newContent = filteredLines.join('\n');
          const tempFile = path.join(app.getPath('temp'), 'labmonitor_hosts_temp.txt');
          fs.writeFileSync(tempFile, newContent, 'utf8');
          
          let writeSuccess = false;
          // Method 1: osascript with admin privileges
          try {
            const escapedTemp = tempFile.replace(/'/g, "'\\''");
            const escapedHosts = hostsPath.replace(/'/g, "'\\''");
            await executeCommand(`osascript -e 'do shell script "cp '"'"'${escapedTemp}'"'"' '"'"'${escapedHosts}'"'"'" with administrator privileges'`, { timeout: 30000 });
            writeSuccess = true;
          } catch (e1) {
            logToFile('osascript unblock failed: ' + e1.message);
          }
          // Method 2: sudo -n
          if (!writeSuccess) {
            try {
              await executeCommand(`sudo -n cp "${tempFile}" "${hostsPath}"`, { timeout: 5000 });
              writeSuccess = true;
            } catch (e2) {}
          }
          // Method 3: direct write
          if (!writeSuccess) {
            try { fs.writeFileSync(hostsPath, newContent, 'utf8'); writeSuccess = true; } catch (e3) {}
          }
          
          try { fs.unlinkSync(tempFile); } catch (_) {}
          
          if (writeSuccess) {
            await executeCommand('dscacheutil -flushcache', { timeout: 5000 }).catch(() => {});
            await executeCommand('sudo -n killall -HUP mDNSResponder', { timeout: 5000 }).catch(() => {});
          }
        }
        
        const remaining = blockedSites.filter(site => !sitesToUnblock.includes(site));
        store.set('blocked_websites', remaining);
        
        logToFile(`✅ Unblocked ${removedCount} websites`);
        return { success: true, unblocked: removedCount };
      } catch (error) {
        logToFile(`❌ Unblock failed: ${error.message}`);
        return { success: false, error: error.message };
      }
    } else {
      // Linux/Ubuntu hosts file
      const hostsPath = '/etc/hosts';
      const marker = '# LabMonitor Blocked Sites';
      
      try {
        let hostsContent = fs.readFileSync(hostsPath, 'utf8');
        const lines = hostsContent.split('\n');
        const filteredLines = [];
        let removedCount = 0;
        
        for (const line of lines) {
          let shouldKeep = true;
          for (const site of sitesToUnblock) {
            const domain = site.trim().replace(/^\*\./, '');
            if (line.includes(`127.0.0.1 ${domain}`) || line.includes(`127.0.0.1 www.${domain}`)) {
              shouldKeep = false;
              removedCount++;
              break;
            }
          }
          if (shouldKeep) filteredLines.push(line);
        }
        
        if (removedCount > 0) {
          const newContent = filteredLines.join('\n');
          const tempFile = path.join(app.getPath('temp'), 'labmonitor_hosts_temp.txt');
          fs.writeFileSync(tempFile, newContent, 'utf8');
          
          // Try multiple methods
          let writeSuccess = false;
          try {
            await executeCommand(`pkexec cp "${tempFile}" "${hostsPath}"`, { timeout: 30000 });
            writeSuccess = true;
          } catch (e1) {}
          if (!writeSuccess) {
            try {
              await executeCommand(`sudo -n cp "${tempFile}" "${hostsPath}"`, { timeout: 5000 });
              writeSuccess = true;
            } catch (e2) {}
          }
          if (!writeSuccess) {
            try { fs.writeFileSync(hostsPath, newContent, 'utf8'); writeSuccess = true; } catch (e3) {}
          }
          
          try { fs.unlinkSync(tempFile); } catch (_) {}
          
          if (writeSuccess) {
            await executeCommand('sudo -n systemctl restart systemd-resolved', { timeout: 5000 }).catch(() => {});
            await executeCommand('sudo -n resolvectl flush-caches', { timeout: 3000 }).catch(() => {});
            await executeCommand('sudo -n service nscd restart', { timeout: 3000 }).catch(() => {});
          }
          
          // Also remove any iptables rules we may have added
          for (const site of sitesToUnblock) {
            const domain = site.trim().replace(/^\*\./, '');
            if (!domain) continue;
            try {
              await executeCommand(`sudo -n iptables -D OUTPUT -d ${domain} -j DROP`, { timeout: 2000 }).catch(() => {});
            } catch (_) {}
          }
        }
        
        const remaining = blockedSites.filter(site => !sitesToUnblock.includes(site));
        store.set('blocked_websites', remaining);
        
        logToFile(`✅ Unblocked ${removedCount} websites`);
        return { success: true, unblocked: removedCount };
      } catch (error) {
        logToFile(`❌ Unblock failed: ${error.message}`);
        return { success: false, error: error.message };
      }
    }
  } catch (error) {
    logToFile(`❌ Unblock websites error: ${error.message}`);
    return { success: false, error: error.message };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// restoreInternetAccess() — Cross-platform safety net to ensure firewall rules
// created by exam mode are removed. Called as a fallback from stopExamMode()
// and examManager.disableExamMode() to guarantee internet is restored.
// ─────────────────────────────────────────────────────────────────────────────
async function restoreInternetAccess() {
  const util = require('util');
  const { exec: execCmd } = require('child_process');
  const execPromise = util.promisify(execCmd);

  logToFile('restoreInternetAccess: running cross-platform internet restoration...');

  try {
    if (process.platform === 'win32') {
      // Remove all known ExamMode firewall rules (stored named + generic + orphaned)
      const storedBlock = store.get('exam_firewall_rule');
      const storedAllow = store.get('exam_firewall_allow_rule');
      const storedDns = store.get('exam_firewall_dns_rule');
      if (storedBlock) {
        try { await executeCommand(`netsh advfirewall firewall delete rule name="${storedBlock}"`); } catch (_) {}
        store.delete('exam_firewall_rule');
      }
      if (storedAllow) {
        try { await executeCommand(`netsh advfirewall firewall delete rule name="${storedAllow}"`); } catch (_) {}
        store.delete('exam_firewall_allow_rule');
      }
      // Remove DNS allow rules
      if (storedDns) {
        try { await executeCommand(`netsh advfirewall firewall delete rule name="${storedDns}"`); } catch (_) {}
        try { await executeCommand(`netsh advfirewall firewall delete rule name="${storedDns}_tcp"`); } catch (_) {}
        store.delete('exam_firewall_dns_rule');
      }
      // Generic fallback names
      try { await executeCommand('netsh advfirewall firewall delete rule name="ExamModeBlock"'); } catch (_) {}
      try { await executeCommand('netsh advfirewall firewall delete rule name="ExamModeAllow"'); } catch (_) {}
      // Scan orphaned timestamped rules (including DNS rules)
      try {
        const rulesOutput = await executeCommand('netsh advfirewall firewall show rule name=all dir=out');
        for (const line of (rulesOutput || '').split('\n')) {
          const m = line.match(/Rule Name:\s+(ExamMode(?:Block|Allow|DNS)(?:_tcp)?_?\d*)/i);
          if (m) {
            try { await executeCommand(`netsh advfirewall firewall delete rule name="${m[1]}" dir=out`); } catch (_) {}
          }
        }
      } catch (_) {}
      // Flush DNS
      try { await executeCommand('ipconfig /flushdns'); } catch (_) {}
      logToFile('restoreInternetAccess: Windows firewall rules cleaned');

    } else if (process.platform === 'darwin') {
      // Flush pf anchor and clean config file — try multiple escalation methods
      let flushed = false;
      try { await execPromise('pfctl -a com.labmonitor/exam -F all 2>/dev/null', { timeout: 10000 }); flushed = true; } catch (_) {}
      if (!flushed) { try { await execPromise('sudo pfctl -a com.labmonitor/exam -F all 2>/dev/null', { timeout: 10000 }); flushed = true; } catch (_) {} }
      if (!flushed) { try { await execPromise('osascript -e \'do shell script "pfctl -a com.labmonitor/exam -F all" with administrator privileges\'', { timeout: 30000 }); flushed = true; } catch (_) {} }
      if (!flushed) {
        try { await execPromise('sudo pfctl -d 2>/dev/null || true', { timeout: 5000 }); } catch (_) {}
      }
      try { require('fs').unlinkSync('/tmp/labmonitor_exam_pf.conf'); } catch (_) {}
      logToFile('restoreInternetAccess: macOS pf anchor flushed');

    } else if (process.platform === 'linux') {
      // Remove labmonitor-exam iptables rules (including DNS and backend allow rules)
      // First remove the DROP rule, then all ACCEPT rules with our comment tag
      try {
        // Remove all rules with our comment (handles backend IP + DNS rules dynamically)
        await execPromise('sudo iptables -S OUTPUT 2>/dev/null | grep "labmonitor-exam" | sed "s/-A /-D /" | while read rule; do sudo iptables $rule 2>/dev/null || true; done', { timeout: 15000 });
      } catch (_) {}
      // Fallback: try explicit removal of known rules
      const cmds = [
        'sudo iptables -D OUTPUT -j DROP -m comment --comment "labmonitor-exam"',
        'sudo iptables -D OUTPUT -p udp --dport 53 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
        'sudo iptables -D OUTPUT -p tcp --dport 53 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
        'sudo iptables -D OUTPUT -d 224.0.0.0/4 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
        'sudo iptables -D OUTPUT -d 169.254.0.0/16 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
        'sudo iptables -D OUTPUT -d 192.168.0.0/16 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
        'sudo iptables -D OUTPUT -d 172.16.0.0/12 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
        'sudo iptables -D OUTPUT -d 10.0.0.0/8 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
        'sudo iptables -D OUTPUT -d 127.0.0.0/8 -j ACCEPT -m comment --comment "labmonitor-exam-allow"'
      ].join(' ; ');
      try {
        await execPromise(`${cmds} 2>/dev/null || true`, { timeout: 15000 });
      } catch (_) {}
      logToFile('restoreInternetAccess: Linux iptables rules removed');
    }
  } catch (e) {
    logToFile(`restoreInternetAccess: error — ${e.message}`);
  }
}
// Expose globally so ExamManager can call it as a safety net
global.restoreInternetAccess = restoreInternetAccess;

// ─────────────────────────────────────────────────────────────────────────────
// emergencyForceRestore() — Nuclear option to remove ALL exam restrictions
// unconditionally. Does NOT check _examModeLock, does NOT rely on stored
// settings — it directly tears down every restriction layer and scans for
// orphaned rules. Called from emergency_override / emergency_reset commands.
// ─────────────────────────────────────────────────────────────────────────────
async function emergencyForceRestore() {
  logToFile('🚨 EMERGENCY FORCE RESTORE: removing ALL exam restrictions unconditionally');
  const results = [];

  // Force-release the exam mode lock so nothing is stuck
  _examModeLock = false;

  // ── Step 1: Stop enforcement watchdog ──
  try { stopPracticalEnforcement(); results.push('watchdog: stopped'); } catch (_) { results.push('watchdog: skip'); }

  // ── Step 2: Unregister all exam keyboard shortcuts ──
  try {
    try { unregisterShortcutsFor('exam'); } catch (_) {}
    const allShortcuts = process.platform === 'darwin'
      ? ['Command+Tab', 'Command+Q', 'Command+W', 'Command+H', 'Command+M',
         'Command+Shift+3', 'Command+Shift+4', 'Command+Shift+5']
      : ['Alt+Tab', 'Alt+F4', 'Super', 'Alt+Escape', 'PrintScreen',
         'CommandOrControl+Shift+Escape', 'Super+D', 'Super+E', 'Super+R', 'Super+L', 'Super+Tab'];
    for (const sc of allShortcuts) {
      try { globalShortcut.unregister(sc); } catch (_) {}
    }
    results.push('shortcuts: cleared');
  } catch (_) { results.push('shortcuts: skip'); }

  // ── Step 3: Platform-specific forceful cleanup ──
  if (process.platform === 'win32') {
    const { exec: execCmd, execFile: execFileCmd } = require('child_process');
    const util = require('util');
    const execPromise = util.promisify(execCmd);
    const execFilePromise = util.promisify(execFileCmd);

    // 3a: Re-enable Task Manager (force delete the key regardless of stored value)
    try {
      await execFilePromise('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', '/v', 'DisableTaskMgr', '/f']).catch(() => {});
      results.push('taskMgr: restored');
    } catch (_) { results.push('taskMgr: skip'); }

    // 3b: Start Print Spooler
    try {
      await execPromise('net start spooler 2>nul || echo ok', { timeout: 10000 });
      results.push('printing: restored');
    } catch (_) { results.push('printing: skip'); }

    // 3c: Restore logout and lock workstation
    try {
      await execFilePromise('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer', '/v', 'NoLogoff', '/f']).catch(() => {});
      await execFilePromise('reg', ['delete', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', '/v', 'DisableLockWorkstation', '/f']).catch(() => {});
      results.push('logout/lock: restored');
    } catch (_) { results.push('logout/lock: skip'); }

    // 3d: Restore USB Storage to default (Start=3)
    try {
      const prevUsb = store.get('exam_prev_USBSTOR_Start');
      const val = prevUsb !== undefined && prevUsb !== null ? parseInt(String(prevUsb), 10) : 3;
      const restoreVal = (!isNaN(val) && val >= 0 && val <= 4) ? val : 3;
      await execFilePromise('reg', ['add', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\USBSTOR', '/v', 'Start', '/t', 'REG_DWORD', '/d', String(restoreVal), '/f']);
      results.push('usb: restored');
    } catch (_) { results.push('usb: skip'); }

    // 3e: Remove ALL ExamMode firewall rules (stored + generic + orphaned scan)
    try {
      // Remove stored rules
      for (const key of ['exam_firewall_rule', 'exam_firewall_allow_rule', 'exam_firewall_dns_rule']) {
        const name = store.get(key);
        if (name) {
          try { await execPromise(`netsh advfirewall firewall delete rule name="${name}" 2>nul`, { timeout: 5000 }); } catch (_) {}
          try { await execPromise(`netsh advfirewall firewall delete rule name="${name}_tcp" 2>nul`, { timeout: 5000 }); } catch (_) {}
        }
      }
      // Remove generic fallback names
      try { await execPromise('netsh advfirewall firewall delete rule name="ExamModeBlock" 2>nul', { timeout: 5000 }); } catch (_) {}
      try { await execPromise('netsh advfirewall firewall delete rule name="ExamModeAllow" 2>nul', { timeout: 5000 }); } catch (_) {}
      // Full scan for orphaned ExamMode* and ExamAppBlock_* rules
      try {
        const rulesOutput = await execPromise('netsh advfirewall firewall show rule name=all dir=out', { timeout: 15000 });
        for (const line of (rulesOutput.stdout || '').split('\n')) {
          const m = line.match(/Rule Name:\s+(ExamMode(?:Block|Allow|DNS)(?:_tcp)?_?\d*)/i);
          if (m) { try { await execPromise(`netsh advfirewall firewall delete rule name="${m[1]}" dir=out 2>nul`, { timeout: 3000 }); } catch (_) {} }
          const mApp = line.match(/Rule Name:\s+(ExamAppBlock_[^\s]+)/i);
          if (mApp) { try { await execPromise(`netsh advfirewall firewall delete rule name="${mApp[1]}" 2>nul`, { timeout: 3000 }); } catch (_) {} }
        }
      } catch (_) {}
      // Reset WinHTTP proxy
      try { await execFilePromise('netsh', ['winhttp', 'reset', 'proxy']); } catch (_) {}
      // Flush DNS
      try { await execFilePromise('ipconfig', ['/flushdns']); } catch (_) {}
      results.push('firewall/internet: restored');
    } catch (_) { results.push('firewall/internet: skip'); }

    // 3f: Remove ALL IFEO blocks (stored list + full scan for any Debugger="nul")
    try {
      const ifeoExes = store.get('exam_ifeo_blocked_exes', []);
      if (ifeoExes.length > 0) {
        try { await _winRemoveIFEO(ifeoExes); } catch (_) {}
      }
      // Full scan — catches anything the stored list missed
      const ifeoScan = await execPromise(
        'reg query "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options" /s /v Debugger 2>nul',
        { timeout: 10000 }
      ).catch(() => ({ stdout: '' }));
      if (ifeoScan && ifeoScan.stdout) {
        const lines = ifeoScan.stdout.split(/\r?\n/);
        let currentKey = '';
        for (const line of lines) {
          const keyMatch = line.match(/^HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\(.+)/i);
          if (keyMatch) { currentKey = keyMatch[0]; continue; }
          if (line.includes('Debugger') && /REG_SZ\s+nul\s*$/i.test(line) && currentKey) {
            try { await execFilePromise('reg', ['delete', currentKey, '/v', 'Debugger', '/f']); } catch (_) {}
          }
        }
      }
      results.push('IFEO: restored');
    } catch (_) { results.push('IFEO: skip'); }

    // 3g: Restore UWP apps
    try {
      const blockedUWP = store.get('exam_blocked_uwp', []);
      if (blockedUWP && blockedUWP.length > 0) {
        for (const uwpName of blockedUWP) {
          try {
            const script = `$pkg = Get-AppxPackage -AllUsers -Name "*${uwpName}*" | Select-Object -First 1; if ($pkg) { Add-AppxPackage -DisableDevelopmentMode -Register "$($pkg.InstallLocation)\\AppxManifest.xml" -ErrorAction SilentlyContinue 2>$null }`;
            await execPromise(`powershell -NoProfile -NonInteractive -Command "${script.replace(/"/g, '\\"')}"`, { timeout: 15000 });
          } catch (_) {}
        }
      }
      results.push('UWP: restored');
    } catch (_) { results.push('UWP: skip'); }

    // 3h: Remove per-app firewall block rules (stored + orphan scan already done in 3e)
    try {
      const appFwRules = store.get('exam_app_firewall_rules', []);
      if (appFwRules && appFwRules.length > 0) {
        for (const ruleName of appFwRules) {
          try { await execPromise(`netsh advfirewall firewall delete rule name="${ruleName}" 2>nul`, { timeout: 3000 }); } catch (_) {}
        }
      }
      results.push('appFirewall: restored');
    } catch (_) { results.push('appFirewall: skip'); }

    // 3i: Unblock input in case broadcast blockInput was left on
    try {
      await execPromise('powershell -NoProfile -NonInteractive -Command "Add-Type -TypeDefinition @\\"\nusing System; using System.Runtime.InteropServices;\npublic class InputCtrl { [DllImport(\\\"user32.dll\\\")] public static extern bool BlockInput(bool block); }\n\\"@; [InputCtrl]::BlockInput($false)"', { timeout: 5000 });
    } catch (_) {}

  } else if (process.platform === 'darwin') {
    // macOS cleanup
    try { await restoreInternetAccess(); } catch (_) {}
    try {
      const { exec: execCmd } = require('child_process');
      const util = require('util');
      const execPromise = util.promisify(execCmd);
      try { await execPromise('cupsenable -a 2>/dev/null || true'); } catch (_) {}
    } catch (_) {}
    results.push('macOS: restored');
  } else if (process.platform === 'linux') {
    try { await restoreInternetAccess(); } catch (_) {}
    try {
      const { exec: execCmd } = require('child_process');
      const util = require('util');
      const execPromise = util.promisify(execCmd);
      try { await execPromise('sudo rm -f /etc/modprobe.d/labmonitor-exam-usb.conf && sudo modprobe usb_storage 2>/dev/null || true'); } catch (_) {}
    } catch (_) {}
    results.push('linux: restored');
  }

  // ── Step 4: Cross-platform internet restoration safety net ──
  try { await restoreInternetAccess(); } catch (_) {}

  // ── Step 5: Clear ALL stored exam state ──
  store.set('examMode', { isExamActive: false });
  store.set('examSettings', {});
  store.set('blockedProcesses', []);
  const keysToDelete = [
    'examName', 'examStartTime', 'exam_applied_restrictions',
    'exam_ifeo_blocked_exes', 'exam_ifeo_prev_debuggers',
    'exam_blocked_uwp', 'exam_app_firewall_rules',
    'exam_firewall_rule', 'exam_firewall_allow_rule', 'exam_firewall_dns_rule',
    'exam_prev_DisableTaskMgr', 'exam_prev_USBSTOR_Start', 'exam_prev_winhttp_proxy',
    'exam_prev_NoLogoff', 'exam_prev_DisableLockWorkstation',
  ];
  for (const key of keysToDelete) {
    try { store.delete(key); } catch (_) {}
  }

  // ── Step 6: Reset window state ──
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.setKiosk(false);
      mainWindow.setAlwaysOnTop(false);
      mainWindow.setSkipTaskbar(true);
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      mainWindow.hide();
    } catch (_) {}
  }

  // ── Step 7: Notify UI ──
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.webContents.send('exam-mode-status', { active: false, examName: null, settings: {} });
    } catch (_) {}
  }

  // ── Step 8: Disable ExamManager kiosk ──
  if (global.examManager) {
    try { await global.examManager.disableExamMode(); } catch (_) {}
  }

  logToFile(`🚨 EMERGENCY FORCE RESTORE COMPLETE. Results: ${results.join(', ')}`);
  return { success: true, results };
}

// Mutex to prevent concurrent startExamMode / stopExamMode execution
let _examModeLock = false;

async function startExamMode(params) {
  // Guard against concurrent exam mode operations
  if (_examModeLock) {
    logToFile('startExamMode: operation already in progress, skipping');
    return;
  }
  _examModeLock = true;
  try {
    // Backend sends settings as flat params (blockUSB, blockInternet, etc.) at top level.
    // Normalize: if params.settings exists use it, otherwise treat params itself as settings.
    const settings = (params && params.settings) ? params.settings : (params || {});
    const examName = params?.examName || settings?.examName || 'Exam';
    console.log(`📚 Starting exam mode: ${examName}`);
    logToFile(`Starting exam mode: ${examName} with settings: ${JSON.stringify(settings)}`);
    
    // Store exam mode state in OBJECT format to match ExamManager's expected format.
    // ExamManager reads this on startup for reboot persistence and expects an object
    // with { isExamActive, settings, startedAt }.
    store.set('examMode', { isExamActive: true, settings, startedAt: Date.now() });
    store.set('examSettings', settings);
    store.set('examName', examName);
    store.set('examStartTime', Date.now());

    // Wrap settings in params.settings for Windows handler compatibility
    const normalizedParams = { ...params, settings, examName };

    // IMPORTANT: Do NOT show/kiosk the mainWindow — it contains admin settings.
    // Instead, apply platform-level restrictions (block shortcuts, USB, etc.)
    // and keep the mainWindow hidden. The student shouldn't see the admin panel.

    // Block keyboard shortcuts to prevent escape (Alt+Tab, Cmd+Tab, etc.)
    // On Windows, the platform handler (startExamModeWindows) registers its own shortcuts.
    // On macOS/Linux, use feature-scoped registration for proper cleanup.
    if (settings.blockAltTab !== false && settings.disableAltTab !== false) {
      try {
        if (process.platform === 'win32') {
          // Windows: use raw globalShortcut (platform handler also registers Alt+Tab/PrintScreen)
          const shortcuts = ['Alt+Tab', 'Alt+F4', 'Super', 'Alt+Escape'];
          for (const sc of shortcuts) {
            try { globalShortcut.register(sc, () => { /* block */ }); } catch (_) {}
          }
        } else {
          // macOS/Linux: use feature-scoped registration (platform handlers also use this)
          const shortcuts = process.platform === 'darwin'
            ? ['Command+Tab', 'Command+Q', 'Command+W', 'Command+H', 'Command+M']
            : ['Alt+Tab', 'Alt+F4', 'Super', 'Alt+Escape'];
          for (const sc of shortcuts) {
            try { registerShortcutFor('exam', sc, () => { /* block */ }); } catch (_) {}
          }
        }
        logToFile('Exam mode: keyboard shortcuts blocked');
      } catch (_) {}
    }

    // Apply platform-specific restrictions
    switch (process.platform) {
      case 'win32':
        await startExamModeWindows(normalizedParams);
        break;
      case 'linux':
        await startExamModeLinux(normalizedParams);
        break;
      case 'darwin':
        await startExamModeMac(normalizedParams);
        break;
      default:
        logToFile(`Unsupported platform for exam mode: ${process.platform}`);
    }
    
    // Notify UI of successful exam mode activation (mainWindow stays hidden;
    // this just updates internal state so the banner is ready if window is opened)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('exam-mode-status', { 
        active: true, 
        examName,
        settings 
      });
    }

    // No popup notification shown to student — exam mode is applied silently
    // All restrictions (internet, USB, apps, shortcuts) are active in background
    
    console.log(`✅ Exam mode started successfully: ${examName}`);
    logToFile(`Exam mode started successfully: ${examName}`);
  } catch (error) {
    console.error('❌ Start exam mode error:', error);
    logToFile(`Failed to start exam mode: ${error.message}\n${error.stack}`);
    
    // Rollback on failure
    try {
      _examModeLock = false; // Release lock before rollback
      await stopExamMode();
    } catch (rollbackError) {
      logToFile(`Failed to rollback exam mode: ${rollbackError.message}`);
    }
    
    // Re-throw to notify caller
    throw error;
  } finally {
    _examModeLock = false;
  }
}

async function stopExamMode(force = false) {
  // Guard against concurrent exam mode operations (bypass with force=true for emergency)
  if (_examModeLock && !force) {
    logToFile('stopExamMode: operation already in progress, skipping');
    return;
  }
  if (force && _examModeLock) {
    logToFile('stopExamMode: FORCE mode — bypassing active lock');
  }
  _examModeLock = true;
  try {
    const examName = store.get('examName') || 'Unknown Exam';
    console.log(`📚 Stopping exam mode: ${examName}`);
    logToFile(`Stopping exam mode: ${examName}`);
    
    const settings = store.get('examSettings') || {};

    // Unregister only EXAM-SPECIFIC shortcuts (preserve fail-safe Ctrl+Shift+L)
    try {
      // 1. Use feature-scoped unregister (covers macOS/Linux shortcuts registered with registerShortcutFor)
      try { unregisterShortcutsFor('exam'); } catch (_) {}
      
      // 2. Also raw-unregister all known exam shortcuts as fallback
      //    (covers shortcuts registered directly with globalShortcut.register)
      const allExamShortcuts = process.platform === 'darwin'
        ? ['Command+Tab', 'Command+Q', 'Command+W', 'Command+H', 'Command+M',
           'Command+Shift+3', 'Command+Shift+4', 'Command+Shift+5']
        : ['Alt+Tab', 'Alt+F4', 'Super', 'Alt+Escape', 'PrintScreen'];
      for (const sc of allExamShortcuts) {
        try { globalShortcut.unregister(sc); } catch (_) {}
      }
      logToFile('Exam mode: exam-specific shortcuts unregistered (fail-safe preserved)');
    } catch (_) {}

    // Remove platform-specific restrictions
    switch (process.platform) {
      case 'win32':
        await stopExamModeWindows();
        break;
      case 'linux':
        await stopExamModeLinux();
        break;
      case 'darwin':
        await stopExamModeMac();
        break;
      default:
        logToFile(`Unsupported platform for exam mode: ${process.platform}`);
    }

    // ── SAFETY NET: Always run cross-platform internet restoration ──
    // Even though platform-specific stop functions handle internet,
    // this ensures firewall rules are cleaned up if anything was missed.
    try {
      await restoreInternetAccess();
      logToFile('Exam mode: safety-net internet restoration completed');
    } catch (e) {
      logToFile(`⚠️ Exam mode: safety-net internet restoration failed: ${e.message}`);
    }

    // ── SAFETY NET: Always stop practical enforcement + IFEO + UWP + Firewall ──
    // Even if the platform handler missed it or partially failed
    try { stopPracticalEnforcement(); } catch (_) {}
    if (process.platform === 'win32') {
      // Safety-net: Remove IFEO blocks
      const ifeoExes = store.get('exam_ifeo_blocked_exes', []);
      if (ifeoExes.length > 0) {
        try { await _winRemoveIFEO(ifeoExes); } catch (_) {}
        logToFile('Exam mode: safety-net IFEO cleanup completed');
      }

      // Safety-net: Restore UWP apps removed during exam
      const blockedUWP = store.get('exam_blocked_uwp', []);
      if (blockedUWP && blockedUWP.length > 0) {
        try { await _winUnblockUWPApps(); } catch (_) {}
        logToFile('Exam mode: safety-net UWP restore completed');
      }

      // Safety-net: Remove per-app firewall block rules
      const appFwRules = store.get('exam_app_firewall_rules', []);
      if (appFwRules && appFwRules.length > 0) {
        try { await _winRemoveAppFirewallBlocks(); } catch (_) {}
        logToFile('Exam mode: safety-net app firewall cleanup completed');
      }

      // Safety-net: Scan and remove any orphaned ExamAppBlock_* firewall rules
      try {
        const { exec: execCmd } = require('child_process');
        const util = require('util');
        const execPromise = util.promisify(execCmd);
        const rulesOutput = await execPromise('netsh advfirewall firewall show rule name=all dir=out', { timeout: 15000 }).catch(() => ({ stdout: '' }));
        const ruleLines = (rulesOutput.stdout || '').split('\n');
        for (const line of ruleLines) {
          const match = line.match(/Rule Name:\s+(ExamAppBlock_[^\s]+)/i);
          if (match) {
            try { await executeCommand(`netsh advfirewall firewall delete rule name="${match[1]}"`); } catch (_) {}
          }
        }
      } catch (_) {}
    }
    
    // Clear exam mode state after removing restrictions
    // Use OBJECT format to match ExamManager's expected format for reboot persistence
    store.set('examMode', { isExamActive: false });
    store.set('examSettings', {});
    store.set('blockedProcesses', []);
    store.delete('examName');
    store.delete('examStartTime');
    store.delete('exam_applied_restrictions');
    store.delete('exam_ifeo_blocked_exes');
    store.delete('exam_ifeo_prev_debuggers');
    store.delete('exam_blocked_uwp');
    store.delete('exam_app_firewall_rules');
    store.delete('exam_firewall_rule');
    store.delete('exam_firewall_allow_rule');
    store.delete('exam_firewall_dns_rule');
    store.delete('exam_prev_DisableTaskMgr');
    store.delete('exam_prev_USBSTOR_Start');
    store.delete('exam_prev_winhttp_proxy');
    store.delete('exam_prev_NoLogoff');
    store.delete('exam_prev_DisableLockWorkstation');

    // Ensure mainWindow stays hidden in agent mode (it was never shown for exam,
    // but safety-reset kiosk/alwaysOnTop in case of leftover state from old versions)
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.setKiosk(false);
        mainWindow.setAlwaysOnTop(false);
        mainWindow.setSkipTaskbar(true);
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        mainWindow.hide();
        logToFile('Exam mode: ensured mainWindow is hidden');
      } catch (e) {
        logToFile(`⚠️ Exam mode: failed to restore window: ${e.message}`);
      }
    }
    
    // Notify UI of exam mode deactivation
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('exam-mode-status', { 
        active: false, 
        examName: null,
        settings: {} 
      });
    }

    // No popup notification — exam mode ends silently
    
    console.log(`✅ Exam mode stopped successfully: ${examName}`);
    logToFile(`Exam mode stopped successfully: ${examName}`);
  } catch (error) {
    console.error('❌ Stop exam mode error:', error);
    logToFile(`Failed to stop exam mode: ${error.message}\n${error.stack}`);
    
    // Force clear state even on error to prevent stuck exam mode
    // Use OBJECT format to match ExamManager's expected format
    store.set('examMode', { isExamActive: false });
    store.set('examSettings', {});
    store.delete('examName');
    store.delete('examStartTime');
    
    // Last-resort: always try to restore internet even on error
    try { await restoreInternetAccess(); } catch (_) {}
    
    // Re-throw to notify caller
    throw error;
  } finally {
    _examModeLock = false;
  }
}

// ============================================================================
// MCQ TEST LOCKDOWN MODE
// ============================================================================

let mcqTestWindow = null;
let mcqTestActive = false;
let mcqTestData = null;

async function startMCQTest(params) {
  try {
    const { testId, sessionId, testTitle, duration, questionCount, lockdownMode } = params;
    
    console.log(`📝 Starting MCQ Test: ${testTitle}`);
    logToFile(`Starting MCQ test: ${testTitle} (ID: ${testId}, Session: ${sessionId})`);
    
    // Store MCQ test state
    mcqTestActive = true;
    mcqTestData = {
      testId,
      sessionId,
      testTitle,
      duration,
      questionCount,
      lockdownMode,
      startTime: Date.now()
    };
    
    store.set('mcqTestActive', true);
    store.set('mcqTestData', mcqTestData);
    
    // Create MCQ Test window
    if (mcqTestWindow && !mcqTestWindow.isDestroyed()) {
      mcqTestWindow.close();
    }
    
    mcqTestWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      frame: lockdownMode ? false : true,
      fullscreen: lockdownMode,
      kiosk: lockdownMode,
      resizable: !lockdownMode,
      movable: !lockdownMode,
      closable: !lockdownMode,
      minimizable: !lockdownMode,
      maximizable: true,
      alwaysOnTop: lockdownMode,
      skipTaskbar: lockdownMode,
      autoHideMenuBar: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, 'preload.js')
      }
    });
    
    // Load MCQ test renderer
    mcqTestWindow.loadFile(path.join(__dirname, 'renderer', 'mcq_test.html'));
    
    // Send test data to renderer when ready
    mcqTestWindow.webContents.on('did-finish-load', () => {
      mcqTestWindow.webContents.send('mcq-test-init', {
        testId,
        sessionId,
        testTitle,
        duration,
        questionCount,
        lockdownMode,
        backendUrl: normalizeUrl(backendUrl || store.get('backendUrl')),
        deviceToken: deviceToken || store.get('deviceToken'),
        deviceId
      });
    });
    
    // Apply lockdown if enabled
    if (lockdownMode) {
      // Unregister only MCQ shortcuts (preserves exam/broadcast/failsafe)
      unregisterShortcutsFor('mcq');
      
      // Block common escape shortcuts
      if (process.platform === 'win32') {
        try {
          registerShortcutFor('mcq', 'Alt+Tab', () => { logMCQViolation('alt_tab'); });
          registerShortcutFor('mcq', 'Alt+F4', () => { logMCQViolation('alt_f4'); });
          registerShortcutFor('mcq', 'Super', () => { logMCQViolation('windows_key'); });
          registerShortcutFor('mcq', 'CommandOrControl+Alt+Delete', () => { logMCQViolation('ctrl_alt_del'); });
          registerShortcutFor('mcq', 'CommandOrControl+Shift+Escape', () => { logMCQViolation('task_manager'); });
          registerShortcutFor('mcq', 'Super+D', () => { logMCQViolation('show_desktop'); });
          registerShortcutFor('mcq', 'Super+E', () => { logMCQViolation('file_explorer'); });
          registerShortcutFor('mcq', 'Super+R', () => { logMCQViolation('run_dialog'); });
          registerShortcutFor('mcq', 'Super+Tab', () => { logMCQViolation('task_view'); });
          console.log('Windows keyboard shortcuts blocked for MCQ lockdown');
        } catch (e) {
          console.warn('Failed to register Windows shortcuts:', e.message);
        }
        
        // Disable Task Manager
        try {
          const disableTaskMgr = `
            New-Item -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' -Force | Out-Null
            Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' -Name 'DisableTaskMgr' -Value 1 -Type DWord -Force
          `.replace(/\n/g, ' ');
          executeCommand('powershell -NoProfile -ExecutionPolicy Bypass -Command "' + disableTaskMgr + '"').catch(() => {});
        } catch (e) {}
      } else if (process.platform === 'darwin') {
        try {
          registerShortcutFor('mcq', 'Command+Tab', () => { logMCQViolation('cmd_tab'); });
          registerShortcutFor('mcq', 'Command+Q', () => { logMCQViolation('cmd_q'); });
          registerShortcutFor('mcq', 'Command+H', () => { logMCQViolation('cmd_h'); });
          registerShortcutFor('mcq', 'Command+M', () => { logMCQViolation('cmd_m'); });
          registerShortcutFor('mcq', 'Command+Space', () => { logMCQViolation('spotlight'); });
          registerShortcutFor('mcq', 'Control+Up', () => { logMCQViolation('mission_control'); });
          console.log('macOS keyboard shortcuts blocked for MCQ lockdown');
        } catch (e) {}
      } else {
        try {
          registerShortcutFor('mcq', 'Alt+Tab', () => { logMCQViolation('alt_tab'); });
          registerShortcutFor('mcq', 'Alt+F4', () => { logMCQViolation('alt_f4'); });
          registerShortcutFor('mcq', 'Super', () => { logMCQViolation('super_key'); });
          console.log('Linux keyboard shortcuts blocked for MCQ lockdown');
        } catch (e) {}
      }
      
      // Focus enforcement interval - throttled to reduce CPU/network load
      let lastViolationReportTime = 0;
      const VIOLATION_COOLDOWN_MS = 5000; // Report unfocused violation at most once per 5 seconds
      
      const focusInterval = setInterval(() => {
        if (mcqTestWindow && !mcqTestWindow.isDestroyed()) {
          if (!mcqTestWindow.isFocused()) {
            const now = Date.now();
            if (now - lastViolationReportTime > VIOLATION_COOLDOWN_MS) {
              lastViolationReportTime = now;
              logMCQViolation('window_unfocused');
            }
            mcqTestWindow.focus();
          }
        }
      }, 2000);
      
      store.set('mcqFocusInterval', true);
      
      // Register focus check cleanup
      mcqTestWindow.on('closed', () => {
        clearInterval(focusInterval);
        store.delete('mcqFocusInterval');
      });
      
      // Prevent closing
      mcqTestWindow.on('close', (e) => {
        if (mcqTestActive && mcqTestData?.lockdownMode) {
          e.preventDefault();
          logMCQViolation('close_attempt');
          dialog.showMessageBox(mcqTestWindow, {
            type: 'warning',
            title: 'Test In Progress',
            message: 'You cannot close this window while the test is in progress. Please complete and submit your test.',
            buttons: ['OK']
          });
        }
      });
    }
    
    mcqTestWindow.show();
    mcqTestWindow.focus();
    
    // Notify UI
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('mcq-test-status', {
        active: true,
        testTitle,
        duration,
        questionCount
      });
    }
    
    console.log(`✅ MCQ Test started: ${testTitle}`);
    logToFile(`MCQ test window opened: ${testTitle}`);
    
  } catch (error) {
    console.error('❌ Start MCQ test error:', error);
    logToFile(`Failed to start MCQ test: ${error.message}`);
    throw error;
  }
}

async function stopMCQTest(params) {
  try {
    const testTitle = mcqTestData?.testTitle || 'Unknown Test';
    console.log(`📝 Stopping MCQ Test: ${testTitle}`);
    logToFile(`Stopping MCQ test: ${testTitle}`);
    
    // Unblock only MCQ keyboard shortcuts (preserves exam/broadcast/failsafe)
    unregisterShortcutsFor('mcq');
    
    // Re-enable Task Manager on Windows
    if (process.platform === 'win32') {
      try {
        const enableTaskMgr = `
          Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' -Name 'DisableTaskMgr' -ErrorAction SilentlyContinue
        `.replace(/\n/g, ' ');
        executeCommand('powershell -NoProfile -ExecutionPolicy Bypass -Command "' + enableTaskMgr + '"').catch(() => {});
      } catch (e) {}
    }
    
    // Close MCQ test window
    if (mcqTestWindow && !mcqTestWindow.isDestroyed()) {
      mcqTestActive = false; // Disable lockdown first
      mcqTestWindow.close();
    }
    
    // Clear state
    mcqTestActive = false;
    mcqTestData = null;
    store.delete('mcqTestActive');
    store.delete('mcqTestData');
    
    // Notify UI
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('mcq-test-status', {
        active: false,
        testTitle: null
      });
    }
    
    console.log(`✅ MCQ Test stopped: ${testTitle}`);
    logToFile(`MCQ test stopped: ${testTitle}`);
    
  } catch (error) {
    console.error('❌ Stop MCQ test error:', error);
    logToFile(`Failed to stop MCQ test: ${error.message}`);
    
    // Force clear state
    mcqTestActive = false;
    mcqTestData = null;
    store.delete('mcqTestActive');
    store.delete('mcqTestData');
    
    throw error;
  }
}

function logMCQViolation(type) {
  if (!mcqTestData || !mcqTestActive) return;
  
  logToFile(`MCQ violation detected: ${type}`);
  
  // Report violation to backend
  const apiUrl = normalizeUrl(backendUrl || store.get('backendUrl'));
  const token = deviceToken || store.get('deviceToken');
  
  if (apiUrl && mcqTestData.sessionId) {
    const allowInsecureTLS = store.get('allowInsecureTLS', false);
    const client = createAxiosClient(apiUrl, allowInsecureTLS);
    if (token) {
      client.defaults.headers['Authorization'] = `Bearer ${token}`;
      client.defaults.headers['x-device-token'] = token;
    }
    client.post(`/api/mcq-tests/session/${mcqTestData.sessionId}/violation`, {
      type,
      details: {
        timestamp: Date.now(),
        platform: process.platform
      }
    }).catch(err => {
      logToFile(`Failed to report MCQ violation: ${err.message}`);
    });
  }
  
  // Notify test window
  if (mcqTestWindow && !mcqTestWindow.isDestroyed()) {
    mcqTestWindow.webContents.send('mcq-violation', { type });
  }
}

// Helper: create authenticated axios client for MCQ API calls
function _mcqApiClient() {
  const apiUrl = normalizeUrl(backendUrl || store.get('backendUrl'));
  const token = deviceToken || store.get('deviceToken');
  const allowInsecureTLS = store.get('allowInsecureTLS', false);
  const client = createAxiosClient(apiUrl, allowInsecureTLS);
  if (token) {
    client.defaults.headers['Authorization'] = `Bearer ${token}`;
    client.defaults.headers['x-device-token'] = token;
  }
  return client;
}

// IPC handlers for MCQ test
ipcMain.handle('mcq-submit-test', async (event, sessionId) => {
  try {
    const client = _mcqApiClient();
    const { data } = await client.post(`/api/mcq-tests/session/${sessionId}/submit`);
    
    if (data.success) {
      // Stop lockdown after successful submission
      await stopMCQTest({});
    }
    
    // Flatten: renderer expects { success, result, session } not { success, data: { result, session } }
    return { success: data.success, ...(data.data || {}), message: data.message };
  } catch (error) {
    logToFile(`MCQ submit error: ${error.message}`);
    return { success: false, error: error.message };
  }
});

// Get detailed review of MCQ test session (Google Forms style)
ipcMain.handle('mcq-get-review', async (event, sessionId) => {
  try {
    const client = _mcqApiClient();
    const { data } = await client.get(`/api/mcq-tests/session/${sessionId}/review`);
    // Flatten: renderer expects { success, summary, questions } not { success, data: { summary, questions } }
    return { success: data.success, ...(data.data || {}) };
  } catch (error) {
    logToFile(`MCQ get review error: ${error.message}`);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('mcq-get-test', async (event, deviceIdOrParams) => {
  try {
    const client = _mcqApiClient();
    
    // Support both old format (string deviceId) and new format ({ deviceId, sessionId })
    let dId, sId;
    if (typeof deviceIdOrParams === 'object' && deviceIdOrParams !== null) {
      dId = deviceIdOrParams.deviceId || deviceId;
      sId = deviceIdOrParams.sessionId;
    } else {
      dId = deviceIdOrParams || deviceId;
      sId = mcqTestData && mcqTestData.sessionId; // fallback to stored session data
    }
    
    // Prefer session-based lookup (more reliable — avoids deviceId resolution issues)
    if (sId) {
      try {
        const { data } = await client.get(`/api/mcq-tests/session/${sId}/test-data`);
        if (data.success && data.data && data.data.hasActiveTest) {
          return { success: data.success, ...(data.data || {}) };
        }
      } catch (sessionErr) {
        logToFile(`MCQ session-based lookup failed (sessionId: ${sId}): ${sessionErr.message}, falling back to deviceId lookup`);
      }
    }
    
    // Fallback: device-based lookup
    const { data } = await client.get(`/api/mcq-tests/device/${dId}/active`);
    // Flatten: renderer expects { success, hasActiveTest, test, session } not { success, data: { hasActiveTest, ... } }
    return { success: data.success, ...(data.data || {}) };
  } catch (error) {
    logToFile(`MCQ get test error: ${error.message}`);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('mcq-submit-answer', async (event, { sessionId, questionId, selectedOptions }) => {
  try {
    const client = _mcqApiClient();
    const { data } = await client.post(`/api/mcq-tests/session/${sessionId}/answer`, { questionId, selectedOptions });
    // Flatten: renderer expects { success, answeredCount, ... } not { success, data: { ... } }
    return { success: data.success, ...(data.data || {}), error: data.error };
  } catch (error) {
    logToFile(`MCQ submit answer error: ${error.message}`);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('mcq-start-session', async (event, sessionId) => {
  try {
    const client = _mcqApiClient();
    
    // Extract the local IP address from network interfaces
    const nets = require('os').networkInterfaces();
    let localIp = '127.0.0.1';
    for (const name of Object.keys(nets)) {
      for (const net of nets[name]) {
        if (net.family === 'IPv4' && !net.internal) {
          localIp = net.address;
          break;
        }
      }
      if (localIp !== '127.0.0.1') break;
    }
    
    const { data } = await client.post(`/api/mcq-tests/session/${sessionId}/start`, {
      ipAddress: localIp,
      userAgent: `LabMonitor-Agent/${app.getVersion()} (${process.platform})`
    });
    // Flatten: renderer expects { success, session, ... } not { success, data: { ... } }
    return { success: data.success, ...(data.data || {}), message: data.message };
  } catch (error) {
    logToFile(`MCQ start session error: ${error.message}`);
    return { success: false, error: error.message };
  }
});

// Update student info for MCQ test session
ipcMain.handle('mcq-update-student-info', async (event, data) => {
  try {
    const client = _mcqApiClient();
    const studentInfo = data.studentInfo || {};
    const { data: result } = await client.post(`/api/mcq-tests/session/${data.sessionId}/student-info`, {
      name: studentInfo.name,
      rollNumber: studentInfo.rollNumber,
      email: studentInfo.email
    });
    // Flatten: consistent with other MCQ IPC handlers
    return { success: result.success, ...(result.data || {}), error: result.error };
  } catch (error) {
    logToFile(`MCQ update student info error: ${error.message}`);
    return { success: false, error: error.message };
  }
});

// Helper function to execute shell commands
// Shell utilities — extracted to modules/shellUtils.js
const executeCommand = _shellUtils.executeCommand;
const executePowerShell = _shellUtils.executePowerShell;
const readRegistryValue = _shellUtils.readRegistryValue;

// ─────────────────────────────────────────────────────────────────────────────
// macOS Exam Mode — uses AppleScript-based app hiding (like practical
// enforcement), Electron globalShortcut blocking, and kiosk mode.
// ─────────────────────────────────────────────────────────────────────────────
async function startExamModeMac(params) {
  logToFile('Starting macOS Exam Mode');
  const settings = (params && params.settings) || {};
  const appliedRestrictions = [];

  try {
    // 1. Block keyboard shortcuts (Cmd+Tab, Cmd+Q, screenshot shortcuts)
    if (settings.disableAltTab) {
      try {
        const shortcuts = ['Command+Tab', 'Command+Q', 'Command+Shift+3', 'Command+Shift+4', 'Command+Shift+5'];
        for (const shortcut of shortcuts) {
          try {
            // Use feature-scoped registration so unregisterShortcutsFor('exam') works on stop
            registerShortcutFor('exam', shortcut, () => {
              logToFile(`⛔ ${shortcut} blocked during exam`);
            });
          } catch (e) {
            logToFile(`⚠️ Could not register ${shortcut}: ${e.message}`);
          }
        }
        appliedRestrictions.push('disableAltTab');
        logToFile('✅ Keyboard shortcuts blocked (Cmd+Tab, Cmd+Q, screenshots)');
      } catch (error) {
        logToFile(`❌ Failed to block shortcuts: ${error.message}`);
      }
    }

    // 2. Block USB mass storage (eject mounted volumes)
    if (settings.blockUSB) {
      try {
        // Eject all removable volumes
        execFile('osascript', ['-e', 'tell application "Finder" to eject (every disk whose ejectable is true)'], { timeout: 5000 }, (err) => {
          if (err) logToFile(`⚠️ USB eject: ${err.message}`);
          else logToFile('✅ Ejected removable USB volumes');
        });
        appliedRestrictions.push('blockUSB');
      } catch (error) {
        logToFile(`❌ Failed to eject USB: ${error.message}`);
      }
    }

    // 3. Block internet access via macOS firewall (pf) — keep LAN accessible
    //    IMPORTANT: Also whitelist the backend server IP so the agent stays connected
    if (settings.blockInternet) {
      try {
        const util = require('util');
        const { exec: execCmd } = require('child_process');
        const execPromise = util.promisify(execCmd);

        // Resolve backend server IP so we can whitelist it in the firewall
        const backendAllowRules = [];
        try {
          if (backendUrl) {
            const parsedUrl = new URL(backendUrl);
            const backendHost = parsedUrl.hostname;
            // Try DNS resolution to get the actual IP(s)
            const dns = require('dns');
            const dnsLookup = util.promisify(dns.lookup);
            try {
              const { address: resolvedIp } = await dnsLookup(backendHost);
              backendAllowRules.push(`pass out quick to ${resolvedIp}`);
              logToFile(`✅ Backend server IP whitelisted in firewall: ${resolvedIp} (from ${backendHost})`);
            } catch (_) {
              // DNS lookup failed — whitelist the hostname as-is (works if it's an IP)
              backendAllowRules.push(`pass out quick to ${backendHost}`);
              logToFile(`⚠️ DNS lookup failed for ${backendHost}, whitelisting directly`);
            }
          }
        } catch (e) {
          logToFile(`⚠️ Could not parse backendUrl for firewall whitelist: ${e.message}`);
        }

        // Allow LAN/localhost traffic, allow backend server, then block all other outgoing
        const pfRules = [
          '# LabMonitor Exam Mode - block internet, allow LAN + backend server',
          'pass out quick on lo0 all',
          'pass out quick to 127.0.0.0/8',
          'pass out quick to 10.0.0.0/8',
          'pass out quick to 172.16.0.0/12',
          'pass out quick to 192.168.0.0/16',
          'pass out quick to 169.254.0.0/16',
          'pass out quick to 224.0.0.0/4',
          // Allow DNS (port 53) so hostname resolution continues working
          'pass out quick proto { tcp, udp } to any port 53',
          ...backendAllowRules,
          'block out all'
        ].join('\n');
        const pfFile = '/tmp/labmonitor_exam_pf.conf';
        require('fs').writeFileSync(pfFile, pfRules + '\n');
        let pfApplied = false;
        // Try 1: Direct pfctl (works when running as root / LaunchDaemon)
        try {
          await execPromise(`pfctl -a com.labmonitor/exam -f ${pfFile} -e 2>/dev/null`, { timeout: 10000 });
          pfApplied = true;
          logToFile('✅ Internet access blocked via pf firewall (direct)');
        } catch (_) {}
        // Try 2: sudo pfctl (works with NOPASSWD sudo)
        if (!pfApplied) {
          try {
            await execPromise(`sudo pfctl -a com.labmonitor/exam -f ${pfFile} -e 2>/dev/null`, { timeout: 10000 });
            pfApplied = true;
            logToFile('✅ Internet access blocked via pf firewall (sudo)');
          } catch (_) {}
        }
        // Try 3: osascript with admin privileges (prompts for password in GUI)
        if (!pfApplied) {
          try {
            await execPromise(`osascript -e 'do shell script "pfctl -a com.labmonitor/exam -f ${pfFile} -e" with administrator privileges'`, { timeout: 30000 });
            pfApplied = true;
            logToFile('✅ Internet access blocked via pf firewall (osascript admin)');
          } catch (err3) {
            logToFile(`⚠️ Internet block (pf) failed all methods: ${err3.message}`);
          }
        }
        if (!pfApplied) {
          logToFile('⚠️ Could not apply pf firewall rules - internet blocking may not work. Install agent as LaunchDaemon for full functionality.');
        }
        appliedRestrictions.push('blockInternet');
      } catch (error) {
        logToFile(`❌ Failed to block internet: ${error.message}`);
      }
    }

    // 4. Block printing (pause CUPS)
    if (settings.blockPrinting) {
      try {
        const util2 = require('util');
        const { exec: execCmd2 } = require('child_process');
        const execP2 = util2.promisify(execCmd2);
        try {
          await execP2('cupsctl --no-share-printers && cupsdisable -a 2>/dev/null || true', { timeout: 5000 });
          logToFile('✅ Printing paused');
        } catch (err) {
          logToFile(`⚠️ Print blocking: ${err.message}`);
        }
        appliedRestrictions.push('blockPrinting');
      } catch (error) {
        logToFile(`❌ Failed to block printing: ${error.message}`);
      }
    }

    // 5. Block specific applications using the proven practical enforcement (hide/minimize loop)
    const blockedApps = settings.blockApplications || [];
    if (blockedApps.length > 0) {
      logToFile(`🔒 Starting exam app enforcement for ${blockedApps.length} blocked apps`);
      startPracticalEnforcement({
        mode: 'blocklist',
        blockedApplications: blockedApps,
        allowedApplications: [],
        expiresAt: null
      });
      appliedRestrictions.push('blockApplications');
    }

    // 6. Exam monitoring via ExamManager (clipboard clear, process watchdog, USB alerts)
    if (global.examManager) {
      try {
        await global.examManager.enableExamMode(settings);
        appliedRestrictions.push('examManagerKiosk');
        logToFile('✅ ExamManager monitoring activated (no lock screen)');
      } catch (e) {
        logToFile(`⚠️ ExamManager: ${e.message}`);
      }
    }

    store.set('exam_applied_restrictions', appliedRestrictions);
    logToFile(`✅ macOS Exam Mode started. Applied restrictions: ${appliedRestrictions.join(', ')}`);
  } catch (error) {
    logToFile(`❌ Error in startExamModeMac: ${error.message}`);
    throw error;
  }
}

async function stopExamModeMac() {
  logToFile('Stopping macOS Exam Mode');
  const appliedRestrictions = store.get('exam_applied_restrictions') || [];
  const settings = store.get('examSettings') || {};
  const util = require('util');
  const { exec: execCmd } = require('child_process');
  const execPromise = util.promisify(execCmd);

  // 1. Unblock exam keyboard shortcuts only (preserves broadcast/mcq/failsafe)
  if (appliedRestrictions.includes('disableAltTab')) {
    try {
      unregisterShortcutsFor('exam');
      // Also try raw unregister as fallback in case they were registered without feature scope
      try {
        const macShortcuts = ['Command+Tab', 'Command+Q', 'Command+Shift+3', 'Command+Shift+4', 'Command+Shift+5', 'Command+W', 'Command+H', 'Command+M'];
        for (const sc of macShortcuts) {
          try { globalShortcut.unregister(sc); } catch (_) {}
        }
      } catch (_) {}
      logToFile('✅ Keyboard shortcuts restored');
    } catch (error) {
      logToFile(`❌ Failed to restore shortcuts: ${error.message}`);
    }
  }

  // 2. Unblock internet (flush pf anchor) — ALWAYS try, even if not in appliedRestrictions
  // This is the critical fix: ensure internet is restored even if state tracking failed
  const shouldUnblockInternet = appliedRestrictions.includes('blockInternet') || settings.blockInternet;
  let pfFlushed = false;
  // Try direct, then sudo, then osascript admin
  try {
    await execPromise('pfctl -a com.labmonitor/exam -F all 2>/dev/null', { timeout: 10000 });
    pfFlushed = true;
  } catch (_) {}
  if (!pfFlushed) {
    try {
      await execPromise('sudo pfctl -a com.labmonitor/exam -F all 2>/dev/null', { timeout: 10000 });
      pfFlushed = true;
    } catch (_) {}
  }
  if (!pfFlushed) {
    try {
      await execPromise('osascript -e \'do shell script "pfctl -a com.labmonitor/exam -F all" with administrator privileges\'', { timeout: 30000 });
      pfFlushed = true;
    } catch (_) {}
  }
  if (!pfFlushed) {
    // Last resort: disable pf entirely
    try { await execPromise('sudo pfctl -d 2>/dev/null || true', { timeout: 5000 }); } catch (_) {}
    try { await execPromise('osascript -e \'do shell script "pfctl -d" with administrator privileges\'', { timeout: 30000 }); } catch (_) {}
  }
  logToFile(pfFlushed ? '✅ Internet access restored (pf anchor flushed)' : '⚠️ pf flush may have failed — internet may still be restricted');
  try { require('fs').unlinkSync('/tmp/labmonitor_exam_pf.conf'); } catch (_) {}

  // 3. Restore printing
  if (appliedRestrictions.includes('blockPrinting') || settings.blockPrinting) {
    try {
      await execPromise('cupsenable -a 2>/dev/null || true', { timeout: 5000 });
      logToFile('✅ Printing restored');
    } catch (error) {
      logToFile(`⚠️ Print restore: ${error.message}`);
    }
  }

  // 4. Stop practical enforcement (app blocking watchdog)
  if (appliedRestrictions.includes('blockApplications')) {
    stopPracticalEnforcement();
    logToFile('✅ App enforcement stopped');
  }

  // 5. Disable ExamManager kiosk
  if (appliedRestrictions.includes('examManagerKiosk') && global.examManager) {
    try {
      await global.examManager.disableExamMode();
      logToFile('✅ ExamManager kiosk disabled');
    } catch (e) {
      logToFile(`⚠️ ExamManager disable: ${e.message}`);
    }
  }

  store.delete('exam_applied_restrictions');
  logToFile('✅ macOS Exam Mode stopped');
}

// ─────────────────────────────────────────────────────────────────────────────
// Linux Exam Mode — uses wmctrl-based app hiding and iptables for network.
// ─────────────────────────────────────────────────────────────────────────────
async function startExamModeLinux(params) {
  logToFile('Starting Linux Exam Mode');
  const settings = (params && params.settings) || {};
  const appliedRestrictions = [];

  try {
    // 1. Block keyboard shortcuts (use feature-scoped registration for proper cleanup)
    if (settings.disableAltTab) {
      try {
        registerShortcutFor('exam', 'Alt+Tab', () => logToFile('⛔ Alt+Tab blocked during exam'));
        registerShortcutFor('exam', 'PrintScreen', () => logToFile('⛔ PrintScreen blocked during exam'));
        appliedRestrictions.push('disableAltTab');
        logToFile('✅ Keyboard shortcuts blocked');
      } catch (error) {
        logToFile(`❌ Failed to block shortcuts: ${error.message}`);
      }
    }

    // 2. Block internet via iptables (keep LAN + backend server accessible)
    if (settings.blockInternet) {
      try {
        const util = require('util');
        const { exec: execCmd } = require('child_process');
        const execPromise = util.promisify(execCmd);

        // Resolve backend server IP so we can whitelist it in the firewall
        const backendAllowCmds = [];
        try {
          if (backendUrl) {
            const parsedUrl = new URL(backendUrl);
            const backendHost = parsedUrl.hostname;
            const dns = require('dns');
            const dnsLookup = util.promisify(dns.lookup);
            try {
              const { address: resolvedIp } = await dnsLookup(backendHost);
              backendAllowCmds.push(`sudo iptables -A OUTPUT -d ${resolvedIp} -j ACCEPT -m comment --comment "labmonitor-exam-allow"`);
              logToFile(`✅ Backend server IP whitelisted in iptables: ${resolvedIp} (from ${backendHost})`);
            } catch (_) {
              backendAllowCmds.push(`sudo iptables -A OUTPUT -d ${backendHost} -j ACCEPT -m comment --comment "labmonitor-exam-allow"`);
              logToFile(`⚠️ DNS lookup failed for ${backendHost}, whitelisting directly in iptables`);
            }
          }
        } catch (e) {
          logToFile(`⚠️ Could not parse backendUrl for iptables whitelist: ${e.message}`);
        }

        // Allow LAN/localhost, allow backend server, allow DNS, then block everything else
        const cmds = [
          'sudo iptables -A OUTPUT -d 127.0.0.0/8 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
          'sudo iptables -A OUTPUT -d 10.0.0.0/8 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
          'sudo iptables -A OUTPUT -d 172.16.0.0/12 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
          'sudo iptables -A OUTPUT -d 192.168.0.0/16 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
          'sudo iptables -A OUTPUT -d 169.254.0.0/16 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
          'sudo iptables -A OUTPUT -d 224.0.0.0/4 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
          // Allow DNS (port 53) so hostname resolution works during exam
          'sudo iptables -A OUTPUT -p tcp --dport 53 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
          'sudo iptables -A OUTPUT -p udp --dport 53 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
          ...backendAllowCmds,
          'sudo iptables -A OUTPUT -j DROP -m comment --comment "labmonitor-exam"'
        ].join(' && ');
        try {
          await execPromise(`${cmds} 2>/dev/null || true`, { timeout: 15000 });
          logToFile('✅ Internet blocked via iptables (LAN still accessible)');
        } catch (err) {
          logToFile(`⚠️ Internet block: ${err.message}`);
        }
        appliedRestrictions.push('blockInternet');
      } catch (error) {
        logToFile(`❌ Failed to block internet: ${error.message}`);
      }
    }

    // 3. Block USB storage
    if (settings.blockUSB) {
      try {
        const util = require('util');
        const { exec: execCmd } = require('child_process');
        const execPromise = util.promisify(execCmd);
        await execPromise('echo "blacklist usb_storage" | sudo tee /etc/modprobe.d/labmonitor-exam-usb.conf && sudo modprobe -r usb_storage 2>/dev/null || true', { timeout: 5000 });
        appliedRestrictions.push('blockUSB');
        logToFile('✅ USB storage blocked');
      } catch (error) {
        logToFile(`❌ Failed to block USB: ${error.message}`);
      }
    }

    // 4. Block applications using practical enforcement
    const blockedApps = settings.blockApplications || [];
    if (blockedApps.length > 0) {
      startPracticalEnforcement({
        mode: 'blocklist',
        blockedApplications: blockedApps,
        allowedApplications: [],
        expiresAt: null
      });
      appliedRestrictions.push('blockApplications');
    }

    // 5. Exam monitoring via ExamManager (clipboard clear, process watchdog, USB alerts)
    if (global.examManager) {
      try {
        await global.examManager.enableExamMode(settings);
        appliedRestrictions.push('examManagerKiosk');
      } catch (e) {
        logToFile(`⚠️ ExamManager: ${e.message}`);
      }
    }

    store.set('exam_applied_restrictions', appliedRestrictions);
    logToFile(`✅ Linux Exam Mode started. Applied restrictions: ${appliedRestrictions.join(', ')}`);
  } catch (error) {
    logToFile(`❌ Error in startExamModeLinux: ${error.message}`);
    throw error;
  }
}

async function stopExamModeLinux() {
  logToFile('Stopping Linux Exam Mode');
  const appliedRestrictions = store.get('exam_applied_restrictions') || [];
  const settings = store.get('examSettings') || {};
  const util = require('util');
  const { exec: execCmd } = require('child_process');
  const execPromise = util.promisify(execCmd);

  // Unblock exam shortcuts — use feature-scoped unregister + raw fallback
  if (appliedRestrictions.includes('disableAltTab')) {
    try {
      unregisterShortcutsFor('exam');
      // Also try raw unregister as fallback
      try {
        globalShortcut.unregister('Alt+Tab');
        globalShortcut.unregister('PrintScreen');
      } catch (_) {}
      logToFile('✅ Keyboard shortcuts restored');
    } catch (e) {
      logToFile(`❌ Shortcut restore: ${e.message}`);
    }
  }

  // Unblock internet — ALWAYS attempt removal even if not in appliedRestrictions
  // This is the critical fix: ensure internet is restored even if state tracking failed
  try {
    // Remove both the DROP rule and the ACCEPT rules we added (order matters: DROP first)
    const cmds = [
      'sudo iptables -D OUTPUT -j DROP -m comment --comment "labmonitor-exam"',
      'sudo iptables -D OUTPUT -d 224.0.0.0/4 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
      'sudo iptables -D OUTPUT -d 169.254.0.0/16 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
      'sudo iptables -D OUTPUT -d 192.168.0.0/16 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
      'sudo iptables -D OUTPUT -d 172.16.0.0/12 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
      'sudo iptables -D OUTPUT -d 10.0.0.0/8 -j ACCEPT -m comment --comment "labmonitor-exam-allow"',
      'sudo iptables -D OUTPUT -d 127.0.0.0/8 -j ACCEPT -m comment --comment "labmonitor-exam-allow"'
    ].join(' ; ');
    await execPromise(`${cmds} 2>/dev/null || true`, { timeout: 15000 });
    logToFile('✅ Internet restored (iptables rules removed)');
  } catch (e) {
    logToFile(`⚠️ Internet restore: ${e.message}`);
    // Retry: flush all OUTPUT rules as fallback (more aggressive but ensures restoration)
    try {
      await execPromise('sudo iptables -F OUTPUT 2>/dev/null || true', { timeout: 5000 });
      logToFile('✅ Flushed OUTPUT chain as fallback');
    } catch (_) {}
  }

  // Unblock USB
  if (appliedRestrictions.includes('blockUSB') || settings.blockUSB) {
    try {
      await execPromise('sudo rm -f /etc/modprobe.d/labmonitor-exam-usb.conf && sudo modprobe usb_storage 2>/dev/null || true', { timeout: 5000 });
      logToFile('✅ USB restored');
    } catch (e) {
      logToFile(`❌ USB restore: ${e.message}`);
    }
  }

  // Stop app enforcement
  if (appliedRestrictions.includes('blockApplications')) {
    stopPracticalEnforcement();
    logToFile('✅ App enforcement stopped');
  }

  // Disable ExamManager kiosk
  if (appliedRestrictions.includes('examManagerKiosk') && global.examManager) {
    try {
      await global.examManager.disableExamMode();
    } catch (e) {
      logToFile(`⚠️ ExamManager disable: ${e.message}`);
    }
  }

  store.delete('exam_applied_restrictions');
  logToFile('✅ Linux Exam Mode stopped');
}

// Windows-specific exam mode functions
async function startExamModeWindows(params) {
  logToFile('Starting Windows Exam Mode');
  const settings = (params && params.settings) || {};
  const appliedRestrictions = [];

  try {
    // Disable Task Manager
    if (settings.disableTaskManager) {
      try {
        const prev = await readRegistryValue('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', 'DisableTaskMgr');
        store.set('exam_prev_DisableTaskMgr', prev);
        await executeCommand('reg add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System /v DisableTaskMgr /t REG_DWORD /d 1 /f');
        appliedRestrictions.push('disableTaskManager');
        logToFile('✅ Task Manager disabled (previous=' + String(prev) + ')');
      } catch (error) {
        logToFile(`❌ Failed to disable Task Manager: ${error.message}`);
      }
    }

    // Stop Printing Service
    // Backend normalizes to `blockPrinting`, but also accept legacy `disablePrinting`
    if (settings.blockPrinting || settings.disablePrinting) {
      try {
        // Check if spooler is running before trying to stop it
        const spoolerStatus = await executeCommand('sc query spooler').catch(() => null);
        if (spoolerStatus && spoolerStatus.includes('RUNNING')) {
          await executeCommand('net stop spooler');
          appliedRestrictions.push('blockPrinting');
          logToFile('✅ Printing service stopped');
        } else {
          logToFile('ℹ️ Spooler service not running, skipping');
        }
      } catch (error) {
        logToFile(`❌ Failed to stop printing service: ${error.message}`);
      }
    }

    // Disable Alt+Tab, PrintScreen, Ctrl+Shift+Esc, Win+key shortcuts
    if (settings.blockAltTab || settings.disableAltTab) {
      try {
        const winExamShortcuts = [
          'Alt+Tab', 'PrintScreen', 'Alt+F4', 'Alt+Escape',
          'CommandOrControl+Shift+Escape',  // Ctrl+Shift+Esc = Task Manager
          'Super',                           // Win key (Start menu)
          'Super+D',                         // Win+D = Show desktop
          'Super+E',                         // Win+E = File Explorer
          'Super+R',                         // Win+R = Run dialog
          'Super+L',                         // Win+L = Lock (best-effort)
          'Super+Tab',                       // Win+Tab = Task View
        ];
        for (const sc of winExamShortcuts) {
          try {
            globalShortcut.register(sc, () => {
              logToFile(`⛔ ${sc} blocked during exam`);
            });
          } catch (_) {
            // Some shortcuts may not be registerable — that's OK
          }
        }
        appliedRestrictions.push('blockAltTab');
        logToFile('✅ Keyboard shortcuts blocked (Alt+Tab, PrintScreen, Win+keys, Ctrl+Shift+Esc)');
      } catch (error) {
        logToFile(`❌ Failed to disable shortcuts: ${error.message}`);
      }
    }

    // Prevent logout / user switch via registry
    if (settings.preventLogout) {
      try {
        // Save previous NoLogoff state
        const prevLogoff = await readRegistryValue(
          'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer',
          'NoLogoff'
        );
        store.set('exam_prev_NoLogoff', prevLogoff);
        // Set NoLogoff=1 to remove shutdown/logoff/switch user from Start menu
        await executeCommand(
          'reg add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer /v NoLogoff /t REG_DWORD /d 1 /f'
        );
        // Also disable Lock Workstation (Win+L)
        const prevDisableLock = await readRegistryValue(
          'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System',
          'DisableLockWorkstation'
        );
        store.set('exam_prev_DisableLockWorkstation', prevDisableLock);
        await executeCommand(
          'reg add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System /v DisableLockWorkstation /t REG_DWORD /d 1 /f'
        );
        appliedRestrictions.push('preventLogout');
        logToFile('✅ Logout/lock workstation disabled via registry');
      } catch (error) {
        logToFile(`❌ Failed to prevent logout: ${error.message}`);
      }
    }

    // Disable USB Storage — comprehensive multi-strategy approach
    if (settings.blockUSB || settings.blockUsb) {
      try {
        // Strategy 1: Disable USBSTOR driver (prevents NEW USB mass storage devices)
        try {
          const prevUsb = await readRegistryValue('HKLM\\SYSTEM\\CurrentControlSet\\Services\\USBSTOR', 'Start');
          store.set('exam_prev_USBSTOR_Start', prevUsb);
          await executeCommand('reg add HKLM\\SYSTEM\\CurrentControlSet\\Services\\USBSTOR /v Start /t REG_DWORD /d 4 /f');
          logToFile('✅ USB storage USBSTOR driver disabled (previous=' + String(prevUsb) + ')');
        } catch (e) {
          logToFile('⚠️ USBSTOR disable failed (may need admin): ' + String(e.message || e));
        }

        // Strategy 2: Set StorageDevicePolicies WriteProtect — makes USB storage read-only
        try {
          // Ensure the key exists
          await executeCommand('reg add HKLM\\SYSTEM\\CurrentControlSet\\Control\\StorageDevicePolicies /f').catch(() => {});
          const prevWP = await readRegistryValue('HKLM\\SYSTEM\\CurrentControlSet\\Control\\StorageDevicePolicies', 'WriteProtect').catch(() => null);
          store.set('exam_prev_WriteProtect', prevWP);
          await executeCommand('reg add HKLM\\SYSTEM\\CurrentControlSet\\Control\\StorageDevicePolicies /v WriteProtect /t REG_DWORD /d 1 /f');
          logToFile('✅ USB storage write-protect enabled via StorageDevicePolicies');
        } catch (e) {
          logToFile('⚠️ StorageDevicePolicies WriteProtect failed: ' + String(e.message || e));
        }

        // Strategy 3: Block USB storage class installation via Group Policy registry
        try {
          const usbStorClassGuid = '{36FC9E60-C465-11CF-8056-444553540000}'; // USB mass storage class GUID
          const regPath = `HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Restrictions\\DenyDeviceClasses`;
          await executeCommand(`reg add "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Restrictions" /v DenyDeviceClasses /t REG_DWORD /d 1 /f`);
          await executeCommand(`reg add "${regPath}" /v 1 /t REG_SZ /d "${usbStorClassGuid}" /f`);
          store.set('exam_usb_deny_class', true);
          logToFile('✅ USB storage class installation blocked via DeviceInstall policy');
        } catch (e) {
          logToFile('⚠️ DeviceInstall class restriction failed: ' + String(e.message || e));
        }

        // Strategy 4: Dismount/eject currently connected removable USB storage drives
        try {
          const psEject = `
            $volumes = Get-Volume | Where-Object { $_.DriveType -eq 'Removable' -and $_.DriveLetter };
            foreach ($v in $volumes) {
              try {
                $letter = $v.DriveLetter;
                $eject = New-Object -ComObject Shell.Application;
                $eject.Namespace(17).ParseName("$letter" + ':').InvokeVerb('Eject');
                Write-Output "Ejected $letter";
              } catch { Write-Output "Failed to eject $($v.DriveLetter): $_" }
            }
          `;
          const ejected = await executePowerShell(psEject).catch(() => '');
          if (ejected && ejected.trim()) {
            logToFile('✅ Removable drives ejected: ' + ejected.trim().replace(/\n/g, ', '));
          } else {
            logToFile('ℹ️ No removable drives to eject');
          }
        } catch (e) {
          logToFile('⚠️ USB drive eject failed: ' + String(e.message || e));
        }

        appliedRestrictions.push('blockUSB');
        logToFile('✅ USB storage blocking applied (4 strategies)');
      } catch (error) {
        logToFile(`❌ Failed to disable USB storage: ${error.message}`);
      }
    }

    // Block Internet Access (but keep LAN/localhost + backend server accessible)
    if (settings.blockInternet) {
      try {
        const ts = Date.now();
        // First, create ALLOW rules for local/LAN traffic so they take precedence
        const allowRuleName = `ExamModeAllow_${ts}`;
        const localSubnets = [
          '127.0.0.0/8',       // Localhost
          '10.0.0.0/8',        // Private Class A
          '172.16.0.0/12',     // Private Class B
          '192.168.0.0/16',    // Private Class C
          '169.254.0.0/16',    // Link-local
          '224.0.0.0/4'        // Multicast (for mDNS, etc.)
        ];

        // Resolve backend server IP so agent stays connected during exam
        try {
          if (backendUrl) {
            const parsedUrl = new URL(backendUrl);
            const backendHost = parsedUrl.hostname;
            const dns = require('dns');
            const util = require('util');
            const dnsLookup = util.promisify(dns.lookup);
            try {
              const { address: resolvedIp } = await dnsLookup(backendHost);
              // Add the resolved IP as /32 so it's included in the allow rule
              localSubnets.push(`${resolvedIp}/32`);
              logToFile(`✅ Backend server IP whitelisted in firewall: ${resolvedIp} (from ${backendHost})`);
            } catch (_) {
              // If DNS failed, try using the hostname as-is (works if it's already an IP)
              if (/^\d+\.\d+\.\d+\.\d+$/.test(backendHost)) {
                localSubnets.push(`${backendHost}/32`);
              }
              logToFile(`⚠️ DNS lookup failed for ${backendHost}, using raw value if IP`);
            }
          }
        } catch (e) {
          logToFile(`⚠️ Could not parse backendUrl for firewall whitelist: ${e.message}`);
        }

        // Create a single allow rule for all local subnets + backend server
        const localRanges = localSubnets.join(',');
        await executeCommand(`netsh advfirewall firewall add rule name="${allowRuleName}" dir=out action=allow remoteip="${localRanges}" protocol=any`);
        store.set('exam_firewall_allow_rule', allowRuleName);
        logToFile(`✅ LAN allow rule created: ${allowRuleName}`);

        // Allow DNS (port 53) so hostname resolution works during exam mode
        const dnsRuleName = `ExamModeDNS_${ts}`;
        await executeCommand(`netsh advfirewall firewall add rule name="${dnsRuleName}" dir=out action=allow protocol=udp remoteport=53`);
        await executeCommand(`netsh advfirewall firewall add rule name="${dnsRuleName}_tcp" dir=out action=allow protocol=tcp remoteport=53`);
        store.set('exam_firewall_dns_rule', dnsRuleName);

        // Then, create a BLOCK rule for all other outbound traffic (lower priority)
        const blockRuleName = `ExamModeBlock_${ts}`;
        await executeCommand(`netsh advfirewall firewall add rule name="${blockRuleName}" dir=out action=block protocol=any`);
        store.set('exam_firewall_rule', blockRuleName);
        
        // Save previous WinHTTP proxy
        try {
          const proxy = await executeCommand('netsh winhttp show proxy');
          store.set('exam_prev_winhttp_proxy', proxy);
        } catch (e) {
          logToFile('⚠️ Failed to read previous WinHTTP proxy: ' + String(e));
        }
        
        appliedRestrictions.push('blockInternet');
        logToFile(`✅ Internet access blocked (allow=${allowRuleName}, block=${blockRuleName}) — LAN still accessible`);
      } catch (error) {
        logToFile(`❌ Failed to block internet access: ${error.message}`);
      }
    }

    // Block specific applications — kill once then start persistent enforcement
    if (settings.blockApplications && Array.isArray(settings.blockApplications) && settings.blockApplications.length > 0) {
      // Step 1: Resolve display names to actual Windows exe names
      const blockedExeNames = _resolveBlockedExeNames(settings.blockApplications);
      logToFile(`Exam mode: resolved blocked apps to exe names: [${blockedExeNames.join(', ')}]`);

      // Step 2: Apply IFEO blocking to PREVENT blocked apps from launching at all
      try {
        const ifeoResults = await _winApplyIFEO(blockedExeNames);
        store.set('exam_ifeo_blocked_exes', blockedExeNames);
        logToFile(`✅ IFEO blocks applied for ${ifeoResults.length} executables: [${ifeoResults.map(r => r.exe).join(', ')}]`);
      } catch (e) {
        logToFile(`⚠️ IFEO blocking partially failed: ${e.message}`);
      }

      // Step 2b: Block UWP/Store apps — disable matching AppxPackages so they can't launch
      try {
        await _winBlockUWPApps(settings.blockApplications);
      } catch (e) {
        logToFile(`⚠️ UWP blocking failed (non-critical): ${e.message}`);
      }

      // Step 2c: Add per-exe Windows Firewall outbound block rules
      // Prevents blocked apps from phoning home even if they somehow start
      try {
        await _winAddAppFirewallBlocks(blockedExeNames);
      } catch (e) {
        logToFile(`⚠️ Per-app firewall blocks failed (non-critical): ${e.message}`);
      }

      // Step 3: Force-kill all currently running blocked apps
      for (const exe of blockedExeNames) {
        try {
          await _winKillApp(exe.replace(/\.exe$/i, ''));
          logToFile(`✅ Killed blocked application: ${exe}`);
        } catch (error) {
          logToFile(`⚠️ Could not kill application ${exe}: ${error.message}`);
        }
      }
      // Also kill by display name (catches apps whose exe name doesn't match the mapping)
      for (const app of settings.blockApplications) {
        try {
          await killProcess({ process_name: app });
        } catch (_) {}
      }

      // Step 4: Start continuous enforcement watchdog to catch anything that slips through
      // (IFEO handles most cases, but this catches edge cases like renamed executables,
      //  portable apps, or apps launched before IFEO took effect)
      startPracticalEnforcement({
        mode: 'blocklist',
        blockedApplications: settings.blockApplications,
        allowedApplications: [],
        expiresAt: null
      });
      appliedRestrictions.push('blockApplications');
    }

    // Exam monitoring via ExamManager (clipboard clear, process watchdog, USB alerts)
    if (global.examManager) {
      try {
        await global.examManager.enableExamMode(settings);
        appliedRestrictions.push('examManagerKiosk');
        logToFile('✅ ExamManager monitoring activated (no lock screen)');
      } catch (e) {
        logToFile(`⚠️ ExamManager: ${e.message}`);
      }
    }

    store.set('exam_applied_restrictions', appliedRestrictions);
    logToFile(`✅ Windows Exam Mode started. Applied restrictions: ${appliedRestrictions.join(', ')}`);
  } catch (error) {
    logToFile(`❌ Error in startExamModeWindows: ${error.message}`);
    throw error;
  }
}

async function stopExamModeWindows() {
  logToFile('Stopping Windows Exam Mode');
  const settings = store.get('examSettings') || {};
  const appliedRestrictions = store.get('exam_applied_restrictions') || [];
  const cleanupResults = [];

  // Helper function to parse registry values consistently
  const parseRegistryValue = (value) => {
    if (!value || value === 'undefined' || value === 'null') return null;
    const str = String(value).trim();
    // Handle hex format (0x1, 0x0, etc)
    if (str.startsWith('0x')) {
      return parseInt(str, 16);
    }
    // Handle decimal format
    if (/^\d+$/.test(str)) {
      return parseInt(str, 10);
    }
    return null;
  };

  // Re-enable Task Manager
  if (settings.disableTaskManager || appliedRestrictions.includes('disableTaskManager')) {
    try {
      const prev = store.get('exam_prev_DisableTaskMgr');
      const parsedValue = parseRegistryValue(prev);
      
      if (parsedValue !== null) {
        await executeCommand(`reg add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System /v DisableTaskMgr /t REG_DWORD /d ${parsedValue} /f`);
        logToFile(`✅ Task Manager restored to previous value: ${prev} (parsed: ${parsedValue})`);
        
        // Verify restoration
        const currentValue = await readRegistryValue('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System', 'DisableTaskMgr');
        if (String(currentValue) !== String(parsedValue) && String(currentValue) !== String(prev)) {
          logToFile(`⚠️ Task Manager verification failed - expected ${parsedValue}, got ${currentValue}`);
          cleanupResults.push('disableTaskManager: verification failed');
        } else {
          cleanupResults.push('disableTaskManager: restored');
        }
      } else {
        // No previous value or it was not set - delete the key
        await executeCommand('reg delete HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System /v DisableTaskMgr /f').catch(() => {});
        logToFile('✅ Task Manager setting removed (no previous value)');
        cleanupResults.push('disableTaskManager: restored');
      }
      store.delete('exam_prev_DisableTaskMgr');
    } catch (error) {
      logToFile(`❌ Failed to enable Task Manager: ${error.message}`);
      cleanupResults.push('disableTaskManager: failed');
    }
  }

  // Restart Printing Service
  // Accept both `blockPrinting` (current normalized) and legacy `disablePrinting`
  if (settings.blockPrinting || settings.disablePrinting || appliedRestrictions.includes('disablePrinting') || appliedRestrictions.includes('blockPrinting')) {
    try {
      const spoolerStatus = await executeCommand('sc query spooler').catch(() => null);
      if (spoolerStatus && !spoolerStatus.includes('RUNNING')) {
        await executeCommand('net start spooler');
        logToFile('✅ Printing service started');
        cleanupResults.push('disablePrinting: restored');
      } else {
        logToFile('ℹ️ Spooler already running');
        cleanupResults.push('disablePrinting: already running');
      }
    } catch (error) {
      logToFile(`❌ Failed to start printing service: ${error.message}`);
      cleanupResults.push('disablePrinting: failed');
    }
  }

  // Re-enable all keyboard shortcuts blocked during exam
  if (settings.blockAltTab || settings.disableAltTab || appliedRestrictions.includes('blockAltTab')) {
    try {
      const winExamShortcuts = [
        'Alt+Tab', 'PrintScreen', 'Alt+F4', 'Alt+Escape',
        'CommandOrControl+Shift+Escape',
        'Super', 'Super+D', 'Super+E', 'Super+R', 'Super+L', 'Super+Tab',
      ];
      for (const sc of winExamShortcuts) {
        try { globalShortcut.unregister(sc); } catch (_) {}
      }
      logToFile('✅ All exam keyboard shortcuts unregistered');
      cleanupResults.push('blockAltTab: restored');
    } catch (error) {
      logToFile(`❌ Failed to re-enable shortcuts: ${error.message}`);
      cleanupResults.push('blockAltTab: failed');
    }
  }

  // Restore logout/lock workstation (preventLogout)
  if (settings.preventLogout || appliedRestrictions.includes('preventLogout')) {
    try {
      // Restore NoLogoff
      const prevLogoff = store.get('exam_prev_NoLogoff');
      const parsedLogoff = parseRegistryValue(prevLogoff);
      if (parsedLogoff !== null) {
        await executeCommand(`reg add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer /v NoLogoff /t REG_DWORD /d ${parsedLogoff} /f`);
        logToFile(`✅ NoLogoff restored to previous value: ${parsedLogoff}`);
      } else {
        await executeCommand('reg delete HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer /v NoLogoff /f').catch(() => {});
        logToFile('✅ NoLogoff registry key removed');
      }
      store.delete('exam_prev_NoLogoff');

      // Restore DisableLockWorkstation
      const prevLock = store.get('exam_prev_DisableLockWorkstation');
      const parsedLock = parseRegistryValue(prevLock);
      if (parsedLock !== null) {
        await executeCommand(`reg add HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System /v DisableLockWorkstation /t REG_DWORD /d ${parsedLock} /f`);
        logToFile(`✅ DisableLockWorkstation restored to previous value: ${parsedLock}`);
      } else {
        await executeCommand('reg delete HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System /v DisableLockWorkstation /f').catch(() => {});
        logToFile('✅ DisableLockWorkstation registry key removed');
      }
      store.delete('exam_prev_DisableLockWorkstation');
      cleanupResults.push('preventLogout: restored');
    } catch (error) {
      logToFile(`❌ Failed to restore logout settings: ${error.message}`);
      cleanupResults.push('preventLogout: failed');
    }
  }

  // Re-enable USB Storage — reverse all blocking strategies
  if (settings.blockUSB || settings.blockUsb || appliedRestrictions.includes('blockUSB')) {
    try {
      // Reverse Strategy 1: Restore USBSTOR driver Start value
      try {
        const prevUsb = store.get('exam_prev_USBSTOR_Start');
        const parsedValue = parseRegistryValue(prevUsb);
        
        if (parsedValue !== null) {
          await executeCommand(`reg add HKLM\\SYSTEM\\CurrentControlSet\\Services\\USBSTOR /v Start /t REG_DWORD /d ${parsedValue} /f`);
          logToFile(`✅ USB storage Start restored to previous value: ${prevUsb} (parsed: ${parsedValue})`);
          
          // Verify restoration
          const currentValue = await readRegistryValue('HKLM\\SYSTEM\\CurrentControlSet\\Services\\USBSTOR', 'Start');
          if (String(currentValue) !== String(parsedValue) && String(currentValue) !== String(prevUsb)) {
            logToFile(`⚠️ USB storage verification failed - expected ${parsedValue}, got ${currentValue}`);
          }
        } else {
          // Default to 3 (manual start) if no previous value
          await executeCommand('reg add HKLM\\SYSTEM\\CurrentControlSet\\Services\\USBSTOR /v Start /t REG_DWORD /d 3 /f');
          logToFile('✅ USB storage Start set to default 3 (no previous value)');
        }
        store.delete('exam_prev_USBSTOR_Start');
      } catch (e) {
        logToFile('⚠️ USBSTOR restore failed: ' + String(e.message || e));
      }

      // Reverse Strategy 2: Remove StorageDevicePolicies WriteProtect
      try {
        const prevWP = store.get('exam_prev_WriteProtect');
        if (prevWP !== null && prevWP !== undefined) {
          const parsedWP = parseRegistryValue(prevWP);
          if (parsedWP !== null) {
            await executeCommand(`reg add HKLM\\SYSTEM\\CurrentControlSet\\Control\\StorageDevicePolicies /v WriteProtect /t REG_DWORD /d ${parsedWP} /f`);
          } else {
            await executeCommand('reg delete HKLM\\SYSTEM\\CurrentControlSet\\Control\\StorageDevicePolicies /v WriteProtect /f').catch(() => {});
          }
          logToFile('✅ USB StorageDevicePolicies WriteProtect restored');
        } else {
          await executeCommand('reg delete HKLM\\SYSTEM\\CurrentControlSet\\Control\\StorageDevicePolicies /v WriteProtect /f').catch(() => {});
          logToFile('✅ USB StorageDevicePolicies WriteProtect removed');
        }
        store.delete('exam_prev_WriteProtect');
      } catch (e) {
        logToFile('⚠️ StorageDevicePolicies restore failed: ' + String(e.message || e));
      }

      // Reverse Strategy 3: Remove DeviceInstall class restriction
      try {
        if (store.get('exam_usb_deny_class')) {
          await executeCommand('reg delete "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Restrictions\\DenyDeviceClasses" /f').catch(() => {});
          await executeCommand('reg delete "HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeviceInstall\\Restrictions" /v DenyDeviceClasses /f').catch(() => {});
          store.delete('exam_usb_deny_class');
          logToFile('✅ USB DeviceInstall class restriction removed');
        }
      } catch (e) {
        logToFile('⚠️ DeviceInstall restriction removal failed: ' + String(e.message || e));
      }

      cleanupResults.push('blockUSB: restored');
    } catch (error) {
      logToFile(`❌ Failed to enable USB storage: ${error.message}`);
      cleanupResults.push('blockUSB: failed');
    }
  }

  // Unblock Internet Access — ALWAYS attempt firewall cleanup regardless of settings
  // This is the critical fix: use multiple strategies to ensure rules are removed
  {
    let firewallCleaned = false;
    try {
      // Strategy 1: Remove stored named rules (timestamped)
      const ruleName = store.get('exam_firewall_rule');
      if (ruleName) {
        try {
          await executeCommand(`netsh advfirewall firewall delete rule name="${ruleName}"`);
          logToFile('✅ Removed block firewall rule: ' + ruleName);
          firewallCleaned = true;
        } catch (e) {
          logToFile('⚠️ Could not remove stored block rule ' + ruleName + ': ' + (e.message || e));
        }
        store.delete('exam_firewall_rule');
      }

      const allowRuleName = store.get('exam_firewall_allow_rule');
      if (allowRuleName) {
        try {
          await executeCommand(`netsh advfirewall firewall delete rule name="${allowRuleName}"`);
          logToFile('✅ Removed LAN allow rule: ' + allowRuleName);
          firewallCleaned = true;
        } catch (e) {
          logToFile('⚠️ Could not remove stored allow rule ' + allowRuleName + ': ' + (e.message || e));
        }
        store.delete('exam_firewall_allow_rule');
      }

      // Remove DNS allow rules (both UDP and TCP)
      const dnsRuleName = store.get('exam_firewall_dns_rule');
      if (dnsRuleName) {
        try {
          await executeCommand(`netsh advfirewall firewall delete rule name="${dnsRuleName}"`);
          logToFile('✅ Removed DNS allow rule: ' + dnsRuleName);
          firewallCleaned = true;
        } catch (e) {
          logToFile('⚠️ Could not remove DNS rule ' + dnsRuleName + ': ' + (e.message || e));
        }
        try {
          await executeCommand(`netsh advfirewall firewall delete rule name="${dnsRuleName}_tcp"`);
        } catch (_) {}
        store.delete('exam_firewall_dns_rule');
      }

      // Strategy 2: Try generic fallback names
      try {
        await executeCommand('netsh advfirewall firewall delete rule name="ExamModeBlock"').catch(() => {});
      } catch (_) {}
      try {
        await executeCommand('netsh advfirewall firewall delete rule name="ExamModeAllow"').catch(() => {});
      } catch (_) {}

      // Strategy 3: Scan for any orphaned ExamMode* rules with timestamped names
      // Matches ExamModeBlock_*, ExamModeAllow_*, ExamModeDNS_*, ExamModeDNS_*_tcp
      try {
        const rulesOutput = await executeCommand('netsh advfirewall firewall show rule name=all dir=out');
        const ruleLines = (rulesOutput || '').split('\n');
        for (const line of ruleLines) {
          const match = line.match(/Rule Name:\s+(ExamMode(?:Block|Allow|DNS)(?:_tcp)?_?\d*)/i);
          if (match) {
            try {
              await executeCommand(`netsh advfirewall firewall delete rule name="${match[1]}" dir=out`);
              logToFile('✅ Removed orphaned firewall rule: ' + match[1]);
              firewallCleaned = true;
            } catch (_) {}
          }
        }
      } catch (e) {
        logToFile('ℹ️ Could not scan for orphaned rules: ' + String(e));
      }

      // Restore WinHTTP proxy
      const prevProxy = store.get('exam_prev_winhttp_proxy');
      if (prevProxy) {
        try {
          await executeCommand('netsh winhttp reset proxy');
          logToFile('✅ WinHTTP proxy reset');
        } catch (e) {
          logToFile('⚠️ Failed to restore WinHTTP proxy: ' + String(e));
        }
        store.delete('exam_prev_winhttp_proxy');
      }

      // Flush DNS and reset network
      try {
        await executeCommand('ipconfig /flushdns');
        logToFile('✅ Flushed DNS cache');
      } catch (e) {
        logToFile('⚠️ Failed to flush DNS: ' + String(e));
      }
      
      cleanupResults.push('blockInternet: restored');
    } catch (error) {
      logToFile(`❌ Failed to unblock internet access: ${error.message}`);
      cleanupResults.push('blockInternet: failed');
    }
  }

  // Stop practical enforcement (app blocking watchdog) and remove IFEO blocks
  {
    // Always stop the enforcement watchdog timer
    stopPracticalEnforcement();
    cleanupResults.push('blockApplications: watchdog stopped');

    // Remove IFEO (Image File Execution Options) blocks so apps can launch again
    const ifeoExes = store.get('exam_ifeo_blocked_exes', []);
    if (ifeoExes.length > 0) {
      try {
        await _winRemoveIFEO(ifeoExes);
        logToFile(`✅ IFEO blocks removed for: [${ifeoExes.join(', ')}]`);
        cleanupResults.push('IFEO: restored');
      } catch (e) {
        logToFile(`⚠️ Failed to remove some IFEO blocks: ${e.message}`);
        cleanupResults.push('IFEO: partial');
      }
      store.delete('exam_ifeo_blocked_exes');
    }

    // Also scan for any leftover IFEO Debugger="nul" keys and remove them
    // (safety net in case the stored list was lost)
    try {
      const ifeoScan = await executeCommand(
        'reg query "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options" /s /v Debugger 2>nul'
      ).catch(() => '');
      if (ifeoScan) {
        const lines = ifeoScan.split(/\r?\n/);
        let currentKey = '';
        for (const line of lines) {
          const keyMatch = line.match(/^HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\(.+)/i);
          if (keyMatch) {
            currentKey = keyMatch[0];
            continue;
          }
          // Use precise match: value must be exactly "nul" (not "null", "nullsoft", etc.)
          if (line.includes('Debugger') && /REG_SZ\s+nul\s*$/i.test(line) && currentKey) {
            try {
              await executeCommand(`reg delete "${currentKey}" /v Debugger /f`);
              logToFile(`✅ Removed leftover IFEO block: ${currentKey}`);
            } catch (_) {}
          }
        }
      }
    } catch (_) {}

    // Clean up stored previous debugger values
    store.delete('exam_ifeo_prev_debuggers');

    // Restore UWP apps that were removed during exam mode
    try {
      await _winUnblockUWPApps();
      cleanupResults.push('UWP: restored');
    } catch (e) {
      logToFile(`⚠️ Failed to restore UWP apps: ${e.message}`);
      cleanupResults.push('UWP: failed');
    }

    // Remove per-app firewall block rules
    try {
      await _winRemoveAppFirewallBlocks();
      cleanupResults.push('appFirewall: restored');
    } catch (e) {
      logToFile(`⚠️ Failed to remove app firewall rules: ${e.message}`);
      cleanupResults.push('appFirewall: failed');
    }

    // Clear any stored blockedProcesses from the blockProcess/unblockProcess commands
    store.set('blockedProcesses', []);
  }

  // Disable ExamManager kiosk
  if (appliedRestrictions.includes('examManagerKiosk') && global.examManager) {
    try {
      await global.examManager.disableExamMode();
      cleanupResults.push('examManagerKiosk: disabled');
      logToFile('✅ ExamManager kiosk disabled');
    } catch (e) {
      logToFile(`⚠️ ExamManager disable: ${e.message}`);
      cleanupResults.push('examManagerKiosk: failed');
    }
  }

  // Clean up stored restriction tracking
  store.delete('exam_applied_restrictions');
  
  logToFile(`✅ Windows Exam Mode stopped. Cleanup results: ${cleanupResults.join(', ')}`);
}

async function sendMessage(params) {
  try {
    const { message, title = 'LabMonitor Message' } = params;
    
    // Show in main window
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('show-message', { message, title });
    }
    
    console.log(`💬 Message sent: ${message}`);
  } catch (error) {
    console.error('❌ Send message error:', error);
  }
}

// ============================================================================ 
// IPC Handlers
// ============================================================================ 

ipcMain.handle('get-device-id', () => deviceId);
ipcMain.handle('get-backend-url', () => backendUrl);
ipcMain.handle('get-device-info', () => getDeviceInfo());
ipcMain.handle('get-device-status', () => getDeviceStatus());
ipcMain.handle('get-app-version', () => app.getVersion());
ipcMain.handle('get-is-service-installed', () => isServiceInstalled);

// Renderer -> Main: report command results back to server via SocketService
ipcMain.on('agent:command-result', (event, data) => {
  try {
    const validated = validateCommandResultPayload(data || {});
    if (!validated.valid) {
      console.warn('Rejected agent:command-result from renderer:', validated.reason);
      return;
    }
    const safe = sanitizeObjectMain(data);
    if (global.socketService && typeof global.socketService.reportCommandResult === 'function') {
      global.socketService.reportCommandResult(safe).catch(err => console.error('Failed to report command result:', err && err.message ? err.message : err));
    } else {
      console.warn('agent:command-result received but socketService unavailable');
    }
  } catch (e) {
    console.error('Error handling agent:command-result IPC:', e && e.message ? e.message : e);
  }
});

ipcMain.handle('set-backend-url', async (event, url, opts) => {
  // opts may contain { force: true } to skip health check
  if (!opts || typeof opts !== 'object') opts = {};
  if (!isAdminAuthenticated()) {
    return { success: false, error: 'auth_required' };
  }

  const inputUrl = normalizeUrl(url);
  // Strip trailing /api if present so stored backend base is consistent
  const sanitized = inputUrl.replace(/\/api$/i, '');

  // If not forcing, test connection first
  if (!opts.force) {
    try {
      const allowInsecureTLS = store.get('allowInsecureTLS', false);
      const client = createAxiosClient(inputUrl, allowInsecureTLS);
      await client.get(`/api/health`);
    } catch (error) {
      // Try http fallback
      if (inputUrl.startsWith('https://')) {
        try {
          const httpUrl = inputUrl.replace('https://', 'http://');
          const client = createAxiosClient(httpUrl, false);
          await client.get(`/api/health`);
          // if success, use httpUrl
          backendUrl = httpUrl;
          store.set('backendUrl', backendUrl);
          // Reset connection state so connectToBackend() actually runs
          connectionState = 'disconnected';
          // Update SocketService URL and force reconnect
          if (global.socketService) {
            const newWsUrl = backendUrl
              .replace(/^https:\/\//i, 'wss://')
              .replace(/^http:\/\//i, 'ws://');
            global.socketService.setUrl(newWsUrl);
          }
          await connectToBackend();
          // Force WebSocket reconnect after new token is obtained
          if (global.socketService) {
            global.socketService.forceReconnect();
          }
          return { success: true, url: backendUrl };
        } catch (e2) {
          return { success: false, error: e2.message };
        }
      }
      return { success: false, error: error.message };
    }
  }

  // Save and reconnect (use sanitized base)
  backendUrl = sanitized;
  store.set('backendUrl', backendUrl);

  // CRITICAL: Reset connection state so connectToBackend() guard doesn't skip
  connectionState = 'disconnected';

  // Update SocketService URL so it connects to the new server
  if (global.socketService) {
    const newWsUrl = backendUrl
      .replace(/^https:\/\//i, 'wss://')
      .replace(/^http:\/\//i, 'ws://');
    global.socketService.setUrl(newWsUrl);
  }

  await connectToBackend();

  // Force WebSocket reconnect after connectToBackend() obtains new token
  if (global.socketService) {
    global.socketService.forceReconnect();
  }

  return { success: true, url: backendUrl };
});

// Require password on open/getter/setter
ipcMain.handle('get-require-password-on-open', () => {
  return !!store.get('requirePasswordOnOpen', false);
});

ipcMain.handle('set-require-password-on-open', (event, value) => {
  if (!isAdminAuthenticated()) return { success: false, error: 'auth_required' };
  store.set('requirePasswordOnOpen', !!value);
  return { success: true };
});

// Autostart setting
ipcMain.handle('set-autostart', (event, enabled) => {
  if (!isAdminAuthenticated()) return { success: false, error: 'auth_required' };
  try {
    app.setLoginItemSettings({ openAtLogin: !!enabled, openAsHidden: true, args: ['--hidden', '--autostart'] });
    store.set('autoStart', !!enabled);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('get-autostart', () => {
  return !!store.get('autoStart', false);
});

// Terminate agent (force quit) - require explicit admin authorization or password
ipcMain.handle('terminate-agent', async (event, maybePassword) => {
  try {
    // If an admin password is set, require password verification on sensitive ops
    const hasProtection = hasAdminPasswordSet();
    const now = Date.now();

    // Enforce lockout
    if (adminAuthState.lockedUntil && now < adminAuthState.lockedUntil) {
      return { success: false, error: 'admin_locked' };
    }

    let authorized = false;
    if (!hasProtection) {
      // no admin password set -> fall back to session check
      authorized = isAdminAuthenticated();
    } else {
      // If a password string was supplied, verify it here
      if (typeof maybePassword === 'string' && maybePassword.length > 0) {
        if (verifyAdminPassword(maybePassword)) {
          authorized = true;
          // reset failure state on success
          adminAuthState.failures = 0;
          adminAuthState.firstFailureAt = 0;
          adminAuthState.lockedUntil = 0;
        } else {
          // record failure
          if (!adminAuthState.firstFailureAt || (now - adminAuthState.firstFailureAt) > ADMIN_FAILURE_WINDOW_MS) {
            adminAuthState.firstFailureAt = now;
            adminAuthState.failures = 1;
          } else {
            adminAuthState.failures++;
          }
          if (adminAuthState.failures >= ADMIN_MAX_FAILURES) {
            adminAuthState.lockedUntil = now + ADMIN_LOCKOUT_MS;
            logToFile('🔒 Admin actions locked due to repeated failures');
          }
        }
      } else {
        // no password provided -> check ephemeral admin session as secondary check
        authorized = isAdminAuthenticated();
      }
    }

    if (!authorized) return { success: false, error: 'auth_required' };

    // mark authorized and allow quit
    quitAuthorized = true;
    allowQuit = true;
    logToFile('✅ Terminate requested by authorized principal');
    gracefulShutdown('terminate-agent');
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

ipcMain.handle('test-connection', async (event, url) => {
  const inputUrl = normalizeUrl(url);
  try {
    const allowInsecureTLS = store.get('allowInsecureTLS', false);
    const client = createAxiosClient(inputUrl, allowInsecureTLS);
    const response = await client.get(`/api/health`);
    return { success: true, data: response.data, url: inputUrl, version: response.data && response.data.version };
  } catch (error) {
    // If HTTPS fails with TLS errors, try HTTP fallback
    if (inputUrl.startsWith('https://')) {
      try {
        const httpUrl = inputUrl.replace('https://', 'http://');
        const client = createAxiosClient(httpUrl, false);
        const response = await client.get(`/api/health`);
        return { success: true, data: response.data, url: httpUrl, version: response.data && response.data.version };
      } catch (e2) {
        return { success: false, error: e2.message };
      }
    }
    return { success: false, error: error.message };
  }
});

// Scan the local network for a running backend (used by setup wizard "Scan Network" button)
ipcMain.handle('scan-network', async () => {
  try {
    logToFile('🔍 Setup wizard: starting network scan for backend...');
    const discovered = await autoDiscoverBackend();
    if (discovered) {
      logToFile('✅ Setup wizard: found backend at ' + discovered);
      return { success: true, url: discovered };
    }
    return { success: false, error: 'No backend found on the local network' };
  } catch (err) {
    return { success: false, error: err.message || String(err) };
  }
});

// Return the currently stored config so setup wizard can pre-fill fields
ipcMain.handle('get-stored-config', () => {
  return {
    backendUrl: store.get('backendUrl') || '',
    labName: store.get('labName') || '',
    deviceName: store.get('deviceName') || '',
    autoConnect: store.get('autoConnect', true),
    startMinimized: store.get('startMinimized', true),
    startOnBoot: store.get('startOnBoot', true),
    updateInterval: store.get('updateInterval', 5000),
  };
});

ipcMain.handle('install-service', async () => {
  if (!isAdminAuthenticated()) return { success: false, error: 'auth_required' };
  try {
    const success = await installService();
    if (success) {
      store.set('serviceInstalled', true);
      isServiceInstalled = true;
    }
    return { success };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('uninstall-service', async () => {
  if (!isAdminAuthenticated()) return { success: false, error: 'auth_required' };
  try {
    const { execSync } = require('child_process');
    const serviceName = 'LabMonitorAgent';

    if (process.platform === 'win32') {
      // Stop and delete the Windows service
      try { execSync(`sc stop ${serviceName} 2>nul`, { timeout: 10000 }); } catch (_) {}
      try { execSync(`sc delete ${serviceName} 2>nul`, { timeout: 10000 }); } catch (_) {}
      // Remove scheduled task
      try { execSync(`schtasks /delete /tn "${serviceName}" /f 2>nul`, { timeout: 5000 }); } catch (_) {}
      logToFile('✅ Windows service and scheduled task removed');
    } else if (process.platform === 'darwin') {
      const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.labmonitor.agent.plist');
      try { execSync(`launchctl bootout gui/$(id -u) "${plistPath}" 2>/dev/null || launchctl unload "${plistPath}" 2>/dev/null`, { timeout: 5000 }); } catch (_) {}
      try { if (fs.existsSync(plistPath)) fs.unlinkSync(plistPath); } catch (_) {}
      logToFile('✅ macOS LaunchAgent removed');
    } else if (process.platform === 'linux') {
      try { execSync('systemctl --user disable labmonitor-agent.service 2>/dev/null', { timeout: 5000 }); } catch (_) {}
      const userServicePath = path.join(os.homedir(), '.config', 'systemd', 'user', 'labmonitor-agent.service');
      try { if (fs.existsSync(userServicePath)) fs.unlinkSync(userServicePath); } catch (_) {}
      try { execSync('systemctl --user daemon-reload 2>/dev/null', { timeout: 5000 }); } catch (_) {}
      logToFile('✅ Linux systemd service removed');
    }

    // Disable Electron login item
    try { app.setLoginItemSettings({ openAtLogin: false }); } catch (_) {}

    // Remove registry Run keys (Windows)
    if (process.platform === 'win32') {
      try { execSync(`reg delete "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "LabMonitorAgent" /f 2>nul`, { timeout: 5000 }); } catch (_) {}
      try { execSync(`reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "LabMonitorAgent" /f 2>nul`, { timeout: 5000 }); } catch (_) {}
    }

    store.set('serviceInstalled', false);
    isServiceInstalled = false;
    return { success: true };
  } catch (error) {
    logToFile('Service uninstall failed: ' + error.message);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('restart-agent', () => {
  if (!isAdminAuthenticated()) return { success: false, error: 'auth_required' };
  app.relaunch();
  app.quit();
  return { success: true };
});

ipcMain.handle('cancel-shutdown', async () => {
  try {
    await cancelShutdown();
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// ─── Practical Session IPC Handlers ───────────────────────────────────────────
// Store pending file distribution params keyed by sessionId
const _pendingPracticalFiles = new Map();

// Login context for the auth window (dashboard access vs exit authorization)
let _loginContext = null;

// IPC handler for renderer to retrieve the login context
ipcMain.handle('get-login-context', () => {
  const ctx = _loginContext || {};
  // Clear context after reading so subsequent opens default to dashboard
  _loginContext = null;
  return ctx;
});

ipcMain.on('practical-file-accept', (event, sessionId) => {
  logToFile(`Student accepted practical file download: sessionId=${sessionId}`);
  const params = _pendingPracticalFiles.get(sessionId);
  _pendingPracticalFiles.delete(sessionId);
  if (params) {
    handlePracticalFileDownload(params).catch(err => logToFile('practical download error: ' + String(err)));
  } else {
    logToFile('practical-file-accept: no pending params found for sessionId=' + sessionId);
  }
});

ipcMain.on('practical-file-reject', (event, sessionId) => {
  logToFile(`Student rejected practical file download: sessionId=${sessionId}`);
  _pendingPracticalFiles.delete(sessionId);
});

ipcMain.handle('practical-choose-file', async (event, sessionId) => {
  try {
    const session = store.get('activePracticalSession');
    const sid = sessionId || (session && session.sessionId);
    if (!sid) return { success: false, error: 'No active practical session' };

    const { dialog } = require('electron');
    // Temporarily disable alwaysOnTop so the native file dialog can appear above this popup
    const popupWin = _practicalPopupWindow;
    if (popupWin && !popupWin.isDestroyed()) {
      try { popupWin.setAlwaysOnTop(false); } catch (_) {}
    }
    const parentWin = (popupWin && !popupWin.isDestroyed()) ? popupWin : mainWindow;
    const result = await dialog.showOpenDialog(parentWin, {
      title: 'Choose File to Submit',
      properties: ['openFile'],
      filters: [
        { name: 'All Files', extensions: ['*'] },
        { name: 'Documents', extensions: ['pdf', 'doc', 'docx', 'txt', 'ppt', 'pptx', 'xls', 'xlsx'] },
        { name: 'Code Files', extensions: ['py', 'js', 'java', 'c', 'cpp', 'html', 'css'] },
        { name: 'Archives', extensions: ['zip', 'rar', '7z', 'tar', 'gz'] },
      ],
    });

    // Re-enable alwaysOnTop after dialog closes
    if (popupWin && !popupWin.isDestroyed()) {
      try { popupWin.setAlwaysOnTop(true); popupWin.focus(); } catch (_) {}
    }

    if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
      return { cancelled: true };
    }

    const filePath = result.filePaths[0];
    logToFile(`Student chose file for submission: ${filePath}`);

    // Upload the chosen file to the backend
    const base = _getResolvedBackendUrl();
    const allowInsecure = store.get('allowInsecureTLS', false);
    const client = createAxiosClient(base, allowInsecure);
    const FormData = require('form-data');
    const form = new FormData();
    form.append('submissionFile', require('fs').createReadStream(filePath), {
      filename: require('path').basename(filePath),
    });

    const deviceId = store.get('deviceId') || '';
    const studentName = store.get('studentName') || require('os').hostname();
    const deviceName = require('os').hostname();
    const url = `/api/sessions/${sid}/submit?deviceId=${encodeURIComponent(deviceId)}&studentName=${encodeURIComponent(studentName)}&deviceName=${encodeURIComponent(deviceName)}`;

    const res = await client.post(url, form, {
      headers: { ...form.getHeaders() },
      timeout: 120000,
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
    });

    logToFile(`✅ Student file submission uploaded: ${JSON.stringify(res.data)}`);

    // Notify via system notification
    const { Notification } = require('electron');
    if (Notification.isSupported()) {
      new Notification({ title: 'Work Submitted', body: 'Your file has been submitted successfully.' }).show();
    }

    return { success: true };
  } catch (err) {
    logToFile(`❌ practical-choose-file error: ${err.message}`);
    // Re-enable alwaysOnTop on error so the popup is still visible
    if (_practicalPopupWindow && !_practicalPopupWindow.isDestroyed()) {
      try { _practicalPopupWindow.setAlwaysOnTop(true); _practicalPopupWindow.focus(); } catch (_) {}
    }
    return { success: false, error: err.message };
  }
});

ipcMain.handle('check-updates', () => {
  if (CONFIG.autoUpdate) {
    safeCheckForUpdates();
    return true;
  }
  return false;
});

ipcMain.handle('open-logs', () => {
  if (!isAdminAuthenticated()) return { success: false, error: 'auth_required' };
  shell.openPath(logDir);
  return { success: true };
});

// Python agent stubs (feature removed but preload still references these channels)
ipcMain.handle('start-python-agent', async () => {
  return { success: false, error: 'Python agent is not available in this version' };
});
ipcMain.handle('stop-python-agent', async () => {
  return { success: false, error: 'Python agent is not available in this version' };
});
ipcMain.handle('get-python-agent-status', async () => {
  return { running: false, available: false, message: 'Python agent is not available in this version' };
});

ipcMain.handle('get-logs', () => {
  try {
    const logFiles = fs.readdirSync(logDir)
      .filter(file => file.endsWith('.log'))
      .map(file => ({
        name: file,
        path: path.join(logDir, file),
        size: fs.statSync(path.join(logDir, file)).size,
        modified: fs.statSync(path.join(logDir, file)).mtime
      }))
      .sort((a, b) => b.modified - a.modified);
    return logFiles;
  } catch (error) {
    return [];
  }
});

ipcMain.handle('read-log', (event, logPath) => {
  try {
    // Validate file path before reading
    if (!validateFilePath(logPath, 'read')) {
      console.error('🚫 Unauthorized log file access attempt:', logPath);
      return { success: false, error: 'Access denied: Invalid file path' };
    }
    
    // Additional check: ensure file exists
    if (!fs.existsSync(logPath)) {
      return { success: false, error: 'File not found' };
    }
    
    // Check file size to prevent reading huge files
    const stats = fs.statSync(logPath);
    const maxSize = 10 * 1024 * 1024; // 10 MB limit
    if (stats.size > maxSize) {
      return { success: false, error: 'File too large (max 10MB)' };
    }
    
    const content = fs.readFileSync(logPath, 'utf8');
    return { success: true, content };
  } catch (error) {
    console.error('❌ Error reading log file:', error);
    return { success: false, error: error.message };
  }
});

// Admin auth IPC
ipcMain.handle('verifyAuth', (event, password) => {
  // Validate input shape
  try {
    if (typeof password !== 'string' || password.length === 0 || password.length > 256) {
      logToFile('verifyAuth: invalid password input');
      return { success: false, error: 'invalid_input' };
    }
  } catch (e) {
    logToFile('verifyAuth input validation error: ' + String(e));
    return { success: false, error: 'invalid_input' };
  }

  const stored = store.get('adminPassword');
  if (!stored) {
    logToFile('Admin password verification attempted but no password is set');
    return { success: false, error: 'no_password' };
  }

  const ok = verifyPassword(password, stored);
  logToFile(`Admin login attempt: ${ok ? 'success' : 'failure'}`);
  if (ok) {
    createAdminSession();

    // Check if this was an exit-auth or restart-auth request
    const wasExitAuth = _loginContext && _loginContext.isExitAuth;
    const wasRestart = _loginContext && _loginContext.isRestart;
    _loginContext = null;

    if (loginWindow) {
      try { loginWindow.close(); } catch (e) {}
    }

    if (wasRestart) {
      // User authenticated to restart the agent
      logToFile('Admin authorized restart via tray');
      // Block restart during active exam mode
      const examState = store.get('examMode');
      const isExamActive = (examState === true) || (examState && typeof examState === 'object' && examState.isExamActive === true);
      if (isExamActive) {
        logToFile('⚠️ Restart blocked: exam mode is active');
        dialog.showMessageBox({ type: 'warning', title: 'Exam Mode Active', message: 'Cannot restart the agent while exam mode is active. Please end the exam first.' }).catch(() => {});
      } else {
        setTimeout(() => {
          quitAuthorized = true;
          app.isQuiting = true;
          app.relaunch();
          app.quit();
        }, 300);
      }
    } else if (wasExitAuth) {
      // User authenticated to quit the agent
      logToFile('Admin authorized quit via tray');
      // Block exit during active exam mode
      const examState = store.get('examMode');
      const isExamActive = (examState === true) || (examState && typeof examState === 'object' && examState.isExamActive === true);
      if (isExamActive) {
        logToFile('⚠️ Quit blocked: exam mode is active');
        dialog.showMessageBox({ type: 'warning', title: 'Exam Mode Active', message: 'Cannot quit the agent while exam mode is active. Please end the exam first.' }).catch(() => {});
      } else {
        setTimeout(() => {
          quitAuthorized = true;
          app.isQuiting = true;
          app.quit();
        }, 300);
      }
    } else {
      // Normal dashboard access — show the main settings window
      if (mainWindow && !mainWindow.isDestroyed()) {
        try {
          mainWindow.show();
          mainWindow.setSkipTaskbar(false);
          mainWindow.focus();
        } catch (e) {}
      }
    }
    return { success: true };
  }
  return { success: false, error: 'invalid' };
});

ipcMain.handle('logout-admin', () => {
  clearAdminSession();
  // Hide the mainWindow when admin logs out
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.hide();
      mainWindow.setSkipTaskbar(true);
    } catch (_) {}
  }
  return { success: true };
});

ipcMain.handle('uninstall-agent', async (event, maybePassword) => {
  try {
    const hasProtection = hasAdminPasswordSet();
    const now = Date.now();

    if (adminAuthState.lockedUntil && now < adminAuthState.lockedUntil) {
      return { success: false, error: 'admin_locked' };
    }

    let authorized = false;
    if (!hasProtection) {
      authorized = isAdminAuthenticated();
    } else {
      if (typeof maybePassword === 'string' && maybePassword.length > 0) {
        if (verifyAdminPassword(maybePassword)) {
          authorized = true;
          adminAuthState.failures = 0;
          adminAuthState.firstFailureAt = 0;
          adminAuthState.lockedUntil = 0;
        } else {
          if (!adminAuthState.firstFailureAt || (now - adminAuthState.firstFailureAt) > ADMIN_FAILURE_WINDOW_MS) {
            adminAuthState.firstFailureAt = now; adminAuthState.failures = 1;
          } else { adminAuthState.failures++; }
          if (adminAuthState.failures >= ADMIN_MAX_FAILURES) adminAuthState.lockedUntil = now + ADMIN_LOCKOUT_MS;
        }
      } else {
        authorized = isAdminAuthenticated();
      }
    }

    if (!authorized) return { success: false, error: 'auth_required' };

    const platform = process.platform;
    let scriptPath;
    if (platform === 'win32') {
      scriptPath = path.join(__dirname, 'uninstall.bat');
      exec(`"${scriptPath}"`);
    } else if (platform === 'linux') {
      scriptPath = path.join(__dirname, 'uninstall_linux.sh');
      exec(`chmod +x "${scriptPath}" && sudo "${scriptPath}"`);
    } else {
      scriptPath = path.join(__dirname, 'uninstall.sh');
      exec(`chmod +x "${scriptPath}" && "${scriptPath}"`);
    }

    quitAuthorized = true; allowQuit = true;
    gracefulShutdown('uninstall-agent');
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('is-admin-authenticated', () => {
  return { authenticated: isAdminAuthenticated() };
});

// Allow insecure TLS preference
ipcMain.handle('get-allow-insecure-tls', () => {
  return !!store.get('allowInsecureTLS', false);
});

ipcMain.handle('set-allow-insecure-tls', (event, value) => {
  if (!isAdminAuthenticated()) return { success: false, error: 'auth_required' };
  store.set('allowInsecureTLS', !!value);
  return { success: true };
});

// Log level
ipcMain.handle('get-log-level', () => {
  return store.get('logLevel', 'info');
});

ipcMain.handle('set-log-level', (event, level) => {
  if (!isAdminAuthenticated()) return { success: false, error: 'auth_required' };
  store.set('logLevel', level || 'info');
  return { success: true };
});

// ============================================================================ 
// Utilities
// ============================================================================ 

function generateDeviceId() {
  return `device_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

function isTlsHandshakeError(error) {
  return error.code === 'ECONNRESET' || error.code === 'ENOTFOUND' || error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT';
}

console.log('Lockstep Agent loaded');

// ----------------------
// Admin authentication
// ----------------------
var adminSession = { loggedIn: false, expiresAt: 0 };

function hashPassword(password, salt = null) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}$${derived}`;
}

function verifyPassword(password, stored) {
  // Basic validation
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (!parts || parts.length !== 2) return false;
  const [salt, derived] = parts;
  if (!salt || !derived) return false;
  if (typeof password !== 'string') return false;

  let candidate;
  try {
    candidate = crypto.scryptSync(password, salt, 64).toString('hex');
  } catch (e) {
    return false;
  }

  try {
    const candBuf = Buffer.from(candidate, 'hex');
    const derivedBuf = Buffer.from(derived, 'hex');
    if (candBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(candBuf, derivedBuf);
  } catch (e) {
    return false;
  }
}

function createAdminSession() {
  adminSession.loggedIn = true;
  adminSession.expiresAt = Date.now() + (1000 * 60 * 30); // 30 minutes
}

function clearAdminSession() {
  adminSession.loggedIn = false;
  adminSession.expiresAt = 0;
}

function isAdminAuthenticated() {
  if (!adminSession.loggedIn) return false;
  if (Date.now() > adminSession.expiresAt) {
    clearAdminSession();
    return false;
  }
  // extend session
  adminSession.expiresAt = Date.now() + (1000 * 60 * 30);
  return true;
}

// ============================================================================ 
// Setup Wizard
// ============================================================================ 

// setupWizardWindow is declared at top of file for single-instance lock

function createSetupWizard() {
  console.log('🔧 Creating setup wizard window...');
  
  if (setupWizardWindow && !setupWizardWindow.isDestroyed()) {
    console.log('⚠️ Setup wizard already exists, focusing...');
    setupWizardWindow.focus();
    setupWizardWindow.show();
    return;
  }

  setupWizardWindow = new BrowserWindow({
    width: 800,
    height: 700,
    resizable: false,
    center: true,
    show: false, // Start hidden, show after loading
    frame: true,
    alwaysOnTop: true, // Keep on top to ensure visibility
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      enableRemoteModule: false,
      allowRunningInsecureContent: false,
      webviewTag: false,
      preload: path.join(__dirname, 'preload.js')
    },
    icon: (function() {
      const iconPath = path.join(__dirname, 'icon.png');
      try { if (fs.existsSync(iconPath)) { return iconPath; } } catch (_) {}
      return nativeImage.createEmpty();
    })()
  });

  console.log('📄 Loading setup wizard HTML...');
  // Helpful install diagnostics: if installer wasn't run with necessary privileges
  // show a friendly page with guidance and an "open installer folder" action.
  function detectInstallIssues() {
    try {
      if (process.platform === 'win32') {
        const installedService = store.get('serviceInstalled', false);
        const progFiles = process.env['ProgramFiles'] || 'C:\\Program Files';
        const execPathLower = (process.execPath || '').toLowerCase();
        const inProgramFiles = execPathLower.includes((progFiles + '\\LabMonitor').toLowerCase());
        if (!installedService || !inProgramFiles) {
          return {
            title: 'Installer Not Fully Applied',
            message: 'It looks like the agent was not installed with administrator privileges or the Windows service was not created. For best behavior (auto-start on boot and stronger protection), run the installer as Administrator.',
            actionText: 'Open Installer Folder',
            showProceedAnyway: true
          };
        }
      } else if (process.platform === 'darwin' || process.platform === 'linux') {
        const installed = store.get('serviceInstalled', false);
        if (!installed) {
          return {
            title: 'Auto-start Not Configured',
            message: 'Auto-start or service support was not configured. Use the "Install Service" option in the tray to enable automatic start on boot.',
            actionText: 'Open Installation Folder',
            showProceedAnyway: true
          };
        }
      }
    } catch (e) {
      // ignore
    }
    return null;
  }

  ipcMain.handle('open-installer-folder', async () => {
    try {
      const candidate = path.join(process.cwd(), 'dist');
      const folder = fs.existsSync(candidate) ? candidate : path.join(__dirname, '..');
      await shell.openPath(folder);
      return { success: true };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  });
  // Robust loader: try several strategies to load the setup HTML so packaged
  // installs (asar, resources folder, unpacked) or restrictive permissions
  // don't leave the user with a blank window.
  async function tryLoadSetupHtml(win) {
    const candidates = [];
    try {
      const appPath = app.getAppPath && app.getAppPath();
      const resourcesPath = process.resourcesPath || null;
      // Primary: __dirname renderer
      candidates.push(path.join(__dirname, 'renderer', 'setup-wizard.html'));
      // Packaged app path
      if (appPath) candidates.push(path.join(appPath, 'renderer', 'setup-wizard.html'));
      // resources/app (when unpacked)
      if (resourcesPath) {
        candidates.push(path.join(resourcesPath, 'app', 'renderer', 'setup-wizard.html'));
        candidates.push(path.join(resourcesPath, 'app.asar', 'renderer', 'setup-wizard.html'));
        candidates.push(path.join(resourcesPath, 'app.asar.unpacked', 'renderer', 'setup-wizard.html'));
      }
      // cwd fallback
      candidates.push(path.join(process.cwd(), 'renderer', 'setup-wizard.html'));
    } catch (e) {}

    // Try to load each candidate via loadFile/loadURL or data URL
    for (const p of candidates) {
      try {
        if (!p) continue;
        try {
          if (fs.existsSync(p)) {
            // Use loadFile when possible
            try {
              await win.loadFile(p);
              console.log('✅ Setup wizard loaded from', p);
              return true;
            } catch (err) {
              // loadFile may fail for asar paths; try file:// URL
              try {
                const fileUrl = 'file://' + p.split(path.sep).map(encodeURIComponent).join('/');
                await win.loadURL(fileUrl);
                console.log('✅ Setup wizard loaded via file:// from', p);
                return true;
              } catch (err2) {}
            }
          }
        } catch (ex) {
          // fs.existsSync may throw on restricted ACLs; continue to next candidate
        }

        // Try reading file contents (works with asar via fs) and load as data URL
        try {
          const raw = fs.readFileSync(p, { encoding: 'utf8' });
          if (raw && raw.length > 0) {
            await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(raw));
            console.log('✅ Setup wizard loaded via data URL from', p);
            return true;
          }
        } catch (e) {
          // ignore
        }
      } catch (e) {
        // ignore and try next candidate
      }
    }

    // All attempts failed
    return false;
  }

  tryLoadSetupHtml(setupWizardWindow).then((ok) => {
    if (!ok) {
      // trigger did-fail-load handler to show user-facing error UI
      try { setupWizardWindow.webContents.emit('did-fail-load', null, -2, 'ERR_FAILED: all fallback load attempts failed', ''); } catch (e) {}
    }
  }).catch((e) => {
    try { setupWizardWindow.webContents.emit('did-fail-load', null, -2, String(e), ''); } catch (ex) {}
  });
  
  // Show window once it's ready
  setupWizardWindow.once('ready-to-show', () => {
    console.log('✅ Setup wizard ready, showing window...');
    setupWizardWindow.show();
    setupWizardWindow.focus();
  });
  
  // Apply security measures (only in production to allow debugging)
  if (process.env.NODE_ENV === 'production') {
    blockDevTools(setupWizardWindow);
    preventUntrustedNavigation(setupWizardWindow);
  }
  
  setupWizardWindow.on('closed', () => {
    console.log('❌ Setup wizard closed');
    setupWizardWindow = null;
  });
  
  setupWizardWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    console.error('❌ Setup wizard failed to load:', errorCode, errorDescription);
    // Instead of leaving a blank/white window, display a helpful error page
    try {
      const errorHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Setup Load Error</title></head><body style="font-family: -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif; margin:0; display:flex; align-items:center; justify-content:center; height:100vh; background:#ffffff;"><div style="max-width:760px;padding:24px;text-align:left;border:1px solid #eee;border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,0.08)"><h2 style="margin-top:0;color:#c53030">Failed to load Setup</h2><p style="color:#333">The setup UI failed to load. This may be caused by a packaging or permissions issue.</p><p style="color:#666;margin-top:8px"><strong>Error code:</strong> ${String(errorCode)}</p><p style="color:#666"><strong>Details:</strong> ${String(errorDescription)}</p><p style="color:#666;margin-top:12px">Please check the agent logs (use the installer log or look in the agent installation directory) or contact support. You can also try reinstalling the agent.</p><div style="margin-top:18px;text-align:right"><button id="openLogs" style="padding:8px 12px;border-radius:6px;border:none;background:#667eea;color:#fff;cursor:pointer">Open Logs</button></div><script>document.getElementById('openLogs').addEventListener('click',()=>{try{window.electronAPI.openLogs()}catch(e){console.warn('openLogs failed',e);alert('Unable to open logs from installer.');}})</script></div></body></html>`;
      setupWizardWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(errorHtml));
    } catch (e) {
      console.error('Failed to display setup load error page:', e);
    }
  });
}

// Check if setup is completed
ipcMain.handle('is-setup-completed', () => {
  return !!store.get('setupCompleted', false);
});

// Save setup configuration
ipcMain.handle('save-setup-config', async (event, config) => {
  try {
    // Normalize and save backend URL
    if (config.backendUrl) {
      const sanitized = normalizeUrl(config.backendUrl).replace(/\/api$/i, '');
      backendUrl = sanitized;
      store.set('backendUrl', sanitized);
    }

    // Save lab name
    if (config.labName) {
      store.set('labName', config.labName);
    }

    // Save device name if provided
    if (config.deviceName) {
      store.set('deviceName', config.deviceName);
    }

    // Save preferences
    if (typeof config.autoConnect !== 'undefined') {
      store.set('autoConnect', config.autoConnect);
    }
    if (typeof config.startMinimized !== 'undefined') {
      store.set('startMinimized', config.startMinimized);
    }
    if (typeof config.startOnBoot !== 'undefined') {
      store.set('startOnBoot', config.startOnBoot);
      // Configure auto-start on boot
      if (config.startOnBoot) {
        enableSystemAutoStart();
      } else {
        disableSystemAutoStart();
      }
    }
    if (typeof config.enableNotifications !== 'undefined') {
      store.set('enableNotifications', config.enableNotifications);
    }
    if (config.updateInterval) {
      store.set('updateInterval', config.updateInterval);
      CONFIG.reportInterval = config.updateInterval;
    }

    // Mark setup as completed
    store.set('setupCompleted', true);

    logToFile('✅ Setup wizard completed successfully');
    
    return { success: true };
  } catch (error) {
    logToFile('❌ Error saving setup config: ' + error.message);
    return { success: false, error: error.message };
  }
});

// Complete setup and close wizard
ipcMain.on('complete-setup', async (event) => {
  try {
    // Clear first run flag (production mode)
    clearFirstRunFlag();
    
    // Close wizard window
    if (setupWizardWindow && !setupWizardWindow.isDestroyed()) {
      setupWizardWindow.close();
    }
    
    // In background mode, don't create main window - only tray and start monitoring
    if (isBackgroundMode) {
      logToFile('✅ Setup completed - starting background monitoring');
      
      if (!tray) {
        createTray();
      }
      
      // Start monitoring immediately
      if (backendUrl) {
        connectToBackend();
      }
      
      // Show brief notification that setup is complete
      if (tray) {
        tray.displayBalloon({
          title: 'Lockstep Agent',
          content: 'Setup complete! Agent is now running in background.',
          iconType: 'info'
        });
      }
      
      return;
    }

    // Normal mode: Create main window and tray if not exists
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow();
    }
    
    if (!tray) {
      createTray();
    }

    // Connect to backend if configured
    if (backendUrl) {
      try {
        await migrateTokenToKeychain();
        deviceToken = await getToken();
      } catch (e) {
        logToFile('Token migration error: ' + String(e));
      }
      
      await connectToBackend();
      
      // Fetch and apply agent config
      try {
        await fetchAndApplyAgentConfig();
        subscribeToSettingsStream();
      } catch (err) {
        logToFile('Failed to fetch/subscribe to agent settings: ' + String(err));
      }
    }

    logToFile('🎉 Setup wizard completed - agent is now running');

    // ALWAYS enable auto-start after setup completes so agent survives reboots
    enableSystemAutoStart();
    startAutoStartGuard();

    // Start deferred protection now that setup is complete
    startDeferredProtection();
  } catch (error) {
    logToFile('❌ Error completing setup: ' + error.message);
  }
});

// Close window handler
ipcMain.on('close-window', (event) => {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (window) {
    window.close();
  }
});


// ============================================================================
// ADMIN AUTHENTICATION & PROTECTED OPERATIONS
// ============================================================================

// Hash admin password using SHA-256 — DEPRECATED, kept only for migration.
// All verification now uses scrypt via verifyPassword() against 'adminPassword' store key.
function hashAdminPassword(password) {
  return crypto.createHash('sha256').update(password + 'labmonitor-agent-salt').digest('hex');
}

// Unified admin password verification (uses scrypt 'adminPassword' with SHA-256 fallback)
function verifyAdminPassword(password) {
  // Primary: scrypt hash
  const scryptHash = store.get('adminPassword', null);
  if (scryptHash && verifyPassword(password, scryptHash)) return true;
  // Fallback: legacy SHA-256 hash (for agents not yet migrated)
  const sha256Hash = store.get('adminPasswordHash', null);
  if (sha256Hash) {
    const inputHash = hashAdminPassword(password);
    if (inputHash === sha256Hash) {
      // Migrate to scrypt on successful legacy verification
      try {
        store.set('adminPassword', hashPassword(password));
        logToFile('🔑 Migrated admin password from SHA-256 to scrypt');
      } catch (_) {}
      return true;
    }
  }
  return false;
}

// Check if any admin password is configured
function hasAdminPasswordSet() {
  return !!(store.get('adminPassword', null) || store.get('adminPasswordHash', null));
}

// Set admin password during setup (one-time)
ipcMain.handle('set-admin-password', async (event, password) => {
  try {
    if (!password || password.length < 4) {
      return { success: false, error: 'Password must be at least 4 characters' };
    }
    
    // Set scrypt hash (primary, used by all verification)
    const scryptHash = hashPassword(password);
    store.set('adminPassword', scryptHash);
    // Set SHA-256 hash (legacy compatibility — will be phased out)
    const hash = hashAdminPassword(password);
    store.set('adminPasswordHash', hash);
    store.set('adminPasswordVersion', 4); // must match CURRENT_PW_VERSION in startup
    logToFile('✅ Admin password set successfully (scrypt primary, SHA-256 legacy)');
    
    return { success: true };
  } catch (error) {
    logToFile('❌ Error setting admin password: ' + error.message);
    return { success: false, error: error.message };
  }
});

// Verify admin password
ipcMain.handle('verify-admin-password', async (event, password) => {
  try {
    const hasProtection = hasAdminPasswordSet();
    
    // If no password is set, allow access
    if (!hasProtection) {
      return { success: true, hasPassword: false };
    }

    // Enforce lockout (same as terminate-agent)
    const now = Date.now();
    if (adminAuthState.lockedUntil && now < adminAuthState.lockedUntil) {
      return { success: false, error: 'admin_locked', hasPassword: true };
    }
    
    const isValid = verifyAdminPassword(password);
    
    if (isValid) {
      logToFile('✅ Admin password verified');
      // Reset failure state on success
      adminAuthState.failures = 0;
      adminAuthState.firstFailureAt = 0;
      adminAuthState.lockedUntil = 0;
      createAdminSession();
    } else {
      logToFile('⚠️ Invalid admin password attempt');
      // Track failures for lockout
      if (!adminAuthState.firstFailureAt || (now - adminAuthState.firstFailureAt) > ADMIN_FAILURE_WINDOW_MS) {
        adminAuthState.firstFailureAt = now;
        adminAuthState.failures = 1;
      } else {
        adminAuthState.failures++;
      }
      if (adminAuthState.failures >= ADMIN_MAX_FAILURES) {
        adminAuthState.lockedUntil = now + ADMIN_LOCKOUT_MS;
        logToFile('🔒 Admin actions locked due to repeated failures');
      }
    }
    
    return { success: isValid, hasPassword: true };
  } catch (error) {
    logToFile('❌ Error verifying admin password: ' + error.message);
    return { success: false, error: error.message };
  }
});

// Change admin password (requires current password verification)
ipcMain.handle('change-admin-password', async (event, data) => {
  try {
    const { currentPassword, newPassword } = data || {};
    if (!currentPassword || !newPassword) {
      return { success: false, error: 'Both current and new password are required' };
    }
    if (newPassword.length < 4) {
      return { success: false, error: 'New password must be at least 4 characters' };
    }
    if (!hasAdminPasswordSet()) {
      return { success: false, error: 'No admin password is set. Use set-admin-password first.' };
    }
    // Enforce lockout
    const now = Date.now();
    if (adminAuthState.lockedUntil && now < adminAuthState.lockedUntil) {
      return { success: false, error: 'admin_locked' };
    }
    const isValid = verifyAdminPassword(currentPassword);
    if (!isValid) {
      // Track failures for lockout
      if (!adminAuthState.firstFailureAt || (now - adminAuthState.firstFailureAt) > ADMIN_FAILURE_WINDOW_MS) {
        adminAuthState.firstFailureAt = now;
        adminAuthState.failures = 1;
      } else {
        adminAuthState.failures++;
      }
      if (adminAuthState.failures >= ADMIN_MAX_FAILURES) {
        adminAuthState.lockedUntil = now + ADMIN_LOCKOUT_MS;
        logToFile('🔒 Admin actions locked due to repeated failures');
      }
      return { success: false, error: 'Current password is incorrect' };
    }
    // Reset failure state on success
    adminAuthState.failures = 0;
    adminAuthState.firstFailureAt = 0;
    adminAuthState.lockedUntil = 0;
    // Set new password (scrypt primary, SHA-256 legacy)
    const scryptHash = hashPassword(newPassword);
    store.set('adminPassword', scryptHash);
    const sha256Hash = hashAdminPassword(newPassword);
    store.set('adminPasswordHash', sha256Hash);
    logToFile('✅ Admin password changed successfully');
    return { success: true };
  } catch (error) {
    logToFile('❌ Error changing admin password: ' + error.message);
    return { success: false, error: error.message };
  }
});

// Authorized quit (requires admin password if set)
ipcMain.handle('authorized-quit', async (event, password) => {
  try {
    const hasProtection = hasAdminPasswordSet();
    
    // If no password is set, allow quit
    if (!hasProtection) {
      quitAuthorized = true;
      app.quit();
      return { success: true };
    }
    
    // Verify password using scrypt
    if (!verifyAdminPassword(password)) {
      logToFile('⚠️ Unauthorized quit attempt with wrong password');
      return { success: false, error: 'Invalid admin password' };
    }
    
    // Authorize and quit
    quitAuthorized = true;
    logToFile('✅ Authorized quit initiated');
    gracefulShutdown('authorized-quit');
    
    return { success: true };
  } catch (error) {
    logToFile('❌ Error during authorized quit: ' + error.message);
    return { success: false, error: error.message };
  }
});

// Remote stop command from backend (authorized by device token)
// Only allow if triggered by the main process itself (not renderer)
ipcMain.handle('remote-stop', async (event) => {
  try {
    // Verify this came from the main window or an admin-authenticated session
    if (!isAdminAuthenticated()) {
      logToFile('⚠️ remote-stop rejected: not admin authenticated');
      return { success: false, error: 'auth_required' };
    }
    quitAuthorized = true;
    logToFile('🛑 Remote stop command received from backend');
    app.quit();
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

// Check if admin password is set
ipcMain.handle('has-admin-password', async () => {
  const hasProtection = hasAdminPasswordSet();
  return { hasPassword: hasProtection };
});

// Watchdog heartbeat and graceful shutdown helpers
// State directory for inter-process signals (created by installer)
let STATE_DIR = process.env.LABMONITOR_STATE_DIR || '/var/lib/labmonitor';
try {
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch (e) {
  // fallback to app directory when state dir not writable (e.g., dev)
  STATE_DIR = __dirname;
}

const HEARTBEAT_FILE = path.join(STATE_DIR, 'watchdog-heartbeat');
const SHUTDOWN_FILE = path.join(STATE_DIR, 'agent-shutdown.signal');
const TAMPER_ALERT_FILE = path.join(STATE_DIR, 'agent-tamper.signal');

function writeHeartbeat() {
  try {
    fs.writeFile(HEARTBEAT_FILE, String(Date.now()), { flag: 'w' }, (err) => {
      if (err) {
        try { fs.writeFile(path.join(__dirname, 'watchdog-heartbeat'), String(Date.now()), { flag: 'w' }, () => {}); } catch (e2) {}
      }
    });
  } catch (e) {
    try { fs.writeFile(path.join(__dirname, 'watchdog-heartbeat'), String(Date.now()), { flag: 'w' }, () => {}); } catch (e2) {}
  }
}
setInterval(writeHeartbeat, 3000);
writeHeartbeat();

function gracefulShutdown(note) {
  try {
    // Clear all tracked intervals to prevent post-shutdown side effects
    try {
      if (_watchdogHeartbeatInterval) { clearInterval(_watchdogHeartbeatInterval); _watchdogHeartbeatInterval = null; }
      if (_autoStartGuardInterval) { clearInterval(_autoStartGuardInterval); _autoStartGuardInterval = null; }
    } catch (e) {}
    try {
      // write shutdown sentinel atomically and fsync to ensure other processes see it
      const tmp = SHUTDOWN_FILE + '.tmp';
      fs.writeFileSync(tmp, String(Date.now()));
      try {
        const fd = fs.openSync(tmp, 'r');
        fs.fsyncSync(fd);
        fs.closeSync(fd);
      } catch (e) {}
      try { fs.renameSync(tmp, SHUTDOWN_FILE); } catch (e) { try { fs.writeFileSync(SHUTDOWN_FILE, String(Date.now())); } catch (e2) {} }
      try { fs.chmodSync(SHUTDOWN_FILE, 0o640); } catch (e) {}
    } catch (e) {}
    quitAuthorized = true;
    allowQuit = true;
    logToFile(`✅ Graceful shutdown requested${note ? ': ' + note : ''}`);
    try { app.quit(); } catch (e) { try { process.exit(0); } catch (e2) {} }
  } catch (e) {
    try { process.exit(1); } catch (e2) {}
  }
}

// Key-blocker integration (optional native module)
let keyBlocker = null;
try {
  keyBlocker = require(path.join(__dirname, 'key-blocker'));
  if (keyBlocker && typeof keyBlocker.startHook === 'function') keyBlocker.startHook();
} catch (e) {
  logToFile('🔒 key-blocker not available: ' + String(e));
}

ipcMain.handle('set-lock-device', (event, locked) => {
  const isLocked = !!locked;
  if (keyBlocker && typeof keyBlocker.setLocked === 'function') {
    try { keyBlocker.setLocked(isLocked); } catch (e) { logToFile('keyBlocker.setLocked error: '+String(e)); }
  }
  // also notify renderer if needed
  try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('device-lock-changed', { locked: isLocked }); } catch (e) {}
  return { success: true };
});

// Tamper-detection: periodically verify SHA256 of critical files
const CHECKSUM_FILES = [
  path.join(__dirname, 'main.js'),
  path.join(__dirname, 'preload.js'),
  path.join(__dirname, 'agent-watchdog.js'),
  path.join(__dirname, 'key-blocker.js')
].filter(Boolean);

function sha256OfFile(fp) {
  return new Promise((resolve) => {
    try {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(fp);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', () => resolve(null));
    } catch (e) { resolve(null); }
  });
}

let baselineChecksums = {};
async function computeBaselineChecksums() {
  for (const f of CHECKSUM_FILES) {
    const h = await sha256OfFile(f);
    if (h) baselineChecksums[f] = h;
  }
}

async function reportTamper(details) {
  try {
    fs.writeFileSync(TAMPER_ALERT_FILE, JSON.stringify(details));
  } catch (e) {}
  try {
    if (typeof createAxiosClient === 'function' && backendUrl) {
      const client = createAxiosClient(backendUrl, false);
      await client.post('/api/security/agent/tamper', { deviceId, details }).catch(()=>{});
    }
  } catch (e) {
    logToFile('Tamper report failed: ' + String(e));
  }
  // Also report as an activity event for the activity timeline
  try {
    reportActivityEvent('tamper_attempt', {
      action: 'file_integrity_violation',
      mismatches: details.mismatches || [],
      detectedAt: details.at || Date.now(),
      timestamp: new Date().toISOString()
    }).catch(() => {});
  } catch (e) {}
}

let _tamperDetectionCount = 0;
const MAX_TAMPER_BEFORE_RESTART = 3; // Restart after 3 consecutive tamper detections

async function checkForTamper() {
  try {
    const mismatches = [];
    for (const f of Object.keys(baselineChecksums)) {
      const cur = await sha256OfFile(f);
      if (!cur || cur !== baselineChecksums[f]) {
        mismatches.push({ file: f, expected: baselineChecksums[f], actual: cur });
      }
    }
    if (mismatches.length) {
      _tamperDetectionCount++;
      logToFile('🔐 Tamper detected (' + _tamperDetectionCount + '): ' + JSON.stringify(mismatches));
      reportTamper({ at: Date.now(), mismatches, consecutiveCount: _tamperDetectionCount });

      // === ACTIVE REMEDIATION ===
      // 1) Re-apply auto-start in case it was tampered with
      try { enableSystemAutoStart(); } catch (e) {}

      // 2) Re-apply process protection
      try { setupProcessProtection(); } catch (e) {}

      // 3) Re-apply IFEO protection (in case student added IFEO entry)
      try { protectAgainstIFEO(); } catch (e) {}

      // 4) If persistent tampering detected, force restart to restore integrity
      if (_tamperDetectionCount >= MAX_TAMPER_BEFORE_RESTART) {
        logToFile('🚨 Persistent tampering detected — forcing agent restart for integrity recovery');
        _tamperDetectionCount = 0;
        try {
          app.relaunch({ args: process.argv.slice(1).concat(['--relaunch-after-tamper']) });
          app.exit(1);
        } catch (e) {
          logToFile('Relaunch failed: ' + String(e));
        }
      }
    } else {
      // No tamper — reset counter
      _tamperDetectionCount = 0;
    }
  } catch (e) { logToFile('checkForTamper error: ' + String(e)); }
}

// initialize baseline once on startup (only if files exist)
computeBaselineChecksums().catch((e) => logToFile('Baseline checksum error: ' + String(e)));
setInterval(() => { checkForTamper().catch((e) => logToFile('checkForTamper error: ' + String(e))); }, 60 * 1000); // check every minute

// Protect against OS signals and crashes from abruptly terminating agent
process.on('SIGTERM', () => {
  logToFile('⚠️ SIGTERM received');
  reportActivityEvent('tamper_attempt', { action: 'kill_signal', signal: 'SIGTERM', timestamp: new Date().toISOString() }).catch(() => {});
  if (quitAuthorized || allowQuit) {
    logToFile('SIGTERM allowed - exiting');
    process.exit(0);
  }
  logToFile('SIGTERM ignored (requires admin authorization)');
});
process.on('SIGINT', () => {
  logToFile('⚠️ SIGINT received');
  reportActivityEvent('tamper_attempt', { action: 'kill_signal', signal: 'SIGINT', timestamp: new Date().toISOString() }).catch(() => {});
  if (quitAuthorized || allowQuit) return process.exit(0);
  logToFile('SIGINT ignored (requires admin authorization)');
});
process.on('SIGHUP', () => {
  logToFile('⚠️ SIGHUP received');
  reportActivityEvent('tamper_attempt', { action: 'kill_signal', signal: 'SIGHUP', timestamp: new Date().toISOString() }).catch(() => {});
  if (quitAuthorized || allowQuit) return process.exit(0);
  logToFile('SIGHUP ignored (requires admin authorization)');
});

// Consolidated uncaught exception handler (ONLY handler — others removed to prevent conflicts)
process.on('uncaughtException', (err) => {
  logToFile('❌ Uncaught exception: ' + String(err));
  if (err && err.stack) logToFile(err.stack);
  try {
    // Report crash event to backend (best-effort)
    reportAgentEvent('crashed', { error: err && err.message ? err.message : String(err) }).catch(() => {});
  } catch (_) {}
  try {
    // Always attempt to relaunch unless explicitly authorized to quit
    if (!quitAuthorized) {
      logToFile('Attempting to relaunch agent after crash');
      try { app.relaunch({ args: process.argv.slice(1).concat(['--relaunch-after-crash']) }); } catch (e) {}
      try { app.exit(1); } catch (e) { process.exit(1); }
    }
  } catch (e) {
    try { process.exit(1); } catch (e2) {}
  }
});

// Last-resort respawn: when the process is about to exit without authorization,
// spawn a detached replacement. The external watchdog (agent-watchdog.js) will
// also handle this, but this provides defense-in-depth.
process.on('exit', (code) => {
  if (!quitAuthorized && !allowQuit && code !== 0) {
    try {
      const { spawn: spawnDetached } = require('child_process');
      const cp = spawnDetached(process.execPath, process.argv.slice(1), {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, LABMONITOR_RESPAWN: '1' }
      });
      cp.unref();
    } catch (e) {
      // Can't do much at exit time
    }
  }
});

