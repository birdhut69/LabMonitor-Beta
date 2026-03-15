// WebRTC Broadcast Receiver

// Debug mode: only show frame counters, proxy status and debug overlays
// when BROADCAST_DEBUG env var is set or Electron is in dev mode.
const _BROADCAST_DEBUG = (() => {
  try {
    if (window.electronAPI && typeof window.electronAPI.isDebugMode === 'function') return window.electronAPI.isDebugMode();
    // Fallback: check if running from source (not packaged)
    if (typeof process !== 'undefined' && process.env) return process.env.NODE_ENV === 'development' || process.env.BROADCAST_DEBUG === '1';
  } catch (_) {}
  return false;
})();

// Filter out TURN entries with empty username or credential — these cause
// RTCPeerConnection to throw "ICE server parsing failed: TURN server with
// empty username or password".
function filterIceServers(servers) {
  if (!Array.isArray(servers)) return servers;
  return servers.filter(s => {
    const urls = Array.isArray(s.urls) ? s.urls.join(',') : (s.urls || '');
    if (/^turn/i.test(urls)) {
      return s.username && s.credential;
    }
    return true; // keep STUN and others as-is
  });
}

let peerConnection = null;
let signalingWs = null;
let broadcastParams = null;
let statsInterval = null;
let connectionTimeout = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 3;
let broadcastWs = null; // fallback for non-WebRTC screen-data
let sfuSocket = null;
let sfuConsumerTransport = null;
let sfuConsumer = null;
let mediasoupDevice = null;
// Module-scope SFU state for recovery routines
let sfuCurrentProducerId = null;
let sfuRecvTransportId = null;
let forcedProxy = false;
let __firstFrameAckSent = false;
// Capture throttling state (can be controlled from main via IPC)
let agentCaptureFps = null;
let _captureFpsDebounce = null;
const AGENT_CAPTURE_MIN_FPS = 1;
const AGENT_CAPTURE_MAX_FPS = 60;

// ── Chat & Hand-raise state ──
let _chatOpen = false;
let _handRaised = false;
let _chatUnread = 0;
let _myDeviceId = null; // set during initBroadcast
let _myDeviceName = null; // friendly device name for chat display

// ── Reconnection state ──
let _reconnectTimer = null;
let _reconnectAttempt = 0;
const MAX_WS_RECONNECT_ATTEMPTS = Infinity; // Never give up — keep reconnecting while broadcast is active on server
let _broadcastStopping = false; // flag: intentional stop in progress (skip reconnect)
let _sfuWaitingForProducer = false; // SFU connected but producer not yet available — WS fallback active, waiting for newProducer
let _wsKeepAliveInterval = null; // keepalive ping for direct WS connections
let _sfuKeepAliveInterval = null; // keepalive ping for SFU socket.io connections

/**
 * Start sending application-level keepalive pings on a WebSocket.
 * Browser WebSocket API handles protocol-level pong automatically, but we also
 * send JSON pings so the server's `updateActivity()` gets called.
 */
function _startWsKeepAlive(ws) {
  _stopWsKeepAlive();
  _wsKeepAliveInterval = setInterval(() => {
    try {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
      } else {
        _stopWsKeepAlive();
      }
    } catch (_) {}
  }, 25000); // every 25s — within server's 30s heartbeat window
}

function _stopWsKeepAlive() {
  if (_wsKeepAliveInterval) {
    clearInterval(_wsKeepAliveInterval);
    _wsKeepAliveInterval = null;
  }
}

/**
 * Start sending keepalive pings on the SFU socket.io connection.
 * Socket.IO has its own ping/pong, but an application-level heartbeat
 * prevents intermediate proxies / NAT from dropping the connection.
 */
function _startSfuKeepAlive(socket) {
  _stopSfuKeepAlive();
  _sfuKeepAliveInterval = setInterval(() => {
    try {
      if (socket && socket.connected) {
        socket.emit('keepalive', { ts: Date.now() });
      } else {
        _stopSfuKeepAlive();
      }
    } catch (_) {}
  }, 20000); // every 20s
}

function _stopSfuKeepAlive() {
  if (_sfuKeepAliveInterval) {
    clearInterval(_sfuKeepAliveInterval);
    _sfuKeepAliveInterval = null;
  }
}

// Clean up WS fallback connections when a late SFU consume succeeds.
// This switches the agent from WS proxy/direct mode back to SFU streaming.
function _cleanupWsFallbackForSfuSwitch() {
  console.log('🔄 Cleaning up WS fallback for SFU switch...');
  // Close direct WS fallback if open
  try {
    if (broadcastWs && broadcastWs.readyState === WebSocket.OPEN) {
      broadcastWs.close();
      console.log('📴 Closed direct WS fallback (switching to SFU)');
    }
    broadcastWs = null;
  } catch (_) {}
  _stopWsKeepAlive();
  // Close signaling proxy if active
  try {
    if (signalingWs) {
      if (typeof signalingWs.close === 'function') signalingWs.close();
      signalingWs = null;
      console.log('📴 Closed signaling proxy (switching to SFU)');
    }
  } catch (_) {}
  // Hide WS image overlay so the SFU <video> element shows through
  try {
    const imgEl = document.getElementById('remote-image');
    if (imgEl) { imgEl.style.display = 'none'; imgEl.src = ''; }
  } catch (_) {}
}

// Respond to main-process SFU probes: attempt a quick check and notify main of status
try {
  if (window && window.electronAPI && window.electronAPI.onProbeSfu) {
    window.electronAPI.onProbeSfu(() => {
      (async () => {
        try {
          const sid = (typeof broadcastParams !== 'undefined' && broadcastParams) ? broadcastParams.sessionId : null;
          // If we already have a connected SFU socket, report success immediately
          if (typeof sfuSocket !== 'undefined' && sfuSocket && sfuSocket.connected) {
            try { if (window && window.electronAPI && window.electronAPI.notifySfuStatus) window.electronAPI.notifySfuStatus({ success: true, sessionId: sid }); } catch(_) {}
            return;
          }

          // If no socket exists, attempt a light-weight one-time connect probe
          if (typeof sfuSocket === 'undefined' || !sfuSocket) {
            try { if (window && window.electronAPI && window.electronAPI.notifySfuStatus) window.electronAPI.notifySfuStatus({ success: false, reason: 'no_socket', sessionId: sid }); } catch(_) {}
            return;
          }

          // Attach temporary listeners to detect quick connect/connect_error
          let reacted = false;
          const onConnect = () => {
            reacted = true;
            try { if (window && window.electronAPI && window.electronAPI.notifySfuStatus) window.electronAPI.notifySfuStatus({ success: true, sessionId: sid }); } catch(_) {}
            cleanup();
          };
          const onErr = (err) => {
            reacted = true;
            try { if (window && window.electronAPI && window.electronAPI.notifySfuStatus) window.electronAPI.notifySfuStatus({ success: false, reason: String(err && err.message ? err.message : err), sessionId: sid }); } catch(_) {}
            cleanup();
          };
          const cleanup = () => {
            try { sfuSocket.off && sfuSocket.off('connect', onConnect); } catch(_) {}
            try { sfuSocket.off && sfuSocket.off('connect_error', onErr); } catch(_) {}
          };

          sfuSocket.once && sfuSocket.once('connect', onConnect);
          sfuSocket.once && sfuSocket.once('connect_error', onErr);

          // Trigger a connect attempt if not already connecting
          try { if (!sfuSocket.connected) sfuSocket.connect && sfuSocket.connect(); } catch (_) {}

          // Timeout after short window
          setTimeout(() => {
            if (!reacted) {
              try { if (window && window.electronAPI && window.electronAPI.notifySfuStatus) window.electronAPI.notifySfuStatus({ success: false, reason: 'probe_timeout', sessionId: sid }); } catch(_) {}
              cleanup();
            }
          }, 3000);
        } catch (e) {
          try { if (window && window.electronAPI && window.electronAPI.notifySfuStatus) window.electronAPI.notifySfuStatus({ success: false, reason: String(e) }); } catch(_) {}
        }
      })();
    });
  }
} catch (e) { console.warn('probe-sfu handler setup failed:', e); }

/**
 * Show a teacher comment/message as a floating overlay on the broadcast screen.
 * The overlay fades out after 8 seconds. Also adds to the chat panel.
 */
function showTeacherComment(messageObj) {
  try {
    const text = (messageObj.message && typeof messageObj.message === 'object')
      ? (messageObj.message.text || JSON.stringify(messageObj.message))
      : (messageObj.message || '');
    if (!text) return;

    // Create or reuse container
    let container = document.getElementById('teacher-comments-overlay');
    if (!container) {
      container = document.createElement('div');
      container.id = 'teacher-comments-overlay';
      container.style.cssText = 'position:fixed;bottom:70px;left:50%;transform:translateX(-50%);z-index:99999;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none;max-width:80%;';
      document.body.appendChild(container);
    }

    const bubble = document.createElement('div');
    bubble.style.cssText = 'background:rgba(0,0,0,0.85);color:#fff;padding:12px 24px;border-radius:12px;font-size:18px;font-family:sans-serif;max-width:100%;word-break:break-word;box-shadow:0 4px 12px rgba(0,0,0,0.3);opacity:1;transition:opacity 1s ease;';
    const sender = messageObj.senderName || (messageObj.message && messageObj.message.sender) || 'Teacher';
    // Escape sender name to prevent XSS via malicious device names
    const escapedSender = String(sender).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    bubble.innerHTML = '<strong style="color:#90caf9;">' + escapedSender + ':</strong> ' + String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    container.appendChild(bubble);

    setTimeout(() => { bubble.style.opacity = '0'; }, 7000);
    setTimeout(() => { try { container.removeChild(bubble); } catch (_) {} }, 8000);

    while (container.children.length > 5) {
      try { container.removeChild(container.firstChild); } catch (_) {}
    }
  } catch (e) {
    console.error('showTeacherComment error:', e);
  }
}

/**
 * Add a message to the chat panel.
 */
function addChatMessage(msg) {
  try {
    const container = document.getElementById('chat-messages');
    if (!container) return;

    // Remove empty state
    const empty = container.querySelector('.chat-empty');
    if (empty) empty.remove();

    const senderType = msg.senderType || 'student';
    const senderName = msg.senderName || 'Student';
    const text = msg.message || '';
    const timestamp = msg.timestamp || Date.now();
    const senderId = msg.senderId || '';
    const isSelf = senderId === _myDeviceId;
    const isTeacher = senderType === 'teacher';

    const div = document.createElement('div');
    div.className = 'chat-msg ' + (isTeacher ? 'teacher' : (isSelf ? 'student-self' : 'student-other'));

    let html = '';
    if (!isSelf) {
      html += '<div class="sender-name">' + (isTeacher ? '👨‍🏫 ' : '') + String(senderName).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') + '</div>';
    }
    html += '<div>' + String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') + '</div>';
    html += '<div class="msg-time">' + new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '</div>';
    div.innerHTML = html;

    container.appendChild(div);
    container.scrollTop = container.scrollHeight;

    // Update unread badge if chat is closed
    if (!_chatOpen) {
      _chatUnread++;
      const badge = document.getElementById('chat-badge');
      if (badge) {
        badge.textContent = _chatUnread;
        badge.style.display = 'flex';
      }
    }

    // Limit to last 100 messages
    while (container.children.length > 100) {
      try { container.removeChild(container.firstChild); } catch (_) {}
    }
  } catch (e) {
    console.error('addChatMessage error:', e);
  }
}

/**
 * Toggle the chat panel open/closed.
 */
function toggleChatPanel() {
  _chatOpen = !_chatOpen;
  const panel = document.getElementById('chat-panel');
  const bar = document.getElementById('bottom-bar');
  const btn = document.getElementById('btn-chat');
  if (panel) panel.style.display = _chatOpen ? 'flex' : 'none';
  if (bar) bar.classList.toggle('always-show', _chatOpen);
  if (_chatOpen) {
    _chatUnread = 0;
    const badge = document.getElementById('chat-badge');
    if (badge) badge.style.display = 'none';
    // Focus input so user can type immediately
    setTimeout(() => {
      const input = document.getElementById('chat-input');
      if (input) {
        input.focus();
        input.click(); // Ensure focus is acquired on all platforms
      }
    }, 150);
    // Scroll to bottom
    const msgs = document.getElementById('chat-messages');
    if (msgs) msgs.scrollTop = msgs.scrollHeight;
  } else {
    // Blur chat input when closing panel so keyboard blocking resumes
    const input = document.getElementById('chat-input');
    if (input) input.blur();
  }
}

/**
 * Send a chat message from the student.
 */
async function sendChatMessage() {
  const input = document.getElementById('chat-input');
  const sendBtn = document.getElementById('btn-send-chat');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;

  // PIN format: only slash-based commands are treated as PIN exit attempts.
  //   /pin 1234  or  /PIN 1234   → "/pin" + space + digits
  //   /1234                       → "/" + digits (shorthand)
  // Bare numbers (e.g. "1234") are sent as normal chat messages.
  const pinCommandMatch = text.match(/^\/pin\s+(.+)$/i);
  const slashDigitsMatch = !pinCommandMatch ? text.match(/^\/(\d{4,})$/) : null;
  const pinValue = pinCommandMatch ? pinCommandMatch[1].trim()
                 : slashDigitsMatch ? slashDigitsMatch[1]
                 : null;
  const isPinAttempt = !!pinValue;
  const pinToValidate = pinValue;
  const exitPin = broadcastParams && broadcastParams.exitPin ? broadcastParams.exitPin.toString() : null;
  
  if (isPinAttempt) {
    // Resolve backend URL: prefer broadcastParams, then IPC fallback
    let resolvedBackendUrl = (broadcastParams && broadcastParams.backendUrl)
      ? broadcastParams.backendUrl.replace(/\/$/, '')
      : '';
    if (!resolvedBackendUrl && window.electronAPI && window.electronAPI.getBackendUrl) {
      try { resolvedBackendUrl = (await window.electronAPI.getBackendUrl() || '').replace(/\/$/, ''); } catch (_) {}
    }
    const sessionId = broadcastParams && broadcastParams.sessionId;

    // Validate PIN: try server first, then local fallback
    let pinValid = false;
    let serverReached = false;
    if (resolvedBackendUrl && sessionId) {
      try {
        const resp = await fetch(`${resolvedBackendUrl}/api/broadcast/validate-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, pin: pinToValidate })
        });
        if (resp.ok) {
          const result = await resp.json();
          pinValid = result.valid === true;
          serverReached = true;
        }
      } catch (e) {
        console.warn('Server PIN validation unreachable, using local fallback:', e.message);
      }
    }
    // Local fallback only when server is unreachable
    if (!serverReached && exitPin) {
      pinValid = pinToValidate === exitPin;
    }

    if (pinValid) {
      // Correct PIN - exit broadcast
      console.log('✅ Correct PIN entered - exiting broadcast');
      
      // Add system message showing successful PIN entry
      addChatMessage({
        senderType: 'system',
        senderName: 'System',
        message: `${_myDeviceName || _myDeviceId || 'Student'} entered correct PIN and exited the broadcast`,
        timestamp: Date.now()
      });
      
      // Clear input
      input.value = '';
      if (sendBtn) sendBtn.disabled = true;
      
      // Notify teacher via chat of exit
      try {
        const exitMsg = {
          type: 'broadcast-chat',
          senderName: 'System',
          senderType: 'system',
          message: `📤 ${_myDeviceName || _myDeviceId || 'Student'} exited using correct PIN`,
          timestamp: Date.now(),
          isSystem: true
        };
        if (broadcastWs && broadcastWs.readyState === 1) {
          broadcastWs.send(JSON.stringify(exitMsg));
        } else if (window.electronAPI && window.electronAPI.sendBroadcastProxy) {
          window.electronAPI.sendBroadcastProxy(exitMsg);
        }
      } catch (e) {
        console.warn('Failed to notify exit:', e);
      }
      
      // Exit broadcast after short delay to show message
      setTimeout(() => {
        stopBroadcast();
        if (window.electronAPI && window.electronAPI.broadcastEnded) {
          window.electronAPI.broadcastEnded({ reason: 'pin-exit' });
        }
      }, 500);
      return;
    } else {
      // Wrong PIN attempt - show error and log
      console.warn('❌ Wrong PIN attempt:', text);
      
      // Add system message for failed attempt
      addChatMessage({
        senderType: 'system',
        senderName: 'System',
        message: `❌ Wrong PIN entered (attempt by ${_myDeviceName || _myDeviceId || 'Student'})`,
        timestamp: Date.now()
      });
      
      // Notify teacher of failed PIN attempt
      try {
        const failMsg = {
          type: 'broadcast-chat',
          senderName: 'System',
          senderType: 'system',
          message: `⚠️ PIN entry failed for ${_myDeviceName || _myDeviceId || 'Student'}`,
          timestamp: Date.now(),
          isSystem: true
        };
        if (broadcastWs && broadcastWs.readyState === 1) {
          broadcastWs.send(JSON.stringify(failMsg));
        } else if (window.electronAPI && window.electronAPI.sendBroadcastProxy) {
          window.electronAPI.sendBroadcastProxy(failMsg);
        }
      } catch (e) {
        console.warn('Failed to notify PIN attempt:', e);
      }
      
      // Clear input and show error
      input.value = '';
      if (sendBtn) sendBtn.disabled = true;
      input.placeholder = 'Wrong PIN! Try /1234...';
      setTimeout(() => {
        input.placeholder = 'Type /PIN to exit or chat here...';
      }, 3000);
      input.focus();
      return;
    }
  }

  // Normal chat message (not a PIN attempt)
  // Enforce max length
  const message = text.substring(0, 500);

  const msg = {
    type: 'broadcast-chat',
    senderName: _myDeviceName || _myDeviceId || 'Student',
    message: message,
    timestamp: Date.now()
  };

  // Try all available WebSocket connections
  let sent = false;
  if (broadcastWs && broadcastWs.readyState === 1) {
    try { broadcastWs.send(JSON.stringify(msg)); sent = true; } catch (_) {}
  }
  if (!sent && signalingWs && signalingWs.readyState === 1) {
    try { signalingWs.send(JSON.stringify(msg)); sent = true; } catch (_) {}
  }
  if (!sent && window.electronAPI && window.electronAPI.sendBroadcastProxy) {
    try { window.electronAPI.sendBroadcastProxy(msg); sent = true; } catch (_) {}
  }

  if (sent) {
    // Add to local chat immediately
    addChatMessage({
      senderType: 'student',
      senderName: _myDeviceName || _myDeviceId || 'You',
      senderId: _myDeviceId,
      message: message,
      timestamp: Date.now()
    });
    input.value = '';
    if (sendBtn) sendBtn.disabled = true;
    // Re-focus input for rapid follow-up messages
    input.focus();
  } else {
    // Visual feedback: flash input red briefly to indicate send failure
    input.style.background = '#ffebee';
    setTimeout(() => { input.style.background = ''; }, 800);
  }
}

/**
 * Toggle hand raise — sends hand-raise or hand-lower to server.
 */
function toggleHandRaise() {
  _handRaised = !_handRaised;
  const btn = document.getElementById('btn-raise-hand');
  if (btn) {
    btn.classList.toggle('active', _handRaised);
    btn.querySelector('.action-label').textContent = _handRaised ? 'Hand Raised' : 'Raise Hand';
  }

  const msg = {
    type: _handRaised ? 'hand-raise' : 'hand-lower',
    studentName: _myDeviceName || _myDeviceId || 'Student',
    timestamp: Date.now()
  };

  // Send via available WS
  if (broadcastWs && broadcastWs.readyState === 1) {
    try { broadcastWs.send(JSON.stringify(msg)); } catch (_) {}
  } else if (signalingWs && signalingWs.readyState === 1) {
    try { signalingWs.send(JSON.stringify(msg)); } catch (_) {}
  } else if (window.electronAPI && window.electronAPI.sendBroadcastProxy) {
    try { window.electronAPI.sendBroadcastProxy(msg); } catch (_) {}
  }
}

/**
 * Show a toast notification when another student raises/lowers hand.
 */
function showHandToast(name, raised) {
  try {
    const toast = document.createElement('div');
    toast.className = 'hand-toast';
    toast.textContent = raised ? `✋ ${name} raised their hand` : `${name} lowered their hand`;
    document.body.appendChild(toast);
    setTimeout(() => { try { document.body.removeChild(toast); } catch (_) {} }, 4000);
  } catch (_) {}
}

/**
 * Handle broadcast-chat message received from server.
 */
function handleBroadcastChatMessage(message) {
  // Add to chat panel
  addChatMessage(message);
  // Also show teacher messages as overlay
  if (message.senderType === 'teacher') {
    showTeacherComment(message);
  }
}

/**
 * Handle hand raise/lower messages for other students.
 */
function handleHandRaiseMessage(message) {
  showHandToast(message.studentName || 'A student', true);
}

function handleHandLowerMessage(message) {
  showHandToast(message.studentName || 'A student', false);
}

function handleHandLowerAll() {
  _handRaised = false;
  const btn = document.getElementById('btn-raise-hand');
  if (btn) {
    btn.classList.remove('active');
    btn.querySelector('.action-label').textContent = 'Raise Hand';
  }
  showHandToast('Teacher', false);
}

// Set up Enter key for chat input + focus/blur keyboard management
document.addEventListener('DOMContentLoaded', () => {
  const input = document.getElementById('chat-input');
  const sendBtn = document.getElementById('btn-send-chat');
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        sendChatMessage();
      }
      // Prevent broadcast keyboard shortcuts when typing in chat
      e.stopPropagation();
    });

    // Enable/disable send button based on input content
    input.addEventListener('input', () => {
      if (sendBtn) {
        sendBtn.disabled = !input.value.trim();
      }
    });

    // When chat input gains focus, ensure typing is allowed
    input.addEventListener('focus', () => {
      input.dataset.focused = 'true';
    });

    // When chat input loses focus, clear focused flag
    input.addEventListener('blur', () => {
      input.dataset.focused = '';
    });
  }
  // Initially disable send button
  if (sendBtn) sendBtn.disabled = true;
});

// ── Reconnection UI helpers ──
function showReconnectToast(text) {
  try {
    const toast = document.getElementById('reconnect-toast');
    const toastText = document.getElementById('reconnect-toast-text');
    if (toast) { toast.style.display = 'flex'; }
    if (toastText) { toastText.textContent = text || 'Reconnecting...'; }
  } catch (_) {}
}

function hideReconnectToast() {
  try {
    const toast = document.getElementById('reconnect-toast');
    if (toast) { toast.style.display = 'none'; }
  } catch (_) {}
}

/**
 * Attempt to reconnect the broadcast WebSocket after an unexpected close.
 * Uses exponential backoff. If all attempts fail, notifies main process.
 */
function attemptBroadcastReconnect(reason) {
  if (_broadcastStopping) {
    console.log('Reconnect skipped — broadcast is intentionally stopping');
    return;
  }
  if (!broadcastParams) {
    console.log('Reconnect skipped — no broadcastParams available');
    stopBroadcast();
    if (window.electronAPI && window.electronAPI.broadcastEnded) {
      window.electronAPI.broadcastEnded({ reason: reason || 'no-params' });
    }
    return;
  }
  if (_reconnectAttempt >= MAX_WS_RECONNECT_ATTEMPTS) {
    // With Infinity this never triggers, but kept for safety
    console.error('❌ Max reconnect attempts reached — giving up');
    hideReconnectToast();
    stopBroadcast();
    if (window.electronAPI && window.electronAPI.broadcastEnded) {
      window.electronAPI.broadcastEnded({ reason: 'max-reconnect-failed' });
    }
    return;
  }

  _reconnectAttempt++;
  // Reset attempt counter every 10 attempts to keep backoff from growing unbounded
  if (_reconnectAttempt > 10) _reconnectAttempt = 1;
  const delay = Math.min(1000 * Math.pow(1.5, _reconnectAttempt - 1), 15000); // max 15s backoff
  console.log(`🔄 Reconnect attempt ${_reconnectAttempt}/${MAX_WS_RECONNECT_ATTEMPTS} in ${Math.round(delay)}ms (reason: ${reason})`);

  try { updateLoadingText(`Connection lost — reconnecting (${_reconnectAttempt}/${MAX_WS_RECONNECT_ATTEMPTS})...`); } catch (_) {}
  showReconnectToast(`Reconnecting (${_reconnectAttempt}/${MAX_WS_RECONNECT_ATTEMPTS})...`);

  if (_reconnectTimer) clearTimeout(_reconnectTimer);
  _reconnectTimer = setTimeout(async () => {
    try {
      const { sessionId, backendUrl, deviceId } = broadcastParams;
      if (!sessionId || !backendUrl || !deviceId) {
        console.error('Missing broadcast params for reconnect');
        return;
      }
      console.log(`🔁 Reconnecting to broadcast WS for session ${sessionId}...`);

      // Include auth token in reconnect URL for authenticated connections
      const tokenParam = broadcastParams && broadcastParams.wsToken
        ? `&token=${encodeURIComponent(broadcastParams.wsToken)}`
        : '';
      // Try broadcast WS first (most reliable path for frame data)
      const wsUrl = backendUrl.replace(/^http/i, 'ws') + `/broadcast?broadcastId=${sessionId}&type=student&deviceId=${deviceId}${tokenParam}`;
      try {
        const ws = await connectWebSocket(wsUrl, 8000);
        // Success — clear reconnect state
        _reconnectAttempt = 0;
        console.log('✅ Reconnected to broadcast WS');
        try { updateLoadingText('Reconnected!'); } catch (_) {}
        hideReconnectToast();

        // Re-wire as broadcastWs (same handler logic as tryConnectBroadcastWs)
        broadcastWs = ws;
        broadcastWs.onmessage = _broadcastWsOnMessage;
        _startWsKeepAlive(broadcastWs); // start keepalive pings after reconnect
        broadcastWs.onerror = (err) => {
          console.error('❌ Broadcast WS error (reconnected):', err);
        };
        broadcastWs.onclose = (ev) => {
          console.log('📴 Broadcast WS closed (reconnected), code:', ev && ev.code);
          _stopWsKeepAlive();
          attemptBroadcastReconnect('ws-closed-again');
        };

        // Hide loading after short delay
        setTimeout(() => { try { hideLoadingScreen(); } catch (_) {} }, 500);
        return;
      } catch (wsErr) {
        console.warn(`Broadcast WS reconnect failed: ${wsErr && wsErr.message ? wsErr.message : wsErr}`);
        // Try again via recursive call
        attemptBroadcastReconnect('ws-reconnect-failed');
      }
    } catch (e) {
      console.error('Reconnect handler error:', e);
      attemptBroadcastReconnect('reconnect-error');
    }
  }, delay);
}

/**
 * Reset reconnection state — call when successfully connected or intentionally stopping.
 */
function resetReconnectState() {
  _reconnectAttempt = 0;
  if (_reconnectTimer) {
    clearTimeout(_reconnectTimer);
    _reconnectTimer = null;
  }
}

// Listen for main instructing an immediate proxy fallback (e.g. SFU timeout)
if (window && window.electronAPI && window.electronAPI.onForceProxy) {
  window.electronAPI.onForceProxy((info) => {
    console.log('➡️ Received force-proxy instruction from main:', info);
    forcedProxy = true;
    try {
      if (sfuSocket) {
        try { sfuSocket.close(); } catch (_) {}
        sfuSocket = null;
      }
    } catch (e) { console.warn('Error closing SFU socket when forcing proxy:', e); }
    try { updateLoadingText('Switching to proxy fallback...'); } catch (_) {}
    try { updateStatusIndicator({ proxy: 'forced', reason: info && info.reason }); } catch (_) {}
  });
}

// Listen for late broadcastToken update (e.g. START_BROADCAST command arrived after auto-poll)
// If SFU failed auth previously, retry with the new token
if (window && window.electronAPI && window.electronAPI.onUpdateBroadcastToken) {
  window.electronAPI.onUpdateBroadcastToken((info) => {
    console.log('🔑 Received updated broadcastToken from main');
    if (info && info.broadcastToken && broadcastParams) {
      broadcastParams.broadcastToken = info.broadcastToken;
      // If we were forced to proxy due to SFU auth failure, retry SFU connection
      if (forcedProxy && broadcastParams.sfu && broadcastParams.sfuUrl) {
        console.log('🔄 Retrying SFU connection with new token...');
        forcedProxy = false;
        const sfuUrl = broadcastParams.sfuUrl || (() => {
          try {
            const b = new URL(broadcastParams.backendUrl);
            return b.protocol === 'https:' ? broadcastParams.backendUrl?.replace(/:\d+$/, ':4003') : broadcastParams.backendUrl?.replace(/:\d+$/, ':4002');
          } catch (_) { return broadcastParams.backendUrl?.replace(/:\d+$/, ':4002'); }
        })();
        if (sfuUrl) {
          connectToSfuAndConsume(sfuUrl, broadcastParams.sessionId)
            .then(() => console.log('✅ SFU retry with new token succeeded'))
            .catch(err => {
              console.warn('❌ SFU retry with new token failed:', err.message);
              forcedProxy = true;
            });
        }
      }
    }
  });
}

// Listen for capture-FPS control from main process and apply debounced changes
if (window && window.electronAPI && window.electronAPI.onSetCaptureFps) {
  window.electronAPI.onSetCaptureFps((payload) => {
    try {
      const fps = payload && typeof payload.fps === 'number' ? payload.fps : (payload && payload.fps ? Number(payload.fps) : null);
      const reason = payload && payload.reason ? String(payload.reason) : 'unknown';
      const cpu = payload && typeof payload.cpu === 'number' ? payload.cpu : null;

      if (fps === null || Number.isNaN(fps)) {
        console.log('agent:onSetCaptureFps received null/invalid fps — clearing throttle');
        agentCaptureFps = null;
      } else {
        // clamp to sensible bounds
        const clamped = Math.max(AGENT_CAPTURE_MIN_FPS, Math.min(AGENT_CAPTURE_MAX_FPS, Math.floor(fps)));
        agentCaptureFps = clamped;
        console.log('agent:onSetCaptureFps -> requested', fps, 'applied', clamped, 'reason:', reason, 'cpu:', cpu);
      }

      // Debounce notifications so rapid toggles don't thrash capture loops
      if (_captureFpsDebounce) clearTimeout(_captureFpsDebounce);
      _captureFpsDebounce = setTimeout(() => {
        window.agentCaptureConfig = { fps: agentCaptureFps, reason, cpu, appliedAt: Date.now() };
        try { window.dispatchEvent(new CustomEvent('agent:capture-fps-changed', { detail: window.agentCaptureConfig })); } catch (e) {}
        // Update visual indicator if present
        try { updateStatusIndicator({ proxy: forcedProxy ? 'proxy' : 'sfu', lastFrame: Date.now() }); } catch (e) {}
        _captureFpsDebounce = null;
      }, 200);
    } catch (e) {
      console.error('Error handling onSetCaptureFps:', e);
    }
  });
}

// Listen for PIN hint (when ESC is pressed but can't exit)
if (window && window.electronAPI && window.electronAPI.onShowPinHint) {
  window.electronAPI.onShowPinHint((data) => {
    showPinHintNotification(data);
  });
}

// Show subtle hint that PIN is required
function showPinHintNotification(data = {}) {
  const message = (data && typeof data.message === 'string' && data.message.trim())
    ? data.message.trim()
    : 'Press Esc 3 times to enter the teacher PIN';

  // Remove existing hint if any
  const existingHint = document.getElementById('pin-hint-notification');
  if (existingHint) existingHint.remove();
  
  const hint = document.createElement('div');
  hint.id = 'pin-hint-notification';
  hint.textContent = `🔐 ${message}`;
  hint.style.cssText = `
    position: fixed;
    bottom: 60px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(233, 69, 96, 0.9);
    color: white;
    padding: 12px 24px;
    border-radius: 8px;
    font-size: 14px;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    z-index: 9999;
    animation: fadeInOut 3s ease-in-out forwards;
    box-shadow: 0 4px 15px rgba(0,0,0,0.3);
  `;
  
  // Add animation style if not exists
  if (!document.getElementById('pin-hint-style')) {
    const style = document.createElement('style');
    style.id = 'pin-hint-style';
    style.textContent = `
      @keyframes fadeInOut {
        0% { opacity: 0; transform: translateX(-50%) translateY(20px); }
        15% { opacity: 1; transform: translateX(-50%) translateY(0); }
        85% { opacity: 1; transform: translateX(-50%) translateY(0); }
        100% { opacity: 0; transform: translateX(-50%) translateY(-20px); }
      }
    `;
    document.head.appendChild(style);
  }
  
  document.body.appendChild(hint);
  
  // Remove after animation
  setTimeout(() => {
    try { hint.remove(); } catch (e) {}
  }, 3000);
}

// Backup: Listen for keyboard shortcuts in the window itself
// This acts as a fallback if globalShortcut doesn't work
document.addEventListener('keydown', (e) => {
  // Ctrl+Shift+E or Cmd+Shift+E - request PIN dialog
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'e') {
    console.log('🔐 Keyboard shortcut Ctrl+Shift+E detected in renderer');
    e.preventDefault();
    // Send to main process to show PIN dialog
    if (window.electronAPI && window.electronAPI.requestPinDialog) {
      window.electronAPI.requestPinDialog();
    }
  }
  
  // Also Ctrl+Alt+E as backup
  if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'e') {
    console.log('🔐 Backup shortcut Ctrl+Alt+E detected in renderer');
    e.preventDefault();
    if (window.electronAPI && window.electronAPI.requestPinDialog) {
      window.electronAPI.requestPinDialog();
    }
  }
  
  // ESC flow is handled in the main process so it can count presses consistently.
});

// Wait for broadcast params (guard against duplicate sends from main process)
let _broadcastStartReceived = false;
window.electronAPI.onStartBroadcast((params) => {
  if (_broadcastStartReceived) {
    console.warn('⚠️ Ignoring duplicate start-broadcast IPC (already started)');
    return;
  }
  _broadcastStartReceived = true;
  console.log('📥 Received broadcast params:', params);
  broadcastParams = params;
  startBroadcast();
});

// NOTE: The single consolidated onBroadcastProxyMessage handler is registered
// at the bottom of this file. It handles screen-data rendering, signaling,
// broadcast-start/stop messages, and all other proxy messages in one place.
// Do NOT add another onBroadcastProxyMessage listener here — it would cause
// every message to be processed twice, doubling CPU usage.

async function startBroadcast() {
  try {
    // Reset reconnection flags for new session
    _broadcastStopping = false;
    _sfuWaitingForProducer = false;
    resetReconnectState();
    // Show in-window input overlay immediately when starting broadcast
    try { showInputOverlay(); } catch (_) {}
  // Notify main that renderer has started handling broadcast and is ready
  try { if (window && window.electronAPI && window.electronAPI.notifyRendererReady) window.electronAPI.notifyRendererReady({ startedAt: Date.now(), sessionId: broadcastParams && broadcastParams.sessionId }); } catch (e) { console.warn('notifyRendererReady failed:', e); }
  // reset first-frame ack for this broadcast session
  __firstFrameAckSent = false;
    const { sessionId, backendUrl, deviceId, deviceName, sfu, sfuUrl } = broadcastParams;
    _myDeviceId = deviceId; // Store for chat identification
    _myDeviceName = deviceName || deviceId; // Friendly name for chat display

    console.log('🎥 Starting WebRTC broadcast receiver...');
    console.log('Session ID:', sessionId);
    console.log('Backend URL:', backendUrl);
    console.log('SFU params: sfu=', sfu, 'sfuUrl=', sfuUrl);

    // Correct sfuUrl: if it points to localhost but backendUrl has a real server IP,
    // derive the SFU URL from the backend hostname instead. This handles the case where
    // the teacher accessed the dashboard via localhost but the agent is remote.
    let effectiveSfuUrl = sfuUrl;
    if (sfuUrl && backendUrl && /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(sfuUrl)) {
      try {
        const bUrl = new URL(backendUrl);
        if (bUrl.hostname !== 'localhost' && bUrl.hostname !== '127.0.0.1') {
          const sUrl = new URL(sfuUrl);
          sUrl.hostname = bUrl.hostname;
          effectiveSfuUrl = sUrl.toString().replace(/\/$/, '');
          console.log('🔧 Corrected sfuUrl from', sfuUrl, 'to', effectiveSfuUrl, '(agent backendUrl hostname)');
        }
      } catch (e) { console.warn('sfuUrl correction failed:', e); }
    }

    // Reset any existing connections
    if (peerConnection) {
      peerConnection.close();
      peerConnection = null;
    }

    if (signalingWs && signalingWs.readyState === WebSocket.OPEN) {
      signalingWs.close();
      signalingWs = null;
    }

    // Make sure we have a valid URL before connecting
    if (!backendUrl) {
      throw new Error('Backend URL is missing');
    }

    // First try SFU if requested — with a hard timeout to avoid indefinite hang
    if (sfu && effectiveSfuUrl) {
      // Build list of SFU URLs to try: primary + alternates from different server IPs
      const sfuUrlsToTry = [effectiveSfuUrl];
      if (Array.isArray(broadcastParams.alternateSfuUrls)) {
        for (const altUrl of broadcastParams.alternateSfuUrls) {
          if (altUrl && !sfuUrlsToTry.includes(altUrl)) sfuUrlsToTry.push(altUrl);
        }
      }
      
      const SFU_CONNECT_TIMEOUT = 65000; // 65s per attempt
      let sfuConnected = false;
      
      for (let urlIdx = 0; urlIdx < sfuUrlsToTry.length && !sfuConnected; urlIdx++) {
        const tryUrl = sfuUrlsToTry[urlIdx];
        try {
          console.log(`🔌 Attempting SFU connect to ${tryUrl} (${urlIdx + 1}/${sfuUrlsToTry.length})`);
          updateLoadingText(urlIdx === 0 ? 'Connecting to SFU server...' : `Trying alternate SFU (${urlIdx + 1}/${sfuUrlsToTry.length})...`);
        
        // Race SFU connection against timeout
        const sfuResult = await Promise.race([
            connectToSfuAndConsume(tryUrl, sessionId),
          new Promise((_, reject) => setTimeout(() => reject(new Error('SFU_CONNECT_TIMEOUT')), SFU_CONNECT_TIMEOUT))
        ]);
        
        console.log('✅ Connected to SFU and consuming');
        updateLoadingText('Connected to SFU stream...');
        
        // Notify main process of successful SFU connection
        try {
          if (window?.electronAPI?.notifySfuStatus) {
            window.electronAPI.notifySfuStatus({ 
              success: true, 
              sessionId, 
              transportMode: 'sfu',
                fallbackReason: 'none',
                sfuUrl: tryUrl
            });
          }
        } catch (_) {}
        
          sfuConnected = true;
        return; // SFU path succeeded
      } catch (err) {
        const fallbackReason = err.message === 'SFU_CONNECT_TIMEOUT' 
          ? 'sfu_connect_timeout' 
          : err.message?.includes('mediasoup-client not available')
            ? 'client_mediasoup_missing'
            : err.message?.includes('socket.io-client not loaded')
              ? 'client_socketio_missing'
              : 'sfu_negotiation_failed';
        
          console.error(`❌ SFU connect to ${tryUrl} failed (reason: ${fallbackReason}):`, err.message);
          
          // Clean up before trying next URL
          if (urlIdx < sfuUrlsToTry.length - 1) {
            try { if (sfuSocket) { sfuSocket.disconnect(); sfuSocket = null; } } catch (_) {}
            try { if (sfuConsumer) { sfuConsumer.close(); sfuConsumer = null; } } catch (_) {}
            try { if (sfuConsumerTransport) { sfuConsumerTransport.close(); sfuConsumerTransport = null; } } catch (_) {}
            mediasoupDevice = null;
            continue; // Try next alternate URL
          }
          
          // Last URL failed — handle final fallback
          updateLoadingText(`SFU failed (${fallbackReason}) — using fallback...`);
        
        // Notify main process of SFU failure and fallback
        try {
          if (window?.electronAPI?.notifySfuStatus) {
            window.electronAPI.notifySfuStatus({ 
              success: false, 
              sessionId, 
              transportMode: 'ws_fallback',
              fallbackReason,
              error: String(err.message || err)
            });
          }
        } catch (_) {}
        
        // For consume timeout / negotiation failures, keep SFU socket alive.
        // The newProducer listener will auto-consume when teacher eventually produces.
        // For real errors (missing deps), do full cleanup.
        if (fallbackReason === 'sfu_negotiation_failed' || fallbackReason === 'sfu_connect_timeout') {
          console.log('ℹ️ SFU socket kept alive — will auto-consume when teacher produces');
          _sfuWaitingForProducer = true;
          // Don't close transport or device — they'll be reused when newProducer fires
        } else {
          // Real error (missing mediasoup-client or socket.io) — full cleanup
          try { if (sfuSocket) { sfuSocket.disconnect(); sfuSocket = null; } } catch (_) {}
          try { if (sfuConsumer) { sfuConsumer.close(); sfuConsumer = null; } } catch (_) {}
          try { if (sfuConsumerTransport) { sfuConsumerTransport.close(); sfuConsumerTransport = null; } } catch (_) {}
          mediasoupDevice = null;
        }
      }
      } // end for loop
    }

    // Now signaling: prefer main-process proxy, otherwise direct WS
    let connected = false;
    const signalingProxyAvailable = !!(window.electronAPI && window.electronAPI.startSignalingProxy && window.electronAPI.onSignalingProxyMessage);
    const broadcastProxyAvailable = !!(window.electronAPI && window.electronAPI.onBroadcastProxyMessage && window.electronAPI.sendBroadcastProxy);

    // If broadcast proxy API is available, the main process handles the WS connection.
    // The main process will forward messages via onBroadcastProxyMessage, so we don't
    // need to create our own direct WebSocket connection.
    if (broadcastProxyAvailable) {
      try {
        console.log('🔌 Using main-process broadcast proxy (broadcastProxyAvailable=true)');
        updateLoadingText('Connecting to broadcast stream...');
        connected = true;
        // Safety: if no frames arrive within 10s, show informative message and try direct WS
        setTimeout(() => {
          if ((!__frameCount || __frameCount === 0) && !_broadcastStopping) {
            console.warn('⚠️ No frames received via proxy after 10s — teacher may be using SFU only');
            updateLoadingText('Waiting for broadcast frames... If SFU failed, stream may not be available via proxy.');
            // Try direct WS fallback after 5 more seconds
            setTimeout(() => {
              if ((!__frameCount || __frameCount === 0) && !_broadcastStopping) {
                console.warn('⚠️ No frames after 15s — trying direct WS fallback');
                updateLoadingText('No frames from proxy — trying direct connection...');
                const { sessionId: _sid, backendUrl: _burl, deviceId: _did, wsToken: _tok } = broadcastParams || {};
                if (_burl && _sid && _did) {
                  _tryDirectWsFallback(_burl, _sid, _did, _tok);
                }
              }
            }, 5000);
          }
        }, 10000);
      } catch (err) {
        console.warn('❌ Failed to initialize broadcast proxy path, falling back:', err);
        connected = false;
      }
    }

    if (!connected && signalingProxyAvailable) {
      console.log('🔌 Requesting main-process signaling proxy for session', sessionId);
      try {
        const res = await window.electronAPI.startSignalingProxy(sessionId);
        if (!res || !res.success) throw new Error(res && res.error ? res.error : 'unknown');

        // Shim signalingWs to behave like a browser WebSocket for existing code paths
        signalingWs = {
          readyState: 1,
          send: (data) => {
            window.electronAPI.sendSignalingProxy(typeof data === 'string' ? data : data);
          },
          close: () => {
            window.electronAPI.stopSignalingProxy();
            signalingWs = null;
          }
        };

        // Wire incoming messages from main proxy. If renderer set signalingWs.onmessage, emulate event; otherwise call handler directly.
        window.electronAPI.onSignalingProxyMessage((msg) => {
          try {
            if (signalingWs && typeof signalingWs.onmessage === 'function') {
              signalingWs.onmessage({ data: JSON.stringify(msg) });
            } else {
              handleSignalingMessage(msg).catch(e => console.error('Error handling proxy signaling message:', e));
            }
          } catch (err) {
            console.error('Error handling proxy signaling message:', err);
          }
        });

        window.electronAPI.onSignalingProxyOpen(() => {
          console.log('✅ Signaling proxy open');
          updateLoadingText('Connected to server...');
        });

        window.electronAPI.onSignalingProxyClosed(() => {
          console.log('📡 Signaling proxy closed');
          // Don't immediately stop — attempt reconnection
          if (!_broadcastStopping) {
            attemptBroadcastReconnect('signaling-proxy-closed');
          } else {
            stopBroadcast();
            if (window.electronAPI && window.electronAPI.broadcastEnded) {
              window.electronAPI.broadcastEnded({ reason: 'signaling-proxy-closed' });
            }
          }
        });

        connected = true;
        console.log('✅ Signaling proxy setup complete');
      } catch (err) {
        console.error('❌ Signaling proxy setup failed:', err);
      }
    }

    // If proxy not available or failed, try direct signaling WS with retries
    if (!connected) {
      // If there's a token but no proxy available to send headers, abort to avoid insecure token-in-URL or unauthenticated connect.
      if (broadcastParams && broadcastParams.token && !signalingProxyAvailable && !broadcastProxyAvailable) {
        console.error('Token present but no proxy available to send headers — aborting connection for security.');
        try { updateLoadingText('Authentication required — enable the desktop agent or proxy.'); } catch (_) {}
        return;
      }
      // Do NOT append token in URL (can leak). Use main-process proxy or server-side header auth instead.
      if (broadcastParams && broadcastParams.token) {
        console.warn('Removed token from URL for security. Use proxy or header-based auth instead.');
      }
      const tokenParam = '';
      // UPDATED: Use /broadcast endpoint for scalable architecture (teacher → backend → students)
      const signalingUrl = backendUrl.replace('http', 'ws') + `/broadcast?broadcastId=${sessionId}&type=student&deviceId=${deviceId}${tokenParam}`;
      console.log('🔌 Connecting to broadcast server:', signalingUrl);

      const MAX_ATTEMPTS = 3;
      let attempt = 0;

      while (attempt < MAX_ATTEMPTS && !connected) {
        attempt++;
        try {
          console.log(`🔁 Broadcast connect attempt ${attempt}/${MAX_ATTEMPTS}`);
          signalingWs = await connectWebSocket(signalingUrl, 5000);

          // Wire events
          signalingWs.onmessage = async (event) => {
            const message = JSON.parse(event.data);
            await handleSignalingMessage(message);
          };

          signalingWs.onclose = () => {
            console.log('📡 Signaling connection closed');
            // Don't immediately stop — attempt reconnection
            if (!_broadcastStopping) {
              attemptBroadcastReconnect('signaling-closed');
            } else {
              stopBroadcast();
              if (window.electronAPI && window.electronAPI.broadcastEnded) {
                window.electronAPI.broadcastEnded({ reason: 'signaling-closed' });
              }
            }
          };

          signalingWs.onerror = (error) => {
            console.error('❌ Signaling error:', error);
          };

          console.log('✅ Connected to signaling server');
          updateLoadingText('Connected to server...');
          connected = true;
          break;
        } catch (err) {
          console.error(`❌ Signaling connect attempt ${attempt} failed:`, err.message || err);
          // exponential backoff before next attempt
          await new Promise(r => setTimeout(r, 500 * attempt));
        }
      }
    }

    if (!connected) {
      console.log('⚠️ All signaling connect attempts failed — falling back to broadcast WS');
      updateLoadingText('Signaling unavailable — using broadcast fallback');
      tryConnectBroadcastWs(backendUrl, sessionId, deviceId);
      return;
    }

  } catch (error) {
    console.error('❌ Error starting broadcast:', error);
    updateLoadingText('Error: ' + error.message);
  }
}

// Helper to connect to a WebSocket URL with a timeout and return the ws when open
function connectWebSocket(url, timeout = 5000) {
  return new Promise((resolve, reject) => {
    try {
      const ws = new WebSocket(url);
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch (_) {}
        reject(new Error('Connection timeout'));
      }, timeout);

      ws.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ws);
      };

      ws.onerror = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err || new Error('WebSocket error'));
      };

      ws.onclose = (ev) => {
        // If closed before onopen
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`WebSocket closed (code ${ev.code})`));
        }
      };
    } catch (e) {
      reject(e);
    }
  });
}

// Display a base64 encoded frame on the screen - ULTRA SMOOTH with double buffering
let frameDisplayCount = 0;
let _frameDisplayInitialized = false;
let _pendingFrame = null;
let _rafId = null;

// Double-buffer: Two image elements, swap between them for tear-free updates
let _imgBuffer1 = null;
let _imgBuffer2 = null;
let _currentBuffer = 1;
let _fpsCounter = { count: 0, lastTime: Date.now() };

function displayFrame(base64Data) {
  // Queue the latest frame (always overwrite - we only care about the newest)
  _pendingFrame = base64Data;
  
  // Request animation frame if not already scheduled
  if (!_rafId) {
    _rafId = requestAnimationFrame(renderPendingFrame);
  }
}

function renderPendingFrame() {
  _rafId = null;
  
  if (!_pendingFrame) return;
  
  const base64Data = _pendingFrame;
  _pendingFrame = null;
  
  try {
    // Initialize double buffer on first frame
    if (!_frameDisplayInitialized) {
      initDoubleBuffer();
    }
    
    // Get the inactive buffer (the one not currently visible)
    const inactiveBuffer = _currentBuffer === 1 ? _imgBuffer2 : _imgBuffer1;
    const activeBuffer = _currentBuffer === 1 ? _imgBuffer1 : _imgBuffer2;
    
    // Preload the new frame into the inactive buffer
    const imgSrc = base64Data.startsWith('data:') ? base64Data : `data:image/jpeg;base64,${base64Data}`;
    
    // Use Image onload for smooth transition
    inactiveBuffer.onload = () => {
      // Swap buffers - hide old, show new
      activeBuffer.style.opacity = '0';
      inactiveBuffer.style.opacity = '1';
      _currentBuffer = _currentBuffer === 1 ? 2 : 1;
      
      frameDisplayCount++;
      
      // Update FPS counter
      _fpsCounter.count++;
      const now = Date.now();
      if (now - _fpsCounter.lastTime >= 1000) {
        const fps = Math.round(_fpsCounter.count * 1000 / (now - _fpsCounter.lastTime));
        try { 
          document.getElementById('fps-display').textContent = `${fps} FPS`;
        } catch (e) {}
        _fpsCounter.count = 0;
        _fpsCounter.lastTime = now;
      }
      
      // Log occasionally for debugging
      if (frameDisplayCount === 1 || frameDisplayCount % 1000 === 0) {
        console.log(`🖼️ Frame displayed #${frameDisplayCount}`);
      }
    };
    
    inactiveBuffer.src = imgSrc;
    
  } catch (err) {
    console.error('❌ Error displaying frame:', err);
  }
}

function initDoubleBuffer() {
  _frameDisplayInitialized = true;
  
  const container = document.getElementById('video-container');
  const existingImg = document.getElementById('remote-image');
  const videoEl = document.getElementById('remote-video');
  const loadingScreen = document.getElementById('loading-screen');
  
  // Hide video element
  if (videoEl) videoEl.style.display = 'none';
  
  // Hide loading screen
  if (loadingScreen) loadingScreen.style.display = 'none';
  
  // Create optimized style for GPU-accelerated smooth rendering
  const imgStyle = `
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    z-index: 1;
    will-change: opacity, contents;
    transform: translateZ(0);
    backface-visibility: hidden;
    image-rendering: -webkit-optimize-contrast;
    transition: opacity 0.016s linear;
  `;
  
  // Set up buffer 1 (use existing image)
  _imgBuffer1 = existingImg;
  _imgBuffer1.style.cssText = imgStyle + 'opacity: 1;';
  
  // Create buffer 2
  _imgBuffer2 = document.createElement('img');
  _imgBuffer2.id = 'remote-image-buffer2';
  _imgBuffer2.alt = 'Broadcast Buffer';
  _imgBuffer2.style.cssText = imgStyle + 'opacity: 0;';
  container.appendChild(_imgBuffer2);
  
  ensureMediaStyles(_imgBuffer1, false);
  hideLoadingScreen();
  
  console.log('✅ Double buffer initialized for smooth rendering');
}

// Display frame from object URL or raw Blob - uses double buffering for smooth updates
let _urlRevoke = null;
// Canvas-based fast path for lower latency (avoids img.onload async decode)
let _canvasEl = null;
let _canvasCtx = null;

// Accept either a blob URL string or a raw Blob/ArrayBuffer for the canvas path.
// When a Blob is passed, we skip the fetch() call entirely (avoids CSP blob: issues
// and reduces latency by ~1 frame).
function displayFrameFromUrl(urlOrBlob) {
  // Initialize double buffer if needed
  if (!_frameDisplayInitialized) {
    initDoubleBuffer();
  }

  // Detect whether we received a raw Blob or a URL string
  const isBlob = (urlOrBlob instanceof Blob);
  const url = isBlob ? null : urlOrBlob;
  const blob = isBlob ? urlOrBlob : null;
  
  // Revoke previous URL to prevent memory leak (only for URL strings)
  if (_urlRevoke) {
    try { URL.revokeObjectURL(_urlRevoke); } catch (e) {}
  }
  _urlRevoke = url; // only track URLs for revocation

  // Fast path: use createImageBitmap + canvas for lower latency
  // (decodes JPEG in a separate thread, avoids img.onload dispatch delay)
  if (typeof createImageBitmap === 'function' && !_canvasEl) {
    try {
      _canvasEl = document.createElement('canvas');
      _canvasEl.id = 'broadcast-canvas';
      _canvasEl.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;object-fit:contain;z-index:2;background:black;';
      const container = document.getElementById('broadcast-container') || document.body;
      container.appendChild(_canvasEl);
      _canvasCtx = _canvasEl.getContext('2d');
      // Hide img buffers when using canvas path
      if (_imgBuffer1) _imgBuffer1.style.display = 'none';
      if (_imgBuffer2) _imgBuffer2.style.display = 'none';
    } catch (e) {
      _canvasEl = null;
      _canvasCtx = null;
    }
  }

  if (_canvasEl && _canvasCtx && typeof createImageBitmap === 'function') {
    // If we already have a Blob, create bitmap directly (no fetch needed).
    // Otherwise fall back to fetch (for legacy callers that pass a URL).
    const bitmapPromise = blob
      ? createImageBitmap(blob)
      : fetch(url).then(r => r.blob()).then(b => createImageBitmap(b));

    bitmapPromise
      .then(bmp => {
        // Resize canvas to match bitmap dimensions
        if (_canvasEl.width !== bmp.width || _canvasEl.height !== bmp.height) {
          _canvasEl.width = bmp.width;
          _canvasEl.height = bmp.height;
        }
        _canvasCtx.drawImage(bmp, 0, 0);
        bmp.close();
        frameDisplayCount++;
        _fpsCounter.count++;
        const now = Date.now();
        if (now - _fpsCounter.lastTime >= 1000) {
          const fps = Math.round(_fpsCounter.count * 1000 / (now - _fpsCounter.lastTime));
          try { document.getElementById('fps-display').textContent = `${fps} FPS`; } catch (e) {}
          _fpsCounter.count = 0;
          _fpsCounter.lastTime = now;
        }
      })
      .catch(() => {
        // Fallback to img element path on error (needs a URL)
        const fallbackUrl = url || URL.createObjectURL(blob);
        if (!url) _urlRevoke = fallbackUrl; // track for revocation
        _displayFrameViaImg(fallbackUrl);
      });
    return;
  }

  // Fallback: img element double-buffer approach (needs a URL)
  const imgUrl = url || URL.createObjectURL(blob);
  if (!url) _urlRevoke = imgUrl; // track for revocation
  _displayFrameViaImg(imgUrl);
}

function _displayFrameViaImg(url) {
  // Get the inactive buffer (the one not currently visible)
  const inactiveBuffer = _currentBuffer === 1 ? _imgBuffer2 : _imgBuffer1;
  const activeBuffer = _currentBuffer === 1 ? _imgBuffer1 : _imgBuffer2;
  
  // Use Image onload for smooth transition
  inactiveBuffer.onload = () => {
    // Swap buffers - hide old, show new
    activeBuffer.style.opacity = '0';
    inactiveBuffer.style.opacity = '1';
    _currentBuffer = _currentBuffer === 1 ? 2 : 1;
    
    frameDisplayCount++;
    
    // Update FPS counter
    _fpsCounter.count++;
    const now = Date.now();
    if (now - _fpsCounter.lastTime >= 1000) {
      const fps = Math.round(_fpsCounter.count * 1000 / (now - _fpsCounter.lastTime));
      try { 
        document.getElementById('fps-display').textContent = `${fps} FPS`;
      } catch (e) {}
      _fpsCounter.count = 0;
      _fpsCounter.lastTime = now;
    }
  };
  
  inactiveBuffer.src = url;
}

/**
 * Reusable broadcastWs onmessage handler — extracted so reconnect can reuse it.
 */
function _broadcastWsOnMessage(event) {
  try {
    // Support both legacy JSON (base64) messages and raw binary frames (ArrayBuffer/Blob)
    if (typeof event.data === 'string') {
      const message = JSON.parse(event.data);
      if (message.type === 'screen-data' && message.data) {
        displayFrame(message.data);
      }

      if (message.type === 'broadcast-start') {
        console.log('ℹ️ Received broadcast-start via fallback WS — attempting signaling connect');
      } else if (message.type === 'broadcast-message') {
        showTeacherComment(message);
        addChatMessage(message);
      } else if (message.type === 'broadcast-chat') {
        handleBroadcastChatMessage(message);
      } else if (message.type === 'hand-raise') {
        handleHandRaiseMessage(message);
      } else if (message.type === 'hand-lower') {
        handleHandLowerMessage(message);
      } else if (message.type === 'hand-lower-all') {
        handleHandLowerAll();
      } else if (message.type === 'broadcast-stop' || message.type === 'teacher-left' || message.type === 'broadcast-force-stop') {
        console.log('📴 Broadcast stopped (via WS):', message.type);
        _broadcastStopping = true;
        stopBroadcast();
        if (window.electronAPI && window.electronAPI.broadcastEnded) {
          window.electronAPI.broadcastEnded({ reason: message.type });
        }
        return;
      }

      // If broadcast-start, try to set up signaling
      if (message.type === 'broadcast-start') {
        if (!signalingWs || signalingWs.readyState !== WebSocket.OPEN) {
          const proxyAvail = !!(window.electronAPI && window.electronAPI.startSignalingProxy && window.electronAPI.onSignalingProxyMessage);
          if (proxyAvail) {
            const sid = broadcastParams ? broadcastParams.sessionId : null;
            if (sid) {
              window.electronAPI.startSignalingProxy(sid).then(res => {
                if (!res || !res.success) throw new Error(res && res.error ? res.error : 'unknown');
                signalingWs = {
                  readyState: 1,
                  send: (data) => window.electronAPI.sendSignalingProxy(typeof data === 'string' ? data : data),
                  close: () => { window.electronAPI.stopSignalingProxy(); signalingWs = null; }
                };
                window.electronAPI.onSignalingProxyMessage((msg) => { try { if (signalingWs && typeof signalingWs.onmessage === 'function') signalingWs.onmessage({ data: JSON.stringify(msg) }); else handleSignalingMessage(msg).catch(e => console.error('proxy msg err', e)); } catch (e) { console.error('proxy msg err', e); } });
                console.log('✅ Signaling proxy connected after broadcast-start');
                updateLoadingText('Connected to server...');
              }).catch(err => {
                console.error('❌ Signaling proxy connect from fallback failed:', err.message || err);
              });
            }
          } else if (broadcastParams) {
            const { sessionId: sid, backendUrl: bUrl, deviceId: dId } = broadcastParams;
            const sigUrl = bUrl.replace('http', 'ws') + `/webrtc-signal?roomId=${sid}&type=student&deviceId=${dId}`;
            connectWebSocket(sigUrl, 5000).then(ws => {
              signalingWs = ws;
              signalingWs.onmessage = async (ev) => { const m = JSON.parse(ev.data); await handleSignalingMessage(m); };
              signalingWs.onclose = () => { console.log('📡 Signaling closed (from fallback-trigger)'); };
              signalingWs.onerror = (err) => console.error('❌ Signaling error (from fallback-trigger):', err);
              console.log('✅ Signaling connected after broadcast-start');
              updateLoadingText('Connected to server...');
            }).catch(err => {
              console.error('❌ Signaling connect from fallback failed:', err.message || err);
            });
          }
        }
      }

    } else {
      // Binary frame -> render using optimized display (double-buffered)
      const data = event.data;
      if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
        let frameData;
        if (bytes.length > 4 && bytes[4] === 0xFF && bytes[5] === 0xD8) {
          frameData = bytes.subarray(4); // zero-copy view
        } else if (bytes[0] === 0xFF && bytes[1] === 0xD8) {
          frameData = bytes;
        } else {
          frameData = bytes;
        }
        const blob = new Blob([frameData], { type: 'image/jpeg' });
        displayFrameFromUrl(blob);
      } else if (data instanceof Blob) {
        displayFrameFromUrl(data);
      }

      __frameCount = (__frameCount || 0) + 1;
      updateStatusIndicator({ proxy: 'fallback-ws', lastFrame: Date.now() });

      try {
        if (!__firstFrameAckSent && window && window.electronAPI && window.electronAPI.notifyFirstFrame) {
          window.electronAPI.notifyFirstFrame({ sessionId: broadcastParams && broadcastParams.sessionId, source: 'fallback-ws', timestamp: Date.now() });
          __firstFrameAckSent = true;
        }
      } catch (e) { console.warn('notifyFirstFrame (fallback-ws) failed:', e); }

      hideLoadingScreen();
    }
  } catch (err) {
    console.error('❌ Error parsing broadcast WS message:', err);
  }
}

// Direct WS fallback — used when main-process proxy fails. Includes device token
// as query param for auth since browser WebSocket API cannot send custom headers.
function _tryDirectWsFallback(bUrl, sid, did, token) {
  if (broadcastWs && broadcastWs.readyState === WebSocket.OPEN) return;
  const tokenParam = token ? `&token=${encodeURIComponent(token)}` : '';
  const wsUrl = bUrl.replace(/^http/i, 'ws') + `/broadcast?broadcastId=${sid}&type=student&deviceId=${did}${tokenParam}`;
  console.log('🔌 Direct WS fallback connecting to:', wsUrl.replace(/token=[^&]+/, 'token=***'));
  try {
    broadcastWs = new WebSocket(wsUrl);
    broadcastWs.onopen = () => {
      console.log('✅ Direct WS fallback connected');
      updateLoadingText('Connected to broadcast stream...');
      resetReconnectState();
      _startWsKeepAlive(broadcastWs); // start keepalive pings
    };
    broadcastWs.onmessage = _broadcastWsOnMessage;
    broadcastWs.onerror = (err) => {
      console.error('❌ Direct WS fallback error:', err);
    };
    broadcastWs.onclose = (ev) => {
      console.log('📴 Direct WS fallback closed, code:', ev && ev.code);
      _stopWsKeepAlive(); // clean up keepalive
      if (!_broadcastStopping) {
        attemptBroadcastReconnect('direct-ws-closed');
      }
    };
  } catch (e) {
    console.error('❌ Direct WS fallback connect error:', e);
  }
}

function tryConnectBroadcastWs(backendUrl, sessionId, deviceId) {
  try {
    if (broadcastWs && broadcastWs.readyState === WebSocket.OPEN) return;
  // Use device wsToken from main process for auth (query param fallback)
  const tokenParam = broadcastParams && broadcastParams.wsToken
    ? `&token=${encodeURIComponent(broadcastParams.wsToken)}`
    : '';
  const wsUrl = backendUrl.replace(/^http/i, 'ws') + `/broadcast?broadcastId=${sessionId}&type=student&deviceId=${deviceId}${tokenParam}`;
    console.log('🔌 Connecting to broadcast WS fallback:', wsUrl);
    broadcastWs = new WebSocket(wsUrl);

    broadcastWs.onopen = () => {
      console.log('✅ Connected to broadcast WS fallback');
      updateLoadingText('Connected to broadcast stream...');
      resetReconnectState(); // Successfully connected
      _startWsKeepAlive(broadcastWs); // start keepalive pings
    };

    broadcastWs.onmessage = _broadcastWsOnMessage;

    broadcastWs.onerror = (err) => {
      console.error('❌ Broadcast WS error:', err);
      updateLoadingText('Broadcast WS error — will reconnect...');
    };

    broadcastWs.onclose = (ev) => {
      console.log('📴 Broadcast WS closed, code:', ev && ev.code);
      _stopWsKeepAlive(); // clean up keepalive
      // If this was an intentional stop (teacher ended broadcast), don't reconnect
      if (_broadcastStopping) {
        console.log('Broadcast intentionally stopping — no reconnect');
        return;
      }
      // Attempt reconnection with exponential backoff
      attemptBroadcastReconnect('ws-closed');
    };
  } catch (error) {
    console.error('❌ tryConnectBroadcastWs error:', error);
  }
}

// ----------------------
// SFU (mediasoup) client helpers
// ----------------------
// Module-scope consume & recovery helpers
async function attemptTransportRecovery(retries = 0) {
  const MAX_RETRIES = 30;  // Generous retries — keep trying until teacher stops
  const BACKOFF_MS = Math.min(1000 * Math.pow(1.5, retries), 15000);

  if (_broadcastStopping) {
    console.log('Transport recovery skipped — broadcast is stopping');
    return;
  }

  if (!sfuSocket || !sfuSocket.connected) {
    console.warn('No SFU socket available for transport recovery (attempt', retries + 1, ') — waiting for reconnect');
    if (retries < MAX_RETRIES) setTimeout(() => attemptTransportRecovery(retries + 1), BACKOFF_MS);
    return;
  }

  if (!mediasoupDevice) {
    console.warn('No mediasoup device available for transport recovery');
    return;
  }

  try {
    console.log('🔁 Attempting transport recovery, attempt', retries + 1);

    // cleanup existing consumer and transport
    try { if (sfuConsumer) { sfuConsumer.close(); sfuConsumer = null; } } catch (_) {}
    try { if (sfuConsumerTransport) { sfuConsumerTransport.close(); sfuConsumerTransport = null; } } catch (_) {}

    // ask server to create a new consumer transport
    const transportParams = await new Promise((resolve, reject) => {
      sfuSocket.emit('createConsumerTransport', {}, (res) => {
        if (!res) return reject(new Error('No transport params'));
        if (res.error) return reject(new Error(res.error));
        resolve(res);
      });
    });

    sfuRecvTransportId = transportParams.id;
    console.log('✅ Recreated consumer transport:', sfuRecvTransportId);

    // Extract iceServers from server response for cross-subnet STUN/TURN
    const { iceServers: recoveryIceServers, ...recoveryTransportParams } = transportParams;
    const filteredRecoveryIce = filterIceServers(recoveryIceServers);
    sfuConsumerTransport = mediasoupDevice.createRecvTransport({
      ...recoveryTransportParams,
      ...(filteredRecoveryIce && filteredRecoveryIce.length > 0 ? { iceServers: filteredRecoveryIce } : {})
    });

    sfuConsumerTransport.on('connect', ({ dtlsParameters }, callback, errback) => {
      sfuSocket.emit('connectConsumerTransport', { dtlsParameters }, (response) => {
        if (response && response.error) return errback(response.error);
        callback();
      });
    });

    // attach state monitors so we can retry if the new transport fails
    try {
      sfuConsumerTransport.on && sfuConsumerTransport.on('connectionstatechange', (state) => {
        console.log('🔔 Recreated consumer transport state:', state);
        if (state === 'disconnected' || state === 'failed') {
          console.warn('⚠️ Recreated transport failed — scheduling another recovery');
          attemptTransportRecovery().catch(e => console.error('Recovery retry error:', e));
        }
      });
      sfuConsumerTransport.on && sfuConsumerTransport.on('dtlsstatechange', (dtls) => {
        if (dtls === 'closed' || dtls === 'failed') attemptTransportRecovery().catch(e => console.error('Recovery retry error:', e));
      });
    } catch (e) { console.warn('Transport state handlers not attached on recreated transport:', e); }

    // re-attempt consume flow
    await sfuAttemptConsume(1);
  } catch (err) {
    console.error('❌ Transport recovery error:', err);
    if (retries < MAX_RETRIES) setTimeout(() => attemptTransportRecovery(retries + 1), BACKOFF_MS);
    else {
      console.error('❌ Transport recovery exhausted after', MAX_RETRIES, 'attempts — will retry from scratch in 15s');
      updateLoadingText('Recovering connection...');
      // Even after MAX_RETRIES, schedule one more attempt from scratch after a longer delay
      setTimeout(() => {
        if (!_broadcastStopping && sfuSocket && sfuSocket.connected) {
          console.log('🔁 Retrying transport recovery from scratch...');
          attemptTransportRecovery(0).catch(e => console.error('Restart recovery error:', e));
        }
      }, 15000);
      try { if (window && window.electronAPI && window.electronAPI.notifySfuStatus) window.electronAPI.notifySfuStatus({ status: 'transport_recovery_retrying', roomId: broadcastParams && broadcastParams.sessionId }); } catch (_) {}
    }
  }
}

async function sfuAttemptConsume(attempt = 1) {
  const MAX_ATTEMPTS = 30; // 30 attempts × 2s = 60s — gives teacher time to produce

  if (attempt > MAX_ATTEMPTS) {
    console.error('❌ Max consume attempts reached');
    updateLoadingText('Failed to receive broadcast stream');
    throw new Error('Max consume attempts exceeded');
  }

  if (!sfuCurrentProducerId) {
    console.log(`⏳ Waiting for producer (attempt ${attempt}/${MAX_ATTEMPTS})...`);
    updateLoadingText(`Waiting for teacher to share screen... (${attempt})`);
    await new Promise(r => setTimeout(r, 2000));
    return sfuAttemptConsume(attempt + 1);
  }

  console.log(`📤 Attempting to consume producer: ${sfuCurrentProducerId} (attempt ${attempt})`);

  return new Promise((resolve, reject) => {
    sfuSocket.emit('consume', {
      producerId: sfuCurrentProducerId,
      rtpCapabilities: mediasoupDevice.rtpCapabilities
    }, async (consumeParams) => {
      if (!consumeParams) return reject(new Error('No consume params'));
      if (consumeParams.error) {
        console.error('❌ Consume error:', consumeParams.error);
        if (consumeParams.error === 'No producer available in room' || consumeParams.error === 'no_producer') {
          console.log('⏳ Producer not ready yet, retrying...');
          setTimeout(() => sfuAttemptConsume(attempt + 1).then(resolve).catch(reject), 2000);
          return;
        }
        return reject(new Error(consumeParams.error));
      }

      console.log('✅ Consume params received:', consumeParams);

      try {
        // Create consumer
        sfuConsumer = await sfuConsumerTransport.consume({
          id: consumeParams.id,
          producerId: consumeParams.producerId,
          kind: consumeParams.kind,
          rtpParameters: consumeParams.rtpParameters
        });

        console.log('✅ Consumer created successfully');

        // Resume consumer on server
        sfuSocket.emit('consumerResume', { consumerId: sfuConsumer.id }, (response) => {
          if (response && response.error) console.error('❌ Consumer resume error:', response.error);
        });

        // Request highest available layer for best quality on LAN
        // With single-stream (no simulcast), layer 0 is the only and full-quality layer
        sfuSocket.emit('setPreferredLayers', { spatialLayer: 2, temporalLayer: 2 }, (resp) => {
          if (resp && resp.error) {
            // Likely no simulcast — request layer 0 as fallback
            sfuSocket.emit('setPreferredLayers', { spatialLayer: 0, temporalLayer: 0 }, () => {});
            console.log('✅ Single-stream mode — full quality layer active');
          } else {
            console.log('✅ Requested highest simulcast layer');
          }
        });

        // Get the media stream track
        const { track } = sfuConsumer;
        const stream = new MediaStream([track]);

        console.log('✅ Media stream created, displaying video...');

        // Display in video element
        const videoEl = document.getElementById('remote-video');
        if (videoEl) {
          videoEl.srcObject = stream;
          videoEl.play().then(() => {
            console.log('✅ Video playing successfully');
            try { hideLoadingScreen(); } catch (_) {}
            updateLoadingText('');
            startStatsMonitoring();
            resolve();
          }).catch(err => {
            console.error('❌ Video play error:', err);
            // Don't reject if video is already playing (autoplay policy)
            if (videoEl.srcObject) {
              console.log('⚠️ Play failed but stream is attached, resolving anyway');
              try { hideLoadingScreen(); } catch (_) {}
              startStatsMonitoring();
              resolve();
            } else {
              reject(err);
            }
          });
        } else {
          startStatsMonitoring();
          resolve();
        }
      } catch (err) {
        console.error('❌ Error creating consumer:', err);
        reject(err);
      }
    });
  });
}
async function connectToSfuAndConsume(sfuUrl, roomId) {
  console.log('🔌 connectToSfuAndConsume called with:', { sfuUrl, roomId });
  
  // Check for socket.io (loaded from local file)
  const io = window.io;
  
  if (!io) {
    console.error('❌ socket.io-client not loaded (window.io is undefined)');
    console.error('📝 Note: socket.io.min.js should be in renderer/ folder');
    throw new Error('socket.io-client not available - SFU mode not supported, using proxy fallback');
  }
  
  console.log('✅ socket.io loaded');
  
  // Check for mediasoup-client (currently not supported in sandboxed Electron)
  const mediasoupClient = window.mediasoupClient;
  
  if (!mediasoupClient) {
    console.warn('⚠️ mediasoup-client not available in sandboxed Electron renderer');
    console.warn('📝 SFU mode requires mediasoup-client - falling back to proxy mode');
    throw new Error('mediasoup-client not available - using proxy fallback');
  }
  
  console.log('✅ SFU dependencies loaded from local files');

  return new Promise((resolve, reject) => {
    console.log('🔌 Creating socket.io connection to:', sfuUrl);
    // Use broadcastToken from START_BROADCAST params for SFU JWT auth
    const authOpts = {};
    if (broadcastParams && broadcastParams.broadcastToken) {
      authOpts.auth = { token: broadcastParams.broadcastToken };
    }
    sfuSocket = io(sfuUrl, { 
      transports: ['websocket', 'polling'],  // Try WS first, fall back to polling for HTTP reliability
      reconnection: true,
      reconnectionAttempts: Infinity,  // Never give up — keep reconnecting until teacher stops
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      timeout: 15000,
      ...authOpts
    });

    // Use module-scope variables so recovery helpers can access them
    sfuCurrentProducerId = null;
    sfuRecvTransportId = null;

    sfuSocket.on('connect', async () => {
      try {
        console.log('✅ SFU socket connected with ID:', sfuSocket.id);
        // Start keepalive pings to prevent proxy/NAT timeout
        _startSfuKeepAlive(sfuSocket);
        try {
          if (window && window.electronAPI && window.electronAPI.notifySfuStatus) {
            window.electronAPI.notifySfuStatus({ success: true, sessionId: roomId });
          }
        } catch (_) {}

        // Listen for newProducer event when teacher starts broadcasting
        // This fires both when teacher produces live AND when the server notifies
        // late-joining consumers about an already-existing producer.
        sfuSocket.on('newProducer', ({ producerId, kind }) => {
          console.log('🎬 New producer available:', { producerId, kind });
          sfuCurrentProducerId = producerId;
          if (!sfuConsumer && sfuRecvTransportId) {
            console.log('✅ Producer ready, triggering consume...');
            const isLateSwitch = _sfuWaitingForProducer;
            sfuAttemptConsume(1).then(() => {
              if (isLateSwitch) {
                _sfuWaitingForProducer = false;
                console.log('✅ Late SFU consume succeeded — switching from WS fallback to SFU');
                // Close WS fallback connections since SFU is now active
                _cleanupWsFallbackForSfuSwitch();
              }
            }).catch(e => console.error('sfuAttemptConsume error:', e));
          }
        });

        // Backup: also listen for producer_ready (broadcast to ALL including sender)
        sfuSocket.on('producer_ready', ({ producerId, kind }) => {
          console.log('🎬 producer_ready event:', { producerId, kind });
          if (!sfuCurrentProducerId && producerId) {
            sfuCurrentProducerId = producerId;
            if (!sfuConsumer && sfuRecvTransportId) {
              console.log('✅ Producer ready via producer_ready, triggering consume...');
              const isLateSwitch = _sfuWaitingForProducer;
              sfuAttemptConsume(1).then(() => {
                if (isLateSwitch) {
                  _sfuWaitingForProducer = false;
                  console.log('✅ Late SFU consume (producer_ready) succeeded — switching from WS to SFU');
                  _cleanupWsFallbackForSfuSwitch();
                }
              }).catch(e => console.error('sfuAttemptConsume error:', e));
            }
          }
        });

        // Join room as consumer
        console.log('📤 Joining room as consumer:', roomId);
        sfuSocket.emit('join', { roomId, role: 'consumer' }, async (response) => {
          if (response && response.error) {
            console.error('❌ Join error:', response.error);
            return reject(new Error(response.error));
          }

          console.log('✅ Joined room successfully');

          // Get router RTP capabilities
          sfuSocket.emit('getRouterRtpCapabilities', {}, async (rtpCapabilities) => {
            if (rtpCapabilities.error) {
              return reject(new Error(rtpCapabilities.error));
            }

            console.log('✅ Got RTP capabilities');

            // Create mediasoup device and load capabilities
            mediasoupDevice = new mediasoupClient.Device();
            await mediasoupDevice.load({ routerRtpCapabilities: rtpCapabilities });
            console.log('✅ Mediasoup device loaded');

            // Create consumer transport
            sfuSocket.emit('createConsumerTransport', {}, async (transportParams) => {
              if (transportParams.error) {
                return reject(new Error(transportParams.error));
              }

              sfuRecvTransportId = transportParams.id;
              console.log('✅ Created consumer transport:', sfuRecvTransportId);

              // Create client-side recv transport with iceServers for cross-subnet
              const { iceServers: serverIceServers, ...recvTransportParams } = transportParams;
              const filteredIce = filterIceServers(serverIceServers);
              sfuConsumerTransport = mediasoupDevice.createRecvTransport({
                ...recvTransportParams,
                ...(filteredIce && filteredIce.length > 0 ? { iceServers: filteredIce } : {})
              });

              sfuConsumerTransport.on('connect', ({ dtlsParameters }, callback, errback) => {
                console.log('🔌 Connecting consumer transport...');
                sfuSocket.emit('connectConsumerTransport', { dtlsParameters }, (response) => {
                  if (response && response.error) {
                    console.error('❌ Connect transport error:', response.error);
                    return errback(response.error);
                  }
                  console.log('✅ Consumer transport connected');
                  callback();
                });
              });

              // Transport connection state handlers — attempt graceful recovery
              try {
                sfuConsumerTransport.on && sfuConsumerTransport.on('connectionstatechange', (state) => {
                  console.log('🔔 Consumer transport state:', state);
                  if (state === 'disconnected' || state === 'failed') {
                    console.warn('⚠️ Consumer transport disconnected/failed — attempting recover');
                    attemptTransportRecovery().catch(err => console.error('Transport recovery failed:', err));
                  }
                });
                // older browsers or handler may emit dtlsstatechange
                sfuConsumerTransport.on && sfuConsumerTransport.on('dtlsstatechange', (dtls) => {
                  console.log('🔔 Consumer transport dtlsstatechange:', dtls);
                  if (dtls === 'closed' || dtls === 'failed') {
                    attemptTransportRecovery().catch(err => console.error('Transport recovery failed:', err));
                  }
                });
              } catch (e) { console.warn('Transport state handlers not attached:', e); }

              // Start attempting to consume
              console.log('🔄 Starting consume attempts...');
              sfuAttemptConsume(1).then(() => {
                console.log('✅ sfuAttemptConsume resolved');
                try { resolve(); } catch (e) { console.warn('resolve failed:', e); }
              }).catch(err => {
                console.error('❌ sfuAttemptConsume failed:', err);
                try { reject(err); } catch (e) { console.warn('reject failed:', e); }
              });
            });
          });
        });

        

      } catch (err) {
        console.error('❌ SFU connection error:', err);
        try { if (window && window.electronAPI && window.electronAPI.notifySfuStatus) window.electronAPI.notifySfuStatus({ success: false, sessionId: roomId, reason: String(err && err.message ? err.message : err) }); } catch(_) {}
        reject(err);
      }
    });

    let _connectErrorCount = 0;
    sfuSocket.on('connect_error', (err) => {
      _connectErrorCount++;
      console.warn(`⚠️ SFU connect_error (${_connectErrorCount}):`, err.message || err);
      try { if (window && window.electronAPI && window.electronAPI.notifySfuStatus) window.electronAPI.notifySfuStatus({ success: false, sessionId: roomId, reason: String(err && err.message ? err.message : err) }); } catch(_) {}
      // Don't reject on first error — let socket.io retry. Only give up after many failures.
      if (_connectErrorCount >= 8) {
        console.error('❌ SFU connect_error threshold reached, giving up');
        reject(err);
      }
    });

    sfuSocket.on('disconnect', (reason) => {
      console.log('🔌 SFU disconnected:', reason);
      // Don't destroy the consumer — socket.io will auto-reconnect
      // and the 'reconnect' handler will re-join and re-consume.
      // Only log the event; keep all state intact for seamless resume.
      if (sfuConsumer) {
        console.log('⏸️ Consumer paused due to disconnect (will resume on reconnect)');
      }
      showReconnectToast('Connection lost — reconnecting...');
    });

    // Auto re-join and re-consume when socket.io reconnects after disconnect
    sfuSocket.on('reconnect', (attemptNumber) => {
      console.log(`🔁 SFU socket reconnected after ${attemptNumber} attempt(s) — re-joining room and re-consuming`);
      showReconnectToast('Reconnected — resuming stream...');
      
      // Clean up old consumer/transport — server-side state is gone after disconnect
      try { if (sfuConsumer) { sfuConsumer.close(); sfuConsumer = null; } } catch (_) {}
      try { if (sfuConsumerTransport) { sfuConsumerTransport.close(); sfuConsumerTransport = null; } } catch (_) {}
      sfuCurrentProducerId = null;
      
      sfuSocket.emit('join', { roomId, role: 'consumer' }, async (response) => {
        if (response && response.error) {
          console.error('❌ Re-join error after reconnect:', response.error);
          // If room doesn't exist yet (teacher may have briefly disconnected too), retry
          if (response.error === 'room_not_ready' || response.error === 'Room not found') {
            console.log('⏳ Room not ready yet — retrying re-join in 3s...');
            setTimeout(() => {
              if (sfuSocket && sfuSocket.connected) {
                sfuSocket.emit('join', { roomId, role: 'consumer' }, (r2) => {
                  if (!r2 || r2.error) {
                    console.error('❌ Re-join retry failed:', r2 && r2.error);
                  } else {
                    console.log('✅ Re-joined room on retry');
                    attemptTransportRecovery(0).then(() => hideReconnectToast()).catch(e => console.error('Recovery failed:', e));
                  }
                });
              }
            }, 3000);
          }
          return;
        }
        console.log('✅ Re-joined room after reconnect');
        // Re-create transport and consume
        attemptTransportRecovery(0).then(() => {
          hideReconnectToast();
          console.log('✅ Stream resumed after reconnect');
        }).catch(err => {
          console.error('Post-reconnect recovery failed:', err);
          // Don't give up — try again after delay
          setTimeout(() => {
            if (sfuSocket && sfuSocket.connected && !_broadcastStopping) {
              console.log('🔁 Retrying transport recovery...');
              attemptTransportRecovery(0).then(() => hideReconnectToast()).catch(() => {});
            }
          }, 5000);
        });
      });
    });

    sfuSocket.on('reconnect_attempt', (attempt) => {
      console.log(`🔄 SFU reconnect attempt ${attempt}...`);
      showReconnectToast(`Reconnecting to SFU (${attempt})...`);
    });

    sfuSocket.on('reconnect_failed', () => {
      console.error('❌ SFU reconnect attempts exhausted — retrying from scratch');
      showReconnectToast('Reconnection failed — retrying...');
      // With Infinity attempts this shouldn't fire, but as safety:
      // Force a fresh connection attempt after delay
      setTimeout(() => {
        if (!_broadcastStopping && broadcastParams) {
          console.log('🔁 Creating fresh SFU connection...');
          try { if (sfuSocket) { sfuSocket.disconnect(); sfuSocket = null; } } catch (_) {}
          connectToSfuAndConsume(sfuUrl, roomId).then(() => {
            console.log('✅ Fresh SFU connection established');
            hideReconnectToast();
          }).catch(e => console.error('Fresh SFU connection failed:', e));
        }
      }, 5000);
    });
  });
}


async function handleSignalingMessage(message) {
  const { type, from, sessionId, offer, candidate, payload } = message;
  
  // Skip logging for screen-data frames to improve performance
  if (type !== 'screen-data' && type !== 'binary') {
    console.log('📥 Signaling message type:', type);
  }
  
  switch (type) {
    case 'room_joined':
    case 'broadcast_joined':
      console.log('✅ Joined broadcast room');
      break;
    
    case 'ready':
      console.log('✅ Signaling server ready');
      break;

    case 'ping':
      // Server keepalive ping — ignored (pong handled at protocol level)
      break;
    
    case 'pong':
      // Response to our keepalive — ignored
      break;
    
    case 'offer':
      console.log('📥 Received offer from teacher:', from);
      // Handle both direct offer and payload.offer formats
      const offerData = offer || (payload ? payload : null);
      if (offerData) {
        console.log('✅ Offer data present, handling...');
        await handleOffer(from, sessionId || message.roomId, offerData);
      } else {
        console.error('❌ Missing offer data in message:', message);
      }
      break;
    
    case 'ice-candidate':
      console.log('📥 Received ICE candidate');
      const candidateData = candidate || (payload ? payload : null);
      if (peerConnection && candidateData) {
        try {
          await peerConnection.addIceCandidate(new RTCIceCandidate(candidateData));
          console.log('✅ ICE candidate added');
        } catch (error) {
          console.error('❌ Error adding ICE candidate:', error);
        }
      } else {
        if (!peerConnection) {
          console.warn('⚠️ Received ICE candidate but no peer connection exists yet');
        }
      }
      break;
    
    case 'teacher_disconnected':
    case 'peer_disconnected':
    case 'broadcast-stop':
    case 'teacher-left':
    case 'room-force-stop':
    case 'broadcast-force-stop':
      console.log('📴 Broadcast stopped or teacher disconnected, type:', type);
      stopBroadcast();
      // Notify main process to close the broadcast window
      if (window.electronAPI && window.electronAPI.broadcastEnded) {
        window.electronAPI.broadcastEnded({ reason: type });
      }
      break;
    
    case 'screen-data':
      // Handle screen frame data from teacher - optimized for performance
      if (message.data) {
        displayFrame(message.data);
      }
      break;

    case 'broadcast-message':
      // Teacher comment/message overlay (legacy)
      showTeacherComment(message);
      addChatMessage(message);
      break;

    case 'broadcast-chat':
      // Bidirectional chat message
      handleBroadcastChatMessage(message);
      break;

    case 'hand-raise':
      handleHandRaiseMessage(message);
      break;

    case 'hand-lower':
      handleHandLowerMessage(message);
      break;

    case 'hand-lower-all':
      handleHandLowerAll();
      break;
    
    case 'binary':
      // Handle base64-encoded JSON (wrapped screen-data) - optimized for performance
      if (message.data) {
        try {
          const decodedStr = atob(message.data);
          const innerMessage = JSON.parse(decodedStr);
          if (innerMessage.type === 'screen-data' && innerMessage.data) {
            displayFrame(innerMessage.data);
          } else {
            // Recursively handle the inner message
            handleSignalingMessage(innerMessage);
          }
        } catch (e) {
          console.error('❌ Error decoding binary message:', e);
        }
      }
      break;
      
    default:
      console.log('⚠️ Unhandled message type:', type);
      break;
  }
}

async function handleOffer(teacherId, sessionId, offer) {
  try {
    console.log('🎥 Creating peer connection...');

    // Create peer connection
    // LAN-only: no external STUN/TURN servers needed on local network.
    // ICE servers can be injected via window.__ICE_SERVERS if a local TURN is configured.
    const iceServers = filterIceServers(window.__ICE_SERVERS || []);
    peerConnection = new RTCPeerConnection({ iceServers });

    // Handle incoming tracks
    peerConnection.ontrack = (event) => {
      console.log('📺 Received remote track:', event.track.kind);
      if (event.track.kind === 'video') {
        const videoEl = document.getElementById('remote-video');
        const imgEl = document.getElementById('remote-image');
        if (videoEl) {
          videoEl.style.display = 'block';
          videoEl.srcObject = event.streams[0];
          ensureMediaStyles(videoEl, true);
          hideLoadingScreen();
          startStatsMonitoring();
        }
        if (imgEl) imgEl.style.display = 'none';
      }
    };

    // Handle ICE candidates -> send to teacher (targeted)
    peerConnection.onicecandidate = (event) => {
      if (event.candidate) {
        console.log('📤 Sending ICE candidate to teacher');
        const iceMessage = {
          type: 'ice-candidate',
          target: teacherId,
          sessionId,
          candidate: event.candidate
        };
        
        // Send via appropriate channel
        if (window.electronAPI && window.electronAPI.sendBroadcastProxy && broadcastParams?.proxyAvailable) {
          console.log('📤 Sending ICE via broadcast proxy');
          window.electronAPI.sendBroadcastProxy(iceMessage);
        } else if (signalingWs && signalingWs.readyState === WebSocket.OPEN) {
          console.log('📤 Sending ICE via signaling WS');
          signalingWs.send(JSON.stringify(iceMessage));
        } else {
          console.warn('⚠️ No channel available to send ICE candidate');
        }
      }
    };

    // Handle connection state changes
    peerConnection.onconnectionstatechange = () => {
      console.log('🔄 Connection state:', peerConnection.connectionState);
      const qualityEl = document.getElementById('quality-display');

      if (peerConnection.connectionState === 'connected') {
        console.log('✅ Peer connection established');
        if (qualityEl) qualityEl.textContent = 'Connected';
      }
    };

    // Set remote description
    await peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
    console.log('✅ Remote description set');

    // Create answer
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);
    console.log('✅ Answer created');

    // Send answer back to teacher via appropriate channel
    const answerMessage = {
      type: 'answer',
      target: teacherId,
      sessionId,
      answer: answer
    };
    
    if (window.electronAPI && window.electronAPI.sendBroadcastProxy && broadcastParams?.proxyAvailable) {
      console.log('📤 Sending answer via broadcast proxy');
      window.electronAPI.sendBroadcastProxy(answerMessage);
    } else if (signalingWs && signalingWs.readyState === WebSocket.OPEN) {
      console.log('📤 Sending answer via signaling WS');
      signalingWs.send(JSON.stringify(answerMessage));
    } else {
      console.error('❌ No channel available to send answer');
    }

  } catch (error) {
    console.error('❌ Error handling offer:', error);
    updateLoadingText('Failed to connect: ' + error.message);
  }
}

function startStatsMonitoring() {
  if (statsInterval) return;
  
  statsInterval = setInterval(async () => {
    try {
      let fps = 0;
      let bytesReceived = 0;

      // SFU path: use mediasoup consumer transport stats
      if (sfuConsumer && sfuConsumerTransport) {
        try {
          const stats = await sfuConsumerTransport.getStats();
          stats.forEach(report => {
            if (report.type === 'inbound-rtp' && report.kind === 'video') {
              fps = report.framesPerSecond || 0;
              bytesReceived = report.bytesReceived || 0;
            }
          });
        } catch (_) {
          // Fallback: try video element metrics
          const videoEl = document.getElementById('remote-video');
          if (videoEl && videoEl.getVideoPlaybackQuality) {
            const vq = videoEl.getVideoPlaybackQuality();
            fps = vq.totalVideoFrames > 0 ? Math.round((vq.totalVideoFrames - (videoEl._prevFrames || 0))) : 0;
            videoEl._prevFrames = vq.totalVideoFrames;
          }
        }
      }
      // Legacy WebRTC path
      else if (peerConnection) {
        const stats = await peerConnection.getStats();
        stats.forEach(report => {
          if (report.type === 'inbound-rtp' && report.kind === 'video') {
            fps = report.framesPerSecond || 0;
            bytesReceived = report.bytesReceived || 0;
          }
        });
      }

      // Update UI
      const fpsEl = document.getElementById('fps-display');
      if (fpsEl) fpsEl.textContent = Math.round(fps) + ' FPS';

      let quality = 'Poor';
      if (fps > 50) quality = 'Excellent';
      else if (fps > 30) quality = 'Good';
      else if (fps > 15) quality = 'Fair';

      const qualityEl = document.getElementById('quality-display');
      if (qualityEl) qualityEl.textContent = quality;
    } catch (error) {
      console.error('Error getting stats:', error);
    }
  }, 1000);
}

function stopBroadcast() {
  console.log('⏹️ Stopping broadcast...');
  _broadcastStopping = true;
  _sfuWaitingForProducer = false;
  resetReconnectState();
  _stopWsKeepAlive(); // clean up keepalive ping interval
  
  // Stop stats
  if (statsInterval) {
    clearInterval(statsInterval);
    statsInterval = null;
  }
  
  // Close peer connection
  if (peerConnection) {
    peerConnection.close();
    peerConnection = null;
  }
  
  // Close signaling
  if (signalingWs) {
    signalingWs.close();
    signalingWs = null;
  }

  // Close broadcast WS (fallback stream)
  if (broadcastWs) {
    try { broadcastWs.close(); } catch (_) {}
    broadcastWs = null;
  }

  // Close SFU consumer if present
  try {
    _stopSfuKeepAlive();
    if (sfuConsumer) {
      try { sfuConsumer.close(); } catch (e) {}
      sfuConsumer = null;
    }
    if (sfuConsumerTransport) {
      try { sfuConsumerTransport.close(); } catch (e) {}
      sfuConsumerTransport = null;
    }
    if (sfuSocket) {
      try { sfuSocket.disconnect(); } catch (e) {}
      sfuSocket = null;
    }
  } catch (err) {
    console.error('Error during SFU cleanup:', err);
  }
  
  // Clear video
  const videoEl = document.getElementById('remote-video');
  if (videoEl.srcObject) {
    videoEl.srcObject.getTracks().forEach(track => track.stop());
    videoEl.srcObject = null;
  }
  // Clear image fallback
  const imgEl = document.getElementById('remote-image');
  if (imgEl) {
    try { imgEl.src = ''; } catch (_) {}
    imgEl.style.display = 'none';
  }
}

function hideLoadingScreen() {
  const loadingScreen = document.getElementById('loading-screen');
  if (loadingScreen) {
    loadingScreen.style.display = 'none';
  }
}

// In-window overlay to visually block input and inform the user
// NOTE: This should NOT block the broadcast view - only prevent input
// Chat panel, bottom bar, and action buttons are exempt from blocking
function showInputOverlay() {
  try {
    let overlay = document.getElementById('agent-input-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'agent-input-overlay';
      Object.assign(overlay.style, {
        position: 'fixed',
        left: '0',
        top: '0',
        width: '100%',
        height: '100%',
        backgroundColor: 'transparent', // Transparent to show broadcast
        color: '#fff',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: '5', // Below bottom-bar(10) and chat-panel(50)
        pointerEvents: 'auto',
        cursor: 'not-allowed' // Show not-allowed cursor
      });
      const inner = document.createElement('div');
      inner.style.textAlign = 'center';
      inner.style.display = 'none'; // Hide the text during broadcast
      inner.innerHTML = `<div style="font-size:20px;font-weight:600;margin-bottom:8px">Viewing only — broadcast in progress</div><div style="font-size:13px;opacity:0.85">Your device is locked for viewing until the teacher stops the broadcast.</div>`;
      overlay.appendChild(inner);
      document.body.appendChild(overlay);
      
      // Block input events on the overlay, but allow events targeting chat/bottom bar
      const blockEvent = (e) => {
        // Allow events on bottom-bar, chat panel, and their children
        const target = e.target;
        if (target) {
          const bottomBar = document.getElementById('bottom-bar');
          const chatPanel = document.getElementById('chat-panel');
          if ((bottomBar && bottomBar.contains(target)) || (chatPanel && chatPanel.contains(target))) {
            return; // Don't block — let the event through
          }
        }
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        return false;
      };
      
      // Mouse events
      overlay.addEventListener('click', blockEvent, true);
      overlay.addEventListener('dblclick', blockEvent, true);
      overlay.addEventListener('mousedown', blockEvent, true);
      overlay.addEventListener('mouseup', blockEvent, true);
      overlay.addEventListener('mousemove', blockEvent, true);
      overlay.addEventListener('contextmenu', blockEvent, true);
      overlay.addEventListener('wheel', blockEvent, true);
      overlay.addEventListener('auxclick', blockEvent, true);
      
      // Touch events
      overlay.addEventListener('touchstart', blockEvent, true);
      overlay.addEventListener('touchmove', blockEvent, true);
      overlay.addEventListener('touchend', blockEvent, true);
      overlay.addEventListener('touchcancel', blockEvent, true);
      
      // Pointer events
      overlay.addEventListener('pointerdown', blockEvent, true);
      overlay.addEventListener('pointerup', blockEvent, true);
      overlay.addEventListener('pointermove', blockEvent, true);
      
      // Drag events
      overlay.addEventListener('dragstart', blockEvent, true);
      overlay.addEventListener('drag', blockEvent, true);
      overlay.addEventListener('drop', blockEvent, true);
      
      // Selection
      overlay.addEventListener('selectstart', blockEvent, true);
    }
    overlay.style.display = 'flex';
    
    // Also add document-level keyboard blocking
    setupKeyboardBlocking();
    
  } catch (e) {
    console.warn('showInputOverlay failed', e);
  }
}

// Track keyboard blocking state
let keyboardBlockingActive = false;
let keyboardBlockHandler = null;

function setupKeyboardBlocking() {
  if (keyboardBlockingActive) return;
  keyboardBlockingActive = true;
  
  keyboardBlockHandler = (e) => {
    // Block Escape key — prevent exiting fullscreen/kiosk. Main process
    // intercepts ESC via before-input-event and tracks the 3-press PIN flow.
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      return false;
    }

    // Allow Ctrl+Shift+E / Cmd+Shift+E (PIN dialog shortcut)
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'e') {
      return;
    }

    // Allow typing in chat input — check if the active element is the chat input
    const active = document.activeElement;
    if (active && active.id === 'chat-input') {
      return; // Let keystrokes through to the chat input
    }

    // Block ALL other keyboard input
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    return false;
  };
  
  // Capture phase to block before anything else can handle
  document.addEventListener('keydown', keyboardBlockHandler, true);
  document.addEventListener('keyup', keyboardBlockHandler, true);
  document.addEventListener('keypress', keyboardBlockHandler, true);
  
  console.log('Keyboard blocking enabled for broadcast (chat input whitelisted)');
}

function removeKeyboardBlocking() {
  if (!keyboardBlockingActive) return;
  keyboardBlockingActive = false;
  
  if (keyboardBlockHandler) {
    document.removeEventListener('keydown', keyboardBlockHandler, true);
    document.removeEventListener('keyup', keyboardBlockHandler, true);
    document.removeEventListener('keypress', keyboardBlockHandler, true);
    keyboardBlockHandler = null;
  }
  
  console.log('Keyboard blocking disabled');
}

function hideInputOverlay() {
  try {
    const overlay = document.getElementById('agent-input-overlay');
    if (overlay) {
      overlay.style.display = 'none';
    }
    // Also remove keyboard blocking
    removeKeyboardBlocking();
  } catch (e) {
    console.warn('hideInputOverlay failed', e);
  }
}

// Status indicator (top-right) to show proxy connection, frames count and last-frame time
function ensureStatusIndicator() {
  if (!_BROADCAST_DEBUG) return null; // Hidden in production
  try {
    let st = document.getElementById('broadcast-status-indicator');
    if (!st) {
      st = document.createElement('div');
      st.id = 'broadcast-status-indicator';
      Object.assign(st.style, {
        position: 'fixed',
        right: '12px',
        top: '12px',
        padding: '6px 10px',
        background: 'rgba(0,0,0,0.6)',
        color: '#fff',
        fontSize: '12px',
        borderRadius: '6px',
        zIndex: 2147483647,
        pointerEvents: 'none'
      });
      st.innerHTML = 'Proxy: ⏳ Frames: 0 Last: -';
      document.body.appendChild(st);
    }
    return st;
  } catch (e) {
    return null;
  }
}

let __frameCount = 0;
function updateStatusIndicator({ proxy = 'unknown', lastFrame = null } = {}) {
  if (!_BROADCAST_DEBUG) return; // Hidden in production
  try {
    const st = ensureStatusIndicator();
    if (!st) return;
    const last = lastFrame ? new Date(lastFrame).toLocaleTimeString() : '-';
    st.innerHTML = `Proxy: ${proxy} &nbsp; Frames: ${__frameCount} &nbsp; Last: ${last}`;
  } catch (e) {}
}

// Ensure remote image/video elements are positioned above the input overlay
function ensureMediaStyles(el, isVideo = false) {
  if (!el) return;
  try {
    el.style.position = 'fixed';
    el.style.left = '0';
    el.style.top = '0';
    el.style.width = '100%';
    el.style.height = '100%';
    el.style.objectFit = isVideo ? 'contain' : 'contain';
    // Keep image/video visually above overlay but let overlay capture pointer events
    el.style.zIndex = String(2147483648);
    // Prevent media element from receiving pointer events so the overlay still blocks input
    el.style.pointerEvents = 'none';
    el.style.backgroundColor = 'transparent';
  } catch (e) {
    // ignore styling errors
  }
}

function updateLoadingText(text) {
  const loadingText = document.getElementById('loading-text');
  if (loadingText) {
    loadingText.textContent = text;
  }
  console.log('Loading status:', text);
}

console.log('Broadcast receiver ready');

// Signal main process that broadcast.js has loaded and all IPC handlers are
// registered. This solves the timing bug where start-broadcast IPC was sent
// before this script finished loading, causing the message to be lost.
try {
  if (window.electronAPI && window.electronAPI.notifyBroadcastRendererReady) {
    window.electronAPI.notifyBroadcastRendererReady();
    console.log('📤 Sent broadcast-renderer-ready to main process');
  }
} catch (e) { console.warn('Failed to send broadcast-renderer-ready:', e); }

// Receive proxied broadcast messages from main process (secure: renderer never gets token)
if (window.electronAPI && window.electronAPI.onBroadcastProxyMessage) {
  window.electronAPI.onBroadcastProxyMessage((message) => {
    try {
      const msg = message;
      if (!msg) return;
      // Update debug info to help diagnose why video may not show
      if (_BROADCAST_DEBUG) try {
        const dbg = document.getElementById('debug-info');
        const dbgLast = document.getElementById('debug-last');
        const dbgSize = document.getElementById('debug-size');
        if (dbg && dbgLast) {
          dbg.style.display = 'block';
          dbgLast.textContent = `proxy msg type=${msg.type} time=${new Date().toISOString()}`;
        }
        if (dbgSize && msg && msg.data) {
          const len = typeof msg.data === 'string' ? msg.data.length : (msg.data.byteLength || msg.data.length || 0);
          dbgSize.textContent = `data length: ${len}`;
        }
      } catch (e) { console.warn('debug update failed', e); }

      // Debug log message arrival and data shape
      try {
        const dt = msg && msg.data ? (typeof msg.data) : 'undefined';
        let dlen = 0;
        if (msg && msg.data) dlen = typeof msg.data === 'string' ? msg.data.length : (msg.data.byteLength || msg.data.length || 0);
        console.log('📡 proxy -> renderer message', { type: msg.type, dataType: dt, dataLength: dlen });
      } catch (e) { /* ignore */ }

      // handle screen-data or binary frames from proxy. Support base64 string and raw binary (ArrayBuffer/Uint8Array)
      if ((msg.type === 'screen-data' || msg.type === 'binary') && msg.data) {
        const videoEl = document.getElementById('remote-video');
        if (videoEl) videoEl.style.display = 'none';
        
        // Use optimized double-buffered display for smooth rendering
        // If data is a string, assume base64
        if (typeof msg.data === 'string') {
          try {
            const raw = String(msg.data).replace(/^data:image\/[a-z]+;base64,/, '');
            // Use the optimized displayFrame function with double-buffering
            displayFrame(raw);
            __frameCount = (__frameCount || 0) + 1;
            updateStatusIndicator({ proxy: 'connected', lastFrame: Date.now() });
            hideLoadingScreen();
            // First visual frame via proxy -> notify main once
            try {
              if (!__firstFrameAckSent && window && window.electronAPI && window.electronAPI.notifyFirstFrame) {
                window.electronAPI.notifyFirstFrame({ sessionId: broadcastParams && broadcastParams.sessionId, source: 'proxy', timestamp: Date.now() });
                __firstFrameAckSent = true;
              }
            } catch (e) { console.warn('notifyFirstFrame (proxy) failed:', e); }
          } catch (e) {
            console.error('Error rendering base64 proxy frame:', e);
          }
        } else {
          // Assume binary-like (ArrayBuffer, Buffer, Uint8Array)
          try {
            let ab;
            if (msg.data instanceof ArrayBuffer) ab = msg.data;
            else if (msg.data.buffer && msg.data.buffer instanceof ArrayBuffer) ab = msg.data.buffer;
            else if (msg.data.data && msg.data.data.buffer) ab = msg.data.data.buffer; // for some IPC wrappers
            else if (msg.data instanceof Object && msg.data.type === 'Buffer' && Array.isArray(msg.data.data)) {
              ab = new Uint8Array(msg.data.data).buffer;
            }

            if (ab) {
              // OPTIMIZED: Use Blob + displayFrameFromUrl (createImageBitmap) instead of slow base64 conversion
              const bytes = new Uint8Array(ab);
              // Strip 4-byte frame header if present
              let frameData;
              if (bytes.length > 6 && bytes[4] === 0xFF && bytes[5] === 0xD8) {
                frameData = bytes.subarray(4);
              } else {
                frameData = bytes;
              }
              const blob = new Blob([frameData], { type: 'image/jpeg' });
              displayFrameFromUrl(blob);
              
              __frameCount = (__frameCount || 0) + 1;
              updateStatusIndicator({ proxy: 'connected-binary', lastFrame: Date.now() });
              hideLoadingScreen();
              // First visual frame via binary proxy -> notify main once
              try {
                if (!__firstFrameAckSent && window && window.electronAPI && window.electronAPI.notifyFirstFrame) {
                  window.electronAPI.notifyFirstFrame({ sessionId: broadcastParams && broadcastParams.sessionId, source: 'proxy-binary', timestamp: Date.now() });
                  __firstFrameAckSent = true;
                }
              } catch (e) { console.warn('notifyFirstFrame (proxy-binary) failed:', e); }
            } else {
              console.warn('Received proxy screen-data but could not interpret binary shape', msg.data);
            }
          } catch (e) {
            console.error('Error rendering binary proxy frame:', e);
          }
        }
      }
      if (msg.type === 'broadcast-start') {
        console.log('ℹ️ Received broadcast-start via proxy — attempting signaling connect');
        // try to connect to signaling if not connected
        if (!signalingWs || signalingWs.readyState !== WebSocket.OPEN) {
          const { sessionId, backendUrl, deviceId } = broadcastParams || {};
          if (backendUrl && sessionId && deviceId) {
            const signalingUrl = (backendUrl.replace(/^http(s)?:/i, (m)=> m && m.toLowerCase().startsWith('https') ? 'wss:' : 'ws:')) + `/webrtc-signal?roomId=${sessionId}&type=student&deviceId=${deviceId}`;
            connectWebSocket(signalingUrl, 5000).then(ws => {
              signalingWs = ws;
              signalingWs.onmessage = async (event) => {
                const message = JSON.parse(event.data);
                await handleSignalingMessage(message);
              };
              signalingWs.onclose = () => { console.log('📡 Signaling connection closed (from proxy-trigger)'); };
              signalingWs.onerror = (err) => console.error('❌ Signaling error (from proxy-trigger):', err);
              console.log('✅ Signaling connected after proxy broadcast-start');
              updateLoadingText('Connected to server...');
            }).catch(err => {
              console.error('❌ Signaling connect from proxy failed:', err.message || err);
            });
          }
        }
      }
      
      // Handle stop messages from proxy - close the broadcast window
      if (msg.type === 'broadcast-stop' || msg.type === 'teacher-left' || 
          msg.type === 'teacher_disconnected' || msg.type === 'room-force-stop' ||
          msg.type === 'broadcast-force-stop' || msg.type === 'peer_disconnected') {
        console.log('📴 Received stop message via proxy:', msg.type);
        stopBroadcast();
        // Notify main process to close the broadcast window
        if (window.electronAPI && window.electronAPI.broadcastEnded) {
          window.electronAPI.broadcastEnded({ reason: msg.type });
        }
      }

      // For all other message types (offer, ice-candidate, broadcast-chat, hand-raise, etc.),
      // delegate to handleSignalingMessage which has the full switch statement.
      // Skip screen-data/binary (already rendered above) and stop messages (already handled above).
      if (msg.type !== 'screen-data' && msg.type !== 'binary' && 
          msg.type !== 'broadcast-start' &&
          msg.type !== 'broadcast-stop' && msg.type !== 'teacher-left' &&
          msg.type !== 'teacher_disconnected' && msg.type !== 'room-force-stop' &&
          msg.type !== 'broadcast-force-stop' && msg.type !== 'peer_disconnected') {
        try {
          handleSignalingMessage(msg).catch(e => {
            console.error('Error in handleSignalingMessage from proxy:', e);
          });
        } catch (e) { /* ignore */ }
      }
    } catch (err) {
      console.error('Error handling proxy message:', err);
    }
  });
}

// FAST BINARY PATH: Receive binary frames directly without base64 encoding
// This is the optimized path for high-quality, low-latency screen streaming
if (window.electronAPI && window.electronAPI.onBroadcastProxyBinary) {
  window.electronAPI.onBroadcastProxyBinary((buffer) => {
    try {
      if (!buffer || buffer.length < 10) return;
      
      // Convert Node Buffer to Uint8Array for browser compatibility
      const bytes = new Uint8Array(buffer);
      
      // Skip 4-byte header if present (frame number)
      let frameData;
      if (bytes.length > 6 && bytes[4] === 0xFF && bytes[5] === 0xD8) {
        frameData = bytes.subarray(4); // zero-copy view instead of slice
      } else if (bytes[0] === 0xFF && bytes[1] === 0xD8) {
        frameData = bytes;
      } else {
        frameData = bytes;
      }
      
      // Create blob and display using optimized double-buffer (pass Blob
      // directly to avoid CSP issues with blob: URLs in fetch)
      const blob = new Blob([frameData], { type: 'image/jpeg' });
      displayFrameFromUrl(blob);
      
      // Update counters and hide loading
      __frameCount = (__frameCount || 0) + 1;
      updateStatusIndicator({ proxy: 'fast-binary', lastFrame: Date.now() });
      hideLoadingScreen();
      
      // Update debug display less frequently to avoid UI overhead
      if (_BROADCAST_DEBUG && __frameCount % 30 === 0) {
        try {
          const dbg = document.getElementById('debug-info');
          const dbgLast = document.getElementById('debug-last');
          const dbgSize = document.getElementById('debug-size');
          if (dbg && dbgLast) {
            dbg.style.display = 'block';
            dbgLast.textContent = `binary frame #${__frameCount} time=${new Date().toLocaleTimeString()}`;
          }
          if (dbgSize) {
            dbgSize.textContent = `frame size: ${Math.round(buffer.length / 1024)}KB`;
          }
        } catch (e) { /* ignore */ }
      }
      
      // First frame notification
      try {
        if (!__firstFrameAckSent && window && window.electronAPI && window.electronAPI.notifyFirstFrame) {
          window.electronAPI.notifyFirstFrame({ sessionId: broadcastParams && broadcastParams.sessionId, source: 'fast-binary', timestamp: Date.now() });
          __firstFrameAckSent = true;
        }
      } catch (e) { console.warn('notifyFirstFrame (fast-binary) failed:', e); }
      
    } catch (err) {
      console.error('Error handling fast binary frame:', err);
    }
  });
}

// Handle proxy connection closed (auth failure, network error, etc.)
// When proxy fails before any frames, try direct WS fallback from renderer.
if (window.electronAPI && window.electronAPI.onBroadcastProxyClosed) {
  window.electronAPI.onBroadcastProxyClosed(({ code, reason }) => {
    try {
      console.warn('📴 Broadcast proxy closed:', code, reason);
      // If no frames received yet, try direct WS fallback with device token
      if (!__frameCount || __frameCount === 0) {
        console.log('⚠️ Proxy closed before any frames — attempting direct WS fallback...');
        updateLoadingText('Proxy disconnected — trying direct connection...');
        const { sessionId: _sid, backendUrl: _burl, deviceId: _did, wsToken: _tok } = broadcastParams || {};
        if (_burl && _sid && _did) {
          _tryDirectWsFallback(_burl, _sid, _did, _tok);
        } else {
          updateLoadingText('Proxy disconnected — no fallback params available');
        }
      }
    } catch (e) {
      console.error('Error handling broadcast-proxy-closed:', e);
    }
  });
}

// React when the main-process broadcast proxy reports it is open (useful if
// the proxy connected after the renderer window was created)
if (window.electronAPI && window.electronAPI.onBroadcastProxyOpen) {
  window.electronAPI.onBroadcastProxyOpen((info) => {
    try {
      console.log('📡 Broadcast proxy opened (notification from main):', info);
      updateLoadingText('Connected via broadcast proxy...');
      // If we don't yet have broadcastParams, it's fine; the proxy will forward
      // broadcast-start messages when they arrive.
    } catch (e) {
      console.warn('Error handling broadcast-proxy-open:', e);
    }
  });
}

// Listen for main-process requests to show/hide an in-window input overlay
if (window.electronAPI && window.electronAPI.onShowInputOverlay) {
  window.electronAPI.onShowInputOverlay(() => {
    try { showInputOverlay(); } catch (e) { console.warn('onShowInputOverlay handler error', e); }
  });
}
if (window.electronAPI && window.electronAPI.onHideInputOverlay) {
  window.electronAPI.onHideInputOverlay(() => {
    try { hideInputOverlay(); } catch (e) { console.warn('onHideInputOverlay handler error', e); }
  });
}

// ----------------------
// Auto-connect helper: poll backend for active broadcast for this device
// ----------------------
let autoPollInterval = null;
const AUTO_POLL_MS = 5000; // 5s default

async function checkForActiveBroadcastOnce() {
  try {
    // avoid polling if we already have params or an active connection
    if (broadcastParams) return null;
    if (peerConnection || (signalingWs && signalingWs.readyState === WebSocket.OPEN) || (broadcastWs && broadcastWs.readyState === WebSocket.OPEN)) return null;

    const deviceId = await window.electronAPI.getDeviceId();
    const backendUrl = await window.electronAPI.getBackendUrl();
    if (!deviceId || !backendUrl) return null;

    const url = `${backendUrl.replace(/\/$/, '')}/api/broadcast/active/${encodeURIComponent(deviceId)}`;
    // Diagnostic logging for poll URL
    console.log('Auto-poll URL:', url);
    // Use fetch available in renderer
    let resp;
    try {
      resp = await fetch(url, { method: 'GET' });
    } catch (err) {
      console.warn('Auto-poll fetch failed:', err && err.message ? err.message : err);
      return null;
    }
    if (!resp.ok) {
      // 404 is normal when no broadcast; avoid noisy warnings
      if (resp.status !== 404) {
        console.warn('Auto-poll non-OK response:', resp.status, resp.statusText);
        try { const txt = await resp.text(); console.warn('Auto-poll response body:', txt); } catch (_) {}
      }
      return null;
    }
    const body = await resp.json();
    if (body && body.success && body.broadcast) {
      const b = body.broadcast;
      console.log('Auto-connect: found active broadcast', b.sessionId);
      // populate minimal broadcastParams expected by startBroadcast
      broadcastParams = {
        sessionId: b.sessionId,
        backendUrl: backendUrl,
        deviceId: deviceId,
        sfu: !!b.sfuUrl,
        sfuUrl: b.sfuUrl || undefined,
        alternateSfuUrls: b.alternateSfuUrls || [],
        exitPin: b.exitPin || undefined,
        token: b.broadcastToken || null
      };
      // kick off the same flow as a manual start
      startBroadcast();
      return b;
    }
  } catch (err) {
    console.error('Auto-connect check failed:', err);
  }
  return null;
}

function startAutoPoll() {
  if (autoPollInterval) return;
  // run immediately then set interval
  checkForActiveBroadcastOnce();
  autoPollInterval = setInterval(() => checkForActiveBroadcastOnce(), AUTO_POLL_MS);
  console.log('Auto broadcast poll started (every', AUTO_POLL_MS, 'ms)');
}

function stopAutoPoll() {
  if (!autoPollInterval) return;
  clearInterval(autoPollInterval);
  autoPollInterval = null;
  console.log('Auto broadcast poll stopped');
}

// Start polling on load so student agents will auto-join broadcasts when teacher starts one
// NOTE: main process now performs the authoritative auto-poll and notifies
// the renderer, so disable renderer-side auto-poll here to avoid duplicate
// windows and race conditions.
// startAutoPoll();
