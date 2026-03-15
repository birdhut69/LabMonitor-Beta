// Main renderer script

let deviceId = null;
let backendUrl = null;
let isServiceInstalled = false;
let isDeviceInfoUnlocked = false;
let isSettingsUnlocked = false;

// ── Performance: Throttle & batch DOM updates to prevent render lag ──
const _pendingStatus = {};
let _statusRafId = null;
const STATUS_THROTTLE_MS = 500; // max 2 updates/sec
let _lastStatusFlush = 0;

function _flushStatusToDOM() {
  _statusRafId = null;
  const s = _pendingStatus;
  if (s.cpu !== undefined) {
    const el = document.getElementById('cpu-value');
    if (el) el.textContent = s.cpu + '%';
  }
  if (s.memory !== undefined) {
    const el = document.getElementById('memory-value');
    if (el) el.textContent = s.memory + '%';
  }
  if (s.disk !== undefined) {
    const el = document.getElementById('disk-value');
    if (el) el.textContent = s.disk + '%';
  }
  if (s.processesCount !== undefined) {
    const el = document.getElementById('processes-value');
    if (el) el.textContent = s.processesCount;
  } else if (typeof s.processes === 'number') {
    const el = document.getElementById('processes-value');
    if (el) el.textContent = s.processes;
  }
  _lastStatusFlush = Date.now();
}

function queueStatusUpdate(status) {
  // Merge incoming status into pending buffer (latest wins)
  Object.assign(_pendingStatus, status);
  // Throttle: skip if we flushed recently
  const now = Date.now();
  if (now - _lastStatusFlush < STATUS_THROTTLE_MS) {
    // Schedule a deferred flush if not already pending
    if (!_statusRafId) {
      _statusRafId = requestAnimationFrame(_flushStatusToDOM);
    }
    return;
  }
  // Immediate flush via rAF for smooth rendering
  if (_statusRafId) cancelAnimationFrame(_statusRafId);
  _statusRafId = requestAnimationFrame(_flushStatusToDOM);
}

// Initialize
async function init() {
  try {
    // Load device info but don't display until unlocked
    deviceId = await window.electronAPI.getDeviceId();
    backendUrl = await window.electronAPI.getBackendUrl();
    const appVersion = await window.electronAPI.getAppVersion();
    isServiceInstalled = await window.electronAPI.getIsServiceInstalled();
    
    const deviceInfo = await window.electronAPI.getDeviceInfo();
    
    // Store device info for later reveal
    window._deviceInfo = {
      deviceId,
      hostname: deviceInfo.hostname || 'Unknown',
      platform: deviceInfo.platform || 'Unknown',
      backendUrl
    };
    
    // Don't reveal sensitive info until authenticated
    document.getElementById('device-id').textContent = '••••••••';
    document.getElementById('hostname').textContent = '••••••••';
    document.getElementById('platform').textContent = '••••••••';
    document.getElementById('backend-url-display').textContent = '••••••••';
    // Don't show backend URL until settings are unlocked
    document.getElementById('backend-url').value = '';
    document.getElementById('backend-url').type = 'password';
    
    // Update version display
    const versionEl = document.getElementById('app-version');
    if (versionEl) {
      versionEl.innerHTML = `<span>📦</span><span>Version: ${appVersion}</span>`;
    }
    
    // Setup unlock button for device info
    setupDeviceInfoLock();
    
    // Setup unlock button for settings
    setupSettingsLock();
    
    // Update service status
    updateServiceStatus();
    
    // Listen for status updates
    window.electronAPI.onStatusUpdate((status) => {
      updateStatus(status);
      updateConnectionStatus('online');
    });

    // Listen for agent unauthorized events from main process
    window.electronAPI.onAgentUnauthorized?.((payload) => {
      try {
        const reason = (payload && payload.reason) ? String(payload.reason) : 'Authorization revoked';
        showAdminMessage('Agent Unauthorized', `This device is no longer authorized. Agent services have been stopped.\n\nReason: ${reason}`);
        showAlert('Agent unauthorized — services stopped', 'error');
        updateConnectionStatus('offline');
      } catch (e) { console.warn('onAgentUnauthorized handler failed', e); }
    });
    
    // Listen for connection status updates
    window.electronAPI.onConnectionStatus?.((status) => {
      // Map service/user-agent statuses to UI statuses
      if (status === 'user-agent-connected') {
        updateConnectionStatus('online');
        showAlert('User agent connected', 'success');
      } else if (status === 'user-agent-disconnected') {
        updateConnectionStatus('offline');
        showAlert('User agent disconnected', 'error');
      } else {
        updateConnectionStatus(status);
      }
    });

    // Listen for the result of relayed or local user-session commands
    window.electronAPI.onDisplayMessage?.((payload) => {});
    window.electronAPI.removeAllListeners?.('user-session-result');
    window.electronAPI.onUserSessionResult = (callback) => {}; // keep API shape
    // Use ipc event listener exposed via preload: onShowMessage already exists, but we also add a specific listener if available
    if (window.electronAPI.onUserSessionResult) {
      window.electronAPI.onUserSessionResult((res) => {
        try {
          if (res.relayed) {
            showAlert(`Command sent to user agent: ${res.command}`, 'success');
          } else if (res.executedLocally) {
            showAlert(`Command executed locally: ${res.command}`, 'success');
          } else {
            showAlert(`Command ${res.command} failed: ${res.error || 'unknown'}`, 'error');
          }
        } catch (e) { /* ignore UI errors */ }
      });
    }
    
    // Listen for update events
    window.electronAPI.onUpdateAvailable?.((info) => {
      showAlert(`Update available: ${info.version}`, 'success');
    });

    // Listen for assignment updates (after roll number claim)
    window.electronAPI.onAssignmentUpdated?.((payload) => {
      try {
        const assignedTo = payload && payload.assignedTo;
        if (assignedTo) {
          showAlert(`Assigned to ${assignedTo}`, 'success');
          // Optionally show a persistent overlay to block controls briefly
          const overlayId = 'assignment-overlay';
          let overlay = document.getElementById(overlayId);
          if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = overlayId;
            overlay.style.position = 'fixed';
            overlay.style.left = 0;
            overlay.style.top = 0;
            overlay.style.right = 0;
            overlay.style.bottom = 0;
            overlay.style.background = 'rgba(0,0,0,0.45)';
            overlay.style.display = 'flex';
            overlay.style.alignItems = 'center';
            overlay.style.justifyContent = 'center';
            overlay.style.zIndex = 99999;
            overlay.style.color = '#fff';
            overlay.style.fontSize = '18px';
            overlay.textContent = `Assigned: ${assignedTo}`;
            document.body.appendChild(overlay);
            // Remove overlay after short acknowledgement
            setTimeout(() => { try { overlay.remove(); } catch (e) {} }, 3000);
          }
        }
      } catch (e) { console.warn('assignment update handler failed', e); }
    });
    
    window.electronAPI.onDownloadProgress?.((progress) => {
      showAlert(`Downloading update: ${Math.round(progress.percent)}%`, 'success');
    });
    
    window.electronAPI.onUpdateDownloaded?.((info) => {
      showAlert(`Update downloaded: ${info.version}. Restart to apply.`, 'success');
    });
    
    // Listen for admin messages
    window.electronAPI.onShowMessage?.((payload) => {
      try {
        const { message, title } = payload || {};
        showAdminMessage(title || 'Admin Message', message || '');
      } catch (err) {
        console.error('Error showing admin message:', err);
      }
    });
    
    // Listen for shutdown countdown
    window.electronAPI.onShowShutdownCountdown?.((data) => {
      showShutdownCountdown(data.delay, data.message, data.canCancel);
    });
    
    // Listen for lockdown overlay
    window.electronAPI.onShowLockdownOverlay?.((data) => {
      showLockdownOverlay(data.message, data.icon);
    });
    
    // Listen for shutdown cancelled
    window.electronAPI.onShutdownCancelled?.(() => {
      hideShutdownCountdown();
      showAlert('System shutdown has been cancelled', 'success');
    });
    
    // Listen for notifications
    window.electronAPI.onShowNotification?.((data) => {
      showAlert(data.message, data.type || 'info');
    });

    // Listen for exam mode status changes
    window.electronAPI.onExamModeStatus?.((data) => {
      if (data && data.active) {
        showExamModeBanner(data.examName || 'Exam');
      } else {
        hideExamModeBanner();
      }
    });

    // Listen for practical file distribution — show download popup to student
    window.electronAPI.onPracticalFileAvailable?.((data) => {
      showPracticalFilePopup(data);
    });

    // Listen for practical submission prompt — show file chooser popup to student
    window.electronAPI.onPracticalSubmitPrompt?.((data) => {
      showPracticalSubmitPopup(data);
    });
    
  } catch (error) {
    console.error('Initialization error:', error);
    showAlert('Failed to initialize: ' + error.message, 'error');
  }
}

// Update status display (throttled via rAF batching)
function updateStatus(status) {
  queueStatusUpdate(status);
}

// Update connection status
function updateConnectionStatus(status) {
  const statusEl = document.getElementById('connection-status');
  if (!statusEl) return; // nothing to update
  const dotEl = statusEl.querySelector('.status-dot');
  const textEl = statusEl.querySelector('span:last-child');

  // Update main status element - use connection-badge class for new UI
  try {
    statusEl.className = 'connection-badge ' + status;
  } catch (e) { /* ignore */ }

  // Update dot and text if present
  if (dotEl) {
    try { dotEl.className = 'status-dot ' + status; } catch (e) { /* ignore */ }
  }
  if (textEl) {
    try {
      textEl.textContent = (status === 'online') ? 'Connected' : 'Disconnected';
    } catch (e) { /* ignore */ }
  }
}

// Setup device info lock/unlock
function setupDeviceInfoLock() {
  const unlockBtn = document.getElementById('unlock-device-info-btn');
  const lockOverlay = document.getElementById('device-info-lock');
  const lockStatus = document.getElementById('device-lock-status');
  
  if (unlockBtn) {
    unlockBtn.addEventListener('click', async () => {
      const ok = await promptAdminLogin();
      if (ok) {
        unlockDeviceInfo();
      }
    });
  }
}

// Unlock and reveal device info
function unlockDeviceInfo() {
  isDeviceInfoUnlocked = true;
  
  const lockOverlay = document.getElementById('device-info-lock');
  const lockStatus = document.getElementById('device-lock-status');
  
  if (lockOverlay) {
    lockOverlay.style.display = 'none';
  }
  
  if (lockStatus) {
    lockStatus.textContent = '🔓 Unlocked';
    lockStatus.style.color = '#10b981';
  }
  
  // Reveal device info
  if (window._deviceInfo) {
    document.getElementById('device-id').textContent = window._deviceInfo.deviceId;
    document.getElementById('hostname').textContent = window._deviceInfo.hostname;
    document.getElementById('platform').textContent = window._deviceInfo.platform;
    document.getElementById('backend-url-display').textContent = window._deviceInfo.backendUrl;
  }
  
  showAlert('Device info unlocked', 'success');
  
  // Auto-lock after 5 minutes
  setTimeout(() => {
    if (isDeviceInfoUnlocked) {
      lockDeviceInfo();
    }
  }, 5 * 60 * 1000);
}

// Lock device info again
function lockDeviceInfo() {
  isDeviceInfoUnlocked = false;
  
  const lockOverlay = document.getElementById('device-info-lock');
  const lockStatus = document.getElementById('device-lock-status');
  
  if (lockOverlay) {
    lockOverlay.style.display = 'flex';
  }
  
  if (lockStatus) {
    lockStatus.textContent = '🔒 Locked';
    lockStatus.style.color = '#64748b';
  }
  
  // Hide device info
  document.getElementById('device-id').textContent = '••••••••';
  document.getElementById('hostname').textContent = '••••••••';
  document.getElementById('platform').textContent = '••••••••';
  document.getElementById('backend-url-display').textContent = '••••••••';
}

// Setup settings lock/unlock (for backend URL)
function setupSettingsLock() {
  const unlockBtn = document.getElementById('unlock-settings-btn');
  const toggleBtn = document.getElementById('toggle-backend-url');
  
  if (unlockBtn) {
    unlockBtn.addEventListener('click', async () => {
      const ok = await promptAdminLogin();
      if (ok) {
        unlockSettings();
      }
    });
  }
  
  // Toggle show/hide backend URL
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      const input = document.getElementById('backend-url');
      if (input.type === 'password') {
        input.type = 'text';
        toggleBtn.textContent = '🙈 Hide';
      } else {
        input.type = 'password';
        toggleBtn.textContent = '👁️ Show';
      }
    });
  }
}

// Unlock and reveal settings (backend URL)
function unlockSettings() {
  isSettingsUnlocked = true;
  
  const lockOverlay = document.getElementById('settings-lock');
  const lockStatus = document.getElementById('settings-lock-status');
  
  if (lockOverlay) {
    lockOverlay.style.display = 'none';
  }
  
  if (lockStatus) {
    lockStatus.textContent = '🔓 Unlocked';
    lockStatus.style.color = '#10b981';
  }
  
  // Reveal backend URL in the input
  if (window._deviceInfo && window._deviceInfo.backendUrl) {
    document.getElementById('backend-url').value = window._deviceInfo.backendUrl;
  } else if (backendUrl) {
    document.getElementById('backend-url').value = backendUrl;
  }
  
  showAlert('Settings unlocked', 'success');
  
  // Auto-lock after 5 minutes
  setTimeout(() => {
    if (isSettingsUnlocked) {
      lockSettings();
    }
  }, 5 * 60 * 1000);
}

// Lock settings again
function lockSettings() {
  isSettingsUnlocked = false;
  
  const lockOverlay = document.getElementById('settings-lock');
  const lockStatus = document.getElementById('settings-lock-status');
  
  if (lockOverlay) {
    lockOverlay.style.display = 'flex';
  }
  
  if (lockStatus) {
    lockStatus.textContent = '🔒 Locked';
    lockStatus.style.color = '#64748b';
  }
  
  // Hide backend URL
  document.getElementById('backend-url').value = '';
  document.getElementById('backend-url').type = 'password';
  const toggleBtn = document.getElementById('toggle-backend-url');
  if (toggleBtn) toggleBtn.textContent = '👁️ Show';
}

// Show alert message
function showAlert(message, type = 'success') {
  const alertEl = document.getElementById('alert');
  if (!alertEl) {
    // fallback to console if no alert container
    console.warn('Alert:', message);
    return;
  }
  alertEl.textContent = message;
  try {
    alertEl.className = `alert ${type} show`;
  } catch (e) { /* ignore */ }

  setTimeout(() => {
    try { alertEl.classList.remove('show'); } catch (e) { /* ignore */ }
  }, 5000);
}

// Admin message modal helpers
function showAdminMessage(title, message) {
  const modal = document.getElementById('admin-message-modal');
  const body = document.getElementById('admin-message-body');
  const titleEl = document.getElementById('admin-message-title');
  if (!modal || !body || !titleEl) return;
  titleEl.textContent = title || 'Message from Admin';
  body.textContent = message || '';

  // Prevent background scroll
  document.body.style.overflow = 'hidden';

  modal.classList.add('show');
  modal.setAttribute('aria-hidden', 'false');

  // Attach button handlers
  const copyBtn = document.getElementById('admin-copy-btn');
  const closeBtn = document.getElementById('admin-close-btn');

  function copyHandler() {
    try {
      navigator.clipboard.writeText(body.textContent || '');
      showAlert('Message copied to clipboard', 'success');
    } catch (err) {
      // Fallback
      const ta = document.createElement('textarea');
      ta.value = body.textContent || '';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showAlert('Message copied to clipboard', 'success');
    }
  }

  function closeHandler() {
    modal.classList.remove('show');
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    copyBtn.removeEventListener('click', copyHandler);
    closeBtn.removeEventListener('click', closeHandler);
    document.removeEventListener('keydown', escHandler);
    modal.removeEventListener('click', overlayHandler);
  }

  function escHandler(e) {
    if (e.key === 'Escape') closeHandler();
  }

  // Close when clicking outside modal-content
  function overlayHandler(e) {
    if (e.target === modal) closeHandler();
  }

  copyBtn.addEventListener('click', copyHandler);
  closeBtn.addEventListener('click', closeHandler);
  document.addEventListener('keydown', escHandler);
  modal.addEventListener('click', overlayHandler);

  // Auto-focus copy button and select text for quick copy
  setTimeout(() => {
    try {
      copyBtn.focus();
      // Select all text by creating a temporary selection
      const range = document.createRange();
      range.selectNodeContents(body);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (e) { /* ignore selection errors */ }
  }, 80);
}

// Update service status
function updateServiceStatus() {
  const indicator = document.getElementById('service-indicator');
  const text = document.getElementById('service-text');
  const installBtn = document.getElementById('install-service-btn');
  const removeBtn = document.getElementById('remove-service-btn');

  // If none of the relevant elements are present, skip updating
  if (!indicator && !text && !installBtn && !removeBtn) return;

  if (isServiceInstalled) {
    if (indicator) try { indicator.className = 'service-indicator installed'; } catch (e) {}
    if (text) {
      text.innerHTML = '<span style="color: #10b981;">✅ Service installed - Auto-starts on boot</span>';
    }
    if (installBtn) {
      installBtn.textContent = '✅ Installed';
      installBtn.disabled = true;
      installBtn.style.opacity = '0.7';
    }
    if (removeBtn) {
      removeBtn.style.display = 'inline-block';
      removeBtn.disabled = false;
    }
  } else {
    if (indicator) try { indicator.className = 'service-indicator not-installed'; } catch (e) {}
    if (text) {
      text.innerHTML = '<span style="color: #f59e0b;">⚠️ Service not installed</span>';
    }
    if (installBtn) {
      installBtn.textContent = 'Install Service';
      installBtn.disabled = false;
      installBtn.style.opacity = '1';
      installBtn.style.display = 'inline-block';
    }
    if (removeBtn) {
      removeBtn.style.display = 'none';
      removeBtn.disabled = true;
    }
  }
  // Attach remove-service listener once (after DOM elements are available)
  _attachRemoveServiceListener();
}

// Remove Service button logic — attached once to prevent listener accumulation
let _removeServiceListenerAttached = false;
function _attachRemoveServiceListener() {
  if (_removeServiceListenerAttached) return;
  const removeBtn = document.getElementById('remove-service-btn');
  if (!removeBtn) return;
  _removeServiceListenerAttached = true;
  removeBtn.addEventListener('click', async () => {
    const installBtn = document.getElementById('install-service-btn');
    const originalText = removeBtn.textContent;
    try {
      removeBtn.disabled = true;
      removeBtn.textContent = '⏳ Removing...';
      // Require admin authentication
      const auth = await window.electronAPI.isAdminAuthenticated();
      if (!auth.authenticated) {
        const ok = await promptAdminLogin();
        if (!ok) {
          showAlert('Admin authentication required', 'error');
          removeBtn.disabled = false;
          removeBtn.textContent = originalText;
          return;
        }
      }
      // Uninstall the service
      const result = await window.electronAPI.uninstallService();
      if (result.success) {
        isServiceInstalled = false;
        updateServiceStatus();
        showAlert('✅ Service removed. Agent will no longer auto-start.', 'success');
        showAdminMessage('Service Removed',
          `The LabMonitor Agent service has been removed.\n\n` +
          `✗ Agent will NOT start automatically on boot.\n` +
          `✗ Agent will NOT restart automatically if closed.\n\n` +
          `You can still run the agent manually from this app.`
        );
      } else {
        showAlert('❌ Failed: ' + (result.error || 'Unknown error'), 'error');
      }
      removeBtn.disabled = false;
      removeBtn.textContent = 'Remove Service';
      if (installBtn) {
        installBtn.disabled = false;
        installBtn.textContent = 'Install Service';
        installBtn.style.opacity = '1';
      }
    } catch (error) {
      showAlert('❌ Removal failed: ' + error.message, 'error');
      removeBtn.disabled = false;
      removeBtn.textContent = originalText;
    }
  });
}

// Event Listeners
document.getElementById('save-btn').addEventListener('click', async () => {
  // Settings must be unlocked to save
  if (!isSettingsUnlocked) {
    showAlert('Unlock settings first to make changes', 'error');
    return;
  }
  
  const url = document.getElementById('backend-url').value.trim();
  
  if (!url) {
    showAlert('Please enter a backend URL', 'error');
    return;
  }
  
  try {
    document.getElementById('save-btn').disabled = true;
    document.getElementById('save-btn').textContent = 'Saving...';
    
    // require admin auth (double-check)
    const auth = await window.electronAPI.isAdminAuthenticated();
    if (!auth.authenticated) {
      const ok = await promptAdminLogin();
      if (!ok) {
        showAlert('Admin authentication required', 'error');
        document.getElementById('save-btn').disabled = false;
        document.getElementById('save-btn').textContent = '💾 Save & Connect';
        return;
      }
    }
    
    const result = await window.electronAPI.setBackendUrl(url);
    if (result && result.success) {
      showAlert('Settings saved! Connecting to backend...', 'success');
      // Update stored values
      backendUrl = url;
      if (window._deviceInfo) window._deviceInfo.backendUrl = url;
      document.getElementById('backend-url-display').textContent = url;
    } else {
      showAlert('Failed to save settings: ' + (result.error || 'unknown'), 'error');
    }
    
    document.getElementById('save-btn').disabled = false;
    document.getElementById('save-btn').textContent = '💾 Save & Connect';
    
  } catch (error) {
    showAlert('Failed to save: ' + error.message, 'error');
    document.getElementById('save-btn').disabled = false;
    document.getElementById('save-btn').textContent = '💾 Save & Connect';
  }
});

document.getElementById('test-btn').addEventListener('click', async () => {
  // Settings must be unlocked to test
  if (!isSettingsUnlocked) {
    showAlert('Unlock settings first to test connection', 'error');
    return;
  }
  
  const url = document.getElementById('backend-url').value.trim();
  
  if (!url) {
    showAlert('Please enter a backend URL', 'error');
    return;
  }
  
  try {
    document.getElementById('test-btn').disabled = true;
    document.getElementById('test-btn').textContent = 'Testing...';
    
    const result = await window.electronAPI.testConnection(url);
    
    if (result.success) {
      showAlert('✅ Connection successful!', 'success');
    } else {
      showAlert('❌ Connection failed: ' + result.error, 'error');
    }
    
    document.getElementById('test-btn').disabled = false;
    document.getElementById('test-btn').textContent = '🔍 Test';
    
  } catch (error) {
    showAlert('Test failed: ' + error.message, 'error');
    document.getElementById('test-btn').disabled = false;
    document.getElementById('test-btn').textContent = '🔍 Test';
  }
});

// Service installation
document.getElementById('install-service-btn').addEventListener('click', async () => {
  const btn = document.getElementById('install-service-btn');
  const originalText = btn.textContent;
  
  try {
    btn.disabled = true;
    btn.textContent = '⏳ Installing...';
    
    // Check if backend URL is configured (use global variable since input may be hidden)
    const configuredBackendUrl = backendUrl || (window._deviceInfo && window._deviceInfo.backendUrl) || '';
    if (!configuredBackendUrl) {
      showAlert('Please configure Backend URL first (unlock settings to configure)', 'error');
      btn.disabled = false;
      btn.textContent = originalText;
      return;
    }
    
    // Require admin authentication
    const auth = await window.electronAPI.isAdminAuthenticated();
    if (!auth.authenticated) {
      const ok = await promptAdminLogin();
      if (!ok) {
        showAlert('Admin authentication required', 'error');
        btn.disabled = false;
        btn.textContent = originalText;
        return;
      }
    }
    
    // Save backend URL first to ensure service connects to correct backend
    await window.electronAPI.setBackendUrl(configuredBackendUrl);
    
    // Install the service
    const result = await window.electronAPI.installService();
    
    if (result.success) {
      isServiceInstalled = true;
      updateServiceStatus();
      showAlert('✅ Service installed! Agent will auto-start on boot.', 'success');
      
      // Show detailed success message
      showAdminMessage('Service Installed', 
        `The LabMonitor Agent has been installed as a system service.\n\n` +
        `✓ Agent will start automatically when system boots\n` +
        `✓ Agent will auto-connect to: ${configuredBackendUrl}\n` +
        `✓ Agent will restart automatically if it crashes\n\n` +
        `You can now close this window. The agent will continue running in the background.`
      );
    } else {
      showAlert('❌ Failed: ' + (result.error || 'Unknown error'), 'error');
    }
    
    btn.disabled = false;
    btn.textContent = isServiceInstalled ? '✅ Installed' : 'Install Service';
    
  } catch (error) {
    showAlert('❌ Installation failed: ' + error.message, 'error');
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

// Admin login modal helpers
async function promptAdminLogin() {
  try {
    const modal = document.getElementById('admin-login-modal');
    const input = document.getElementById('admin-password-input');
    const loginBtn = document.getElementById('admin-login-btn');
    const cancelBtn = document.getElementById('admin-cancel-btn');
    const errDiv = document.getElementById('admin-login-error');
    if (!modal) return false;

    modal.style.display = 'flex';
    errDiv.style.display = 'none';
    input.value = '';
    input.focus();

    return await new Promise((resolve) => {
      async function doLogin() {
        const pwd = input.value || '';
        const resp = await window.electronAPI.verifyAuth(pwd);
        if (resp && resp.success) {
          modal.style.display = 'none';
          cleanup();
          resolve(true);
        } else {
          errDiv.textContent = resp && resp.error === 'no_password' ? 'No admin password set. Please set one from an admin device.' : 'Invalid password';
          errDiv.style.display = 'block';
        }
      }

      function cleanup() {
        loginBtn.removeEventListener('click', doLogin);
        cancelBtn.removeEventListener('click', onCancel);
      }

      function onCancel() {
        modal.style.display = 'none';
        cleanup();
        resolve(false);
      }

      loginBtn.addEventListener('click', doLogin);
      cancelBtn.addEventListener('click', onCancel);
    });
  } catch (e) {
    return false;
  }
}

// App management
document.getElementById('check-updates-btn').addEventListener('click', async () => {
  try {
    document.getElementById('check-updates-btn').disabled = true;
    document.getElementById('check-updates-btn').textContent = 'Checking...';
    
    const result = await window.electronAPI.checkUpdates();
    if (result) {
      showAlert('Checking for updates...', 'success');
    } else {
      showAlert('Auto-updates are disabled', 'error');
    }
    
    document.getElementById('check-updates-btn').disabled = false;
    document.getElementById('check-updates-btn').textContent = '🔄 Update';
    
  } catch (error) {
    showAlert('Failed to check for updates: ' + error.message, 'error');
    document.getElementById('check-updates-btn').disabled = false;
    document.getElementById('check-updates-btn').textContent = '🔄 Update';
  }
});

document.getElementById('restart-btn').addEventListener('click', async () => {
  try {
    const auth = await window.electronAPI.isAdminAuthenticated();
    if (!auth.authenticated) {
      const ok = await promptAdminLogin();
      if (!ok) {
        showAlert('Admin authentication required', 'error');
        return;
      }
    }
    const res = await window.electronAPI.restartAgent();
    if (res && res.error) showAlert('Failed to restart agent: ' + res.error, 'error');
  } catch (error) {
    showAlert('Failed to restart agent: ' + error.message, 'error');
  }
});

document.getElementById('view-logs-btn').addEventListener('click', async () => {
  try {
    const auth = await window.electronAPI.isAdminAuthenticated();
    if (!auth.authenticated) {
      const ok = await promptAdminLogin();
      if (!ok) {
        showAlert('Admin authentication required', 'error');
        return;
      }
    }
    const res = await window.electronAPI.openLogs();
    if (res && res.error) showAlert('Failed to open logs: ' + res.error, 'error');
  } catch (error) {
    showAlert('Failed to open logs: ' + error.message, 'error');
  }
});

// Change Password Modal
document.getElementById('change-password-btn').addEventListener('click', async () => {
  const modal = document.getElementById('change-password-modal');
  const errorEl = document.getElementById('change-password-error');
  const successEl = document.getElementById('change-password-success');
  
  // Reset form
  document.getElementById('current-password-input').value = '';
  document.getElementById('new-password-input').value = '';
  document.getElementById('confirm-new-password-input').value = '';
  errorEl.style.display = 'none';
  successEl.style.display = 'none';
  
  modal.classList.add('show');
  document.getElementById('current-password-input').focus();
});

document.getElementById('change-password-cancel-btn').addEventListener('click', () => {
  document.getElementById('change-password-modal').classList.remove('show');
});

document.getElementById('change-password-save-btn').addEventListener('click', async () => {
  const currentPassword = document.getElementById('current-password-input').value;
  const newPassword = document.getElementById('new-password-input').value;
  const confirmPassword = document.getElementById('confirm-new-password-input').value;
  const errorEl = document.getElementById('change-password-error');
  const successEl = document.getElementById('change-password-success');
  
  errorEl.style.display = 'none';
  successEl.style.display = 'none';
  
  // Validation
  if (!currentPassword) {
    errorEl.textContent = 'Please enter your current password';
    errorEl.style.display = 'block';
    return;
  }
  
  if (!newPassword || newPassword.length < 8) {
    errorEl.textContent = 'New password must be at least 8 characters';
    errorEl.style.display = 'block';
    return;
  }
  
  if (newPassword !== confirmPassword) {
    errorEl.textContent = 'New passwords do not match';
    errorEl.style.display = 'block';
    return;
  }
  
  if (currentPassword === newPassword) {
    errorEl.textContent = 'New password must be different from current password';
    errorEl.style.display = 'block';
    return;
  }
  
  try {
    const result = await window.electronAPI.changeAdminPassword(currentPassword, newPassword);
    
    if (result.success) {
      successEl.textContent = '✓ Password changed successfully!';
      successEl.style.display = 'block';
      
      // Close modal after a short delay
      setTimeout(() => {
        document.getElementById('change-password-modal').classList.remove('show');
        showAlert('Password changed successfully', 'success');
      }, 1500);
    } else {
      errorEl.textContent = result.error || 'Failed to change password';
      errorEl.style.display = 'block';
    }
  } catch (error) {
    errorEl.textContent = 'Error: ' + error.message;
    errorEl.style.display = 'block';
  }
});

// Handle Enter key in change password modal
document.getElementById('confirm-new-password-input').addEventListener('keypress', (e) => {
  if (e.key === 'Enter') {
    document.getElementById('change-password-save-btn').click();
  }
});

// Password toggle buttons (show/hide) wired by data-target -> input id
document.querySelectorAll('.toggle-pass').forEach(btn => {
  btn.addEventListener('click', (e) => {
    try {
      const targetId = btn.getAttribute('data-target');
      const input = document.getElementById(targetId);
      if (!input) return;
      const pressed = btn.getAttribute('aria-pressed') === 'true';
      if (!pressed) {
        input.type = 'text';
        btn.setAttribute('aria-pressed', 'true');
        btn.title = 'Hide password';
        const sr = btn.querySelector('.sr-only'); if (sr) sr.textContent = 'Hide password';
      } else {
        input.type = 'password';
        btn.setAttribute('aria-pressed', 'false');
        btn.title = 'Show password';
        const sr = btn.querySelector('.sr-only'); if (sr) sr.textContent = 'Show password';
      }
      input.focus();
    } catch (e) { console.warn('toggle-pass error', e); }
  });
});

// Password strength meter for change-password modal
const newPwdInput = document.getElementById('new-password-input');
const strengthBar = document.getElementById('strength-fill');
const strengthText = document.getElementById('strength-text');
const strengthContainer = document.getElementById('password-strength');
if (newPwdInput && strengthBar && strengthText && strengthContainer) {
  function evaluatePasswordStrength(pwd) {
    let score = 0;
    if (!pwd) return { score: 0, label: 'Empty' };
    // length
    if (pwd.length >= 8) score += 1;
    if (pwd.length >= 12) score += 1;
    // variety
    if (/[A-Z]/.test(pwd)) score += 1;
    if (/[0-9]/.test(pwd)) score += 1;
    if (/[^A-Za-z0-9]/.test(pwd)) score += 1;
    // score 0..5
    let pct = Math.min(100, Math.round((score / 5) * 100));
    let label = 'Very Weak';
    if (score >= 5) label = 'Strong';
    else if (score >= 3) label = 'Medium';
    else if (score >= 1) label = 'Weak';
    return { score, pct, label };
  }

  newPwdInput.addEventListener('input', (e) => {
    const v = e.target.value || '';
    if (!v) { strengthContainer.style.display = 'none'; return; }
    const s = evaluatePasswordStrength(v);
    strengthContainer.style.display = 'flex';
    strengthBar.style.width = s.pct + '%';
    strengthText.textContent = s.label;
    if (s.pct < 40) strengthBar.style.background = '#ef4444';
    else if (s.pct < 80) strengthBar.style.background = '#f59e0b';
    else strengthBar.style.background = '#10b981';
  });
}

// Shutdown countdown overlay
let shutdownCountdownInterval = null;

function showShutdownCountdown(delay, message, canCancel) {
  // Clear any existing countdown
  hideShutdownCountdown();
  
  // Create overlay
  const overlay = document.createElement('div');
  overlay.id = 'shutdown-countdown-overlay';
  overlay.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: rgba(0, 0, 0, 0.9);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    z-index: 10000;
    color: white;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
  `;
  
  const content = document.createElement('div');
  content.style.cssText = `
    text-align: center;
    padding: 40px;
    background: rgba(255, 255, 255, 0.1);
    border-radius: 12px;
    backdrop-filter: blur(10px);
  `;
  
  const icon = document.createElement('div');
  icon.textContent = '⚠️';
  icon.style.cssText = `
    font-size: 64px;
    margin-bottom: 20px;
  `;
  
  const title = document.createElement('h2');
  title.textContent = 'System Shutdown Initiated';
  title.style.cssText = `
    font-size: 28px;
    margin-bottom: 16px;
    color: #ff6b6b;
  `;
  
  const messageEl = document.createElement('p');
  messageEl.textContent = message;
  messageEl.style.cssText = `
    font-size: 18px;
    margin-bottom: 24px;
    opacity: 0.9;
  `;
  
  const countdownEl = document.createElement('div');
  countdownEl.id = 'shutdown-countdown-timer';
  countdownEl.style.cssText = `
    font-size: 72px;
    font-weight: bold;
    margin-bottom: 24px;
    color: #ff6b6b;
  `;
  
  const buttonContainer = document.createElement('div');
  buttonContainer.style.cssText = 'margin-top: 20px;';
  
  if (canCancel) {
    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = 'Cancel Shutdown';
    cancelBtn.style.cssText = `
      padding: 12px 32px;
      font-size: 16px;
      background: #4CAF50;
      color: white;
      border: none;
      border-radius: 6px;
      cursor: pointer;
      font-weight: 600;
      transition: background 0.2s;
    `;
    cancelBtn.onmouseover = () => cancelBtn.style.background = '#45a049';
    cancelBtn.onmouseout = () => cancelBtn.style.background = '#4CAF50';
    cancelBtn.onclick = async () => {
      try {
        await window.electronAPI.cancelShutdown();
      } catch (err) {
        console.error('Failed to cancel shutdown:', err);
      }
    };
    buttonContainer.appendChild(cancelBtn);
  }
  
  content.appendChild(icon);
  content.appendChild(title);
  content.appendChild(messageEl);
  content.appendChild(countdownEl);
  content.appendChild(buttonContainer);
  overlay.appendChild(content);
  document.body.appendChild(overlay);
  
  // Start countdown
  let remaining = delay;
  updateCountdownDisplay(remaining);
  
  shutdownCountdownInterval = setInterval(() => {
    remaining--;
    if (remaining <= 0) {
      hideShutdownCountdown();
    } else {
      updateCountdownDisplay(remaining);
    }
  }, 1000);
}

function updateCountdownDisplay(seconds) {
  const el = document.getElementById('shutdown-countdown-timer');
  if (el) {
    el.textContent = seconds;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Practical File Distribution — popup for student to download or cancel
// ─────────────────────────────────────────────────────────────────────────────
function showPracticalFilePopup(data) {
  // Remove any existing popup
  const existing = document.getElementById('practical-file-popup');
  if (existing) existing.remove();

  const { sessionId, filename, size } = data || {};
  const sizeStr = size ? (size > 1048576 ? (size / 1048576).toFixed(1) + ' MB' : (size / 1024).toFixed(0) + ' KB') : '';
  // Escape filename to prevent XSS via malicious filenames
  const safeFilename = (filename || 'Practical File').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const overlay = document.createElement('div');
  overlay.id = 'practical-file-popup';
  overlay.style.cssText = `
    position: fixed; top: 0; left: 0; width: 100%; height: 100%;
    background: rgba(0,0,0,0.6); display: flex; align-items: center;
    justify-content: center; z-index: 100000;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  `;

  const card = document.createElement('div');
  card.style.cssText = `
    background: #fff; border-radius: 16px; padding: 32px;
    max-width: 420px; width: 90%; box-shadow: 0 8px 32px rgba(0,0,0,0.3);
    text-align: center;
  `;

  card.innerHTML = `
    <div style="font-size: 48px; margin-bottom: 16px;">📄</div>
    <h2 style="margin: 0 0 8px; font-size: 20px; color: #1a1a1a;">Practical File Available</h2>
    <p style="color: #555; margin: 0 0 4px; font-size: 14px;">Your teacher has sent a file:</p>
    <p style="color: #1976d2; font-weight: 600; margin: 0 0 4px; font-size: 16px; word-break: break-all;">${safeFilename}</p>
    ${sizeStr ? `<p style="color: #888; margin: 0 0 20px; font-size: 13px;">${sizeStr}</p>` : '<div style="height: 20px;"></div>'}
    <div style="display: flex; gap: 12px; justify-content: center;">
      <button id="practical-file-cancel" style="
        padding: 10px 28px; border: 2px solid #ccc; border-radius: 8px;
        background: #fff; color: #555; font-size: 14px; font-weight: 600;
        cursor: pointer; transition: all 0.2s;
      ">Cancel</button>
      <button id="practical-file-download" style="
        padding: 10px 28px; border: none; border-radius: 8px;
        background: linear-gradient(135deg, #1976d2, #1565c0); color: #fff;
        font-size: 14px; font-weight: 600; cursor: pointer; transition: all 0.2s;
        box-shadow: 0 2px 8px rgba(25,118,210,0.3);
      ">Download</button>
    </div>
  `;

  overlay.appendChild(card);
  document.body.appendChild(overlay);

  document.getElementById('practical-file-download').addEventListener('click', () => {
    overlay.remove();
    window.electronAPI.acceptPracticalFile?.(sessionId);
    showAlert('Downloading practical file...', 'success');
  });

  document.getElementById('practical-file-cancel').addEventListener('click', () => {
    overlay.remove();
    window.electronAPI.rejectPracticalFile?.(sessionId);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Practical Submission — popup for student to choose a file and submit
// ─────────────────────────────────────────────────────────────────────────────
function showPracticalSubmitPopup(data) {
  const existing = document.getElementById('practical-submit-popup');
  if (existing) existing.remove();

  const { sessionId } = data || {};

  const overlay = document.createElement('div');
  overlay.id = 'practical-submit-popup';
  overlay.style.cssText = `
    position: fixed; top: 0; left: 0; width: 100%; height: 100%;
    background: rgba(0,0,0,0.6); display: flex; align-items: center;
    justify-content: center; z-index: 100000;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  `;

  const card = document.createElement('div');
  card.style.cssText = `
    background: #fff; border-radius: 16px; padding: 32px;
    max-width: 420px; width: 90%; box-shadow: 0 8px 32px rgba(0,0,0,0.3);
    text-align: center;
  `;

  card.innerHTML = `
    <div style="font-size: 48px; margin-bottom: 16px;">📤</div>
    <h2 style="margin: 0 0 8px; font-size: 20px; color: #1a1a1a;">Submit Your Work</h2>
    <p style="color: #555; margin: 0 0 20px; font-size: 14px;">Your teacher has requested your work submission.<br>Choose a file from your computer to upload.</p>
    <div style="display: flex; gap: 12px; justify-content: center;">
      <button id="practical-submit-cancel" style="
        padding: 10px 28px; border: 2px solid #ccc; border-radius: 8px;
        background: #fff; color: #555; font-size: 14px; font-weight: 600;
        cursor: pointer; transition: all 0.2s;
      ">Cancel</button>
      <button id="practical-submit-choose" style="
        padding: 10px 28px; border: none; border-radius: 8px;
        background: linear-gradient(135deg, #2e7d32, #1b5e20); color: #fff;
        font-size: 14px; font-weight: 600; cursor: pointer; transition: all 0.2s;
        box-shadow: 0 2px 8px rgba(46,125,50,0.3);
      ">Choose File</button>
    </div>
  `;

  overlay.appendChild(card);
  document.body.appendChild(overlay);

  document.getElementById('practical-submit-choose').addEventListener('click', async () => {
    try {
      const result = await window.electronAPI.choosePracticalFile?.(sessionId);
      overlay.remove();
      if (result && result.success) {
        showAlert('Work submitted successfully!', 'success');
      } else if (result && result.cancelled) {
        // User cancelled file picker — do nothing
      } else {
        showAlert('Submission failed: ' + (result?.error || 'Unknown error'), 'error');
      }
    } catch (e) {
      overlay.remove();
      showAlert('Submission failed: ' + e.message, 'error');
    }
  });

  document.getElementById('practical-submit-cancel').addEventListener('click', () => {
    overlay.remove();
  });
}

function hideShutdownCountdown() {
  if (shutdownCountdownInterval) {
    clearInterval(shutdownCountdownInterval);
    shutdownCountdownInterval = null;
  }
  const overlay = document.getElementById('shutdown-countdown-overlay');
  if (overlay) {
    overlay.remove();
  }
}

// Exam mode banner — persistent banner shown while exam mode is active
function showExamModeBanner(examName) {
  hideExamModeBanner(); // remove any existing banner first
  
  const banner = document.createElement('div');
  banner.id = 'exam-mode-banner';
  banner.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    padding: 12px 20px;
    background: linear-gradient(135deg, #d32f2f, #b71c1c);
    color: white;
    text-align: center;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    font-size: 16px;
    font-weight: 600;
    z-index: 9999;
    box-shadow: 0 2px 8px rgba(0,0,0,0.3);
    letter-spacing: 0.5px;
    user-select: none;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
  `;
  
  const icon = document.createElement('span');
  icon.textContent = '🔒';
  icon.style.fontSize = '20px';
  
  const text = document.createElement('span');
  text.textContent = `EXAM MODE ACTIVE — ${examName}`;
  
  banner.appendChild(icon);
  banner.appendChild(text);
  document.body.appendChild(banner);
}

function hideExamModeBanner() {
  const existing = document.getElementById('exam-mode-banner');
  if (existing) existing.remove();
}

// Lockdown overlay
function showLockdownOverlay(message, icon) {
  // Remove any existing overlay
  const existing = document.getElementById('lockdown-overlay');
  if (existing) existing.remove();
  
  const overlay = document.createElement('div');
  overlay.id = 'lockdown-overlay';
  overlay.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: rgba(0, 0, 0, 0.95);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    z-index: 10000;
    color: white;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
  `;
  
  const content = document.createElement('div');
  content.style.cssText = `
    text-align: center;
    padding: 40px;
  `;
  
  const iconEl = document.createElement('div');
  iconEl.textContent = icon || '🔒';
  iconEl.style.cssText = `
    font-size: 64px;
    margin-bottom: 20px;
  `;
  
  const messageEl = document.createElement('p');
  messageEl.textContent = message;
  messageEl.style.cssText = `
    font-size: 24px;
    opacity: 0.9;
  `;
  
  content.appendChild(iconEl);
  content.appendChild(messageEl);
  overlay.appendChild(content);
  document.body.appendChild(overlay);
  
  // Auto-remove after 3 seconds
  setTimeout(() => {
    if (overlay.parentNode) {
      overlay.remove();
    }
  }, 3000);
}

// Initialize on load
window.addEventListener('DOMContentLoaded', init);
