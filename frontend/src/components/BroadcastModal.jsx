import React, { useState, useEffect, useRef, useCallback } from 'react';
import tokenStore from '../services/tokenStore';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import { useAuth } from '../contexts/AuthContext';
import { privacyShield } from './PrivacyShield';
import broadcastChatBus from '../utils/broadcastChatBus';
import { useTheme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Box,
  Typography,
  Alert,
  CircularProgress,
  Chip,
  Paper,
  IconButton,
  Tooltip,
  Snackbar,
  Slide
} from '@mui/material';
import {
  Cast as CastIcon,
  Stop as StopIcon,
  CheckCircle as CheckCircleIcon,
  Error as ErrorIcon,
  SignalCellularAlt as SignalIcon,
  People as PeopleIcon,
  Close as CloseIcon,
  Warning as WarningIcon,
  Info as InfoIcon,
  Send as SendIcon,
  Chat as ChatIcon,
  PanTool as PanToolIcon,
  Public as PublicIcon,
  VpnKey as VpnKeyIcon,
  Visibility as VisibilityIcon,
  VisibilityOff as VisibilityOffIcon
} from '@mui/icons-material';
import { Badge, TextField, Avatar, Collapse } from '@mui/material';
import buildWs from '../utils/buildWsUrl';

const BroadcastModal = ({ 
  open, 
  onClose, 
  selectedDevices = [], 
  teacherName = 'Admin',
  backendUrl = '',
  isSfuFallback = false,
  exitPin: exitPinProp = null
}) => {
  const { user } = useAuth();
  const broadcastTheme = useTheme();
  const isMobileBroadcast = useMediaQuery(broadcastTheme.breakpoints.down('sm'));
  const teacherId = user?.id || user?._id || `teacher_${Date.now()}`;
  const [broadcasting, setBroadcasting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [sessionId, setSessionId] = useState(null);
  const [connectedCount, setConnectedCount] = useState(0);
  const [showPinVisible, setShowPinVisible] = useState(false);
  const [framesSent, setFramesSent] = useState(0);
  const framesSentRef = useRef(0); // Track frames without re-renders; sync to state in stats interval
  const [hasActiveSession, setHasActiveSession] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [comments, setComments] = useState([]);
  const [chatOpen, setChatOpen] = useState(false);
  const [raisedHands, setRaisedHands] = useState([]); // [{studentId, studentName, deviceId, timestamp}]
  const [unreadCount, setUnreadCount] = useState(0);
  const [streamStats, setStreamStats] = useState({
    fps: 0,
    latency: 0,
    quality: 'good'
  });
  const [connectEveryoneLoading, setConnectEveryoneLoading] = useState(false);
  const chatEndRef = useRef(null);
  const chatOpenRef = useRef(false); // Ref to avoid stale closure in WS handler
  const handleWebSocketMessageRef = useRef(null); // Ref always points to latest handler

  // Popup notification queue for student chat & hand-raise
  const [popupQueue, setPopupQueue] = useState([]);
  const [activePopup, setActivePopup] = useState(null);
  const popupTimerRef = useRef(null);

  // Show next popup from queue
  useEffect(() => {
    if (!activePopup && popupQueue.length > 0) {
      setActivePopup(popupQueue[0]);
      setPopupQueue(prev => prev.slice(1));
    }
  }, [activePopup, popupQueue]);

  // Auto-dismiss active popup after duration
  useEffect(() => {
    if (activePopup) {
      popupTimerRef.current = setTimeout(() => setActivePopup(null), activePopup.duration || 4000);
      return () => clearTimeout(popupTimerRef.current);
    }
  }, [activePopup]);

  const enqueuePopup = useCallback((popup) => {
    setPopupQueue(prev => {
      // Cap queue at 5 to avoid buildup
      const next = [...prev, { ...popup, id: Date.now() + Math.random() }];
      return next.length > 5 ? next.slice(-5) : next;
    });
  }, []);
  const wsReconnectTimerRef = useRef(null); // WS reconnection timer

  const mediaStreamRef = useRef(null);
  const wsRef = useRef(null);
  const canvasRef = useRef(null);
  const videoRef = useRef(null);
  const frameIntervalRef = useRef(null);
  const timerWorkerRef = useRef(null); // Web Worker for reliable background-tab timing
  const statsIntervalRef = useRef(null);
  const keepBroadcastingRef = useRef(false); // Track if we should keep broadcasting on close
  const stopBroadcastRef = useRef(null);
  const fpsTrackingRef = useRef({ lastTime: Date.now(), lastFrameCount: 0 });
  const broadcastingRef = useRef(false); // Track broadcasting state for reconnect logic
  const sessionIdRef = useRef(null); // Track sessionId for reconnect
  const connectedCountRef = useRef(0); // Track viewer count for adaptive quality in capture closure

  // Keep connectedCountRef in sync with state for capture closure access
  useEffect(() => { connectedCountRef.current = connectedCount; }, [connectedCount]);

  useEffect(() => {
    return () => {
      // Cleanup on unmount — ALWAYS clean up resources when component is truly destroyed,
      // even if keepBroadcastingRef was set (that only applies to modal close, not unmount).
      try {
        if (wsReconnectTimerRef.current) clearTimeout(wsReconnectTimerRef.current);
        // Always call stopBroadcast on unmount to release MediaStream, WS, rAF, intervals
        if (stopBroadcastRef.current && typeof stopBroadcastRef.current === 'function') {
          try { stopBroadcastRef.current(); } catch (e) { /* ignored */ }
        }
        // Reset keepBroadcasting flag
        keepBroadcastingRef.current = false;
      } catch (err) { /* ignored */ }
    };
  }, []);

  // Auto-join active broadcast when modal opens (if any)
  useEffect(() => {
    if (!open) return;
    (async () => {
      try {
        const backendApiUrl = getBackendUrl();
        const res = await fetchWithAuth(`${backendApiUrl}/api/broadcast/active`);
        if (!res.ok) return;
        const active = await res.json();
        if (active && active.sessionId) {
          setHasActiveSession(true);
          setSessionId(active.sessionId);
          // Auto-connect as teacher so UI shows live stats (backend will enforce auth)
          try {
            await connectToBroadcastWebSocket(active.sessionId, { autoJoin: true });
            // Show the broadcasting controls UI so teacher can manage the active session
            setBroadcasting(true);
            broadcastingRef.current = true;
            setConnectedCount(active.currentViewers || 0);
          } catch (e) {
            /* ignored — WS connect failed, show start UI */
          }
        }
      } catch (e) {
        /* ignored */
      }
    })();
  }, [open]);

  // Get backend URL - use Vite proxy (relative paths) in dev, or configured URL
  const getBackendUrl = useCallback(() => {
    // In dev mode with Vite proxy, use empty string (relative URLs)
    // The proxy forwards /api/* and /broadcast to the backend automatically
    const apiUrl = import.meta.env.VITE_API_URL;
    if (apiUrl) {
      return apiUrl.replace(/\/api\/?$/, '');
    }
    
    // Check localStorage override (for production/manual config)
    const storedUrl = localStorage.getItem('BACKEND_URL');
    if (storedUrl) return storedUrl;
    
    // In Vite dev mode, return empty string to use relative paths (Vite proxy)
    if (import.meta.env.DEV) return '';
    
    // Production: use same-origin
    return `${window.location.protocol}//${window.location.host}`;
  }, []);

  const startBroadcast = async () => {
    try {
      setLoading(true);
      setError(null);
      
      const backendApiUrl = getBackendUrl();

      // Step 1: Create broadcast session on backend (permission check first)
      // Get auth token from central token store
      const authToken = tokenStore.getToken();
      let broadcastSessionId = null;

      const response = await fetchWithAuth(`${backendApiUrl}/api/broadcast/start`, {
        method: 'POST',
        body: JSON.stringify({
          deviceIds: selectedDevices.map(d => d._id),
          teacherName,
          teacherId,
          streamSettings: {
            resolution: '1280x720',
            frameRate: 30,
            quality: 65
          }
        })
      });

      if (response.ok) {
        setHasActiveSession(false);
        const data = await response.json();
        broadcastSessionId = data.broadcast?.sessionId || data.sessionId;
      } else {
        const errorData = await response.json().catch(() => ({}));
        // If user lacks teacher role, backend returns 403 with error 'Teacher role required'
        if (response.status === 403) {
          const msg = errorData && errorData.error ? errorData.error : 'Teacher role required';
          setError(msg + '. You must be logged in as a teacher or admin to start broadcasts.');
          setLoading(false);
          return;
        }
        // Check if it's a conflict (existing session) that can be force-stopped
        if (response.status === 409 && errorData && errorData.canForceStop) {
          console.warn('Existing broadcast conflict detected; attempting force-stop -> start');
          try {
            const retryRes = await fetchWithAuth(`${backendApiUrl}/api/broadcast/start`, {
              method: 'POST',
              body: JSON.stringify({
                deviceIds: selectedDevices.map(d => d._id),
                teacherName,
                teacherId,
                streamSettings: { resolution: '1280x720', frameRate: 30, quality: 65 },
                forceStop: true
              })
            });
            if (!retryRes.ok) {
              const rd = await retryRes.json().catch(() => ({}));
              setError(typeof rd.error === 'string' ? rd.error : (rd.error?.message || 'Failed to force-start broadcast'));
              setLoading(false);
              setHasActiveSession(true);
              return;
            }
            // Success on retry — continue to screen capture
            const retryData = await retryRes.json();
            broadcastSessionId = retryData.broadcast?.sessionId || retryData.sessionId;
            setHasActiveSession(false);
          } catch (retryErr) {
            console.error('Force-start retry failed:', retryErr);
            setError('Failed to stop existing broadcast');
            setLoading(false);
            setHasActiveSession(true);
            return;
          }
        } else if (response.status === 409) {
          setHasActiveSession(true);
          setLoading(false);
          return;
        } else {
          setLoading(false);
          throw new Error(errorData.error || 'Failed to start broadcast');
        }
      }

      if (!broadcastSessionId) {
        setError('Failed to get broadcast session ID');
        setLoading(false);
        return;
      }

      setSessionId(broadcastSessionId);

      // Step 1.5: Now request screen capture from user (after permissions checked)
      // Feature-detect getDisplayMedia — warn on insecure context but still try
      if (typeof window !== 'undefined' && window.isSecureContext === false) {
        console.warn(
          '[Broadcast] Not a secure context — screen sharing may not work. ' +
          'For best results use HTTPS or localhost. ' +
          'Chrome users: add ' + window.location.origin + ' to chrome://flags/#unsafely-treat-insecure-origin-as-secure'
        );
      }
      const requestDisplayMedia = async (constraints) => {
        if (navigator && navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function') {
          return await navigator.mediaDevices.getDisplayMedia(constraints);
        }
        if (navigator && typeof navigator.getDisplayMedia === 'function') {
          // Legacy (rare) fallback
          return await navigator.getDisplayMedia(constraints);
        }
        let msg = 'Screen sharing is not supported in this browser or context.';
        if (typeof window !== 'undefined' && window.isSecureContext === false) {
          msg = 'Screen sharing requires a secure context. Options:\n' +
            '1. Access via https:// (configure SSL)\n' +
            '2. Access via http://localhost:' + (window.location.port || '5173') + '\n' +
            '3. Chrome: Add ' + window.location.origin + ' to chrome://flags/#unsafely-treat-insecure-origin-as-secure';
        }
        throw new Error(msg);
      };

      let stream;
      try {
        stream = await requestDisplayMedia({
          video: {
            cursor: 'always',
            displaySurface: 'monitor',
            logicalSurface: true,
            width: { ideal: 1920, max: 1920 },
            height: { ideal: 1080, max: 1080 },
            frameRate: { ideal: 30, max: 60 }
          },
          audio: false
        });
      } catch (err) {
        console.error('Screen capture request failed:', err);
        setError(err && err.message ? err.message : 'Screen capture not available');
        setLoading(false);
        return;
      }

      mediaStreamRef.current = stream;

      // Handle user stopping screen share from browser UI
      stream.getVideoTracks()[0].addEventListener('ended', () => {
        console.warn('⚠️ User stopped screen sharing from browser');
        stopBroadcast();
      });

      // Step 2.5: Send START_BROADCAST command to all selected devices (in parallel)

      // Build broadcast params once for all devices
      const buildBroadcastParams = () => {
        const websocketUrl = backendApiUrl && backendApiUrl.length > 0
          ? backendApiUrl.replace(/^https?:/i, window.location.protocol === 'https:' ? 'wss:' : 'ws:').replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:') + '/broadcast'
          : buildWs('/broadcast');

        // Derive SFU URL from the backend URL so agents can connect to SFU
        let sfuUrl = '';
        try {
          const base = backendApiUrl || window.location.origin;
          const u = new URL(base);
          sfuUrl = `${u.protocol}//${u.hostname}:4002`;
        } catch (_) {
          sfuUrl = `http://${window.location.hostname}:4002`;
        }

        return {
          sessionId: broadcastSessionId,
          teacherName,
          teacherId,
          websocketUrl,
          backendUrl: (backendApiUrl ? backendApiUrl.replace(/\/$/, '') : '') + '/api',
          sfu: true,           // Tell agents to use SFU as primary transport
          sfuUrl,              // SFU server URL for agents
          streamSettings: {
            resolution: '1280x720',
            frameRate: 30,
            quality: 65
          }
        };
      };
      const broadcastCmdParams = buildBroadcastParams();

      // Send commands in parallel for fast startup with 50+ devices
      await Promise.allSettled(selectedDevices.map(async (device) => {
        try {
          const response = await fetchWithAuth(`${backendApiUrl}/api/devices/${device._id}/command`, {
            method: 'POST',
            body: JSON.stringify({
              command: 'START_BROADCAST',
              params: broadcastCmdParams
            })
          });
          
          if (response.ok) {
          } else {
            console.error(`❌ Failed to send command to ${device.name}: ${response.status}`);
          }
        } catch (cmdError) {
          console.error(`❌ Failed to send command to ${device.name}:`, cmdError);
        }
      }));

      // Step 3: Connect to WebSocket server
      // Create a teacher device id for the WS session and include role in query params
      const wsTeacherId = `teacher_${Date.now()}`;
      // Attempt to connect using helper (this also sends join_as_teacher)
      await connectToBroadcastWebSocket(broadcastSessionId, { teacherId: wsTeacherId, teacherName, authToken, backendApiUrl, autoJoin: true });

      // Step 4: Set up video processing
      setupVideoProcessing(stream);

      setBroadcasting(true);
      setLoading(false);

      // Expose chat to PrivacyShield via global bus
      broadcastChatBus.registerSender((text, senderName) => {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          const msg = { type: 'broadcast-chat', senderName, message: text, timestamp: Date.now() };
          wsRef.current.send(JSON.stringify(msg));
          // Also add to local chat list
          const localMsg = { id: Date.now() + Math.random(), text, sender: 'teacher', senderName: senderName || 'You', senderId: teacherId, timestamp: Date.now() };
          setComments(prev => [...prev.slice(-99), localMsg]);
          // Push back to bus so PrivacyShield sees the teacher's own message
          broadcastChatBus.pushMessage(localMsg);
        }
      });
      broadcastChatBus.setActive(true);

      // Privacy Shield is handled by the Agent (Electron kiosk window + input block)
      // on student devices — no need for an admin-side overlay.
      // privacyShield.activate();

      // Start stats monitoring - use ref-based approach for accurate FPS
      fpsTrackingRef.current = { lastTime: Date.now(), lastFrameCount: 0 };
      statsIntervalRef.current = setInterval(() => {
        // Read frame count from ref (updated in hot loop without re-renders)
        const currentFrames = framesSentRef.current;
        const now = Date.now();
        const elapsed = (now - fpsTrackingRef.current.lastTime) / 1000;
        const framesDelta = currentFrames - fpsTrackingRef.current.lastFrameCount;
        const currentFps = elapsed > 0.5 ? Math.round(framesDelta / elapsed) : 0;
        
        fpsTrackingRef.current.lastTime = now;
        fpsTrackingRef.current.lastFrameCount = currentFrames;
        
        // Sync ref → state once per second (single re-render instead of 30/sec)
        setFramesSent(currentFrames);
        setStreamStats(prev => ({
          ...prev,
          fps: currentFps,
          quality: currentFps > 25 ? 'good' : currentFps > 15 ? 'fair' : 'poor'
        }));
      }, 1000); // Update every second for more responsive display

    } catch (err) {
      console.error('Error starting broadcast:', err);
      setError(err.message || 'Failed to start broadcast');
      setLoading(false);
      
      // Cleanup
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach(track => track.stop());
        mediaStreamRef.current = null;
      }
    }
  };

  const setupVideoProcessing = (stream) => {
    // Cancel any prior capture loop to prevent parallel loops
    if (timerWorkerRef.current) {
      timerWorkerRef.current.terminate();
      timerWorkerRef.current = null;
    }
    if (frameIntervalRef.current) {
      cancelAnimationFrame(frameIntervalRef.current);
      frameIntervalRef.current = null;
    }

    // Create video element to play the stream
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true; // Required for autoplay to succeed without user gesture
    video.play();
    videoRef.current = video;

    // Create canvas for frame capture - HIGH QUALITY settings
    const canvas = document.createElement('canvas');
    canvasRef.current = canvas;
    
    // Wait for video metadata to get proper dimensions
    video.onloadedmetadata = () => {
      // ────────── ADAPTIVE RESOLUTION for WS/JPEG path ──────────
      // On LAN, keep resolution higher longer for text readability.
      // Only drop to 960×540 at very high viewer counts.
      const getAdaptiveResolution = (viewers) => {
        if (viewers >= 100) return { maxW: 960, maxH: 540 };
        return { maxW: 1280, maxH: 720 };
      };

      const { maxW, maxH } = getAdaptiveResolution(connectedCountRef.current || 0);
      let width = video.videoWidth || 1280;
      let height = video.videoHeight || 720;
      
      // Scale down to adaptive cap
      if (width > maxW || height > maxH) {
        const scale = Math.min(maxW / width, maxH / height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      
      canvas.width = width;
      canvas.height = height;
      
      const ctx = canvas.getContext('2d', { 
        alpha: false, 
        desynchronized: true,
        willReadFrequently: false
      });

      let frameCount = 0;
      const targetFPS = 40; // 40 FPS — matches frameOptimizer ≤15 students tier
      let frameInterval = 1000 / targetFPS;
      let lastFrameTime = 0;
      let pendingBlob = false; // Prevent frame buildup
      
      // Pre-allocate header buffer (reused every frame)
      const headerBuf = new ArrayBuffer(4);
      const headerView = new DataView(headerBuf);
      const headerBytes = new Uint8Array(headerBuf);

      // ────────── ADAPTIVE QUALITY based on viewer count ──────────
      // On LAN bandwidth is plentiful, so keep quality high even at 200 devices.
      // The SFU path handles most devices via WebRTC. WS fallback needs quality for text readability.
      const getAdaptiveQuality = () => {
        const viewers = connectedCountRef.current || 0;
        if (viewers <= 10)  return 0.82;  // Few viewers — crisp quality
        if (viewers <= 30)  return 0.78;  // Small/medium lab
        if (viewers <= 80)  return 0.72;  // Medium/large lab
        if (viewers <= 150) return 0.65;  // Large lab — still readable text
        return 0.58;                      // 150+ viewers — favour throughput
      };

      // ────────── ADAPTIVE FPS based on viewer count ──────────
      const getAdaptiveFPS = () => {
        const viewers = connectedCountRef.current || 0;
        if (viewers <= 15) return 40;
        if (viewers <= 50) return 30;
        if (viewers <= 100) return 25;
        return 20;
      };

      // Periodically re-evaluate resolution when viewer count changes significantly
      let lastAdaptiveCheck = 0;
      let lastViewerBucket = 0; // 0 = <40, 1 = >=40

      // Use OffscreenCanvas for faster encoding if available
      let offscreen = null;
      let offscreenCtx = null;
      try {
        if (typeof OffscreenCanvas !== 'undefined') {
          offscreen = new OffscreenCanvas(canvas.width, canvas.height);
          offscreenCtx = offscreen.getContext('2d', { alpha: false, desynchronized: true });
        }
      } catch (e) {
        offscreen = null;
        offscreenCtx = null;
      }

      // ────────── CAPTURE FRAME FUNCTION ──────────
      // Shared by both Worker timer and rAF paths
      const captureFrame = () => {
        // Skip this tick if critical refs are gone
        if (!videoRef.current || !canvasRef.current) return;
        // Skip sending if WS is not ready (temporary — will retry on next tick)
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
        
        // BACKPRESSURE: Skip frame if WS send buffer is building up (prevents OOM + lag)
        // Lower threshold (1MB) detects congestion faster than 2MB
        if (wsRef.current.bufferedAmount > 1 * 1024 * 1024) return;
        
        const now = performance.now();

        // Adaptive FPS — re-evaluate target FPS every capture tick (cheap integer compare)
        const adaptiveFps = getAdaptiveFPS();
        frameInterval = 1000 / adaptiveFps;

        const elapsed = now - lastFrameTime;
        
        // Only capture if enough time has passed AND previous frame finished encoding
        if (elapsed >= frameInterval && !pendingBlob && video.readyState === video.HAVE_ENOUGH_DATA) {
          lastFrameTime = now;
          pendingBlob = true;

          // Adaptive JPEG quality — scales down as viewers increase
          const quality = getAdaptiveQuality();

          // Adaptive resolution — check every 5s if we should resize canvas
          if (now - lastAdaptiveCheck > 5000) {
            lastAdaptiveCheck = now;
            const viewers = connectedCountRef.current || 0;
            const bucket = viewers >= 40 ? 1 : 0;
            if (bucket !== lastViewerBucket) {
              lastViewerBucket = bucket;
              const { maxW, maxH } = getAdaptiveResolution(viewers);
              let newW = video.videoWidth || 1280;
              let newH = video.videoHeight || 720;
              if (newW > maxW || newH > maxH) {
                const s = Math.min(maxW / newW, maxH / newH);
                newW = Math.round(newW * s);
                newH = Math.round(newH * s);
              }
              if (canvas.width !== newW || canvas.height !== newH) {
                canvas.width = newW;
                canvas.height = newH;
                if (offscreen) {
                  offscreen.width = newW;
                  offscreen.height = newH;
                  offscreenCtx = offscreen.getContext('2d', { alpha: false, desynchronized: true });
                }
              }
            }
          }

          // Helper: encode header + JPEG and send via WS
          const sendBuffer = (buffer) => {
            if (!buffer || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
            try {
              headerView.setUint32(0, frameCount, true);
              const combined = new Uint8Array(4 + buffer.byteLength);
              combined.set(headerBytes, 0);
              combined.set(new Uint8Array(buffer), 4);
              wsRef.current.send(combined.buffer);
              frameCount++;
              framesSentRef.current = frameCount;
            } catch (e) {
              /* ignored */
            }
          };

          // Fast path: OffscreenCanvas.convertToBlob (non-blocking, runs off main thread)
          if (offscreen && offscreenCtx) {
            offscreenCtx.drawImage(video, 0, 0, offscreen.width, offscreen.height);
            offscreen.convertToBlob({ type: 'image/jpeg', quality }).then(blob => {
              pendingBlob = false;
              if (!blob) return;
              return blob.arrayBuffer();
            }).then(sendBuffer).catch(() => { pendingBlob = false; });
            return;
          }
          
          // Fallback: regular canvas.toBlob
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          canvas.toBlob((blob) => {
            pendingBlob = false;
            if (!blob) return;
            blob.arrayBuffer().then(sendBuffer).catch(() => {});
          }, 'image/jpeg', quality);
        }
      };
      
      // ────────── TIMER: Web Worker (reliable in background tabs) ──────────
      // requestAnimationFrame pauses when the browser tab is hidden or minimized.
      // A Web Worker's setInterval keeps firing at full speed regardless of tab visibility.
      // This is the KEY fix for "broadcast stops when switching tabs".
      try {
        const workerCode = `let iv=null;self.onmessage=e=>{if(e.data==='stop'){clearInterval(iv);iv=null}else{if(iv)clearInterval(iv);iv=setInterval(()=>self.postMessage('t'),e.data)}};`;
        const blob = new Blob([workerCode], { type: 'application/javascript' });
        const worker = new Worker(URL.createObjectURL(blob));
        worker.onmessage = captureFrame;
        worker.postMessage(Math.round(frameInterval)); // e.g. 25ms for 40fps
        timerWorkerRef.current = worker;
      } catch (e) {
        // Fallback: if Workers not available, use requestAnimationFrame (won't work in background tabs)
        console.warn('⚠️ Web Worker timer unavailable, falling back to requestAnimationFrame', e);
        const rAFLoop = () => {
          frameIntervalRef.current = requestAnimationFrame(rAFLoop);
          captureFrame();
        };
        frameIntervalRef.current = requestAnimationFrame(rAFLoop);
      }
    };
  };

  const handleWebSocketMessage = useCallback((message) => {
    // Defensive handling: some servers may forward nested signaling payloads
    try {
      if (!message || typeof message !== 'object') return;
      const t = message.type || (message.data && message.data.type) || null;
      switch (t) {
        case 'joined':
        case 'broadcast_joined':
          // Update connected count if provided
          if (message.broadcastInfo && typeof message.broadcastInfo.studentCount === 'number') {
            setConnectedCount(message.broadcastInfo.studentCount);
          }
          break;

        case 'student_joined':
          if (typeof message.totalStudents === 'number') setConnectedCount(message.totalStudents);
          else setConnectedCount(prev => prev + 1);
          break;

        case 'student_left':
        case 'student_disconnected':
          if (typeof message.totalStudents === 'number') setConnectedCount(message.totalStudents);
          else setConnectedCount(prev => Math.max(0, prev - 1));
          break;

        case 'frame_ack':
          // Acknowledgement: update framesSent ref (synced to state in stats interval)
          if (typeof message.frameNumber === 'number') {
            framesSentRef.current = message.frameNumber;
          }
          break;

        case 'offer':
        case 'answer':
        case 'ice-candidate':
          // Signaling messages forwarded by backend
          break;

        case 'broadcast-start':
          break;

        case 'broadcast-stop':
        case 'teacher-left':
          setHasActiveSession(false);
          break;

        case 'pong':
          // heartbeat
          break;

        case 'stats_update':
          // Server sends periodic stats about viewers
          if (message.stats) {
            if (typeof message.stats.totalStudents === 'number') {
              setConnectedCount(message.stats.totalStudents);
            } else if (typeof message.stats.webrtcViewers === 'number') {
              setConnectedCount(message.stats.webrtcViewers);
            }
            // Don't override client-side FPS tracking — server currentFps is the
            // configured target, not actual measured send rate. Client-side
            // measurement in statsIntervalRef is more accurate.
            if (typeof message.stats.averageLatency === 'number') {
              setStreamStats(prev => ({ ...prev, latency: message.stats.averageLatency }));
            }
          }
          break;

        case 'quality_changed':
          // Server adjusted quality based on viewer count
          break;

        case 'broadcast-message':
          // Legacy message from server or student
          if (message.message) {
            const chatMsg = {
              id: Date.now() + Math.random(),
              text: typeof message.message === 'string' ? message.message : message.message.text || JSON.stringify(message.message),
              sender: message.senderType || 'student',
              senderName: message.senderName || message.senderType || 'Student',
              senderId: message.senderId || 'unknown',
              timestamp: message.timestamp || Date.now()
            };
            setComments(prev => [...prev.slice(-99), chatMsg]);
            if (!chatOpenRef.current) setUnreadCount(prev => prev + 1);
          }
          break;

        case 'broadcast-chat':
          // Bidirectional chat message from student or teacher
          if (message.message) {
            const chatSenderName = message.senderName || 'Student';
            const chatMsg = {
              id: Date.now() + Math.random(),
              text: message.message,
              sender: message.senderType || 'student',
              senderName: chatSenderName,
              senderId: message.senderId || 'unknown',
              timestamp: message.timestamp || Date.now()
            };
            setComments(prev => {
              return [...prev.slice(-99), chatMsg];
            });
            // Push to global chat bus so PrivacyShield can show it
            broadcastChatBus.pushMessage(chatMsg);
            if (!chatOpenRef.current) setUnreadCount(prev => prev + 1);
            // Popup notification for student messages (not teacher's own echo)
            if (message.senderType !== 'teacher') {
              enqueuePopup({
                type: 'chat',
                icon: '💬',
                title: chatSenderName,
                body: message.message.length > 80 ? message.message.substring(0, 80) + '…' : message.message,
                duration: 4000
              });
            }
          }
          break;

        case 'hand-raise':
          // Student raised hand
          {
            const hrName = message.studentName || message.deviceId || 'Student';
            setRaisedHands(prev => {
              if (prev.some(h => h.studentId === message.studentId)) return prev;
              return [...prev, {
                studentId: message.studentId,
                studentName: hrName,
                deviceId: message.deviceId,
                timestamp: message.timestamp || Date.now()
              }];
            });
            enqueuePopup({
              type: 'hand',
              icon: '✋',
              title: hrName,
              body: 'raised their hand',
              duration: 5000
            });
          }
          break;

        case 'hand-lower':
          // Student lowered hand
          setRaisedHands(prev => prev.filter(h => h.studentId !== message.studentId));
          break;

        case 'hand-lower-all':
          // Teacher lowered all hands
          setRaisedHands([]);
          break;

        case 'error':
          console.error('WebSocket error:', message.message || message.error);
          {
            const errMsg = message.message || message.error;
            setError(typeof errMsg === 'string' ? errMsg : (errMsg?.message || 'Unknown WS error'));
          }
          break;

        default:
          // If message contains nested payload, try to handle it
          if (message && message.data && typeof message.data === 'object' && message.data.type) {
            if (handleWebSocketMessageRef.current) handleWebSocketMessageRef.current(message.data);
            return;
          }
          // Otherwise log for debugging but avoid noisy unknown logs
      }
    } catch (e) {
      console.error('Error handling WS message:', e, message);
    }
  }, []);

  // Keep the ref always pointing to the latest handler (avoids stale closures in WS callbacks)
  useEffect(() => {
    handleWebSocketMessageRef.current = handleWebSocketMessage;
  }, [handleWebSocketMessage]);

  // Keep chatOpenRef in sync with chatOpen state
  useEffect(() => {
    chatOpenRef.current = chatOpen;
  }, [chatOpen]);

  // Keep broadcastingRef / sessionIdRef in sync
  useEffect(() => {
    broadcastingRef.current = broadcasting;
  }, [broadcasting]);
  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  // Connect helper: reusable WebSocket connection logic
  const connectToBroadcastWebSocket = async (broadcastSessionId, options = {}) => {
    const { teacherId = `teacher_${Date.now()}`, teacherName: tName = teacherName, authToken: token = tokenStore.getToken(), backendApiUrl: backendApi = getBackendUrl(), autoJoin = false } = options;
    try {
      const tokenParam = token ? `&token=${encodeURIComponent(token)}` : '';
      // Build path-only WS URL so buildWsUrl can resolve origin correctly
      // This ensures the Vite dev proxy or same-origin is used in dev mode
      const wsPath = `/broadcast?broadcastId=${broadcastSessionId}&type=teacher&deviceId=${teacherId}${tokenParam}`;
      const wsUrl = buildWs(wsPath);
      // Close previous WS & its ping interval to prevent leaks
      if (wsRef.current) {
        try {
          if (wsRef.current._pingInterval) clearInterval(wsRef.current._pingInterval);
          wsRef.current.onclose = null; // prevent reconnect from old WS
          wsRef.current.close();
        } catch (e) { /* ignored */ }
      }
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (autoJoin) {
          const joinMessage = { type: 'join_as_teacher', sessionId: broadcastSessionId, teacherName: tName };
          try { ws.send(JSON.stringify(joinMessage)); } catch (e) { console.error('Failed to send join_as_teacher', e); }
        }
        // keepalive
        const pingInterval = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
          else clearInterval(pingInterval);
        }, 10000);
        ws._pingInterval = pingInterval;
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          // Use ref to always call the latest handler (avoids stale closure)
          const handler = handleWebSocketMessageRef.current || handleWebSocketMessage;
          // support batched messages
          if (msg && msg.type === 'batch' && Array.isArray(msg.messages)) {
            msg.messages.forEach(m => handler(m));
          } else {
            handler(msg);
          }
        } catch (err) {
          console.error('Error parsing WS message:', err, 'raw:', typeof ev.data === 'string' ? ev.data.substring(0, 200) : ev.data);
        }
      };

      ws.onerror = (err) => { console.error('❌ WebSocket error', err); setError('WebSocket error'); };

      ws.onclose = (ev) => {
        if (ws._pingInterval) clearInterval(ws._pingInterval);

        // If teacher is actively broadcasting, attempt to reconnect instead of stopping
        const currentSessionId = sessionIdRef.current;
        if (broadcastingRef.current && currentSessionId) {
          setError('Connection lost, reconnecting...');
          
          // Clear any existing reconnect timer
          if (wsReconnectTimerRef.current) clearTimeout(wsReconnectTimerRef.current);
          
          let attempt = 0;
          const MAX_RECONNECT = 5;
          const tryReconnect = async () => {
            attempt++;
            if (attempt > MAX_RECONNECT) {
              console.error('❌ Max reconnect attempts reached, stopping broadcast');
              setError('Failed to reconnect after multiple attempts');
              if (stopBroadcastRef.current) stopBroadcastRef.current();
              return;
            }
            try {
              await connectToBroadcastWebSocket(currentSessionId, { autoJoin: true });
              setError(null);
            } catch (e) {
              console.error(`❌ Reconnect attempt ${attempt} failed:`, e?.message || e);
              const delay = Math.min(1000 * Math.pow(2, attempt), 10000);
              wsReconnectTimerRef.current = setTimeout(tryReconnect, delay);
            }
          };
          // Start first reconnect after 1s
          wsReconnectTimerRef.current = setTimeout(tryReconnect, 1000);
        } else {
          // Not broadcasting — just clean up
          if (broadcastingRef.current) {
            setError('WebSocket closed');
            if (stopBroadcastRef.current) stopBroadcastRef.current();
          }
        }
      };

      return ws;
    } catch (err) {
      console.error('Failed to connect WS:', err);
      setError('Failed to connect to broadcast server');
      throw err;
    }
  };

  // Send a chat message to all broadcast participants (uses broadcast-chat type)
  const sendChat = useCallback(() => {
    // Frontend sanitization: strip HTML tags, collapse whitespace, enforce 500-char limit
    const sanitized = commentText.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!sanitized || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const safeName = (teacherName || 'Teacher').replace(/<[^>]*>/g, '').trim().slice(0, 50);
    const msg = {
      type: 'broadcast-chat',
      senderName: safeName,
      message: sanitized,
      timestamp: Date.now()
    };
    try {
      wsRef.current.send(JSON.stringify(msg));
      // Add to local chat list immediately
      const localMsg = {
        id: Date.now() + Math.random(),
        text: sanitized,
        sender: 'teacher',
        senderName: safeName || 'You',
        senderId: teacherId,
        timestamp: Date.now()
      };
      setComments(prev => [...prev.slice(-99), localMsg]);
      // Push to global chat bus so PrivacyShield can show it
      broadcastChatBus.pushMessage(localMsg);
      setCommentText('');
    } catch (e) {
      console.error('Failed to send chat message:', e);
    }
  }, [commentText, teacherName, teacherId]);

  // Lower all raised hands
  const lowerAllHands = useCallback(() => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    try {
      wsRef.current.send(JSON.stringify({ type: 'hand-lower-all', timestamp: Date.now() }));
      setRaisedHands([]);
    } catch (e) {
      console.error('Failed to lower all hands:', e);
    }
  }, []);

  // Auto-scroll chat to bottom on new messages
  useEffect(() => {
    if (chatEndRef.current) {
      chatEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [comments]);

  const stopBroadcast = useCallback(async () => {
    try {
      setLoading(true);

      // Stop timer worker (primary) and animation frame (fallback)
      if (timerWorkerRef.current) {
        timerWorkerRef.current.postMessage('stop');
        timerWorkerRef.current.terminate();
        timerWorkerRef.current = null;
      }
      if (frameIntervalRef.current) {
        cancelAnimationFrame(frameIntervalRef.current);
        frameIntervalRef.current = null;
      }

      // Disconnect from broadcast chat bus
      broadcastChatBus.unregisterSender();
      broadcastChatBus.setActive(false);
      if (statsIntervalRef.current) {
        clearInterval(statsIntervalRef.current);
        statsIntervalRef.current = null;
      }

      // Stop media stream
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach(track => track.stop());
        mediaStreamRef.current = null;
      }

      // Mark that we're intentionally stopping — prevents onclose from reconnecting
      broadcastingRef.current = false;

      // Close WebSocket
      if (wsRef.current) {
        // Clean up ping interval
        if (wsRef.current._pingInterval) {
          clearInterval(wsRef.current._pingInterval);
        }
        wsRef.current.close();
        wsRef.current = null;
      }

      // Clear any pending reconnect timer
      if (wsReconnectTimerRef.current) {
        clearTimeout(wsReconnectTimerRef.current);
        wsReconnectTimerRef.current = null;
      }

      // Clean up video and canvas
      if (videoRef.current) {
        videoRef.current.srcObject = null;
        videoRef.current = null;
      }
      canvasRef.current = null;

      // Send STOP_BROADCAST command to all devices (in parallel)
      const backendApiUrl = getBackendUrl();
      const authToken = tokenStore.getToken();
      await Promise.allSettled(selectedDevices.map(async (device) => {
        try {
          await fetchWithAuth(`${backendApiUrl}/api/devices/${device._id}/command`, {
            method: 'POST',
            body: JSON.stringify({
              command: 'STOP_BROADCAST',
              params: { sessionId }
            })
          });
        } catch (cmdError) {
          console.error(`❌ Failed to send stop command to ${device.name}:`, cmdError);
        }
      }));

      // Notify backend to stop broadcast
      if (sessionId) {
        const backendApiUrl = getBackendUrl();
        const authToken = tokenStore.getToken();
        await fetchWithAuth(`${backendApiUrl}/api/broadcast/stop`, {
          method: 'POST',
          body: JSON.stringify({
            sessionId,
            teacherName
          })
        });
      }

      // Reset state
      setBroadcasting(false);
      setSessionId(null);
      setConnectedCount(0);
      framesSentRef.current = 0;
      setFramesSent(0);
      setHasActiveSession(false);
      setStreamStats({ fps: 0, latency: 0, quality: 'good' });
      setLoading(false);

      // Deactivate Privacy Shield now that broadcast is over
      if (privacyShield && typeof privacyShield.deactivate === 'function') {
        privacyShield.deactivate();
      }

    } catch (err) {
      console.error('Error stopping broadcast:', err);
      setError(err.message || 'Failed to stop broadcast');
      setLoading(false);
    }
  }, [selectedDevices, sessionId, teacherName, getBackendUrl]);

  // Keep a ref to the stopBroadcast function to avoid referencing a
  // function before it's initialized from top-level effects.
  useEffect(() => {
    stopBroadcastRef.current = stopBroadcast;
    return () => { stopBroadcastRef.current = null; };
  }, [stopBroadcast]);

  // Stop any active broadcast for this teacher (fallback to force-stop for admins)
  const forceStopAllBroadcasts = async () => {
    try {
      setLoading(true);
      setError(null);

      const backendApiUrl = getBackendUrl();
      const authToken = tokenStore.getToken();

      // 1) Try to stop the current teacher-owned broadcast (works for teacher/admin)
      let stopped = false;
      let activeSession = sessionId;
      if (!activeSession) {
        try {
          const activeRes = await fetchWithAuth(`${backendApiUrl}/api/broadcast/active`);
          if (activeRes.ok) {
            const activeJson = await activeRes.json();
            activeSession = activeJson?.sessionId || null;
          }
        } catch (e) {
          // ignore, will fallback to force-stop
        }
      }

      if (activeSession) {
        const stopRes = await fetchWithAuth(`${backendApiUrl}/api/broadcast/stop`, {
          method: 'POST',
          body: JSON.stringify({ sessionId: activeSession, teacherName })
        });
        if (stopRes.ok) {
          stopped = true;
        } else {
          const errJson = await stopRes.json().catch(() => ({}));
          console.warn('Stop broadcast failed, will try force-stop:', stopRes.status, errJson?.error);
        }
      }

      // 2) If teacher stop failed (403/500/etc.) and user is admin, attempt force-stop-all
      if (!stopped) {
        const forceRes = await fetchWithAuth(`${backendApiUrl}/api/broadcast/force-stop-all`, {
          method: 'POST'
        });
        if (!forceRes.ok) {
          const errorData = await forceRes.json().catch(() => ({}));
          throw new Error(errorData.error || 'Failed to stop broadcasts');
        }
      }

      // Reset UI state
      setHasActiveSession(false);
      setSessionId(null);
      setBroadcasting(false);
      setConnectedCount(0);
      framesSentRef.current = 0;
      setFramesSent(0);
      setStreamStats({ fps: 0, latency: 0, quality: 'good' });
      setError(null);
    } catch (err) {
      console.error('Error stopping broadcasts:', err);
      setError(err.message || 'Failed to stop broadcasts');
    } finally {
      setLoading(false);
    }
  };

  // Re-send START_BROADCAST to all selected devices — re-admits students who exited via PIN
  const connectEveryone = useCallback(async () => {
    if (!sessionId || connectEveryoneLoading) return;
    try {
      setConnectEveryoneLoading(true);
      const backendApiUrl = getBackendUrl();

      const websocketUrl = backendApiUrl && backendApiUrl.length > 0
        ? backendApiUrl.replace(/^https?:/i, window.location.protocol === 'https:' ? 'wss:' : 'ws:').replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:') + '/broadcast'
        : buildWs('/broadcast');

      let sfuUrl = '';
      try {
        const base = backendApiUrl || window.location.origin;
        const u = new URL(base);
        sfuUrl = `${u.protocol}//${u.hostname}:4002`;
      } catch (_) {
        sfuUrl = `http://${window.location.hostname}:4002`;
      }

      const cmdParams = {
        sessionId,
        teacherName,
        teacherId,
        websocketUrl,
        backendUrl: (backendApiUrl ? backendApiUrl.replace(/\/$/, '') : '') + '/api',
        sfu: true,
        sfuUrl,
        streamSettings: { resolution: '1280x720', frameRate: 30, quality: 65 }
      };

      await Promise.allSettled(selectedDevices.map(async (device) => {
        try {
          await fetchWithAuth(`${backendApiUrl}/api/devices/${device._id}/command`, {
            method: 'POST',
            body: JSON.stringify({ command: 'START_BROADCAST', params: cmdParams })
          });
        } catch (e) {
          console.error(`Connect Everyone: failed to send to ${device.name}:`, e);
        }
      }));
    } catch (err) {
      console.error('Connect Everyone error:', err);
    } finally {
      setConnectEveryoneLoading(false);
    }
  }, [sessionId, selectedDevices, teacherName, teacherId, getBackendUrl, connectEveryoneLoading]);

  // Close modal and stop broadcast (used by Stop button and X when not broadcasting)
  const handleClose = () => {
    if (broadcasting && mediaStreamRef.current) {
      // Only stop broadcast if this modal owns the media stream (WS-based broadcast)
      stopBroadcast();
    } else if (broadcasting) {
      // Modal was reopened to view active session — just disconnect WS observer, don't stop broadcast
      if (wsRef.current) {
        try {
          if (wsRef.current._pingInterval) clearInterval(wsRef.current._pingInterval);
          wsRef.current.onclose = null;
          wsRef.current.close();
        } catch (_) {}
        wsRef.current = null;
      }
      setBroadcasting(false);
      broadcastingRef.current = false;
      setHasActiveSession(false);
      setSessionId(null);
      setConnectedCount(0);
    }
    keepBroadcastingRef.current = false;
    onClose();
  };

  // Keep broadcasting but close the modal (for "Keep Broadcasting" button)
  const handleKeepBroadcasting = () => {
    // Set flag to prevent cleanup from stopping broadcast
    keepBroadcastingRef.current = true;
    // Just close the modal, don't stop the broadcast
    // The WebSocket and media stream will continue running
    onClose();
  };

  const getQualityColor = (quality) => {
    switch (quality) {
      case 'good': return 'success';
      case 'fair': return 'warning';
      case 'poor': return 'error';
      default: return 'default';
    }
  };

  return (
    <>
    <Dialog 
      open={open} 
      onClose={broadcasting ? handleKeepBroadcasting : handleClose}
      maxWidth="md"
      fullWidth
      fullScreen={isMobileBroadcast}
      PaperProps={{
        sx: { minHeight: isMobileBroadcast ? undefined : '500px' }
      }}
    >
      <DialogTitle sx={{ 
        display: 'flex', 
        alignItems: 'center', 
        justifyContent: 'space-between',
        bgcolor: broadcasting ? 'error.main' : 'primary.main',
        color: 'white'
      }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <CastIcon />
          <Typography variant="h6">
            {broadcasting ? '🔴 Broadcasting' : 'Teacher Screen Broadcast'}
          </Typography>
          {isSfuFallback && !broadcasting && (
            <Chip label="WebSocket fallback" size="small" sx={{ ml: 1, color: 'white', borderColor: 'rgba(255,255,255,0.5)' }} variant="outlined" />
          )}
        </Box>
        <IconButton onClick={broadcasting ? handleKeepBroadcasting : handleClose} sx={{ color: 'white' }} aria-label="Close broadcast">
          <CloseIcon />
        </IconButton>
      </DialogTitle>

      <DialogContent dividers>
        {/* Info Alert */}
        {!broadcasting && (
          <Alert severity="info" icon={<InfoIcon />} sx={{ mb: 2 }}>
            You are about to broadcast your screen to <strong>{selectedDevices.length} device(s)</strong>.
            Students will see your screen in full-screen mode and their input will be locked.
          </Alert>
        )}

        {/* Error Display */}
        {error && (
          <Alert severity="error" icon={<ErrorIcon />} sx={{ mb: 2 }} onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {/* Active Session Warning with Stop Button */}
        {hasActiveSession && (
          <Alert 
            severity="warning" 
            icon={<WarningIcon />} 
            sx={{ mb: 2 }}
            action={
              <Button 
                color="error" 
                size="small" 
                variant="contained"
                onClick={forceStopAllBroadcasts}
                disabled={loading}
                startIcon={<StopIcon />}
              >
                Stop All Broadcasts
              </Button>
            }
          >
            There is an active broadcast session. Stop it before starting a new one.
          </Alert>
        )}

        {/* Target Devices */}
        <Paper elevation={2} sx={{ p: 2, mb: 2 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
            <PeopleIcon color="primary" />
            <Typography variant="subtitle1" fontWeight="bold">
              Target Devices ({selectedDevices.length})
            </Typography>
          </Box>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {selectedDevices.slice(0, 10).map(device => (
              <Chip 
                key={device._id}
                label={device.name}
                size="small"
                color={device.isOnline ? 'success' : 'default'}
                icon={device.isOnline ? <CheckCircleIcon /> : <ErrorIcon />}
              />
            ))}
            {selectedDevices.length > 10 && (
              <Chip 
                label={`+${selectedDevices.length - 10} more`}
                size="small"
                variant="outlined"
              />
            )}
          </Box>
        </Paper>

        {/* Broadcasting Stats */}
        {broadcasting && (
          <>
            {/* Exit PIN display */}
            {exitPinProp && (
              <Paper elevation={2} sx={{ p: 1.5, mb: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', bgcolor: 'warning.50', border: '1px solid', borderColor: 'warning.main', borderRadius: 2 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <VpnKeyIcon color="warning" fontSize="small" />
                  <Typography variant="subtitle2" fontWeight="bold" color="warning.dark">
                    Exit PIN:
                  </Typography>
                  <Typography variant="subtitle2" sx={{ fontFamily: 'monospace', fontWeight: 700, letterSpacing: 2, fontSize: '1.1rem', color: 'warning.dark' }}>
                    {showPinVisible ? exitPinProp : '••••'}
                  </Typography>
                </Box>
                <Tooltip title={showPinVisible ? 'Hide PIN' : 'Show PIN'}>
                  <IconButton size="small" onClick={() => setShowPinVisible(v => !v)} color="warning" aria-label={showPinVisible ? 'Hide PIN' : 'Show PIN'}>
                    {showPinVisible ? <VisibilityOffIcon fontSize="small" /> : <VisibilityIcon fontSize="small" />}
                  </IconButton>
                </Tooltip>
              </Paper>
            )}
            {/* Compact top stats bar */}
            <Paper elevation={2} sx={{ p: 1.5, mb: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <Chip icon={<PeopleIcon />} label={`${connectedCount} viewers`} size="small" color="primary" variant="outlined" />
                <Chip icon={<SignalIcon />} label={`${streamStats.fps} FPS`} size="small" color={getQualityColor(streamStats.quality)} variant="outlined" />
                <Chip label={`${streamStats.latency}ms`} size="small" variant="outlined" />
                <Chip label={`${framesSent} frames`} size="small" variant="outlined" />
              </Box>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                {/* Hand raise indicator */}
                <Tooltip title={raisedHands.length > 0 ? `${raisedHands.length} hand(s) raised` : 'No hands raised'}>
                  <IconButton
                    size="small"
                    color={raisedHands.length > 0 ? 'warning' : 'default'}
                    aria-label="Raised hands"
                    sx={{ animation: raisedHands.length > 0 ? 'pulse 1.5s infinite' : 'none',
                      '@keyframes pulse': { '0%,100%': { transform: 'scale(1)' }, '50%': { transform: 'scale(1.15)' } }
                    }}
                  >
                    <Badge badgeContent={raisedHands.length} color="warning">
                      <PanToolIcon />
                    </Badge>
                  </IconButton>
                </Tooltip>
                {/* Chat toggle */}
                <Tooltip title="Toggle Chat">
                  <IconButton size="small" color={chatOpen ? 'primary' : 'default'} onClick={() => { setChatOpen(v => !v); setUnreadCount(0); }} aria-label="Toggle chat">
                    <Badge badgeContent={unreadCount} color="error">
                      <ChatIcon />
                    </Badge>
                  </IconButton>
                </Tooltip>
              </Box>
            </Paper>

            {/* Connection Progress */}
            {connectedCount < selectedDevices.filter(d => d.isOnline).length && (
              <Alert severity="warning" icon={<WarningIcon />} sx={{ mb: 2 }}>
                Waiting for all devices to connect... ({connectedCount} / {selectedDevices.filter(d => d.isOnline).length} online devices)
              </Alert>
            )}

            {/* Raised Hands Panel */}
            <Collapse in={raisedHands.length > 0}>
              <Paper elevation={2} sx={{ p: 1.5, mb: 2, border: '2px solid', borderColor: 'warning.main', bgcolor: 'warning.50' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <PanToolIcon color="warning" fontSize="small" />
                    <Typography variant="subtitle2" fontWeight="bold" color="warning.dark">
                      Raised Hands ({raisedHands.length})
                    </Typography>
                  </Box>
                  {raisedHands.length > 0 && (
                    <Button size="small" variant="outlined" color="warning" onClick={lowerAllHands} sx={{ textTransform: 'none', fontSize: '0.75rem' }}>
                      Lower All Hands
                    </Button>
                  )}
                </Box>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                  {raisedHands.map(h => (
                    <Chip
                      key={h.studentId}
                      avatar={<Avatar sx={{ bgcolor: 'warning.main', width: 24, height: 24, fontSize: '0.7rem' }}>✋</Avatar>}
                      label={h.studentName}
                      size="small"
                      color="warning"
                      variant="outlined"
                      sx={{ fontWeight: 500 }}
                    />
                  ))}
                </Box>
              </Paper>
            </Collapse>

            {/* Chat Panel — Google Meet style */}
            <Collapse in={chatOpen}>
              <Paper elevation={3} sx={{ mb: 2, overflow: 'hidden', border: '1px solid', borderColor: 'divider', borderRadius: 2 }}>
                {/* Chat header */}
                <Box sx={{ px: 2, py: 1, bgcolor: 'primary.main', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <ChatIcon fontSize="small" />
                    <Typography variant="subtitle2" fontWeight="bold">Live Chat</Typography>
                    <Chip label={`${comments.length}`} size="small" sx={{ bgcolor: 'rgba(255,255,255,0.2)', color: 'white', height: 20, fontSize: '0.7rem' }} />
                  </Box>
                  <IconButton size="small" onClick={() => setChatOpen(false)} sx={{ color: 'white' }} aria-label="Close chat">
                    <CloseIcon fontSize="small" />
                  </IconButton>
                </Box>

                {/* Chat messages */}
                <Box sx={{
                  height: 250,
                  overflowY: 'auto',
                  px: 2,
                  py: 1,
                  bgcolor: 'grey.50',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 0.5,
                  '&::-webkit-scrollbar': { width: 6 },
                  '&::-webkit-scrollbar-thumb': { bgcolor: 'grey.400', borderRadius: 3 }
                }}>
                  {comments.length === 0 && (
                    <Box sx={{ textAlign: 'center', py: 4, color: 'grey.500' }}>
                      <ChatIcon sx={{ fontSize: 40, mb: 1, opacity: 0.3 }} />
                      <Typography variant="body2" color="text.secondary">
                        No messages yet. Students can chat and raise hands during the broadcast.
                      </Typography>
                    </Box>
                  )}
                  {comments.map(c => {
                    const isTeacher = c.sender === 'teacher';
                    return (
                      <Box
                        key={c.id}
                        sx={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: isTeacher ? 'flex-end' : 'flex-start',
                          maxWidth: '85%',
                          alignSelf: isTeacher ? 'flex-end' : 'flex-start'
                        }}
                      >
                        {!isTeacher && (
                          <Typography variant="caption" color="text.secondary" sx={{ ml: 1, mb: 0.2, fontWeight: 600 }}>
                            {c.senderName || 'Student'}
                          </Typography>
                        )}
                        <Box sx={{
                          px: 1.5,
                          py: 0.8,
                          borderRadius: isTeacher ? '12px 12px 4px 12px' : '12px 12px 12px 4px',
                          bgcolor: isTeacher ? 'primary.main' : 'white',
                          color: isTeacher ? 'white' : 'text.primary',
                          boxShadow: 1,
                          maxWidth: '100%',
                          wordBreak: 'break-word'
                        }}>
                          <Typography variant="body2" sx={{ fontSize: '0.85rem' }}>{c.text}</Typography>
                        </Box>
                        <Typography variant="caption" color="text.disabled" sx={{ mx: 1, mt: 0.2, fontSize: '0.65rem' }}>
                          {new Date(c.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </Typography>
                      </Box>
                    );
                  })}
                  <div ref={chatEndRef} />
                </Box>

                {/* Chat input */}
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 1.5, borderTop: '1px solid', borderColor: 'divider', bgcolor: 'white' }}>
                  <TextField
                    fullWidth
                    size="small"
                    placeholder="Send a message to everyone..."
                    value={commentText}
                    onChange={e => setCommentText(e.target.value.slice(0, 500))}
                    onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } }}
                    inputProps={{ maxLength: 500 }}
                    variant="outlined"
                    sx={{
                      '& .MuiOutlinedInput-root': {
                        borderRadius: '20px',
                        bgcolor: 'grey.100',
                        '& fieldset': { borderColor: 'transparent' },
                        '&:hover fieldset': { borderColor: 'grey.400' },
                        '&.Mui-focused fieldset': { borderColor: 'primary.main' }
                      }
                    }}
                  />
                  <IconButton
                    color="primary"
                    onClick={sendChat}
                    disabled={!commentText.trim()}
                    aria-label="Send message"
                    sx={{
                      bgcolor: commentText.trim() ? 'primary.main' : 'grey.300',
                      color: 'white',
                      '&:hover': { bgcolor: 'primary.dark' },
                      '&.Mui-disabled': { bgcolor: 'grey.300', color: 'grey.500' },
                      width: 36, height: 36
                    }}
                  >
                    <SendIcon fontSize="small" />
                  </IconButton>
                </Box>
              </Paper>
            </Collapse>

            {/* Chat toggle hint when panel is closed */}
            {!chatOpen && (
              <Box sx={{ textAlign: 'center', mb: 1 }}>
                <Button
                  size="small"
                  startIcon={<ChatIcon />}
                  onClick={() => { setChatOpen(true); setUnreadCount(0); }}
                  sx={{ textTransform: 'none', color: 'text.secondary' }}
                >
                  {unreadCount > 0 ? `Open Chat (${unreadCount} new)` : 'Open Chat'}
                </Button>
              </Box>
            )}

            {/* Connect Everyone and Stop Broadcast Buttons */}
            <Box sx={{ display: 'flex', justifyContent: 'center', gap: 2, mt: 2, flexWrap: 'wrap' }}>
              <Button
                variant="contained"
                color="success"
                size="large"
                startIcon={<PublicIcon />}
                onClick={connectEveryone}
                disabled={connectEveryoneLoading || !broadcasting}
                sx={{ 
                  px: 4, 
                  py: 1.5,
                  fontSize: '1.1rem',
                  fontWeight: 'bold'
                }}
              >
                {connectEveryoneLoading ? '⏳ Connecting...' : '📤 Connect Everyone'}
              </Button>
              <Button
                variant="contained"
                color="error"
                size="large"
                startIcon={<StopIcon />}
                onClick={stopBroadcast}
                disabled={loading}
                sx={{ 
                  px: 4, 
                  py: 1.5,
                  fontSize: '1.1rem',
                  fontWeight: 'bold'
                }}
              >
                🛑 Stop Broadcasting
              </Button>
            </Box>
          </>
        )}

        {/* Loading Indicator */}
        {loading && (
          <Box sx={{ display: 'flex', justifyContent: 'center', my: 3 }}>
            <CircularProgress />
          </Box>
        )}
      </DialogContent>

      <DialogActions sx={{ p: 2, bgcolor: 'grey.50' }}>
        <Button 
          onClick={broadcasting ? handleKeepBroadcasting : handleClose}
          disabled={loading}
        >
          {broadcasting ? 'Keep Broadcasting' : 'Cancel'}
        </Button>
        {!broadcasting ? (
          <Button
            variant="contained"
            color="primary"
            startIcon={<CastIcon />}
            onClick={startBroadcast}
            disabled={loading || selectedDevices.length === 0}
          >
            Start Broadcasting
          </Button>
        ) : (
          <Button
            variant="contained"
            color="error"
            startIcon={<StopIcon />}
            onClick={stopBroadcast}
            disabled={loading}
          >
            Stop Broadcasting
          </Button>
        )}
      </DialogActions>
    </Dialog>

    {/* Popup notifications for student chat & hand-raise — rendered outside Dialog for dashboard visibility */}
    <Snackbar
      open={!!activePopup}
      onClose={() => setActivePopup(null)}
      anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
      TransitionComponent={Slide}
      TransitionProps={{ direction: 'left' }}
      sx={{ zIndex: 99999 }}
    >
      {activePopup ? (
        <Alert
          severity={activePopup.type === 'hand' ? 'warning' : 'info'}
          variant="filled"
          onClose={() => setActivePopup(null)}
          icon={false}
          sx={{
            minWidth: 300,
            maxWidth: 400,
            boxShadow: '0 8px 32px rgba(0,0,0,0.28)',
            borderRadius: 2.5,
            alignItems: 'center',
            py: 1.2,
            '& .MuiAlert-message': { width: '100%' }
          }}
        >
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
            <Typography fontSize={24} sx={{ lineHeight: 1 }}>{activePopup.icon}</Typography>
            <Box sx={{ minWidth: 0, flex: 1 }}>
              <Typography variant="subtitle2" fontWeight={700} noWrap>
                {activePopup.title}
              </Typography>
              <Typography variant="body2" sx={{ opacity: 0.92, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {activePopup.body}
              </Typography>
            </Box>
          </Box>
        </Alert>
      ) : <div />}
    </Snackbar>
    </>
  );
};

export default BroadcastModal;
