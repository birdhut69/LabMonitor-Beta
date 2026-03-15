/**
 * Icywall LockStep — Renderer v2
 *
 * All UI logic for the admin dashboard. No inline handlers — CSP compliant.
 * Features: splash screen, confirmation modals, toast notifications,
 * copy-to-clipboard, LAN URL display, credential display, log export,
 * service card state coloring, health dot indicators.
 */
'use strict';

const api = window.labmonitor;

// ====================================================================
// Toast Notification System
// ====================================================================
function showToast(message, type, duration) {
  type = type || 'info';
  duration = duration || 3500;
  var container = document.getElementById('toast-container');
  if (!container) return;
  var toast = document.createElement('div');
  toast.className = 'toast ' + type;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(function () {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(100%)';
    toast.style.transition = 'all 0.3s ease';
    setTimeout(function () { toast.remove(); }, 300);
  }, duration);
}

// ====================================================================
// Confirmation Modal System
// ====================================================================
var _confirmResolve = null;

function showConfirm(title, body, okLabel, okClass) {
  okLabel = okLabel || 'Confirm';
  okClass = okClass || 'btn-primary';
  var overlay = document.getElementById('confirm-modal');
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-body').textContent = body;
  var okBtn = document.getElementById('confirm-ok');
  okBtn.textContent = okLabel;
  okBtn.className = 'btn ' + okClass;
  overlay.classList.remove('hidden');
  return new Promise(function (resolve) { _confirmResolve = resolve; });
}

function closeConfirm(result) {
  document.getElementById('confirm-modal').classList.add('hidden');
  if (_confirmResolve) { _confirmResolve(result); _confirmResolve = null; }
}

// ====================================================================
// Copy to Clipboard
// ====================================================================
function copyToClipboard(text, label) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () {
      showToast((label || 'Text') + ' copied!', 'success', 2000);
    }).catch(function () {
      showToast('Failed to copy', 'error');
    });
  }
}

// ====================================================================
// Splash Screen
// ====================================================================
function hideSplash() {
  var splash = document.getElementById('splash-screen');
  if (splash) {
    splash.classList.add('fade-out');
    setTimeout(function () { splash.style.display = 'none'; }, 600);
  }
}

function setSplashStatus(msg) {
  var el = document.getElementById('splash-status');
  if (el) el.textContent = msg;
}

// ====================================================================
// Auto-login helper — fetches a JWT from the backend so the dashboard
// iframe can skip the login page.
// ====================================================================
var _cachedAutoToken = null;
var _cachedAutoTokenPort = null;

function autoLogin(port) {
  // Reuse cached token if port hasn't changed
  if (_cachedAutoToken && _cachedAutoTokenPort === port) {
    return Promise.resolve(_cachedAutoToken);
  }
  return api.invoke('admin:credentials').then(function (creds) {
    if (!creds || !creds.username || !creds.password) return null;
    return fetch('http://127.0.0.1:' + port + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: creds.username.toLowerCase(), password: creds.password })
    }).then(function (res) { return res.json(); }).then(function (data) {
      if (data && data.token) {
        _cachedAutoToken = data.token;
        _cachedAutoTokenPort = port;
        return data.token;
      }
      return null;
    });
  }).catch(function () { return null; });
}

function loadDashboardIframe(port) {
  var iframe = document.getElementById('dashboard-iframe');
  if (!iframe) return;
  iframe.dataset.failed = '';
  iframe.removeAttribute('srcdoc');
  // Stop any pending retry
  _stopDashboardRetry();
  // Try auto-login, then load iframe with token in hash
  autoLogin(port).then(function (token) {
    if (token) {
      iframe.src = 'http://127.0.0.1:' + port + '/dashboard#autoToken=' + encodeURIComponent(token);
    } else {
      iframe.src = 'http://127.0.0.1:' + port;
    }
  }).catch(function () {
    iframe.src = 'http://127.0.0.1:' + port;
  });
}

// Dashboard auto-retry when backend is not ready
var _dashboardRetryTimer = null;
function _startDashboardRetry() {
  _stopDashboardRetry();
  _dashboardRetryTimer = setInterval(function () {
    api.invoke('services:status').then(function (s) {
      if (s && s.backend && (s.backend.state === 'running' || s.backend.state === 'degraded')) {
        _stopDashboardRetry();
        var port = s.backend.port || 4000;
        loadDashboardIframe(port);
      }
    }).catch(function () {});
  }, 3000);
}
function _stopDashboardRetry() {
  if (_dashboardRetryTimer) {
    clearInterval(_dashboardRetryTimer);
    _dashboardRetryTimer = null;
  }
}

// ====================================================================
// Navigation
// ====================================================================
var pages = ['status', 'dashboard', 'logs', 'agents', 'settings'];

function navigateTo(page) {
  pages.forEach(function (p) {
    var el = document.getElementById('page-' + p);
    if (el) el.classList.toggle('hidden', p !== page);
    var nav = document.querySelector('.nav-item[data-page="' + p + '"]');
    if (nav) nav.classList.toggle('active', p === page);
  });
  var titles = { status: 'System Status', dashboard: 'Dashboard', logs: 'Logs', agents: 'Agent Setup', settings: 'Settings' };
  document.getElementById('page-title').textContent = titles[page] || page;

  if (page === 'dashboard') {
    var iframe = document.getElementById('dashboard-iframe');
    if (iframe.src === 'about:blank' || iframe.dataset.failed === 'true') {
      api.invoke('services:status').then(function (s) {
        if (s && s.backend && (s.backend.state === 'running' || s.backend.state === 'degraded')) {
          var port = s.backend.port || 4000;
          loadDashboardIframe(port);
        } else {
          iframe.dataset.failed = 'true';
          iframe.srcdoc = '<div style="display:flex;align-items:center;justify-content:center;height:100%;font-family:-apple-system,BlinkMacSystemFont,sans-serif;color:#64748b;flex-direction:column;gap:12px;"><div style="font-size:48px;">⏳</div><div style="font-size:18px;font-weight:600;color:#475569;">Backend is starting up...</div><div style="font-size:14px;">The dashboard will load automatically once the backend is ready.</div></div>';
          // Auto-retry every 3s until backend is ready
          _startDashboardRetry();
        }
      }).catch(function () {
        iframe.dataset.failed = 'true';
        iframe.srcdoc = '<div style="display:flex;align-items:center;justify-content:center;height:100%;font-family:-apple-system,BlinkMacSystemFont,sans-serif;color:#64748b;flex-direction:column;gap:12px;"><div style="font-size:48px;">⚠️</div><div style="font-size:18px;font-weight:600;color:#475569;">Cannot reach services</div><div style="font-size:14px;">Start the backend from the System Status page.</div></div>';
        _startDashboardRetry();
      });
    }
  }
  if (page === 'logs') refreshLogs();
  if (page === 'agents') loadAgentData();
}

// ====================================================================
// Service controls (with confirmation modals)
// ====================================================================
function startAll() {
  api.invoke('services:start-all').then(function () {
    refreshStatus();
    showToast('All services starting...', 'success');
  }).catch(function (err) {
    console.error('Failed to start services:', err);
    showToast('Failed to start services', 'error');
  });
}

function stopAll() {
  showConfirm('Stop All Services', 'Are you sure you want to stop all services? The dashboard will become unavailable to students.', 'Stop All', 'btn-danger').then(function (ok) {
    if (!ok) return;
    api.invoke('services:stop-all').then(function () {
      refreshStatus();
      showToast('All services stopped', 'warning');
    }).catch(function (err) {
      console.error('Failed to stop services:', err);
      showToast('Failed to stop services', 'error');
    });
  });
}

function restartAll() {
  showConfirm('Restart All Services', 'This will briefly interrupt all active connections. Students will need to reconnect.', 'Restart All', 'btn-primary').then(function (ok) {
    if (!ok) return;
    showToast('Restarting services...', 'info');
    api.invoke('services:stop-all').then(function () {
      return api.invoke('services:start-all');
    }).then(function () {
      refreshStatus();
    }).catch(function (err) {
      console.error('Restart failed:', err);
      showToast('Restart failed', 'error');
      refreshStatus();
    });
  });
}

function restartService(name) {
  showConfirm('Restart ' + name, 'Restart the ' + name + ' service? Active connections will be briefly interrupted.', 'Restart', 'btn-primary').then(function (ok) {
    if (!ok) return;
    api.invoke('services:restart', name).then(function () {
      refreshStatus();
      showToast(name + ' restarted', 'success');
    }).catch(function (err) {
      console.error('Failed to restart ' + name + ':', err);
      showToast('Failed to restart ' + name, 'error');
    });
  });
}

function exportDiagnostics() {
  api.invoke('diagnostics:export').then(function (result) {
    if (result && result.ok) {
      showToast('Diagnostics exported successfully', 'success');
    }
  });
}

function openDashboard() {
  api.invoke('app:open-dashboard');
}

// ====================================================================
// Windows Service Management
// ====================================================================
function installServices() {
  showConfirm(
    'Install System Services',
    'This will register Backend and SFU as Windows system services. They will auto-start on boot, auto-restart on crash, and persist after closing this app. Requires Administrator privileges.',
    'Install Services', 'btn-primary'
  ).then(function (ok) {
    if (!ok) return;
    var btn = document.getElementById('btn-install-service');
    if (btn) { btn.disabled = true; btn.textContent = '🔄 Installing...'; }

    api.invoke('services:install').then(function (result) {
      if (result.ok) {
        showToast('Services installed successfully!', 'success');
      } else {
        showToast('Service installation failed. Run as Administrator.', 'error');
      }
    }).catch(function (err) {
      showToast('Error: ' + err.message, 'error');
    }).finally(function () {
      if (btn) { btn.disabled = false; btn.textContent = '🛡️ Install as System Service'; }
      refreshStatus();
    });
  });
}

function uninstallServices() {
  showConfirm(
    'Remove System Services',
    'This will stop and unregister Backend and SFU services. They will no longer auto-start on boot. Switches back to app-managed mode.',
    'Remove Services', 'btn-danger'
  ).then(function (ok) {
    if (!ok) return;
    api.invoke('services:uninstall').then(function (result) {
      if (result.ok) {
        showToast('Services removed. Switched to app-managed mode.', 'success');
        return api.invoke('services:start-all');
      } else {
        showToast('Service removal failed', 'error');
      }
    }).catch(function (err) {
      showToast('Error: ' + err.message, 'error');
    }).finally(function () { refreshStatus(); });
  });
}

// ====================================================================
// Status updating with service card state coloring
// ====================================================================
function updateChip(chipEl, state) {
  if (!chipEl) return;
  chipEl.className = 'chip chip-' + (state || 'stopped');
  var label = chipEl.querySelector('.chip-label');
  if (label) label.textContent = state || 'stopped';
}

function updateServiceCardState(cardId, state) {
  var card = document.getElementById(cardId);
  if (!card) return;
  // Remove all state classes
  card.className = card.className.replace(/\bstate-\S+/g, '').trim();
  card.classList.add('card', 'service-card', 'state-' + (state || 'stopped'));
}

function refreshStatus() {
  return api.invoke('services:status').then(function (status) {
    if (!status) return;

    var isServiceMode = !!status.serviceMode;

    var svcCard = document.getElementById('service-mode-card');
    if (svcCard) svcCard.classList.toggle('hidden', !isServiceMode);

    api.invoke('services:mode').then(function (modeInfo) {
      var installBtn = document.getElementById('btn-install-service');
      var uninstallBtn = document.getElementById('btn-uninstall-service');
      var installNote = document.getElementById('service-install-note');
      if (modeInfo && modeInfo.isWindows) {
        if (installBtn) installBtn.classList.toggle('hidden', isServiceMode);
        if (uninstallBtn) uninstallBtn.classList.toggle('hidden', !isServiceMode);
        if (installNote) installNote.classList.toggle('hidden', isServiceMode);
      }
    });

    // Backend
    var be = status.backend || {};
    var backendState = be.state || 'stopped';
    updateChip(document.getElementById('backend-chip'), backendState);
    updateChip(document.getElementById('top-backend-chip'), backendState);
    updateServiceCardState('backend-card', backendState);
    document.getElementById('backend-port').textContent = 'Port: ' + (be.port || '—');
    if (backendState === 'starting') {
      document.getElementById('backend-pid').textContent = 'Starting up... please wait';
      document.getElementById('backend-restarts').textContent = 'Backend typically takes 15-30s to boot';
    } else {
      document.getElementById('backend-pid').textContent = isServiceMode ? 'Mode: Windows Service' : ('PID: ' + (be.pid || '—'));
      document.getElementById('backend-restarts').textContent = isServiceMode ? ('Service: ' + (be.windowsState || 'N/A')) : ('Restarts: ' + (be.restartCount || 0));
    }

    // SFU
    var sfuState = status.sfu ? status.sfu.state : 'unavailable';
    updateChip(document.getElementById('sfu-chip'), sfuState);
    updateChip(document.getElementById('top-sfu-chip'), sfuState);
    updateServiceCardState('sfu-card', sfuState);
    if (sfuState === 'unavailable') {
      document.getElementById('sfu-port').textContent = 'Port: N/A';
      document.getElementById('sfu-pid').textContent = 'Mode: Broadcast fallback';
      document.getElementById('sfu-restarts').textContent = 'mediasoup-worker not available';
      var sfuRestartBtn = document.getElementById('btn-restart-sfu');
      if (sfuRestartBtn) sfuRestartBtn.disabled = true;
    } else {
      document.getElementById('sfu-port').textContent = 'Port: ' + (status.sfu.port || '—');
      document.getElementById('sfu-pid').textContent = isServiceMode ? 'Mode: Windows Service' : ('PID: ' + (status.sfu.pid || '—'));
      document.getElementById('sfu-restarts').textContent = isServiceMode ? ('Service: ' + (status.sfu.windowsState || 'N/A')) : ('Restarts: ' + (status.sfu.restartCount || 0));
      var sfuRestartBtn2 = document.getElementById('btn-restart-sfu');
      if (sfuRestartBtn2) sfuRestartBtn2.disabled = false;
    }

    // Update network banner URL when backend port is known
    updateNetworkBanner(be.port || null);
  }).catch(function (err) {
    console.error('Status refresh error:', err);
  });
}

// ====================================================================
// Network Banner & LAN Info
// ====================================================================
var _lanIp = null;

function updateNetworkBanner(backendPort) {
  var port = backendPort || 4000;
  if (_lanIp) {
    document.getElementById('network-url').textContent = 'http://' + _lanIp + ':' + port;
    document.getElementById('network-ip-info').textContent = 'LAN IP: ' + _lanIp + '  •  Port: ' + port;
  }
}

function loadNetworkInfo() {
  return api.invoke('app:lan-info').then(function (info) {
    if (info && info.lanIp) {
      _lanIp = info.lanIp;
      updateNetworkBanner(info.backendPort);
    }
  }).catch(function () {
    // Fallback: try to get from setup state
    api.invoke('setup:get-state').then(function (state) {
      if (state && state.lanIp) {
        _lanIp = state.lanIp;
        updateNetworkBanner(state.backendPort);
      }
    });
  });
}

// ====================================================================
// Admin Credentials Display
// ====================================================================
var _credPasswordActual = '';

function loadCredentials() {
  return api.invoke('admin:credentials').then(function (creds) {
    if (creds && creds.show) {
      document.getElementById('credentials-card').classList.remove('hidden');
      document.getElementById('cred-username').textContent = creds.username || 'admin';
      _credPasswordActual = creds.password || 'admin';
      // Show masked by default
      var pwEl = document.getElementById('cred-password');
      pwEl.textContent = '••••••';
      pwEl.dataset.masked = 'true';
    }
  }).catch(function () {
    // Channel may not exist yet; credentials card stays hidden
  });
}

function togglePasswordVisibility() {
  var pwEl = document.getElementById('cred-password');
  var toggleEl = document.getElementById('cred-password-toggle');
  if (pwEl.dataset.masked === 'true') {
    pwEl.textContent = _credPasswordActual;
    pwEl.dataset.masked = 'false';
    if (toggleEl) toggleEl.textContent = '🙈';
  } else {
    pwEl.textContent = '••••••';
    pwEl.dataset.masked = 'true';
    if (toggleEl) toggleEl.textContent = '👁️';
  }
}

// ====================================================================
// Health updates (pushed from main)
// ====================================================================
api.on('services:state-change', function (evt) {
  refreshStatus();
  if (evt && evt.service === 'Backend' && evt.state === 'running') {
    var iframe = document.getElementById('dashboard-iframe');
    if (iframe) {
      api.invoke('services:status').then(function (s) {
        var port = s && s.backend ? (s.backend.port || 4000) : 4000;
        var currentUrl = iframe.src || '';
        var portChanged = currentUrl !== 'about:blank' && currentUrl.indexOf(':' + port) === -1;
        // Reload iframe if it hasn't loaded yet, failed, or backend port changed
        if (currentUrl === 'about:blank' || iframe.dataset.failed === 'true' || portChanged) {
          _cachedAutoToken = null; // clear token cache on port change
          loadDashboardIframe(port);
        }
      });
    }
  }
});

api.on('mongodb:state-change', function (evt) { updateMongoUI(evt); });
api.on('redis:state-change', function (evt) { updateRedisUI(evt); });
api.on('nginx:state-change', function (evt) { updateNginxUI(evt); });

api.on('health:update', function (health) {
  var dotApi = document.getElementById('health-dot-api');
  var dotSfu = document.getElementById('health-dot-sfu');
  var dotDb = document.getElementById('health-dot-db');
  var dotRedis = document.getElementById('health-dot-redis');
  var dotNginx = document.getElementById('health-dot-nginx');

  // API health dot
  if (health.backend) {
    if (health.backend.state === 'starting') { if (dotApi) dotApi.className = 'health-dot warn'; }
    else if (health.backend.healthy) { if (dotApi) dotApi.className = 'health-dot ok'; }
    else { if (dotApi) dotApi.className = 'health-dot fail'; }
  } else { if (dotApi) dotApi.className = 'health-dot fail'; }

  // SFU health dot
  if (health.sfu) {
    if (health.sfu.state === 'unavailable') { if (dotSfu) dotSfu.className = 'health-dot'; }
    else if (health.sfu.state === 'starting') { if (dotSfu) dotSfu.className = 'health-dot warn'; }
    else if (health.sfu.healthy) { if (dotSfu) dotSfu.className = 'health-dot ok'; }
    else { if (dotSfu) dotSfu.className = 'health-dot fail'; }
  } else { if (dotSfu) dotSfu.className = 'health-dot'; }

  // DB health dot
  if (health.mongo) {
    if (health.mongo.state === 'connecting') { if (dotDb) dotDb.className = 'health-dot warn'; }
    else if (health.mongo.healthy) { if (dotDb) dotDb.className = 'health-dot ok'; }
    else { if (dotDb) dotDb.className = 'health-dot fail'; }
  } else { if (dotDb) dotDb.className = 'health-dot fail'; }

  // Redis health dot
  if (health.redis) {
    if (health.redis.healthy) { if (dotRedis) dotRedis.className = 'health-dot ok'; }
    else { if (dotRedis) dotRedis.className = 'health-dot'; }
  } else { if (dotRedis) dotRedis.className = 'health-dot'; }

  // Nginx health dot
  if (health.nginx) {
    if (health.nginx.healthy) { if (dotNginx) dotNginx.className = 'health-dot ok'; }
    else { if (dotNginx) dotNginx.className = 'health-dot'; }
  } else { if (dotNginx) dotNginx.className = 'health-dot'; }

  // Mongo chip
  var mongoChip = document.getElementById('mongo-chip');
  var mongoLabel = mongoChip ? mongoChip.querySelector('.chip-label') : null;
  if (health.mongo) {
    if (health.mongo.healthy) {
      if (mongoChip) mongoChip.className = 'chip chip-running';
      if (mongoLabel) mongoLabel.textContent = 'connected';
      updateServiceCardState('mongo-card', 'running');
    } else if (health.mongo.state === 'connecting') {
      if (mongoChip) mongoChip.className = 'chip chip-connecting';
      if (mongoLabel) mongoLabel.textContent = 'connecting';
      updateServiceCardState('mongo-card', 'starting');
    } else {
      if (mongoChip) mongoChip.className = 'chip chip-stopped';
      if (mongoLabel) mongoLabel.textContent = health.mongo.state || 'disconnected';
      updateServiceCardState('mongo-card', 'stopped');
    }
  }

  // Redis chip (from health poll)
  var redisChip = document.getElementById('redis-chip');
  var redisLabel = redisChip ? redisChip.querySelector('.chip-label') : null;
  if (health.redis) {
    if (health.redis.healthy) {
      if (redisChip) redisChip.className = 'chip chip-running';
      if (redisLabel) redisLabel.textContent = 'running';
      updateServiceCardState('redis-card', 'running');
    } else {
      if (redisChip) redisChip.className = 'chip chip-stopped';
      if (redisLabel) redisLabel.textContent = 'stopped';
      updateServiceCardState('redis-card', 'stopped');
    }
  }

  // Nginx chip (from health poll)
  var nginxChip = document.getElementById('nginx-chip');
  var nginxLabel = nginxChip ? nginxChip.querySelector('.chip-label') : null;
  if (health.nginx) {
    if (health.nginx.healthy) {
      if (nginxChip) nginxChip.className = 'chip chip-running';
      if (nginxLabel) nginxLabel.textContent = 'running';
      updateServiceCardState('nginx-card', 'running');
    } else {
      if (nginxChip) nginxChip.className = 'chip chip-stopped';
      if (nginxLabel) nginxLabel.textContent = 'stopped';
      updateServiceCardState('nginx-card', 'stopped');
    }
  }

  if (health.sfu && health.sfu.state === 'unavailable') {
    updateChip(document.getElementById('sfu-chip'), 'unavailable');
    updateChip(document.getElementById('top-sfu-chip'), 'unavailable');
    updateServiceCardState('sfu-card', 'unavailable');
  }

  // Sidebar health summary text
  var parts = [];
  if (health.backend) {
    if (health.backend.state === 'starting') parts.push('API ⏳');
    else parts.push(health.backend.healthy ? 'API ✓' : 'API ✗');
  } else parts.push('API ✗');

  if (health.sfu) {
    if (health.sfu.state === 'unavailable') parts.push('SFU —');
    else if (health.sfu.state === 'starting') parts.push('SFU ⏳');
    else parts.push(health.sfu.healthy ? 'SFU ✓' : 'SFU ✗');
  } else parts.push('SFU —');

  if (health.mongo) {
    if (health.mongo.state === 'connecting') parts.push('DB ⏳');
    else parts.push(health.mongo.healthy ? 'DB ✓' : 'DB ✗');
  } else parts.push('DB ✗');

  if (health.redis) {
    parts.push(health.redis.healthy ? 'Redis ✓' : 'Redis —');
  } else parts.push('Redis —');

  if (health.nginx) {
    parts.push(health.nginx.healthy ? 'Nginx ✓' : 'Nginx —');
  } else parts.push('Nginx —');

  document.getElementById('health-summary').textContent = parts.join(' · ');
});

// ====================================================================
// Logs
// ====================================================================
function refreshLogs() {
  var level = (document.getElementById('log-level-filter') || {}).value || null;
  api.invoke('logs:recent', { count: 500, level: level || null }).then(function (logs) {
    var viewer = document.getElementById('log-viewer');
    if (!viewer) return;

    viewer.innerHTML = logs.map(function (entry) {
      var cls = 'log-' + (entry.level || 'info');
      var ts = entry.ts ? entry.ts.slice(11, 23) : '';
      var comp = entry.component ? '[' + entry.component + ']' : '';
      var msg = entry.message || JSON.stringify(entry);
      return '<div class="log-line ' + cls + '">' + escapeHtml(ts + ' ' + comp + ' ' + msg) + '</div>';
    }).join('');

    viewer.scrollTop = viewer.scrollHeight;
  });
}

function exportLogs() {
  api.invoke('logs:export').then(function (result) {
    if (result && result.ok) {
      showToast('Logs exported to: ' + result.path, 'success', 5000);
    } else if (result && result.reason === 'cancelled') {
      // user cancelled
    } else {
      showToast('Failed to export logs', 'error');
    }
  }).catch(function () {
    showToast('Log export not available', 'warning');
  });
}

function escapeHtml(str) {
  var div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

api.on('log:entry', function (entry) {
  var viewer = document.getElementById('log-viewer');
  var logsPage = document.getElementById('page-logs');
  if (!viewer || (logsPage && logsPage.classList.contains('hidden'))) return;
  // Respect current filter level — skip entries that don't match
  var activeFilter = (document.getElementById('log-level-filter') || {}).value || '';
  if (activeFilter && entry.level !== activeFilter) return;
  var cls = 'log-' + (entry.level || 'info');
  var ts = entry.ts ? entry.ts.slice(11, 23) : '';
  var comp = entry.component ? '[' + entry.component + ']' : '';
  var div = document.createElement('div');
  div.className = 'log-line ' + cls;
  div.textContent = ts + ' ' + comp + ' ' + (entry.message || '');
  viewer.appendChild(div);
  if (viewer.children.length > 500) viewer.removeChild(viewer.children[0]);
  viewer.scrollTop = viewer.scrollHeight;
});

// ====================================================================
// Agent distribution
// ====================================================================
function loadAgentData() {
  api.invoke('agent:qr-data').then(function (qr) {
    if (qr) {
      document.getElementById('qr-code').src = qr.qr;
      document.getElementById('agent-url').textContent = qr.url;
    }
  }).catch(function () {});

  api.invoke('agent:installer-files').then(function (files) {
    var list = document.getElementById('installer-list');
    if (!files || files.length === 0) {
      list.innerHTML = '<li class="installer-item text-secondary">No installers found. Build the agent first.</li>';
    } else {
      list.innerHTML = files.map(function (f) {
        var size = Math.round(f.size / 1024 / 1024);
        return '<li class="installer-item"><span class="installer-name">' + escapeHtml(f.name) + '</span><span class="installer-size">' + size + ' MB</span></li>';
      }).join('');
    }
  }).catch(function (err) {
    console.error('Agent data error:', err);
  });
}

// ====================================================================
// Settings
// ====================================================================
function loadSettings() {
  return api.invoke('setup:get-state').then(function (state) {
    if (state) {
      document.getElementById('setting-lab-name').value = state.labName || '';
      document.getElementById('setting-backend-port').value = state.backendPort || 4000;
      document.getElementById('setting-sfu-port').value = state.sfuPort || 4002;
      document.getElementById('setting-mongo-uri').value = state.mongoUri || '';
    }
  }).then(function () {
    return api.invoke('app:auto-start-get').then(function (autoStart) {
      var cb = document.getElementById('setting-auto-start');
      if (cb && autoStart) {
        cb.checked = autoStart.enabled || false;
        // Disable toggle in dev mode where login items don't work
        if (autoStart.isPackaged === false) {
          cb.disabled = true;
          cb.title = 'Auto-start is only available in the packaged app';
        } else {
          cb.disabled = false;
          cb.title = '';
        }
      }
    }).catch(function () {});
  });
}

function toggleAutoStart(enabled) {
  api.invoke('app:auto-start-set', enabled).then(function (result) {
    var cb = document.getElementById('setting-auto-start');
    if (result && result.enabled !== enabled) {
      // Setting didn't take effect (e.g. dev mode, permissions)
      if (cb) cb.checked = result.enabled;
      showToast('Auto-start could not be changed (packaged app required)', 'warning', 3000);
    } else {
      showToast('Auto-start ' + (enabled ? 'enabled' : 'disabled'), 'success', 2000);
    }
  }).catch(function (err) {
    console.error('Failed to set auto-start:', err);
    // Revert checkbox to previous state
    var cb = document.getElementById('setting-auto-start');
    if (cb) cb.checked = !enabled;
    showToast('Failed to change auto-start setting', 'error');
  });
}

function saveSettings() {
  var backendPort = parseInt(document.getElementById('setting-backend-port').value, 10);
  var sfuPort = parseInt(document.getElementById('setting-sfu-port').value, 10);
  if (!backendPort || backendPort < 1024 || backendPort > 65535) {
    showToast('Backend port must be between 1024 and 65535', 'error');
    return;
  }
  if (!sfuPort || sfuPort < 1024 || sfuPort > 65535) {
    showToast('SFU port must be between 1024 and 65535', 'error');
    return;
  }
  if (backendPort === sfuPort) {
    showToast('Backend and SFU ports must be different', 'error');
    return;
  }
  var config = {
    labName: document.getElementById('setting-lab-name').value,
    backendPort: backendPort,
    sfuPort: sfuPort,
    mongoUri: document.getElementById('setting-mongo-uri').value,
  };
  api.invoke('setup:save-config', config).then(function () {
    showToast('Settings saved. Restart services to apply port changes.', 'success');
  }).catch(function (err) {
    console.error('Failed to save settings:', err);
    showToast('Failed to save settings', 'error');
  });
}

// ====================================================================
// MongoDB Controls
// ====================================================================
function refreshMongoStatus() {
  return api.invoke('mongodb:status').then(function (status) {
    updateMongoUI(status);
  }).catch(function () {});
}

function updateMongoUI(status) {
  if (!status) return;
  var chip = document.getElementById('mongo-chip');
  var chipLabel = chip ? chip.querySelector('.chip-label') : null;
  var sourceEl = document.getElementById('mongo-source');
  var portEl = document.getElementById('mongo-port');
  var pidEl = document.getElementById('mongo-pid');
  var btnStart = document.getElementById('btn-mongo-start');
  var btnStop = document.getElementById('btn-mongo-stop');

  if (chipLabel) chipLabel.textContent = status.state || 'unknown';
  var chipMap = { running: 'chip-running', system: 'chip-system', starting: 'chip-starting', stopped: 'chip-stopped', error: 'chip-error', connecting: 'chip-connecting' };
  if (chip) chip.className = 'chip ' + (chipMap[status.state] || 'chip-stopped');

  // Update service card state too
  var stateMap = { system: 'running' };
  updateServiceCardState('mongo-card', stateMap[status.state] || status.state || 'stopped');

  if (sourceEl) sourceEl.textContent = 'Source: ' + (status.source === 'system' ? 'System MongoDB' : status.source === 'bundled' ? 'Bundled' : '—');
  if (portEl) portEl.textContent = 'Port: ' + (status.port || 27017);
  if (pidEl) pidEl.textContent = 'PID: ' + (status.pid || '—');

  if (btnStart) btnStart.style.display = (status.state === 'running' || status.state === 'system') ? 'none' : '';
  if (btnStop) btnStop.style.display = (status.state === 'running' && status.source !== 'system') ? '' : 'none';
}

function startMongo() {
  api.invoke('mongodb:start').then(function () { refreshMongoStatus(); }).catch(function (err) { console.error('Failed to start MongoDB:', err); });
}

function stopMongo() {
  showConfirm('Stop MongoDB', 'Are you sure you want to stop MongoDB? This will disconnect all services.', 'Stop', 'btn-danger').then(function (ok) {
    if (!ok) return;
    api.invoke('mongodb:stop').then(function () { refreshMongoStatus(); }).catch(function (err) { console.error('Failed to stop MongoDB:', err); });
  });
}

// ====================================================================
// Redis management
// ====================================================================
function refreshRedisStatus() {
  return api.invoke('redis:status').then(function (status) {
    updateRedisUI(status);
  }).catch(function () {});
}

function updateRedisUI(status) {
  if (!status) return;
  var chip = document.getElementById('redis-chip');
  var chipLabel = chip ? chip.querySelector('.chip-label') : null;
  var sourceEl = document.getElementById('redis-source');
  var portEl = document.getElementById('redis-port');
  var pidEl = document.getElementById('redis-pid');
  var btnStart = document.getElementById('btn-redis-start');
  var btnStop = document.getElementById('btn-redis-stop');

  if (chipLabel) chipLabel.textContent = status.state || 'unknown';
  var chipMap = { running: 'chip-running', system: 'chip-system', starting: 'chip-starting', stopped: 'chip-stopped', error: 'chip-error', unavailable: 'chip-stopped' };
  if (chip) chip.className = 'chip ' + (chipMap[status.state] || 'chip-stopped');

  var stateMap = { system: 'running', unavailable: 'stopped' };
  updateServiceCardState('redis-card', stateMap[status.state] || status.state || 'stopped');

  if (sourceEl) sourceEl.textContent = 'Source: ' + (status.source === 'system' ? 'System Redis' : status.source === 'bundled' ? 'Bundled' : status.source === 'wsl' ? 'WSL' : status.available === false ? 'Not installed' : '—');
  if (portEl) portEl.textContent = 'Port: ' + (status.port || 6379);
  if (pidEl) pidEl.textContent = 'PID: ' + (status.pid || '—');

  if (btnStart) btnStart.style.display = (status.state === 'running' || status.state === 'system') ? 'none' : '';
  if (btnStop) btnStop.style.display = (status.state === 'running' && !status.usingSystem) ? '' : 'none';
}

function startRedis() {
  api.invoke('redis:start').then(function () { refreshRedisStatus(); }).catch(function (err) { console.error('Failed to start Redis:', err); });
}

function stopRedis() {
  api.invoke('redis:stop').then(function () { refreshRedisStatus(); }).catch(function (err) { console.error('Failed to stop Redis:', err); });
}

// ====================================================================
// Nginx management
// ====================================================================
function refreshNginxStatus() {
  return api.invoke('nginx:status').then(function (status) {
    updateNginxUI(status);
  }).catch(function () {});
}

function updateNginxUI(status) {
  if (!status) return;
  var chip = document.getElementById('nginx-chip');
  var chipLabel = chip ? chip.querySelector('.chip-label') : null;
  var sourceEl = document.getElementById('nginx-source');
  var portEl = document.getElementById('nginx-port');
  var pidEl = document.getElementById('nginx-pid');
  var btnStart = document.getElementById('btn-nginx-start');
  var btnStop = document.getElementById('btn-nginx-stop');

  if (chipLabel) chipLabel.textContent = status.state || 'unknown';
  var chipMap = { running: 'chip-running', system: 'chip-system', starting: 'chip-starting', stopped: 'chip-stopped', error: 'chip-error', unavailable: 'chip-stopped' };
  if (chip) chip.className = 'chip ' + (chipMap[status.state] || 'chip-stopped');

  var stateMap = { system: 'running', unavailable: 'stopped' };
  updateServiceCardState('nginx-card', stateMap[status.state] || status.state || 'stopped');

  if (sourceEl) sourceEl.textContent = 'Source: ' + (status.source === 'system' ? 'System Nginx' : status.source === 'bundled' ? 'Bundled' : status.source === 'installed' ? 'Installed' : status.available === false ? 'Not installed' : '—');
  if (portEl) portEl.textContent = 'Port: ' + (status.port || 80);
  if (pidEl) pidEl.textContent = 'PID: ' + (status.pid || '—');

  if (btnStart) btnStart.style.display = (status.state === 'running' || status.state === 'system') ? 'none' : '';
  if (btnStop) btnStop.style.display = (status.state === 'running' && !status.usingSystem) ? '' : 'none';
}

function startNginx() {
  api.invoke('nginx:start').then(function () { refreshNginxStatus(); }).catch(function (err) { console.error('Failed to start Nginx:', err); });
}

function stopNginx() {
  api.invoke('nginx:stop').then(function () { refreshNginxStatus(); }).catch(function (err) { console.error('Failed to stop Nginx:', err); });
}

// ====================================================================
// Setup wizard
// ====================================================================
var _bootstrapResults = null;
var _isPackagedApp = false;

function checkAndShowWizard() {
  return api.invoke('setup:get-state').then(function (state) {
    _isPackagedApp = !!state.isPackaged;
    if (!state.setupComplete) {
      showWizard();
    } else {
      // Setup complete — show credentials and load network info
      loadCredentials();
      loadNetworkInfo();
    }
  });
}

function showWizard() {
  document.getElementById('setup-wizard').classList.remove('hidden');
  runPrereqChecks();
}

function runSetup() { showWizard(); }

function runPrereqChecks() {
  var list = document.getElementById('prereq-list');
  return api.invoke('bootstrap:check').then(function (results) {
    _bootstrapResults = results;

    var items;
    if (_isPackagedApp) {
      items = [
        { label: 'Node.js (bundled with installer)', ok: true },
        { label: 'npm (bundled with installer)', ok: true },
        { label: 'MongoDB ' + (results.mongodb.ok ? 'Connected' : 'NOT AVAILABLE'), ok: results.mongodb.ok,
          guidance: !results.mongodb.ok ? results.installGuidance && results.installGuidance.mongodb : null },
        { label: 'Backend port ' + (results.ports.backend ? 'available' : 'IN USE'), ok: results.ports.backend },
        { label: 'SFU port ' + (results.ports.sfu ? 'available' : 'IN USE'), ok: results.ports.sfu },
        { label: 'Network: ' + results.lanIp + ' (' + results.network.length + ' interface' + (results.network.length !== 1 ? 's' : '') + ')', ok: results.network.length > 0 },
      ];
    } else {
      items = [
        { label: 'Node.js ' + (results.node.ok ? results.node.version : 'NOT FOUND'), ok: results.node.ok,
          guidance: !results.node.ok ? results.installGuidance && results.installGuidance.nodejs : null },
        { label: 'npm ' + (results.npm && results.npm.ok ? 'v' + results.npm.version : 'NOT FOUND'), ok: results.npm && results.npm.ok,
          guidance: !(results.npm && results.npm.ok) ? results.installGuidance && results.installGuidance.nodejs : null },
        { label: 'MongoDB ' + (results.mongodb.ok ? 'Connected' : 'NOT AVAILABLE'), ok: results.mongodb.ok,
          guidance: !results.mongodb.ok ? results.installGuidance && results.installGuidance.mongodb : null },
        { label: 'Backend port ' + (results.ports.backend ? 'available' : 'IN USE'), ok: results.ports.backend },
        { label: 'SFU port ' + (results.ports.sfu ? 'available' : 'IN USE'), ok: results.ports.sfu },
        { label: 'Network: ' + results.lanIp + ' (' + results.network.length + ' interface' + (results.network.length !== 1 ? 's' : '') + ')', ok: results.network.length > 0 },
      ];
    }

    list.innerHTML = items.map(function (i) {
      var html = '<li class="check-item ' + (i.ok ? 'ok' : 'fail') + '"><span class="check-icon ' + (i.ok ? 'check-ok' : 'check-fail') + '">' + (i.ok ? '✅' : '❌') + '</span> ' + escapeHtml(i.label);
      if (i.guidance && i.guidance.downloadUrl) {
        html += ' <span class="check-download" data-url="' + escapeHtml(i.guidance.downloadUrl) + '">Download →</span>';
      }
      html += '</li>';
      return html;
    }).join('');

    list.querySelectorAll('.check-download[data-url]').forEach(function (el) {
      el.addEventListener('click', function () {
        api.invoke('app:open-external', el.getAttribute('data-url'));
      });
    });

    var missing = items.filter(function (i) { return !i.ok && i.guidance; });
    var guidanceEl = document.getElementById('install-guidance');
    var guidanceContent = document.getElementById('guidance-content');
    if (missing.length > 0) {
      guidanceEl.classList.remove('hidden');
      guidanceContent.innerHTML = missing.map(function (m) {
        var g = m.guidance;
        return '<div style="margin-bottom:8px;"><strong>' + escapeHtml(g.name) + ':</strong><ul style="margin:4px 0 0 16px;padding:0;">' +
          g.instructions.map(function (inst) { return '<li style="margin:2px 0;">' + escapeHtml(inst) + '</li>'; }).join('') +
          '</ul></div>';
      }).join('');
    } else {
      guidanceEl.classList.add('hidden');
    }

    document.getElementById('wizard-next-1').disabled = false;
    document.getElementById('wizard-lan-ip').value = results.lanIp;
  });
}

function wizardStep2() {
  document.getElementById('wizard-step-1').classList.add('hidden');
  document.getElementById('wizard-step-2').classList.remove('hidden');
}

function wizardBack1() {
  document.getElementById('wizard-step-2').classList.add('hidden');
  document.getElementById('wizard-step-1').classList.remove('hidden');
}

function wizardFinish() {
  document.getElementById('wizard-step-2').classList.add('hidden');
  document.getElementById('wizard-step-3').classList.remove('hidden');

  if (_isPackagedApp) {
    var stageLabels = {
      'check-npm': 'Runtime check (bundled)',
      'backend-deps': 'Backend dependencies (pre-bundled)',
      'frontend-deps': 'Frontend dependencies (pre-bundled)',
      'frontend-build': 'Frontend dashboard (pre-built)',
      'copy-dist': 'Copying dashboard files',
    };
    Object.keys(stageLabels).forEach(function (stage) {
      var el = document.querySelector('.stage-item[data-stage="' + stage + '"] .stage-label');
      if (el) el.textContent = stageLabels[stage];
    });
  }

  var config = {
    labName: document.getElementById('wizard-lab-name').value,
    backendPort: parseInt(document.getElementById('wizard-backend-port').value, 10) || 4000,
    sfuPort: parseInt(document.getElementById('wizard-sfu-port').value, 10) || 4002,
    mongoUri: document.getElementById('wizard-mongo-uri').value || 'mongodb://localhost:27017/labmonitor',
  };

  var bar = document.getElementById('wizard-progress-bar');
  var text = document.getElementById('wizard-progress-text');
  text.textContent = 'Starting setup...';
  bar.style.width = '5%';

  api.invoke('setup:run-first-setup', config).then(function (result) {
    if (result.ok) {
      text.textContent = '✅ Setup complete! Starting dashboard...';
      bar.style.width = '100%';
      setTimeout(function () {
        document.getElementById('setup-wizard').classList.add('hidden');
        refreshStatus();
        loadSettings();
        loadNetworkInfo();
        loadCredentials();
        showToast('LockStep is ready! Dashboard is starting...', 'success', 5000);
      }, 2000);
    } else {
      text.textContent = '❌ Setup failed';
      bar.style.width = '100%';
      bar.style.background = 'var(--error)';
      document.getElementById('wizard-error-box').classList.remove('hidden');
      document.getElementById('wizard-error-msg').textContent = result.error || 'Unknown error. Check logs for details.';
    }
  });
}

api.on('setup:progress', function (progress) {
  var bar = document.getElementById('wizard-progress-bar');
  var text = document.getElementById('wizard-progress-text');
  if (bar && progress.percent != null) bar.style.width = progress.percent + '%';
  if (text && progress.message) text.textContent = progress.message;

  var stageItem = document.querySelector('.stage-item[data-stage="' + progress.step + '"]');
  if (stageItem) {
    var icon = stageItem.querySelector('.stage-icon');
    var statusEl = stageItem.querySelector('.stage-status');
    stageItem.classList.remove('active', 'done', 'error');

    if (progress.status === 'running') {
      stageItem.classList.add('active');
      icon.textContent = '🔄';
      statusEl.textContent = 'In progress...';
    } else if (progress.status === 'done' || progress.status === 'skipped') {
      stageItem.classList.add('done');
      icon.textContent = '✅';
      statusEl.textContent = progress.status === 'skipped' ? 'Skipped' : 'Done';
    } else if (progress.status === 'error') {
      stageItem.classList.add('error');
      icon.textContent = '❌';
      statusEl.textContent = 'Failed';
    }
  }

  var depsLog = document.getElementById('deps-progress-log');
  if (depsLog && progress.message) {
    var line = document.createElement('div');
    line.textContent = '[' + progress.step + '] ' + progress.message;
    line.style.color = progress.status === 'error' ? 'var(--error)' : progress.status === 'done' ? 'var(--success)' : 'var(--text)';
    depsLog.appendChild(line);
    depsLog.scrollTop = depsLog.scrollHeight;
  }
});

function reinstallDeps() {
  var card = document.getElementById('deps-progress-card');
  var log = document.getElementById('deps-progress-log');
  if (card) card.classList.remove('hidden');
  if (log) log.innerHTML = '';

  api.invoke('setup:install-deps').then(function (result) {
    var line = document.createElement('div');
    if (result.ok) {
      line.textContent = '✅ All dependencies installed successfully!';
      line.style.color = 'var(--success)';
      line.style.fontWeight = '600';
      showToast('Dependencies installed successfully!', 'success');
    } else {
      line.textContent = '❌ Some errors occurred: ' + ((result.errors && result.errors.join('; ')) || result.error || 'Unknown');
      line.style.color = 'var(--error)';
      showToast('Dependency installation had errors', 'error');
    }
    if (log) log.appendChild(line);
  });
}

// ====================================================================
// System info
// ====================================================================
function loadSystemInfo() {
  return api.invoke('app:version').then(function (ver) {
    if (ver) {
      document.getElementById('version-label').textContent = 'v' + (ver.version || '1.0.0');
      document.getElementById('system-info').innerHTML = [
        'Platform: ' + ver.platform,
        'Electron: ' + ver.electron,
        'Node: ' + ver.node,
        'Version: ' + (ver.version || '1.0.0'),
      ].join(' &middot; ');
    }
  });
}

// ====================================================================
// Bind all event listeners
// ====================================================================
function bindEvents() {
  // Navigation
  document.querySelectorAll('.nav-item[data-page]').forEach(function (el) {
    el.addEventListener('click', function () {
      navigateTo(el.getAttribute('data-page'));
    });
  });

  // Service controls
  document.getElementById('btn-start-all').addEventListener('click', startAll);
  document.getElementById('btn-stop-all').addEventListener('click', stopAll);
  document.getElementById('btn-restart-all').addEventListener('click', restartAll);
  document.getElementById('btn-export-diag').addEventListener('click', exportDiagnostics);
  document.getElementById('btn-open-dashboard').addEventListener('click', openDashboard);
  document.getElementById('btn-install-service').addEventListener('click', installServices);
  document.getElementById('btn-uninstall-service').addEventListener('click', uninstallServices);

  // Service mode banner
  var svcBannerUninstall = document.getElementById('btn-svc-banner-uninstall');
  if (svcBannerUninstall) svcBannerUninstall.addEventListener('click', uninstallServices);

  // Service restart buttons
  document.getElementById('btn-restart-backend').addEventListener('click', function () { restartService('Backend'); });
  document.getElementById('btn-restart-sfu').addEventListener('click', function () { restartService('SFU'); });

  // MongoDB
  document.getElementById('btn-mongo-start').addEventListener('click', startMongo);
  document.getElementById('btn-mongo-stop').addEventListener('click', stopMongo);
  document.getElementById('btn-redis-start').addEventListener('click', startRedis);
  document.getElementById('btn-redis-stop').addEventListener('click', stopRedis);
  document.getElementById('btn-nginx-start').addEventListener('click', startNginx);
  document.getElementById('btn-nginx-stop').addEventListener('click', stopNginx);

  // Logs
  document.getElementById('btn-refresh-logs').addEventListener('click', refreshLogs);
  document.getElementById('btn-export-logs').addEventListener('click', exportLogs);
  document.getElementById('log-level-filter').addEventListener('change', refreshLogs);

  // Settings
  document.getElementById('btn-save-settings').addEventListener('click', saveSettings);
  document.getElementById('btn-run-setup').addEventListener('click', runSetup);
  document.getElementById('btn-reinstall-deps').addEventListener('click', reinstallDeps);
  document.getElementById('setting-auto-start').addEventListener('change', function () {
    toggleAutoStart(this.checked);
  });

  // Wizard buttons
  document.getElementById('wizard-recheck').addEventListener('click', runPrereqChecks);
  document.getElementById('wizard-next-1').addEventListener('click', wizardStep2);
  document.getElementById('wizard-back-1').addEventListener('click', wizardBack1);
  document.getElementById('wizard-finish').addEventListener('click', wizardFinish);

  // Confirmation modal
  document.getElementById('confirm-ok').addEventListener('click', function () { closeConfirm(true); });
  document.getElementById('confirm-cancel').addEventListener('click', function () { closeConfirm(false); });

  // Copy URL button
  document.getElementById('btn-copy-url').addEventListener('click', function () {
    var url = document.getElementById('network-url').textContent;
    if (url && url !== 'http://—:4000') {
      copyToClipboard(url, 'Dashboard URL');
      var btn = document.getElementById('btn-copy-url');
      btn.classList.add('copied');
      document.getElementById('copy-btn-text').textContent = '✅ Copied!';
      setTimeout(function () {
        btn.classList.remove('copied');
        document.getElementById('copy-btn-text').textContent = '📋 Copy URL';
      }, 2000);
    }
  });

  // Credential copy links
  document.querySelectorAll('.credential-copy[data-copy]').forEach(function (el) {
    el.addEventListener('click', function () {
      var targetId = el.getAttribute('data-copy');
      if (targetId === 'cred-password') {
        // Always copy the actual password, not the masked dots
        copyToClipboard(_credPasswordActual, 'Password');
      } else {
        var targetEl = document.getElementById(targetId);
        if (targetEl) copyToClipboard(targetEl.textContent, targetId.includes('username') ? 'Username' : 'Password');
      }
    });
  });

  // Password show/hide toggle
  var pwToggle = document.getElementById('cred-password-toggle');
  if (pwToggle) {
    pwToggle.addEventListener('click', togglePasswordVisibility);
  }
}

// ====================================================================
// Init
// ====================================================================
function init() {
  setSplashStatus('Loading components...');
  bindEvents();

  setSplashStatus('Connecting to services...');
  loadSystemInfo()
    .then(function () {
      setSplashStatus('Checking service status...');
      return refreshStatus();
    })
    .then(function () { return refreshMongoStatus(); })
    .then(function () { return refreshRedisStatus(); })
    .then(function () { return refreshNginxStatus(); })
    .then(function () {
      setSplashStatus('Loading settings...');
      return loadSettings();
    })
    .then(function () { return loadNetworkInfo(); })
    .then(function () {
      setSplashStatus('Ready!');
      return checkAndShowWizard();
    })
    .then(function () {
      // Fade out splash after small delay
      setTimeout(hideSplash, 400);
    })
    .catch(function (err) {
      console.error('Init error:', err);
      setSplashStatus('Error during initialization');
      setTimeout(hideSplash, 1500);
    });

  // Poll status
  setInterval(refreshStatus, 5000);
  setInterval(refreshMongoStatus, 10000);
  setInterval(refreshRedisStatus, 15000);
  setInterval(refreshNginxStatus, 15000);
}

document.addEventListener('DOMContentLoaded', init);
