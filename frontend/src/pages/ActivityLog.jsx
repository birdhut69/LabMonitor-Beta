import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Box, Typography, Paper, TextField, Button, MenuItem, Select, InputLabel, FormControl,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TablePagination, Alert, Chip,
  Dialog, DialogTitle, DialogContent, DialogActions, Card, CardContent, Grid, Skeleton,
  IconButton, Tooltip, Tabs, Tab, LinearProgress, InputAdornment, Avatar, Divider,
  CardActionArea, Badge
} from '@mui/material';
import {
  Language as WebIcon,
  Apps as AppIcon,
  Usb as UsbIcon,
  FilterList as FilterIcon,
  Download as DownloadIcon,
  Refresh as RefreshIcon,
  Search as SearchIcon,
  Timeline as TimelineIcon,
  BarChart as StatsIcon,
  Visibility as RevealIcon,
  VisibilityOff as HideIcon,
  Computer as DeviceIcon,
  AccessTime as TimeIcon,
  TrendingUp as TrendingIcon,
  Clear as ClearIcon,
  ArrowBack as BackIcon,
  Circle as CircleIcon,
  ScreenShare as ScreenIcon,
  FolderOpen as FolderIcon,
  FiberManualRecord as LiveDotIcon,
  Shield as TamperIcon,
  NetworkCheck as NetworkIcon
} from '@mui/icons-material';
// ExcelJS loaded dynamically in export function to reduce bundle size
import { saveAs } from 'file-saver';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import tokenStore from '../services/tokenStore';
import ContextualHelp from '../components/ContextualHelp';
import { useSnackbar } from '../hooks/useSnackbar';
import { useAuth } from '../contexts/AuthContext';

// Category helpers
function getCategory(e) {
  const t = (e.type || '').toLowerCase();
  if (t === 'tamper_attempt') return 'tamper';
  if (t === 'network_change') return 'network';
  if (t === 'usb_connected' || t === 'usb_disconnected' || t === 'usb' || (e.details && e.details.usbDevice)) return 'usb';
  if (t.includes('network') || t.includes('domain')) return 'website';
  if (t === 'foreground' || t === 'process_start' || t === 'process_stop' || t.includes('process') || t === 'application' || (e.details && e.details.appName)) return 'application';
  return 'other';
}

function getCategoryLabel(cat) {
  switch (cat) {
    case 'website': return 'Website';
    case 'application': return 'Application';
    case 'usb': return 'USB Device';
    case 'tamper': return 'Tamper Alert';
    case 'network': return 'Network Change';
    default: return 'Other';
  }
}

function getCategoryIcon(cat) {
  switch (cat) {
    case 'website': return <WebIcon fontSize="small" />;
    case 'application': return <AppIcon fontSize="small" />;
    case 'usb': return <UsbIcon fontSize="small" />;
    case 'tamper': return <TamperIcon fontSize="small" />;
    case 'network': return <NetworkIcon fontSize="small" />;
    default: return <TimelineIcon fontSize="small" />;
  }
}

function getCategoryColor(cat) {
  switch (cat) {
    case 'website': return 'info';
    case 'application': return 'primary';
    case 'usb': return 'warning';
    case 'tamper': return 'error';
    case 'network': return 'secondary';
    default: return 'default';
  }
}

function getEventDetail(e) {
  try {
    const t = (e.type || '').toLowerCase();
    const d = e.details || {};

    // Tamper attempt
    if (t === 'tamper_attempt') {
      if (d.action === 'kill_signal') return `Kill signal received: ${d.signal || 'unknown'}`;
      if (d.action === 'file_integrity_violation') return `Agent files tampered (${d.mismatches || 0} modified)`;
      if (d.action) return `Tamper: ${d.action}`;
      return 'Agent tamper attempt detected';
    }

    // Network change
    if (t === 'network_change') {
      const parts = [];
      if (d.change === 'ip_changed') parts.push(`IP: ${d.before?.ip || '?'} → ${d.after?.ip || '?'}`);
      else if (d.change === 'wifi_changed') parts.push(`WiFi: ${d.before?.ssid || '?'} → ${d.after?.ssid || '?'}`);
      else if (d.change === 'type_changed') parts.push(`Interface: ${d.before?.type || '?'} → ${d.after?.type || '?'}`);
      else if (d.change) parts.push(d.change);
      if (parts.length) return parts.join(', ');
      return 'Network configuration changed';
    }

    // USB events
    if (t === 'usb_connected' || t === 'usb_disconnected') {
      const action = t === 'usb_connected' ? 'Connected' : 'Disconnected';
      const name = d.deviceName || d.name || d.device?.name || 'USB Device';
      const vendor = d.vendor || d.device?.vendor;
      return `${action}: ${name}${vendor ? ` (${vendor})` : ''}`;
    }

    // Process start/stop
    if (t === 'process_start') return `Started: ${d.appName || d.processName || d.name || d.process || 'Unknown process'}`;
    if (t === 'process_stop') return `Stopped: ${d.appName || d.processName || d.name || d.process || 'Unknown process'}`;

    // Website / domain
    if (t.includes('network') || t.includes('domain')) {
      if (d.domain && d.pageTitle) return `${d.domain} — ${d.pageTitle}`;
      if (d.domain) return d.domain;
      if (d.url) {
        try { return new URL(d.url).hostname; } catch { return d.url; }
      }
      if (d.pageTitle) return d.pageTitle;
      if (d.domainHash) return `(hashed) ${d.domainHash.slice(0, 12)}…`;
      if (e.domainHash) return `(hashed) ${e.domainHash.slice(0, 12)}…`;
      return 'Website activity';
    }

    // Application / foreground
    if (d.appName) return d.appName;
    if (d.app || d.name || d.foregroundApp || d.title) {
      return d.app || d.name || d.foregroundApp || d.title;
    }
    if (t === 'usb' || d.usbDevice) return (d.usbDevice?.name || d.usbDevice) || 'USB device';
    return d ? JSON.stringify(d) : '—';
  } catch { return '—'; }
}

function ActivityLog() {
  const { showSnackbar } = useSnackbar();
  const { hasPermission } = useAuth();
  // --- View state: 'devices' list or 'detail' for one device ---
  const [view, setView] = useState('devices');
  const [selectedDevice, setSelectedDevice] = useState(null);

  // Devices
  const [devices, setDevices] = useState([]);
  const [devicesLoading, setDevicesLoading] = useState(true);
  const [deviceSearch, setDeviceSearch] = useState('');
  const [labFilter, setLabFilter] = useState('');

  // Detail view state
  const [events, setEvents] = useState([]);
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [total, setTotal] = useState(0);
  const [type, setType] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [revealRaw, setRevealRaw] = useState(false);
  const [showRevealDialog, setShowRevealDialog] = useState(false);
  const [revealJustification, setRevealJustification] = useState('');

  // Activity summary for selected device
  const [summary, setSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [activeDetailTab, setActiveDetailTab] = useState(0); // 0=overview, 1=all events

  // Real-time SSE state
  const [liveConnected, setLiveConnected] = useState(false);
  const [liveEventCount, setLiveEventCount] = useState(0);
  const sseRef = useRef(null);
  const liveEventsRef = useRef([]); // buffer for new events received via SSE

  // Stats for current event page
  const stats = useMemo(() => {
    const cats = { website: 0, application: 0, usb: 0, tamper: 0, network: 0, other: 0 };
    events.forEach(e => { const c = getCategory(e); cats[c] = (cats[c] || 0) + 1; });
    return cats;
  }, [events]);

  // Session grouping: group events by sessions (>5 min gap = new session)
  const SESSION_GAP_MS = 5 * 60 * 1000; // 5 minutes
  const sessions = useMemo(() => {
    if (!events || events.length === 0) return [];
    // Sort events by timestamp ascending
    const sorted = [...events].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    const result = [];
    let currentSession = { startTime: sorted[0].timestamp, endTime: sorted[0].timestamp, events: [sorted[0]] };

    for (let i = 1; i < sorted.length; i++) {
      const gap = new Date(sorted[i].timestamp) - new Date(sorted[i - 1].timestamp);
      if (gap > SESSION_GAP_MS) {
        currentSession.endTime = sorted[i - 1].timestamp;
        result.push(currentSession);
        currentSession = { startTime: sorted[i].timestamp, endTime: sorted[i].timestamp, events: [sorted[i]] };
      } else {
        currentSession.events.push(sorted[i]);
        currentSession.endTime = sorted[i].timestamp;
      }
    }
    result.push(currentSession);
    return result;
  }, [events]);

  const isAdmin = hasPermission('admin');

  // --- Load all devices ---
  const fetchDevices = useCallback(async () => {
    setDevicesLoading(true);
    try {
      const res = await fetchWithAuth('/api/devices');
      if (!res.ok) throw new Error('Failed to load devices');
      const data = await res.json();
      const list = Array.isArray(data) ? data : (Array.isArray(data.devices) ? data.devices : []);
      setDevices(list);
    } catch (err) {
      setError(err.message);
    } finally {
      setDevicesLoading(false);
    }
  }, []);

  useEffect(() => { fetchDevices(); }, [fetchDevices]);

  // Pre-select device from query params (?deviceId=xxx)
  const location = useLocation();
  useEffect(() => {
    try {
      const params = new URLSearchParams(location.search);
      const qDevice = params.get('deviceId');
      if (qDevice && devices.length > 0) {
        const dev = devices.find(d => d._id === qDevice);
        if (dev) openDeviceDetail(dev);
      }
    } catch (e) { console.debug('ActivityLog: ignored error', e); }
     
  }, [location.search, devices]);

  // --- Device detail open ---
  const openDeviceDetail = (device) => {
    setSelectedDevice(device);
    setView('detail');
    setPage(0);
    setType('');
    setStart('');
    setEnd('');
    setEvents([]);
    setSummary(null);
    setActiveDetailTab(0);
  };

  const goBackToDevices = () => {
    setView('devices');
    setSelectedDevice(null);
    setEvents([]);
    setSummary(null);
    setError(null);
  };

  // --- Fetch events for selected device ---
  const fetchEvents = useCallback(async (p = page, r = rowsPerPage) => {
    if (!selectedDevice) return;
    setError(null);
    setLoading(true);
    const params = [];
    params.push(`deviceId=${encodeURIComponent(selectedDevice._id)}`);
    if (type) params.push(`type=${encodeURIComponent(type)}`);
    if (start) params.push(`start=${encodeURIComponent(new Date(start).toISOString())}`);
    if (end) params.push(`end=${encodeURIComponent(new Date(end).toISOString())}`);
    if (revealRaw) params.push('revealRaw=1');
    params.push(`page=${p + 1}`);
    params.push(`limit=${r}`);
    const url = `/api/activity?${params.join('&')}`;

    try {
      const res = await fetchWithAuth(url);
      if (!res.ok) {
        if (res.status === 401) throw new Error('Unauthorized — please log in');
        if (res.status === 403) throw new Error('Forbidden — insufficient permissions');
        throw new Error(`Failed to fetch activity (${res.status})`);
      }
      const data = await res.json();
      setEvents(data.events || []);
      setTotal(data.total || (data.pagination && data.pagination.total) || 0);
    } catch (err) {
      setEvents([]);
      setTotal(0);
      setError(err.message || 'Failed to fetch activity');
    } finally {
      setLoading(false);
    }
  }, [selectedDevice, type, start, end, revealRaw, page, rowsPerPage]);

  // --- Fetch activity summary for selected device ---
  const fetchSummary = useCallback(async () => {
    if (!selectedDevice) return;
    setSummaryLoading(true);
    try {
      const params = [];
      if (start) params.push(`start=${encodeURIComponent(new Date(start).toISOString())}`);
      if (end) params.push(`end=${encodeURIComponent(new Date(end).toISOString())}`);
      if (revealRaw) params.push('revealRaw=1');
      const url = `/api/devices/${selectedDevice._id}/activity-summary${params.length ? '?' + params.join('&') : ''}`;
      const res = await fetchWithAuth(url);
      if (!res.ok) throw new Error('Failed to fetch summary');
      const data = await res.json();
      setSummary(data.summary || null);
    } catch {
      setSummary(null);
    } finally {
      setSummaryLoading(false);
    }
  }, [selectedDevice, start, end, revealRaw]);

  // Auto-fetch when device selected
  useEffect(() => {
    if (view === 'detail' && selectedDevice) {
      fetchEvents(0, rowsPerPage);
      fetchSummary();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDevice, view]);

  // --- Real-time SSE connection for activity events ---
  useEffect(() => {
    if (view !== 'detail' || !selectedDevice) {
      // Clean up SSE when leaving detail view
      if (sseRef.current) {
        sseRef.current.close();
        sseRef.current = null;
      }
      setLiveConnected(false);
      setLiveEventCount(0);
      liveEventsRef.current = [];
      return;
    }

    const token = tokenStore.getToken();
    const sseUrl = `/api/devices/${selectedDevice._id}/activity/stream${token ? '?token=' + encodeURIComponent(token) : ''}`;

    const eventSource = new EventSource(sseUrl, { withCredentials: true });
    sseRef.current = eventSource;

    eventSource.onopen = () => {
      setLiveConnected(true);
    };

    eventSource.addEventListener('activity', (e) => {
      try {
        const newEvent = JSON.parse(e.data);
        // Prepend the new event to the events list (if we're on page 0 / first page)
        setEvents(prev => {
          // Avoid duplicates by checking _id
          if (prev.some(ev => ev._id && ev._id === newEvent._id)) return prev;
          // Prepend at the end (events sorted by timestamp ascending, new events are latest)
          const updated = [...prev, newEvent];
          // Cap at rowsPerPage * 2 to avoid unbounded growth
          if (updated.length > rowsPerPage * 2) updated.shift();
          return updated;
        });
        setTotal(prev => prev + 1);
        setLiveEventCount(prev => prev + 1);
        liveEventsRef.current.push(newEvent);
      } catch (err) {
        // ignore parse errors
      }
    });

    eventSource.onerror = () => {
      setLiveConnected(false);
      // EventSource will auto-reconnect
    };

    return () => {
      eventSource.close();
      sseRef.current = null;
      setLiveConnected(false);
      setLiveEventCount(0);
      liveEventsRef.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, selectedDevice?._id]);

  // --- Export device logs to XLSX ---
  const handleExportDevice = async (device) => {
    const targetDevice = device || selectedDevice;
    if (!targetDevice) return;
    try {
      const params = [`deviceId=${encodeURIComponent(targetDevice._id)}`, 'page=1', 'limit=5000'];
      if (start) params.push(`start=${encodeURIComponent(new Date(start).toISOString())}`);
      if (end) params.push(`end=${encodeURIComponent(new Date(end).toISOString())}`);
      if (revealRaw) params.push('revealRaw=1');
      const url = `/api/activity?${params.join('&')}`;
      const res = await fetchWithAuth(url);
      if (!res.ok) throw new Error('Failed to fetch data for export');
      const data = await res.json();
      const allEvents = data.events || [];

      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      const deviceName = targetDevice.name || targetDevice.hostname || targetDevice._id.slice(0, 12);

      // Sheet 1: Applications Opened
      const appSheet = wb.addWorksheet('Applications Opened');
      appSheet.columns = [
        { header: 'Time', key: 'time', width: 24 },
        { header: 'Application Name', key: 'app', width: 40 },
        { header: 'Details', key: 'details', width: 50 }
      ];
      allEvents.filter(e => getCategory(e) === 'application').forEach(e => {
        appSheet.addRow({ time: new Date(e.timestamp).toLocaleString(), app: getEventDetail(e), details: e.details ? JSON.stringify(e.details) : '' });
      });
      appSheet.getRow(1).font = { bold: true };

      // Sheet 2: Websites Visited
      const webSheet = wb.addWorksheet('Websites Visited');
      webSheet.columns = [
        { header: 'Time', key: 'time', width: 24 },
        { header: 'Website / Domain', key: 'domain', width: 50 },
        { header: 'Details', key: 'details', width: 50 }
      ];
      allEvents.filter(e => getCategory(e) === 'website').forEach(e => {
        webSheet.addRow({ time: new Date(e.timestamp).toLocaleString(), domain: getEventDetail(e), details: e.details ? JSON.stringify(e.details) : '' });
      });
      webSheet.getRow(1).font = { bold: true };

      // Sheet 3: USB Events
      const usbSheet = wb.addWorksheet('USB Devices');
      usbSheet.columns = [
        { header: 'Time', key: 'time', width: 24 },
        { header: 'Action', key: 'action', width: 16 },
        { header: 'USB Device', key: 'usb', width: 40 },
        { header: 'Details', key: 'details', width: 50 }
      ];
      allEvents.filter(e => getCategory(e) === 'usb').forEach(e => {
        const action = (e.type || '').includes('disconnect') ? 'Disconnected' : 'Connected';
        usbSheet.addRow({ time: new Date(e.timestamp).toLocaleString(), action, usb: getEventDetail(e), details: e.details ? JSON.stringify(e.details) : '' });
      });
      usbSheet.getRow(1).font = { bold: true };

      // Sheet 4: Tamper Alerts
      const tamperSheet = wb.addWorksheet('Tamper Alerts');
      tamperSheet.columns = [
        { header: 'Time', key: 'time', width: 24 },
        { header: 'Description', key: 'desc', width: 50 },
        { header: 'Action', key: 'action', width: 30 },
        { header: 'Details', key: 'details', width: 50 }
      ];
      allEvents.filter(e => getCategory(e) === 'tamper').forEach(e => {
        tamperSheet.addRow({ time: new Date(e.timestamp).toLocaleString(), desc: getEventDetail(e), action: e.details?.action || '', details: e.details ? JSON.stringify(e.details) : '' });
      });
      tamperSheet.getRow(1).font = { bold: true };

      // Sheet 5: Network Changes
      const netSheet = wb.addWorksheet('Network Changes');
      netSheet.columns = [
        { header: 'Time', key: 'time', width: 24 },
        { header: 'Change', key: 'change', width: 50 },
        { header: 'Details', key: 'details', width: 50 }
      ];
      allEvents.filter(e => getCategory(e) === 'network').forEach(e => {
        netSheet.addRow({ time: new Date(e.timestamp).toLocaleString(), change: getEventDetail(e), details: e.details ? JSON.stringify(e.details) : '' });
      });
      netSheet.getRow(1).font = { bold: true };

      // Sheet 6: All Events
      const allSheet = wb.addWorksheet('All Events');
      allSheet.columns = [
        { header: 'Time', key: 'time', width: 24 },
        { header: 'Category', key: 'category', width: 16 },
        { header: 'Detail', key: 'item', width: 50 },
        { header: 'Raw Data', key: 'raw', width: 80 }
      ];
      allEvents.forEach(e => {
        allSheet.addRow({ time: new Date(e.timestamp).toLocaleString(), category: getCategoryLabel(getCategory(e)), item: getEventDetail(e), raw: JSON.stringify(e.details) });
      });
      allSheet.getRow(1).font = { bold: true };

      const buf = await wb.xlsx.writeBuffer();
      saveAs(new Blob([buf], { type: 'application/octet-stream' }), `${deviceName}-activity-logs-${Date.now()}.xlsx`);
    } catch (err) {
      setError('Export failed: ' + (err.message || err));
    }
  };

  // Derived data
  const labs = useMemo(() => Array.from(new Set(devices.map(d => d.lab).filter(Boolean))).sort(), [devices]);
  const filteredDevices = useMemo(() => {
    return devices
      .filter(d => !labFilter || d.lab === labFilter)
      .filter(d => {
        if (!deviceSearch) return true;
        const q = deviceSearch.toLowerCase();
        return (d.hostname || '').toLowerCase().includes(q) || (d.name || '').toLowerCase().includes(q) || (d.currentUser || '').toLowerCase().includes(q) || (d.ip || d.ipAddress || '').toLowerCase().includes(q);
      });
  }, [devices, labFilter, deviceSearch]);

  // ============================
  // RENDER: DEVICES LIST VIEW
  // ============================
  if (view === 'devices') {
    return (
      <Box sx={{ p: { xs: 1, sm: 2, md: 3 } }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3, flexWrap: 'wrap', gap: 2 }}>
          <Box>
            <Typography variant="h4" fontWeight={700} sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>
              <TimelineIcon fontSize="large" color="primary" />
              Activity Log
              <ContextualHelp tooltip="Learn how to monitor student activity across all devices" />
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              Select a student device to view activity — applications, websites, USB, network changes, tamper alerts
            </Typography>
          </Box>
          <Tooltip title="Refresh">
            <IconButton onClick={fetchDevices} disabled={devicesLoading}><RefreshIcon /></IconButton>
          </Tooltip>
        </Box>

        {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

        {/* Search / Filter */}
        <Paper sx={{ p: 2, mb: 3 }}>
          <Grid container spacing={2} alignItems="center">
            <Grid item xs={12} sm={6} md={5}>
              <TextField fullWidth size="small" placeholder="Search by name, hostname, IP, or user…" value={deviceSearch} onChange={e => setDeviceSearch(e.target.value)}
                InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }}
              />
            </Grid>
            <Grid item xs={12} sm={4} md={3}>
              <FormControl fullWidth size="small">
                <InputLabel>Lab</InputLabel>
                <Select value={labFilter} label="Lab" onChange={e => setLabFilter(e.target.value)}>
                  <MenuItem value="">All Labs</MenuItem>
                  {labs.map(l => <MenuItem key={l} value={l}>{l}</MenuItem>)}
                </Select>
              </FormControl>
            </Grid>
            <Grid item xs={12} sm={2} md={2}>
              <Typography variant="body2" color="text.secondary">{filteredDevices.length} device{filteredDevices.length !== 1 ? 's' : ''}</Typography>
            </Grid>
          </Grid>
        </Paper>

        {/* Summary stats */}
        <Grid container spacing={2} sx={{ mb: 3 }}>
          <Grid item xs={6} sm={3}>
            <Card sx={{ borderLeft: 4, borderColor: 'success.main' }}>
              <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <Avatar sx={{ bgcolor: 'success.light', width: 36, height: 36 }}><DeviceIcon fontSize="small" /></Avatar>
                  <Box>
                    <Typography variant="h5" fontWeight={700}>{devices.filter(d => d.isOnline).length}</Typography>
                    <Typography variant="caption" color="text.secondary">Online</Typography>
                  </Box>
                </Box>
              </CardContent>
            </Card>
          </Grid>
          <Grid item xs={6} sm={3}>
            <Card sx={{ borderLeft: 4, borderColor: 'text.disabled' }}>
              <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <Avatar sx={{ bgcolor: 'action.hover', width: 36, height: 36 }}><DeviceIcon fontSize="small" /></Avatar>
                  <Box>
                    <Typography variant="h5" fontWeight={700}>{devices.filter(d => !d.isOnline).length}</Typography>
                    <Typography variant="caption" color="text.secondary">Offline</Typography>
                  </Box>
                </Box>
              </CardContent>
            </Card>
          </Grid>
          <Grid item xs={6} sm={3}>
            <Card sx={{ borderLeft: 4, borderColor: 'primary.main' }}>
              <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <Avatar sx={{ bgcolor: 'primary.light', width: 36, height: 36 }}><FolderIcon fontSize="small" /></Avatar>
                  <Box>
                    <Typography variant="h5" fontWeight={700}>{labs.length}</Typography>
                    <Typography variant="caption" color="text.secondary">Labs</Typography>
                  </Box>
                </Box>
              </CardContent>
            </Card>
          </Grid>
          <Grid item xs={6} sm={3}>
            <Card sx={{ borderLeft: 4, borderColor: 'info.main' }}>
              <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <Avatar sx={{ bgcolor: 'info.light', width: 36, height: 36 }}><TrendingIcon fontSize="small" /></Avatar>
                  <Box>
                    <Typography variant="h5" fontWeight={700}>{devices.length}</Typography>
                    <Typography variant="caption" color="text.secondary">Total Devices</Typography>
                  </Box>
                </Box>
              </CardContent>
            </Card>
          </Grid>
        </Grid>

        {/* Loading skeleton */}
        {devicesLoading && (
          <Grid container spacing={2}>
            {Array.from({ length: 8 }).map((_, i) => (
              <Grid item xs={12} sm={6} md={4} lg={3} key={i}><Skeleton variant="rounded" height={160} /></Grid>
            ))}
          </Grid>
        )}

        {/* Empty state */}
        {!devicesLoading && filteredDevices.length === 0 && (
          <Paper sx={{ p: 6, textAlign: 'center' }}>
            <DeviceIcon sx={{ fontSize: 56, color: 'text.disabled' }} />
            <Typography color="text.secondary" sx={{ mt: 1 }}>No devices found</Typography>
            <Typography variant="caption" color="text.secondary">Try adjusting your search or lab filter</Typography>
          </Paper>
        )}

        {/* Device cards */}
        {!devicesLoading && filteredDevices.length > 0 && (
          <Grid container spacing={2}>
            {filteredDevices.map(d => {
              const dName = d.name || d.hostname || d._id.slice(0, 12);
              const lastAct = d.lastSeen ? new Date(d.lastSeen).toLocaleString() : 'Never';
              return (
                <Grid item xs={12} sm={6} md={4} lg={3} key={d._id}>
                  <Card variant="outlined" sx={{ height: '100%', borderColor: d.isOnline ? 'success.light' : 'divider', transition: 'all 0.2s', '&:hover': { borderColor: 'primary.main', boxShadow: 3, transform: 'translateY(-2px)' } }}>
                    <CardActionArea onClick={() => openDeviceDetail(d)} sx={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start' }}>
                      <CardContent sx={{ flex: 1 }}>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                          <Badge overlap="circular" anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                            badgeContent={<CircleIcon sx={{ fontSize: 12, color: d.isOnline ? 'success.main' : 'text.disabled' }} />}>
                            <Avatar sx={{ bgcolor: d.isOnline ? 'primary.light' : 'action.hover', width: 40, height: 40 }}><DeviceIcon /></Avatar>
                          </Badge>
                          <Box sx={{ minWidth: 0, flex: 1 }}>
                            <Typography variant="subtitle1" fontWeight={600} noWrap>{dName}</Typography>
                            <Typography variant="caption" color="text.secondary" noWrap>{d.ip || d.ipAddress || '—'}</Typography>
                          </Box>
                        </Box>
                        {d.currentUser && <Chip label={d.currentUser} size="small" variant="outlined" sx={{ mb: 1, maxWidth: '100%' }} />}
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mb: 1 }}>
                          {d.lab && <Chip label={d.lab} size="small" color="info" variant="outlined" />}
                          <Chip label={d.isOnline ? 'Online' : 'Offline'} size="small" color={d.isOnline ? 'success' : 'default'} variant="outlined" />
                        </Box>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <TimeIcon sx={{ fontSize: 14 }} /> {lastAct}
                        </Typography>
                      </CardContent>
                    </CardActionArea>
                    <Box sx={{ px: 2, pb: 1.5 }}>
                      <Button size="small" variant="outlined" fullWidth startIcon={<DownloadIcon />}
                        onClick={(e) => { e.stopPropagation(); handleExportDevice(d); }}>
                        Download Logs
                      </Button>
                    </Box>
                  </Card>
                </Grid>
              );
            })}
          </Grid>
        )}
      </Box>
    );
  }

  // ============================
  // RENDER: DEVICE DETAIL VIEW
  // ============================
  const deviceName = selectedDevice ? (selectedDevice.name || selectedDevice.hostname || selectedDevice._id.slice(0, 12)) : '';

  return (
    <Box sx={{ p: { xs: 1, sm: 2, md: 3 } }}>
      {/* Header with back */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3, flexWrap: 'wrap', gap: 2 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <IconButton onClick={goBackToDevices}><BackIcon /></IconButton>
          <Box>
            <Typography variant="h5" fontWeight={700} sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: { xs: '1.1rem', sm: '1.5rem' } }}>
              <Badge overlap="circular" anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                badgeContent={<CircleIcon sx={{ fontSize: 10, color: selectedDevice?.isOnline ? 'success.main' : 'text.disabled' }} />}>
                <Avatar sx={{ bgcolor: 'primary.light', width: 36, height: 36 }}><DeviceIcon /></Avatar>
              </Badge>
              {deviceName}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {selectedDevice?.ip || selectedDevice?.ipAddress || ''} {selectedDevice?.lab ? `• ${selectedDevice.lab}` : ''}{selectedDevice?.currentUser ? ` • ${selectedDevice.currentUser}` : ''}
            </Typography>
          </Box>
        </Box>
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
          {/* Live indicator */}
          {liveConnected && (
            <Chip
              icon={<LiveDotIcon sx={{ fontSize: 12, color: '#4caf50', animation: 'pulse 1.5s infinite' }} />}
              label={liveEventCount > 0 ? `Live (${liveEventCount} new)` : 'Live'}
              size="small"
              color="success"
              variant="outlined"
              sx={{
                '@keyframes pulse': {
                  '0%': { opacity: 1 },
                  '50%': { opacity: 0.3 },
                  '100%': { opacity: 1 }
                }
              }}
            />
          )}
          <Tooltip title="Refresh">
            <IconButton onClick={() => { fetchEvents(0, rowsPerPage); fetchSummary(); setLiveEventCount(0); }} disabled={loading}><RefreshIcon /></IconButton>
          </Tooltip>
          <Button variant="outlined" startIcon={<DownloadIcon />} onClick={() => handleExportDevice()}>Download Logs</Button>
        </Box>
      </Box>

      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

      {/* Filters */}
      <Paper sx={{ p: 2, mb: 2 }}>
        <Grid container spacing={2} alignItems="center">
          <Grid item xs={12} sm={3}>
            <FormControl fullWidth size="small">
              <InputLabel>Category</InputLabel>
              <Select value={type} label="Category" onChange={e => setType(e.target.value)}>
                <MenuItem value="">All</MenuItem>
                <MenuItem value="application">Applications</MenuItem>
                <MenuItem value="website">Websites</MenuItem>
                <MenuItem value="usb">USB Devices</MenuItem>
                <MenuItem value="network">Network Changes</MenuItem>
                <MenuItem value="tamper">Tamper Alerts</MenuItem>
              </Select>
            </FormControl>
          </Grid>
          <Grid item xs={6} sm={3}>
            <TextField fullWidth size="small" type="date" label="Start Date" value={start} onChange={e => setStart(e.target.value)} InputLabelProps={{ shrink: true }} />
          </Grid>
          <Grid item xs={6} sm={3}>
            <TextField fullWidth size="small" type="date" label="End Date" value={end} onChange={e => setEnd(e.target.value)} InputLabelProps={{ shrink: true }} />
          </Grid>
          <Grid item xs={12} sm={3}>
            <Box sx={{ display: 'flex', gap: 1 }}>
              <Button variant="contained" fullWidth onClick={async () => { setPage(0); await fetchEvents(0, rowsPerPage); fetchSummary(); }} disabled={loading}>
                {loading ? '…' : 'Filter'}
              </Button>
              {(type || start || end) && (
                <Tooltip title="Clear filters">
                  <IconButton onClick={() => { setType(''); setStart(''); setEnd(''); setPage(0); fetchEvents(0, rowsPerPage); fetchSummary(); }}><ClearIcon /></IconButton>
                </Tooltip>
              )}
            </Box>
          </Grid>
        </Grid>
        {isAdmin && (
          <Box sx={{ mt: 1 }}>
            {revealRaw
              ? <Button size="small" color="warning" startIcon={<HideIcon />} onClick={async () => { setRevealRaw(false); await fetchEvents(0, rowsPerPage); fetchSummary(); }}>Hide Raw Domains</Button>
              : <Button size="small" color="error" variant="outlined" startIcon={<RevealIcon />} onClick={() => setShowRevealDialog(true)}>Reveal Raw Domains</Button>
            }
          </Box>
        )}
      </Paper>

      {loading && <LinearProgress sx={{ mb: 1 }} />}

      {/* Tabs */}
      <Paper>
        <Tabs value={activeDetailTab} onChange={(_, v) => setActiveDetailTab(v)} sx={{ borderBottom: 1, borderColor: 'divider', px: 2 }}>
          <Tab label="Overview" icon={<StatsIcon />} iconPosition="start" sx={{ minHeight: 48 }} />
          <Tab label="All Events" icon={<TimelineIcon />} iconPosition="start" sx={{ minHeight: 48 }} />
        </Tabs>

        {/* Tab 0: Overview */}
        {activeDetailTab === 0 && (
          <Box sx={{ p: 3 }}>
            {/* Stats cards */}
            <Grid container spacing={2} sx={{ mb: 3 }}>
              <Grid item xs={6} sm={4} md={2}>
                <Card sx={{ borderLeft: 4, borderColor: 'primary.main' }}>
                  <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Avatar sx={{ bgcolor: 'primary.light', width: 32, height: 32 }}><AppIcon fontSize="small" /></Avatar>
                      <Box>
                        <Typography variant="h6" fontWeight={700}>{summary?.applications?.length || stats.application}</Typography>
                        <Typography variant="caption" color="text.secondary">Apps</Typography>
                      </Box>
                    </Box>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={6} sm={4} md={2}>
                <Card sx={{ borderLeft: 4, borderColor: 'info.main' }}>
                  <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Avatar sx={{ bgcolor: 'info.light', width: 32, height: 32 }}><WebIcon fontSize="small" /></Avatar>
                      <Box>
                        <Typography variant="h6" fontWeight={700}>{summary?.domains?.length || stats.website}</Typography>
                        <Typography variant="caption" color="text.secondary">Websites</Typography>
                      </Box>
                    </Box>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={6} sm={4} md={2}>
                <Card sx={{ borderLeft: 4, borderColor: 'warning.main' }}>
                  <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Avatar sx={{ bgcolor: 'warning.light', width: 32, height: 32 }}><UsbIcon fontSize="small" /></Avatar>
                      <Box>
                        <Typography variant="h6" fontWeight={700}>{summary?.usbDevices?.length || stats.usb}</Typography>
                        <Typography variant="caption" color="text.secondary">USB</Typography>
                      </Box>
                    </Box>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={6} sm={4} md={2}>
                <Card sx={{ borderLeft: 4, borderColor: 'error.main' }}>
                  <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Avatar sx={{ bgcolor: 'error.light', width: 32, height: 32 }}><TamperIcon fontSize="small" /></Avatar>
                      <Box>
                        <Typography variant="h6" fontWeight={700}>{stats.tamper}</Typography>
                        <Typography variant="caption" color="text.secondary">Tamper</Typography>
                      </Box>
                    </Box>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={6} sm={4} md={2}>
                <Card sx={{ borderLeft: 4, borderColor: 'secondary.main' }}>
                  <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Avatar sx={{ bgcolor: 'secondary.light', width: 32, height: 32 }}><NetworkIcon fontSize="small" /></Avatar>
                      <Box>
                        <Typography variant="h6" fontWeight={700}>{stats.network}</Typography>
                        <Typography variant="caption" color="text.secondary">Network</Typography>
                      </Box>
                    </Box>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={6} sm={4} md={2}>
                <Card sx={{ borderLeft: 4, borderColor: 'success.main' }}>
                  <CardContent sx={{ py: 1.5, '&:last-child': { pb: 1.5 } }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Avatar sx={{ bgcolor: 'success.light', width: 32, height: 32 }}><TrendingIcon fontSize="small" /></Avatar>
                      <Box>
                        <Typography variant="h6" fontWeight={700}>{total}</Typography>
                        <Typography variant="caption" color="text.secondary">Total</Typography>
                      </Box>
                    </Box>
                  </CardContent>
                </Card>
              </Grid>
            </Grid>

            {/* Session summary in overview */}
            {sessions.length > 0 && (
              <Paper variant="outlined" sx={{ p: 2, mb: 3 }}>
                <Typography variant="subtitle1" fontWeight={600} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                  <TimeIcon color="action" /> Sessions Detected ({sessions.length})
                </Typography>
                <Divider sx={{ mb: 1.5 }} />
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                  {sessions.map((s, idx) => {
                    const start = new Date(s.startTime);
                    const end = new Date(s.endTime);
                    const durMs = end - start;
                    const durStr = durMs > 3600000
                      ? `${Math.floor(durMs / 3600000)}h ${Math.floor((durMs % 3600000) / 60000)}m`
                      : durMs > 60000
                        ? `${Math.floor(durMs / 60000)}m`
                        : `${Math.floor(durMs / 1000)}s`;
                    return (
                      <Chip
                        key={idx}
                        label={`Session ${idx + 1}: ${start.toLocaleTimeString()} — ${end.toLocaleTimeString()} (${durStr}, ${s.events.length} events)`}
                        variant="outlined"
                        color="primary"
                        size="small"
                        icon={<TimeIcon />}
                      />
                    );
                  })}
                </Box>
              </Paper>
            )}

            {summaryLoading && <Skeleton variant="rounded" width="100%" height={300} />}

            {summary && !summaryLoading && (
              <Grid container spacing={3}>
                {/* Applications Opened */}
                <Grid item xs={12} md={6}>
                  <Card variant="outlined">
                    <CardContent>
                      <Typography variant="subtitle1" fontWeight={600} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                        <AppIcon color="primary" /> Applications Opened
                      </Typography>
                      <Divider sx={{ mb: 1.5 }} />
                      {(summary.applications || []).length === 0
                        ? <Typography variant="body2" color="text.secondary">No applications recorded</Typography>
                        : <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                            {summary.applications.map((app, i) => <Chip key={i} icon={<AppIcon />} label={app} size="small" variant="outlined" color="primary" />)}
                          </Box>
                      }
                    </CardContent>
                  </Card>
                </Grid>

                {/* Websites Visited */}
                <Grid item xs={12} md={6}>
                  <Card variant="outlined">
                    <CardContent>
                      <Typography variant="subtitle1" fontWeight={600} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                        <WebIcon color="info" /> Websites Visited
                      </Typography>
                      <Divider sx={{ mb: 1.5 }} />
                      {(summary.domains || []).length === 0
                        ? <Typography variant="body2" color="text.secondary">
                            {summary.domainHashes?.length ? `${summary.domainHashes.length} hashed domains (admin reveal required)` : 'No websites recorded'}
                          </Typography>
                        : <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                            {summary.domains.map((d, i) => <Chip key={i} icon={<WebIcon />} label={d} size="small" variant="outlined" color="info" />)}
                          </Box>
                      }
                    </CardContent>
                  </Card>
                </Grid>

                {/* USB Devices */}
                <Grid item xs={12} md={6}>
                  <Card variant="outlined">
                    <CardContent>
                      <Typography variant="subtitle1" fontWeight={600} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                        <UsbIcon color="warning" /> USB Devices Connected
                      </Typography>
                      <Divider sx={{ mb: 1.5 }} />
                      {(summary.usbDevices || []).length === 0
                        ? <Typography variant="body2" color="text.secondary">No USB devices detected</Typography>
                        : <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                            {summary.usbDevices.map((u, i) => <Chip key={i} icon={<UsbIcon />} label={typeof u === 'string' ? u : u.name || 'USB'} size="small" variant="outlined" color="warning" />)}
                          </Box>
                      }
                    </CardContent>
                  </Card>
                </Grid>

                {/* Tamper Alerts */}
                <Grid item xs={12} md={6}>
                  <Card variant="outlined" sx={{ borderColor: stats.tamper > 0 ? 'error.light' : undefined }}>
                    <CardContent>
                      <Typography variant="subtitle1" fontWeight={600} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                        <TamperIcon color="error" /> Tamper Alerts
                      </Typography>
                      <Divider sx={{ mb: 1.5 }} />
                      {stats.tamper === 0
                        ? <Typography variant="body2" color="text.secondary">No tamper attempts detected</Typography>
                        : <Box>
                            <Typography variant="body2" color="error.main" fontWeight={600}>{stats.tamper} tamper attempt{stats.tamper !== 1 ? 's' : ''} detected</Typography>
                            <Typography variant="caption" color="text.secondary">Student tried to terminate or modify the agent app</Typography>
                          </Box>
                      }
                    </CardContent>
                  </Card>
                </Grid>

                {/* Network Changes */}
                <Grid item xs={12} md={6}>
                  <Card variant="outlined">
                    <CardContent>
                      <Typography variant="subtitle1" fontWeight={600} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                        <NetworkIcon color="secondary" /> Network Changes
                      </Typography>
                      <Divider sx={{ mb: 1.5 }} />
                      {stats.network === 0
                        ? <Typography variant="body2" color="text.secondary">No network changes detected</Typography>
                        : <Box>
                            <Typography variant="body2">{stats.network} network change{stats.network !== 1 ? 's' : ''} detected</Typography>
                            <Typography variant="caption" color="text.secondary">IP address, WiFi, or interface type changes</Typography>
                          </Box>
                      }
                    </CardContent>
                  </Card>
                </Grid>

                {/* Session Info */}
                <Grid item xs={12} md={6}>
                  <Card variant="outlined">
                    <CardContent>
                      <Typography variant="subtitle1" fontWeight={600} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                        <TimeIcon color="action" /> Session Info
                      </Typography>
                      <Divider sx={{ mb: 1.5 }} />
                      <Typography variant="body2"><strong>First Activity:</strong> {summary.startTime ? new Date(summary.startTime).toLocaleString() : '—'}</Typography>
                      <Typography variant="body2"><strong>Last Activity:</strong> {summary.shutdownTime ? new Date(summary.shutdownTime).toLocaleString() : '—'}</Typography>
                    </CardContent>
                  </Card>
                </Grid>

                {/* Screen Time */}
                {(summary.screenTimePerApp || []).length > 0 && (
                  <Grid item xs={12}>
                    <Card variant="outlined">
                      <CardContent>
                        <Typography variant="subtitle1" fontWeight={600} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                          <ScreenIcon color="secondary" /> Screen Time per Application
                        </Typography>
                        <Divider sx={{ mb: 1 }} />
                        <Table size="small">
                          <TableHead>
                            <TableRow>
                              <TableCell sx={{ fontWeight: 600 }}>Application</TableCell>
                              <TableCell sx={{ fontWeight: 600 }}>Time (HH:MM:SS)</TableCell>
                              <TableCell sx={{ fontWeight: 600, width: 200 }}>Visual</TableCell>
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {summary.screenTimePerApp.map(row => {
                              const maxMs = Math.max(...summary.screenTimePerApp.map(r => r.totalMs || 0), 1);
                              return (
                                <TableRow key={row.app}>
                                  <TableCell>{row.app}</TableCell>
                                  <TableCell>{new Date(row.totalMs).toISOString().substr(11, 8)}</TableCell>
                                  <TableCell><LinearProgress variant="determinate" value={(row.totalMs / maxMs) * 100} sx={{ height: 8, borderRadius: 4 }} /></TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                      </CardContent>
                    </Card>
                  </Grid>
                )}
              </Grid>
            )}

            {!summary && !summaryLoading && (
              <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
                <StatsIcon sx={{ fontSize: 48, color: 'text.disabled' }} />
                <Typography color="text.secondary" sx={{ mt: 1 }}>No activity summary available</Typography>
                <Typography variant="caption" color="text.secondary">Activity data will appear here as the device reports events</Typography>
              </Paper>
            )}
          </Box>
        )}

        {/* Tab 1: All Events (grouped by sessions) */}
        {activeDetailTab === 1 && (
          <>
            {/* Session summary bar */}
            {sessions.length > 1 && (
              <Box sx={{ px: 2, py: 1, bgcolor: 'action.hover', display: 'flex', alignItems: 'center', gap: 1 }}>
                <TimeIcon fontSize="small" color="action" />
                <Typography variant="body2" color="text.secondary">
                  {sessions.length} session{sessions.length !== 1 ? 's' : ''} detected on this page (gaps &gt; 5 min)
                </Typography>
              </Box>
            )}
            <TableContainer>
              <Table size="small" sx={{ minWidth: 650 }}>
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ fontWeight: 600 }}>Time</TableCell>
                    <TableCell sx={{ fontWeight: 600 }}>Category</TableCell>
                    <TableCell sx={{ fontWeight: 600 }}>Details</TableCell>
                    <TableCell sx={{ fontWeight: 600 }}>Extra Info</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {loading && events.length === 0 && Array.from({ length: 5 }).map((_, i) => (
                    <TableRow key={`skel-${i}`}>
                      <TableCell><Skeleton width={120} /></TableCell>
                      <TableCell><Skeleton width={80} /></TableCell>
                      <TableCell><Skeleton width={200} /></TableCell>
                      <TableCell><Skeleton width={120} /></TableCell>
                    </TableRow>
                  ))}
                  {!loading && events.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={4} sx={{ textAlign: 'center', py: 6 }}>
                        <Typography color="text.secondary">No activity events found</Typography>
                        <Typography variant="caption" color="text.secondary">
                          {liveConnected ? 'Waiting for live events…' : 'Try adjusting your filters or check back later'}
                        </Typography>
                      </TableCell>
                    </TableRow>
                  )}
                  {sessions.map((session, sessionIdx) => {
                    const sessionStart = new Date(session.startTime);
                    const sessionEnd = new Date(session.endTime);
                    const durationMs = sessionEnd - sessionStart;
                    const durationStr = durationMs > 3600000
                      ? `${Math.floor(durationMs / 3600000)}h ${Math.floor((durationMs % 3600000) / 60000)}m`
                      : durationMs > 60000
                        ? `${Math.floor(durationMs / 60000)}m`
                        : `${Math.floor(durationMs / 1000)}s`;
                    return (
                      <React.Fragment key={`session-${sessionIdx}`}>
                        {/* Session header row */}
                        {sessions.length > 1 && (
                          <TableRow sx={{ bgcolor: 'action.hover' }}>
                            <TableCell colSpan={4} sx={{ py: 1 }}>
                              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                                <Chip
                                  size="small"
                                  label={`Session ${sessionIdx + 1}`}
                                  color="primary"
                                  variant="filled"
                                  sx={{ fontWeight: 600, fontSize: '0.7rem' }}
                                />
                                <Typography variant="caption" color="text.secondary">
                                  {sessionStart.toLocaleTimeString()} — {sessionEnd.toLocaleTimeString()}
                                </Typography>
                                <Typography variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>
                                  ({durationStr} • {session.events.length} event{session.events.length !== 1 ? 's' : ''})
                                </Typography>
                              </Box>
                            </TableCell>
                          </TableRow>
                        )}
                        {/* Session events */}
                        {session.events.map(e => {
                          const cat = getCategory(e);
                          const isLiveEvent = liveEventsRef.current.some(le => le._id === e._id);
                          return (
                            <TableRow key={e._id || e.timestamp} hover
                              sx={isLiveEvent ? { animation: 'fadeIn 0.5s ease-in', '@keyframes fadeIn': { from: { bgcolor: 'action.selected' }, to: { bgcolor: 'transparent' } } } : undefined}
                            >
                              <TableCell sx={{ whiteSpace: 'nowrap' }}>
                                <Typography variant="body2">{new Date(e.timestamp).toLocaleDateString()}</Typography>
                                <Typography variant="caption" color="text.secondary">{new Date(e.timestamp).toLocaleTimeString()}</Typography>
                              </TableCell>
                              <TableCell>
                                <Chip size="small" icon={getCategoryIcon(cat)} label={getCategoryLabel(cat)} color={getCategoryColor(cat)} variant="outlined" />
                              </TableCell>
                              <TableCell sx={{ maxWidth: 400, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                <Typography variant="body2" noWrap>{getEventDetail(e)}</Typography>
                              </TableCell>
                              <TableCell sx={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                <Typography variant="caption" color="text.secondary" noWrap>
                                  {cat === 'website' && e.details?.browser ? e.details.browser : ''}
                                  {cat === 'website' && e.details?.url ? ` • ${e.details.url.length > 60 ? e.details.url.slice(0, 60) + '…' : e.details.url}` : ''}
                                  {cat === 'application' && e.details?.foregroundApp ? e.details.foregroundApp : ''}
                                  {cat === 'usb' && e.details?.vendor ? `Vendor: ${e.details.vendor}` : ''}
                                  {cat === 'usb' && e.details?.serial ? ` • S/N: ${e.details.serial}` : ''}
                                  {cat === 'tamper' && e.details?.action ? e.details.action : ''}
                                  {cat === 'network' && e.details?.after?.ip ? `IP: ${e.details.after.ip}` : ''}
                                  {cat === 'network' && e.details?.after?.ssid ? ` WiFi: ${e.details.after.ssid}` : ''}
                                </Typography>
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </React.Fragment>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
            <TablePagination component="div" count={total} page={page}
              onPageChange={async (_, newPage) => { setPage(newPage); await fetchEvents(newPage, rowsPerPage); }}
              rowsPerPage={rowsPerPage}
              onRowsPerPageChange={async (e) => { const r = parseInt(e.target.value, 10); setRowsPerPage(r); setPage(0); await fetchEvents(0, r); }}
            />
          </>
        )}
      </Paper>

      {/* Reveal Raw Dialog */}
      <Dialog open={showRevealDialog} onClose={() => setShowRevealDialog(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Reveal Raw Domains — Admin Confirmation</DialogTitle>
        <DialogContent>
          <Typography variant="body2" sx={{ mb: 2 }}>This action will be recorded in the audit log. Provide a justification.</Typography>
          <TextField value={revealJustification} onChange={e => setRevealJustification(e.target.value)} label="Justification" multiline minRows={3} fullWidth />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setShowRevealDialog(false)}>Cancel</Button>
          <Button color="error" variant="contained" onClick={async () => {
            if (!revealJustification || revealJustification.trim().length < 6) { showSnackbar('Please provide a brief justification (6+ characters)', 'warning'); return; }
            try { await fetchWithAuth('/api/activity/reveal', { method: 'POST', body: JSON.stringify({ justification: revealJustification, deviceId: selectedDevice?._id || null }) }); } catch { /* ignore */ }
            setShowRevealDialog(false);
            setRevealRaw(true);
            setRevealJustification('');
            await fetchEvents(0, rowsPerPage);
            fetchSummary();
          }}>Confirm Reveal</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

export default ActivityLog;
