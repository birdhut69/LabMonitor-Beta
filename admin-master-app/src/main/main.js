/**
 * Icywall LockStep — Electron Main Process
 *
 * Orchestrates:
 *   1. Single-instance lock
 *   2. Secure BrowserWindow with CSP, contextIsolation, sandbox
 *   3. ProcessManager for backend + SFU child processes
 *   4. HealthMonitor polling
 *   5. AgentDistributor for installer serving + QR
 *   6. First-run setup wizard flow
 *   7. Tray icon with status
 *   8. IPC handlers for renderer communication
 */

const {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  nativeImage,
  dialog,
  shell,
  session,
  desktopCapturer,
} = require('electron');
const path = require('path');
const fs = require('fs');
const Store = require('electron-store');

// Cap V8 heap for the main process
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512');

// Treat all LAN origins as secure so getDisplayMedia (screen sharing) works
// over plain HTTP — no SSL required inside the Electron shell.
try {
  const _os = require('os');
  const secureOrigins = [
    'http://127.0.0.1:4000', 'http://localhost:4000',
    'http://127.0.0.1:8080', 'http://localhost:8080',
  ];
  const nets = _os.networkInterfaces();
  for (const addrs of Object.values(nets)) {
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        secureOrigins.push(`http://${addr.address}:4000`);
        secureOrigins.push(`http://${addr.address}:4002`);
        secureOrigins.push(`http://${addr.address}:8080`);
      }
    }
  }
  app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', secureOrigins.join(','));
} catch (_) {}

// Ensure screen capture and WebRTC APIs are available
app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer,ScreenCaptureKitMac');


// ---------------------------------------------------------------------------
// Single instance lock — MUST be first
// ---------------------------------------------------------------------------
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  console.log('Another Admin Master instance is running. Exiting.');
  app.quit();
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Imports (after lock)
// ---------------------------------------------------------------------------
const { createLogger, getRecentLogs, setLevel, setOnEntry } = require('./logger');
const ProcessManager = require('./processManager');
const HealthMonitor = require('./healthMonitor');
const AgentDistributor = require('./agentDistributor');
const MongoManager = require('./mongoManager');
const RedisManager = require('./redisManager');
const NginxManager = require('./nginxManager');
const { runBootstrapChecks, isFirstRun, createInitialEnv, seedAdminUser, getLanIp } = require('./bootstrap');
const { exportDiagnostics } = require('./diagnostics');
const {
  validateServiceName,
  validateBoolean,
  validateExternalUrl,
  validateSetupConfig,
  validateLogOpts,
  ValidationError,
} = require('./ipcValidation');

const log = createLogger('Main');

// ---------------------------------------------------------------------------
// Global crash handlers — MUST be set early to prevent silent crashes
// ---------------------------------------------------------------------------
process.on('unhandledRejection', (reason, promise) => {
  log.error('Unhandled Promise Rejection', {
    reason: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});

process.on('uncaughtException', (err) => {
  log.error('Uncaught Exception in main process', { error: err.message, stack: err.stack });
  // Don't crash — Electron handles most exceptions gracefully
});

const store = new Store({
  name: 'admin-master-config',
  encryptionKey: 'labmonitor-admin-master-cfg-v1',
});

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let mainWindow = null;
let tray = null;
let processManager = null;
let healthMonitor = null;
let agentDistributor = null;
let mongoManager = null;
let redisManager = null;
let nginxManager = null;
let isQuitting = false;

// ---------------------------------------------------------------------------
// Auto-Update (electron-updater)
// ---------------------------------------------------------------------------
let autoUpdater = null;
try {
  autoUpdater = require('electron-updater').autoUpdater;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-available', (info) => {
    log.info('Update available:', info.version);
    mainWindow?.webContents?.send('update-available', info);
  });
  autoUpdater.on('download-progress', (progress) => {
    mainWindow?.webContents?.send('update-progress', progress);
  });
  autoUpdater.on('update-downloaded', (info) => {
    log.info('Update downloaded:', info.version);
    mainWindow?.webContents?.send('update-downloaded', info);
  });
  autoUpdater.on('error', (err) => {
    log.warn('Auto-update error:', err?.message || err);
  });
} catch (e) {
  log.warn('electron-updater not available:', e?.message);
}

// ---------------------------------------------------------------------------
// Safe IPC handler — wraps all handlers with try-catch + logging
// ---------------------------------------------------------------------------
function safeHandle(channel, handler) {
  ipcMain.handle(channel, async (...args) => {
    try {
      return await handler(...args);
    } catch (err) {
      log.error(`IPC handler error [${channel}]`, { error: err.message, stack: err.stack });
      return { ok: false, error: err.message || 'Unknown error' };
    }
  });
}

// ---------------------------------------------------------------------------
// Window creation
// ---------------------------------------------------------------------------
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: 'Icywall LockStep',
    icon: getIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      // CSP set via session below
    },
    show: false, // show after ready-to-show
  });

  // Content Security Policy + strip X-Frame-Options for dashboard iframe
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    // Remove X-Frame-Options from backend responses so the dashboard iframe
    // can embed the backend-served frontend. Our CSP frame-src directive
    // already restricts which origins may be framed.
    const headers = Object.fromEntries(
      Object.entries(details.responseHeaders || {})
        .filter(([key]) => key.toLowerCase() !== 'x-frame-options')
    );

    // For backend responses, strip frame-ancestors from CSP
    // so the dashboard iframe can embed the backend-served frontend.
    // The backend CSP sets frame-ancestors 'none' for clickjacking protection,
    // but within the Electron shell we need the iframe to work.
    // Match both localhost and LAN IPs (the backend may be on any local address).
    const isBackendResponse = details.url.startsWith('http://127.0.0.1') || details.url.startsWith('https://127.0.0.1')
      || details.url.startsWith('http://localhost') || details.url.startsWith('https://localhost')
      || /^https?:\/\/192\./.test(details.url) || /^https?:\/\/10\./.test(details.url)
      || /^https?:\/\/172\.(1[6-9]|2[0-9]|3[01])/.test(details.url);
    if (isBackendResponse) {
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'content-security-policy') {
          headers[key] = (Array.isArray(headers[key]) ? headers[key] : [headers[key]]).map(
            (v) => v.replace(/frame-ancestors\s+[^;]+;?/gi, '')
          );
        }
      }
    }

    // Apply strict CSP only to our own renderer pages (file:// protocol).
    // Let backend/iframe responses use their own CSP headers.
    if (details.url.startsWith('file://')) {
      headers['Content-Security-Policy'] = [
        "default-src 'self';" +
        " script-src 'self';" +
        " style-src 'self' 'unsafe-inline';" +
        " img-src 'self' data: blob: http://127.0.0.1:* https://127.0.0.1:* http: https:;" +
        " connect-src 'self' http: https: ws: wss: http://127.0.0.1:* https://127.0.0.1:*;" +
        " font-src 'self' data:;" +
        " media-src 'self' blob: http: https:;" +
        " frame-src http://127.0.0.1:* https://127.0.0.1:* http: https:;"
      ];
    }

    callback({ responseHeaders: headers });
  });

  // Prevent navigation away from our app
  mainWindow.webContents.on('will-navigate', (event, url) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'file:' && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  // Prevent new windows
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // Load renderer
  const rendererPath = path.join(__dirname, '..', 'renderer', 'index.html');
  mainWindow.loadFile(rendererPath);

  mainWindow.once('ready-to-show', () => {
    // Support --hidden flag for auto-start on boot (start minimized to tray)
    if (!process.argv.includes('--hidden')) {
      mainWindow.show();
    } else {
      log.info('Started with --hidden flag — minimized to tray');
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Forward log entries to renderer for live log tailing
  setOnEntry((entry) => sendToRenderer('log:entry', entry));
}

// ---------------------------------------------------------------------------
// Tray
// ---------------------------------------------------------------------------
function createTray() {
  const iconPath = getIconPath();
  let icon;
  if (iconPath && fs.existsSync(iconPath)) {
    icon = nativeImage.createFromPath(iconPath);
  } else {
    // Create a minimal 16x16 fallback icon (transparent)
    icon = nativeImage.createEmpty();
  }
  // Windows tray needs at least 16x16; resize only if icon is non-empty
  const trayIcon = icon.isEmpty() ? icon : icon.resize({ width: 16, height: 16 });
  tray = new Tray(trayIcon);
  tray.setToolTip('Icywall LockStep');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open Dashboard',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        } else {
          createMainWindow();
        }
      },
    },
    {
      label: 'Open in Browser',
      click: () => {
        const port = processManager?.backend?.port || processManager?.backendPort || 4000;
        const ip = getLanIp() || '127.0.0.1';
        shell.openExternal(`http://${ip}:${port}`);
      },
    },
    { type: 'separator' },
    {
      label: 'Restart Services',
      click: async () => {
        if (processManager) {
          await processManager.stopAll();
          await processManager.startAll();
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ---------------------------------------------------------------------------
// Icon path helper
// ---------------------------------------------------------------------------
function getIconPath() {
  // Windows requires .ico for tray icons; macOS/Linux prefer .png
  const preferIco = process.platform === 'win32';
  const candidates = preferIco
    ? [
        path.join(__dirname, '..', 'assets', 'icon.ico'),
        path.join(__dirname, '..', '..', 'build', 'icon.ico'),
        path.join(__dirname, '..', 'assets', 'icon.png'),
        path.join(__dirname, '..', '..', 'build', 'icon.png'),
      ]
    : [
        path.join(__dirname, '..', 'assets', 'icon.png'),
        path.join(__dirname, '..', '..', 'build', 'icon.png'),
        path.join(__dirname, '..', '..', 'build', 'icon.ico'),
      ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return ''; // Electron will use default
}

// ---------------------------------------------------------------------------
// IPC Handlers
// ---------------------------------------------------------------------------
function registerIpcHandlers() {
  // -- Services --
  safeHandle('services:status', async () => {
    if (!processManager) return { serviceMode: false, backend: { state: 'stopped' }, sfu: { state: 'stopped' } };
    return processManager.getStatus();
  });

  safeHandle('services:start-all', async () => {
    if (processManager) await processManager.startAll();
    return processManager?.getStatus();
  });

  safeHandle('services:stop-all', async () => {
    if (processManager) await processManager.stopAll();
    return processManager?.getStatus();
  });

  safeHandle('services:restart', async (_e, serviceName) => {
    validateServiceName('services:restart', serviceName);
    if (processManager) await processManager.restartService(serviceName);
    return processManager?.getStatus();
  });

  // -- Service Mode (Windows Services) --
  safeHandle('services:mode', () => {
    return {
      serviceMode: processManager?.serviceMode || false,
      isWindows: process.platform === 'win32',
    };
  });

  safeHandle('services:install', async () => {
    if (!processManager) return { ok: false, error: 'Process manager not initialized' };
    try {
      const result = await processManager.installServices((progress) => {
        sendToRenderer('setup:progress', {
          step: progress.stage,
          status: progress.status,
          message: progress.message,
        });
      });
      return result;
    } catch (err) {
      log.error('Service installation failed', { error: err.message });
      return { ok: false, errors: [err.message] };
    }
  });

  safeHandle('services:uninstall', async () => {
    if (!processManager) return { ok: false, error: 'Process manager not initialized' };
    try {
      const result = await processManager.uninstallServices((progress) => {
        sendToRenderer('setup:progress', {
          step: progress.stage,
          status: progress.status,
          message: progress.message,
        });
      });
      return result;
    } catch (err) {
      log.error('Service uninstallation failed', { error: err.message });
      return { ok: false, errors: [err.message] };
    }
  });

  // -- Health --
  safeHandle('health:get', () => {
    return healthMonitor ? healthMonitor.getLastHealth() : {};
  });

  // -- MongoDB --
  safeHandle('mongodb:status', () => {
    return mongoManager ? mongoManager.getStatus() : { state: 'not-initialized' };
  });

  safeHandle('mongodb:start', async () => {
    if (!mongoManager) return { ok: false, error: 'MongoManager not initialized' };
    return mongoManager.start();
  });

  safeHandle('mongodb:stop', async () => {
    if (!mongoManager) return { ok: false, error: 'MongoManager not initialized' };
    await mongoManager.stop();
    return { ok: true };
  });

  // -- Redis --
  safeHandle('redis:status', () => {
    return redisManager ? redisManager.getStatus() : { state: 'not-initialized' };
  });

  safeHandle('redis:start', async () => {
    if (!redisManager) return { ok: false, error: 'RedisManager not initialized' };
    const result = await redisManager.start();
    // If Redis started, set REDIS_URL in backend env for pub/sub
    if (result.ok) {
      try {
        const backendDir = processManager?.backendDir || path.resolve(__dirname, '..', '..', '..', 'backend');
        const envPath = ProcessManager.resolveEnvPath(backendDir);
        if (fs.existsSync(envPath)) {
          let content = fs.readFileSync(envPath, 'utf-8');
          const redisUrl = `redis://127.0.0.1:${redisManager.port}`;
          if (content.includes('REDIS_URL=')) {
            content = content.replace(/REDIS_URL=.*/g, `REDIS_URL=${redisUrl}`);
          } else {
            content += `\nREDIS_URL=${redisUrl}\n`;
          }
          fs.writeFileSync(envPath, content);
          log.info('Set REDIS_URL in backend .env', { url: redisUrl });
        }
      } catch (e) {
        log.warn('Could not update REDIS_URL in .env', { error: e.message });
      }
    }
    return result;
  });

  safeHandle('redis:stop', async () => {
    if (!redisManager) return { ok: false, error: 'RedisManager not initialized' };
    await redisManager.stop();
    return { ok: true };
  });

  // -- Nginx --
  safeHandle('nginx:status', () => {
    return nginxManager ? nginxManager.getStatus() : { state: 'not-initialized' };
  });

  safeHandle('nginx:start', async () => {
    if (!nginxManager) return { ok: false, error: 'NginxManager not initialized' };
    return nginxManager.start();
  });

  safeHandle('nginx:stop', async () => {
    if (!nginxManager) return { ok: false, error: 'NginxManager not initialized' };
    await nginxManager.stop();
    return { ok: true };
  });

  safeHandle('nginx:reload', async () => {
    if (!nginxManager) return { ok: false, error: 'NginxManager not initialized' };
    await nginxManager.reload();
    return { ok: true };
  });

  // -- Auto-start on boot --
  safeHandle('app:auto-start-get', () => {
    const settings = app.getLoginItemSettings();
    return { enabled: settings.openAtLogin, isPackaged: app.isPackaged };
  });

  safeHandle('app:auto-start-set', (_e, enabled) => {
    validateBoolean('app:auto-start-set', enabled, 'enabled');
    const settings = { openAtLogin: enabled };
    if (process.platform === 'win32') {
      settings.openAsHidden = true;
      settings.args = ['--hidden'];
    } else if (process.platform === 'darwin') {
      settings.openAsHidden = true;
    }
    app.setLoginItemSettings(settings);
    // Verify the setting actually took effect
    const actual = app.getLoginItemSettings();
    log.info(`Auto-start on boot: requested=${enabled}, actual=${actual.openAtLogin}`);
    return { ok: true, enabled: actual.openAtLogin, isPackaged: app.isPackaged };
  });

  // -- Bootstrap / Setup --
  safeHandle('bootstrap:check', async () => {
    return runBootstrapChecks();
  });

  safeHandle('setup:get-state', () => {
    const ProcessManagerClass = require('./processManager');
    const loginSettings = app.getLoginItemSettings();
    return {
      setupComplete: store.get('setupComplete', false),
      isPackaged: ProcessManagerClass.isPackaged(),
      serviceMode: processManager?.serviceMode || false,
      autoStart: loginSettings.openAtLogin || false,
      labName: store.get('labName', ''),
      backendPort: store.get('backendPort', 4000),
      sfuPort: store.get('sfuPort', 4002),
      mongoUri: store.get('mongoUri', 'mongodb://localhost:27017/labmonitor'),
      lanIp: getLanIp(),
      mongoStatus: mongoManager ? mongoManager.getStatus() : null,
    };
  });

  safeHandle('setup:save-config', async (_e, config) => {
    const validated = validateSetupConfig('setup:save-config', config);
    if (validated.labName) store.set('labName', validated.labName);
    if (validated.backendPort) store.set('backendPort', validated.backendPort);
    if (validated.sfuPort) store.set('sfuPort', validated.sfuPort);
    if (validated.mongoUri) store.set('mongoUri', validated.mongoUri);
    return { ok: true };
  });

  safeHandle('setup:run-first-setup', async (_e, config) => {
    try {
      const validated = validateSetupConfig('setup:run-first-setup', config);
      // Save config
      store.set('backendPort', validated.backendPort || 4000);
      store.set('sfuPort', validated.sfuPort || 4002);
      store.set('mongoUri', validated.mongoUri || 'mongodb://localhost:27017/labmonitor');
      store.set('labName', validated.labName || 'Main Lab');

      // Create .env
      const backendDir = processManager?.backendDir || path.resolve(__dirname, '..', '..', '..', 'backend');
      createInitialEnv(backendDir, {
        backendPort: validated.backendPort || 4000,
        sfuPort: validated.sfuPort || 4002,
        mongoUri: validated.mongoUri || 'mongodb://localhost:27017/labmonitor',
      });

      // Start MongoDB before anything else
      sendToRenderer('setup:progress', { step: 'mongodb', status: 'running', message: 'Starting MongoDB...', percent: 5 });
      if (mongoManager) {
        const mongoResult = await mongoManager.start();
        if (mongoResult.ok) {
          sendToRenderer('setup:progress', { step: 'mongodb', status: 'done', message: `MongoDB: ${mongoResult.source}`, percent: 10 });
          // Give MongoDB time to fully warm up before backend connects
          await new Promise(r => setTimeout(r, 3000));
        } else {
          sendToRenderer('setup:progress', { step: 'mongodb', status: 'warning', message: `MongoDB: ${mongoResult.error}`, percent: 10 });
        }
      }

      // Start Redis (optional)
      if (redisManager) {
        sendToRenderer('setup:progress', { step: 'redis', status: 'running', message: 'Starting Redis...', percent: 11 });
        const redisResult = await redisManager.start();
        if (redisResult.ok) {
          sendToRenderer('setup:progress', { step: 'redis', status: 'done', message: `Redis: ${redisResult.source}`, percent: 12 });
          // Inject REDIS_URL into backend/SFU env
          const redisUrl = `redis://127.0.0.1:${redisManager.port || 6379}`;
          if (processManager && processManager.backend) {
            processManager.backend.envOverrides.REDIS_URL = redisUrl;
          }
          if (processManager && processManager.sfu) {
            processManager.sfu.envOverrides.REDIS_URL = redisUrl;
          }
        } else {
          sendToRenderer('setup:progress', { step: 'redis', status: 'info', message: 'Redis: not available (optional)', percent: 12 });
        }
      }

      // Full dependency setup with progress streaming to renderer
      if (processManager) {
        const depResult = await processManager.ensureAllDependencies((progress) => {
          sendToRenderer('setup:progress', {
            step: progress.stage,
            status: progress.status,
            message: progress.message,
            percent: Math.max(progress.percent || 0, 12),
          });
        });

        if (!depResult.ok) {
          log.warn('Dependency setup had errors', { errors: depResult.errors });
        }
      }

      // Start services
      sendToRenderer('setup:progress', { step: 'starting', status: 'running', message: 'Starting services...', percent: 96 });
      if (processManager) await processManager.startAll();

      // Seed admin user (after backend is running, give it time)
      sendToRenderer('setup:progress', { step: 'seeding', status: 'running', message: 'Creating admin user...', percent: 98 });
      await new Promise(r => setTimeout(r, 5000));
      await seedAdminUser(backendDir);

      // Store admin credentials for display in the UI
      try {
        const envPath = path.join(backendDir, '.env');
        if (fs.existsSync(envPath)) {
          const envContent = fs.readFileSync(envPath, 'utf-8');
          const envVars = {};
          for (const line of envContent.split('\n')) {
            const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
            if (m) envVars[m[1]] = m[2];
          }
          store.set('adminUsername', envVars.SEED_ADMIN_USERNAME || 'IT_ADMIN');
          store.set('adminPassword', envVars.SEED_ADMIN_PASSWORD || 'PES_ADMIN_IT@2026!');
        }
      } catch (e) {
        log.warn('Could not read admin credentials from .env', { error: e.message });
      }

      store.set('setupComplete', true);
      sendToRenderer('setup:progress', { step: 'complete', status: 'done', message: 'Setup complete!', percent: 100, ok: true });
      return { ok: true };
    } catch (err) {
      log.error('First-run setup failed', { error: err.message });
      sendToRenderer('setup:progress', { step: 'error', status: 'error', message: err.message, percent: 100 });
      return { ok: false, error: err.message };
    }
  });

  // Manual dependency install (from Settings page)
  safeHandle('setup:install-deps', async () => {
    try {
      if (!processManager) return { ok: false, error: 'Process manager not initialized' };
      const result = await processManager.ensureAllDependencies((progress) => {
        sendToRenderer('setup:progress', {
          step: progress.stage,
          status: progress.status,
          message: progress.message,
          percent: progress.percent || 0,
        });
      });
      return result;
    } catch (err) {
      log.error('Manual dependency install failed', { error: err.message });
      return { ok: false, error: err.message };
    }
  });

  // Get install guidance for prerequisites
  safeHandle('setup:install-guidance', () => {
    const { getInstallGuidance } = require('./bootstrap');
    return getInstallGuidance();
  });

  // -- Logs --
  safeHandle('logs:recent', (_e, opts) => {
    const validated = validateLogOpts('logs:recent', opts);
    return getRecentLogs(validated.count, validated.level);
  });

  // -- Diagnostics --
  safeHandle('diagnostics:export', async () => {
    const { filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: `icywall-lockstep-diagnostics-${Date.now()}.zip`,
      filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
    });
    if (!filePath) return { ok: false, reason: 'cancelled' };

    const zipPath = await exportDiagnostics({
      outputPath: filePath,
      processManager,
      healthMonitor,
    });
    return { ok: true, path: zipPath };
  });

  // -- Agent distribution --
  safeHandle('agent:qr-data', async () => {
    if (!agentDistributor) return null;
    return agentDistributor.getQrDataUrl(processManager?.backend?.port || processManager?.backendPort || 4000);
  });

  safeHandle('agent:installer-files', () => {
    if (!agentDistributor) return [];
    return agentDistributor.getInstallerFiles();
  });

  // -- App control --
  safeHandle('app:version', () => {
    return {
      version: app.getVersion(),
      electron: process.versions.electron,
      node: process.version,
      platform: process.platform,
    };
  });

  safeHandle('app:quit', () => {
    isQuitting = true;
    app.quit();
  });

  safeHandle('app:minimize-to-tray', () => {
    if (mainWindow) mainWindow.hide();
  });

  safeHandle('app:open-external', (_e, url) => {
    const safeUrl = validateExternalUrl('app:open-external', url);
    shell.openExternal(safeUrl);
  });

  safeHandle('app:open-dashboard', () => {
    const port = processManager?.backend?.port || processManager?.backendPort || 4000;
    const ip = getLanIp() || '127.0.0.1';
    shell.openExternal(`http://${ip}:${port}`);
  });

  // -- LAN Info --
  safeHandle('app:lan-info', () => {
    return {
      lanIp: getLanIp(),
      backendPort: store.get('backendPort', 4000),
    };
  });

  // -- Admin Credentials --
  safeHandle('admin:credentials', () => {
    const setupDone = store.get('setupComplete', false);
    return {
      show: setupDone,
      username: store.get('adminUsername', 'IT_ADMIN'),
      password: store.get('adminPassword', 'PES_ADMIN_IT@2026!'),
    };
  });

  // -- Log Export --
  safeHandle('logs:export', async () => {
    const { filePath: savePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: `icywall-lockstep-logs-${Date.now()}.txt`,
      filters: [{ name: 'Text Files', extensions: ['txt'] }],
    });
    if (!savePath) return { ok: false, reason: 'cancelled' };

    const logs = getRecentLogs(2000, null);
    const content = logs.map(entry => {
      const ts = entry.ts || '';
      const comp = entry.component ? `[${entry.component}]` : '';
      return `${ts} ${entry.level || 'info'} ${comp} ${entry.message || ''}`;
    }).join('\n');

    fs.writeFileSync(savePath, content, 'utf8');
    return { ok: true, path: savePath };
  });

  // -- Auto-Update --
  safeHandle('check-updates', async () => {
    if (!autoUpdater) return { available: false, error: 'Auto-updater not available' };
    try {
      const result = await autoUpdater.checkForUpdates();
      return { available: !!result?.updateInfo, version: result?.updateInfo?.version };
    } catch (err) { return { available: false, error: err.message }; }
  });

  safeHandle('download-update', async () => {
    if (!autoUpdater) return { error: 'Auto-updater not available' };
    await autoUpdater.downloadUpdate();
    return { downloaded: true };
  });

  safeHandle('install-update', () => {
    if (!autoUpdater) return { error: 'Auto-updater not available' };
    autoUpdater.quitAndInstall(false, true);
    return { installing: true };
  });
}

// ---------------------------------------------------------------------------
// Push events to renderer
// ---------------------------------------------------------------------------
function sendToRenderer(channel, data) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, data);
  }
}

// ---------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------
app.whenReady().then(async () => {
  log.info('Icywall LockStep starting', {
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
  });

  // =========================================================================
  // SSL/TLS: Trust the backend's self-signed CA certificate
  // This enables secure context (HTTPS) for screen sharing, WebRTC, etc.
  // without needing OS-level trust store changes or extra scripts.
  // =========================================================================
  let certTrustReady = false;
  try {
    const certTrust = require('./certTrust');
    certTrustReady = await certTrust.setupCertificateTrust({
      logFn: (msg) => log.info(msg),
      backendPort: store.get('backendPort', 4000),
    });
  } catch (certErr) {
    log.warn('Certificate trust setup failed (non-fatal)', { error: certErr.message });
  }

  // Disable GPU on headless / CI
  if (process.env.CI) {
    app.disableHardwareAcceleration();
  }

  // Register IPC first
  registerIpcHandlers();

  // Enable getDisplayMedia() for the dashboard iframe (teacher screen broadcast).
  // Electron 17+ requires this handler — without it getDisplayMedia() throws NotAllowedError.
  // Uses the native OS picker when available (macOS 15+), otherwise auto-selects primary screen.
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      if (sources.length > 0) {
        callback({ video: sources[0] });
      } else {
        callback({ video: null });
      }
    } catch {
      callback({ video: null });
    }
  }, { useSystemPicker: true });

  // Auto-grant screen capture and media permissions for the dashboard
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowedPerms = ['media', 'display-capture', 'mediaKeySystem', 'geolocation', 'notifications'];
    callback(allowedPerms.includes(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    const allowedPerms = ['media', 'display-capture', 'mediaKeySystem'];
    return allowedPerms.includes(permission);
  });

  // Clear stale refresh-token cookies from previous sessions BEFORE loading
  // the dashboard iframe. Without this, a leftover HttpOnly refreshToken cookie
  // triggers the backend's refresh-token reuse detection, which revokes the
  // entire token family and locks the frontend into a 401 loop.
  try {
    await session.defaultSession.cookies.remove('http://127.0.0.1', 'refreshToken');
  } catch (_) {}
  try {
    await session.defaultSession.cookies.remove('https://127.0.0.1', 'refreshToken');
  } catch (_) {}

  // Create window + tray
  createMainWindow();
  createTray();

  // Check for updates after 30s delay
  if (autoUpdater) {
    setTimeout(() => {
      autoUpdater.checkForUpdates().catch(err => log.warn('Update check failed:', err?.message));
    }, 30000);
  }

  // Initialize process manager
  const savedConfig = {
    backendPort: store.get('backendPort', 4000),
    sfuPort: store.get('sfuPort', 4002),
    mongoUri: store.get('mongoUri', 'mongodb://localhost:27017/labmonitor'),
  };

  processManager = new ProcessManager(savedConfig);

  // Relay state changes to renderer
  processManager.on('stateChange', (e) => sendToRenderer('services:state-change', e));
  processManager.on('maxRestartsReached', (e) => sendToRenderer('services:state-change', { ...e, fatal: true }));

  // MongoDB manager — ensures MongoDB is running before backend starts
  mongoManager = new MongoManager({
    port: 27017,
    appDataPath: app.getPath('userData'),
  });
  mongoManager.on('stateChange', (e) => sendToRenderer('mongodb:state-change', e));

  // Redis manager
  redisManager = new RedisManager({
    port: 6379,
    appDataPath: app.getPath('userData'),
  });
  redisManager.on('stateChange', (e) => sendToRenderer('redis:state-change', e));

  // Nginx manager
  nginxManager = new NginxManager({
    port: 8080,
    backendPort: 4000,
    sfuPort: 4002,
    appDataPath: app.getPath('userData'),
  });
  nginxManager.on('stateChange', (e) => sendToRenderer('nginx:state-change', e));

  // Health monitor
  healthMonitor = new HealthMonitor(processManager);
  healthMonitor.on('health', (h) => sendToRenderer('health:update', h));

  // Agent distributor
  agentDistributor = new AgentDistributor();

  // Enable auto-start on boot for packaged apps (first time only)
  if (app.isPackaged && !store.get('autoStartConfigured', false)) {
    const loginSettings = { openAtLogin: true };
    if (process.platform === 'win32') {
      loginSettings.openAsHidden = true;
      loginSettings.args = ['--hidden'];
    }
    app.setLoginItemSettings(loginSettings);
    store.set('autoStartConfigured', true);
    log.info('Auto-start on boot enabled (first-time configuration)');
  }

  // Auto-start if not first run
  if (!isFirstRun(store)) {
    log.info('Setup already complete — auto-starting services');

    // Refresh admin credentials from .env on every startup
    // (keeps UI display in sync if .env was regenerated)
    try {
      const backendDir = processManager ? processManager.backendDir : null;
      if (backendDir) {
        const envPath = path.join(backendDir, '.env');
        if (fs.existsSync(envPath)) {
          const envContent = fs.readFileSync(envPath, 'utf-8');
          const envVars = {};
          for (const line of envContent.split('\n')) {
            const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
            if (m) envVars[m[1]] = m[2];
          }
          if (envVars.SEED_ADMIN_USERNAME) store.set('adminUsername', envVars.SEED_ADMIN_USERNAME);
          if (envVars.SEED_ADMIN_PASSWORD) store.set('adminPassword', envVars.SEED_ADMIN_PASSWORD);
        }
      }
    } catch (e) {
      log.warn('Could not refresh admin credentials from .env', { error: e.message });
    }

    try {
      // Start MongoDB first (if bundled or system)
      const mongoResult = await mongoManager.start();
      if (mongoResult.ok) {
        log.info('MongoDB ready', { source: mongoResult.source });
        sendToRenderer('setup:progress', { step: 'mongodb', status: 'done', message: `MongoDB: ${mongoResult.source}` });
        // Give MongoDB a moment to fully warm up before backend connects
        await new Promise(r => setTimeout(r, 3000));
      } else {
        log.warn('MongoDB not available', { error: mongoResult.error });
        sendToRenderer('setup:progress', { step: 'mongodb', status: 'warning', message: mongoResult.error });
      }

      // Start Redis (optional — backend degrades gracefully without it)
      const redisResult = await redisManager.start();
      if (redisResult.ok) {
        log.info('Redis ready', { source: redisResult.source });
        sendToRenderer('setup:progress', { step: 'redis', status: 'done', message: `Redis: ${redisResult.source}` });
        // Inject REDIS_URL into backend and SFU env so they connect to Redis
        const redisUrl = `redis://127.0.0.1:${redisManager.port || 6379}`;
        if (processManager.backend) {
          processManager.backend.envOverrides.REDIS_URL = redisUrl;
        }
        if (processManager.sfu) {
          processManager.sfu.envOverrides.REDIS_URL = redisUrl;
        }
        log.info('Injected REDIS_URL into backend/SFU env', { url: redisUrl });
      } else {
        log.info('Redis not available (optional)', { error: redisResult.error });
        sendToRenderer('setup:progress', { step: 'redis', status: 'info', message: 'Redis: not available (optional)' });
      }

      await processManager.ensureAllDependencies((progress) => {
        sendToRenderer('setup:progress', progress);
      });
      await processManager.startAll();
      healthMonitor.start();
      agentDistributor.start();

      // Start Nginx reverse proxy (optional)
      const nginxResult = await nginxManager.start();
      if (nginxResult.ok) {
        log.info('Nginx ready', { source: nginxResult.source });
        sendToRenderer('setup:progress', { step: 'nginx', status: 'done', message: `Nginx: ${nginxResult.source}` });
      } else {
        log.info('Nginx not available (optional — backend serves directly)', { error: nginxResult.error });
        sendToRenderer('setup:progress', { step: 'nginx', status: 'info', message: 'Nginx: not available (optional)' });
      }

      // Retry cert trust now that backend is running (if it failed earlier)
      if (!certTrustReady) {
        try {
          const certTrust = require('./certTrust');
          certTrustReady = await certTrust.retryCertTrust({
            logFn: (msg) => log.info(msg),
            backendPort: store.get('backendPort', 4000),
          });
        } catch (_) {}
      }
    } catch (err) {
      log.error('Auto-start failed', { error: err.message });
    }
  } else {
    log.info('First run detected — waiting for setup wizard');
  }
});

// Second-instance handler (re-focus window)
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

// macOS re-activate
app.on('activate', () => {
  if (!mainWindow) createMainWindow();
});

// Graceful shutdown
app.on('before-quit', async () => {
  isQuitting = true;
  log.info('Shutting down...');

  if (healthMonitor) healthMonitor.stop();
  if (agentDistributor) agentDistributor.stop();

  // In service mode, do NOT stop services — they run independently
  if (processManager && !processManager.serviceMode) {
    try {
      await processManager.stopAll();
    } catch (err) {
      log.error('Error stopping services', { error: err.message });
    }
  } else if (processManager?.serviceMode) {
    log.info('Service mode active — services will continue running in background');
  }

  // Stop bundled MongoDB (only if we started it, not system MongoDB)
  if (mongoManager) {
    try {
      await mongoManager.stop();
    } catch (err) {
      log.error('Error stopping MongoDB', { error: err.message });
    }
  }

  // Stop managed Redis (only if we started it, not system Redis)
  if (redisManager) {
    try {
      await redisManager.stop();
    } catch (err) {
      log.error('Error stopping Redis', { error: err.message });
    }
  }

  // Stop managed Nginx (only if we started it, not system Nginx)
  if (nginxManager) {
    try {
      await nginxManager.stop();
    } catch (err) {
      log.error('Error stopping Nginx', { error: err.message });
    }
  }
});

app.on('window-all-closed', () => {
  // On macOS, keep running in tray. On Windows, quit.
  if (process.platform !== 'darwin') {
    // Don't quit — stay in tray
  }
});

// Global error handlers
process.on('unhandledRejection', (reason) => {
  log.error('Unhandled rejection', { error: String(reason) });
});

process.on('uncaughtException', (err) => {
  log.error('Uncaught exception', { error: err.message, stack: err.stack });
  // Don't crash — stay alive for tray operation
});
