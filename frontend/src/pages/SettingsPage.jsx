import React, { useState, useEffect } from 'react';
import {
  Box,
  Typography,
  Grid,
  Switch,
  FormControlLabel,
  TextField,
  Button,
  Slider,
  Select,
  MenuItem,
  FormControl,
  InputLabel,
  Alert,
  Snackbar,
  CircularProgress,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  Chip,
  IconButton,
  Tooltip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions
} from '@mui/material';
import {
  Settings as SettingsIcon,
  ExpandMore as ExpandMoreIcon,
  Save as SaveIcon,
  Refresh as RefreshIcon,
  Security as SecurityIcon,
  Notifications as NotificationsIcon,
  NetworkCheck as NetworkIcon,
  Storage as StorageIcon,
  Code as CodeIcon,
  Delete as DeleteIcon,
  Warning as WarningIcon,
  Help as HelpIcon,
  Info as InfoIcon,
  Visibility as VisibilityIcon,
  VisibilityOff as VisibilityOffIcon,
  Lock as LockIcon,
  Email as EmailIcon,
  Speed as SpeedIcon,
  Backup as BackupIcon,
  Restore as RestoreIcon
} from '@mui/icons-material';
import { fetchWithAuth } from '../utils/fetchWithAuth';

const SettingsPage = () => {
  const [settings, setSettings] = useState({
    // System Settings
    system: {
      autoRefresh: true,
      refreshInterval: 5,
      maxDevices: 100,
      logRetentionDays: 30,
      backupEnabled: true,
      backupInterval: 24
    },
    // Security Settings
    security: {
      requireAuth: true,
      sessionTimeout: 30,
      maxLoginAttempts: 3,
      passwordPolicy: 'strong',
      twoFactorAuth: false,
      ipWhitelist: [],
      examModeDefaults: {
        blockInternet: true,
        blockUSB: true,
        blockPrinting: true,
        disableTaskManager: true,
        disableAltTab: true,
        preventScreenshots: true,
        disableRightClick: true,
        preventLogout: true
      }
    },
    // Notification Settings
    notifications: {
      emailNotifications: false,
      emailAddress: '',
      deviceOffline: true,
      highCPU: true,
      highMemory: true,
      examModeToggle: true,
      bulkCommands: true,
      errorAlerts: true,
      cpuThreshold: 80,
      memoryThreshold: 80
    },
    // Network Settings
    network: {
      port: 4000,
      host: '0.0.0.0',
      corsEnabled: true,
      rateLimit: 100,
      timeout: 30,
      sslEnabled: false,
      sslCertPath: '',
      sslKeyPath: ''
    },
    // Agent Settings
    agent: {
      defaultBackendUrl: 'http://127.0.0.1:4000/api',
      reportInterval: 30,
      commandPollInterval: 5,
      retryAttempts: 3,
      retryDelay: 2,
      logLevel: 'INFO',
      autoStart: true,
      updateCheck: true
    },
    // UI Settings
    ui: {
      theme: 'auto',
      language: 'en',
      timezone: 'UTC',
      dateFormat: 'MM/DD/YYYY',
      timeFormat: '12h',
      showNotifications: true,
      compactMode: false,
      animations: true
    },
    // AI & Question Generation Settings
    ai: {
      enabled: false,
      provider: 'gemini',
      geminiApiKey: '',
      geminiModel: 'gemini-2.0-flash',
      defaultQuestionCount: 5,
      defaultDifficulty: 'medium',
      temperature: 0.7,
      hasKey: false
    }
  });

  const [originalSettings, setOriginalSettings] = useState(null);
  const [hasChanges, setHasChanges] = useState(false);
  const [showAdvancedSecurity, setShowAdvancedSecurity] = useState(false);
  const [packetCaptureSendRaw, setPacketCaptureSendRaw] = useState(false);
  const [packetCaptureAllowed, setPacketCaptureAllowed] = useState(false);
  const [domainHmacKeyInput, setDomainHmacKeyInput] = useState('');

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' });
  const [showResetDialog, setShowResetDialog] = useState(false);
  const [showBackupDialog, setShowBackupDialog] = useState(false);
  const [showClearDialog, setShowClearDialog] = useState(false);
  const [backupData, setBackupData] = useState(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [aiTestResult, setAiTestResult] = useState(null);
  const [aiTesting, setAiTesting] = useState(false);
  const [healthWarnings, setHealthWarnings] = useState([]);
  const [warningsDismissed, setWarningsDismissed] = useState(
    () => JSON.parse(localStorage.getItem('labmonitor_warnings_dismissed') || '[]')
  );
  const ipInputRef = React.useRef(null);

  // Fetch health status for config warnings
  useEffect(() => {
    fetchWithAuth('/api/health').then(r => r.ok ? r.json() : null).then(data => {
      if (!data) return;
      const warnings = [];
      if (data.configStatus?.email === false) {
        warnings.push({ id: 'email', severity: 'warning', message: '⚠️ Email not configured — Password resets and notifications are disabled. Set SMTP_HOST, SMTP_USER, SMTP_PASSWORD in your .env file.' });
      }
      if (data.services?.redis?.status === 'not_configured' && data.connectedDevices > 50) {
        warnings.push({ id: 'redis', severity: 'info', message: '⚠️ Redis not configured — Recommended for 50+ devices. Set REDIS_URL in your .env file for multi-instance support.' });
      }
      setHealthWarnings(warnings);
    }).catch(() => {});
  }, []);

  // Load settings from backend
  useEffect(() => {
    loadSettings();
  }, []);

  const loadSettings = async () => {
    setLoading(true);
    try {
      const response = await fetchWithAuth('/api/settings');
      if (response.ok) {
        const data = await response.json();
        // populate packet capture UI fields from settings.agent if present
        try {
          setPacketCaptureSendRaw(!!(data.agent && (data.agent.SEND_RAW_DOMAINS || data.agent.sendRawDomains)));
          setPacketCaptureAllowed(!!(data.agent && (data.agent.ALLOW_PACKET_CAPTURE || data.agent.allowPacketCapture)));
        } catch (e) { console.debug('Failed to read packet capture flags from settings', e); }
        setSettings(prev => {
          const merged = { ...prev, ...data };
          setOriginalSettings(JSON.parse(JSON.stringify(merged)));
          return merged;
        });
      }
      // Also fetch AI settings (masked key)
      try {
        const aiRes = await fetchWithAuth('/api/settings/ai');
        if (aiRes.ok) {
          const aiData = await aiRes.json();
          setSettings(prev => ({ ...prev, ai: { ...prev.ai, ...aiData } }));
        }
      } catch (_) {}
    } catch (error) {
      console.error('Failed to load settings:', error);
      setSnackbar({ open: true, message: 'Failed to load settings', severity: 'error' });
    } finally {
      setLoading(false);
    }
  };

  const saveAiSettings = async () => {
    try {
      const res = await fetchWithAuth('/api/settings/ai', {
        method: 'PUT',
        body: JSON.stringify(settings.ai),
      });
      if (!res.ok) throw new Error('Failed to save');
      const data = await res.json();
      if (data.ai) setSettings(prev => ({ ...prev, ai: { ...prev.ai, ...data.ai } }));
      setSnackbar({ open: true, message: 'AI settings saved successfully', severity: 'success' });
    } catch {
      setSnackbar({ open: true, message: 'Failed to save AI settings', severity: 'error' });
    }
  };

  const testAiKey = async () => {
    setAiTesting(true);
    setAiTestResult(null);
    try {
      // Save first, then test
      await saveAiSettings();
      const res = await fetchWithAuth('/api/settings/ai/test', { method: 'POST' });
      const data = await res.json();
      setAiTestResult(data);
    } catch (err) {
      setAiTestResult({ ok: false, message: 'Test failed: ' + err.message });
    } finally {
      setAiTesting(false);
    }
  };

  const savePacketCapturePolicy = async () => {
    try {
      const res = await fetchWithAuth('/api/settings/packet-capture', {
        method: 'POST', body: JSON.stringify({ sendRawDomains: !!packetCaptureSendRaw, allowPacketCapture: !!packetCaptureAllowed })
      });
      if (!res.ok) throw new Error('Failed');
      setSnackbar({ open: true, message: 'Packet capture policy updated', severity: 'success' });
      await loadSettings();
    } catch {
      setSnackbar({ open: true, message: 'Failed to update packet capture policy', severity: 'error' });
    }
  };

  const setDomainHmacKey = async () => {
    try {
      if (!domainHmacKeyInput || domainHmacKeyInput.length < 16) {
        setSnackbar({ open: true, message: 'Key must be at least 16 characters', severity: 'error' });
        return;
      }
      const res = await fetchWithAuth('/api/settings/domain-hmac-key', { method: 'POST', body: JSON.stringify({ domainHmacKey: domainHmacKeyInput }) });
      if (!res.ok) throw new Error('Failed to set key');
      setSnackbar({ open: true, message: 'Domain HMAC key set (fingerprint stored)', severity: 'success' });
      setDomainHmacKeyInput('');
      await loadSettings();
    } catch {
      setSnackbar({ open: true, message: 'Failed to set HMAC key', severity: 'error' });
    }
  };

  const saveSettings = async () => {
    setSaving(true);
    try {
      const response = await fetchWithAuth('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(settings)
      });
      
      if (response.ok) {
        setSnackbar({ open: true, message: 'Settings saved successfully!', severity: 'success' });
        // persist current settings as original and notify other parts of the app
        setOriginalSettings(JSON.parse(JSON.stringify(settings)));
        try {
          window.dispatchEvent(new CustomEvent('labmonitor:settings-updated', { detail: settings }));
        } catch (e) {
          console.debug('CustomEvent dispatch failed for settings update', e);
        }
      } else {
        throw new Error('Failed to save settings');
      }
    } catch (error) {
      console.error('Failed to save settings:', error);
      setSnackbar({ open: true, message: 'Failed to save settings', severity: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const resetSettings = async () => {
    try {
      const response = await fetchWithAuth('/api/settings/reset', { method: 'POST' });
      if (response.ok) {
        await loadSettings();
        setSnackbar({ open: true, message: 'Settings reset to defaults', severity: 'success' });
      }
    } catch {
      setSnackbar({ open: true, message: 'Failed to reset settings', severity: 'error' });
    }
    setShowResetDialog(false);
  };

  const exportBackup = async () => {
    try {
      const response = await fetchWithAuth('/api/settings/backup');
      if (response.ok) {
        const data = await response.json();
        setBackupData(data);
        setShowBackupDialog(true);
      }
    } catch {
      setSnackbar({ open: true, message: 'Failed to export backup', severity: 'error' });
    }
  };

  const downloadBackup = () => {
    if (backupData) {
      const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `labmonitor_settings_${new Date().toISOString().split('T')[0]}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setShowBackupDialog(false);
    }
  };

  const importSettings = async (file) => {
    try {
      const text = await file.text();
      const importedData = JSON.parse(text);
      
      if (!importedData.settings) {
        throw new Error('Invalid settings file format');
      }
      
      const response = await fetchWithAuth('/api/settings/restore', {
        method: 'POST',
        body: JSON.stringify(importedData)
      });
      
      if (response.ok) {
        await loadSettings();
        setSnackbar({ open: true, message: 'Settings imported successfully!', severity: 'success' });
      } else {
        throw new Error('Failed to import settings');
      }
    } catch (error) {
      console.error('Import error:', error);
      setSnackbar({ open: true, message: `Import failed: ${error.message}`, severity: 'error' });
    }
  };

  const handleFileUpload = (event) => {
    const file = event.target.files[0];
    if (file) {
      importSettings(file);
    }
    event.target.value = ''; // Reset input
  };

  const updateSetting = (section, key, value) => {
    setSettings(prev => ({
      ...prev,
      [section]: {
        ...prev[section],
        [key]: value
      }
    }));
  };

  const updateNestedSetting = (section, subsection, key, value) => {
    setSettings(prev => ({
      ...prev,
      [section]: {
        ...prev[section],
        [subsection]: {
          ...prev[section][subsection],
          [key]: value
        }
      }
    }));
  };

  // Check if settings have changed
  useEffect(() => {
    if (originalSettings) {
      const changed = JSON.stringify(settings) !== JSON.stringify(originalSettings);
      setHasChanges(changed);
    }
  }, [settings, originalSettings]);



  if (loading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '60vh' }}>
        <CircularProgress size={60} />
      </Box>
    );
  }

  return (
    <Box sx={{ p: { xs: 1.5, sm: 3 } }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3, flexWrap: 'wrap', gap: 2 }}>
        <Typography variant="h4" sx={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 2, fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>
          <SettingsIcon sx={{ color: 'primary.main' }} />
          System Settings
        </Typography>
        <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
          {hasChanges && (
            <Chip
              label="Unsaved Changes"
              color="warning"
              variant="outlined"
              icon={<WarningIcon />}
            />
          )}
          <Button
            variant="outlined"
            startIcon={loading ? <CircularProgress size={16} /> : <RefreshIcon />}
            onClick={loadSettings}
            disabled={loading || saving}
          >
            {loading ? 'Loading...' : 'Refresh'}
          </Button>
          <Button
            variant="contained"
            startIcon={saving ? <CircularProgress size={16} /> : <SaveIcon />}
            onClick={saveSettings}
            disabled={saving || !hasChanges}
            color={hasChanges ? 'primary' : 'default'}
          >
            {saving ? 'Saving...' : 'Save Settings'}
          </Button>
        </Box>
      </Box>

      {healthWarnings.filter(w => !warningsDismissed.includes(w.id)).map(w => (
        <Alert
          key={w.id}
          severity={w.severity}
          sx={{ mb: 2 }}
          onClose={() => {
            const next = [...warningsDismissed, w.id];
            setWarningsDismissed(next);
            localStorage.setItem('labmonitor_warnings_dismissed', JSON.stringify(next));
          }}
        >
          {w.message}
        </Alert>
      ))}

      <Grid container spacing={3}>
        {/* System Settings */}
        <Grid xs={12} md={6}>
          <Accordion defaultExpanded>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <StorageIcon sx={{ color: 'primary.main' }} />
                <Typography variant="h6">System Settings</Typography>
              </Box>
            </AccordionSummary>
            <AccordionDetails>
              <Grid container spacing={2}>
                <Grid xs={12}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.system.autoRefresh}
                          onChange={(e) => updateSetting('system', 'autoRefresh', e.target.checked)}
                        />
                      }
                      label="Auto Refresh Dashboard"
                    />
                    <Tooltip title="Automatically refresh the dashboard data at the specified interval">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Grid>
                
                <Grid xs={12}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                    <Typography>Refresh Interval (seconds)</Typography>
                    <Tooltip title="How often the dashboard should refresh data">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                  <Slider
                    value={settings.system.refreshInterval}
                    onChange={(e, value) => updateSetting('system', 'refreshInterval', value)}
                    min={1}
                    max={60}
                    marks={[
                      { value: 1, label: '1s' },
                      { value: 15, label: '15s' },
                      { value: 30, label: '30s' },
                      { value: 60, label: '60s' }
                    ]}
                    valueLabelDisplay="auto"
                    disabled={!settings.system.autoRefresh}
                  />
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Maximum Devices"
                    type="number"
                    value={settings.system.maxDevices}
                    onChange={(e) => updateSetting('system', 'maxDevices', parseInt(e.target.value))}
                    inputProps={{ min: 1, max: 1000 }}
                    helperText="Maximum number of devices to monitor"
                  />
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Log Retention (days)"
                    type="number"
                    value={settings.system.logRetentionDays}
                    onChange={(e) => updateSetting('system', 'logRetentionDays', parseInt(e.target.value))}
                    inputProps={{ min: 1, max: 365 }}
                    helperText="How long to keep activity logs"
                  />
                </Grid>
                
                <Grid xs={12}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.system.backupEnabled}
                          onChange={(e) => updateSetting('system', 'backupEnabled', e.target.checked)}
                        />
                      }
                      label="Enable Automatic Backups"
                    />
                    <Tooltip title="Automatically backup system settings and data">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Grid>
                
                {settings.system.backupEnabled && (
                  <Grid xs={12} sm={6}>
                    <TextField
                      fullWidth
                      label="Backup Interval (hours)"
                      type="number"
                      value={settings.system.backupInterval}
                      onChange={(e) => updateSetting('system', 'backupInterval', parseInt(e.target.value))}
                      inputProps={{ min: 1, max: 168 }}
                      helperText="How often to create backups"
                    />
                  </Grid>
                )}
              </Grid>
            </AccordionDetails>
          </Accordion>
        </Grid>

        {/* Security Settings */}
        <Grid xs={12} md={6}>
          <Accordion defaultExpanded>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <SecurityIcon sx={{ color: 'error.main' }} />
                <Typography variant="h6">Security Settings</Typography>
              </Box>
            </AccordionSummary>
            <AccordionDetails>
              <Grid container spacing={2}>
                <Grid xs={12}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.security.requireAuth}
                          onChange={(e) => updateSetting('security', 'requireAuth', e.target.checked)}
                        />
                      }
                      label="Require Authentication"
                    />
                    <Tooltip title="Require users to log in to access the system">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Session Timeout (minutes)"
                    type="number"
                    value={settings.security.sessionTimeout}
                    onChange={(e) => updateSetting('security', 'sessionTimeout', parseInt(e.target.value))}
                    inputProps={{ min: 5, max: 1440 }}
                    helperText="How long before session expires"
                  />
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Max Login Attempts"
                    type="number"
                    value={settings.security.maxLoginAttempts}
                    onChange={(e) => updateSetting('security', 'maxLoginAttempts', parseInt(e.target.value))}
                    inputProps={{ min: 1, max: 10 }}
                    helperText="Failed attempts before lockout"
                  />
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <FormControl fullWidth>
                    <InputLabel>Password Policy</InputLabel>
                    <Select
                      value={settings.security.passwordPolicy}
                      onChange={(e) => updateSetting('security', 'passwordPolicy', e.target.value)}
                    >
                      <MenuItem value="weak">Weak (6+ chars)</MenuItem>
                      <MenuItem value="medium">Medium (8+ chars, mixed)</MenuItem>
                      <MenuItem value="strong">Strong (10+ chars, symbols)</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.security.twoFactorAuth}
                          onChange={(e) => updateSetting('security', 'twoFactorAuth', e.target.checked)}
                        />
                      }
                      label="Two-Factor Authentication"
                    />
                    <Tooltip title="Require additional verification for login">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Grid>

                {/* IP Whitelist Management */}
                <Grid xs={12}>
                  <Typography variant="h6" sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 1 }}>
                    <LockIcon fontSize="small" />
                    IP Whitelist
                    <Tooltip title="Allow access only from specific IP addresses">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Typography>
                  
                  <Box sx={{ display: 'flex', gap: 1, mb: 2 }}>
                    <TextField
                      inputRef={ipInputRef}
                      size="small"
                      placeholder="Enter IP address (e.g., 192.168.1.100)"
                      sx={{ flex: 1 }}
                      onKeyPress={(e) => {
                        if (e.key === 'Enter') {
                          const input = e.target.value.trim();
                          if (input && !settings.security.ipWhitelist.includes(input)) {
                            updateSetting('security', 'ipWhitelist', [...settings.security.ipWhitelist, input]);
                            e.target.value = '';
                          }
                        }
                      }}
                    />
                    <Button
                      variant="outlined"
                      size="small"
                      onClick={() => {
                        const el = ipInputRef.current;
                        if (el && el.value.trim()) {
                          const ip = el.value.trim();
                          if (!settings.security.ipWhitelist.includes(ip)) {
                            updateSetting('security', 'ipWhitelist', [...settings.security.ipWhitelist, ip]);
                            el.value = '';
                          }
                        }
                      }}
                    >
                      Add
                    </Button>
                  </Box>
                  
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                    {settings.security.ipWhitelist.map((ip, index) => (
                      <Chip
                        key={index}
                        label={ip}
                        onDelete={() => {
                          updateSetting('security', 'ipWhitelist', 
                            settings.security.ipWhitelist.filter((_, i) => i !== index)
                          );
                        }}
                        color="primary"
                        variant="outlined"
                      />
                    ))}
                    {settings.security.ipWhitelist.length === 0 && (
                      <Typography variant="body2" color="text.secondary" component="div">
                        No IP addresses whitelisted (all IPs allowed)
                      </Typography>
                    )}
                  </Box>
                </Grid>

                {/* Advanced Security Settings */}
                <Grid xs={12}>
                  <Button
                    variant="text"
                    onClick={() => setShowAdvancedSecurity(!showAdvancedSecurity)}
                    startIcon={showAdvancedSecurity ? <VisibilityOffIcon /> : <VisibilityIcon />}
                    sx={{ mb: 2 }}
                  >
                    {showAdvancedSecurity ? 'Hide' : 'Show'} Advanced Security Settings
                  </Button>
                  
                  {showAdvancedSecurity && (
                    <Box sx={{ pl: 2, borderLeft: 2, borderColor: 'divider' }}>
                      <Typography variant="h6" sx={{ mb: 2 }}>Exam Mode Defaults</Typography>
                      <Grid container spacing={2}>
                        <Grid xs={12} sm={6}>
                          <FormControlLabel
                            control={
                              <Switch
                                checked={settings.security.examModeDefaults.blockInternet}
                                onChange={(e) => updateNestedSetting('security', 'examModeDefaults', 'blockInternet', e.target.checked)}
                              />
                            }
                            label="Block Internet Access"
                          />
                        </Grid>
                        <Grid xs={12} sm={6}>
                          <FormControlLabel
                            control={
                              <Switch
                                checked={settings.security.examModeDefaults.blockUSB}
                                onChange={(e) => updateNestedSetting('security', 'examModeDefaults', 'blockUSB', e.target.checked)}
                              />
                            }
                            label="Block USB Devices"
                          />
                        </Grid>
                        <Grid xs={12} sm={6}>
                          <FormControlLabel
                            control={
                              <Switch
                                checked={settings.security.examModeDefaults.blockPrinting}
                                onChange={(e) => updateNestedSetting('security', 'examModeDefaults', 'blockPrinting', e.target.checked)}
                              />
                            }
                            label="Block Printing"
                          />
                        </Grid>
                        <Grid xs={12} sm={6}>
                          <FormControlLabel
                            control={
                              <Switch
                                checked={settings.security.examModeDefaults.disableTaskManager}
                                onChange={(e) => updateNestedSetting('security', 'examModeDefaults', 'disableTaskManager', e.target.checked)}
                              />
                            }
                            label="Disable Task Manager"
                          />
                        </Grid>
                        <Grid xs={12} sm={6}>
                          <FormControlLabel
                            control={
                              <Switch
                                checked={settings.security.examModeDefaults.disableAltTab}
                                onChange={(e) => updateNestedSetting('security', 'examModeDefaults', 'disableAltTab', e.target.checked)}
                              />
                            }
                            label="Disable Alt+Tab"
                          />
                        </Grid>
                        <Grid xs={12} sm={6}>
                          <FormControlLabel
                            control={
                              <Switch
                                checked={settings.security.examModeDefaults.preventScreenshots}
                                onChange={(e) => updateNestedSetting('security', 'examModeDefaults', 'preventScreenshots', e.target.checked)}
                              />
                            }
                            label="Prevent Screenshots"
                          />
                        </Grid>
                        <Grid xs={12} sm={6}>
                          <FormControlLabel
                            control={
                              <Switch
                                checked={settings.security.examModeDefaults.disableRightClick}
                                onChange={(e) => updateNestedSetting('security', 'examModeDefaults', 'disableRightClick', e.target.checked)}
                              />
                            }
                            label="Disable Right Click"
                          />
                        </Grid>
                        <Grid xs={12} sm={6}>
                          <FormControlLabel
                            control={
                              <Switch
                                checked={settings.security.examModeDefaults.preventLogout}
                                onChange={(e) => updateNestedSetting('security', 'examModeDefaults', 'preventLogout', e.target.checked)}
                              />
                            }
                            label="Prevent Logout"
                          />
                        </Grid>
                      </Grid>
                    </Box>
                  )}
                </Grid>
              </Grid>
            </AccordionDetails>
          </Accordion>
        </Grid>

        {/* Notification Settings */}
        <Grid xs={12} md={6}>
          <Accordion>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <NotificationsIcon sx={{ color: 'warning.main' }} />
                <Typography variant="h6">Notification Settings</Typography>
              </Box>
            </AccordionSummary>
            <AccordionDetails>
              <Grid container spacing={2}>
                {/* Email Notifications */}
                <Grid xs={12}>
                  <Typography variant="h6" sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 1 }}>
                    <EmailIcon fontSize="small" />
                    Email Notifications
                  </Typography>
                  
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.notifications.emailNotifications}
                          onChange={(e) => updateSetting('notifications', 'emailNotifications', e.target.checked)}
                        />
                      }
                      label="Enable Email Notifications"
                    />
                    <Tooltip title="Send notifications to email address">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                  
                  {settings.notifications.emailNotifications && (
                    <TextField
                      fullWidth
                      label="Email Address"
                      type="email"
                      value={settings.notifications.emailAddress}
                      onChange={(e) => updateSetting('notifications', 'emailAddress', e.target.value)}
                      helperText="Email address for receiving notifications"
                      sx={{ mb: 2 }}
                    />
                  )}
                </Grid>

                {/* System Alerts */}
                <Grid xs={12}>
                  <Typography variant="h6" sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 1 }}>
                    <WarningIcon fontSize="small" />
                    System Alerts
                  </Typography>
                  
                  <Grid container spacing={2}>
                    <Grid xs={12} sm={6}>
                      <FormControlLabel
                        control={
                          <Switch
                            checked={settings.notifications.deviceOffline}
                            onChange={(e) => updateSetting('notifications', 'deviceOffline', e.target.checked)}
                          />
                        }
                        label="Device Offline Alerts"
                      />
                    </Grid>
                    <Grid xs={12} sm={6}>
                      <FormControlLabel
                        control={
                          <Switch
                            checked={settings.notifications.examModeToggle}
                            onChange={(e) => updateSetting('notifications', 'examModeToggle', e.target.checked)}
                          />
                        }
                        label="Exam Mode Toggle"
                      />
                    </Grid>
                    <Grid xs={12} sm={6}>
                      <FormControlLabel
                        control={
                          <Switch
                            checked={settings.notifications.bulkCommands}
                            onChange={(e) => updateSetting('notifications', 'bulkCommands', e.target.checked)}
                          />
                        }
                        label="Bulk Commands"
                      />
                    </Grid>
                    <Grid xs={12} sm={6}>
                      <FormControlLabel
                        control={
                          <Switch
                            checked={settings.notifications.errorAlerts}
                            onChange={(e) => updateSetting('notifications', 'errorAlerts', e.target.checked)}
                          />
                        }
                        label="Error Alerts"
                      />
                    </Grid>
                  </Grid>
                </Grid>

                {/* Performance Monitoring */}
                <Grid xs={12}>
                  <Typography variant="h6" sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 1 }}>
                    <SpeedIcon fontSize="small" />
                    Performance Monitoring
                  </Typography>
                  
                  <Grid container spacing={2}>
                    <Grid xs={12} sm={6}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                        <FormControlLabel
                          control={
                            <Switch
                              checked={settings.notifications.highCPU}
                              onChange={(e) => updateSetting('notifications', 'highCPU', e.target.checked)}
                            />
                          }
                          label="High CPU Usage Alerts"
                        />
                        <Tooltip title="Alert when CPU usage exceeds threshold">
                          <IconButton size="small">
                            <HelpIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </Box>
                      
                      {settings.notifications.highCPU && (
                        <Box sx={{ pl: 4 }}>
                          <Typography variant="body2" gutterBottom>CPU Threshold (%)</Typography>
                          <Slider
                            value={settings.notifications.cpuThreshold}
                            onChange={(e, value) => updateSetting('notifications', 'cpuThreshold', value)}
                            min={50}
                            max={100}
                            marks={[
                              { value: 50, label: '50%' },
                              { value: 75, label: '75%' },
                              { value: 90, label: '90%' },
                              { value: 100, label: '100%' }
                            ]}
                            valueLabelDisplay="auto"
                          />
                        </Box>
                      )}
                    </Grid>
                    
                    <Grid xs={12} sm={6}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                        <FormControlLabel
                          control={
                            <Switch
                              checked={settings.notifications.highMemory}
                              onChange={(e) => updateSetting('notifications', 'highMemory', e.target.checked)}
                            />
                          }
                          label="High Memory Usage Alerts"
                        />
                        <Tooltip title="Alert when memory usage exceeds threshold">
                          <IconButton size="small">
                            <HelpIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </Box>
                      
                      {settings.notifications.highMemory && (
                        <Box sx={{ pl: 4 }}>
                          <Typography variant="body2" gutterBottom>Memory Threshold (%)</Typography>
                          <Slider
                            value={settings.notifications.memoryThreshold}
                            onChange={(e, value) => updateSetting('notifications', 'memoryThreshold', value)}
                            min={50}
                            max={100}
                            marks={[
                              { value: 50, label: '50%' },
                              { value: 75, label: '75%' },
                              { value: 90, label: '90%' },
                              { value: 100, label: '100%' }
                            ]}
                            valueLabelDisplay="auto"
                          />
                        </Box>
                      )}
                    </Grid>
                  </Grid>
                </Grid>
              </Grid>
            </AccordionDetails>
          </Accordion>
        </Grid>

        {/* Network Settings */}
        <Grid xs={12} md={6}>
          <Accordion>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <NetworkIcon sx={{ color: 'info.main' }} />
                <Typography variant="h6">Network Settings</Typography>
              </Box>
            </AccordionSummary>
            <AccordionDetails>
              <Grid container spacing={2}>
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Server Port"
                    type="number"
                    value={settings.network.port}
                    onChange={(e) => updateSetting('network', 'port', parseInt(e.target.value))}
                    inputProps={{ min: 1024, max: 65535 }}
                    helperText="Port for the server to listen on"
                  />
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Host Address"
                    value={settings.network.host}
                    onChange={(e) => updateSetting('network', 'host', e.target.value)}
                    helperText="Host address (0.0.0.0 for all interfaces)"
                  />
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Request Timeout (seconds)"
                    type="number"
                    value={settings.network.timeout}
                    onChange={(e) => updateSetting('network', 'timeout', parseInt(e.target.value))}
                    inputProps={{ min: 5, max: 300 }}
                    helperText="Request timeout in seconds"
                  />
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Rate Limit (requests/min)"
                    type="number"
                    value={settings.network.rateLimit}
                    onChange={(e) => updateSetting('network', 'rateLimit', parseInt(e.target.value))}
                    inputProps={{ min: 10, max: 1000 }}
                    helperText="Maximum requests per minute per IP"
                  />
                </Grid>
                
                <Grid xs={12}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.network.corsEnabled}
                          onChange={(e) => updateSetting('network', 'corsEnabled', e.target.checked)}
                        />
                      }
                      label="Enable CORS"
                    />
                    <Tooltip title="Allow cross-origin requests from frontend">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Grid>
                
                <Grid xs={12}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.network.sslEnabled}
                          onChange={(e) => updateSetting('network', 'sslEnabled', e.target.checked)}
                        />
                      }
                      label="Enable SSL/HTTPS"
                    />
                    <Tooltip title="Enable secure HTTPS connections">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Grid>
                
                {settings.network.sslEnabled && (
                  <>
                    <Grid xs={12} sm={6}>
                      <TextField
                        fullWidth
                        label="SSL Certificate Path"
                        value={settings.network.sslCertPath}
                        onChange={(e) => updateSetting('network', 'sslCertPath', e.target.value)}
                        helperText="Path to SSL certificate file"
                        placeholder="/path/to/certificate.crt"
                      />
                    </Grid>
                    
                    <Grid xs={12} sm={6}>
                      <TextField
                        fullWidth
                        label="SSL Key Path"
                        value={settings.network.sslKeyPath}
                        onChange={(e) => updateSetting('network', 'sslKeyPath', e.target.value)}
                        helperText="Path to SSL private key file"
                        placeholder="/path/to/private.key"
                      />
                    </Grid>
                  </>
                )}
              </Grid>
            </AccordionDetails>
          </Accordion>
        </Grid>

        {/* Agent Settings */}
        <Grid xs={12} md={6}>
          <Accordion>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <CodeIcon sx={{ color: 'success.main' }} />
                <Typography variant="h6">Agent Settings</Typography>
              </Box>
            </AccordionSummary>
            <AccordionDetails>
              <Grid container spacing={2}>
                <Grid xs={12}>
                  <TextField
                    fullWidth
                    label="Default Backend URL"
                    value={settings.agent.defaultBackendUrl}
                    onChange={(e) => updateSetting('agent', 'defaultBackendUrl', e.target.value)}
                    helperText="URL for agents to connect to the backend"
                    placeholder="http://127.0.0.1:4000/api"
                  />
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Report Interval (seconds)"
                    type="number"
                    value={settings.agent.reportInterval}
                    onChange={(e) => updateSetting('agent', 'reportInterval', parseInt(e.target.value))}
                    inputProps={{ min: 5, max: 300 }}
                    helperText="How often agents send status updates"
                  />
                </Grid>
                <Grid xs={12}>
                  <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, mt: 1 }}>
                    <FormControlLabel control={<Switch checked={packetCaptureAllowed} onChange={e => setPacketCaptureAllowed(e.target.checked)} />} label="Allow packet capture (agents)" />
                    <FormControlLabel control={<Switch checked={packetCaptureSendRaw} onChange={e => setPacketCaptureSendRaw(e.target.checked)} />} label="Allow agents to send raw domains" />
                    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                      <TextField label="Domain HMAC Key (secret)" type="password" value={domainHmacKeyInput} onChange={(e) => setDomainHmacKeyInput(e.target.value)} fullWidth />
                      <Button variant="contained" onClick={setDomainHmacKey}>Set Key</Button>
                    </Box>
                    <Box sx={{ display: 'flex', gap: 1 }}>
                      <Button variant="outlined" onClick={savePacketCapturePolicy}>Save Packet Capture Policy</Button>
                      <Tooltip title="Changing these settings is audited and requires admin privileges."><InfoIcon /></Tooltip>
                    </Box>
                  </Box>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Command Poll Interval (seconds)"
                    type="number"
                    value={settings.agent.commandPollInterval}
                    onChange={(e) => updateSetting('agent', 'commandPollInterval', parseInt(e.target.value))}
                    inputProps={{ min: 1, max: 60 }}
                    helperText="How often agents check for new commands"
                  />
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Retry Attempts"
                    type="number"
                    value={settings.agent.retryAttempts}
                    onChange={(e) => updateSetting('agent', 'retryAttempts', parseInt(e.target.value))}
                    inputProps={{ min: 1, max: 10 }}
                    helperText="Number of retry attempts for failed requests"
                  />
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Retry Delay (seconds)"
                    type="number"
                    value={settings.agent.retryDelay}
                    onChange={(e) => updateSetting('agent', 'retryDelay', parseInt(e.target.value))}
                    inputProps={{ min: 1, max: 30 }}
                    helperText="Delay between retry attempts"
                  />
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <FormControl fullWidth>
                    <InputLabel>Log Level</InputLabel>
                    <Select
                      value={settings.agent.logLevel}
                      onChange={(e) => updateSetting('agent', 'logLevel', e.target.value)}
                    >
                      <MenuItem value="DEBUG">DEBUG - Detailed debugging</MenuItem>
                      <MenuItem value="INFO">INFO - General information</MenuItem>
                      <MenuItem value="WARNING">WARNING - Warning messages</MenuItem>
                      <MenuItem value="ERROR">ERROR - Error messages only</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.agent.autoStart}
                          onChange={(e) => updateSetting('agent', 'autoStart', e.target.checked)}
                        />
                      }
                      label="Auto-start Agent"
                    />
                    <Tooltip title="Automatically start agent on system boot">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.agent.updateCheck}
                          onChange={(e) => updateSetting('agent', 'updateCheck', e.target.checked)}
                        />
                      }
                      label="Check for Updates"
                    />
                    <Tooltip title="Check for agent updates automatically">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Grid>
              </Grid>
            </AccordionDetails>
          </Accordion>
        </Grid>

        {/* UI Settings */}
        <Grid xs={12} md={6}>
          <Accordion>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <SettingsIcon sx={{ color: 'secondary.main' }} />
                <Typography variant="h6">UI Settings</Typography>
              </Box>
            </AccordionSummary>
            <AccordionDetails>
              <Grid container spacing={2}>
                <Grid xs={12} sm={6}>
                  <FormControl fullWidth>
                    <InputLabel>Theme</InputLabel>
                    <Select
                      value={settings.ui.theme}
                      onChange={(e) => updateSetting('ui', 'theme', e.target.value)}
                    >
                      <MenuItem value="light">Light Theme</MenuItem>
                      <MenuItem value="dark">Dark Theme</MenuItem>
                      <MenuItem value="auto">Auto (System)</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <FormControl fullWidth>
                    <InputLabel>Language</InputLabel>
                    <Select
                      value={settings.ui.language}
                      onChange={(e) => updateSetting('ui', 'language', e.target.value)}
                    >
                      <MenuItem value="en">English</MenuItem>
                      <MenuItem value="es">Español</MenuItem>
                      <MenuItem value="fr">Français</MenuItem>
                      <MenuItem value="de">Deutsch</MenuItem>
                      <MenuItem value="zh">中文</MenuItem>
                      <MenuItem value="ja">日本語</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <FormControl fullWidth>
                    <InputLabel>Timezone</InputLabel>
                    <Select
                      value={settings.ui.timezone}
                      onChange={(e) => updateSetting('ui', 'timezone', e.target.value)}
                    >
                      <MenuItem value="UTC">UTC (Coordinated Universal Time)</MenuItem>
                      <MenuItem value="EST">EST (Eastern Standard Time)</MenuItem>
                      <MenuItem value="PST">PST (Pacific Standard Time)</MenuItem>
                      <MenuItem value="GMT">GMT (Greenwich Mean Time)</MenuItem>
                      <MenuItem value="CET">CET (Central European Time)</MenuItem>
                      <MenuItem value="IST">IST (Indian Standard Time)</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <FormControl fullWidth>
                    <InputLabel>Date Format</InputLabel>
                    <Select
                      value={settings.ui.dateFormat}
                      onChange={(e) => updateSetting('ui', 'dateFormat', e.target.value)}
                    >
                      <MenuItem value="MM/DD/YYYY">MM/DD/YYYY</MenuItem>
                      <MenuItem value="DD/MM/YYYY">DD/MM/YYYY</MenuItem>
                      <MenuItem value="YYYY-MM-DD">YYYY-MM-DD</MenuItem>
                      <MenuItem value="DD-MM-YYYY">DD-MM-YYYY</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <FormControl fullWidth>
                    <InputLabel>Time Format</InputLabel>
                    <Select
                      value={settings.ui.timeFormat}
                      onChange={(e) => updateSetting('ui', 'timeFormat', e.target.value)}
                    >
                      <MenuItem value="12h">12-hour (AM/PM)</MenuItem>
                      <MenuItem value="24h">24-hour</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.ui.showNotifications}
                          onChange={(e) => updateSetting('ui', 'showNotifications', e.target.checked)}
                        />
                      }
                      label="Show Notifications"
                    />
                    <Tooltip title="Display system notifications in the UI">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.ui.compactMode}
                          onChange={(e) => updateSetting('ui', 'compactMode', e.target.checked)}
                        />
                      }
                      label="Compact Mode"
                    />
                    <Tooltip title="Use compact layout for better space utilization">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Grid>
                
                <Grid xs={12} sm={6}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.ui.animations}
                          onChange={(e) => updateSetting('ui', 'animations', e.target.checked)}
                        />
                      }
                      label="Enable Animations"
                    />
                    <Tooltip title="Enable smooth animations and transitions">
                      <IconButton size="small">
                        <HelpIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                </Grid>
              </Grid>
            </AccordionDetails>
          </Accordion>
        </Grid>
      </Grid>

      {/* AI & Question Generation Settings */}
      <Grid container spacing={3} sx={{ mt: 1 }}>
        <Grid xs={12}>
          <Accordion>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <CodeIcon sx={{ color: 'info.main' }} />
                <Typography variant="h6">AI & Question Generation</Typography>
                {settings.ai?.hasKey && (
                  <Chip label="API Key Set" color="success" size="small" />
                )}
                {!settings.ai?.hasKey && (
                  <Chip label="No API Key" color="warning" size="small" />
                )}
              </Box>
            </AccordionSummary>
            <AccordionDetails>
              <Alert severity="info" sx={{ mb: 3 }}>
                Configure your Gemini AI API key to enable AI-powered question generation for MCQ tests.
                Get a free API key from{' '}
                <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">
                  Google AI Studio
                </a>.
              </Alert>

              <Grid container spacing={2}>
                <Grid xs={12} sm={6}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={settings.ai?.enabled || false}
                          onChange={(e) => updateSetting('ai', 'enabled', e.target.checked)}
                        />
                      }
                      label="Enable AI Question Generation"
                    />
                  </Box>
                </Grid>

                <Grid xs={12} sm={6}>
                  <FormControl fullWidth>
                    <InputLabel>AI Provider</InputLabel>
                    <Select
                      value={settings.ai?.provider || 'gemini'}
                      onChange={(e) => updateSetting('ai', 'provider', e.target.value)}
                    >
                      <MenuItem value="gemini">Google Gemini (Recommended)</MenuItem>
                      <MenuItem value="openai" disabled>OpenAI GPT (Coming Soon)</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>

                <Grid xs={12}>
                  <TextField
                    fullWidth
                    label="Gemini API Key"
                    type={showApiKey ? 'text' : 'password'}
                    value={settings.ai?.geminiApiKey || ''}
                    onChange={(e) => updateSetting('ai', 'geminiApiKey', e.target.value)}
                    placeholder="Enter your Gemini API key (e.g., AIzaSy...)"
                    helperText={settings.ai?.hasKey ? 'API key is set. Enter a new key to replace it.' : 'Paste your API key from Google AI Studio'}
                    InputProps={{
                      endAdornment: (
                        <IconButton onClick={() => setShowApiKey(!showApiKey)} edge="end" size="small">
                          {showApiKey ? <VisibilityOffIcon /> : <VisibilityIcon />}
                        </IconButton>
                      ),
                    }}
                  />
                </Grid>

                <Grid xs={12} sm={6}>
                  <FormControl fullWidth>
                    <InputLabel>Gemini Model</InputLabel>
                    <Select
                      value={settings.ai?.geminiModel || 'gemini-2.0-flash'}
                      onChange={(e) => updateSetting('ai', 'geminiModel', e.target.value)}
                    >
                      <MenuItem value="gemini-2.0-flash">Gemini 2.0 Flash (Fast, Free)</MenuItem>
                      <MenuItem value="gemini-1.5-pro">Gemini 1.5 Pro (Advanced)</MenuItem>
                      <MenuItem value="gemini-1.5-flash">Gemini 1.5 Flash (Balanced)</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>

                <Grid xs={12} sm={6}>
                  <FormControl fullWidth>
                    <InputLabel>Default Difficulty</InputLabel>
                    <Select
                      value={settings.ai?.defaultDifficulty || 'medium'}
                      onChange={(e) => updateSetting('ai', 'defaultDifficulty', e.target.value)}
                    >
                      <MenuItem value="easy">Easy</MenuItem>
                      <MenuItem value="medium">Medium</MenuItem>
                      <MenuItem value="hard">Hard</MenuItem>
                    </Select>
                  </FormControl>
                </Grid>

                <Grid xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Default Question Count"
                    type="number"
                    value={settings.ai?.defaultQuestionCount || 5}
                    onChange={(e) => updateSetting('ai', 'defaultQuestionCount', parseInt(e.target.value) || 5)}
                    inputProps={{ min: 1, max: 50 }}
                    helperText="Number of questions to generate per request (1-50)"
                  />
                </Grid>

                <Grid xs={12} sm={6}>
                  <Box sx={{ px: 1 }}>
                    <Typography gutterBottom>AI Temperature: {settings.ai?.temperature ?? 0.7}</Typography>
                    <Slider
                      value={settings.ai?.temperature ?? 0.7}
                      onChange={(_, v) => updateSetting('ai', 'temperature', v)}
                      min={0}
                      max={1}
                      step={0.1}
                      marks={[
                        { value: 0, label: 'Precise' },
                        { value: 0.5, label: 'Balanced' },
                        { value: 1, label: 'Creative' },
                      ]}
                    />
                  </Box>
                </Grid>

                <Grid xs={12}>
                  <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Button
                      variant="contained"
                      color="primary"
                      onClick={saveAiSettings}
                      startIcon={<SaveIcon />}
                    >
                      Save AI Settings
                    </Button>
                    <Button
                      variant="outlined"
                      color="secondary"
                      onClick={testAiKey}
                      disabled={aiTesting || !settings.ai?.geminiApiKey}
                      startIcon={aiTesting ? <CircularProgress size={16} /> : <SpeedIcon />}
                    >
                      {aiTesting ? 'Testing...' : 'Test API Key'}
                    </Button>
                    {aiTestResult && (
                      <Alert severity={aiTestResult.ok ? 'success' : 'error'} sx={{ flex: 1 }}>
                        {aiTestResult.message}
                      </Alert>
                    )}
                  </Box>
                </Grid>
              </Grid>
            </AccordionDetails>
          </Accordion>
        </Grid>
      </Grid>

      {/* Action Buttons */}
      <Box sx={{ mt: 4, p: 3, bgcolor: 'background.paper', borderRadius: 2, border: 1, borderColor: 'divider' }}>
        <Typography variant="h6" sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 1 }}>
          <BackupIcon fontSize="small" />
          Settings Management
        </Typography>
        
        <Grid container spacing={2}>
          <Grid xs={12} sm={6} md={3}>
            <Button
              variant="outlined"
              color="primary"
              startIcon={<BackupIcon />}
              onClick={exportBackup}
              fullWidth
            >
              Export Backup
            </Button>
          </Grid>
          
          <Grid xs={12} sm={6} md={3}>
            <input
              accept=".json"
              style={{ display: 'none' }}
              id="import-settings"
              type="file"
              onChange={handleFileUpload}
            />
            <label htmlFor="import-settings" style={{ width: '100%' }}>
              <Button
                variant="outlined"
                color="secondary"
                startIcon={<RestoreIcon />}
                component="span"
                fullWidth
              >
                Import Settings
              </Button>
            </label>
          </Grid>
          
          <Grid xs={12} sm={6} md={3}>
            <Button
              variant="outlined"
              color="warning"
              startIcon={<RefreshIcon />}
              onClick={() => setShowResetDialog(true)}
              fullWidth
            >
              Reset to Defaults
            </Button>
          </Grid>
          
          <Grid xs={12} sm={6} md={3}>
            <Button
              variant="outlined"
              color="error"
              startIcon={<DeleteIcon />}
              onClick={() => setShowClearDialog(true)}
              fullWidth
            >
              Clear All Data
            </Button>
          </Grid>
        </Grid>
        
        <Box sx={{ mt: 2, p: 2, bgcolor: 'grey.50', borderRadius: 1 }}>
          <Typography variant="body2" color="text.secondary" component="div">
            💡 <strong>Tip:</strong> Export your settings before making major changes. You can always restore them later.
          </Typography>
        </Box>
      </Box>

      {/* Reset Confirmation Dialog */}
      <Dialog open={showResetDialog} onClose={() => setShowResetDialog(false)}>
        <DialogTitle>Reset Settings to Defaults?</DialogTitle>
        <DialogContent>
          <Typography>
            This will reset all settings to their default values. This action cannot be undone.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setShowResetDialog(false)}>Cancel</Button>
          <Button onClick={resetSettings} color="warning" variant="contained">
            Reset Settings
          </Button>
        </DialogActions>
      </Dialog>

      {/* Backup Download Dialog */}
      <Dialog open={showBackupDialog} onClose={() => setShowBackupDialog(false)}>
        <DialogTitle>Settings Backup Ready</DialogTitle>
        <DialogContent>
          <Typography>
            Your settings backup is ready for download. This file contains all your current settings.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setShowBackupDialog(false)}>Cancel</Button>
          <Button onClick={downloadBackup} color="primary" variant="contained">
            Download Backup
          </Button>
        </DialogActions>
      </Dialog>

      {/* Clear All Data Confirmation Dialog */}
      <Dialog open={showClearDialog} onClose={() => setShowClearDialog(false)}>
        <DialogTitle>⚠️ Clear All Data?</DialogTitle>
        <DialogContent>
          <Typography>
            This will reset all settings to defaults AND clear device history, screenshots, and logs from the database. 
            This action <strong>cannot be undone</strong>. Export a backup first if needed.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setShowClearDialog(false)}>Cancel</Button>
          <Button 
            onClick={async () => {
              try {
                const res = await fetchWithAuth('/api/settings/reset', { method: 'POST', body: JSON.stringify({ clearAll: true }) });
                if (res.ok) {
                  await loadSettings();
                  setSnackbar({ open: true, message: 'All data cleared and settings reset', severity: 'success' });
                } else {
                  throw new Error('Failed');
                }
              } catch {
                setSnackbar({ open: true, message: 'Failed to clear data', severity: 'error' });
              }
              setShowClearDialog(false);
            }} 
            color="error" 
            variant="contained"
          >
            Clear Everything
          </Button>
        </DialogActions>
      </Dialog>

      {/* Snackbar for notifications */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={6000}
        onClose={() => setSnackbar({ ...snackbar, open: false })}
      >
        <Alert severity={snackbar.severity} onClose={() => setSnackbar({ ...snackbar, open: false })}>
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default SettingsPage; 