/**
 * Security Module
 * 
 * Handles Electron security hardening:
 * - Content Security Policy headers
 * - DevTools blocking in production
 * - Navigation guards (prevent loading external URLs)
 * - Debugger detection
 * - File path validation
 * 
 * @module modules/security
 */

const path = require('path');

/** Default CSP policy for all BrowserWindows */
const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss: http: https:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Initialize security module.
 * @param {Object} ctx - AgentContext
 */
function init(ctx) {
  if (ctx.session) {
    setupSecurityHeaders(ctx.session);
  }
  if (ctx.app) {
    enforceWindowSecurity(ctx);
  }
}

/** Apply CSP and security headers to all responses */
function setupSecurityHeaders(sessionObj) {
  sessionObj.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [CSP_POLICY],
        'X-Content-Type-Options': ['nosniff'],
        'X-Frame-Options': ['DENY'],
        'X-XSS-Protection': ['1; mode=block'],
      },
    });
  });
}

/** Block DevTools in production for a given BrowserWindow */
function blockDevTools(window) {
  if (process.env.NODE_ENV === 'production') {
    window.webContents.on('devtools-opened', () => {
      window.webContents.closeDevTools();
    });
    window.webContents.on('before-input-event', (event, input) => {
      if (
        (input.control && input.shift && input.key.toLowerCase() === 'i') ||
        (input.control && input.shift && input.key.toLowerCase() === 'j') ||
        input.key === 'F12'
      ) {
        event.preventDefault();
      }
    });
  }
}

/** Prevent navigating to external URLs */
function preventUntrustedNavigation(window) {
  window.webContents.on('will-navigate', (event, navigationUrl) => {
    try {
      const parsedUrl = new URL(navigationUrl);
      if (parsedUrl.protocol !== 'file:') {
        event.preventDefault();
      }
    } catch (e) {
      // Malformed URL — block navigation to prevent crashes
      event.preventDefault();
    }
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsedUrl = new URL(url);
      return parsedUrl.protocol === 'file:' ? { action: 'allow' } : { action: 'deny' };
    } catch (e) {
      return { action: 'deny' };
    }
  });
}

/** Detect debugger in production and abort */
function detectDebugger(ctx) {
  if (process.env.NODE_ENV !== 'production') return;

  let v8debugPresent = false;
  try { v8debugPresent = typeof v8debug !== 'undefined'; } catch (e) { /* strict mode safety */ }

  const isDebuggerAttached =
    v8debugPresent ||
    /--inspect/.test(process.execArgv.join(' ')) ||
    /--debug/.test(process.execArgv.join(' '));

  if (isDebuggerAttached && ctx.dialog && ctx.app) {
    ctx.dialog.showErrorBox('Debug Mode Detected', 'This application cannot run in debug mode.');
    ctx.app.quit();
    process.exit(1);
  }
}

/**
 * Validate that a file path is within allowed directories.
 * @param {string} filePath - Path to validate
 * @param {'read'|'write'} mode - Access mode
 * @param {Object} ctx - AgentContext (needs ctx.app)
 * @returns {boolean}
 */
function validateFilePath(filePath, mode = 'read', ctx = {}) {
  try {
    const normalizedPath = path.normalize(filePath);
    const appObj = ctx.app || require('electron').app;

    const allowedPaths =
      mode === 'write'
        ? [appObj.getPath('userData'), appObj.getPath('logs')]
        : [appObj.getPath('userData'), appObj.getPath('logs'), appObj.getPath('temp')];
    // Allow packaged application paths (app.asar and resources) for read operations
    try {
      const appPath = appObj.getAppPath && appObj.getAppPath();
      const resourcesPath = process.resourcesPath || null;
      if (appPath) allowedPaths.push(path.normalize(appPath));
      if (resourcesPath) allowedPaths.push(path.normalize(resourcesPath));
    } catch (e) {}

    const isAllowed = allowedPaths.some((p) => normalizedPath.startsWith(path.normalize(p)));
    // Permit read access immediately for explicitly allowed paths (packaged
    // resources / app path). Continue checks for write mode to avoid allowing
    // dangerous writes into system directories.
    if (isAllowed && mode === 'read') return true;
    if (!isAllowed) return false;

    const dangerousExtensions = ['.exe', '.dll', '.so', '.dylib', '.app', '.dmg', '.pkg'];
    if (mode === 'write' && dangerousExtensions.includes(path.extname(normalizedPath).toLowerCase())) return false;
    if (normalizedPath.includes('..')) return false;

    const blockedPaths = ['/etc', '/var', '/root', '/System', 'C:\\Windows', 'C:\\Program Files', '/usr/bin', '/usr/sbin', '.ssh', '.gnupg'];
    if (blockedPaths.some((bp) => normalizedPath.toLowerCase().includes(bp.toLowerCase()))) return false;

    return true;
  } catch {
    return false;
  }
}

/** Global enforcement for new BrowserWindows */
function enforceWindowSecurity(ctx) {
  ctx.app.on('browser-window-created', (_event, window) => {
    try {
      blockDevTools(window);

      const prefs = window.webContents.getLastWebPreferences
        ? window.webContents.getLastWebPreferences()
        : window.webContents.getWebPreferences
          ? window.webContents.getWebPreferences()
          : null;

      if (prefs && process.env.NODE_ENV === 'production') {
        if (prefs.nodeIntegration || prefs.enableRemoteModule || prefs.webviewTag || prefs.contextIsolation === false) {
          if (ctx.dialog) ctx.dialog.showErrorBox('Security Violation', 'Insecure window configuration detected.');
          ctx.app.quit();
          process.exit(1);
        }
      }
    } catch (err) {
      console.warn('⚠️ Error enforcing window security:', err?.message || err);
    }
  });
}

module.exports = {
  init,
  CSP_POLICY,
  setupSecurityHeaders,
  blockDevTools,
  preventUntrustedNavigation,
  detectDebugger,
  validateFilePath,
  enforceWindowSecurity,
};
