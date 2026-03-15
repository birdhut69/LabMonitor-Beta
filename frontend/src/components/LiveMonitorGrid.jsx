import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Dialog, DialogTitle, DialogContent, Box, Typography,
  CircularProgress, IconButton, Chip, Grid, Select, MenuItem, FormControl, Alert
} from '@mui/material';
import {
  Close as CloseIcon,
  GridView as GridViewIcon
} from '@mui/icons-material';
import tokenStore from '../services/tokenStore';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import buildWsUrl from '../utils/buildWsUrl';

// Individual device tile within the grid
function DeviceTile({ device, intervalMs, autoStart }) {
  const [connected, setConnected] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [screenshot, setScreenshot] = useState(null);
  const [format, setFormat] = useState('jpeg');
  const [lastUpdate, setLastUpdate] = useState(null);
  const [error, setError] = useState(null);
  const wsRef = useRef(null);
  const reconnectTimer = useRef(null);
  const mountedRef = useRef(true);
  const reconnectAttempts = useRef(0);
  const intervalRef = useRef(intervalMs);

  // Keep intervalRef in sync so reconnection uses latest value
  useEffect(() => { intervalRef.current = intervalMs; }, [intervalMs]);

  const connect = useCallback(async () => {
    if (!device?._id) return;
    // Don't reconnect if device is offline
    if (device.isOnline === false) {
      setError('Device offline');
      return;
    }
    try {
      // Use JWT directly — no need for separate session REST call per device.
      // The backend validateWsToken accepts JWTs for admin/teacher/superadmin users.
      const token = tokenStore.getToken();
      const tokenParam = token ? `&token=${encodeURIComponent(token)}` : '';
      const ws = new WebSocket(buildWsUrl(`/ws?deviceId=${device._id}${tokenParam}`));

      ws.onopen = () => {
        if (!mountedRef.current) return ws.close();
        setConnected(true);
        setError(null);
        reconnectAttempts.current = 0;
        // Auto-start viewing via REST endpoint with WS fallback
        if (autoStart) {
          fetchWithAuth(`/api/screen-viewing/start/${device._id}`, {
            method: 'POST',
            body: JSON.stringify({ interval: intervalRef.current })
          }).then(r => r.json()).then(d => { if (d?.success) setViewing(true); }).catch(() => {
            // Fallback: send start_screen_viewing command via WS
            try {
              ws.send(JSON.stringify({ type: 'start_screen_viewing', deviceId: device._id, interval: intervalRef.current }));
              setViewing(true);
            } catch (e) { console.debug('LiveMonitorGrid inner: ignored', e); }
          });
        }
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          const handle = (m) => {
            if (m.type === 'screenshot') {
              if (m.data) { setScreenshot(m.data); setFormat(m.format || 'jpeg'); }
              setLastUpdate(m.timestamp || Date.now());
            }
            if (m.type === 'viewing_started') setViewing(true);
            if (m.type === 'viewing_stopped') setViewing(false);
          };
          if (msg.type === 'batch' && Array.isArray(msg.messages)) msg.messages.forEach(handle);
          else handle(msg);
        } catch { /* ignore parse errors */ }
      };

      ws.onclose = () => {
        if (!mountedRef.current) return;
        setConnected(false);
        setViewing(false);
        // Reconnect with exponential backoff: 1s → 2s → 4s → 5s cap, max 10 attempts
        reconnectAttempts.current++;
        const MAX_RECONNECT = 10;
        if (reconnectAttempts.current <= MAX_RECONNECT) {
          const delay = Math.min(5000, 1000 * Math.pow(2, reconnectAttempts.current - 1));
          reconnectTimer.current = setTimeout(() => {
            if (mountedRef.current) connect();
          }, delay);
        } else {
          setError('Max reconnect attempts reached');
        }
      };

      ws.onerror = () => {
        setError('Connection failed');
      };

      wsRef.current = ws;
    } catch (err) {
      setError(err.message || 'Failed to connect');
    }
  }, [device, autoStart]);

  useEffect(() => {
    mountedRef.current = true;
    connect();
    return () => {
      mountedRef.current = false;
      if (wsRef.current) wsRef.current.close();
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
    };
  }, [connect]);

  const label = device?.hostname || device?.name || (device?._id || '').slice(0, 8);

  return (
    <Box sx={{
      position: 'relative',
      bgcolor: 'grey.900',
      borderRadius: 1,
      overflow: 'hidden',
      aspectRatio: '16/10',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      border: '1px solid',
      borderColor: connected ? 'success.dark' : 'grey.700'
    }}>
      {screenshot ? (
        <img
          src={`data:image/${format};base64,${screenshot}`}
          alt={label}
          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
        />
      ) : (
        <Box sx={{ textAlign: 'center', color: 'grey.500' }}>
          {error ? (
            <Typography variant="caption" color="error.light">{error}</Typography>
          ) : connected ? (
            <Typography variant="caption">Waiting for stream…</Typography>
          ) : (
            <CircularProgress size={20} sx={{ color: 'grey.500' }} />
          )}
        </Box>
      )}
      {/* Overlay label */}
      <Box sx={{
        position: 'absolute', bottom: 0, left: 0, right: 0,
        bgcolor: 'rgba(0,0,0,0.65)', px: 1, py: 0.3,
        display: 'flex', justifyContent: 'space-between', alignItems: 'center'
      }}>
        <Typography variant="caption" sx={{ color: 'white', fontWeight: 500 }} noWrap>
          {label}
        </Typography>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          {viewing && <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: 'error.main', animation: 'pulse 1.5s infinite' }} />}
          <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: connected ? 'success.main' : 'grey.500' }} />
        </Box>
      </Box>
    </Box>
  );
}

export default function LiveMonitorGrid({ open, onClose, session, devices }) {
  const [intervalMs, setIntervalMs] = useState(2000);
  const [columns, setColumns] = useState(0); // 0 = auto

  // Resolve which devices to monitor
  const sessionDeviceIds = session?.deviceIds || [];
  const monitorDevices = devices.filter(d => {
    if (sessionDeviceIds.length > 0) return sessionDeviceIds.includes(d._id);
    if (session?.lab) return d.lab === session.lab;
    return false;
  });

  // Auto-determine grid columns based on device count
  const effectiveCols = columns > 0 ? columns : (
    monitorDevices.length <= 1 ? 1 :
    monitorDevices.length <= 4 ? 2 :
    monitorDevices.length <= 9 ? 3 :
    monitorDevices.length <= 16 ? 4 : 5
  );

  return (
    <Dialog open={open} onClose={onClose} fullScreen>
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', py: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <GridViewIcon color="primary" />
          <Typography variant="h6" fontWeight={600}>
            Live Monitor — {session?.name || 'Session'}
          </Typography>
          <Chip label={`${monitorDevices.length} devices`} size="small" color="primary" variant="outlined" />
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <Typography variant="body2" color="text.secondary">Interval:</Typography>
          <FormControl size="small" sx={{ minWidth: 100 }}>
            <Select value={intervalMs} onChange={e => setIntervalMs(e.target.value)}>
              <MenuItem value={500}>0.5 sec</MenuItem>
              <MenuItem value={1000}>1 sec</MenuItem>
              <MenuItem value={2000}>2 sec</MenuItem>
              <MenuItem value={3000}>3 sec</MenuItem>
              <MenuItem value={5000}>5 sec</MenuItem>
            </Select>
          </FormControl>
          <Typography variant="body2" color="text.secondary">Grid:</Typography>
          <FormControl size="small" sx={{ minWidth: 80 }}>
            <Select value={columns} onChange={e => setColumns(e.target.value)}>
              <MenuItem value={0}>Auto</MenuItem>
              <MenuItem value={1}>1 col</MenuItem>
              <MenuItem value={2}>2 col</MenuItem>
              <MenuItem value={3}>3 col</MenuItem>
              <MenuItem value={4}>4 col</MenuItem>
              <MenuItem value={5}>5 col</MenuItem>
            </Select>
          </FormControl>
          <IconButton onClick={onClose}><CloseIcon /></IconButton>
        </Box>
      </DialogTitle>

      <DialogContent sx={{ p: 1, bgcolor: 'grey.900' }}>
        {monitorDevices.length === 0 ? (
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
            <Alert severity="warning">No devices found in this session</Alert>
          </Box>
        ) : (
          <Box sx={{
            display: 'grid',
            gridTemplateColumns: `repeat(${effectiveCols}, 1fr)`,
            gap: 0.5,
            height: '100%',
            alignContent: 'start'
          }}>
            {monitorDevices.map(d => (
              <DeviceTile key={d._id} device={d} intervalMs={intervalMs} autoStart />
            ))}
          </Box>
        )}
      </DialogContent>
    </Dialog>
  );
}
