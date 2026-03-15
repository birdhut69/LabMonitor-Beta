import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Box,
  Typography,
  Paper,
  Grid,
  Card,
  CardContent,
  Button,
  Switch,
  FormControlLabel,
  TextField,
  Divider,
  Chip,
  Alert,
  Snackbar,
  CircularProgress,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Checkbox,
  Tooltip,
  Collapse,
  IconButton,
  Stack,
  LinearProgress,
  Badge,
  InputAdornment,
} from '@mui/material';
import {
  Lock as LockIcon,
  LockOpen as LockOpenIcon,
  Computer as ComputerIcon,
  Stop as StopIcon,
  Warning as WarningIcon,
  CheckCircle as CheckCircleIcon,
  Block as BlockIcon,
  Usb as UsbIcon,
  Print as PrintIcon,
  DesktopWindows as DesktopIcon,
  Keyboard as KeyboardIcon,
  ScreenshotMonitor as ScreenIcon,
  WifiOff as WifiOffIcon,
  Timer as TimerIcon,
  ExpandMore as ExpandMoreIcon,
  ExpandLess as ExpandLessIcon,
  Refresh as RefreshIcon,
  School as SchoolIcon,
  Add as AddIcon,
  AccessTime as AccessTimeIcon,
  MoreTime as MoreTimeIcon,
  ErrorOutline as ErrorIcon,
  Info as InfoIcon,
  SelectAll as SelectAllIcon,
} from '@mui/icons-material';
import DeselectIcon from '@mui/icons-material/Deselect';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import { useDevices } from '../contexts/DeviceContext';
import ContextualHelp from '../components/ContextualHelp';

const ExamModePage = () => {
  // Use DeviceContext for device list instead of separate fetch
  const { devices: contextDevices } = useDevices();

  // ---- State ----
  const [loading, setLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [selectedDevices, setSelectedDevices] = useState([]);
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'info' });
  const [confirmDialog, setConfirmDialog] = useState({ open: false, action: null });
  const [showSettings, setShowSettings] = useState(true);
  const [blockedAppInput, setBlockedAppInput] = useState('');
  const [examStatus, setExamStatus] = useState(null);
  const [extendDialog, setExtendDialog] = useState({ open: false, minutes: 15 });

  // App picker dialog state (for "Load Apps" flow)
  const [appPickerDialog, setAppPickerDialog] = useState({ open: false, apps: [], selected: new Set(), search: '' });

  const [examConfig, setExamConfig] = useState({
    examName: '',
    instructor: '',
    course: '',
    settings: {
      blockInternet: true,
      blockUSB: true,
      blockPrinting: true,
      disableTaskManager: true,
      disableAltTab: true,
      preventLogout: true,
      lockScreens: false,
      monitorScreens: true,
      examDuration: 60,
      blockApplications: [],
    },
  });

  // Use devices from context (eliminate duplicate fetch)
  const devices = contextDevices;

  // Auto-select online devices on first load
  useEffect(() => {
    if (selectedDevices.length === 0 && devices.length > 0) {
      setSelectedDevices(devices.filter(d => d.isOnline || d.status === 'online').map(d => d._id));
    }
  }, [devices, selectedDevices.length]);

  // ---- Derived ----
  const isOnline = useCallback((device) => {
    if (device.isOnline) return true;
    if (!device.lastSeen) return false;
    // Use 60s threshold — backend uses 30s, but frontends have network delay
    return (Date.now() - new Date(device.lastSeen).getTime()) < 60000;
  }, []);

  const onlineDevices = useMemo(() => devices.filter(isOnline), [devices, isOnline]);
  const offlineDevices = useMemo(() => devices.filter(d => !isOnline(d)), [devices, isOnline]);
  const selectedOnlineCount = useMemo(() =>
    selectedDevices.filter(id => onlineDevices.some(d => d._id === id)).length,
    [selectedDevices, onlineDevices]
  );

  const anyExamActive = useMemo(() => {
    if (examStatus?.stats?.devicesInExamMode > 0) return true;
    return devices.some(d => d.examMode);
  }, [examStatus, devices]);

  const devicesInExam = useMemo(() =>
    examStatus?.examStatus?.filter(d => d.examMode) || devices.filter(d => d.examMode),
    [examStatus, devices]
  );

  const activeExamName = useMemo(() => {
    if (examStatus?.activeExams?.length > 0) return examStatus.activeExams[0];
    const d = devices.find(d => d.examMode && d.examName);
    return d?.examName || null;
  }, [examStatus, devices]);

  // ---- Data fetching ----
  const fetchExamStatus = useCallback(async () => {
    try {
      const res = await fetchWithAuth('/api/devices/exam-mode/status');
      if (res.ok) {
        const data = await res.json();
        setExamStatus(data);
      }
    } catch (err) {
      console.error('Failed to fetch exam status:', err);
    }
  }, []);

  const refreshAll = useCallback(() => {
    fetchExamStatus();
  }, [fetchExamStatus]);

  useEffect(() => {
    setLoading(true);
    fetchExamStatus().finally(() => setLoading(false));
    const interval = setInterval(refreshAll, 15000);
    return () => clearInterval(interval);
  }, [fetchExamStatus, refreshAll]);

  // ---- Handlers ----
  const showNotification = (message, severity = 'success') => {
    setSnackbar({ open: true, message, severity });
  };

  const handleStartExam = async () => {
    if (!examConfig.examName.trim()) {
      showNotification('Please enter an exam name', 'warning');
      return;
    }
    if (selectedOnlineCount === 0) {
      showNotification('No online devices selected', 'warning');
      return;
    }
    setConfirmDialog({ open: true, action: 'enable' });
  };

  const handleStopExam = () => {
    const examDeviceIds = devicesInExam.map(d => d.deviceId || d._id);
    if (examDeviceIds.length === 0) {
      showNotification('No devices are currently in exam mode', 'info');
      return;
    }
    setConfirmDialog({ open: true, action: 'disable' });
  };

  const confirmAction = async () => {
    const enable = confirmDialog.action === 'enable';
    setConfirmDialog({ open: false, action: null });
    setActionLoading(true);

    try {
      if (enable) {
        const onlineIds = selectedDevices.filter(id => onlineDevices.some(d => d._id === id));
        if (onlineIds.length === 0) throw new Error('No online devices selected');

        const res = await fetchWithAuth('/api/devices/exam-mode/start', {
          method: 'POST',
          body: JSON.stringify({
            examName: examConfig.examName.trim(),
            instructor: examConfig.instructor.trim() || undefined,
            course: examConfig.course.trim() || undefined,
            settings: examConfig.settings,
            deviceIds: onlineIds,
          }),
        });

        const data = await res.json();
        if (!res.ok) throw new Error(data.error || data.details || 'Failed to start exam mode');

        showNotification(
          data.message || `Exam "${examConfig.examName}" started on ${data.count || onlineIds.length} devices (${data.onlineCount || onlineIds.length} online)`,
          'success'
        );
      } else {
        const examIds = devicesInExam.map(d => d.deviceId || d._id);

        const res = await fetchWithAuth('/api/devices/exam-mode/stop', {
          method: 'POST',
          body: JSON.stringify({ deviceIds: examIds }),
        });

        const data = await res.json();
        if (!res.ok) throw new Error(data.error || data.details || 'Failed to stop exam mode');

        showNotification(
          data.message || `Exam mode stopped on ${data.count || examIds.length} devices`,
          'success'
        );
      }
      refreshAll();
    } catch (err) {
      showNotification(err.message, 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const handleExtendTime = async () => {
    const mins = parseInt(extendDialog.minutes) || 0;
    if (mins <= 0) {
      showNotification('Enter a valid number of minutes', 'warning');
      return;
    }
    setExtendDialog(prev => ({ ...prev, open: false }));
    setActionLoading(true);
    try {
      const examIds = devicesInExam.map(d => d.deviceId || d._id);
      const res = await fetchWithAuth('/api/devices/exam-mode/extend-time', {
        method: 'POST',
        body: JSON.stringify({ deviceIds: examIds, additionalMinutes: mins }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to extend time');
      showNotification(`Extended exam time by ${mins} minutes on ${data.results?.length || examIds.length} devices`);
      refreshAll();
    } catch (err) {
      showNotification(err.message, 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const handleEmergencyOverride = async (deviceId, deviceName) => {
    if (!window.confirm(`Emergency override on "${deviceName}"?\nThis will immediately remove ALL exam restrictions on this device.`)) return;
    setActionLoading(true);
    try {
      const res = await fetchWithAuth(`/api/devices/exam-mode/emergency-override/${deviceId}`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Manual emergency override from Exam Mode page' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      showNotification(`Emergency override sent to ${deviceName}`);
      refreshAll();
    } catch (err) {
      showNotification(err.message, 'error');
    } finally {
      setActionLoading(false);
    }
  };

  // Blocked app management
  // Common app presets for quick blocking
  const APP_PRESETS = {
    'Browsers': ['chrome', 'firefox', 'msedge', 'opera', 'brave', 'safari', 'vivaldi', 'chromium'],
    'Messaging': ['discord', 'telegram', 'whatsapp', 'slack', 'teams', 'skype', 'signal', 'messenger'],
    'Social Media': ['instagram', 'facebook', 'twitter', 'tiktok', 'snapchat', 'reddit'],
    'Gaming': ['steam', 'epicgames', 'roblox', 'minecraft', 'fortnite', 'valorant', 'league of legends'],
    'Media': ['spotify', 'vlc', 'itunes', 'netflix', 'youtube'],
    'File Sharing': ['dropbox', 'onedrive', 'google drive', 'wetransfer', 'torrent', 'qbittorrent', 'utorrent'],
  };

  const addPresetApps = (presetKey) => {
    const apps = APP_PRESETS[presetKey] || [];
    setExamConfig(prev => ({
      ...prev,
      settings: {
        ...prev.settings,
        blockApplications: Array.from(new Set([...(prev.settings.blockApplications || []), ...apps])),
      },
    }));
  };

  const addAllPresets = () => {
    const allApps = Object.values(APP_PRESETS).flat();
    setExamConfig(prev => ({
      ...prev,
      settings: {
        ...prev.settings,
        blockApplications: Array.from(new Set([...(prev.settings.blockApplications || []), ...allApps])),
      },
    }));
  };

  const clearAllBlockedApps = () => {
    setExamConfig(prev => ({
      ...prev,
      settings: { ...prev.settings, blockApplications: [] },
    }));
  };

  // Load ALL installed applications from selected devices and show a selection dialog.
  // First triggers get_installed_apps on agents so the DB has fresh data, then reads from the API.
  const loadAppsFromDevices = async () => {
    const selectedOnlineIds = selectedDevices.filter(id => onlineDevices.some(d => d._id === id));
    if (selectedOnlineIds.length === 0) {
      showNotification('Select at least one online device to load applications from', 'warning');
      return;
    }
    setActionLoading(true);
    try {
      // Step 1: Ask agents to report installed apps so DB is up-to-date
      try {
        await fetchWithAuth('/api/devices/bulk-command', {
          method: 'POST',
          body: JSON.stringify({ command: 'get_installed_apps', params: {}, deviceIds: selectedOnlineIds })
        });
      } catch (_) { /* best-effort – proceed even if the trigger fails */ }

      // Step 2: Wait for agents to process the command and report back
      await new Promise(resolve => setTimeout(resolve, 3000));

      // Step 3: Fetch the (now-updated) installed apps from the DB
      const fetches = selectedOnlineIds.map(id => fetchWithAuth(`/api/devices/${id}/installed-apps`));
      const results = await Promise.allSettled(fetches);
      const appMap = new Map(); // name → { name, version, publisher, sources }
      for (const r of results) {
        if (r.status !== 'fulfilled') continue;
        try {
          const json = await r.value.json();
          if (json && json.success && Array.isArray(json.applications)) {
            const deviceLabel = json.deviceName || json.deviceId || '';
            json.applications.forEach(a => {
              const name = (a && typeof a === 'object') ? a.name : a;
              if (!name) return;
              const key = String(name).toLowerCase().trim();
              if (!key) return;
              if (!appMap.has(key)) {
                appMap.set(key, {
                  name: String(name).trim(),
                  version: a.version || '',
                  publisher: a.publisher || '',
                  devices: [deviceLabel],
                });
              } else {
                const existing = appMap.get(key);
                if (deviceLabel && !existing.devices.includes(deviceLabel)) {
                  existing.devices.push(deviceLabel);
                }
              }
            });
          }
        } catch (e) { /* ignore malformed responses */ }
      }
      if (appMap.size === 0) {
        showNotification('No installed applications were found on the selected devices. Ensure agents have reported at least once.', 'info');
      } else {
        // Already-blocked apps are pre-selected so users know what's already blocked
        const alreadyBlocked = new Set((examConfig.settings.blockApplications || []).map(a => a.toLowerCase().trim()));
        const appList = Array.from(appMap.values()).sort((a, b) => a.name.localeCompare(b.name));
        // Pre-select apps that are already in the blocked list
        const preSelected = new Set(appList.filter(a => alreadyBlocked.has(a.name.toLowerCase())).map(a => a.name.toLowerCase()));
        setAppPickerDialog({ open: true, apps: appList, selected: preSelected, search: '' });
      }
    } catch (err) {
      showNotification('Failed to load applications from devices', 'error');
    } finally {
      setActionLoading(false);
    }
  };

  // App picker helpers
  const appPickerToggle = (appNameLower) => {
    setAppPickerDialog(prev => {
      const next = new Set(prev.selected);
      if (next.has(appNameLower)) next.delete(appNameLower); else next.add(appNameLower);
      return { ...prev, selected: next };
    });
  };
  const appPickerSelectAll = (filtered) => {
    setAppPickerDialog(prev => {
      const next = new Set(prev.selected);
      for (const a of filtered) next.add(a.name.toLowerCase());
      return { ...prev, selected: next };
    });
  };
  const appPickerDeselectAll = (filtered) => {
    setAppPickerDialog(prev => {
      const next = new Set(prev.selected);
      for (const a of filtered) next.delete(a.name.toLowerCase());
      return { ...prev, selected: next };
    });
  };
  const appPickerConfirm = () => {
    const selectedNames = Array.from(appPickerDialog.selected).filter(Boolean);
    if (selectedNames.length > 0) {
      setExamConfig(prev => ({
        ...prev,
        settings: {
          ...prev.settings,
          blockApplications: Array.from(new Set([...(prev.settings.blockApplications || []).map(a => a.toLowerCase().trim()), ...selectedNames])),
        },
      }));
      const newCount = selectedNames.length - (examConfig.settings.blockApplications || []).filter(a => appPickerDialog.selected.has(a.toLowerCase())).length;
      showNotification(`Added ${Math.max(newCount, 0)} app(s) to blocked list`, 'success');
    }
    setAppPickerDialog({ open: false, apps: [], selected: new Set(), search: '' });
  };

  const addBlockedApps = () => {
    const parts = blockedAppInput.split(',').map(p => p.trim()).filter(Boolean);
    if (parts.length === 0) return;
    setExamConfig(prev => ({
      ...prev,
      settings: {
        ...prev.settings,
        blockApplications: Array.from(new Set([...(prev.settings.blockApplications || []), ...parts])),
      },
    }));
    setBlockedAppInput('');
  };

  const removeBlockedApp = (app) => {
    setExamConfig(prev => ({
      ...prev,
      settings: {
        ...prev.settings,
        blockApplications: (prev.settings.blockApplications || []).filter(a => a !== app),
      },
    }));
  };

  // Device selection
  const toggleDevice = (id) => {
    setSelectedDevices(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const selectAllOnline = () => {
    setSelectedDevices(onlineDevices.map(d => d._id));
  };

  const deselectAll = () => {
    setSelectedDevices([]);
  };

  const handleSettingChange = (key) => (e) => {
    setExamConfig(prev => ({
      ...prev,
      settings: { ...prev.settings, [key]: e.target.checked },
    }));
  };

  const settingsOptions = [
    { key: 'blockInternet', label: 'Block Internet', icon: <WifiOffIcon fontSize="small" />, desc: 'Block internet access via firewall — LAN/local network stays connected' },
    { key: 'blockUSB', label: 'Block USB', icon: <UsbIcon fontSize="small" />, desc: 'Block USB storage access and alert on USB insertion' },
    { key: 'blockPrinting', label: 'Block Printing', icon: <PrintIcon fontSize="small" />, desc: 'Disable print functionality' },
    { key: 'disableTaskManager', label: 'Disable Task Manager', icon: <DesktopIcon fontSize="small" />, desc: 'Prevent access to task manager' },
    { key: 'disableAltTab', label: 'Block App Switching', icon: <KeyboardIcon fontSize="small" />, desc: 'Block Alt+Tab / Cmd+Tab' },
    { key: 'preventLogout', label: 'Prevent Logout', icon: <LockIcon fontSize="small" />, desc: 'Stop students from logging out' },
    { key: 'lockScreens', label: 'Lock Screens', icon: <ScreenIcon fontSize="small" />, desc: 'Lock all device screens' },
    { key: 'monitorScreens', label: 'Monitor Screens', icon: <ScreenIcon fontSize="small" />, desc: 'Enable screen capture during exam' },
  ];

  const handleEmergencyRestoreAll = async () => {
    if (!window.confirm('🚨 EMERGENCY RESTORE ALL 🚨\n\nThis will FORCEFULLY remove ALL exam restrictions from ALL devices,\nincluding app blocks, firewall rules, IFEO, UWP, internet access,\nTask Manager, USB, printing, and keyboard shortcuts.\n\nThis works even if the normal Stop failed.\n\nAre you sure?')) return;
    setActionLoading(true);
    try {
      const res = await fetchWithAuth('/api/devices/exam-mode/emergency-restore-all', {
        method: 'POST',
        body: JSON.stringify({ reason: 'Emergency force restore from Exam Mode page', force: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      showNotification(`Emergency restore sent to ${data.total} device(s): ${data.restored} restored, ${data.failed} failed`, data.failed > 0 ? 'warning' : 'success');
      refreshAll();
    } catch (err) {
      showNotification(err.message, 'error');
    } finally {
      setActionLoading(false);
    }
  };

  const formatElapsed = (startTime) => {
    if (!startTime) return '';
    const mins = Math.floor((Date.now() - new Date(startTime).getTime()) / 60000);
    if (mins < 60) return `${mins}m`;
    return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  };

  // ---- Render ----
  if (loading && devices.length === 0) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '50vh' }}>
        <CircularProgress />
      </Box>
    );
  }

  return (
    <Box sx={{ p: { xs: 2, md: 3 }, maxWidth: 1400, mx: 'auto' }}>
      {actionLoading && <LinearProgress sx={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999 }} />}

      {/* Header */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4" fontWeight={700} sx={{ display: 'flex', alignItems: 'center', gap: 1.5, fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>
            <SchoolIcon fontSize="large" color="primary" />
            Exam Mode
            <ContextualHelp tooltip="Learn how to set up and manage exam mode" />
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            Configure and deploy exam restrictions to lab devices
          </Typography>
        </Box>
        <Tooltip title="Refresh">
          <IconButton onClick={refreshAll} disabled={actionLoading} aria-label="Refresh devices">
            <RefreshIcon />
          </IconButton>
        </Tooltip>
      </Box>

      {/* Active Exam Banner */}
      {anyExamActive && (
        <Alert
          severity="warning"
          variant="filled"
          icon={<LockIcon />}
          sx={{ mb: 3, borderRadius: 2 }}
          action={
            <Stack direction="row" spacing={1} flexWrap="wrap">
              <Button color="inherit" size="small" startIcon={<MoreTimeIcon />}
                onClick={() => setExtendDialog({ open: true, minutes: 15 })}>
                Extend
              </Button>
              <Button color="inherit" size="small" variant="outlined" startIcon={<StopIcon />}
                onClick={handleStopExam}>
                Stop
              </Button>
              <Tooltip title="Remove ALL restrictions from ALL devices immediately">
                <Button color="inherit" size="small" variant="outlined" startIcon={<ErrorIcon />}
                  onClick={handleEmergencyRestoreAll}
                  sx={{ borderColor: 'rgba(255,255,255,0.5)', '&:hover': { borderColor: 'white', bgcolor: 'rgba(255,0,0,0.2)' } }}>
                  Emergency
                </Button>
              </Tooltip>
            </Stack>
          }
        >
          <strong>EXAM ACTIVE:</strong> {activeExamName || 'Exam Mode'} &mdash; {devicesInExam.length} device{devicesInExam.length !== 1 ? 's' : ''} locked          {devicesInExam[0]?.examStartTime && (
            <Typography component="span" variant="body2" sx={{ ml: 1, opacity: 0.9 }}>
              ({formatElapsed(devicesInExam[0].examStartTime)} elapsed)
            </Typography>
          )}
        </Alert>
      )}

      {/* Emergency Revoke Panel — always accessible for stuck restrictions */}
      <Paper
        variant="outlined"
        sx={{
          mb: 3, p: 2, borderRadius: 2,
          borderColor: 'error.main', borderWidth: 1, borderStyle: 'dashed',
          bgcolor: 'error.50',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          flexWrap: 'wrap', gap: 1,
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <ErrorIcon color="error" />
          <Box>
            <Typography variant="subtitle2" fontWeight={700} color="error.dark">
              Emergency Revoke
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Force-remove ALL exam restrictions from all devices (use if Stop Exam didn&apos;t fully clean up)
            </Typography>
          </Box>
        </Box>
        <Button
          variant="contained"
          color="error"
          size="small"
          startIcon={<ErrorIcon />}
          onClick={handleEmergencyRestoreAll}
          disabled={actionLoading}
          sx={{ fontWeight: 700, textTransform: 'none', minWidth: { xs: 'auto', sm: 200 } }}
        >
          Emergency Restore All Devices
        </Button>
      </Paper>

      {/* Stats Row */}
      <Grid container spacing={2} sx={{ mb: 3 }}>
        {[
          { label: 'Total Devices', value: devices.length, color: 'primary.main', icon: <ComputerIcon /> },
          { label: 'Online', value: onlineDevices.length, color: 'success.main', icon: <CheckCircleIcon color="success" /> },
          { label: 'In Exam Mode', value: examStatus?.stats?.devicesInExamMode ?? devicesInExam.length, color: 'warning.main', icon: <LockIcon color="warning" /> },
          { label: 'Selected', value: `${selectedOnlineCount}/${onlineDevices.length}`, color: 'info.main', icon: <SelectAllIcon color="info" /> },
        ].map((stat) => (
          <Grid item xs={6} md={3} key={stat.label}>
            <Card variant="outlined" sx={{ borderLeft: 4, borderColor: stat.color }}>
              <CardContent sx={{ py: 1.5, px: 2, '&:last-child': { pb: 1.5 } }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  {stat.icon}
                  <Box>
                    <Typography variant="caption" color="text.secondary">{stat.label}</Typography>
                    <Typography variant="h5" fontWeight={700}>{stat.value}</Typography>
                  </Box>
                </Box>
              </CardContent>
            </Card>
          </Grid>
        ))}
      </Grid>

      <Grid container spacing={3}>
        {/* LEFT: Exam Configuration */}
        <Grid item xs={12} md={7}>
          <Paper sx={{ p: 3, borderRadius: 2 }}>
            <Typography variant="h6" fontWeight={600} gutterBottom>
              {anyExamActive ? 'Active Exam Configuration' : 'New Exam Setup'}
            </Typography>
            <Divider sx={{ mb: 2 }} />

            {/* Basic Info */}
            <Grid container spacing={2}>
              <Grid item xs={12} sm={6}>
                <TextField
                  fullWidth size="small"
                  label="Exam Name *"
                  placeholder="e.g. Final Exam - CS 101"
                  value={examConfig.examName}
                  onChange={e => setExamConfig(prev => ({ ...prev, examName: e.target.value }))}
                  disabled={anyExamActive}
                  error={!examConfig.examName.trim() && !anyExamActive}
                  helperText={!examConfig.examName.trim() && !anyExamActive ? 'Required' : ''}
                />
              </Grid>
              <Grid item xs={12} sm={6}>
                <TextField
                  fullWidth size="small"
                  label="Duration (minutes)"
                  type="number"
                  value={examConfig.settings.examDuration}
                  onChange={e => setExamConfig(prev => ({
                    ...prev,
                    settings: { ...prev.settings, examDuration: Math.max(0, parseInt(e.target.value) || 0) },
                  }))}
                  disabled={anyExamActive}
                  InputProps={{
                    startAdornment: <InputAdornment position="start"><TimerIcon fontSize="small" /></InputAdornment>,
                  }}
                  helperText={examConfig.settings.examDuration === 0 ? '⚠ No time limit — you must stop manually' : `Auto-stops after ${examConfig.settings.examDuration} min`}
                  color={examConfig.settings.examDuration === 0 ? 'warning' : undefined}
                />
              </Grid>
              <Grid item xs={12} sm={6}>
                <TextField
                  fullWidth size="small"
                  label="Instructor"
                  placeholder="Your name"
                  value={examConfig.instructor}
                  onChange={e => setExamConfig(prev => ({ ...prev, instructor: e.target.value }))}
                  disabled={anyExamActive}
                />
              </Grid>
              <Grid item xs={12} sm={6}>
                <TextField
                  fullWidth size="small"
                  label="Course / Subject"
                  placeholder="Course name or code"
                  value={examConfig.course}
                  onChange={e => setExamConfig(prev => ({ ...prev, course: e.target.value }))}
                  disabled={anyExamActive}
                />
              </Grid>
            </Grid>

            {/* Security Settings */}
            <Box sx={{ mt: 3 }}>
              <Button
                size="small"
                onClick={() => setShowSettings(!showSettings)}
                endIcon={showSettings ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                sx={{ mb: 1, textTransform: 'none' }}
              >
                Security Restrictions ({Object.entries(examConfig.settings).filter(([k, v]) => v === true).length} active)
              </Button>

              <Collapse in={showSettings}>
                <Paper variant="outlined" sx={{ p: 2, borderRadius: 2 }}>
                  <Grid container spacing={0.5}>
                    {settingsOptions.map(opt => (
                      <Grid item xs={12} sm={6} key={opt.key}>
                        <Tooltip title={opt.desc} placement="top" arrow>
                          <FormControlLabel
                            control={
                              <Switch
                                checked={!!examConfig.settings[opt.key]}
                                onChange={handleSettingChange(opt.key)}
                                disabled={anyExamActive}
                                size="small"
                                color="warning"
                              />
                            }
                            label={
                              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                                {opt.icon}
                                <Typography variant="body2">{opt.label}</Typography>
                              </Box>
                            }
                          />
                        </Tooltip>
                      </Grid>
                    ))}
                  </Grid>

                  {/* Blocked Applications */}
                  <Divider sx={{ my: 2 }} />
                  <Typography variant="subtitle2" gutterBottom>
                    Blocked Applications
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
                    These apps will be forcefully closed and blocked during the exam
                  </Typography>
                  
                  {/* Quick preset buttons */}
                  <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', mb: 1.5 }}>
                    <Typography variant="caption" color="text.secondary" sx={{ width: '100%', mb: 0.5 }}>
                      Quick add presets:
                    </Typography>
                    {Object.keys(APP_PRESETS).map((preset) => (
                      <Chip
                        key={preset}
                        label={`+ ${preset}`}
                        size="small"
                        variant="outlined"
                        color="primary"
                        onClick={() => addPresetApps(preset)}
                        disabled={anyExamActive}
                        sx={{ cursor: 'pointer' }}
                      />
                    ))}
                    <Chip
                      label="+ Block All"
                      size="small"
                      color="error"
                      variant="outlined"
                      onClick={addAllPresets}
                      disabled={anyExamActive}
                      sx={{ cursor: 'pointer', fontWeight: 'bold' }}
                    />
                    <Chip
                      label="+ Load Apps"
                      size="small"
                      color="secondary"
                      variant="outlined"
                      onClick={loadAppsFromDevices}
                      disabled={anyExamActive || selectedOnlineCount === 0}
                      sx={{ cursor: 'pointer', fontWeight: '600' }}
                    />
                    {(examConfig.settings.blockApplications || []).length > 0 && (
                      <Chip
                        label="Clear All"
                        size="small"
                        variant="outlined"
                        onClick={clearAllBlockedApps}
                        disabled={anyExamActive}
                        sx={{ cursor: 'pointer' }}
                      />
                    )}
                  </Box>
                  <Box sx={{ display: 'flex', gap: 1, mb: 1 }}>
                    <TextField
                      size="small" fullWidth
                      placeholder="chrome, discord, telegram (comma-separated)"
                      value={blockedAppInput}
                      onChange={e => setBlockedAppInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') { e.preventDefault(); addBlockedApps(); }
                      }}
                      disabled={anyExamActive}
                    />
                    <Button size="small" variant="outlined" onClick={addBlockedApps} disabled={anyExamActive || !blockedAppInput.trim()}>
                      <AddIcon fontSize="small" />
                    </Button>
                  </Box>
                  <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', minHeight: 28 }}>
                    {(examConfig.settings.blockApplications || []).map((app, i) => (
                      <Chip
                        key={i} label={app} size="small" variant="outlined" color="error"
                        onDelete={anyExamActive ? undefined : () => removeBlockedApp(app)}
                      />
                    ))}
                    {(!examConfig.settings.blockApplications || examConfig.settings.blockApplications.length === 0) && (
                      <Typography variant="caption" color="text.secondary" sx={{ fontStyle: 'italic' }}>
                        No apps blocked &mdash; only system-level restrictions will apply
                      </Typography>
                    )}
                  </Box>
                </Paper>
              </Collapse>
            </Box>

            {/* Action Buttons */}
            <Box sx={{ mt: 3, display: 'flex', gap: 2 }}>
              {!anyExamActive ? (
                <Button
                  variant="contained" color="warning" size="large" fullWidth
                  startIcon={actionLoading ? <CircularProgress size={20} color="inherit" /> : <LockIcon />}
                  onClick={handleStartExam}
                  disabled={actionLoading || !examConfig.examName.trim() || selectedOnlineCount === 0}
                  sx={{ py: 1.5, fontWeight: 600, fontSize: '1rem' }}
                >
                  {selectedOnlineCount > 0
                    ? `Start Exam on ${selectedOnlineCount} Device${selectedOnlineCount !== 1 ? 's' : ''}`
                    : 'Select Devices to Start'}
                </Button>
              ) : (
                <>
                  <Button
                    variant="contained" color="success" size="large" fullWidth
                    startIcon={actionLoading ? <CircularProgress size={20} color="inherit" /> : <LockOpenIcon />}
                    onClick={handleStopExam}
                    disabled={actionLoading}
                    sx={{ py: 1.5, fontWeight: 600, fontSize: '1rem' }}
                  >
                    Stop Exam ({devicesInExam.length} Device{devicesInExam.length !== 1 ? 's' : ''})
                  </Button>
                  <Tooltip title="Add more time to the running exam">
                    <Button variant="outlined" color="info" size="large"
                      onClick={() => setExtendDialog({ open: true, minutes: 15 })}
                      disabled={actionLoading}>
                      <MoreTimeIcon />
                    </Button>
                  </Tooltip>
                </>
              )}
            </Box>

            {!anyExamActive && selectedOnlineCount === 0 && onlineDevices.length > 0 && (
              <Alert severity="info" sx={{ mt: 2 }} icon={<InfoIcon />}>
                Select at least one online device from the panel on the right to start an exam.
              </Alert>
            )}
          </Paper>

          {/* Active Exam Devices Panel */}
          {anyExamActive && devicesInExam.length > 0 && (
            <Paper sx={{ p: 3, mt: 3, borderRadius: 2, border: '2px solid', borderColor: 'warning.main' }}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                <Typography variant="h6" fontWeight={600} color="warning.main">
                  <LockIcon sx={{ verticalAlign: 'middle', mr: 1 }} />
                  Devices in Exam Mode ({devicesInExam.length})
                </Typography>
                {devicesInExam[0]?.examStartTime && (
                  <Chip icon={<AccessTimeIcon />} size="small" color="warning" variant="outlined"
                    label={`Elapsed: ${formatElapsed(devicesInExam[0].examStartTime)}`} />
                )}
              </Box>
              <Divider sx={{ mb: 2 }} />
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                {devicesInExam.map((device, i) => (
                  <Tooltip
                    key={device.deviceId || device._id || i}
                    title={
                      <Box>
                        <Typography variant="caption">
                          {device.isOnline ? 'Online' : 'Offline'}
                          <br />
                          Exam: {device.examName || activeExamName || 'N/A'}
                          {device.examDuration != null && <><br />Elapsed: {device.examDuration}m{device.configuredDuration > 0 ? ` / ${device.configuredDuration}m` : ''}</>}
                          {device.timerExpired && <><br /><strong style={{ color: '#ff6b6b' }}>Timer Expired — still active</strong></>}
                        </Typography>
                        <br />
                        <Typography
                          variant="caption"
                          sx={{ cursor: 'pointer', textDecoration: 'underline', color: 'error.light' }}
                          onClick={() => handleEmergencyOverride(device.deviceId || device._id, device.deviceName || device.name || `Device ${i + 1}`)}
                        >
                          Emergency Override
                        </Typography>
                      </Box>
                    }
                  >
                    <Chip
                      icon={device.isOnline ? <CheckCircleIcon /> : <ErrorIcon />}
                      label={device.deviceName || device.name || device.hostname || `Device ${i + 1}`}
                      color={device.isOnline ? 'warning' : 'default'}
                      variant={device.isOnline ? 'filled' : 'outlined'}
                      size="small"
                      sx={{ cursor: 'pointer' }}
                    />
                  </Tooltip>
                ))}
              </Box>
            </Paper>
          )}
        </Grid>

        {/* RIGHT: Device Selection */}
        <Grid item xs={12} md={5}>
          <Paper sx={{ p: 2, borderRadius: 2, maxHeight: 'calc(100vh - 200px)', overflow: 'auto', position: 'sticky', top: 16 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
              <Typography variant="h6" fontWeight={600}>
                <Badge badgeContent={selectedOnlineCount} color="primary" sx={{ mr: 2 }}>
                  <ComputerIcon />
                </Badge>
                Devices
              </Typography>
              <Stack direction="row" spacing={0.5}>
                <Tooltip title="Select all online">
                  <IconButton size="small" onClick={selectAllOnline} aria-label="Select all online">
                    <SelectAllIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Deselect all">
                  <IconButton size="small" onClick={deselectAll} aria-label="Deselect all">
                    <DeselectIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Tooltip title="Refresh devices">
                  <IconButton size="small" onClick={refreshAll} aria-label="Refresh devices">
                    <RefreshIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Stack>
            </Box>
            <Divider sx={{ mb: 1 }} />

            {devices.length === 0 ? (
              <Box sx={{ textAlign: 'center', py: 4 }}>
                <ComputerIcon sx={{ fontSize: 48, color: 'text.disabled' }} />
                <Typography color="text.secondary" sx={{ mt: 1 }}>No devices registered</Typography>
              </Box>
            ) : (
              <>
                {/* Online devices */}
                <Typography variant="overline" color="success.main" sx={{ fontWeight: 600 }}>
                  Online ({onlineDevices.length})
                </Typography>
                <List dense disablePadding>
                  {onlineDevices.map(device => {
                    const selected = selectedDevices.includes(device._id);
                    return (
                      <ListItem
                        key={device._id}
                        dense button
                        onClick={() => toggleDevice(device._id)}
                        sx={{
                          bgcolor: selected ? 'action.selected' : 'transparent',
                          borderRadius: 1, mb: 0.5, py: 0.25,
                          '&:hover': { bgcolor: selected ? 'action.selected' : 'action.hover' },
                        }}
                      >
                        <ListItemIcon sx={{ minWidth: 36 }}>
                          <Checkbox checked={selected} size="small" disableRipple tabIndex={-1} />
                        </ListItemIcon>
                        <ListItemText
                          primary={
                            <Typography variant="body2" noWrap>
                              {device.hostname || device.name || device.deviceId || 'Unknown'}
                            </Typography>
                          }
                          secondary={device.ip || device.ipAddress || ''}
                        />
                        {device.examMode && (
                          <Chip label="Exam" size="small" color="warning" icon={<LockIcon />} sx={{ height: 22 }} />
                        )}
                      </ListItem>
                    );
                  })}
                </List>

                {/* Offline devices */}
                {offlineDevices.length > 0 && (
                  <>
                    <Typography variant="overline" color="text.disabled" sx={{ mt: 1, display: 'block', fontWeight: 600 }}>
                      Offline ({offlineDevices.length})
                    </Typography>
                    <List dense disablePadding>
                      {offlineDevices.slice(0, 10).map(device => (
                        <ListItem key={device._id} dense sx={{ opacity: 0.5, py: 0.25 }}>
                          <ListItemIcon sx={{ minWidth: 36 }}>
                            <Checkbox size="small" disabled />
                          </ListItemIcon>
                          <ListItemText
                            primary={
                              <Typography variant="body2" noWrap>
                                {device.hostname || device.name || 'Unknown'}
                              </Typography>
                            }
                            secondary={device.ip || device.ipAddress || ''}
                          />
                          {device.examMode && (
                            <Chip label="Exam" size="small" variant="outlined" color="warning" sx={{ height: 22 }} />
                          )}
                        </ListItem>
                      ))}
                      {offlineDevices.length > 10 && (
                        <Typography variant="caption" color="text.secondary" sx={{ pl: 2 }}>
                          +{offlineDevices.length - 10} more offline
                        </Typography>
                      )}
                    </List>
                  </>
                )}
              </>
            )}
          </Paper>
        </Grid>
      </Grid>

      {/* Confirmation Dialog */}
      <Dialog open={confirmDialog.open} onClose={() => setConfirmDialog({ open: false, action: null })} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, pb: 1 }}>
          <WarningIcon color="warning" />
          {confirmDialog.action === 'enable' ? 'Start Exam Mode' : 'Stop Exam Mode'}
        </DialogTitle>
        <DialogContent>
          {confirmDialog.action === 'enable' ? (
            <Box>
              <Alert severity="warning" sx={{ mb: 2 }}>
                This will apply exam restrictions to <strong>{selectedOnlineCount} online device{selectedOnlineCount !== 1 ? 's' : ''}</strong>.
                Restrictions are applied silently — no popup is shown to students.
                Students can continue working on their tasks but blocked features (internet, USB, apps) will be restricted.
              </Alert>
              <Typography variant="subtitle2" gutterBottom>Exam: {examConfig.examName}</Typography>
              {examConfig.settings.examDuration > 0 && (
                <Typography variant="body2" color="text.secondary" gutterBottom>
                  Timer: {examConfig.settings.examDuration} minutes — exam will auto-stop when time expires
                </Typography>
              )}
              {examConfig.settings.examDuration === 0 && (
                <Alert severity="info" variant="outlined" sx={{ mt: 1, mb: 1 }}>
                  <strong>No time limit</strong> &mdash; you must stop the exam manually. The exam will run indefinitely until stopped.
                </Alert>
              )}
              <Typography variant="subtitle2" sx={{ mt: 1.5, mb: 0.5 }}>Active Restrictions:</Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                {Object.entries(examConfig.settings)
                  .filter(([, v]) => v === true)
                  .map(([key]) => {
                    const opt = settingsOptions.find(o => o.key === key);
                    return opt ? (
                      <Chip key={key} icon={<BlockIcon />} label={opt.label} size="small" color="error" variant="outlined" />
                    ) : null;
                  })
                }
                {(examConfig.settings.blockApplications || []).length > 0 && (
                  <Chip icon={<BlockIcon />} label={`${examConfig.settings.blockApplications.length} blocked apps`} size="small" color="error" variant="outlined" />
                )}
              </Box>
            </Box>
          ) : (
            <Alert severity="success" sx={{ mb: 1 }}>
              This will <strong>remove all exam restrictions</strong> from {devicesInExam.length} device{devicesInExam.length !== 1 ? 's' : ''}.
              Students will regain access to all blocked features immediately.
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setConfirmDialog({ open: false, action: null })}>Cancel</Button>
          <Button
            variant="contained"
            color={confirmDialog.action === 'enable' ? 'warning' : 'success'}
            onClick={confirmAction}
            startIcon={confirmDialog.action === 'enable' ? <LockIcon /> : <LockOpenIcon />}
          >
            {confirmDialog.action === 'enable' ? 'Start Exam' : 'Stop Exam'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Extend Time Dialog */}
      <Dialog open={extendDialog.open} onClose={() => setExtendDialog(prev => ({ ...prev, open: false }))} maxWidth="xs" fullWidth>
        <DialogTitle>Extend Exam Time</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Add additional minutes to the running exam for all devices currently in exam mode.
          </Typography>
          <TextField
            fullWidth autoFocus type="number" size="small"
            label="Additional Minutes"
            value={extendDialog.minutes}
            onChange={e => setExtendDialog(prev => ({ ...prev, minutes: parseInt(e.target.value) || 0 }))}
            inputProps={{ min: 1, max: 240 }}
            InputProps={{
              startAdornment: <InputAdornment position="start"><MoreTimeIcon fontSize="small" /></InputAdornment>,
            }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setExtendDialog(prev => ({ ...prev, open: false }))}>Cancel</Button>
          <Button variant="contained" color="info" onClick={handleExtendTime}
            disabled={!extendDialog.minutes || extendDialog.minutes <= 0}>
            Extend by {extendDialog.minutes || 0}m
          </Button>
        </DialogActions>
      </Dialog>

      {/* App Picker Dialog — shown when "Load Apps" is clicked */}
      <Dialog
        open={appPickerDialog.open}
        onClose={() => setAppPickerDialog(prev => ({ ...prev, open: false }))}
        maxWidth="sm" fullWidth
        PaperProps={{ sx: { maxHeight: '80vh' } }}
      >
        <DialogTitle sx={{ pb: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography variant="h6">Select Apps to Block</Typography>
            <Chip
              label={`${appPickerDialog.selected.size} selected`}
              size="small" color="error" variant="outlined"
            />
          </Box>
          <Typography variant="caption" color="text.secondary">
            Choose which installed applications should be blocked during the exam
          </Typography>
          <TextField
            size="small" fullWidth placeholder="Search apps..."
            value={appPickerDialog.search}
            onChange={e => setAppPickerDialog(prev => ({ ...prev, search: e.target.value }))}
            sx={{ mt: 1 }}
            InputProps={{
              startAdornment: <InputAdornment position="start"><RefreshIcon fontSize="small" /></InputAdornment>,
            }}
          />
          {(() => {
            const searchLower = appPickerDialog.search.toLowerCase();
            const filtered = appPickerDialog.apps.filter(a =>
              !searchLower || a.name.toLowerCase().includes(searchLower) || (a.publisher || '').toLowerCase().includes(searchLower)
            );
            return (
              <Box sx={{ display: 'flex', gap: 1, mt: 1 }}>
                <Button size="small" startIcon={<SelectAllIcon />} onClick={() => appPickerSelectAll(filtered)}>
                  Select All{searchLower ? ' Visible' : ''}
                </Button>
                <Button size="small" startIcon={<DeselectIcon />} onClick={() => appPickerDeselectAll(filtered)}>
                  Deselect All{searchLower ? ' Visible' : ''}
                </Button>
              </Box>
            );
          })()}
        </DialogTitle>
        <DialogContent dividers sx={{ p: 0 }}>
          <List dense disablePadding>
            {appPickerDialog.apps
              .filter(a => {
                const s = appPickerDialog.search.toLowerCase();
                return !s || a.name.toLowerCase().includes(s) || (a.publisher || '').toLowerCase().includes(s);
              })
              .map((app, i) => {
                const key = app.name.toLowerCase();
                const checked = appPickerDialog.selected.has(key);
                const alreadyBlocked = (examConfig.settings.blockApplications || []).some(b => b.toLowerCase() === key);
                return (
                  <ListItem
                    key={i} dense button
                    onClick={() => appPickerToggle(key)}
                    sx={{
                      py: 0.25,
                      bgcolor: checked ? 'action.selected' : 'transparent',
                      '&:hover': { bgcolor: checked ? 'action.selected' : 'action.hover' },
                    }}
                  >
                    <ListItemIcon sx={{ minWidth: 36 }}>
                      <Checkbox checked={checked} size="small" disableRipple tabIndex={-1} />
                    </ListItemIcon>
                    <ListItemText
                      primary={
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <Typography variant="body2" noWrap>{app.name}</Typography>
                          {alreadyBlocked && (
                            <Chip label="already blocked" size="small" variant="outlined" color="warning" sx={{ height: 18, fontSize: '0.65rem' }} />
                          )}
                        </Box>
                      }
                      secondary={[app.publisher, app.version].filter(Boolean).join(' • ') || (app.devices?.length > 1 ? `Found on ${app.devices.length} devices` : undefined)}
                    />
                  </ListItem>
                );
              })
            }
            {appPickerDialog.apps.length === 0 && (
              <Box sx={{ textAlign: 'center', py: 4 }}>
                <Typography color="text.secondary">No applications found</Typography>
              </Box>
            )}
          </List>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setAppPickerDialog(prev => ({ ...prev, open: false }))}>Cancel</Button>
          <Button
            variant="contained" color="error"
            onClick={appPickerConfirm}
            disabled={appPickerDialog.selected.size === 0}
            startIcon={<BlockIcon />}
          >
            Block {appPickerDialog.selected.size} App{appPickerDialog.selected.size !== 1 ? 's' : ''}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Snackbar */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={6000}
        onClose={() => setSnackbar(prev => ({ ...prev, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={() => setSnackbar(prev => ({ ...prev, open: false }))}
          severity={snackbar.severity}
          variant="filled"
          sx={{ width: '100%' }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default ExamModePage;
