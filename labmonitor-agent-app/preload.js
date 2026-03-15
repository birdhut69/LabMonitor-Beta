const { contextBridge, ipcRenderer } = require('electron');

// Note: socket.io-client and mediasoup-client cannot be loaded in sandboxed preload
// They will be provided via IPC from main process or loaded directly in renderer if needed

// ============================================================================
// SECURITY: IPC Whitelist & Input Sanitization
// ============================================================================

const IPC_WHITELIST = new Set([
  'get-device-id', 'get-backend-url', 'get-device-info', 'get-device-status',
  'get-app-version', 'get-is-service-installed', 'set-backend-url', 'test-connection',
  'get-require-password-on-open', 'set-require-password-on-open', 'set-autostart',
  'get-autostart', 'terminate-agent', 'install-service', 'uninstall-service', 'restart-agent',
  'check-updates', 'open-logs', 'start-python-agent', 'stop-python-agent',
  'get-python-agent-status', 'get-logs', 'read-log', 'get-allow-insecure-tls',
  'set-allow-insecure-tls', 'get-log-level', 'set-log-level', 'enroll-device',
  'verifyAuth', 'logout-admin', 'is-admin-authenticated', 'start-screen-viewing',
  'stop-screen-viewing', 'start-signaling-proxy', 'stop-signaling-proxy',
  'agent:command-result',
  'agent:command',
  'cancel-shutdown', 'uninstall-agent', 'save-setup-config', 'is-setup-completed',
  // Exam mode status notifications
  'exam-mode-status',
  // Practical session IPC channels
  'practical-file-accept', 'practical-file-reject', 'practical-choose-file',
  // Admin authentication and protected operations
  'set-admin-password', 'verify-admin-password', 'change-admin-password',
  'authorized-quit', 'has-admin-password', 'remote-stop', 'get-login-context',
  // MCQ test channels
  'mcq-submit-test', 'mcq-get-test', 'mcq-submit-answer',
  'mcq-start-session', 'mcq-update-student-info', 'mcq-get-review',
  // Emergency PIN
  'verify-emergency-pin', 'request-pin-dialog',
  // Installer folder
  'open-installer-folder'
]);

const rateLimiters = new Map();

// Maximum string length for sanitization
// Increased for broadcast screen-data which contains large base64 images
const MAX_STRING_LENGTH = 2000000; // 2MB for large screen captures

function sanitizeString(input) {
  if (typeof input !== 'string') return input;
  return input
    .replace(/[<>"'&]/g, match => {
      const map = { '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;', '&': '&amp;' };
      return map[match];
    })
    .substring(0, MAX_STRING_LENGTH);
}

function sanitizeURL(url) {
  if (typeof url !== 'string') return '';
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) throw new Error('Invalid protocol');
    return parsed.href;
  } catch { return ''; }
}

function sanitizeObject(obj, depth = 0) {
  if (depth > 10 || obj === null || typeof obj !== 'object') return obj;
  const sanitized = Array.isArray(obj) ? [] : {};
  for (const key in obj) {
    if (obj.hasOwnProperty(key)) {
      const value = obj[key];
      if (typeof value === 'string') sanitized[key] = sanitizeString(value);
      else if (typeof value === 'object') sanitized[key] = sanitizeObject(value, depth + 1);
      else sanitized[key] = value;
    }
  }
  return sanitized;
}

function checkRateLimit(channel, maxCalls = 100, windowMs = 60000) {
  const now = Date.now();
  if (!rateLimiters.has(channel)) {
    rateLimiters.set(channel, { count: 1, resetAt: now + windowMs });
    return true;
  }
  const limiter = rateLimiters.get(channel);
  if (now > limiter.resetAt) {
    limiter.count = 1;
    limiter.resetAt = now + windowMs;
    return true;
  }
  if (limiter.count >= maxCalls) {
    console.warn(`Rate limit exceeded: ${channel}`);
    return false;
  }
  limiter.count++;
  return true;
}

function secureInvoke(channel, ...args) {
  if (!IPC_WHITELIST.has(channel)) {
    console.error(`Unauthorized IPC blocked: ${channel}`);
    return Promise.reject(new Error('Unauthorized IPC channel'));
  }
  if (!checkRateLimit(channel)) {
    return Promise.reject(new Error('Rate limit exceeded'));
  }
  const sanitizedArgs = args.map(arg => {
    if (typeof arg === 'string' && /^https?:\/\//.test(arg)) return sanitizeURL(arg);
    else if (typeof arg === 'object') return sanitizeObject(arg);
    else if (typeof arg === 'string') return sanitizeString(arg);
    return arg;
  });
  return ipcRenderer.invoke(channel, ...sanitizedArgs);
}

function secureOn(channel, callback) {
  if (typeof callback !== 'function') throw new Error('Callback must be a function');
  const wrapper = (event, data) => {
    const sanitized = typeof data === 'object' ? sanitizeObject(data) : data;
    callback(sanitized);
  };
  ipcRenderer.on(channel, wrapper);
  // Return a cleanup function so callers can unsubscribe
  return () => ipcRenderer.removeListener(channel, wrapper);
}

function secureSend(channel, data) {
  const sanitized = typeof data === 'object' ? sanitizeObject(data) : data;
  return ipcRenderer.send(channel, sanitized);
}

// Expose protected methods to renderer process
contextBridge.exposeInMainWorld('electronAPI', {
  // Device Info (secured with whitelist & sanitization)
  getDeviceId: () => secureInvoke('get-device-id'),
  getBackendUrl: () => secureInvoke('get-backend-url'),
  getDeviceInfo: () => secureInvoke('get-device-info'),
  getDeviceStatus: () => secureInvoke('get-device-status'),
  getAppVersion: () => secureInvoke('get-app-version'),
  getIsServiceInstalled: () => secureInvoke('get-is-service-installed'),
  
  // Configuration (secured)
  setBackendUrl: (url, options) => secureInvoke('set-backend-url', url, options),
  testConnection: (url) => secureInvoke('test-connection', url),
  getRequirePasswordOnOpen: () => secureInvoke('get-require-password-on-open'),
  setRequirePasswordOnOpen: (value) => secureInvoke('set-require-password-on-open', value),
  setAutostart: (value) => secureInvoke('set-autostart', value),
  getAutostart: () => secureInvoke('get-autostart'),
  // Stop the agent — requires admin authorization. Prefer calling `authorizedQuit` with a password.
  // If an admin session is already active this will succeed; otherwise pass a password string.
  terminateAgent: async (password) => {
    const auth = await ipcRenderer.invoke('is-admin-authenticated');
    if (!auth || !auth.authenticated) {
      if (!password) throw new Error('Admin authentication required');
    }
    return secureInvoke('terminate-agent', password);
  },
  // Service Management
  installService: () => secureInvoke('install-service'),
  uninstallService: () => secureInvoke('uninstall-service'),
  restartAgent: () => secureInvoke('restart-agent'),
  checkUpdates: () => secureInvoke('check-updates'),
  openLogs: () => secureInvoke('open-logs'),
  
  // Python Agent Control
  startPythonAgent: () => secureInvoke('start-python-agent'),
  stopPythonAgent: () => secureInvoke('stop-python-agent'),
  getPythonAgentStatus: () => secureInvoke('get-python-agent-status'),
  
  // Log Management
  // Log Management (readLog removed from renderer surface to avoid arbitrary path reads)
  getLogs: () => secureInvoke('get-logs'),
  // TLS & logging preferences
  getAllowInsecureTLS: () => secureInvoke('get-allow-insecure-tls'),
  setAllowInsecureTLS: (value) => secureInvoke('set-allow-insecure-tls', value),
  getLogLevel: () => secureInvoke('get-log-level'),
  setLogLevel: (level) => secureInvoke('set-log-level', level),
  
  // Events (secured with sanitization)
  // Events (secured with sanitization) - subscribe returns an unsubscribe function
  onStatusUpdate: (callback) => {
    const listener = (event, data) => callback(data);
    ipcRenderer.on('status-update', listener);
    return () => { try { ipcRenderer.removeListener('status-update', listener); } catch (e){} };
  },
  onAgentUnauthorized: (callback) => secureOn('agent-unauthorized', callback),
  onAgentCommand: (callback) => {
    // Wrap handler with schema validation to avoid malicious payloads
    return secureOn('agent:command', (data) => {
      try {
        if (!data || typeof data !== 'object') return console.warn('Rejected agent:command: invalid payload');
        const idOk = data.id && (typeof data.id === 'string' || typeof data.id === 'number');
        const cmdOk = data.command && typeof data.command === 'string';
        if (!idOk || !cmdOk) return console.warn('Rejected agent:command: missing fields');
        callback(data);
      } catch (e) { console.warn('agent:command handler error:', e); }
    });
  },
  onShowSettings: (callback) => secureOn('show-settings', callback),
  onStartBroadcast: (callback) => secureOn('start-broadcast', callback),
  onBroadcastAvailable: (callback) => secureOn('broadcast-available', callback),
  onBroadcastProxyMessage: (callback) => secureOn('broadcast-proxy-message', callback),
  onBroadcastProxyBinary: (callback) => {
    // Deliver binary frames raw to renderer without sanitization for performance
    // Normalize several possible serialized forms to a Uint8Array so renderer
    // receives a consistent binary shape across platforms and Electron versions.
    const listener = (event, data) => {
      try {
        if (!data) return;
        let normalized = null;

        // Direct ArrayBuffer / TypedArray
        if (data instanceof ArrayBuffer) normalized = new Uint8Array(data);
        else if (ArrayBuffer.isView && ArrayBuffer.isView(data)) normalized = new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength || data.length);
        else if (typeof Uint8Array !== 'undefined' && data instanceof Uint8Array) normalized = data;

        // Node Buffer (when available in preload) - Buffer.isBuffer may not exist in sandboxed preload
        else if (typeof Buffer !== 'undefined' && Buffer.isBuffer && Buffer.isBuffer(data)) normalized = new Uint8Array(data);

        // Some serializers convert Buffer to { type: 'Buffer', data: [..] }
        else if (data && typeof data === 'object' && Array.isArray(data.data)) normalized = new Uint8Array(data.data);

        // Fallback: try to treat it as array-like
        else if (data && typeof data.length === 'number') normalized = new Uint8Array(data);

        if (!normalized) return;
        try { callback(normalized); } catch (e) { console.warn('onBroadcastProxyBinary handler error:', e); }
      } catch (e) {
        console.warn('onBroadcastProxyBinary listener exception:', e);
      }
    };
    ipcRenderer.on('broadcast-proxy-binary', listener);
    return () => { try { ipcRenderer.removeListener('broadcast-proxy-binary', listener); } catch (e) {} };
  }, // Fast binary path
  onBroadcastProxyClosed: (callback) => secureOn('broadcast-proxy-closed', callback),
  onBroadcastProxyOpen: (callback) => secureOn('broadcast-proxy-open', callback),
  // Notify main process (secured)
  notifySfuStatus: (info) => secureSend('sfu-status', info),
  notifyFirstFrame: (info) => secureSend('first-frame', info),
  notifyRendererReady: (info) => secureSend('renderer-ready', info),
  notifyBroadcastRendererReady: () => secureSend('broadcast-renderer-ready', { ts: Date.now() }),
  // Renderer can listen for a forced proxy fallback instruction from main
  // Renderer can listen for a forced proxy fallback instruction from main (use secureOn)
  onForceProxy: (callback) => secureOn('force-proxy', callback),
  onProbeSfu: (callback) => secureOn('probe-sfu', callback),
  onShowInputOverlay: (callback) => secureOn('show-input-overlay', callback),
  onHideInputOverlay: (callback) => secureOn('hide-input-overlay', callback),
  
  // Emergency PIN for teacher exit (sanitize pin — only allow digits, max 20 chars)
  verifyEmergencyPin: (pin) => {
    const sanitized = typeof pin === 'string' ? pin.replace(/[^0-9]/g, '').substring(0, 20) : '';
    return secureSend('verify-emergency-pin', sanitized);
  },
  onPinVerified: (callback) => secureOn('pin-verified', callback),
  onShowPinHint: (callback) => secureOn('show-pin-hint', callback),
  requestPinDialog: () => secureSend('request-pin-dialog', {}),
  // Receive capture FPS adjustments from main process (throttling)
  onSetCaptureFps: (callback) => {
    return secureOn('set-capture-fps', (payload) => {
      try {
        // Accept { fps: number|null, reason?: string, cpu?: number }
        if (payload == null) return callback({ fps: null });
        const fps = (typeof payload.fps === 'number') ? payload.fps : (payload.fps ? Number(payload.fps) : null);
        if (fps !== null && (Number.isNaN(fps) || fps < 0 || fps > 240)) return console.warn('Rejected set-capture-fps: invalid fps');
        const reason = payload.reason ? String(payload.reason).substring(0, 200) : undefined;
        const cpu = typeof payload.cpu === 'number' ? payload.cpu : (payload.cpu ? Number(payload.cpu) : undefined);
        callback({ fps, reason, cpu });
      } catch (e) { console.warn('set-capture-fps handler error:', e); }
    });
  },
  // Send a control/event message to the broadcast proxy (secured)
  // Send a control/event message to the broadcast proxy (secured)
  sendBroadcastProxy: (payload) => secureSend('broadcast-proxy-send', payload),
  // Notify main process that broadcast has ended (to close window)
  broadcastEnded: (data) => secureSend('broadcast-ended', data),
  // Signaling proxy controls (start/stop) and messaging
  // Signaling proxy controls (start/stop) and messaging
  startSignalingProxy: (sessionId) => secureInvoke('start-signaling-proxy', { sessionId }),
  stopSignalingProxy: () => secureInvoke('stop-signaling-proxy'),
  sendSignalingProxy: (payload) => secureSend('signaling-proxy-send', payload),
  onSignalingProxyMessage: (callback) => secureOn('signaling-proxy-message', callback),
  onSignalingProxyOpen: (callback) => secureOn('signaling-proxy-open', callback),
  onSignalingProxyClosed: (callback) => secureOn('signaling-proxy-closed', callback),
  onConnectionStatus: (callback) => secureOn('connection-status', callback),
  onUpdateAvailable: (callback) => secureOn('update-available', callback),
  onDownloadProgress: (callback) => secureOn('download-progress', callback),
  onUpdateDownloaded: (callback) => secureOn('update-downloaded', callback),
  onShowMessage: (callback) => secureOn('show-message', callback),
  onDisplayMessage: (callback) => secureOn('display-message', callback),
  onUserSessionResult: (callback) => secureOn('user-session-result', callback),
  onAssignmentUpdated: (callback) => secureOn('assignment-updated', callback),
  closeGlobalMessage: () => secureSend('close-global-message'),
  // Lock and shutdown overlays
  onShowShutdownCountdown: (callback) => secureOn('show-shutdown-countdown', callback),
  onShowLockdownOverlay: (callback) => secureOn('show-lockdown-overlay', callback),
  onShutdownCancelled: (callback) => secureOn('shutdown-cancelled', callback),
  onShowNotification: (callback) => secureOn('show-notification', callback),
  // Exam mode status (active/inactive) notifications from main process
  onExamModeStatus: (callback) => secureOn('exam-mode-status', callback),
  // Practical session: teacher distributes file → student popup
  onPracticalFileAvailable: (callback) => secureOn('practical-file-available', callback),
  acceptPracticalFile: (sessionId) => secureSend('practical-file-accept', sessionId),
  rejectPracticalFile: (sessionId) => secureSend('practical-file-reject', sessionId),
  // Practical session: prompt student to choose and submit a file
  onPracticalSubmitPrompt: (callback) => secureOn('practical-submit-prompt', callback),
  choosePracticalFile: (sessionId) => secureInvoke('practical-choose-file', sessionId),
  // Roll number submission from renderer modal
  submitRollNumber: (rollNumber) => secureSend('rollnumber-submitted', rollNumber),
  // Assign result callback (success/failure from main after roll number submission)
  onAssignResult: (callback) => secureOn('assign-result', callback),
  // Report command result back to main process (will be forwarded to server)
  reportCommandResult: (result) => secureSend('agent:command-result', result),
  cancelShutdown: () => secureInvoke('cancel-shutdown'),
  // Screen viewing controls (main process owns screenshot capture)
  startScreenViewing: (params) => secureInvoke('start-screen-viewing', params),
  stopScreenViewing: () => secureInvoke('stop-screen-viewing'),
  // Admin auth
  // Admin auth
  // verifyAuth is the current IPC channel used by renderer to verify admin password
  verifyAuth: (password) => secureInvoke('verifyAuth', password),
  // keep loginAdmin alias for backward compatibility
  loginAdmin: (password) => secureInvoke('verifyAuth', password),
  logoutAdmin: () => secureInvoke('logout-admin'),
  isAdminAuthenticated: () => secureInvoke('is-admin-authenticated'),
  // Get login context (exit auth or dashboard access)
  getLoginContext: () => secureInvoke('get-login-context'),
  // uninstallAgent is sensitive: require admin auth via requireAdminAction
  uninstallAgent: async () => {
    const auth = await secureInvoke('is-admin-authenticated');
    if (!auth || !auth.authenticated) throw new Error('Admin authentication required');
    return secureInvoke('uninstall-agent');
  },
  
  // Admin password management (for protected agent mode)
  // Admin password management (for protected agent mode) — actions require admin verification
  setAdminPassword: (password) => secureInvoke('set-admin-password', password),
  verifyAdminPassword: (password) => secureInvoke('verify-admin-password', password),
  changeAdminPassword: (currentPassword, newPassword) => secureInvoke('change-admin-password', { currentPassword, newPassword }),
  hasAdminPassword: () => secureInvoke('has-admin-password'),
  authorizedQuit: async (password) => {
    // require admin auth to perform authorized quit
    const auth = await secureInvoke('is-admin-authenticated');
    if (!auth || !auth.authenticated) throw new Error('Admin authentication required');
    return secureInvoke('authorized-quit', password);
  },
  
  // Remove listeners
  // Provide a safe removal API rather than exposing removeAllListeners directly.
  // This prevents renderer code from indiscriminately removing handlers or manipulating unexpected channels.
  // removeListener and removeAllListeners intentionally not exposed to renderer to prevent
  // renderer-controlled removal of unexpected handlers. Renderer can use the subscribe
  // functions which return unsubscribe callbacks.
  
  // Enrollment (secured)
  enrollDevice: (name) => secureInvoke('enroll-device', name),
  
  // Setup Wizard (secured)
  saveSetupConfig: (config) => secureInvoke('save-setup-config', config),
  isSetupCompleted: () => secureInvoke('is-setup-completed'),
  completeSetup: () => secureSend('complete-setup'),
  closeWindow: () => secureSend('close-window'),
  // Scan local network for a running backend (used by setup wizard)
  scanNetwork: () => secureInvoke('scan-network'),
  // Return currently stored config so setup wizard can pre-fill values
  getStoredConfig: () => secureInvoke('get-stored-config'),
  
  // MCQ Test (secured)
  onMCQTestInit: (callback) => secureOn('mcq-test-init', callback),
  onMCQViolation: (callback) => secureOn('mcq-violation', callback),
  mcqSubmitTest: (sessionId) => secureInvoke('mcq-submit-test', sessionId),
  mcqGetTest: (deviceId) => secureInvoke('mcq-get-test', deviceId),
  mcqSubmitAnswer: (data) => secureInvoke('mcq-submit-answer', data),
  mcqStartSession: (sessionId) => secureInvoke('mcq-start-session', sessionId),
  mcqUpdateStudentInfo: (data) => secureInvoke('mcq-update-student-info', data),
  mcqGetReview: (sessionId) => secureInvoke('mcq-get-review', sessionId)
});