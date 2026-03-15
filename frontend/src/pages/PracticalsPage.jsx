import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import {
  Box, Grid, Paper, Typography, Button, Chip, CircularProgress, MenuItem, Select,
  FormControl, InputLabel, TextField, Checkbox, FormControlLabel, Card, CardContent,
  IconButton, Tooltip, Alert, Divider, Switch, Dialog,
  LinearProgress, Stack, Collapse, Table, TableBody, TableCell,
  TableHead, TableRow, Badge, ButtonGroup, Tab, Tabs, alpha, Stepper, Step, StepLabel
} from '@mui/material';
import {
  Science as ScienceIcon,
  PlayArrow as StartIcon,
  Stop as StopIcon,
  Computer as DeviceIcon,
  Apps as AppIcon,
  Block as BlockIcon,
  CheckCircle as AllowIcon,
  Refresh as RefreshIcon,
  Add as AddIcon,
  Delete as DeleteIcon,
  Timer as TimerIcon,
  Visibility as VisibilityIcon,
  VisibilityOff as VisibilityOffIcon,
  Search as SearchIcon,
  SelectAll as SelectAllIcon,
  Deselect as DeselectIcon,
  Done as DoneIcon,
  AttachFile as AttachFileIcon,
  Download as DownloadIcon,
  GridView as GridViewIcon,
  Assignment as SubmissionIcon,
  ExpandMore as ExpandMoreIcon,
  ExpandLess as ExpandLessIcon,
  FolderZip as ZipIcon,
  CloudUpload as UploadIcon,
  Replay as ReEnforceIcon,
  Shield as ShieldIcon,
  ShieldOutlined as ShieldOutlinedIcon,
  Gavel as EnforceIcon,
  MeetingRoom as LabIcon,
  ArrowForward as ArrowForwardIcon,
  ArrowBack as ArrowBackIcon,
  Settings as SettingsIcon
} from '@mui/icons-material';
import { useNotifications } from '../contexts/NotificationContext';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import LiveMonitorGrid from '../components/LiveMonitorGrid';
import ContextualHelp from '../components/ContextualHelp';

// Preset practical templates
const PRACTICAL_TEMPLATES = [
  { id: 'dsa', name: 'DSA (C/C++)', allowedApps: ['Visual Studio Code', 'Code', 'Dev-C++', 'Terminal', 'Command Prompt', 'GCC', 'G++', 'MinGW'] },
  { id: 'web', name: 'Web Development', allowedApps: ['Visual Studio Code', 'Code', 'Google Chrome', 'Mozilla Firefox', 'Terminal', 'Node.js', 'npm'] },
  { id: 'python', name: 'Python Programming', allowedApps: ['Visual Studio Code', 'Code', 'Python', 'IDLE', 'Jupyter', 'Terminal', 'Command Prompt'] },
  { id: 'java', name: 'Java Programming', allowedApps: ['Eclipse', 'IntelliJ IDEA', 'Visual Studio Code', 'Code', 'Java', 'Terminal', 'Command Prompt'] },
  { id: 'db', name: 'Database Lab', allowedApps: ['MySQL Workbench', 'pgAdmin', 'MongoDB Compass', 'Visual Studio Code', 'Code', 'Terminal'] },
  { id: 'network', name: 'Networking Lab', allowedApps: ['Wireshark', 'Cisco Packet Tracer', 'PuTTY', 'Terminal', 'Command Prompt'] },
  { id: 'custom', name: 'Custom Practical', allowedApps: [] }
];

// System processes & OS daemons to exclude (cross-platform)
const SYSTEM_APPS = [
  // --- Windows system processes ---
  'system', 'system idle process', 'registry', 'smss', 'csrss', 'wininit',
  'winlogon', 'lsass', 'lsaiso', 'services', 'svchost', 'dwm',
  'fontdrvhost', 'sihost', 'ctfmon', 'conhost', 'dllhost', 'rundll32',
  'runtimebroker', 'searchapp', 'searchindexer', 'searchprotocolhost',
  'searchfilterhost', 'shellexperiencehost', 'startmenuexperiencehost',
  'applicationframehost', 'taskhostw', 'taskhost', 'explorer',
  'spoolsv', 'audiodg', 'wudfhost', 'dashost', 'wmiprvse',
  'wmiprvse.exe', 'msdtc', 'sppsvc', 'trustedinstaller', 'tiworker',
  'securityhealthservice', 'securityhealthsystray', 'msmpeng', 'nissrv',
  'sgrmbroker', 'smartscreen', 'sihclient', 'musnotification',
  'igfxcuitservice', 'igfxem', 'igfxhk', 'igfxtray',
  'windowsinternal.composableshell.experiences.textinput.inputapp',
  'textinputhost', 'cexecsvc', 'lsm', 'taskmgr', 'task manager',
  'registry editor', 'regedit', 'mmc',
  'wsappx', 'wuauserv', 'backgroundtaskhost', 'gamebarpresencewriter',
  // --- macOS system processes & daemons ---
  'kernel_task', 'launchd', 'syslogd', 'loginwindow', 'windowserver',
  'dock', 'finder', 'spotlight', 'mds', 'mds_stores', 'mdworker',
  'mdworker_shared', 'opendirectoryd', 'diskarbitrationd', 'distnoted',
  'notifyd', 'cfprefsd', 'coreservicesd', 'coreauthd', 'coreaudiod',
  'corebrightnessd', 'corespeechd', 'coresymbolicationd',
  'authd', 'securityd', 'trustd', 'syspolicyd', 'endpointsecurityd',
  'storagekitd', 'storagekit', 'fseventsd', 'revisiond',
  'logd', 'diagnosticd', 'sysextd', 'containermanagerd',
  'usermanagerd', 'runningboardd', 'dasd', 'lsd', 'pbs', 'iconservicesagent',
  'universalaccessd', 'airplayxpcsender', 'audioaccessoryd',
  'bluetoothd', 'bluetoothaudiod', 'controlcenter', 'systemuiserver',
  'powerd', 'thermald', 'airportd', 'apsd', 'nsurlsessiond',
  'mdsync', 'bird', 'cloudd', 'cloudpaird', 'askpermissiond',
  'sharingd', 'rapportd', 'remindd', 'callservicesd', 'identityservicesd',
  'imagent', 'imdpersistenceagent', 'contextstored', 'ctkd',
  'watchdogd', 'symptomsd', 'locationd', 'corelocationd',
  'timed', 'configd', 'mobileactivationd', 'remoted', 'mediaremoted',
  'tccd', 'sandboxd', 'secinitd', 'amfid', 'taskgated',
  'WindowServer',
  'useractivityd', 'coreduetd', 'knowledgeconstructiond',
  'biomesyncd', 'translationd', 'parsec', 'parsecd',
  'com.apple.geod', 'geod', 'hidd', 'iohideventsystem',
  'wifid', 'wifianalyticsd', 'symptomsd', 'nesessionmanager',
  'networkserviceproxy', 'trustdaemon', 'suggestd', 'triald',
  'corespotlightd', 'spotlightknowledged',
  // --- Linux system processes ---
  'systemd', 'init', 'kthreadd', 'ksoftirqd', 'kworker',
  'rcu_sched', 'rcu_bh', 'migration', 'watchdog', 'ata_sff',
  'kblockd', 'kswapd', 'fsnotify_mark', 'ecryptfs',
  'dbus-daemon', 'dbus-broker', 'gdm', 'gdm-session-worker',
  'lightdm', 'sddm', 'polkitd', 'upowerd', 'udisksd',
  'networkmanager', 'avahi-daemon', 'cupsd', 'cron', 'crond',
  'atd', 'rsyslogd', 'journald', 'udevd', 'thermald',
  'packagekitd', 'snapd', 'unattended-upgrade',
  'gvfsd', 'gvfsd-fuse', 'at-spi-bus-launcher', 'at-spi2-registryd',
  'gnome-shell', 'gnome-session', 'gnome-settings-daemon',
  'xdg-desktop-portal', 'xdg-document-portal', 'xdg-permission',
  'pipewire', 'pulseaudio', 'wireplumber',
  // --- LabMonitor agent itself (never block) ---
  'labmonitor', 'labmonitor agent', 'labmonitor-agent',
  // --- Electron / Helper processes ---
  'electron helper', 'electron helper (gpu)', 'electron helper (renderer)',
  'electron helper (plugin)', 'electron',
  'code helper', 'code helper (gpu)', 'code helper (renderer)',
  'code helper (plugin)',
  'google chrome helper', 'google chrome helper (gpu)',
  'google chrome helper (renderer)', 'google chrome helper (plugin)',
  'firefox helper', 'firefox content process',
  'msedge helper', 'msedgewebview2',
  'helper', 'crashpad_handler', 'gpu-process', 'utility',
];

const SYSTEM_APP_PATTERNS = [
  /^com\.apple\./i,
  /^org\.freedesktop\./i,
  /^org\.gnome\./i,
  /daemon$/i,
  /^k[a-z]+d$/,
  /helper\s*\(.*\)$/i,
  /^xpc/i,
  /agent$/i,
  /^\./,
];

function normalizeAppName(n) {
  if (!n) return '';
  return String(n).toLowerCase().replace(/\.exe$/i, '').replace(/\.app$/i, '').trim();
}

function isSystemApp(name) {
  if (!name) return true;
  const key = normalizeAppName(name);
  if (!key || key.length <= 2) return true;
  if (SYSTEM_APPS.some(s => {
    const sl = s.toLowerCase();
    return key === sl || key.includes(sl) || sl.includes(key);
  })) return true;
  if (SYSTEM_APP_PATTERNS.some(pat => pat.test(key) || pat.test(name))) return true;
  return false;
}

// Top-level page tab constants
const PAGE_TAB_SETUP = 0;
const PAGE_TAB_SESSIONS = 1;

export default function PracticalsPage() {
  const [loading, setLoading] = useState(false);
  const [appsLoading, setAppsLoading] = useState(false);
  const [devices, setDevices] = useState([]);
  const [selectedDevices, setSelectedDevices] = useState([]);
  const [template, setTemplate] = useState('custom');
  const [mode, setMode] = useState('whitelist');
  const [allowedApps, setAllowedApps] = useState([]);
  const [blockedApps, setBlockedApps] = useState([]);
  const [availableAppItems, setAvailableAppItems] = useState([]);
  const [appSearch, setAppSearch] = useState('');
  const [hideSystemApps, setHideSystemApps] = useState(true);
  const [newAppInput, setNewAppInput] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [practicalName, setPracticalName] = useState('');
  const notifications = useNotifications();
  const [labs, setLabs] = useState([]);
  const [selectedLab, setSelectedLab] = useState('');
  const [deviceSearch, setDeviceSearch] = useState('');
  const [sessions, setSessions] = useState([]);
  const [expandedSessions, setExpandedSessions] = useState([]);
  const [currentTime, setCurrentTime] = useState(Date.now());

  // File distribution state
  const [practicalFile, setPracticalFile] = useState(null);

  // Live monitor state
  const [monitorSession, setMonitorSession] = useState(null);

  // Submissions state
  const [submissionsOpen, setSubmissionsOpen] = useState({});
  const [submissionsData, setSubmissionsData] = useState({});
  const [submissionsLoading, setSubmissionsLoading] = useState({});

  // Page-level tab: Setup vs Active Sessions
  const [pageTab, setPageTab] = useState(PAGE_TAB_SETUP);

  // setup step: 0=lab&devices, 1=configure, 2=apps
  const [setupStep, setSetupStep] = useState(0);

  // Track whether apps have been auto-loaded for the current selection
  const appsLoadedForRef = useRef('');

  // Live timer
  useEffect(() => {
    const t = setInterval(() => setCurrentTime(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Template change handler
  useEffect(() => {
    const tpl = PRACTICAL_TEMPLATES.find(t => t.id === template);
    if (tpl && tpl.id !== 'custom') {
      setAllowedApps(tpl.allowedApps);
      setPracticalName(tpl.name);
      setMode('whitelist');
    }
  }, [template]);

  // Derive labs from devices
  useEffect(() => {
    const unique = Array.from(new Set(devices.map(d => d.lab).filter(Boolean))).sort();
    setLabs(unique);
    if (selectedLab && !unique.includes(selectedLab)) setSelectedLab('');
  }, [devices, selectedLab]);

  // When lab selection changes, auto-select all devices in that lab
  useEffect(() => {
    if (selectedLab) {
      const labDeviceIds = devices.filter(d => d.lab === selectedLab).map(d => d._id);
      setSelectedDevices(labDeviceIds);
    }
    // Reset app load tracking so apps auto-load for new selection
    appsLoadedForRef.current = '';
  }, [selectedLab, devices]);

  const fetchDevices = useCallback(async () => {
    try {
      const res = await fetchWithAuth('/api/devices');
      if (!res.ok) return;
      const data = await res.json();
      const deviceList = Array.isArray(data) ? data : data.devices || [];
      setDevices(prev => {
        // Only auto-select all devices on first load (when we had no devices before)
        if (prev.length === 0 && deviceList.length > 0) {
          setSelectedDevices(deviceList.map(d => d._id));
        }
        return deviceList;
      });
    } catch (e) {
      console.error('Failed to load devices', e);
    }
  }, []);

  const fetchSessions = useCallback(async () => {
    try {
      const res = await fetchWithAuth('/api/sessions');
      if (!res.ok) return;
      const data = await res.json();
      setSessions(Array.isArray(data) ? data : []);
    } catch (e) { console.error('Failed to fetch sessions', e); }
  }, []);

  useEffect(() => {
    fetchDevices();
    fetchSessions();
  }, [fetchDevices, fetchSessions]);

  // Load applications from devices (internal — also called automatically)
  const loadAppsFromDevices = useCallback(async (targetIds, silent = false) => {
    if (!targetIds || !targetIds.length) {
      if (!silent) notifications.warning('No devices available');
      return;
    }

    try {
      setAppsLoading(true);
      const appsMap = new Map();

      // Step 0: Ask agents to report installed apps so DB data is fresh
      try {
        await fetchWithAuth('/api/devices/bulk-command', {
          method: 'POST',
          body: JSON.stringify({ command: 'get_installed_apps', params: {}, deviceIds: targetIds })
        });
        // Wait for agents to process and report back
        await new Promise(resolve => setTimeout(resolve, 3000));
      } catch (_) { /* best-effort */ }

      // Strategy 1: bulk installed-apps endpoint
      try {
        const res = await fetchWithAuth('/api/devices/bulk-installed-apps?filter=user', {
          method: 'POST',
          body: JSON.stringify({ deviceIds: targetIds })
        });
        if (res.ok) {
          const data = await res.json();
          if (data.success && Array.isArray(data.applications)) {
            for (const app of data.applications) {
              if (!app.name) continue;
              const key = normalizeAppName(app.name);
              if (!appsMap.has(key)) {
                appsMap.set(key, { name: app.name, count: app.deviceCount || 1 });
              }
            }
          }
        }
      } catch (bulkErr) {
        console.warn('Bulk installed-apps fetch failed, trying fallback:', bulkErr);
      }

      // Strategy 2: individual device installed-apps endpoint
      if (appsMap.size === 0) {
        const batchSize = 10;
        for (let i = 0; i < targetIds.length; i += batchSize) {
          const batch = targetIds.slice(i, i + batchSize);
          const promises = batch.map(id =>
            fetchWithAuth(`/api/devices/${id}/installed-apps?filter=user`)
              .then(r => r.ok ? r.json() : null).catch(() => null)
          );
          const results = await Promise.allSettled(promises);
          for (const r of results) {
            if (r.status === 'fulfilled' && r.value?.success && Array.isArray(r.value.applications)) {
              for (const app of r.value.applications) {
                if (!app.name) continue;
                const key = normalizeAppName(app.name);
                if (!appsMap.has(key)) {
                  appsMap.set(key, { name: app.name, count: 0 });
                }
                appsMap.get(key).count++;
              }
            }
          }
        }
      }

      // Strategy 3: activity summaries
      if (appsMap.size === 0) {
        const promises = targetIds.slice(0, 20).map(id =>
          fetchWithAuth(`/api/devices/${id}/activity-summary`)
            .then(r => r.ok ? r.json() : null).catch(() => null)
        );
        const results = await Promise.allSettled(promises);
        for (const r of results) {
          if (r.status === 'fulfilled' && r.value?.summary?.applications) {
            for (const app of r.value.summary.applications.filter(Boolean)) {
              const key = normalizeAppName(app);
              if (!appsMap.has(key)) appsMap.set(key, { name: app, count: 0 });
              appsMap.get(key).count++;
            }
          }
        }
      }

      const items = Array.from(appsMap.values()).sort((a, b) => a.name.localeCompare(b.name));
      setAvailableAppItems(items);
      if (!silent) {
        if (items.length === 0) notifications.info('No applications reported from devices — make sure agents are online and have reported installed apps');
        else notifications.success(`Loaded ${items.length} applications from ${targetIds.length} device(s)`);
      }
    } catch (err) {
      if (!silent) notifications.error(err.message || 'Failed to load applications');
    } finally {
      setAppsLoading(false);
    }
  }, [notifications]);

  // Auto-load apps when selected devices change (debounced)
  useEffect(() => {
    if (selectedDevices.length === 0) return;
    const selKey = selectedDevices.slice().sort().join(',');
    if (appsLoadedForRef.current === selKey) return; // already loaded
    appsLoadedForRef.current = selKey;
    const timer = setTimeout(() => {
      loadAppsFromDevices(selectedDevices, true);
    }, 600);
    return () => clearTimeout(timer);
  }, [selectedDevices, loadAppsFromDevices]);

  // Start practical session
  const startPractical = async () => {
    if (!selectedDevices.length && !selectedLab) return notifications.warning('Select devices or a lab first');
    const appList = mode === 'whitelist' ? allowedApps : blockedApps;
    if (!appList.length) return notifications.warning(`Add at least one ${mode === 'whitelist' ? 'allowed' : 'blocked'} application`);

    setLoading(true);
    try {
      const expiresAt = durationMinutes > 0 ? new Date(Date.now() + durationMinutes * 60000).toISOString() : null;
      const name = practicalName || `Practical - ${new Date().toLocaleString()}`;

      const formData = new FormData();
      formData.append('name', name);
      if (selectedLab) formData.append('lab', selectedLab);
      formData.append('deviceIds', JSON.stringify(selectedDevices));
      formData.append('blockedApplications', JSON.stringify(mode === 'blocklist' ? appList : []));
      formData.append('allowedApplications', JSON.stringify(mode === 'whitelist' ? appList : []));
      formData.append('mode', mode);
      if (expiresAt) formData.append('expiresAt', expiresAt);
      if (practicalFile) formData.append('practicalFile', practicalFile);

      const res = await fetchWithAuth('/api/sessions', {
        method: 'POST',
        body: formData
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create session');
      notifications.success(data.message || 'Practical session started successfully!');

      // Clear form
      setPracticalFile(null);
      setPracticalName('');
      setTemplate('custom');
      setSetupStep(0);
      setPageTab(PAGE_TAB_SESSIONS);
      await fetchSessions();
      await fetchDevices();
    } catch (err) {
      notifications.error(err.message || 'Failed to start practical');
    } finally {
      setLoading(false);
    }
  };

  const stopSession = async (id) => {
    if (!confirm('Stop this practical session? Students will regain full app access and any unsaved work may not be auto-submitted.')) return;
    setLoading(true);
    try {
      const res = await fetchWithAuth(`/api/sessions/${id}/revoke`, {
        method: 'POST',
        body: JSON.stringify({})
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      notifications.success('Session stopped');
      fetchSessions();
      fetchDevices();
    } catch (e) {
      notifications.error(e.message || 'Failed to stop session');
    } finally {
      setLoading(false);
    }
  };

  const deleteSession = async (id) => {
    if (!confirm('Delete session permanently?')) return;
    setLoading(true);
    try {
      const res = await fetchWithAuth(`/api/sessions/${id}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      notifications.success('Session deleted');
      fetchSessions();
      fetchDevices();
    } catch (e) {
      notifications.error(e.message || 'Failed to delete session');
    } finally {
      setLoading(false);
    }
  };

  // Re-enforce: re-send blocklist/allowlist commands to all devices in a session
  const reEnforceSession = async (session) => {
    if (!session || !session._id) return;
    try {
      setLoading(true);
      // Use PUT to re-send the same session config to all devices
      const res = await fetchWithAuth(`/api/sessions/${session._id}`, {
        method: 'PUT',
        body: JSON.stringify({
          blockedApplications: session.blockedApplications || [],
          allowedApplications: session.allowedApplications || [],
          mode: session.mode || 'blocklist',
          expiresAt: session.expiresAt
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      notifications.success('Enforcement commands re-sent to all devices');
      fetchSessions();
    } catch (e) {
      notifications.error(e.message || 'Failed to re-enforce session');
    } finally {
      setLoading(false);
    }
  };

  const toggleApp = (appName) => {
    if (mode === 'whitelist') {
      setAllowedApps(prev => prev.includes(appName) ? prev.filter(a => a !== appName) : [...prev, appName]);
    } else {
      setBlockedApps(prev => prev.includes(appName) ? prev.filter(a => a !== appName) : [...prev, appName]);
    }
  };

  const addCustomApp = () => {
    const names = newAppInput.split(',').map(n => n.trim()).filter(Boolean);
    if (!names.length) return;
    if (mode === 'whitelist') {
      setAllowedApps(prev => Array.from(new Set([...prev, ...names])));
    } else {
      setBlockedApps(prev => Array.from(new Set([...prev, ...names])));
    }
    setNewAppInput('');
  };

  // Fetch submissions for a session
  const fetchSubmissions = useCallback(async (sessionId) => {
    setSubmissionsLoading(prev => ({ ...prev, [sessionId]: true }));
    try {
      const res = await fetchWithAuth(`/api/sessions/${sessionId}/submissions`);
      if (!res.ok) throw new Error('Failed');
      const data = await res.json();
      setSubmissionsData(prev => ({ ...prev, [sessionId]: data.submissions || [] }));
    } catch (e) {
      console.error('Failed to fetch submissions', e);
      setSubmissionsData(prev => ({ ...prev, [sessionId]: [] }));
    } finally {
      setSubmissionsLoading(prev => ({ ...prev, [sessionId]: false }));
    }
  }, []);

  // Toggle submissions panel for a session
  const toggleSubmissions = useCallback((sessionId) => {
    setSubmissionsOpen(prev => {
      const isOpen = !prev[sessionId];
      if (isOpen) fetchSubmissions(sessionId);
      return { ...prev, [sessionId]: isOpen };
    });
  }, [fetchSubmissions]);

  // Collect submissions — send request_submission command to all devices in a session
  const collectSubmissions = useCallback(async (sessionId) => {
    try {
      const res = await fetchWithAuth(`/api/sessions/${sessionId}/collect`, {
        method: 'POST'
      });
      if (!res.ok) throw new Error('Failed to collect submissions');
      const data = await res.json();
      notifications.success(`Submission request sent to ${data.devicesNotified} device(s)`);
      // Auto-open submissions panel after a short delay
      setTimeout(() => {
        fetchSubmissions(sessionId);
        setSubmissionsOpen(prev => ({ ...prev, [sessionId]: true }));
      }, 5000);
    } catch (e) {
      notifications.error(e.message || 'Failed to collect submissions');
    }
  }, [notifications, fetchSubmissions]);

  // Download submission via authenticated fetch (prevents auth bypass with plain href)
  const downloadSubmission = useCallback(async (sessionId, subId, filename) => {
    try {
      const res = await fetchWithAuth(`/api/sessions/${sessionId}/submissions/${subId}/download`);
      if (!res.ok) throw new Error('Download failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'submission';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
    } catch (e) {
      notifications.error(e.message || 'Failed to download submission');
    }
  }, [notifications]);

  // Download all submissions as zip via authenticated fetch
  const downloadAllSubmissions = useCallback(async (sessionId, sessionName) => {
    try {
      const res = await fetchWithAuth(`/api/sessions/${sessionId}/submissions/download-all`);
      if (!res.ok) throw new Error('Download failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(sessionName || 'session').replace(/[^a-zA-Z0-9_-]/g, '_')}_submissions.zip`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
    } catch (e) {
      notifications.error(e.message || 'Failed to download all submissions');
    }
  }, [notifications]);

  // Periodic session refresh — keeps countdowns and submission counts up to date
  useEffect(() => {
    if (sessions.some(s => s.active !== false)) {
      const interval = setInterval(fetchSessions, 15000); // every 15 seconds when active sessions exist
      return () => clearInterval(interval);
    }
  }, [sessions, fetchSessions]);

  // Format file size
  const formatSize = (bytes) => {
    if (!bytes) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const filteredDevices = devices
    .filter(d => !selectedLab || d.lab === selectedLab)
    .filter(d => {
      if (!deviceSearch) return true;
      const q = deviceSearch.toLowerCase();
      return (d.hostname || '').toLowerCase().includes(q) || (d.name || '').toLowerCase().includes(q) || (d.ip || d.ipAddress || '').toLowerCase().includes(q);
    });

  // Client-side system app filter applied to already-loaded items
  const filteredApps = useMemo(() => {
    let items = availableAppItems;
    if (hideSystemApps) items = items.filter(a => !isSystemApp(a.name));
    if (appSearch) items = items.filter(a => a.name.toLowerCase().includes(appSearch.toLowerCase()));
    return items;
  }, [availableAppItems, hideSystemApps, appSearch]);

  const activeApps = mode === 'whitelist' ? allowedApps : blockedApps;

  const activeSessions = sessions.filter(s => s.active !== false);
  const endedSessions = sessions.filter(s => s.active === false);

  const onlineDevicesInSelection = devices.filter(d => selectedDevices.includes(d._id) && d.isOnline).length;

  // Stepper labels
  const SETUP_STEPS = ['Select Lab & Devices', 'Configure Practical', 'Select Applications'];

  // Can proceed validation per step
  const canProceedStep = (step) => {
    if (step === 0) return selectedDevices.length > 0;
    if (step === 1) return true; // config is always valid
    if (step === 2) return activeApps.length > 0;
    return true;
  };

  return (
    <Box sx={{ p: { xs: 1, sm: 2, md: 3 }, maxWidth: 1400, mx: 'auto' }}>
      {/* Header */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4" fontWeight={700} sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>
            <ScienceIcon fontSize="large" color="primary" />
            Practicals
            <ContextualHelp tooltip="Set up practical sessions with app whitelisting/blocklisting for lab devices" />
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            Control which applications students can use during practical sessions
          </Typography>
        </Box>
        <Tooltip title="Refresh all data">
          <IconButton onClick={() => { fetchDevices(); fetchSessions(); }}><RefreshIcon /></IconButton>
        </Tooltip>
      </Box>

      {/* Page-level tabs: New Practical vs Active Sessions */}
      <Paper sx={{ mb: 3 }}>
        <Tabs
          value={pageTab}
          onChange={(_, v) => setPageTab(v)}
          variant="fullWidth"
          sx={{ borderBottom: 1, borderColor: 'divider' }}
        >
          <Tab
            icon={<AddIcon />}
            iconPosition="start"
            label="New Practical"
            sx={{ fontWeight: pageTab === 0 ? 700 : 400 }}
          />
          <Tab
            icon={
              <Badge badgeContent={activeSessions.length} color="success" max={99}>
                <ShieldIcon />
              </Badge>
            }
            iconPosition="start"
            label={`Active Sessions (${activeSessions.length})`}
            sx={{ fontWeight: pageTab === 1 ? 700 : 400 }}
          />
        </Tabs>
      </Paper>

      {/* ════════════════════════════════════════════════════════════ */}
      {/* TAB 0: NEW PRACTICAL SETUP — Step-based workflow           */}
      {/* ════════════════════════════════════════════════════════════ */}
      {pageTab === PAGE_TAB_SETUP && (
        <Box>
          {/* Stepper */}
          <Stepper activeStep={setupStep} alternativeLabel sx={{ mb: 3, overflowX: 'auto' }}>
            {SETUP_STEPS.map((label, idx) => (
              <Step key={label} completed={setupStep > idx}>
                <StepLabel
                  sx={{ cursor: 'pointer' }}
                  onClick={() => setSetupStep(idx)}
                >
                  {label}
                </StepLabel>
              </Step>
            ))}
          </Stepper>

          {/* ──────────────── STEP 0: Lab & Device Selection ──────────────── */}
          {setupStep === 0 && (
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" fontWeight={600} gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <LabIcon color="primary" /> Select Lab & Devices
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Choose a lab to automatically select all its devices, or manually pick individual devices.
              </Typography>
              <Divider sx={{ mb: 3 }} />

              {/* Lab Selection Buttons */}
              <Box sx={{ mb: 3 }}>
                <Typography variant="subtitle2" color="text.secondary" gutterBottom>
                  Quick Select by Lab
                </Typography>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                  <Chip
                    label="All Labs"
                    variant={selectedLab === '' ? 'filled' : 'outlined'}
                    color={selectedLab === '' ? 'primary' : 'default'}
                    onClick={() => {
                      setSelectedLab('');
                      setSelectedDevices(devices.map(d => d._id));
                    }}
                    icon={<SelectAllIcon />}
                    sx={{ fontWeight: selectedLab === '' ? 600 : 400, px: 1 }}
                  />
                  {labs.map(lab => {
                    const labDevices = devices.filter(d => d.lab === lab);
                    const onlineInLab = labDevices.filter(d => d.isOnline).length;
                    return (
                      <Chip
                        key={lab}
                        label={`${lab} (${onlineInLab}/${labDevices.length})`}
                        variant={selectedLab === lab ? 'filled' : 'outlined'}
                        color={selectedLab === lab ? 'primary' : 'default'}
                        onClick={() => setSelectedLab(lab)}
                        icon={<LabIcon />}
                        sx={{ fontWeight: selectedLab === lab ? 600 : 400, px: 1 }}
                      />
                    );
                  })}
                </Box>
              </Box>

              {/* Stats bar */}
              <Box sx={{ display: 'flex', gap: 3, mb: 2, p: 1.5, bgcolor: 'action.hover', borderRadius: 1 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <DeviceIcon fontSize="small" color="primary" />
                  <Typography variant="body2" fontWeight={600}>{selectedDevices.length} selected</Typography>
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'success.main' }} />
                  <Typography variant="body2">{onlineDevicesInSelection} online</Typography>
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: 'text.disabled' }} />
                  <Typography variant="body2">{selectedDevices.length - onlineDevicesInSelection} offline</Typography>
                </Box>
                <Box sx={{ flex: 1 }} />
                <ButtonGroup size="small" variant="outlined">
                  <Button onClick={() => setSelectedDevices(filteredDevices.map(d => d._id))} startIcon={<SelectAllIcon />}>All</Button>
                  <Button onClick={() => setSelectedDevices(filteredDevices.filter(d => d.isOnline).map(d => d._id))}>Online Only</Button>
                  <Button onClick={() => setSelectedDevices([])} startIcon={<DeselectIcon />}>None</Button>
                </ButtonGroup>
              </Box>

              {/* Search */}
              <TextField
                fullWidth size="small" sx={{ mb: 2 }}
                placeholder="Search devices by name, hostname, or IP..."
                value={deviceSearch}
                onChange={e => setDeviceSearch(e.target.value)}
                InputProps={{ startAdornment: <SearchIcon fontSize="small" sx={{ mr: 0.5, color: 'text.secondary' }} /> }}
              />

              {/* Device Grid */}
              <Box sx={{ maxHeight: 400, overflow: 'auto', border: '1px solid', borderColor: 'divider', borderRadius: 1, p: 1 }}>
                {filteredDevices.length === 0 && (
                  <Typography color="text.secondary" textAlign="center" sx={{ py: 4 }}>
                    {devices.length === 0 ? 'No devices registered yet' : 'No devices match your filter'}
                  </Typography>
                )}
                <Grid container spacing={1}>
                  {filteredDevices.map(d => {
                    const isSelected = selectedDevices.includes(d._id);
                    return (
                      <Grid item xs={12} sm={6} md={4} lg={3} key={d._id}>
                        <Card
                          variant="outlined"
                          sx={{
                            cursor: 'pointer',
                            borderColor: isSelected ? 'primary.main' : 'divider',
                            bgcolor: isSelected ? (theme) => alpha(theme.palette.primary.main, 0.06) : 'transparent',
                            '&:hover': { borderColor: 'primary.light', bgcolor: (theme) => alpha(theme.palette.primary.main, 0.03) },
                            transition: 'all 0.15s'
                          }}
                          onClick={() => setSelectedDevices(prev => prev.includes(d._id) ? prev.filter(x => x !== d._id) : [...prev, d._id])}
                        >
                          <CardContent sx={{ py: '8px !important', px: 1.5, display: 'flex', alignItems: 'center', gap: 1 }}>
                            <Checkbox checked={isSelected} size="small" sx={{ p: 0 }} tabIndex={-1} />
                            <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: d.isOnline ? 'success.main' : 'text.disabled', flexShrink: 0 }} />
                            <Box sx={{ flex: 1, minWidth: 0 }}>
                              <Typography variant="body2" fontWeight={500} noWrap>
                                {d.hostname || d.name || d._id.slice(0, 12)}
                              </Typography>
                              <Typography variant="caption" color="text.secondary" noWrap>
                                {d.ip || d.ipAddress || '—'} {d.lab ? `• ${d.lab}` : ''}
                              </Typography>
                            </Box>
                          </CardContent>
                        </Card>
                      </Grid>
                    );
                  })}
                </Grid>
              </Box>

              {/* Step navigation */}
              <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 3 }}>
                <Button
                  variant="contained"
                  endIcon={<ArrowForwardIcon />}
                  onClick={() => setSetupStep(1)}
                  disabled={!canProceedStep(0)}
                  size="large"
                >
                  Next: Configure Practical
                </Button>
              </Box>
            </Paper>
          )}

          {/* ──────────────── STEP 1: Configure Practical ──────────────── */}
          {setupStep === 1 && (
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" fontWeight={600} gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <SettingsIcon color="primary" /> Configure Practical
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Set the name, template, duration, and enforcement mode.
              </Typography>
              <Divider sx={{ mb: 3 }} />

              {/* Selected devices summary chip */}
              <Alert severity="info" icon={<DeviceIcon />} sx={{ mb: 3 }}>
                {selectedDevices.length} device(s) selected
                {selectedLab ? ` from ${selectedLab}` : ''}
                {' • '}{onlineDevicesInSelection} online
              </Alert>

              <Grid container spacing={2}>
                <Grid item xs={12} sm={6}>
                  <TextField
                    fullWidth
                    label="Practical Name"
                    value={practicalName}
                    onChange={e => setPracticalName(e.target.value)}
                    placeholder="e.g., DSA Lab - Week 3"
                  />
                </Grid>
                <Grid item xs={12} sm={6}>
                  <FormControl fullWidth>
                    <InputLabel>Template</InputLabel>
                    <Select value={template} label="Template" onChange={e => setTemplate(e.target.value)}>
                      {PRACTICAL_TEMPLATES.map(t => (
                        <MenuItem key={t.id} value={t.id}>{t.name}</MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                </Grid>
                <Grid item xs={12} sm={6}>
                  <TextField
                    fullWidth
                    type="number"
                    label="Duration (minutes)"
                    value={durationMinutes}
                    onChange={e => setDurationMinutes(Number(e.target.value) || 0)}
                    inputProps={{ min: 0, max: 480 }}
                    helperText="0 = no time limit"
                  />
                </Grid>
                <Grid item xs={12} sm={6}>
                  <Box sx={{ display: 'flex', alignItems: 'center', height: '100%', gap: 1, p: 1, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
                    <BlockIcon fontSize="small" color={mode === 'blocklist' ? 'error' : 'disabled'} />
                    <Typography variant="body2" color={mode === 'blocklist' ? 'error.main' : 'text.secondary'} fontWeight={mode === 'blocklist' ? 600 : 400}>
                      Block
                    </Typography>
                    <Switch checked={mode === 'whitelist'} onChange={e => setMode(e.target.checked ? 'whitelist' : 'blocklist')} color="success" />
                    <AllowIcon fontSize="small" color={mode === 'whitelist' ? 'success' : 'disabled'} />
                    <Typography variant="body2" color={mode === 'whitelist' ? 'success.main' : 'text.secondary'} fontWeight={mode === 'whitelist' ? 600 : 400}>
                      Whitelist
                    </Typography>
                  </Box>
                </Grid>
              </Grid>

              {/* Mode explanation */}
              <Alert severity={mode === 'whitelist' ? 'success' : 'warning'} sx={{ mt: 2 }} icon={mode === 'whitelist' ? <AllowIcon /> : <BlockIcon />}>
                {mode === 'whitelist'
                  ? 'Whitelist Mode: Only selected apps will be allowed. Everything else will be blocked.'
                  : 'Blocklist Mode: Selected apps will be blocked. Everything else remains accessible.'}
              </Alert>

              {/* File Distribution */}
              <Box sx={{ mt: 3, p: 2, border: '1px dashed', borderColor: practicalFile ? 'primary.main' : 'divider', borderRadius: 1, bgcolor: practicalFile ? (theme) => alpha(theme.palette.primary.main, 0.04) : 'transparent' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                  <AttachFileIcon fontSize="small" color={practicalFile ? 'primary' : 'action'} />
                  <Typography variant="subtitle2">Distribute File to Students (optional)</Typography>
                </Box>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
                  Upload a file (ZIP, PDF, code template) — it will be auto-downloaded and extracted on every student device.
                </Typography>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <Button variant="outlined" component="label" size="small" startIcon={<UploadIcon />}>
                    {practicalFile ? 'Change File' : 'Choose File'}
                    <input type="file" hidden onChange={e => setPracticalFile(e.target.files?.[0] || null)} />
                  </Button>
                  {practicalFile && (
                    <Chip
                      label={`${practicalFile.name} (${formatSize(practicalFile.size)})`}
                      onDelete={() => setPracticalFile(null)}
                      size="small"
                      color="primary"
                      variant="outlined"
                      icon={<AttachFileIcon />}
                    />
                  )}
                </Box>
              </Box>

              {/* Step navigation */}
              <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 3 }}>
                <Button variant="outlined" startIcon={<ArrowBackIcon />} onClick={() => setSetupStep(0)}>
                  Back: Lab & Devices
                </Button>
                <Button variant="contained" endIcon={<ArrowForwardIcon />} onClick={() => setSetupStep(2)} size="large">
                  Next: Select Applications
                </Button>
              </Box>
            </Paper>
          )}

          {/* ──────────────── STEP 2: Application Selection ──────────────── */}
          {setupStep === 2 && (
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" fontWeight={600} gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <AppIcon color="primary" />
                {mode === 'whitelist' ? 'Select Allowed Applications' : 'Select Applications to Block'}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                {mode === 'whitelist'
                  ? 'Pick the applications students are allowed to use. Everything else will be blocked.'
                  : 'Pick the applications to block. Everything else remains accessible.'}
              </Typography>
              <Divider sx={{ mb: 2 }} />

              {/* Summary chips */}
              <Box sx={{ display: 'flex', gap: 1, mb: 2, flexWrap: 'wrap' }}>
                <Chip icon={<DeviceIcon />} label={`${selectedDevices.length} devices`} size="small" variant="outlined" />
                {selectedLab && <Chip icon={<LabIcon />} label={selectedLab} size="small" variant="outlined" color="primary" />}
                {practicalName && <Chip label={practicalName} size="small" variant="outlined" />}
                {durationMinutes > 0 && <Chip icon={<TimerIcon />} label={`${durationMinutes} min`} size="small" variant="outlined" />}
                <Chip
                  icon={mode === 'whitelist' ? <AllowIcon /> : <BlockIcon />}
                  label={mode === 'whitelist' ? 'Whitelist' : 'Blocklist'}
                  size="small"
                  color={mode === 'whitelist' ? 'success' : 'warning'}
                  variant="outlined"
                />
              </Box>

              {/* Currently selected apps */}
              <Box sx={{ mb: 3 }}>
                <Typography variant="subtitle2" gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  {mode === 'whitelist' ? <AllowIcon fontSize="small" color="success" /> : <BlockIcon fontSize="small" color="error" />}
                  {mode === 'whitelist' ? `Allowed Applications (${activeApps.length})` : `Blocked Applications (${activeApps.length})`}
                </Typography>
                <Box sx={{
                  display: 'flex', flexWrap: 'wrap', gap: 0.5, minHeight: 48, p: 1.5,
                  border: '2px dashed', borderColor: activeApps.length > 0 ? (mode === 'whitelist' ? 'success.main' : 'error.main') : 'divider',
                  borderRadius: 1, bgcolor: activeApps.length > 0 ? (mode === 'whitelist' ? 'success.50' : 'error.50') : 'transparent'
                }}>
                  {activeApps.length === 0 && (
                    <Typography variant="body2" color="text.secondary" sx={{ alignSelf: 'center' }}>
                      No apps selected — choose from below or type manually
                    </Typography>
                  )}
                  {activeApps.map(app => (
                    <Chip
                      key={app}
                      label={app}
                      color={mode === 'whitelist' ? 'success' : 'error'}
                      variant="outlined"
                      onDelete={() => toggleApp(app)}
                      icon={mode === 'whitelist' ? <AllowIcon /> : <BlockIcon />}
                      size="small"
                    />
                  ))}
                </Box>
              </Box>

              {/* Add custom app */}
              <Box sx={{ display: 'flex', gap: 1, mb: 3 }}>
                <TextField
                  fullWidth size="small"
                  label="Add app manually (comma-separated)"
                  value={newAppInput}
                  onChange={e => setNewAppInput(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustomApp(); } }}
                  placeholder="e.g., Visual Studio Code, Chrome, Notepad++"
                />
                <Button variant="contained" startIcon={<AddIcon />} onClick={addCustomApp} disabled={!newAppInput.trim()}>Add</Button>
              </Box>

              {/* Applications from devices */}
              <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
                {/* Toolbar */}
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', p: 1.5, bgcolor: 'action.hover', flexWrap: 'wrap', gap: 1 }}>
                  <Typography variant="subtitle2" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                    <AppIcon fontSize="small" />
                    Available on Devices ({filteredApps.length})
                    {appsLoading && <CircularProgress size={16} sx={{ ml: 1 }} />}
                  </Typography>
                  <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Button
                      size="small"
                      variant="outlined"
                      startIcon={<RefreshIcon />}
                      onClick={() => loadAppsFromDevices(selectedDevices.length > 0 ? selectedDevices : devices.map(d => d._id))}
                      disabled={appsLoading}
                    >
                      Reload Apps
                    </Button>
                    <ButtonGroup size="small" variant="outlined">
                      <Button
                        onClick={() => {
                          const allNames = filteredApps.map(a => a.name);
                          if (mode === 'whitelist') setAllowedApps(prev => Array.from(new Set([...prev, ...allNames])));
                          else setBlockedApps(prev => Array.from(new Set([...prev, ...allNames])));
                        }}
                        startIcon={<SelectAllIcon />}
                      >
                        Select All
                      </Button>
                      <Button
                        onClick={() => { if (mode === 'whitelist') setAllowedApps([]); else setBlockedApps([]); }}
                        startIcon={<DeselectIcon />}
                      >
                        Clear All
                      </Button>
                    </ButtonGroup>
                  </Box>
                </Box>

                {/* Search & filter bar */}
                <Box sx={{ display: 'flex', gap: 1, p: 1.5, alignItems: 'center', borderBottom: '1px solid', borderColor: 'divider' }}>
                  <TextField
                    size="small"
                    placeholder="Search applications..."
                    value={appSearch}
                    onChange={e => setAppSearch(e.target.value)}
                    sx={{ flex: 1 }}
                    InputProps={{ startAdornment: <SearchIcon fontSize="small" sx={{ mr: 0.5, color: 'text.secondary' }} /> }}
                  />
                  <FormControlLabel
                    control={<Checkbox checked={hideSystemApps} onChange={e => setHideSystemApps(e.target.checked)} size="small" />}
                    label={<Typography variant="caption">Hide system apps</Typography>}
                  />
                </Box>

                {/* App grid */}
                <Box sx={{ maxHeight: 400, overflow: 'auto', p: 1.5 }}>
                  {appsLoading && availableAppItems.length === 0 ? (
                    <Box sx={{ textAlign: 'center', py: 4 }}>
                      <CircularProgress size={32} />
                      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Loading applications from devices...</Typography>
                    </Box>
                  ) : filteredApps.length === 0 ? (
                    <Box sx={{ textAlign: 'center', py: 4 }}>
                      <AppIcon sx={{ fontSize: 40, color: 'text.disabled' }} />
                      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                        {availableAppItems.length === 0
                          ? 'No applications loaded yet — make sure agents are online and have reported installed apps'
                          : 'No applications match your search'}
                      </Typography>
                    </Box>
                  ) : (
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                      {filteredApps.map(item => {
                        const isSelected = activeApps.includes(item.name);
                        return (
                          <Chip
                            key={item.name}
                            label={`${item.name}${item.count > 1 ? ` (${item.count})` : ''}`}
                            color={isSelected ? (mode === 'whitelist' ? 'success' : 'error') : 'default'}
                            variant={isSelected ? 'filled' : 'outlined'}
                            onClick={() => toggleApp(item.name)}
                            clickable
                            icon={isSelected ? <DoneIcon /> : undefined}
                            size="small"
                          />
                        );
                      })}
                    </Box>
                  )}
                </Box>
              </Box>

              {/* Step navigation + Start */}
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mt: 3 }}>
                <Button variant="outlined" startIcon={<ArrowBackIcon />} onClick={() => setSetupStep(1)}>
                  Back: Configure
                </Button>
                <Button
                  variant="contained"
                  color={mode === 'whitelist' ? 'success' : 'primary'}
                  size="large"
                  startIcon={loading ? <CircularProgress size={20} color="inherit" /> : <StartIcon />}
                  onClick={startPractical}
                  disabled={loading || activeApps.length === 0}
                  sx={{ px: 4, py: 1.2, fontWeight: 700, fontSize: '1rem' }}
                >
                  {loading ? 'Starting...' : `Start Practical (${activeApps.length} apps)`}
                </Button>
              </Box>
            </Paper>
          )}
        </Box>
      )}

      {/* ════════════════════════════════════════════════════════════ */}
      {/* TAB 1: ACTIVE / PAST SESSIONS                              */}
      {/* ════════════════════════════════════════════════════════════ */}
      {pageTab === PAGE_TAB_SESSIONS && (
        <Box>
          {/* Active Sessions */}
          {activeSessions.length > 0 && (
            <Box sx={{ mb: 3 }}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                <Typography variant="h6" fontWeight={600} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <ShieldIcon color="success" /> Active Sessions ({activeSessions.length})
                </Typography>
                <Tooltip title="Refresh sessions">
                  <IconButton size="small" onClick={fetchSessions}><RefreshIcon fontSize="small" /></IconButton>
                </Tooltip>
              </Box>
              <Stack spacing={2}>
                {activeSessions.map(s => renderSessionCard(s, true))}
              </Stack>
            </Box>
          )}

          {activeSessions.length === 0 && (
            <Paper sx={{ p: 4, textAlign: 'center', mb: 3 }}>
              <ScienceIcon sx={{ fontSize: 56, color: 'text.disabled' }} />
              <Typography color="text.secondary" sx={{ mt: 1, mb: 2 }}>No active practical sessions</Typography>
              <Button variant="contained" startIcon={<AddIcon />} onClick={() => { setPageTab(PAGE_TAB_SETUP); setSetupStep(0); }}>
                Start New Practical
              </Button>
            </Paper>
          )}

          {/* Ended Sessions */}
          {endedSessions.length > 0 && (
            <Box>
              <Typography variant="h6" fontWeight={600} sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 1, color: 'text.secondary' }}>
                <ShieldOutlinedIcon /> Past Sessions ({endedSessions.length})
              </Typography>
              <Stack spacing={1.5}>
                {endedSessions.slice(0, 10).map(s => renderSessionCard(s, false))}
                {endedSessions.length > 10 && (
                  <Typography variant="caption" color="text.secondary" textAlign="center">
                    Showing 10 of {endedSessions.length} past sessions
                  </Typography>
                )}
              </Stack>
            </Box>
          )}
        </Box>
      )}

      {/* Live Monitor Grid Dialog */}
      {monitorSession && (
        <LiveMonitorGrid
          open={!!monitorSession}
          onClose={() => setMonitorSession(null)}
          session={monitorSession}
          devices={devices}
        />
      )}
    </Box>
  );

  // ─── Session Card Renderer ──────────────────────────────────────────────────
  function renderSessionCard(s, isActive) {
    const deviceCount = (s.deviceIds && s.deviceIds.length > 0) ? s.deviceIds.length : devices.filter(d => s.lab && d.lab === s.lab).length;
    const isExpanded = expandedSessions.includes(s._id);
    let timeLeft = null;
    let timeLeftPct = 100;
    if (s.expiresAt) {
      const rem = new Date(s.expiresAt).getTime() - currentTime;
      const total = s.createdAt ? (new Date(s.expiresAt).getTime() - new Date(s.createdAt).getTime()) : 0;
      if (rem <= 0) { timeLeft = 'Expired'; timeLeftPct = 0; }
      else {
        const mins = Math.floor(rem / 60000);
        const secs = Math.floor((rem % 60000) / 1000);
        timeLeft = `${mins}:${String(secs).padStart(2, '0')}`;
        timeLeftPct = total > 0 ? Math.round((rem / total) * 100) : 100;
      }
    }

    const sessionDeviceIds = (s.deviceIds && s.deviceIds.length > 0) ? s.deviceIds : devices.filter(d => s.lab && d.lab === s.lab).map(d => d._id);
    const onlineCount = devices.filter(d => sessionDeviceIds.includes(d._id) && d.isOnline).length;

    return (
      <Card key={s._id} variant="outlined" sx={{
        borderColor: isActive ? 'success.main' : 'divider',
        borderWidth: isActive ? 2 : 1,
        opacity: isActive ? 1 : 0.7,
        position: 'relative',
        overflow: 'visible'
      }}>
        {isActive && (
          <Box sx={{
            position: 'absolute', top: 0, left: 0, right: 0, height: 3,
            background: s.mode === 'whitelist'
              ? 'linear-gradient(90deg, #2e7d32, #4caf50)'
              : 'linear-gradient(90deg, #ed6c02, #ff9800)',
            borderRadius: '4px 4px 0 0'
          }} />
        )}
        <CardContent sx={{ pb: '12px !important' }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 1 }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                {isActive ? <ShieldIcon fontSize="small" color="success" /> : <ShieldOutlinedIcon fontSize="small" color="disabled" />}
                <Typography variant="subtitle1" fontWeight={600} noWrap>{s.name || s.lab || 'Session'}</Typography>
              </Box>
              <Box sx={{ display: 'flex', gap: 1, mt: 0.5, flexWrap: 'wrap', alignItems: 'center' }}>
                <Chip icon={<DeviceIcon />} label={`${onlineCount}/${deviceCount} online`} size="small" variant="outlined"
                  color={onlineCount === deviceCount ? 'success' : onlineCount > 0 ? 'warning' : 'default'} />
                {s.mode && (
                  <Chip icon={s.mode === 'whitelist' ? <AllowIcon /> : <BlockIcon />}
                    label={s.mode === 'whitelist' ? 'Whitelist' : 'Blocklist'} size="small"
                    color={s.mode === 'whitelist' ? 'success' : 'warning'} variant="outlined" />
                )}
                {!isActive && <Chip label="Ended" size="small" color="default" variant="filled" />}
                {isActive && <Chip label="Enforcing" size="small" color="success" variant="filled" icon={<EnforceIcon />} />}
                {s.practicalFile?.originalName && (
                  <Chip icon={<AttachFileIcon />} label={s.practicalFile.originalName} size="small" color="info" variant="outlined" />
                )}
                {(s.submissions || []).length > 0 && (
                  <Chip icon={<SubmissionIcon />} label={`${s.submissions.length} submitted`} size="small" color="secondary" variant="outlined" />
                )}
                {timeLeft && (
                  <Chip icon={<TimerIcon />} label={timeLeft} size="small"
                    color={timeLeft === 'Expired' ? 'error' : timeLeftPct < 20 ? 'warning' : 'info'}
                    variant={timeLeftPct < 10 ? 'filled' : 'outlined'} />
                )}
              </Box>
              {isActive && s.expiresAt && timeLeft !== 'Expired' && (
                <LinearProgress variant="determinate" value={timeLeftPct}
                  color={timeLeftPct < 20 ? 'warning' : 'success'}
                  sx={{ mt: 1, height: 4, borderRadius: 2 }} />
              )}
              {/* App chips */}
              {(() => {
                const appList = s.mode === 'whitelist' ? (s.allowedApplications || []) : (s.blockedApplications || []);
                return appList.length > 0 && (
                  <Box sx={{ mt: 1, display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
                    {appList.slice(0, 6).map(a => (
                      <Chip key={a} label={a} size="small" color={s.mode === 'whitelist' ? 'success' : 'error'}
                        variant="outlined" sx={{ fontSize: '0.7rem', height: 22 }} />
                    ))}
                    {appList.length > 6 && (
                      <Chip label={`+${appList.length - 6} more`} size="small" variant="outlined" sx={{ fontSize: '0.7rem', height: 22 }} />
                    )}
                  </Box>
                );
              })()}
              {s.createdAt && (
                <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
                  Started {new Date(s.createdAt).toLocaleString()}
                </Typography>
              )}
            </Box>
            <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              {isActive && (
                <Tooltip title="Re-enforce: re-send block/allow commands to all devices">
                  <IconButton size="small" color="warning" onClick={() => reEnforceSession(s)} disabled={loading}>
                    <ReEnforceIcon />
                  </IconButton>
                </Tooltip>
              )}
              <Tooltip title="Monitor All Screens">
                <IconButton size="small" color="primary" onClick={() => setMonitorSession(s)}>
                  <GridViewIcon />
                </IconButton>
              </Tooltip>
              <Tooltip title={submissionsOpen[s._id] ? 'Hide Submissions' : 'View Submissions'}>
                <IconButton size="small" color="secondary" onClick={() => toggleSubmissions(s._id)}>
                  <Badge badgeContent={(s.submissions || []).length} color="secondary" max={99}>
                    <SubmissionIcon />
                  </Badge>
                </IconButton>
              </Tooltip>
              {isActive && (
                <Tooltip title="Collect submissions from all students now">
                  <IconButton size="small" color="info" onClick={() => collectSubmissions(s._id)}>
                    <UploadIcon />
                  </IconButton>
                </Tooltip>
              )}
              <Tooltip title="Show devices">
                <IconButton size="small" onClick={() => setExpandedSessions(prev => prev.includes(s._id) ? prev.filter(x => x !== s._id) : [...prev, s._id])}>
                  {isExpanded ? <VisibilityOffIcon /> : <VisibilityIcon />}
                </IconButton>
              </Tooltip>
              {isActive && (
                <Tooltip title="Stop session">
                  <IconButton size="small" color="error" onClick={() => stopSession(s._id)}>
                    <StopIcon />
                  </IconButton>
                </Tooltip>
              )}
              <Tooltip title="Delete session">
                <IconButton size="small" color="warning" onClick={() => deleteSession(s._id)}>
                  <DeleteIcon />
                </IconButton>
              </Tooltip>
            </Box>
          </Box>

          {isExpanded && (
            <Box sx={{ mt: 2, p: 1.5, bgcolor: 'action.hover', borderRadius: 1 }}>
              <Typography variant="caption" color="text.secondary" fontWeight={600} sx={{ mb: 1, display: 'block' }}>
                Devices in session ({onlineCount}/{deviceCount} online)
              </Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                {(() => {
                  const ids = (s.deviceIds && s.deviceIds.length > 0) ? s.deviceIds : devices.filter(d => s.lab && d.lab === s.lab).map(d => d._id);
                  const devs = devices.filter(d => ids.includes(d._id));
                  return devs.length === 0
                    ? <Typography variant="caption" color="text.secondary">No devices found</Typography>
                    : devs.map(d => (
                      <Chip
                        key={d._id}
                        label={d.hostname || d.name || d._id.slice(0, 8)}
                        size="small"
                        variant={d.isOnline ? 'filled' : 'outlined'}
                        color={d.isOnline ? 'success' : 'default'}
                        icon={<Box component="span" sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: d.isOnline ? 'success.main' : 'text.disabled', ml: '8px !important' }} />}
                        sx={{ fontSize: '0.7rem' }}
                      />
                    ));
                })()}
              </Box>
            </Box>
          )}

          {/* Submissions Panel */}
          <Collapse in={submissionsOpen[s._id]}>
            <Box sx={{ mt: 2, p: 1.5, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                <Typography variant="subtitle2" fontWeight={600}>
                  Student Submissions ({(submissionsData[s._id] || []).length})
                </Typography>
                <Box sx={{ display: 'flex', gap: 0.5 }}>
                  <Tooltip title="Refresh submissions">
                    <IconButton size="small" onClick={() => fetchSubmissions(s._id)} disabled={submissionsLoading[s._id]}>
                      {submissionsLoading[s._id] ? <CircularProgress size={16} /> : <RefreshIcon fontSize="small" />}
                    </IconButton>
                  </Tooltip>
                  {(submissionsData[s._id] || []).length > 0 && (
                    <Button size="small" variant="contained" startIcon={<ZipIcon />}
                      onClick={() => downloadAllSubmissions(s._id, s.name)}>
                      Download All (.zip)
                    </Button>
                  )}
                </Box>
              </Box>

              {submissionsLoading[s._id] && <LinearProgress sx={{ mb: 1 }} />}

              {(submissionsData[s._id] || []).length === 0 && !submissionsLoading[s._id] && (
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', textAlign: 'center', py: 2 }}>
                  No submissions yet.
                </Typography>
              )}

              {(submissionsData[s._id] || []).length > 0 && (
                <Box sx={{ maxHeight: 300, overflow: 'auto' }}>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell sx={{ fontWeight: 600, fontSize: '0.75rem' }}>Student</TableCell>
                        <TableCell sx={{ fontWeight: 600, fontSize: '0.75rem' }}>Device</TableCell>
                        <TableCell sx={{ fontWeight: 600, fontSize: '0.75rem' }}>File</TableCell>
                        <TableCell sx={{ fontWeight: 600, fontSize: '0.75rem' }}>Size</TableCell>
                        <TableCell sx={{ fontWeight: 600, fontSize: '0.75rem' }}>Time</TableCell>
                        <TableCell sx={{ fontWeight: 600, fontSize: '0.75rem' }} align="right">Action</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {(submissionsData[s._id] || []).map(sub => (
                        <TableRow key={sub._id} hover>
                          <TableCell sx={{ fontSize: '0.75rem' }}>{sub.studentName || '—'}</TableCell>
                          <TableCell sx={{ fontSize: '0.75rem' }}>{sub.deviceName || (sub.deviceId || '').slice(0, 8) || '—'}</TableCell>
                          <TableCell sx={{ fontSize: '0.75rem', maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {sub.originalName || '—'}
                          </TableCell>
                          <TableCell sx={{ fontSize: '0.75rem' }}>{formatSize(sub.size)}</TableCell>
                          <TableCell sx={{ fontSize: '0.75rem' }}>{sub.submittedAt ? new Date(sub.submittedAt).toLocaleTimeString() : '—'}</TableCell>
                          <TableCell align="right">
                            <Tooltip title="Download">
                              <IconButton size="small" onClick={() => downloadSubmission(s._id, sub._id, sub.originalName)}>
                                <DownloadIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </Box>
              )}
            </Box>
          </Collapse>
        </CardContent>
      </Card>
    );
  }
}
