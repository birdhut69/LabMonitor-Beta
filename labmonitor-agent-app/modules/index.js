/**
 * Agent Modules - Barrel Export & Shared Context Factory
 *
 * Provides AgentContext, a shared state container that all modules receive
 * during initialization. This avoids global variables and makes dependencies
 * explicit.
 *
 * Usage in main.js:
 *   const modules = require('./modules');
 *   const ctx = modules.createAgentContext({ app, BrowserWindow, ipcMain, ... });
 *   modules.securityModule.init(ctx);
 *   modules.logging.init(ctx);
 */

const securityModule = require('./security');
const updatesModule = require('./updates');
const monitoringModule = require('./monitoring');
const shortcuts = require('./shortcuts');
const shellUtils = require('./shellUtils');
const validation = require('./validation');
const logging = require('./logging');
const configLoader = require('./configLoader');
const tokenManager = require('./tokenManager');
const signatureVerifier = require('./signatureVerifier');
const networking = require('./networking');

/**
 * Create a shared agent context object.
 * Modules read/write properties on this object instead of using globals.
 *
 * @param {Object} opts - Electron APIs and initial state
 * @returns {Object} AgentContext
 */
function createAgentContext(opts = {}) {
  return {
    // Electron APIs (injected from main.js)
    app: opts.app || null,
    BrowserWindow: opts.BrowserWindow || null,
    ipcMain: opts.ipcMain || null,
    dialog: opts.dialog || null,
    shell: opts.shell || null,
    session: opts.session || null,
    globalShortcut: opts.globalShortcut || null,
    nativeImage: opts.nativeImage || null,

    // Window references (mutable)
    mainWindow: opts.mainWindow || null,
    setupWizardWindow: opts.setupWizardWindow || null,
    tray: opts.tray || null,

    // Configuration
    config: opts.config || null,
    store: opts.store || null,

    // Networking
    socketService: opts.socketService || null,
    isConnected: false,

    // Shared flags
    examModeActive: false,
    lockScreenActive: false,
    isQuitting: false,

    // Logging
    logToFile: opts.logToFile || console.log,
  };
}

module.exports = {
  createAgentContext,
  // Existing modules
  securityModule,
  updatesModule,
  monitoringModule,
  // New modules
  shortcuts,
  shellUtils,
  validation,
  logging,
  configLoader,
  tokenManager,
  signatureVerifier,
  networking,
};
