import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import io from 'socket.io-client';
import * as mediasoupClient from 'mediasoup-client';
import tokenStore from '../services/tokenStore';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import { useAuth } from '../contexts/AuthContext';

// Filter out TURN entries with empty username or credential — these cause
// RTCPeerConnection to throw "TURN server with empty username or password".
function filterIceServers(servers) {
  if (!Array.isArray(servers)) return servers;
  return servers.filter(s => {
    const urls = Array.isArray(s.urls) ? s.urls.join(',') : (s.urls || '');
    if (/^turn/i.test(urls)) {
      return s.username && s.credential;
    }
    return true;
  });
}

// Quality presets optimized for screen sharing to 200 devices on LAN
// IMPORTANT: NO SIMULCAST — single high-quality stream for maximum sharpness.
// Simulcast causes blur because the SFU may forward a lower-resolution layer
// while BWE ramps up. On LAN bandwidth is not a bottleneck, so every consumer
// should receive the full-resolution stream directly.
const QUALITY_PRESETS = {
  high: {
    // Single full-resolution encoding — no simulcast layers, no scaleResolutionDownBy
    encodings: [
      { maxBitrate: 25000000, maxFramerate: 60 }  // 25 Mbps, 60fps — crisp 1080p/1440p screen share
    ]
  },
  medium: {
    encodings: [
      { maxBitrate: 15000000, maxFramerate: 30 }  // 15 Mbps, 30fps
    ]
  },
  low: {
    encodings: [
      { maxBitrate: 8000000, maxFramerate: 20 }   // 8 Mbps, 20fps — still readable text
    ]
  }
};

// Reconnection constants
const MAX_RECONNECT_ATTEMPTS = Infinity; // Never give up — teacher controls lifecycle
const RECONNECT_BASE_DELAY_MS = 1000;
const RECONNECT_MAX_DELAY_MS = 15000;

/**
 * Unified SFU Broadcast Hook
 * Uses mediasoup SFU for high-quality streaming with screenshot fallback.
 * Features: auto-reconnection, ICE restart, adaptive quality, 50+ device support.
 */
export default function useSFUBroadcast(backendUrl = '') {
  const { user: authUser, role: authRole } = useAuth();
  const [broadcasting, setBroadcasting] = useState(false);
  const [quality, setQuality] = useState('high');
  const [activeConnections, setActiveConnections] = useState({
    online: 0,
    offline: 0
  });
  const [connectionQuality, setConnectionQuality] = useState({
    latency: 0,
    packetLoss: 0,
    bitrate: 0,
    fps: 0,
    rtt: 0
  });
  const [error, setError] = useState(null);
  const [duration, setDuration] = useState(0);
  const [viewerCount, setViewerCount] = useState(0);
  const [transportMode, setTransportMode] = useState('sfu'); // 'sfu' | 'ws_fallback'
  const [fallbackReason, setFallbackReason] = useState('none');
  const [reconnecting, setReconnecting] = useState(false);

  // Refs
  const streamRef = useRef(null);
  const socketRef = useRef(null);
  const deviceRef = useRef(null);
  const producerTransportRef = useRef(null);
  const producerRef = useRef(null);
  const sfuUrlRef = useRef(null);
  const roomIdRef = useRef(null);
  const durationIntervalRef = useRef(null);
  const statsIntervalRef = useRef(null);
  const stopBroadcastRef = useRef(null);
  const prevBytesRef = useRef(0);
  const prevTimestampRef = useRef(0);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef(null);
  const isStoppingRef = useRef(false);  // prevent reconnect during intentional stop
  const proxyBridgeRef = useRef(null);  // WS proxy bridge for fallback agents

  const backendBase = useMemo(() => (backendUrl || '').replace(/\/$/, ''), [backendUrl]);
  const apiBase = backendBase || '';
  const sfuUrl = useMemo(() => {
    // Allow explicit override via env var (e.g. VITE_SFU_URL=http://192.168.1.10:4002)
    if (import.meta.env.VITE_SFU_URL) return import.meta.env.VITE_SFU_URL.replace(/\/$/, '');

    // Derive SFU URL from backendBase or current page hostname
    if (!backendBase) {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'localhost';
      return `${window.location.protocol}//${host}:4002`;
    }
    try {
      const url = new URL(backendBase);
      // SFU HTTP is on 4002, HTTPS on 4003
      if (url.protocol === 'https:') {
        url.port = '4003';
      } else {
        url.port = '4002';
      }
      return url.toString().replace(/\/$/, '');
    } catch {
      return backendBase.includes(':5001') ? backendBase.replace(':5001', ':4002') : `${window.location.protocol}//${window.location.hostname}:4002`;
    }
  }, [backendBase]);

  // --- WS proxy bridge: send JPEG frames through broadcast WebSocket for proxy-fallback agents ---
  const startProxyBridge = useCallback((sessionId, stream) => {
    try {
      if (proxyBridgeRef.current) return; // already running
      const host = typeof window !== 'undefined' ? window.location.hostname : 'localhost';
      const port = apiBase ? new URL(apiBase).port || '4000' : '4000';
      const proto = (typeof window !== 'undefined' && window.location.protocol === 'https:') ? 'wss' : 'ws';
      const token = tokenStore.getToken();
      const wsUrl = `${proto}://${host}:${port}/broadcast?broadcastId=${encodeURIComponent(sessionId)}&type=teacher&deviceId=sfu-bridge&token=${encodeURIComponent(token || '')}`;
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = new MediaStream([stream.getVideoTracks()[0]]);
      video.play().catch(() => {});

      let intervalId = null;
      const PROXY_FPS = 15; // 15fps for proxy fallback — smooth for real-time viewing

      ws.onopen = () => {
        console.log('[SFU] Proxy bridge connected — sending fallback frames at', PROXY_FPS, 'fps');
        intervalId = setInterval(() => {
          try {
            if (ws.readyState !== WebSocket.OPEN) return;
            if (ws.bufferedAmount > 800000) return; // backpressure
            if (!video.videoWidth || !video.videoHeight) return;
            canvas.width = Math.min(video.videoWidth, 1920);  // Up to 1080p for sharper fallback
            canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            canvas.toBlob((blob) => {
              if (blob && ws.readyState === WebSocket.OPEN) {
                blob.arrayBuffer().then(buf => ws.send(buf)).catch(() => {});
              }
            }, 'image/jpeg', 0.82);  // High JPEG quality for sharp text and smooth screen sharing
          } catch (_) {}
        }, Math.round(1000 / PROXY_FPS));
      };

      ws.onerror = (e) => console.warn('[SFU] Proxy bridge WS error:', e);
      ws.onclose = () => {
        console.log('[SFU] Proxy bridge closed');
        if (intervalId) clearInterval(intervalId);
        video.srcObject = null;
      };

      proxyBridgeRef.current = { ws, intervalId, video, canvas };
    } catch (err) {
      console.warn('[SFU] Failed to start proxy bridge:', err);
    }
  }, [apiBase]);

  const stopProxyBridge = useCallback(() => {
    const bridge = proxyBridgeRef.current;
    if (!bridge) return;
    try { if (bridge.intervalId) clearInterval(bridge.intervalId); } catch (_) {}
    try { if (bridge.ws && bridge.ws.readyState <= WebSocket.OPEN) bridge.ws.close(); } catch (_) {}
    try { if (bridge.video) bridge.video.srcObject = null; } catch (_) {}
    proxyBridgeRef.current = null;
    console.log('[SFU] Proxy bridge stopped');
  }, []);

  // --- Helper: ICE restart when transport degrades ---
  const attemptIceRestart = useCallback((socket) => {
    if (!socket?.connected || !producerTransportRef.current) return;
    console.log('[SFU] Attempting ICE restart...');
    socket.emit('restartIce', { transportId: producerTransportRef.current.id }, (response) => {
      if (response?.error) {
        console.error('[SFU] ICE restart failed:', response.error);
        return;
      }
      if (response?.iceParameters) {
        producerTransportRef.current.restartIce({ iceParameters: response.iceParameters });
        console.log('[SFU] ICE restart completed');
      }
    });
  }, []);

  // --- Helper: re-join + re-produce after Socket.IO reconnection ---
  const handleSfuReconnect = useCallback(async (socket) => {
    if (isStoppingRef.current || !roomIdRef.current) return;
    try {
      console.log('[SFU] Re-joining room after reconnection...');
      await new Promise((resolve, reject) => {
        socket.emit('join', { roomId: roomIdRef.current, role: 'producer' }, (res) => {
          if (res.error) reject(new Error(res.error));
          else resolve(res);
        });
      });

      // If the old producer/transport are still alive, try ICE restart first
      if (producerRef.current && !producerRef.current.closed) {
        attemptIceRestart(socket);
      } else {
        // Need to completely re-create transport + producer
        const device = deviceRef.current || await createDevice(socket);
        const transport = await createProducerTransport(socket, device);
        if (streamRef.current) {
          await createProducer(transport, streamRef.current);
        }
      }
      console.log('[SFU] Reconnection recovery completed');
      setError(null); // Clear any prior error on successful recovery
    } catch (err) {
      console.error('[SFU] Reconnection recovery failed:', err);
      // Don't surface transient reconnect errors to the UI — suppress and let auto-retry handle it
      if (!isStoppingRef.current) {
        console.log('[SFU] Will auto-retry reconnection...');
      }
    }
  }, []);

  const connectToSFU = useCallback((roomId, overrideUrl) => {
    return new Promise((resolve, reject) => {
      const targetUrl = overrideUrl || sfuUrl;
      let settled = false;

      // Disconnect any lingering socket from a previous attempt
      if (socketRef.current) {
        try { socketRef.current.disconnect(); } catch (_) {}
        socketRef.current = null;
      }

      const socket = io(targetUrl, {
        transports: ['websocket', 'polling'],   // Try WS first, fall back to polling
        forceNew: true,         // CRITICAL: don't reuse a stale Manager from previous broadcast
        reconnection: true,
        reconnectionAttempts: Infinity,   // Never give up — teacher controls lifecycle
        reconnectionDelay: RECONNECT_BASE_DELAY_MS,
        reconnectionDelayMax: RECONNECT_MAX_DELAY_MS,
        timeout: 20000,       // socket.io manager timeout for initial connect
        auth: { token: tokenStore.getToken() }  // JWT auth for SFU server
      });

      // Connection timeout (25 seconds — generous; don't race with socket.io's own retries)
      const connectionTimeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        console.error('[SFU] Connection timeout after 25s');
        try { socket.disconnect(); } catch (_) {}
        reject(new Error('SFU connection timeout - server may be unavailable'));
      }, 25000);

      socket.on('connect', () => {
        if (settled) { try { socket.disconnect(); } catch (_) {} return; }
        settled = true;
        clearTimeout(connectionTimeout);
        reconnectAttemptRef.current = 0;
        setReconnecting(false);
        socketRef.current = socket;
        console.log('[SFU] Connected to', targetUrl, 'via', socket.io.engine?.transport?.name || 'unknown');
        resolve(socket);
      });

      // DON'T reject on connect_error — socket.io will retry automatically.
      // Only log the error. The 25s timeout above handles ultimate failure.
      let connectErrorCount = 0;
      socket.on('connect_error', (err) => {
        connectErrorCount++;
        if (settled) return;
        console.warn(`[SFU] Connection error #${connectErrorCount}: ${err.message} (will retry)`);
        // If we've hit many errors in a row, give up early instead of waiting for timeout
        if (connectErrorCount >= 8) {
          settled = true;
          clearTimeout(connectionTimeout);
          try { socket.disconnect(); } catch (_) {}
          reject(new Error(`SFU connection failed after ${connectErrorCount} attempts: ${err.message || 'Unknown error'}`));
        }
      });

      // Handle socket.io reconnect events for mid-stream resilience
      socket.io.on('reconnect', (attempt) => {
        console.log(`[SFU] Reconnected after ${attempt} attempt(s)`);
        reconnectAttemptRef.current = 0;
        setReconnecting(false);
        // Re-join room and re-produce after reconnect
        handleSfuReconnect(socket);
      });

      socket.io.on('reconnect_attempt', (attempt) => {
        console.warn(`[SFU] Reconnect attempt ${attempt}`);
        reconnectAttemptRef.current = attempt;
        setReconnecting(true);
      });

      socket.io.on('reconnect_failed', () => {
        console.error('[SFU] Reconnect attempt limit reached — retrying with fresh connection');
        // Don't give up — try creating a fresh connection with backoff
        setReconnecting(true);
        const retryDelay = Math.min(3000 * Math.pow(1.5, reconnectAttemptRef.current), RECONNECT_MAX_DELAY_MS);
        reconnectTimerRef.current = setTimeout(() => {
          if (!isStoppingRef.current && roomIdRef.current) {
            console.log('[SFU] Attempting full SFU reconnection...');
            connectToSFU(roomIdRef.current, sfuUrlRef.current || sfuUrl)
              .then(newSocket => handleSfuReconnect(newSocket))
              .catch(err => {
                console.error('[SFU] Full reconnection failed, will retry:', err.message);
                // Schedule another retry instead of giving up
                reconnectAttemptRef.current++;
                socket.io.emit('reconnect_failed');
              });
          }
        }, retryDelay);
      });

      socket.on('newConsumer', () => {
        setActiveConnections(prev => ({ ...prev, online: prev.online + 1 }));
      });

      socket.on('consumerClosed', () => {
        setActiveConnections(prev => ({ ...prev, online: Math.max(0, prev.online - 1) }));
      });

      // SFU server broadcasts real-time viewer count
      socket.on('viewerCount', ({ count }) => {
        setViewerCount(count || 0);
      });

      // Transport state changes (ICE/DTLS issues) — trigger ICE restart
      socket.on('transportStateChange', ({ type, state }) => {
        console.warn(`[SFU] Transport ${type} state: ${state}`);
        if (state === 'disconnected' && type === 'producer') {
          // Attempt ICE restart
          attemptIceRestart(socket);
        }
      });

      // SFU server notifies when producer leaves mid-stream
      socket.on('producerClosed', () => {
        console.warn('[SFU] Producer closed event received');
      });

      // Handle disconnect — NEVER auto-stop, only flag for reconnection
      socket.on('disconnect', (reason) => {
        console.warn('[SFU] Disconnected:', reason);
        // Socket.IO will auto-reconnect for transport-level disconnects.
        // Only set reconnecting UI flag if this wasn't an intentional stop.
        if (!isStoppingRef.current) {
          setReconnecting(true);
          // Do NOT call stopBroadcast here — the socket will auto-reconnect
        }
      });
    });
  }, [sfuUrl]);

  const createDevice = useCallback(async (socket) => {
    const device = new mediasoupClient.Device();
    
    const rtpCapabilities = await new Promise((resolve, reject) => {
      socket.emit('getRouterRtpCapabilities', {}, (response) => {
        if (response.error) reject(new Error(response.error));
        else resolve(response);
      });
    });

    await device.load({ routerRtpCapabilities: rtpCapabilities });
    deviceRef.current = device;
    return device;
  }, []);

  const createProducerTransport = useCallback(async (socket, device) => {
    const transportInfo = await new Promise((resolve, reject) => {
      socket.emit('createProducerTransport', {}, (response) => {
        if (response.error) reject(new Error(response.error));
        else resolve(response);
      });
    });

    // Extract iceServers from server response for cross-subnet STUN/TURN
    const { iceServers: rawIceServers, ...transportParams } = transportInfo;
    const iceServers = filterIceServers(rawIceServers);
    const transport = device.createSendTransport({
      ...transportParams,
      ...(iceServers && iceServers.length > 0 ? { iceServers } : {})
    });
    
    transport.on('connect', async ({ dtlsParameters }, callback, errback) => {
      try {
        await new Promise((resolve, reject) => {
          socket.emit('connectProducerTransport', { dtlsParameters }, (response) => {
            if (response.error) reject(new Error(response.error));
            else resolve();
          });
        });
        callback();
      } catch (err) {
        errback(err);
      }
    });

    transport.on('produce', async ({ kind, rtpParameters }, callback, errback) => {
      try {
        const { id } = await new Promise((resolve, reject) => {
          socket.emit('produce', { kind, rtpParameters }, (response) => {
            if (response.error) reject(new Error(response.error));
            else resolve(response);
          });
        });
        callback({ id });
      } catch (err) {
        errback(err);
      }
    });

    producerTransportRef.current = transport;
    return transport;
  }, []);

  const createProducer = useCallback(async (transport, stream) => {
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) throw new Error('No video track found');

    // Tell the encoder this is screen content — prioritize sharpness over motion
    try { videoTrack.contentHint = 'detail'; } catch (_) {}

    const preset = QUALITY_PRESETS[quality];
    const producer = await transport.produce({
      track: videoTrack,
      encodings: preset.encodings,
      codecOptions: { 
        videoGoogleStartBitrate: 15000,  // Start at 15 Mbps immediately (LAN can handle it)
        videoGoogleMaxBitrate: 25000,    // Allow up to 25 Mbps for sharp 1080p60 detail
        videoGoogleMinBitrate: 5000      // Never drop below 5 Mbps — keeps text sharp
      },
      // Disable simulcast negotiation explicitly — single stream only
      disableSimulcast: true
    });

    producerRef.current = producer;
    
    producer.on('transportclose', () => {
      producerRef.current = null;
    });

    producer.on('trackended', () => {
      // Only stop if the teacher explicitly stopped screen sharing
      // (e.g. clicked "Stop sharing" in the Chrome bar).
      // Don't stop for transient track glitches.
      console.log('[SFU] Track ended event — checking if intentional');
      const track = videoTrack;
      if (track && track.readyState === 'ended') {
        console.log('[SFU] Screen sharing track truly ended — stopping broadcast');
        stopBroadcastRef.current?.();
      } else {
        console.warn('[SFU] Track ended event fired but track is still active — ignoring');
      }
    });

    return producer;
  }, [quality]);

  const monitorQuality = useCallback(() => {
    if (statsIntervalRef.current) clearInterval(statsIntervalRef.current);
    prevBytesRef.current = 0;
    prevTimestampRef.current = 0;

    // Adaptive quality: track consecutive degraded intervals
    let consecutiveBadIntervals = 0;
    let consecutiveGoodIntervals = 0;
    const BAD_THRESHOLD = 3;   // 3 consecutive bad intervals → downgrade
    const GOOD_THRESHOLD = 10; // 10 consecutive good intervals → upgrade

    statsIntervalRef.current = setInterval(async () => {
      if (!producerRef.current) return;

      try {
        const stats = await producerRef.current.getStats();
        let bytesSent = 0, fps = 0, packetsLost = 0, packetsSent = 0, rtt = 0;

        stats.forEach(report => {
          if (report.type === 'outbound-rtp') {
            if (report.bytesSent) bytesSent += report.bytesSent;
            if (report.framesPerSecond) fps = Math.max(fps, report.framesPerSecond);
            if (report.packetsSent) packetsSent += report.packetsSent;
          }
          if (report.type === 'remote-inbound-rtp') {
            if (report.packetsLost) packetsLost += report.packetsLost;
            if (report.roundTripTime) rtt = report.roundTripTime;
          }
        });

        // Calculate actual bitrate as delta between intervals
        const now = Date.now();
        let bitrateMbps = 0;
        if (prevBytesRef.current > 0 && prevTimestampRef.current > 0) {
          const deltaBytes = bytesSent - prevBytesRef.current;
          const deltaSec = (now - prevTimestampRef.current) / 1000;
          if (deltaSec > 0) bitrateMbps = (deltaBytes * 8) / (deltaSec * 1000000);
        }
        prevBytesRef.current = bytesSent;
        prevTimestampRef.current = now;

        const packetLossPct = packetsSent > 0 ? ((packetsLost / packetsSent) * 100) : 0;

        setConnectionQuality({
          latency: Math.round(rtt * 1000), // seconds → ms
          packetLoss: Number(packetLossPct.toFixed(2)),
          bitrate: Number(bitrateMbps.toFixed(2)),
          fps: Math.round(fps),
          rtt: Number((rtt * 1000).toFixed(1))
        });

        // --- Adaptive quality switching ---
        const qualityLevels = ['low', 'medium', 'high'];
        const currentIdx = qualityLevels.indexOf(quality);

        // On LAN, do NOT auto-downgrade quality — bandwidth is abundant.
        // Only log warnings so the teacher can manually adjust if needed.
        if (packetLossPct > 5 || rtt > 0.3) {
          consecutiveBadIntervals++;
          consecutiveGoodIntervals = 0;
          if (consecutiveBadIntervals >= BAD_THRESHOLD) {
            console.warn(`[SFU] Network may be degraded (loss: ${packetLossPct.toFixed(1)}%, RTT: ${(rtt * 1000).toFixed(0)}ms) — quality held at ${quality} for LAN stability`);
            consecutiveBadIntervals = 0; // Reset but do NOT downgrade
          }
        } else {
          consecutiveBadIntervals = Math.max(0, consecutiveBadIntervals - 1);
          consecutiveGoodIntervals = 0;
        }

        // Also poll viewer count from SFU server periodically
        if (socketRef.current?.connected) {
          socketRef.current.emit('getRoomStats', {}, (resp) => {
            if (resp && typeof resp.viewerCount === 'number') {
              setViewerCount(resp.viewerCount);
            }
          });
        }
      } catch (err) {
        console.error('Error getting stats:', err);
      }
    }, 2000);
  }, [quality]);

  const startBroadcast = async (selectedDevices, teacherName = 'Teacher', forceStopExisting = false, { autoConnect = true, existingStream = null, exitPin = '' } = {}) => {
    try {
      setError(null);
      isStoppingRef.current = false;

      // Validate token before proceeding
      const token = tokenStore.getToken();
      
      // Check if token is valid format (JWT has 3 parts)
      const isValidToken = token && token !== 'undefined' && token !== 'null' && token.split('.').length === 3;
      if (!isValidToken) {
        throw new Error('Not authenticated. Please log in first.');
      }

      // Check SFU server health before starting — soft check, don't block
      // The backend's /api/broadcast/start will also probe SFU health and return
      // the correct sfuUrl, so this is just an early fast-fail optimization.
      let sfuHealthy = false;
      try {
        const healthResponse = await fetch(`${sfuUrl}/health`, { 
          method: 'GET',
          signal: AbortSignal.timeout(2000)
        });
        if (healthResponse.ok) {
          const healthData = await healthResponse.json();
          sfuHealthy = healthData.ok && (healthData.workers || 0) > 0;
        }
      } catch (healthErr) {
        console.warn('[SFU] Direct health check failed (will rely on backend probe):', healthErr.message);
      }

      if (!sfuHealthy) {
        console.warn('[SFU] Direct health check indicates SFU may be down — backend will re-check');
      }

      // Use pre-acquired stream if provided (avoids re-showing getDisplayMedia dialog on retries)
      let stream = existingStream;
      if (!stream) {
        // Check for secure context — warn but don't block (some browsers allow getDisplayMedia on LAN)
        if (typeof window !== 'undefined' && window.isSecureContext === false) {
          console.warn(
            '[SFU] Not a secure context — screen sharing may not work on some browsers. ' +
            'For best results, use HTTPS or access via localhost. ' +
            'Chrome users: add this IP to chrome://flags/#unsafely-treat-insecure-origin-as-secure'
          );
        }

        // Try getDisplayMedia — works on HTTPS, localhost, and Chrome with the flag enabled
        try {
          if (!navigator?.mediaDevices?.getDisplayMedia) {
            throw new Error(
              'Screen sharing is not available. ' +
              (typeof window !== 'undefined' && window.isSecureContext === false
                ? 'Requires HTTPS or localhost. Chrome: add ' + window.location.origin +
                  ' to chrome://flags/#unsafely-treat-insecure-origin-as-secure'
                : 'Your browser does not support screen capture.')
            );
          }
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: {
              width: { ideal: 1920, max: 2560 },
              height: { ideal: 1080, max: 1440 },
              frameRate: { ideal: 30, max: 60 },
              cursor: 'always'
            },
            audio: false,
            preferCurrentTab: false,
            selfBrowserSurface: 'exclude'
          });
        } catch (displayErr) {
          if (displayErr.name === 'NotAllowedError' || displayErr.name === 'NotSupportedError' || displayErr.name === 'SecurityError') {
            const isInsecure = typeof window !== 'undefined' && window.isSecureContext === false;
            if (isInsecure) {
              throw new Error(
                'Screen sharing requires a secure context. Options:\n' +
                '1. Access via https:// (configure SSL in Settings)\n' +
                '2. Access via http://localhost:' + (window.location.port || '5173') + '\n' +
                '3. Chrome: Add ' + window.location.origin + ' to chrome://flags/#unsafely-treat-insecure-origin-as-secure\n' +
                '4. Use the WS fallback broadcast mode instead'
              );
            }
            throw displayErr;
          }
          throw displayErr;
        }
      }

      streamRef.current = stream;

      // First, create broadcast on backend to get sessionId
      // Get user info from AuthContext (single source of truth)
      const userId = authUser?.id || authUser?._id || authUser?.username;
      const userRole = authRole || 'assistant';
      const userName = authUser?.username || authUser?.name;
      const user = authUser;
      
      if (!userId) {
        console.error('[SFU] No userId found. User object:', user);
        throw new Error('Not authenticated. Please log in first.');
      }
      
      const deviceIds = selectedDevices
        .map(d => d?._id || d?.id || d?.deviceId || d)
        .filter(Boolean);

      if (deviceIds.length === 0) {
        throw new Error('No device IDs found in selection');
      }
      
      const startBroadcastRequest = async (forceStop = false) => {
        const response = await fetchWithAuth(`${apiBase}/api/broadcast/start`, {
          method: 'POST',
          body: JSON.stringify({
            deviceIds,
            teacherName: teacherName || userName || 'Broadcaster',
            teacherId: userId,
            forceStop,
            autoConnect,
            exitPin: exitPin || undefined,
            options: {
              useSfu: true
            }
          })
        });
        return response;
      };

      let response = await startBroadcastRequest(forceStopExisting);
      let data = await response.json();
      
      // If there's an existing session, auto-force-stop and retry instead of
      // burdening the user with a conflict error.
      if (response.status === 409 && data.canForceStop) {
        console.warn('[SFU] Active broadcast exists — auto-force-stopping and retrying...');
        response = await startBroadcastRequest(true);
        data = await response.json();
        // If STILL 409 after force-stop, something is seriously wrong
        if (response.status === 409) {
          throw new Error(`Cannot start broadcast: ${data.error || 'session conflict persists after force-stop'}`);
        }
      }
      
      if (!response.ok) {
        throw new Error(data?.error || `Backend error (${response.status})`);
      }
      if (!data.success) {
        throw new Error(data.error || 'Failed to start broadcast on backend');
      }
      
      const sessionId = data.broadcast?.sessionId || data.sessionId;
      roomIdRef.current = sessionId;
      const targetSfuUrl = data.broadcast?.sfuUrl || data.sfuUrl || sfuUrl;
      sfuUrlRef.current = targetSfuUrl;

      // Consume transport metadata from backend
      const backendTransportMode = data.broadcast?.transportMode || 'sfu';
      const backendFallbackReason = data.broadcast?.fallbackReason || 'none';
      setTransportMode(backendTransportMode);
      setFallbackReason(backendFallbackReason);

      // If backend reports SFU unhealthy, log a warning but still try connecting.
      // The backend's localhost probe can have false negatives (timing, firewall, etc.)
      // so we attempt the real SFU connection before giving up.
      if (backendTransportMode === 'ws_fallback') {
        console.warn(`[SFU] Backend probe says ws_fallback (reason: ${backendFallbackReason}) — will still attempt SFU connection`);
      }

      // Now connect to SFU with the same sessionId as roomId
      const socket = await connectToSFU(sessionId, targetSfuUrl);
      
      await new Promise((resolve, reject) => {
        socket.emit('join', { roomId: sessionId, role: 'producer' }, (response) => {
          if (response.error) reject(new Error(response.error));
          else resolve();
        });
      });

      const device = await createDevice(socket);
      const transport = await createProducerTransport(socket, device);
      await createProducer(transport, stream);

      // Start WS proxy bridge so proxy-fallback agents see frames too
      startProxyBridge(sessionId, stream);

      durationIntervalRef.current = setInterval(() => {
        setDuration(prev => prev + 1);
      }, 1000);

      monitorQuality();
      setBroadcasting(true);

      return { success: true, roomId: sessionId };

    } catch (error) {
      console.error('[SFU] Failed to start broadcast:', error);
      setError(error.message);
      
      // Clean up any lingering socket to prevent reconnect spam
      if (socketRef.current) {
        try { socketRef.current.disconnect(); } catch (_) {}
        socketRef.current = null;
      }

      // Only stop the stream if it was acquired internally (not passed in).
      // When the caller provides existingStream, they own the lifecycle.
      if (!existingStream && streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop());
        streamRef.current = null;
      }
      
      throw error;
    }
  };

  const stopBroadcast = useCallback(async () => {
    isStoppingRef.current = true;

    // Clear any pending reconnect timers
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    reconnectAttemptRef.current = 0;
    setReconnecting(false);

    // Notify backend to stop broadcast for agents — AWAIT the response
    const sessionId = roomIdRef.current;
    if (sessionId) {
      const maxAttempts = 3;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          let token = tokenStore.getToken();

          // On retry, try refreshing the token first
          if (attempt > 1) {
            try {
              const r = await fetch(`${apiBase}/api/auth/refresh`, { method: 'POST', credentials: 'include' });
              if (r.ok) {
                const j = await r.json();
                if (j?.token) {
                  try { tokenStore.setToken(j.token); } catch (_) {}
                  token = j.token;
                }
              }
            } catch (_) {}
          }

          const res = await fetchWithAuth(`${apiBase}/api/broadcast/stop`, {
            method: 'POST',
            body: JSON.stringify({ sessionId })
          });

          if (res.ok) {
            console.log('[SFU] Backend confirmed broadcast stopped');
            break; // Success — stop retrying
          }

          if (res.status === 401 || res.status === 403) {
            console.warn(`[SFU] Stop request auth failed (attempt ${attempt}/${maxAttempts})`);
            if (attempt === maxAttempts) {
              // Last resort: try force-stop-all endpoint
              try {
                await fetchWithAuth(`${apiBase}/api/broadcast/force-stop-all`, { method: 'POST' });
                console.log('[SFU] Used force-stop-all as fallback');
              } catch (_) {}
            }
            continue;
          }

          if (res.status === 404) {
            console.log('[SFU] Broadcast already stopped on backend (404)');
            break; // Already stopped, nothing to do
          }

          const d = await res.json().catch(() => ({}));
          console.error(`[SFU] Stop broadcast failed (${res.status}):`, d);
          break; // Non-retryable error
        } catch (err) {
          console.error(`[SFU] Stop broadcast attempt ${attempt} failed:`, err);
          if (attempt < maxAttempts) {
            await new Promise(r => setTimeout(r, 500 * attempt)); // Backoff
          }
        }
      }
    }

    // Clean up all local SFU resources regardless of backend result
    stopProxyBridge(); // Stop WS proxy bridge for fallback agents

    if (producerRef.current) {
      try { producerRef.current.close(); } catch (_) {}
      producerRef.current = null;
    }

    if (producerTransportRef.current) {
      try { producerTransportRef.current.close(); } catch (_) {}
      producerTransportRef.current = null;
    }

    // Tell SFU server to immediately close the room (prevent stale rooms)
    if (socketRef.current?.connected && sessionId) {
      try {
        socketRef.current.emit('closeRoom', { roomId: sessionId }, () => {
          console.log('[SFU] Room closed on SFU server');
        });
      } catch (_) {}
    }

    if (socketRef.current) {
      try { socketRef.current.disconnect(); } catch (_) {}
      socketRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }

    if (durationIntervalRef.current) clearInterval(durationIntervalRef.current);
    if (statsIntervalRef.current) clearInterval(statsIntervalRef.current);

    setBroadcasting(false);
    setDuration(0);
    setActiveConnections({ online: 0, offline: 0 });
    setConnectionQuality({ latency: 0, packetLoss: 0, bitrate: 0, fps: 0, rtt: 0 });
    setViewerCount(0);
    roomIdRef.current = null;
    sfuUrlRef.current = null;
    isStoppingRef.current = false; // Reset for next session
  }, [apiBase]);

  // Keep the ref in sync so createProducer's trackended handler uses the latest
  stopBroadcastRef.current = stopBroadcast;

  const adjustQuality = useCallback(async (newQuality) => {
    if (!broadcasting) return;
    setQuality(newQuality);

    // Actually update the producer encodings on the live transport
    const producer = producerRef.current;
    if (!producer) return;

    const preset = QUALITY_PRESETS[newQuality];
    if (!preset) return;

    try {
      // With single-stream (no simulcast), adjust bitrate via RTP encoding parameters
      const params = producer.rtpSender?.getParameters();
      if (params && params.encodings && params.encodings[0]) {
        params.encodings[0].maxBitrate = preset.encodings[0].maxBitrate;
        if (preset.encodings[0].maxFramerate) {
          params.encodings[0].maxFramerate = preset.encodings[0].maxFramerate;
        }
        await producer.rtpSender.setParameters(params);
        console.log(`[SFU] Adjusted quality to ${newQuality} (bitrate: ${(preset.encodings[0].maxBitrate / 1000000).toFixed(0)} Mbps)`);
      } else {
        console.log(`[SFU] Quality set to ${newQuality} (will apply on next produce)`);
      }
    } catch (err) {
      console.warn('[SFU] Failed to adjust quality:', err);
    }
  }, [broadcasting]);

  // Cleanup on unmount ONLY — use an empty dependency array so stop is called
  // once when the component unmounts, NOT on every re-render of stopBroadcast.
  // The ref ensures we always call the latest version.
  useEffect(() => {
    return () => {
      stopBroadcastRef.current?.();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    broadcasting,
    quality,
    activeConnections,
    connectionQuality,
    error,
    duration,
    viewerCount,
    transportMode,
    fallbackReason,
    reconnecting,
    startBroadcast,
    stopBroadcast,
    adjustQuality,
    stream: streamRef.current
  };
}
