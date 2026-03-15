/**
 * Icywall LockStep — Preload Bridge
 *
 * Strict IPC allowlist — only these channels are exposed to the renderer.
 * The renderer can never access Node directly.
 */

const { contextBridge, ipcRenderer } = require('electron');

// ---------------------------------------------------------------------------
// Channel allowlists
// ---------------------------------------------------------------------------
const INVOKE_CHANNELS = [
  // Service management
  'services:status',
  'services:start-all',
  'services:stop-all',
  'services:restart',
  'services:install',
  'services:uninstall',
  'services:mode',

  // Health
  'health:get',

  // Bootstrap / setup
  'bootstrap:check',
  'setup:get-state',
  'setup:save-config',
  'setup:run-first-setup',
  'setup:install-deps',
  'setup:install-guidance',

  // Logs
  'logs:recent',
  'logs:export',

  // Admin credentials
  'admin:credentials',

  // Diagnostics
  'diagnostics:export',

  // Agent distribution
  'agent:qr-data',
  'agent:installer-files',

  // MongoDB management
  'mongodb:status',
  'mongodb:start',
  'mongodb:stop',

  // Redis management
  'redis:status',
  'redis:start',
  'redis:stop',

  // Nginx management
  'nginx:status',
  'nginx:start',
  'nginx:stop',
  'nginx:reload',

  // App control
  'app:version',
  'app:quit',
  'app:minimize-to-tray',
  'app:open-external',
  'app:open-dashboard',
  'app:lan-info',
  'app:auto-start-get',
  'app:auto-start-set',

  // Auto-update
  'check-updates',
  'download-update',
  'install-update',
];

const ON_CHANNELS = [
  // Push events from main → renderer
  'services:state-change',
  'health:update',
  'log:entry',
  'setup:progress',
  'mongodb:state-change',
  'redis:state-change',
  'nginx:state-change',

  // Auto-update events
  'update-available',
  'update-progress',
  'update-downloaded',
];

// ---------------------------------------------------------------------------
// Expose safe API
// ---------------------------------------------------------------------------
contextBridge.exposeInMainWorld('labmonitor', {
  /**
   * Invoke a main-process handler and return a promise
   */
  invoke: (channel, ...args) => {
    if (!INVOKE_CHANNELS.includes(channel)) {
      return Promise.reject(new Error(`IPC channel not allowed: ${channel}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  },

  /**
   * Listen for push events from main process
   */
  on: (channel, callback) => {
    if (!ON_CHANNELS.includes(channel)) {
      console.warn(`IPC listen channel not allowed: ${channel}`);
      return () => {};
    }
    const handler = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, handler);
    // Return unsubscribe function
    return () => ipcRenderer.removeListener(channel, handler);
  },

  /**
   * One-shot listener
   */
  once: (channel, callback) => {
    if (!ON_CHANNELS.includes(channel)) return;
    ipcRenderer.once(channel, (_event, ...args) => callback(...args));
  },
});
