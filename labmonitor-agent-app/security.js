/**
 * Secure Lab Monitor Agent - Enhanced Security Features
 * 
 * Features:
 * - Password-protected exit (can't be closed without password)
 * - Auto-start on boot (Windows/macOS/Linux)
 * - Runs in background/hidden mode
 * - Blocks Task Manager/Force Quit
 * - Prevents process termination
 * - Watchdog process for auto-restart
 * - Runtime attestation and integrity checks
 * - Anti-debugging and DevTools blocking
 * - Tamper detection with backend alerts
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { app, dialog, globalShortcut, Tray, Menu, nativeImage } = require('electron');
const axios = require('axios');

// Load external security configuration if available
let externalSecurityConfig = {};
try {
  const configPath = path.join(__dirname, 'config', 'security.json');
  if (fs.existsSync(configPath)) {
    const configData = fs.readFileSync(configPath, 'utf8');
    externalSecurityConfig = JSON.parse(configData);
    console.log('✅ Loaded external security configuration');
  }
} catch (err) {
  console.warn('⚠️ Could not load security.json:', err.message);
}

// Security Configuration
const SECURITY_CONFIG = {
  // ============================================================================
  // PASSWORD PROTECTION
  // ============================================================================
  // Admin / exit password hashes. By default these are empty and must be
  // configured during first-run via a secured setup flow. Storing defaults
  // in code is insecure and disabled.
  ADMIN_PASSWORD_HASH: null,
  EXIT_PASSWORD_HASH: null,
  
  // ============================================================================
  // AUTO-START & STARTUP BEHAVIOR
  // ============================================================================
  AUTO_START: true,           // Start on system boot
  START_HIDDEN: true,         // Start minimized to tray
  START_MINIMIZED: true,      // Start minimized window
  
  // ============================================================================
  // CLOSE/EXIT PROTECTION (Prevents students from closing the agent)
  // ============================================================================
  PREVENT_CLOSE: true,        // Require password to close
  PREVENT_TASK_MANAGER: true, // Block Task Manager on Windows (requires admin)
  PREVENT_FORCE_QUIT: true,   // Block Cmd+Q on macOS
  
  // ============================================================================
  // WATCHDOG (Auto-restart if agent is killed)
  // ============================================================================
  WATCHDOG_ENABLED: true,     // Enable watchdog process
  WATCHDOG_INTERVAL: 5000,    // Check every 5 seconds
  
  // ============================================================================
  // STEALTH MODE (Completely hidden operation)
  // ============================================================================
  STEALTH_MODE: false,        // When true: no tray icon, completely hidden
  STEALTH_UNLOCK_SHORTCUT: 'CommandOrControl+Alt+Shift+L', // Admin access
  STEALTH_SHOW_NOTIFICATION: true, // Show monitoring notification (legal compliance)
  
  // ============================================================================
  // UI BEHAVIOR
  // ============================================================================
  HIDE_FROM_TASKBAR: false,   // Hide from taskbar (keep in system tray)
  SHOW_TRAY_ICON: true,       // Show system tray icon
  ALLOW_MINIMIZE: true,       // Allow window minimize
  ALLOW_HIDE: true,           // Allow hide to tray
  
  // ============================================================================
  // TAMPER PROTECTION & INTEGRITY
  // ============================================================================
  ENABLE_INTEGRITY_CHECK: true,   // Verify file integrity on startup
  USE_ENCRYPTED_CONFIG: true,     // Encrypt sensitive configuration
  USE_KEYCHAIN_PASSWORDS: false,  // Store passwords in OS keychain
  
  // Verify app signature on startup (auto-enabled in production)
  // LABMONITOR_SKIP_SIGNATURE_ENFORCEMENT only works in development
  VERIFY_CODE_SIGNATURE: ((process.env.VERIFY_CODE_SIGNATURE === 'true') || 
                          (process.env.NODE_ENV === 'production')) && 
                         !(process.env.LABMONITOR_SKIP_SIGNATURE_ENFORCEMENT === 'true' && process.env.NODE_ENV !== 'production'),
  
  // ASAR integrity hash (set during build for production verification)
  ASAR_HASH: process.env.ASAR_HASH || null,
  
  // ============================================================================
  // RUNTIME ATTESTATION (Periodic security checks)
  // ============================================================================
  RUNTIME_ATTESTATION_ENABLED: true,
  RUNTIME_ATTESTATION_INTERVAL: 60 * 1000, // Check every 60 seconds
  
  // ============================================================================
  // ANTI-TAMPERING ALERTS
  // ============================================================================
  SEND_TAMPER_ALERTS: true,   // Send alerts to backend when tampering detected
  SELF_HEAL_ON_TAMPER: true,  // Attempt to restart if integrity fails
  
  // ============================================================================
  // KEYBOARD/SHORTCUT BLOCKING
  // ============================================================================
  BLOCK_DANGEROUS_SHORTCUTS: true, // Block Alt+F4, Ctrl+Alt+Del hints, etc.
};

// Keytar for secure password storage
let keytar;
try {
  keytar = require('keytar');
} catch (err) {
  console.warn('⚠️ Keytar not available, using fallback password storage');
}

// Warn on missing configured passwords to force operator to run secure setup
if (!SECURITY_CONFIG.ADMIN_PASSWORD_HASH || !SECURITY_CONFIG.EXIT_PASSWORD_HASH) {
  console.warn('⚠️ Agent admin/exit passwords not configured. Run setup to configure secure passwords before deployment.');
}

// Prompt operator to set admin/exit passwords on first-run when running interactively.
async function promptForInitialPasswords(parentWindow) {
  try {
    const prompt = require('electron-prompt');
    // Ask for admin password
    const admin = await prompt({
      title: 'Set Admin Password',
      label: 'Enter a strong admin password (min 12 chars):',
      inputAttrs: { type: 'password' },
      type: 'input',
      alwaysOnTop: true,
      resizable: false,
      parent: parentWindow || null
    });
    if (!admin || String(admin).length < 12) {
      dialog.showErrorBox('Invalid password', 'Admin password must be at least 12 characters.');
      return false;
    }
    const exitPwd = await prompt({
      title: 'Set Exit Password',
      label: 'Enter a strong exit password (min 8 chars):',
      inputAttrs: { type: 'password' },
      type: 'input',
      alwaysOnTop: true,
      resizable: false,
      parent: parentWindow || null
    });
    if (!exitPwd || String(exitPwd).length < 8) {
      dialog.showErrorBox('Invalid password', 'Exit password must be at least 8 characters.');
      return false;
    }

    const adminHash = hashPassword(admin);
    const exitHash = hashPassword(exitPwd);

    // Store securely in keytar if available
    if (keytar && SECURITY_CONFIG.USE_KEYCHAIN_PASSWORDS) {
      try {
        await keytar.setPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_ADMIN, adminHash);
        await keytar.setPassword(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT_EXIT, exitHash);
        SECURITY_CONFIG.ADMIN_PASSWORD_HASH = adminHash;
        SECURITY_CONFIG.EXIT_PASSWORD_HASH = exitHash;
        return true;
      } catch (e) {
        console.error('Failed to store passwords in keychain:', e);
      }
    }

    // Fallback: store hashes in electron-store (less secure)
    try {
      const Store = require('electron-store');
      const s = new Store();
      s.set('admin_password_hash', adminHash);
      s.set('exit_password_hash', exitHash);
      SECURITY_CONFIG.ADMIN_PASSWORD_HASH = adminHash;
      SECURITY_CONFIG.EXIT_PASSWORD_HASH = exitHash;
      return true;
    } catch (e) {
      console.error('Failed to persist password hashes:', e);
      return false;
    }
  } catch (e) {
    console.error('Initial password prompt failed:', e);
    return false;
  }
}

// If running in interactive GUI mode, ensure passwords are set on app ready
// Behavior: do NOT prompt if a valid admin/exit hash already exists in persistent store
// or if SKIP_ADMIN_PROMPT / external config requests skipping the prompt.
try {
  const { app } = require('electron');
  if (app && typeof app.on === 'function') {
    // Try to load persisted admin/exit hashes from electron-store (if used)
    try {
      const Store = require('electron-store');
      const s = new Store();
      const storedAdmin = s.get('adminPasswordHash') || s.get('admin_password_hash');
      const storedExit = s.get('exitPasswordHash') || s.get('exit_password_hash');
      if (storedAdmin) SECURITY_CONFIG.ADMIN_PASSWORD_HASH = storedAdmin;
      if (storedExit) SECURITY_CONFIG.EXIT_PASSWORD_HASH = storedExit;
    } catch (e) {
      // ignore store read errors
    }

    // Respect external security config or environment variable to skip prompting
    SECURITY_CONFIG.SKIP_ADMIN_PROMPT = SECURITY_CONFIG.SKIP_ADMIN_PROMPT ||
      (externalSecurityConfig && !!externalSecurityConfig.skipAdminPrompt) ||
      (process.env.SKIP_ADMIN_PROMPT === 'true');

    // Ensure the initial prompt runs at most once per process
    let initialPasswordPromptShown = false;

    app.on('ready', () => {
      if (SECURITY_CONFIG.SKIP_ADMIN_PROMPT) return;
      if (!SECURITY_CONFIG.ADMIN_PASSWORD_HASH || !SECURITY_CONFIG.EXIT_PASSWORD_HASH) {
        if (!initialPasswordPromptShown) {
          initialPasswordPromptShown = true;
          setTimeout(() => { promptForInitialPasswords(); }, 1000);
        }
      }
    });
  }
} catch (_) {}

const KEYCHAIN_SERVICE = 'LabMonitorAgent';
const KEYCHAIN_ACCOUNT_ADMIN = 'admin-password';
const KEYCHAIN_ACCOUNT_EXIT = 'exit-password';

/**
 * Hash password using scrypt with a per-password random salt.
 * Format: salt$derivedKey (both hex-encoded)
 * If legacySalt is true, uses the old constant salt for backward-compatible verification only.
 */
function hashPassword(password, { legacy = false } = {}) {
  try {
    if (legacy) {
      // Old constant-salt path — used ONLY by verifyPassword for migration checks
      const salt = crypto.createHash('sha256').update('labmonitor-agent-salt').digest();
      const hash = crypto.scryptSync(password, salt, 64);
      return hash.toString('hex');
    }
    // Secure path: random 32-byte salt per password
    const salt = crypto.randomBytes(32);
    const derived = crypto.scryptSync(password, salt, 64);
    return salt.toString('hex') + '$' + derived.toString('hex');
  } catch (err) {
    console.error('Password hashing failed:', err);
    throw err; // Do not silently fall back to weak hashing
  }
}

/**
 * Verify password against a hash.
 * Supports both new format (salt$derived) and legacy constant-salt format.
 * Returns { valid: boolean, needsRehash: boolean }
 */
function verifyPasswordWithMigration(password, storedHash) {
  if (!storedHash) return { valid: false, needsRehash: false };
  try {
    if (storedHash.includes('$')) {
      // New salted format: salt$derived
      const [saltHex, derivedHex] = storedHash.split('$');
      const salt = Buffer.from(saltHex, 'hex');
      const derived = crypto.scryptSync(password, salt, 64);
      return { valid: derived.toString('hex') === derivedHex, needsRehash: false };
    }
    // Legacy constant-salt format — verify then signal rehash
    const legacyHash = hashPassword(password, { legacy: true });
    return { valid: legacyHash === storedHash, needsRehash: legacyHash === storedHash };
  } catch (err) {
    console.error('Password verification failed:', err);
    return { valid: false, needsRehash: false };
  }
}

/**
 * Verify password against hash (simple boolean, backward-compatible API)
 */
function verifyPassword(password, hash) {
  return verifyPasswordWithMigration(password, hash).valid;
}

/**
 * Get password from OS keychain
 */
async function getPasswordFromKeychain(accountType = 'admin') {
  if (!keytar || !SECURITY_CONFIG.USE_KEYCHAIN_PASSWORDS) return null;
  
  try {
    const account = accountType === 'exit' ? KEYCHAIN_ACCOUNT_EXIT : KEYCHAIN_ACCOUNT_ADMIN;
    const password = await keytar.getPassword(KEYCHAIN_SERVICE, account);
    return password;
  } catch (err) {
    console.warn('Failed to get password from keychain:', err.message);
    return null;
  }
}

/**
 * Set password in OS keychain
 */
async function setPasswordToKeychain(password, accountType = 'admin') {
  if (!keytar || !SECURITY_CONFIG.USE_KEYCHAIN_PASSWORDS) return false;
  
  try {
    const account = accountType === 'exit' ? KEYCHAIN_ACCOUNT_EXIT : KEYCHAIN_ACCOUNT_ADMIN;
    await keytar.setPassword(KEYCHAIN_SERVICE, account, hashPassword(password));
    return true;
  } catch (err) {
    console.warn('Failed to set password in keychain:', err.message);
    return false;
  }
}

/**
 * Verify password (checks keychain first, then falls back to stored config hash).
 * Auto-rehashes legacy constant-salt hashes on successful verify.
 */
async function verifyPasswordAsync(password, isExitPassword = false) {
  // Try keychain first
  if (keytar && SECURITY_CONFIG.USE_KEYCHAIN_PASSWORDS) {
    try {
      const storedHash = await getPasswordFromKeychain(isExitPassword ? 'exit' : 'admin');
      if (storedHash) {
        const { valid, needsRehash } = verifyPasswordWithMigration(password, storedHash);
        if (valid && needsRehash) {
          // Migrate legacy hash to new salted format
          const newHash = hashPassword(password);
          await setPasswordToKeychain(password, isExitPassword ? 'exit' : 'admin');
          console.log('Migrated legacy password hash to salted format (keychain)');
        }
        return valid;
      }
    } catch (err) {
      console.warn('Keychain verification failed, using fallback');
    }
  }
  
  // Fallback to stored config hash
  const expectedHash = isExitPassword 
    ? SECURITY_CONFIG.EXIT_PASSWORD_HASH 
    : SECURITY_CONFIG.ADMIN_PASSWORD_HASH;
  const { valid, needsRehash } = verifyPasswordWithMigration(password, expectedHash);
  if (valid && needsRehash) {
    // Re-hash with random salt and update stored config
    const newHash = hashPassword(password);
    if (isExitPassword) {
      SECURITY_CONFIG.EXIT_PASSWORD_HASH = newHash;
    } else {
      SECURITY_CONFIG.ADMIN_PASSWORD_HASH = newHash;
    }
    // Persist to electron-store if available
    try {
      const Store = require('electron-store');
      const s = new Store();
      s.set(isExitPassword ? 'exit_password_hash' : 'admin_password_hash', newHash);
      console.log('Migrated legacy password hash to salted format (electron-store)');
    } catch (e) { /* ignore */ }
  }
  return valid;
}

/**
 * Show password dialog for exit
 * Tracks failed attempts and locks out after too many failures.
 * @param {BrowserWindow|null} parentWindow - Optional parent window for the dialog
 */
let _exitFailedAttempts = 0;
let _exitLockoutUntil = 0;
const EXIT_MAX_ATTEMPTS = 5;
const EXIT_LOCKOUT_MS = 60000; // 1 minute lockout after max failed attempts

async function showExitPasswordDialog(parentWindow) {
  // Check lockout
  if (_exitFailedAttempts >= EXIT_MAX_ATTEMPTS && Date.now() < _exitLockoutUntil) {
    const remainSec = Math.ceil((_exitLockoutUntil - Date.now()) / 1000);
    dialog.showErrorBox('Locked Out', `Too many failed password attempts. Try again in ${remainSec} seconds.`);
    return false;
  }
  // Reset lockout if expired
  if (Date.now() >= _exitLockoutUntil) {
    _exitFailedAttempts = 0;
  }

  // Use electron-prompt directly to request the exit password.
  const prompt = require('electron-prompt');
  try {
    // parentWindow must be a BrowserWindow instance or null, not a string
    const parent = (parentWindow && typeof parentWindow === 'object' && !parentWindow.isDestroyed?.()) ? parentWindow : null;
    const password = await prompt({
      title: 'Exit Password',
      label: 'Enter exit password:',
      inputAttrs: { type: 'password' },
      type: 'input',
      alwaysOnTop: true,
      resizable: false,
      parent
    });

    if (password && verifyPassword(password, SECURITY_CONFIG.EXIT_PASSWORD_HASH)) {
      _exitFailedAttempts = 0;
      return true;
    }
    // Also check async keytar-based password
    try {
      if (password && await verifyPasswordAsync(password, true)) {
        _exitFailedAttempts = 0;
        return true;
      }
    } catch (e) {}
    if (password) {
      _exitFailedAttempts++;
      if (_exitFailedAttempts >= EXIT_MAX_ATTEMPTS) {
        _exitLockoutUntil = Date.now() + EXIT_LOCKOUT_MS;
        dialog.showErrorBox('Access Denied', `Invalid password. Too many attempts — locked for 60 seconds.`);
      } else {
        dialog.showErrorBox('Access Denied', `Invalid password. ${EXIT_MAX_ATTEMPTS - _exitFailedAttempts} attempts remaining.`);
      }
    }
    return false;
  } catch (err) {
    return false;
  }
}

/**
 * Setup window close prevention
 */
function setupCloseProtection(window) {
  if (!SECURITY_CONFIG.PREVENT_CLOSE) return;
  
  // Prevent window close
  window.on('close', async (event) => {
    event.preventDefault();
    
    const allowed = await showExitPasswordDialog(window);
    if (allowed) {
      window.destroy();
      app.quit();
    } else {
      // Just minimize to tray instead
      if (SECURITY_CONFIG.ALLOW_MINIMIZE) {
        window.hide();
      }
    }
  });
  
  // Prevent minimize if not allowed
  if (!SECURITY_CONFIG.ALLOW_MINIMIZE) {
    window.on('minimize', (event) => {
      event.preventDefault();
    });
  }
  
  // Hide instead of minimize
  if (SECURITY_CONFIG.ALLOW_HIDE) {
    window.on('minimize', (event) => {
      event.preventDefault();
      window.hide();
    });
  }
}

/**
 * Setup stealth mode (completely hidden operation)
 */
function setupStealthMode(mainWindow) {
  if (!SECURITY_CONFIG.STEALTH_MODE) return;
  
  console.log('🕵️ Stealth mode enabled - running completely hidden');
  
  // Hide main window completely
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.hide();
    if (mainWindow.setSkipTaskbar) {
      mainWindow.setSkipTaskbar(true);
    }
  }
  
  // Register global shortcut for admin access
  if (SECURITY_CONFIG.STEALTH_UNLOCK_SHORTCUT) {
    try {
      const registered = globalShortcut.register(SECURITY_CONFIG.STEALTH_UNLOCK_SHORTCUT, async () => {
        console.log('🔓 Stealth unlock shortcut triggered');
        
        // Show password dialog
        const password = await showExitPasswordDialog(null);
        if (password) {
          const isValid = await verifyPasswordAsync(password, false);
          if (isValid) {
            console.log('✅ Admin authenticated - showing interface');
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.show();
              mainWindow.focus();
            }
          } else {
            dialog.showErrorBox('Access Denied', 'Invalid password');
          }
        }
      });
      
      if (registered) {
        console.log(`✅ Stealth unlock shortcut registered: ${SECURITY_CONFIG.STEALTH_UNLOCK_SHORTCUT}`);
      } else {
        console.warn('⚠️ Failed to register stealth unlock shortcut');
      }
    } catch (err) {
      console.error('Failed to setup stealth mode shortcut:', err.message);
    }
  }
  
  // Show notification if required (for legal compliance)
  if (SECURITY_CONFIG.STEALTH_SHOW_NOTIFICATION) {
    const { Notification } = require('electron');
    if (Notification.isSupported()) {
      const notification = new Notification({
        title: 'LabMonitor Active',
        body: 'This device is being monitored for educational purposes.',
        silent: true,
        timeoutType: 'never'
      });
      notification.show();
    }
  }
}

/**
 * Send a tamper alert to backend (best-effort)
 */
async function sendTamperAlert(backendUrl, payload) {
  if (!backendUrl) return false;
  try {
    const url = backendUrl.replace(/\/$/, '') + '/api/devices/tamper';
    await axios.post(url, payload, { timeout: 5000 });
    console.log('✅ Tamper alert sent to backend');
    return true;
  } catch (e) {
    console.warn('⚠️ Failed to send tamper alert:', e && e.message ? e.message : String(e));
    return false;
  }
}

/**
 * Runtime attestation: periodically verify integrity and signature and report
 */
function startRuntimeAttestation(options = {}) {
  const backendUrl = options.backendUrl || null;
  const intervalMs = options.intervalMs || 60 * 1000; // default 60s

  async function checkOnce() {
    try {
      const okFiles = checkFileIntegrity();
      const okSig = verifyCodeSignature();
      if (!okFiles || !okSig) {
        console.error('❌ Runtime attestation failed (integrity or signature)');
        const payload = {
          timestamp: new Date().toISOString(),
          integrity: !!okFiles,
          signature: !!okSig,
          platform: process.platform,
          pid: process.pid
        };
        await sendTamperAlert(backendUrl, payload);
        // Try to self-heal: attempt to restart (watchdog may handle it)
        try { app.relaunch(); app.exit(1); } catch (e) {}
      }
    } catch (e) {
      console.error('Runtime attestation error:', e && e.message ? e.message : String(e));
    }
  }

  // Run immediately and then periodically
  checkOnce();
  const timer = setInterval(checkOnce, intervalMs);
  return () => clearInterval(timer);
}

// NOTE: setupStealthMode is defined once above (line ~447). Duplicate removed.
/**
 * Setup auto-start on boot (lightweight version).
 * The comprehensive auto-start (registry Run keys, scheduled tasks, XDG, plist)
 * is handled by enableSystemAutoStart() in main.js which is called separately.
 * This only sets the Electron login item as a baseline fallback.
 */
function setupAutoStart() {
  if (!SECURITY_CONFIG.AUTO_START) return;
  
  const path = require('path');
  
  const appName = 'LabMonitor Agent';
  // Use process.execPath for the executable path (more reliable across platforms)
  const exePath = process.execPath;

  try {
    app.setLoginItemSettings({
      openAtLogin: true,
      openAsHidden: !!SECURITY_CONFIG.START_HIDDEN,
      path: exePath,
      args: ['--hidden', '--autostart']
    });
    console.log('✅ Auto-start enabled for:', appName);
  } catch (err) {
    console.warn('⚠️ Failed to set auto-start:', err && err.message ? err.message : String(err));
  }
}

/**
 * Setup Task Manager blocking (Windows)
 * Also restores Task Manager on startup to recover from previous force-kills.
 */
function setupTaskManagerBlock() {
  if (process.platform !== 'win32') return;
  
  const { exec } = require('child_process');
  
  if (!SECURITY_CONFIG.PREVENT_TASK_MANAGER) {
    // If disabled, ensure Task Manager is re-enabled (cleanup from previous config)
    const restoreCmd = 'reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System" /v DisableTaskMgr /t REG_DWORD /d 0 /f';
    exec(restoreCmd, () => {}); // Best-effort
    return;
  }
  
  function applyTaskManagerBlock() {
    // Disable Task Manager via registry (requires admin)
    const blockCommand = 'reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System" /v DisableTaskMgr /t REG_DWORD /d 1 /f';
    exec(blockCommand, (error) => {
      if (error) {
        console.warn('⚠️ Could not block Task Manager (needs admin):', error.message);
      }
    });
    // Also block via HKLM for all users (requires admin)
    exec('reg add "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System" /v DisableTaskMgr /t REG_DWORD /d 1 /f', () => {});
  }
  
  // Apply immediately
  applyTaskManagerBlock();
  console.log('✅ Task Manager blocked');
  
  // Re-apply every 30 seconds in case students re-enable via registry
  const _tmBlockInterval = setInterval(applyTaskManagerBlock, 30000);
  
  // Re-enable on app quit (may not fire on force-kill — startup cleanup handles that)
  app.on('will-quit', () => {
    clearInterval(_tmBlockInterval);
    exec('reg add "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System" /v DisableTaskMgr /t REG_DWORD /d 0 /f');
    exec('reg add "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System" /v DisableTaskMgr /t REG_DWORD /d 0 /f');
  });
}

/**
 * Setup Force Quit prevention (macOS)
 */
function setupForceQuitPrevention() {
  if (!SECURITY_CONFIG.PREVENT_FORCE_QUIT) return;
  if (process.platform !== 'darwin') return;
  
  // Prevent Cmd+Q
  globalShortcut.register('Command+Q', () => {
    dialog.showErrorBox('Cannot Quit', 'This application is protected and cannot be quit.');
    return false;
  });
  
  globalShortcut.register('Command+W', () => {
    return false; // Block Command+W
  });

  // Ensure shortcuts are unregistered on quit to avoid capturing system-wide shortcuts
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });
  
  console.log('✅ Force quit prevention enabled (macOS)');
}

/**
 * Setup Watchdog process
 * Monitors if agent is running and restarts if needed
 */
function setupWatchdog() {
  if (!SECURITY_CONFIG.WATCHDOG_ENABLED) return;
  
  const { spawn } = require('child_process');
  const path = require('path');
  
  // Create watchdog script
  const watchdogScript = `
const { spawn } = require('child_process');
const path = require('path');

const agentPath = ${JSON.stringify(process.execPath)};
const checkInterval = ${SECURITY_CONFIG.WATCHDOG_INTERVAL};

let agentProcess = null;

function startAgent() {
  if (agentProcess) return;
  
  console.log('[Watchdog] Starting agent...');
  agentProcess = spawn(agentPath, ['--hidden', '--watchdog-child'], {
    detached: true,
    stdio: 'ignore'
  });
  
  agentProcess.unref();
  
  agentProcess.on('exit', (code) => {
    console.log('[Watchdog] Agent exited with code:', code);
    agentProcess = null;
    
    // Restart after delay
    setTimeout(startAgent, 2000);
  });
}

function checkAgent() {
  if (!agentProcess) {
    startAgent();
  }
}

// Start monitoring
console.log('[Watchdog] Monitoring agent process...');
setInterval(checkAgent, checkInterval);
startAgent();
`;
  
  // Save watchdog script
  const watchdogPath = path.join(app.getPath('userData'), 'watchdog.js');
  require('fs').writeFileSync(watchdogPath, watchdogScript);
  
  // Start watchdog in background.
  // In a packaged Electron app, process.execPath is the Electron binary, not
  // a Node.js binary. To run the watchdog as a plain Node script we must
  // locate the system Node binary, or – more reliably – have the packaged
  // main process itself act as the watchdog (in-process monitoring).
  // Fallback: try `node` on PATH, else use in-process setInterval.
  const { execFileSync } = require('child_process');
  let nodeBin = null;
  try {
    nodeBin = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['node'], { encoding: 'utf8' }).trim().split('\n')[0];
  } catch (e) { /* node not on PATH */ }

  if (nodeBin) {
    const watchdog = spawn(nodeBin, [watchdogPath], {
      detached: true,
      stdio: 'ignore'
    });
    watchdog.unref();
    console.log('✅ Watchdog process started (external node)');
  } else {
    // Fallback: in-process watchdog (less resilient but works without system Node)
    console.log('⚠️  Node not found on PATH — using in-process watchdog');
    // In-process watchdog just ensures mainWindow stays alive
    setInterval(() => {
      try {
        const { BrowserWindow } = require('electron');
        const wins = BrowserWindow.getAllWindows();
        if (wins.length === 0) {
          console.log('[Watchdog] No windows — quitting is blocked by close protection');
        }
      } catch (e) {}
    }, SECURITY_CONFIG.WATCHDOG_INTERVAL);
    console.log('✅ In-process watchdog active');
  }
}

/**
 * Setup system tray
 */
/**
 * Setup system tray
 */
function setupSystemTray(window) {
  if (!SECURITY_CONFIG.SHOW_TRAY_ICON) return;
  
  const path = require('path');
  
  // Create tray icon
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  let trayIcon;
  
  try {
    trayIcon = nativeImage.createFromPath(iconPath);
  } catch {
    // Use default icon if custom not found
    trayIcon = nativeImage.createEmpty();
  }
  
  const tray = new Tray(trayIcon);
  
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show Agent',
      click: () => {
        window.show();
        window.focus();
      }
    },
    {
      label: 'Hide Agent',
      click: () => {
        window.hide();
      }
    },
    { type: 'separator' },
    {
      label: 'Status',
      enabled: false
    },
    {
      label: '🟢 Connected',
      enabled: false
    },
    { type: 'separator' },
    {
      label: 'Exit (Protected)',
      click: async () => {
        const allowed = await showExitPasswordDialog(window);
        if (allowed) {
          app.quit();
        }
      }
    }
  ]);
  
  tray.setToolTip('LabMonitor Agent - Protected');
  tray.setContextMenu(contextMenu);
  
  // Show/hide on double click
  tray.on('double-click', () => {
    if (window.isVisible()) {
      window.hide();
    } else {
      window.show();
      window.focus();
    }
  });
  
  console.log('✅ System tray configured');
  
  return tray;
}

/**
 * Block system management tools that students could use to stop/kill the agent.
 * Uses IFEO (Image File Execution Options) to redirect dangerous executables to
 * a harmless stub, preventing students from using them to terminate the agent.
 * Only active when PREVENT_TASK_MANAGER is enabled.
 * WARNING: This is aggressive — only use in locked-down lab environments.
 */
let _systemToolsBlockInterval = null;
function blockSystemManagementTools() {
  if (process.platform !== 'win32') return;
  if (!SECURITY_CONFIG.PREVENT_TASK_MANAGER) return;
  
  const { exec } = require('child_process');
  
  // Tools that students commonly use to kill processes or stop services
  const toolsToBlock = [
    // services.msc — can be used to stop the LabMonitor service
    { name: 'mmc.exe', desc: 'Management Console (services.msc)' },
    // taskkill.exe — command-line process killer
    { name: 'taskkill.exe', desc: 'Task Kill command' },
    // wmic.exe — can terminate processes
    { name: 'wmic.exe', desc: 'WMI Command Line (process kill)' },
  ];
  
  function applyToolBlocks() {
    for (const tool of toolsToBlock) {
      // Use IFEO to redirect the executable to a harmless command
      // This prevents execution without deleting the original file
      const regCmd = `reg add "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\${tool.name}" /v Debugger /t REG_SZ /d "systray.exe" /f`;
      exec(regCmd, () => {}); // best-effort, requires admin
    }
  }
  
  // Apply immediately
  applyToolBlocks();
  console.log('✅ System management tools blocked (IFEO): ' + toolsToBlock.map(t => t.name).join(', '));
  
  // Re-apply periodically in case a student removes the blocks via regedit
  _systemToolsBlockInterval = setInterval(applyToolBlocks, 60000);
  
  // Clean up on quit — restore access to system tools
  app.on('will-quit', () => {
    if (_systemToolsBlockInterval) clearInterval(_systemToolsBlockInterval);
    for (const tool of toolsToBlock) {
      exec(`reg delete "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\${tool.name}" /v Debugger /f`, () => {});
    }
    console.log('✅ System management tools unblocked on exit');
  });
}

/**
 * Initialize all security features
 */
function initializeSecurity(mainWindow, options = {}) {
  console.log('🔒 Initializing security features...');
  
  const backendUrl = options.backendUrl || null;
  
  // 1. Setup close protection
  setupCloseProtection(mainWindow);
  
  // 2. Setup auto-start
  setupAutoStart();
  
  // 3. Setup Task Manager block (Windows)
  setupTaskManagerBlock();
  
  // 3b. Block system management tools (services.msc, taskkill, etc.)
  blockSystemManagementTools();
  
  // 4. Setup Force Quit prevention (macOS)
  setupForceQuitPrevention();
  
  // 5. Setup Watchdog
  setupWatchdog();
  
  // 6. Setup system tray
  const tray = setupSystemTray(mainWindow);
  
  // 7. Start hidden if configured
  if (SECURITY_CONFIG.START_HIDDEN && process.argv.includes('--autostart')) {
    mainWindow.hide();
  }
  
  // 8. Start minimized if configured
  if (SECURITY_CONFIG.START_MINIMIZED && !SECURITY_CONFIG.START_HIDDEN) {
    mainWindow.minimize();
  }
  
  // 9. Setup stealth mode if enabled
  if (SECURITY_CONFIG.STEALTH_MODE) {
    setupStealthMode(mainWindow);
  }
  
  // 10. Block dangerous keyboard shortcuts
  if (SECURITY_CONFIG.BLOCK_DANGEROUS_SHORTCUTS) {
    setupDangerousShortcutBlocking(mainWindow);
  }
  
  // 11. Start runtime attestation
  if (SECURITY_CONFIG.RUNTIME_ATTESTATION_ENABLED) {
    startRuntimeAttestation({
      backendUrl: backendUrl,
      intervalMs: SECURITY_CONFIG.RUNTIME_ATTESTATION_INTERVAL
    });
  }
  
  console.log('✅ Security features initialized');
  console.log('   - Close protection:', SECURITY_CONFIG.PREVENT_CLOSE ? '✅' : '❌');
  console.log('   - Task Manager block:', SECURITY_CONFIG.PREVENT_TASK_MANAGER ? '✅' : '❌');
  console.log('   - Force Quit prevention:', SECURITY_CONFIG.PREVENT_FORCE_QUIT ? '✅' : '❌');
  console.log('   - Watchdog:', SECURITY_CONFIG.WATCHDOG_ENABLED ? '✅' : '❌');
  console.log('   - Auto-start:', SECURITY_CONFIG.AUTO_START ? '✅' : '❌');
  console.log('   - Stealth mode:', SECURITY_CONFIG.STEALTH_MODE ? '✅' : '❌');
  console.log('   - Code signature verification:', SECURITY_CONFIG.VERIFY_CODE_SIGNATURE ? '✅' : '❌');
  console.log('   - Runtime attestation:', SECURITY_CONFIG.RUNTIME_ATTESTATION_ENABLED ? '✅' : '❌');
  
  return { tray };
}

/**
 * Block dangerous keyboard shortcuts that could be used to close/escape the agent
 */
function setupDangerousShortcutBlocking(window) {
  if (!SECURITY_CONFIG.BLOCK_DANGEROUS_SHORTCUTS) return;
  
  console.log('🔐 Blocking dangerous keyboard shortcuts...');
  
  // Block shortcuts that could close the window
  const dangerousShortcuts = [
    'Alt+F4',           // Windows close
    'Command+Q',        // macOS quit
    'Command+W',        // macOS close window
    'Control+W',        // Close tab/window
    'Control+Shift+Escape', // Windows Task Manager hint
  ];
  
  dangerousShortcuts.forEach(shortcut => {
    try {
      const registered = globalShortcut.register(shortcut, () => {
        console.log(`🚫 Blocked shortcut: ${shortcut}`);
        return false;
      });
      if (registered) {
        console.log(`   ✅ Blocked: ${shortcut}`);
      }
    } catch (err) {
      // Some shortcuts may fail to register (already registered by system)
    }
  });
  
  // Also block in-window keyboard events
  if (window && window.webContents) {
    window.webContents.on('before-input-event', (event, input) => {
      // Block Alt+F4
      if (input.alt && input.key === 'F4') {
        event.preventDefault();
        console.log('🚫 Blocked Alt+F4 in window');
      }
      // Block Ctrl+Shift+Esc (Task Manager)
      if (input.control && input.shift && input.key.toLowerCase() === 'escape') {
        event.preventDefault();
        console.log('🚫 Blocked Ctrl+Shift+Esc in window');
      }
    });
  }
  
  console.log('✅ Dangerous shortcuts blocked');
}

/**
 * Perform file integrity check
 */


/**
 * Verify code signature (production only)
 */
function verifyCodeSignature() {
  if (!SECURITY_CONFIG.VERIFY_CODE_SIGNATURE) {
    console.log('⚠️ Code signature verification is disabled (LABMONITOR_SKIP_SIGNATURE_ENFORCEMENT or config)');
    return true;
  }
  const { spawnSync } = require('child_process');
  const path = require('path');
  try {
    const exePath = process.execPath;
    if (process.platform === 'darwin') {
      // Use codesign -v to validate the signature
      const res = spawnSync('codesign', ['-v', '--deep', exePath]);
      if (res.status === 0) {
        console.log('✅ macOS code signature valid');
        return true;
      }
      console.error('❌ macOS codesign verification failed:', res.stderr && res.stderr.toString());
      return false;
    } else if (process.platform === 'win32') {
      // Use PowerShell Get-AuthenticodeSignature to check Authenticode
      try {
        const ps = spawnSync('powershell', ['-NoProfile', '-Command', `Get-AuthenticodeSignature -FilePath '${exePath}' | Select-Object -ExpandProperty Status`], { shell: true });
        const out = (ps.stdout || '').toString().trim();
        if (/Valid/i.test(out)) {
          console.log('✅ Windows Authenticode signature valid');
          return true;
        }
        console.error('❌ Windows Authenticode signature invalid:', out || (ps.stderr||'').toString());
        return false;
      } catch (e) {
        console.error('❌ Error checking Windows signature:', e && e.message ? e.message : String(e));
        return false;
      }
    } else {
      // Linux: not all distributions use a standard signature mechanism for binaries
      // If running as AppImage you may integrate AppImage signature verification here.
      console.warn('⚠️ Code signature verification not implemented for Linux; skipping by default');
      return true;
    }
  } catch (e) {
    console.error('❌ verifyCodeSignature error:', e && e.message ? e.message : String(e));
    return false;
  }
}

/**
 * Perform file integrity check
 */
/**
 * Perform file integrity check (enhanced)
 * - verifies presence and permissions of critical files
 * - optionally verifies app.asar sha256 against a trusted value
 */
function checkFileIntegrity() {
  if (!SECURITY_CONFIG.ENABLE_INTEGRITY_CHECK) return true;

  const fs = require('fs');
  const path = require('path');
  const crypto = require('crypto');

  try {
    // Check if critical files exist and haven't been tampered
    const criticalFiles = [
      path.join(__dirname, 'main.js'),
      path.join(__dirname, 'security.js'),
      path.join(__dirname, 'package.json')
    ];

    for (const file of criticalFiles) {
      if (!fs.existsSync(file)) {
        console.error(`❌ Critical file missing: ${file}`);
        return false;
      }

      // Check file permissions (should not be world-writable)
      const stats = fs.statSync(file);
      if (process.platform !== 'win32') {
        const mode = stats.mode & parseInt('777', 8);
        if ((mode & parseInt('002', 8)) !== 0) {
          console.warn(`⚠️ File is world-writable: ${file}`);
        }
      }
    }

    // ASAR integrity check: if an expected hash is provided, validate it
    try {
      const resourcesPath = (process && process.resourcesPath) ? process.resourcesPath : path.join(__dirname, '..');
      const asarPath = path.join(resourcesPath, 'app.asar');
      let expectedHash = null;

      // Check system-provided expected hash (installer may write it)
      try {
        if (process.platform === 'win32') {
          const progDataPath = path.join(process.env.ProgramData || 'C:\\ProgramData', 'LabMonitor', 'asar.sha256');
          if (fs.existsSync(progDataPath)) expectedHash = fs.readFileSync(progDataPath, 'utf8').trim();
        } else {
          const sysPath = '/etc/labmonitor/asar.sha256';
          if (fs.existsSync(sysPath)) expectedHash = fs.readFileSync(sysPath, 'utf8').trim();
        }
      } catch (e) {}

      // Check bundled hash (written by afterPack build hook)
      if (!expectedHash) {
        try {
          const bundledPath = path.join(resourcesPath, 'asar.sha256');
          if (fs.existsSync(bundledPath)) expectedHash = fs.readFileSync(bundledPath, 'utf8').trim();
        } catch (e) {}
      }

      // Fallback to SECURITY_CONFIG.ASAR_HASH if set
      if (!expectedHash && SECURITY_CONFIG.ASAR_HASH) expectedHash = SECURITY_CONFIG.ASAR_HASH;

      if (expectedHash) {
        if (!fs.existsSync(asarPath)) {
          console.error('❌ app.asar missing for integrity check:', asarPath);
          return false;
        }
        const asarBuf = fs.readFileSync(asarPath);
        const actual = crypto.createHash('sha256').update(asarBuf).digest('hex');
        if (actual !== expectedHash) {
          console.error('❌ ASAR integrity mismatch. Expected:', expectedHash, 'Actual:', actual);
          return false;
        }
        console.log('✅ ASAR integrity verified');
      } else {
        console.log('ℹ️ No ASAR expected hash provided; skipping ASAR integrity check');
      }
    } catch (e) {
      console.warn('⚠️ ASAR integrity check failed:', e && e.message ? e.message : String(e));
    }

    console.log('✅ File integrity check passed');
    return true;
  } catch (err) {
    console.error('File integrity check failed:', err.message);
    return false;
  }
}

/**
 * Check if running as administrator
 */
function isAdmin() {
  if (process.platform === 'win32') {
    try {
      const { execSync } = require('child_process');
      execSync('net session', { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  } else if (process.platform === 'darwin' || process.platform === 'linux') {
    return process.getuid && process.getuid() === 0;
  }
  return false;
}

/**
 * Request administrator privileges
 */
function requestAdminPrivileges() {
  if (isAdmin()) return true;
  
  const { dialog } = require('electron');
  
  dialog.showMessageBox({
    type: 'warning',
    title: 'Administrator Required',
    message: 'LabMonitor Agent requires administrator privileges',
    detail: 'Some security features need elevated permissions. Please run as administrator.',
    buttons: ['Exit', 'Continue Anyway'],
    defaultId: 0
  }).then((result) => {
    if (result.response === 0) {
      app.quit();
    }
  });
  
  return false;
}

module.exports = {
  SECURITY_CONFIG,
  hashPassword,
  verifyPassword,
  verifyPasswordAsync,
  getPasswordFromKeychain,
  setPasswordToKeychain,
  initializeSecurity,
  setupCloseProtection,
  setupAutoStart,
  setupStealthMode,
  setupTaskManagerBlock,
  setupForceQuitPrevention,
  setupWatchdog,
  setupSystemTray,
  setupDangerousShortcutBlocking,
  blockSystemManagementTools,
  showExitPasswordDialog,
  checkFileIntegrity,
  verifyCodeSignature,
  startRuntimeAttestation,
  sendTamperAlert,
  isAdmin,
  requestAdminPrivileges
};
