import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNotifications } from '../contexts/NotificationContext';
import buildWsUrl from '../utils/buildWsUrl';
import {
  Dialog,
  DialogContent,
  Button,
  Box,
  Typography,
  CircularProgress,
  Alert,
  IconButton,
  Chip,
  FormControl,
  Select,
  MenuItem,
  Tooltip,
  Stack,
  Divider,
  Fade,
  useTheme,
  useMediaQuery
} from '@mui/material';
import {
  Close as CloseIcon,
  PlayArrow as PlayIcon,
  Stop as StopIcon,
  Download as DownloadIcon,
  Refresh as RefreshIcon,
  Fullscreen as FullscreenIcon,
  FullscreenExit as FullscreenExitIcon,
  FiberManualRecord as RecordIcon,
  Monitor as MonitorIcon,
  SignalWifiStatusbar4Bar as SignalIcon,
  SignalWifiOff as SignalOffIcon
} from '@mui/icons-material';
import tokenStore from '../services/tokenStore';
import { fetchWithAuth } from '../utils/fetchWithAuth';

const ScreenViewingModal = ({ open, onClose, device }) => {
  const [isConnected, setIsConnected] = useState(false);
  const [isViewing, setIsViewing] = useState(false);
  // `screenshotBase64` holds inline base64 payloads from agents.
  // `screenshotUrl` holds an HTTP(S) URL (presigned or proxied) to the image.
  const [screenshotBase64, setScreenshotBase64] = useState(null);
  const [screenshotFormat, setScreenshotFormat] = useState('jpeg');
  const [screenshotUrl, setScreenshotUrl] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  // sessionToken intentionally unused (reserved for future use)
  const [intervalMs, setIntervalMs] = useState(1000);
  const [lastUpdate, setLastUpdate] = useState(null);
  const [lastActivity, setLastActivity] = useState(null);
  const [connectionStatus, setConnectionStatus] = useState('disconnected');

  // HTTP polling fallback state — activated when the agent's WS-based
  // screen capture is unavailable (e.g. old agent binaries that block LAN WS).
  const [fallbackActive, setFallbackActive] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const theme = useTheme();
  const isSmallScreen = useMediaQuery(theme.breakpoints.down('md'));

  const imageRef = useRef(null);
  const wsRef = useRef(null);
  const reconnectRef = useRef({ attempts: 0, timer: null });
  const abortControllers = useRef(new Set());
  const initializeSessionRef = useRef(null);
  const fallbackTimerRef = useRef(null);
  const fallbackIntervalRef = useRef(null);
  const wsScreenshotReceivedRef = useRef(false);
  const wasViewingRef = useRef(false); // Tracks if viewing was active before disconnect
  const { info, success, error: notifyError } = useNotifications();

  const handleWebSocketMessage = useCallback((data) => {
    if (!data || typeof data !== 'object') return;

    switch (data.type) {
      case 'screenshot':
        // Mark that we received a WS screenshot — disables HTTP fallback
        wsScreenshotReceivedRef.current = true;
        // WS screenshots arrived — disable any active fallback polling
        if (fallbackIntervalRef.current) {
          clearInterval(fallbackIntervalRef.current);
          fallbackIntervalRef.current = null;
        }
        if (fallbackTimerRef.current) {
          clearTimeout(fallbackTimerRef.current);
          fallbackTimerRef.current = null;
        }
        setFallbackActive(false);
        // If the server included an inline base64 payload, prefer it for
        // lowest-latency rendering. Otherwise, if an S3 objectKey is provided
        // request a presigned GET URL and use that as the image src.
        if (data.data) {
          setScreenshotBase64(data.data);
          setScreenshotFormat(data.format || 'jpeg');
          setScreenshotUrl(null);
        } else if (data.objectKey) {
          // fetch presigned GET URL
          const ac = new AbortController();
          abortControllers.current.add(ac);
          fetchWithAuth(`/api/screen-viewing/presign-download?key=${encodeURIComponent(data.objectKey)}`, { signal: ac.signal })
            .then(r => r.json())
              .then(res => {
                if (res && res.url) setScreenshotUrl(res.url);
              })
              .catch(() => {})
              .finally(() => { abortControllers.current.delete(ac); });
          setScreenshotBase64(null);
        }
        setLastUpdate(data.timestamp || Date.now());
        // Only ACK S3-backed screenshots (those with objectKey) to allow cleanup.
        // Local screenshots are kept for the thumbnail service.
        if (data.screenshotId && data.objectKey) {
          fetchWithAuth('/api/screen-viewing/ack', {
            method: 'POST',
            body: JSON.stringify({ screenshotId: data.screenshotId })
          }).catch(() => {});
        }
        break;
      case 'viewing_started':
        setIsViewing(true);
        break;
      case 'viewing_stopped':
        setIsViewing(false);
        break;
      case 'viewing_forced_stop':
        setIsViewing(false);
        setError('Screen viewing was stopped remotely');
        break;
      case 'activity':
        setLastActivity(data.event || data.activity || null);
        break;
      case 'command_ack':
        try {
          const { commandId, status } = data;
          if (status === 'received') {
            info('Command received by device.');
          } else if (status === 'executed' || status === 'completed') {
            success('Device acknowledged execution of command.');
            } else {
            notifyError('Device reported command status: ' + status);
          }
        } catch (e) { /* ignored */ }
        break;
      default:
        break;
    }
  }, [info, success, notifyError]);

  const connectWebSocket = useCallback(async (token) => {
    if (!device) return;

    // Close any existing connection before opening a new one
    if (wsRef.current) {
      try { wsRef.current.close(); } catch (err) { /* ignored */ }
      wsRef.current = null;
    }

    try {
      const tokenParam = token ? `&token=${encodeURIComponent(token)}` : '';
      // Build WebSocket URL using shared utility (pass full path to avoid double-slash)
      const ws = new WebSocket(buildWsUrl(`/ws?deviceId=${device._id}${tokenParam}`));

      ws.onopen = () => {
        setIsConnected(true);
        setConnectionStatus('connected');
        setError(null);
        // Auto-restart viewing if it was active before disconnect
        if (wasViewingRef.current) {
          fetchWithAuth(`/api/screen-viewing/start/${device._id}`, {
            method: 'POST',
            body: JSON.stringify({ interval: intervalMs })
          }).then(r => r.json()).then(d => {
            if (d?.success) setIsViewing(true);
          }).catch(() => {});
        }
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === 'batch' && Array.isArray(data.messages)) {
            data.messages.forEach(m => handleWebSocketMessage(m));
          } else {
            handleWebSocketMessage(data);
          }
        } catch (err) { /* ignored */ }
      };

      ws.onclose = () => {
        setIsConnected(false);
        setConnectionStatus('disconnected');
        // Attempt a limited reconnect when the modal is still open.
        if (open) {
          const info = reconnectRef.current;
          info.attempts = Math.min(10, info.attempts + 1);
          // Faster backoff: 500ms → 1s → 2s → 4s → 5s cap — critical for live viewing
          const delay = Math.min(5000, 500 * Math.pow(2, info.attempts - 1));
          if (info.timer) clearTimeout(info.timer);
          setConnectionStatus('reconnecting');
          info.timer = setTimeout(() => {
            const fn = initializeSessionRef.current;
            if (fn) fn().catch(() => {});
          }, delay);
        }
      };

      ws.onerror = () => {
        setError('WebSocket connection failed');
        setConnectionStatus('error');
      };

      wsRef.current = ws;
      // reset reconnect attempts on successful connection
      reconnectRef.current.attempts = 0;
    } catch (err) {
      setError('Failed to connect WebSocket: ' + (err && err.message));
      setConnectionStatus('error');
    }
  }, [device, handleWebSocketMessage, open]);

  const initializeSession = useCallback(async () => {
    if (!device) return;
    setLoading(true);
    setError(null);

    try {
      // Always use JWT token for WebSocket auth — validateWsToken on the backend
      // verifies JWTs for admin/teacher/superadmin users. The session token
      // (random hex) doesn't get stored in the DeviceToken DB so it would fail
      // DB-backed validation.
      const jwtToken = tokenStore.getToken();

      // Still create a session for logging / cookie-based fallback
      try {
        await fetchWithAuth(`/api/screen-viewing/session/${device._id}`);
      } catch (err) { /* ignored */ }

      if (jwtToken) {
        setConnectionStatus('session_created');
        await connectWebSocket(jwtToken);
      } else {
        setError('Not authenticated — please log in again');
      }
    } catch (err) {
      setError('Failed to initialize session: ' + (err && err.message));
    } finally {
      setLoading(false);
    }
  }, [device, connectWebSocket]);

  // keep a stable ref to the latest initializeSession so callbacks created
  // earlier (like the websocket onclose handler) can call it without
  // creating circular dependency/TDZ issues.
  useEffect(() => { initializeSessionRef.current = initializeSession; }, [initializeSession]);

  useEffect(() => {
    if (open && device) initializeSession();
    // capture mutable ref values into local variables so the cleanup uses
    // a stable snapshot even if refs change between render and cleanup.
    const reconnectSnapshot = reconnectRef.current;
    const abortsSnapshot = abortControllers.current;

    return () => {
      // cleanup websocket and any pending network requests
      if (wsRef.current) { try { wsRef.current.close(); } catch (err) { /* ignored */ } wsRef.current = null; }
      if (reconnectSnapshot && reconnectSnapshot.timer) clearTimeout(reconnectSnapshot.timer);

      // Clean up fallback polling timers
      if (fallbackTimerRef.current) { clearTimeout(fallbackTimerRef.current); fallbackTimerRef.current = null; }
      if (fallbackIntervalRef.current) { clearInterval(fallbackIntervalRef.current); fallbackIntervalRef.current = null; }

      // Abort controllers: iterate a shallow copy to avoid mutation during iteration
      const controllersArray = Array.from(abortsSnapshot);
      for (const ac of controllersArray) {
        try { ac.abort(); } catch (err) { /* ignored */ }
      }
      abortsSnapshot.clear();
    };
  }, [open, device, initializeSession]);

  // HTTP-based fallback: send take_screenshot commands and poll thumbnails.
  // This works with agents that can't establish a WS connection (e.g. old
  // binaries blocking LAN HTTP WebSocket) but CAN handle take_screenshot
  // commands via HTTP polling and upload screenshots via HTTP POST.
  const startFallbackPolling = useCallback(() => {
    if (!device) return;
    if (fallbackIntervalRef.current) clearInterval(fallbackIntervalRef.current);

    const pollInterval = Math.max(intervalMs, 2000); // at least 2s

    const poll = async () => {
      if (!device) return;
      try {
        // 1. Send a take_screenshot command (manual type bypasses cooldown)
        fetchWithAuth(`/api/devices/${device._id}/take_screenshot`, {
          method: 'POST',
          body: JSON.stringify({ type: 'manual', requestedBy: 'screen_viewing_fallback' })
        }).catch(() => {}); // fire-and-forget

        // 2. Fetch the full-resolution latest screenshot (not the 320x180 thumb)
        //    fresh=1 bypasses server-side cache, full=1 returns original resolution
        const thumbResp = await fetchWithAuth(
          `/api/screen-viewing/thumbnail/${device._id}?fresh=1&full=1&t=${Date.now()}`
        );
        if (thumbResp.ok) {
          const contentType = thumbResp.headers.get('content-type') || '';
          if (contentType.startsWith('image/')) {
            const blob = await thumbResp.blob();
            // Only update if we got a real image (not the 1x1 placeholder)
            if (blob.size > 200) {
              const reader = new FileReader();
              reader.onload = () => {
                const base64 = reader.result.split(',')[1];
                if (base64) {
                  setScreenshotBase64(base64);
                  setScreenshotFormat(contentType.includes('png') ? 'png' : 'jpeg');
                  setScreenshotUrl(null);
                  setLastUpdate(Date.now());
                }
              };
              reader.readAsDataURL(blob);
            }
          }
        }
      } catch (err) {
        // Best-effort polling; don't spam errors
      }
    };

    // Initial poll immediately
    poll();
    fallbackIntervalRef.current = setInterval(poll, pollInterval);
  }, [device, intervalMs]);

  const startViewing = useCallback(async () => {
    if (!device || !isConnected) return;
    try {
      const response = await fetchWithAuth(`/api/screen-viewing/start/${device._id}`, {
        method: 'POST',
        body: JSON.stringify({ interval: intervalMs })
      });
      const data = await response.json();
      if (data && data.success) {
        setIsViewing(true);
        wasViewingRef.current = true;
        // Reset WS screenshot flag and start fallback timer.
        // If no WS screenshots arrive within 5 seconds, activate HTTP
        // polling fallback (works with old agents that can't open LAN WS).
        wsScreenshotReceivedRef.current = false;
        if (fallbackTimerRef.current) clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = setTimeout(() => {
          if (!wsScreenshotReceivedRef.current) {
            setFallbackActive(true);
            startFallbackPolling();
          }
        }, 5000);
      }
      else setError((data && (typeof data.error === 'string' ? data.error : data.error?.message)) || 'Failed to start viewing');
    } catch (err) {
      setError('Failed to start viewing: ' + (err && err.message));
    }
  }, [device, isConnected, intervalMs, startFallbackPolling]);

  const stopViewing = useCallback(async () => {
    if (!device) return;
    // Clean up fallback polling
    if (fallbackTimerRef.current) { clearTimeout(fallbackTimerRef.current); fallbackTimerRef.current = null; }
    if (fallbackIntervalRef.current) { clearInterval(fallbackIntervalRef.current); fallbackIntervalRef.current = null; }
    setFallbackActive(false);
    try {
      const response = await fetchWithAuth(`/api/screen-viewing/stop/${device._id}`, {
        method: 'POST'
      });
      const data = await response.json();
      if (data && data.success) {
        setIsViewing(false);
        wasViewingRef.current = false;
      }
      else setError((data && (typeof data.error === 'string' ? data.error : data.error?.message)) || 'Failed to stop viewing');
    } catch (err) {
      setError('Failed to stop viewing: ' + (err && err.message));
    }
  }, [device]);

  const downloadScreenshot = useCallback(async () => {
    try {
      if (screenshotBase64) {
        const link = document.createElement('a');
        link.href = `data:image/jpeg;base64,${screenshotBase64}`;
        link.download = `screenshot_${device?.name || 'device'}_${Date.now()}.jpg`;
        link.click();
        return;
      }
      if (screenshotUrl) {
        // Fetch as blob then download to ensure correct filename
        const resp = await fetch(screenshotUrl);
        const blob = await resp.blob();
        let url;
        try {
          url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = `screenshot_${device?.name || 'device'}_${Date.now()}.jpg`;
          document.body.appendChild(link);
          link.click();
          link.remove();
        } finally {
          if (url) URL.revokeObjectURL(url);
        }
      }
    } catch (err) {
      setError('Failed to download screenshot');
    }
  }, [screenshotBase64, screenshotUrl, device]);

  const getConnectionStatusColor = useCallback(() => {
    switch (connectionStatus) {
      case 'connected': return 'success';
      case 'session_created': return 'info';
      case 'reconnecting': return 'warning';
      case 'error': return 'error';
      default: return 'default';
    }
  }, [connectionStatus]);

  const getConnectionStatusText = useCallback(() => {
    switch (connectionStatus) {
      case 'connected': return 'Connected';
      case 'session_created': return 'Session Ready';
      case 'reconnecting': return 'Reconnecting...';
      case 'error': return 'Connection Error';
      default: return 'Disconnected';
    }
  }, [connectionStatus]);

  const handleClose = useCallback(async () => {
    try {
      if (isViewing && device) await stopViewing();
    } catch (err) { /* ignored */ }
    wasViewingRef.current = false;
    setIsFullscreen(false);
    if (onClose) onClose();
  }, [isViewing, device, stopViewing, onClose]);

  const hasScreenshot = !!(screenshotBase64 || screenshotUrl);
  const connColor = getConnectionStatusColor();
  const connText = getConnectionStatusText();

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      maxWidth={false}
      fullScreen={isFullscreen || isSmallScreen}
      PaperProps={{
        sx: {
          width: isFullscreen ? '100%' : '92vw',
          height: isFullscreen ? '100%' : '90vh',
          maxWidth: isFullscreen ? '100%' : '1600px',
          maxHeight: isFullscreen ? '100%' : '900px',
          borderRadius: isFullscreen ? 0 : 3,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          bgcolor: '#1a1a2e',
        }
      }}
    >
      {/* ─── Top Bar ─── */}
      <Box sx={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        px: { xs: 1, sm: 2.5 },
        py: 1.5,
        bgcolor: '#16213e',
        borderBottom: '1px solid rgba(255,255,255,0.08)',
        flexShrink: 0,
        flexWrap: 'wrap',
        gap: 1,
      }}>
        {/* Left: Title + Status */}
        <Stack direction="row" alignItems="center" spacing={1} sx={{ flexWrap: 'wrap' }}>
          <MonitorIcon sx={{ color: '#e2e2e2', fontSize: 22 }} />
          <Typography variant="subtitle1" sx={{ color: '#fff', fontWeight: 600, letterSpacing: 0.3 }}>
            {device?.name || 'Device'}
          </Typography>
          <Divider orientation="vertical" flexItem sx={{ borderColor: 'rgba(255,255,255,0.15)', mx: 0.5 }} />
          <Chip
            icon={connectionStatus === 'connected' ? <SignalIcon sx={{ fontSize: '14px !important' }} /> : <SignalOffIcon sx={{ fontSize: '14px !important' }} />}
            label={connText}
            color={connColor}
            size="small"
            variant="outlined"
            sx={{ height: 26, '& .MuiChip-label': { fontSize: '0.75rem', px: 1 } }}
          />
          {isViewing && (
            <Chip
              icon={<RecordIcon sx={{ fontSize: '12px !important', color: '#ff4444 !important', animation: 'pulse 1.5s infinite' }} />}
              label="LIVE"
              size="small"
              sx={{
                height: 26,
                bgcolor: 'rgba(255,68,68,0.15)',
                color: '#ff6b6b',
                border: '1px solid rgba(255,68,68,0.3)',
                fontWeight: 700,
                letterSpacing: 1,
                '& .MuiChip-label': { fontSize: '0.7rem', px: 0.8 },
                '@keyframes pulse': { '0%,100%': { opacity: 1 }, '50%': { opacity: 0.4 } },
              }}
            />
          )}
          {fallbackActive && (
            <Chip
              label="HTTP Fallback"
              size="small"
              sx={{
                height: 26,
                bgcolor: 'rgba(255,167,38,0.15)',
                color: '#ffa726',
                border: '1px solid rgba(255,167,38,0.3)',
                '& .MuiChip-label': { fontSize: '0.7rem', px: 0.8 },
              }}
            />
          )}
        </Stack>

        {/* Right: Device Info + Close */}
        <Stack direction="row" alignItems="center" spacing={1}>
          {device?.ip && (
            <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.5)', fontFamily: 'monospace' }}>
              {device.ip}
            </Typography>
          )}
          <Tooltip title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}>
            <IconButton size="small" onClick={() => setIsFullscreen(f => !f)} sx={{ color: 'rgba(255,255,255,0.6)', '&:hover': { color: '#fff' } }} aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}>
              {isFullscreen ? <FullscreenExitIcon fontSize="small" /> : <FullscreenIcon fontSize="small" />}
            </IconButton>
          </Tooltip>
          <Tooltip title="Close">
            <IconButton size="small" onClick={handleClose} sx={{ color: 'rgba(255,255,255,0.6)', '&:hover': { color: '#ff6b6b', bgcolor: 'rgba(255,68,68,0.1)' } }} aria-label="Close screen viewer">
              <CloseIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
      </Box>

      {/* ─── Error Banner ─── */}
      {error && (
        <Alert severity="error" variant="filled" sx={{ borderRadius: 0, py: 0.5 }} onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {/* ─── Main Content ─── */}
      <DialogContent sx={{ p: 0, flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {loading ? (
          <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', gap: 2 }}>
            <CircularProgress size={48} sx={{ color: '#4fc3f7' }} />
            <Typography sx={{ color: 'rgba(255,255,255,0.7)' }}>Connecting to device...</Typography>
          </Box>
        ) : (
          <>
            {/* ─── Screenshot Display ─── */}
            <Box sx={{
              flex: 1,
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              bgcolor: '#0f0f23',
              position: 'relative',
              overflow: 'hidden',
              minHeight: 0,
            }}>
              {hasScreenshot ? (
                <Fade in timeout={300}>
                  <Box sx={{ position: 'relative', width: '100%', height: '100%', display: 'flex', justifyContent: 'center', alignItems: 'center', p: 1 }}>
                    {screenshotBase64 ? (
                      <img
                        ref={imageRef}
                        src={`data:image/${screenshotFormat};base64,${screenshotBase64}`}
                        alt="Device Screen"
                        style={{
                          maxWidth: '100%',
                          maxHeight: '100%',
                          objectFit: 'contain',
                          borderRadius: 6,
                          boxShadow: '0 4px 30px rgba(0,0,0,0.5)',
                        }}
                      />
                    ) : (
                      <img
                        ref={imageRef}
                        src={screenshotUrl}
                        alt="Device Screen"
                        style={{
                          maxWidth: '100%',
                          maxHeight: '100%',
                          objectFit: 'contain',
                          borderRadius: 6,
                          boxShadow: '0 4px 30px rgba(0,0,0,0.5)',
                        }}
                        crossOrigin="anonymous"
                      />
                    )}

                    {/* Timestamp overlay */}
                    {lastUpdate && (
                      <Box sx={{
                        position: 'absolute', bottom: 12, right: 12,
                        bgcolor: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(8px)',
                        color: '#fff', px: 1.5, py: 0.5, borderRadius: 1.5,
                      }}>
                        <Typography variant="caption" sx={{ fontFamily: 'monospace', fontSize: '0.7rem' }}>
                          {new Date(lastUpdate).toLocaleTimeString()}
                        </Typography>
                      </Box>
                    )}

                    {/* Activity overlay */}
                    {lastActivity && (
                      <Box sx={{
                        position: 'absolute', top: 12, left: 12,
                        bgcolor: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(8px)',
                        color: '#fff', px: 1.5, py: 0.5, borderRadius: 1.5, maxWidth: '50%',
                      }}>
                        <Typography variant="caption" noWrap sx={{ fontSize: '0.7rem' }}>
                          {lastActivity.type ? `${lastActivity.type}: ` : ''}
                          {(lastActivity.details && (lastActivity.details.domain || lastActivity.details.foregroundApp || lastActivity.details.item)) || lastActivity.domain || lastActivity.domainHash || '—'}
                        </Typography>
                      </Box>
                    )}
                  </Box>
                </Fade>
              ) : (
                <Box sx={{ textAlign: 'center', px: 4 }}>
                  <MonitorIcon sx={{ fontSize: 72, color: 'rgba(255,255,255,0.08)', mb: 2 }} />
                  <Typography variant="h6" sx={{ color: 'rgba(255,255,255,0.4)', fontWeight: 500, mb: 1 }}>
                    {isViewing ? 'Waiting for screenshots...' : 'No screenshot available'}
                  </Typography>
                  <Typography variant="body2" sx={{ color: 'rgba(255,255,255,0.25)', maxWidth: 400, mx: 'auto' }}>
                    {isViewing
                      ? 'The device is processing your request. Screenshots will appear momentarily.'
                      : 'Click "Start Viewing" below to begin receiving live screenshots from this device.'}
                  </Typography>
                  {isViewing && <CircularProgress size={24} sx={{ mt: 3, color: 'rgba(255,255,255,0.3)' }} />}
                </Box>
              )}
            </Box>

            {/* ─── Bottom Toolbar ─── */}
            <Box sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              px: 2.5,
              py: 1.5,
              bgcolor: '#16213e',
              borderTop: '1px solid rgba(255,255,255,0.08)',
              flexShrink: 0,
              flexWrap: 'wrap',
              gap: 1,
            }}>
              {/* Left: Action Buttons */}
              <Stack direction="row" spacing={1} alignItems="center">
                {!isViewing ? (
                  <Button
                    variant="contained"
                    size="small"
                    startIcon={<PlayIcon />}
                    onClick={startViewing}
                    disabled={!isConnected}
                    sx={{
                      bgcolor: '#00c853',
                      '&:hover': { bgcolor: '#00e676' },
                      '&.Mui-disabled': { bgcolor: 'rgba(255,255,255,0.08)', color: 'rgba(255,255,255,0.3)' },
                      textTransform: 'none',
                      fontWeight: 600,
                      borderRadius: 2,
                      px: 2.5,
                    }}
                  >
                    Start Viewing
                  </Button>
                ) : (
                  <Button
                    variant="contained"
                    size="small"
                    startIcon={<StopIcon />}
                    onClick={stopViewing}
                    sx={{
                      bgcolor: '#d32f2f',
                      '&:hover': { bgcolor: '#f44336' },
                      textTransform: 'none',
                      fontWeight: 600,
                      borderRadius: 2,
                      px: 2.5,
                    }}
                  >
                    Stop
                  </Button>
                )}

                <Divider orientation="vertical" flexItem sx={{ borderColor: 'rgba(255,255,255,0.1)', mx: 0.5 }} />

                <Tooltip title="Download Screenshot">
                  <span>
                    <IconButton
                      size="small"
                      onClick={downloadScreenshot}
                      disabled={!hasScreenshot}
                      aria-label="Download screenshot"
                      sx={{ color: 'rgba(255,255,255,0.6)', '&:hover': { color: '#4fc3f7' }, '&.Mui-disabled': { color: 'rgba(255,255,255,0.15)' } }}
                    >
                      <DownloadIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>

                <Tooltip title="Reconnect">
                  <span>
                    <IconButton
                      size="small"
                      onClick={initializeSession}
                      disabled={loading}
                      aria-label="Reconnect"
                      sx={{ color: 'rgba(255,255,255,0.6)', '&:hover': { color: '#4fc3f7' } }}
                    >
                      <RefreshIcon fontSize="small" />
                    </IconButton>
                  </span>
                </Tooltip>
              </Stack>

              {/* Right: Interval Selector */}
              <Stack direction="row" alignItems="center" spacing={1}>
                <Typography variant="caption" sx={{ color: 'rgba(255,255,255,0.45)' }}>Refresh:</Typography>
                <FormControl size="small" sx={{ minWidth: 100 }}>
                  <Select
                    value={intervalMs}
                    onChange={(e) => {
                      const newInterval = e.target.value;
                      setIntervalMs(newInterval);
                      // If currently viewing, re-send start command with new interval
                      if (isViewing && device && isConnected) {
                        fetchWithAuth(`/api/screen-viewing/start/${device._id}`, {
                          method: 'POST',
                          body: JSON.stringify({ interval: newInterval })
                        }).catch(() => {});
                      }
                    }}
                    sx={{
                      height: 30,
                      color: '#fff',
                      '& .MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(255,255,255,0.15)' },
                      '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(255,255,255,0.3)' },
                      '& .MuiSelect-icon': { color: 'rgba(255,255,255,0.4)' },
                      '&.Mui-disabled': { color: 'rgba(255,255,255,0.3)' },
                      fontSize: '0.8rem',
                      borderRadius: 1.5,
                    }}
                  >
                    <MenuItem value={500}>0.5s</MenuItem>
                    <MenuItem value={1000}>1s</MenuItem>
                    <MenuItem value={2000}>2s</MenuItem>
                    <MenuItem value={3000}>3s</MenuItem>
                    <MenuItem value={5000}>5s</MenuItem>
                  </Select>
                </FormControl>
              </Stack>
            </Box>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default ScreenViewingModal;
