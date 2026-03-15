import React, { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { useNavigate, useLocation, Routes, Route } from 'react-router-dom';
import RoleGuard from '../components/RoleGuard';
import {
  Toolbar, Typography, IconButton, Drawer, List, ListItemIcon, ListItemText,
  Box, Card, CardContent, Chip, Button, Divider,
  Dialog, DialogTitle, DialogContent, DialogActions,
  Snackbar, DialogContentText, TextField,
  Switch, Avatar, Tooltip, ListItemButton, Tab, CircularProgress,
  Grid,
} from '@mui/material';

// Contexts
import { useDevices } from '../contexts/DeviceContext';
import { useAuth } from '../contexts/AuthContext';
import { useNotifications } from '../contexts/NotificationContext';

// Page imports
import ActivityLog from './ActivityLog';
import SettingsPage from './SettingsPage';
import ReportsPage from './ReportsPage';
import SecurityPage from './SecurityPage';
import UserManagement from './UserManagement';
import MCQTestsPage from './MCQTestsPage';
import LabsPage from './LabsPage';
import ExamModePage from './ExamModePage';
import PracticalsPage from './PracticalsPage';
import FileDistributionPage from './FileDistributionPage';
import RecentDevicesModal from './RecentDevicesModal';

// Enterprise components (lazy-loaded)
const FloorPlanDesigner = lazy(() => import('../components/enterprise/FloorPlanDesigner'));
const SystemHealthDashboard = lazy(() => import('../components/enterprise/SystemHealthDashboard'));
const WebTerminal = lazy(() => import('../components/enterprise/WebTerminal'));
const EnterpriseDashboard = lazy(() => import('../components/enterprise/EnterpriseDashboard'));

// Shared components
import BulkActionsToolbar from '../components/BulkActionsToolbar';
import ErrorBoundary from '../components/ErrorBoundary';
import GroupManagementDialog from '../components/GroupManagementDialog';
import ReportExportModal from '../components/ReportExportModal';
import ScreenViewingModal from '../components/ScreenViewingModal';
import ConfirmActionModal from '../components/ConfirmActionModal';
import MFASettingsModal from '../components/MFASettingsModal';
import BroadcastModal from '../components/BroadcastModal';
import useSFUBroadcast from '../hooks/useSFUBroadcast';
import { privacyShield } from '../components/PrivacyShield';
import tokenStore from '../services/tokenStore';

// Extracted sub-components (decomposed from this file)
import DeviceDetailsModal from '../components/DeviceDetailsModal';
import BroadcastMessageModal from '../components/BroadcastMessageModal';
import DashboardMain from '../components/DashboardMain';
import RestoreDialog from '../components/RestoreDialog';
import AgentSettingsModal from '../components/AgentSettingsModal';
import NetworkMonitoringModal from '../components/NetworkMonitoringModal';

// Utilities
import { fetchWithAuth } from '../utils/fetchWithAuth';
import { getErrorMessage, logError } from '../utils/errorHandling';
import thumbnailService from '../services/thumbnailService';

import { useTheme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';

// Icons used by DashboardShell
import DashboardIcon from '@mui/icons-material/Dashboard';
import ListAltIcon from '@mui/icons-material/ListAlt';
import SettingsIcon from '@mui/icons-material/Settings';
import ComputerIcon from '@mui/icons-material/Computer';
import LogoutIcon from '@mui/icons-material/Logout';
import MeetingRoomIcon from '@mui/icons-material/MeetingRoom';
import GroupWorkIcon from '@mui/icons-material/GroupWork';
import PeopleIcon from '@mui/icons-material/People';
import StopScreenShareIcon from '@mui/icons-material/StopScreenShare';
import SecurityIcon from '@mui/icons-material/Security';
import SchoolIcon from '@mui/icons-material/School';
import SpeedIcon from '@mui/icons-material/Speed';
import DataUsageIcon from '@mui/icons-material/DataUsage';
import RefreshIcon from '@mui/icons-material/Refresh';
import DownloadIcon from '@mui/icons-material/Download';
import OfflineIcon from '@mui/icons-material/WifiOff';
import AssessmentIcon from '@mui/icons-material/Assessment';
import QuizIcon from '@mui/icons-material/Quiz';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorIcon from '@mui/icons-material/Error';
import HistoryIcon from '@mui/icons-material/History';
import Brightness4Icon from '@mui/icons-material/Brightness4';
import Brightness7Icon from '@mui/icons-material/Brightness7';
import StorageIcon from '@mui/icons-material/Storage';
import CastIcon from '@mui/icons-material/Cast';
import CloudUploadIcon from '@mui/icons-material/CloudUpload';
import RestoreIcon from '@mui/icons-material/RestartAlt';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import BlockIcon from '@mui/icons-material/Block';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import MenuIcon from '@mui/icons-material/Menu';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import VpnKeyIcon from '@mui/icons-material/VpnKey';
import LockOpenIcon from '@mui/icons-material/LockOpen';
import HelpGuide from '../components/HelpGuide';


const SIDEBAR_WIDTH = 280;

function DashboardShell({ mode, onModeToggle }) {
  const navigate = useNavigate();
  const location = useLocation();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleNav = useCallback((path) => {
    navigate(path);
    if (isMobile) setMobileOpen(false);
  }, [navigate, isMobile]);
  
  // Use Context API
  const { user, role, logout } = useAuth();
  const { devices, selectedDevices, selectDevice: _selectDevice, clearSelection: _clearSelection, fetchDevices, refreshDevices, updateDeviceLocal: _updateDeviceLocal } = useDevices();
  const { success, error, warning, info } = useNotifications();
  
  const [selectedDevice, setSelectedDevice] = useState(null);
  const [selected, setSelected] = useState(selectedDevices);
  const [showBroadcastModal, setShowBroadcastModal] = useState(false);
  const [broadcastActive, setBroadcastActive] = useState(false);
  const [broadcastSessionId, setBroadcastSessionId] = useState(null);
  const [broadcastExitPin, setBroadcastExitPin] = useState(null);
  const [showPinVisible, setShowPinVisible] = useState(false);
  const [showScreenSharingModal, setShowScreenSharingModal] = useState(false);

  // SFU broadcast hook — primary path for teacher screen sharing
  const sfu = useSFUBroadcast();
  const [sfuStarting, setSfuStarting] = useState(false);
  const [autoConnect, setAutoConnect] = useState(true); // Auto-connect agents to broadcast
  const [showScreenViewingModal, setShowScreenViewingModal] = useState(false);
  const [showStopConfirm, setShowStopConfirm] = useState(false);
  
  // MFA Settings Modal
  const [showMFAModal, setShowMFAModal] = useState(false);

  const [showNetworkModal, setShowNetworkModal] = useState(false);
  const [showHelpGuide, setShowHelpGuide] = useState(false);
  const [showRecentDevicesModal, setShowRecentDevicesModal] = useState(false);
  const [showReportExportModal, setShowReportExportModal] = useState(false);
  // Block Websites dialog for all devices
  const [showBlockWebsitesDialog, setShowBlockWebsitesDialog] = useState(false);
  const [blockWebsitesInput, setBlockWebsitesInput] = useState('');
  const [blockWebsitesLoading, setBlockWebsitesLoading] = useState(false);
  // Confirmation modal for dangerous commands
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingCommand, setPendingCommand] = useState(null);
  const [systemStats, setSystemStats] = useState({
    totalDevices: 0,
    onlineDevices: 0,
    offlineDevices: 0,
    averageCPU: 0,
    averageMemory: 0
  });
  
  // Add missing state variables for DashboardMain
  const [labFilter, setLabFilter] = useState('');
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState('');
  const [labs, setLabs] = useState([]);
  
  // Device groups state
  const [deviceGroups, setDeviceGroups] = useState([]);
  const [showGroupManagement, setShowGroupManagement] = useState(false);
  
  // Exam Mode toggle state
  const [examModeEnabled, setExamModeEnabled] = useState(false);
  const [examModeLoading, setExamModeLoading] = useState(false);
  const [examSettings, setExamSettings] = useState({
    disableTaskManager: true,
    disablePrinting: true,
    blockAltTab: true,
    blockUsb: true,
    blockInternet: true,
  });

  const [confirmation, setConfirmation] = useState({
    open: false,
    title: '',
    description: '',
    onConfirm: () => {},
  });

  // New UI states for restore dialog and agent settings
  const [restoreDialogOpen, setRestoreDialogOpen] = useState(false);
  const [restoreTargetDevice, setRestoreTargetDevice] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Emergency Restore All state
  const [emergencyRestoreLoading, setEmergencyRestoreLoading] = useState(false);
  const [emergencyRestoreConfirmOpen, setEmergencyRestoreConfirmOpen] = useState(false);

  const handleExamSettingsChange = (event) => {
    setExamSettings({
      ...examSettings,
      [event.target.name]: event.target.checked,
    });
  };

  const [_adminIp, setAdminIp] = useState('');
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [deviceError, setDeviceError] = useState('');

  // ── Real-time USB alert notifications ──
  // Listens for usb-alert events dispatched by DeviceContext SSE handler
  useEffect(() => {
    const handleUsbAlert = (e) => {
      try {
        const { message, isExamViolation, deviceName, usbDeviceName } = e.detail || {};
        if (isExamViolation) {
          warning(message || `USB violation on ${deviceName}: ${usbDeviceName}`, 8000);
        } else {
          info(message || `USB device connected on ${deviceName}`, 6000);
        }
      } catch (err) {
        console.debug('DashboardShell: USB alert handler error', err);
      }
    };
    window.addEventListener('labmonitor:usb-alert', handleUsbAlert);
    return () => window.removeEventListener('labmonitor:usb-alert', handleUsbAlert);
  }, [warning, info]);

  useEffect(() => {
    fetchWithAuth('/api/devices/admin-ip')
      .then(res => res.json())
      .then(data => setAdminIp(data.adminIp))
      .catch(error => {
        logError(error, 'Fetch admin IP');
        setAdminIp('unknown');
      });
  }, []);

  // Derive labs list from devices whenever devices update
  useEffect(() => {
    try {
      const unique = Array.from(new Set(devices.map(d => d.lab).filter(Boolean))).sort();
      setLabs(unique);
      // if current labFilter is no longer valid, reset it
      setLabFilter(prev => (prev && !unique.includes(prev)) ? '' : prev);
    } catch (e) {
      console.warn('Failed to derive labs list', e);
      setLabs([]);
    }
  }, [devices]);

  // Fetch device groups from API
  const fetchDeviceGroups = async () => {
    try {
      const res = await fetchWithAuth('/api/devices/groups');
      if (res.ok) {
        const data = await res.json();
        setDeviceGroups(data.groups || []);
      }
    } catch (e) {
      console.warn('Failed to fetch device groups', e);
    }
  };

  // Fetch groups on mount and when devices change
  useEffect(() => {
    fetchDeviceGroups();
  }, []);

  // Bulk command handler for BulkActionsToolbar
  const handleBulkCommand = useCallback(async (command, params, deviceIds) => {
    const res = await fetchWithAuth('/api/devices/bulk-command', {
      method: 'POST',
      body: JSON.stringify({ command, params, deviceIds })
    });
    
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || 'Failed to send bulk command');
    }
    
    return await res.json();
  }, []);

  // Emergency Restore All handler — sends emergency_reset to ALL devices in exam mode
  const handleEmergencyRestoreAll = async () => {
    setEmergencyRestoreLoading(true);
    try {
      const res = await fetchWithAuth('/api/devices/exam-mode/emergency-restore-all', {
        method: 'POST',
        body: JSON.stringify({ reason: 'Emergency Restore All from dashboard' })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to execute emergency restore');
      }
      if (data.restored > 0) {
        success(`Emergency restore sent to ${data.restored}/${data.total} device(s). All restrictions are being removed.`);
      } else {
        info('No devices were in exam mode.');
      }
      if (data.failed > 0) {
        warning(`${data.failed} device(s) failed to receive restore command.`);
      }
      // Refresh devices to reflect updated state
      if (refreshDevices) refreshDevices({ force: true });
    } catch (err) {
      error(`Emergency restore failed: ${err.message}`);
    } finally {
      setEmergencyRestoreLoading(false);
      setEmergencyRestoreConfirmOpen(false);
    }
  };

  // Assign devices to group handler
  const handleAssignGroup = async (deviceIds, groupName) => {
    const res = await fetchWithAuth('/api/devices/bulk-update-group', {
      method: 'POST',
      body: JSON.stringify({ deviceIds, group: groupName })
    });
    
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || 'Failed to assign devices to group');
    }
    
    // Refresh devices to get updated group info
    if (refreshDevices) refreshDevices({ force: true });
    return await res.json();
  };

  // Group management handlers
  const handleCreateGroup = async (name) => {
    const res = await fetchWithAuth('/api/devices/groups', {
      method: 'POST',
      body: JSON.stringify({ name })
    });
    
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || 'Failed to create group');
    }
    
    return await res.json();
  };

  const handleRenameGroup = async (oldName, newName) => {
    const res = await fetchWithAuth('/api/devices/groups', {
      method: 'POST',
      body: JSON.stringify({ name: newName, oldName })
    });
    
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || 'Failed to rename group');
    }
    
    return await res.json();
  };

  const handleDeleteGroup = async (name) => {
    const res = await fetchWithAuth(`/api/devices/groups/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });
    
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.error || 'Failed to delete group');
    }
    
    return await res.json();
  };

  // Notification wrapper to maintain compatibility with existing code
  const handleNotification = useCallback((type, message, severity = 'info') => {
    switch(severity) {
      case 'success': success(message); break;
      case 'error': error(message); break;
      case 'warning': warning(message); break;
      case 'info': info(message); break;
      default: info(message);
    }
  }, [success, error, warning, info]);

  const [stopLoading, setStopLoading] = useState(false);

  // Force stop ALL broadcasts (used when no active session in UI but broadcasts may exist)
  const forceStopAllBroadcasts = async () => {
    try {
      setStopLoading(true);
      
      // Call the force-stop-all API (teacher+ role allowed)
      const response = await fetchWithAuth('/api/broadcast/force-stop-all', {
        method: 'POST',
      });

      if (response.ok) {
        const data = await response.json();
        if (data.stopped > 0) {
          success(`Force stopped ${data.stopped} broadcast(s), ${data.devicesNotified || 0} devices notified`);
        } else {
          info('No active broadcasts to stop');
        }
        setBroadcastActive(false);
        setBroadcastSessionId(null);
        setBroadcastExitPin(null);
        setShowPinVisible(false);
        privacyShield.deactivate();
      } else {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || `Server error: ${response.status}`);
      }
    } catch (err) {
      console.error('Error force stopping broadcasts:', err);
      error(`Failed to force stop broadcasts: ${err.message}`);
    } finally {
      setStopLoading(false);
    }
  };

  // Stop broadcast function - called from navbar button
  const confirmStopBroadcast = async () => {
    try {
      setStopLoading(true);
      
      // If SFU hook is broadcasting, use its stop (which awaits backend confirmation)
      if (sfu.broadcasting) {
        await sfu.stopBroadcast();
        success('Broadcast stopped successfully');
        setBroadcastActive(false);
        setBroadcastSessionId(null);
        privacyShield.deactivate();
        return;
      }

      // Call the broadcast stop API
      const response = await fetchWithAuth('/api/broadcast/stop', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: broadcastSessionId
        })
      });

      if (response.ok) {
        success('Broadcast stopped successfully');
        setBroadcastActive(false);
        setBroadcastSessionId(null);
        privacyShield.deactivate();
      } else if (response.status === 404) {
        // Session already stopped or doesn't exist — treat as success
        info('Broadcast session already ended');
        setBroadcastActive(false);
        setBroadcastSessionId(null);
        privacyShield.deactivate();
      } else {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Failed to stop broadcast');
      }
    } catch (err) {
      console.error('Error stopping broadcast:', err);
      // Fallback: force-stop-all to ensure DB is clean
      try {
        await fetchWithAuth('/api/broadcast/force-stop-all', { method: 'POST' });
        warning('Broadcast stopped (force cleanup applied)');
        setBroadcastActive(false);
        setBroadcastSessionId(null);
        privacyShield.deactivate();
      } catch (forceErr) {
        error(`Failed to stop broadcast: ${err.message}`);
      }
    } finally {
      setStopLoading(false);
      setShowStopConfirm(false);
      setBroadcastExitPin(null);
      setShowPinVisible(false);
    }
  };

  // Smart refresh function - refreshes data without page reload
  const handleRefresh = async () => {
    try {
      setLoadingDevices(true);
      setDeviceError(null);
      
      // Fetch fresh data using context method
      const refreshed = await refreshDevices();
      
      // Clear thumbnail cache and trigger re-fetch so cards show latest screenshots
      thumbnailService.clearAllCaches();
      window.dispatchEvent(new CustomEvent('labmonitor:thumbnails-refresh-all'));
      
      // Update system stats using fresh data when available
      const newSystemStats = calculateSystemStats(refreshed || devices);
      setSystemStats(newSystemStats);
      
      handleNotification('success', 'Data refreshed successfully', 'success');
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Refresh devices', { deviceCount: devices.length });
      setDeviceError(errorMessage);
      handleNotification('error', `Refresh failed: ${errorMessage}`, 'error');
    } finally {
      setLoadingDevices(false);
    }
  };

  // Calculate system statistics
  const calculateSystemStats = useCallback((devices) => {
    const total = devices.length;
    const online = devices.filter(d => d.isOnline).length;
    const offline = total - online;
    
    // Calculate averages only for online devices
    const onlineDevices = devices.filter(d => d.isOnline);
    const avgCPU = onlineDevices.length > 0 ? onlineDevices.reduce((sum, d) => sum + (d.cpu || 0), 0) / onlineDevices.length : 0;
    const avgMemory = onlineDevices.length > 0 ? onlineDevices.reduce((sum, d) => sum + (d.memory || 0), 0) / onlineDevices.length : 0;
    const avgDiskUsage = onlineDevices.length > 0 ? onlineDevices.reduce((sum, d) => sum + (d.diskUsage || 0), 0) / onlineDevices.length : 0;
    
    return {
      totalDevices: total,
      onlineDevices: online,
      offlineDevices: offline,
      averageCPU: Math.round(avgCPU),
      averageMemory: Math.round(avgMemory),
      averageDiskUsage: Math.round(avgDiskUsage)
    };
  }, []);



  // Generate comprehensive report
  const generateReport = async () => {
    setShowReportExportModal(true);
  };

  // Bulk process operations
  const bulkKillProcess = async (processName) => {
    try {
      const response = await fetchWithAuth('/api/devices/broadcast/kill_process', {
        method: 'POST',
        body: JSON.stringify({ process_name: processName })
      });
      
      if (response.ok) {
        const data = await response.json();
        handleNotification('success', `Kill ${processName} command sent to ${data.count} devices`, 'success');
      } else {
        const errorText = await response.text();
        logError(new Error(errorText), 'Bulk kill process', { processName, status: response.status });
        handleNotification('error', `Failed to send kill ${processName} command`, 'error');
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Bulk kill process', { processName });
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    }
  };

  const bulkBlockProcess = async (processName) => {
    try {
      const response = await fetchWithAuth('/api/devices/broadcast/block_process', {
        method: 'POST',
        body: JSON.stringify({ process_name: processName })
      });
      
      if (response.ok) {
        const data = await response.json();
        handleNotification('success', `Block ${processName} command sent to ${data.count} devices`, 'success');
      } else {
        handleNotification('error', `Failed to send block ${processName} command`, 'error');
      }
    } catch {
      handleNotification('error', `Error sending block ${processName} command`, 'error');
    }
  };

   const handleUnblockAllWebsites = async () => {
    try {
      const onlineDevices = devices.filter(d => d.isOnline);
      if (onlineDevices.length === 0) {
        handleNotification('error', 'No online devices to unblock websites on', 'error');
        return;
      }

      const response = await fetchWithAuth('/api/devices/broadcast/unblock_websites', {
        method: 'POST',
        body: JSON.stringify({})
      });

      if (response.ok) {
        handleNotification('success', `Unblocked all websites on ${onlineDevices.length} devices`, 'success');
        try { await fetchDevices(); } catch (_) {}
      } else {
        const errorText = await response.text();
        logError(new Error(errorText), 'Unblock websites', { status: response.status });
        handleNotification('error', 'Failed to unblock websites', 'error');
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Unblock websites');
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    }
  };

  const handleBlockAllWebsites = async (blocklist) => {
    try {
      const onlineDevices = devices.filter(d => d.isOnline);
      if (onlineDevices.length === 0) {
        handleNotification('error', 'No online devices to block websites on', 'error');
        return;
      }

      setBlockWebsitesLoading(true);
      const response = await fetchWithAuth('/api/devices/broadcast/block_websites', {
        method: 'POST',
        body: JSON.stringify({ blocklist })
      });

      if (response.ok) {
        const data = await response.json();
        handleNotification('success', `Blocked ${blocklist.length} website(s) on ${data.count || onlineDevices.length} devices`, 'success');
        try { await fetchDevices(); } catch (_) {}
      } else {
        const errorText = await response.text();
        logError(new Error(errorText), 'Block websites', { status: response.status, websiteCount: blocklist.length });
        handleNotification('error', 'Failed to block websites', 'error');
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Block websites');
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    } finally {
      setBlockWebsitesLoading(false);
    }
  };

  // Unblock a single website from all online devices: re-block with remaining list
  const handleUnblockSingleWebsite = async (domain) => {
    try {
      const onlineDevices = devices.filter(d => d.isOnline);
      if (onlineDevices.length === 0) {
        handleNotification('error', 'No online devices', 'error');
        return;
      }
      // Compute remaining blocklist (union across all devices, minus the removed domain)
      const allBlocked = new Set();
      devices.forEach(d => (d.blocklist || []).forEach(site => allBlocked.add(site)));
      allBlocked.delete(domain);
      allBlocked.delete(`www.${domain}`);
      // Also remove base domain if www variant was clicked
      if (domain.startsWith('www.')) allBlocked.delete(domain.replace(/^www\./, ''));

      if (allBlocked.size === 0) {
        // No sites left — just unblock all
        await handleUnblockAllWebsites();
        return;
      }
      // Re-block with remaining list
      await handleBlockAllWebsites([...allBlocked]);
      handleNotification('success', `Unblocked ${domain} on all devices`, 'success');
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Unblock single website');
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    }
  };

  const handleTakeScreenshotsAll = async () => {
    try {
      const onlineDevices = devices.filter(d => d.isOnline);
      if (onlineDevices.length === 0) {
        handleNotification('error', 'No online devices to take screenshots from', 'error');
        return;
      }

      const response = await fetchWithAuth('/api/devices/broadcast/take_screenshots', {
        method: 'POST',
        body: JSON.stringify({})
      });

      if (response.ok) {
        const data = await response.json();
        handleNotification('success', `Taking screenshots on ${data.count} devices`, 'success');
      } else {
        const errorText = await response.text();
        logError(new Error(errorText), 'Take screenshots', { status: response.status });
        handleNotification('error', 'Failed to take screenshots', 'error');
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Take screenshots');
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    }
  };

  const handleSendMessageAll = async () => {
    try {
      const onlineDevices = devices.filter(d => d.isOnline);
      if (onlineDevices.length === 0) {
        handleNotification('error', 'No online devices to send message to', 'error');
        return;
      }

      const message = prompt('Enter message to send to all devices:');
      if (!message) return;

      const title = prompt('Enter message title (optional):') || 'Lockstep Message';

      const response = await fetchWithAuth('/api/devices/broadcast/send_message', {
        method: 'POST',
        body: JSON.stringify({ message, title })
      });

      if (response.ok) {
        const data = await response.json();
        handleNotification('success', `Message sent to ${data.count} devices`, 'success');
      } else {
        const errorText = await response.text();
        logError(new Error(errorText), 'Send message broadcast', { status: response.status });
        handleNotification('error', 'Failed to send message', 'error');
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Send message broadcast');
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    }
  };

  // Exam Mode toggle functions (uses fast batch endpoints)
  const toggleExamMode = async (enabled) => {
    setExamModeLoading(true);
    try {
      // Get all online device IDs for the quick toggle
      const onlineDeviceIds = devices
        .filter(d => d.isOnline || d.status === 'online')
        .map(d => d._id || d.deviceId);

      if (onlineDeviceIds.length === 0) {
        handleNotification('warning', 'No online devices available', 'warning');
        return;
      }

      const endpoint = enabled ? '/api/devices/exam-mode/start' : '/api/devices/exam-mode/stop';
      const body = enabled
        ? {
            examName: 'Lab Exam Mode',
            instructor: 'Lab Assistant',
            course: 'General',
            settings: examSettings,
            deviceIds: onlineDeviceIds,
          }
        : { deviceIds: onlineDeviceIds };

      const response = await fetchWithAuth(endpoint, {
        method: 'POST',
        body: JSON.stringify(body)
      });
      
      if (response.ok) {
        const data = await response.json();
        setExamModeEnabled(enabled);
        const deviceCount = data.count || data.onlineCount || onlineDeviceIds.length;
        handleNotification(
          'success', 
          data.message || `Exam Mode ${enabled ? 'ENABLED' : 'DISABLED'} on ${deviceCount} devices`, 
          'success'
        );
      } else {
        const errorData = await response.json().catch(() => ({}));
        logError(new Error(errorData.error || 'Request failed'), 'Toggle exam mode', { enabled, status: response.status });
        handleNotification('error', `Failed to ${enabled ? 'enable' : 'disable'} Exam Mode: ${errorData.error || response.statusText}`, 'error');
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Toggle exam mode', { enabled });
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    } finally {
      setExamModeLoading(false);
    }
  };

  const requestConfirmation = (title, description, onConfirm) => {
    setConfirmation({
      open: true,
      title,
      description,
      onConfirm,
    });
  };



  // Enhanced data fetching
  // Initialize polling and settings-based behavior. If `devices`,
  // `fetchDevices`, or `refreshDevices` change, re-run the setup to keep
  // polling in sync with the latest handlers and device list.
  useEffect(() => {
    const refreshDataInBackground = async () => {
      try {
        const refreshed = await refreshDevices();
        const newSystemStats = calculateSystemStats(refreshed || devices);
        setSystemStats(newSystemStats);
      } catch (error) {
        console.error("Background refresh failed:", error); // Log error but don't show to user
      }
    };

    const initialLoad = async () => {
      setLoadingDevices(true);
      setDeviceError('');
      try {
        const deviceList = await fetchDevices();
        const newSystemStats = calculateSystemStats(deviceList || devices);
        setSystemStats(newSystemStats);
      } catch (err) {
        const errorMessage = getErrorMessage(err);
        logError(err, 'Initial device load');
        setDeviceError(errorMessage || 'Failed to load devices. Please check your connection and try again.');
      } finally {
        setLoadingDevices(false);
      }
    };

    async function pollAlerts() {
      try {
        const token = tokenStore.getToken();
        if (!token) return; // Skip polling if not authenticated
        const response = await fetchWithAuth('/api/devices/stats');
        if (!response.ok) return; // Skip on any error (401, 400, etc.)
        await response.json();
        // Handle alerts if needed
      } catch {
        // Silent fail for background polling
      }
    }

    async function checkExamModeStatus() {
      try {
        const token = tokenStore.getToken();
        if (!token) return; // Skip if not authenticated
        const response = await fetchWithAuth('/api/exam/status');
        if (response.ok) {
          const data = await response.json();
          // API returns { success, data: { status: { examModeEnabled, ... } } }
          const status = data?.data?.status || data?.status || {};
          setExamModeEnabled(status.examModeEnabled || false);
        }
      } catch (error) {
        logError(error, 'Check exam mode status', { silent: true });
      }
    }

    // Use relative path so Vite dev server proxy (or production reverse proxy) handles routing
    async function checkBroadcastStatus() {
      try {
        const token = tokenStore.getToken();
        if (!token) return; // Skip if not authenticated
        const response = await fetchWithAuth('/api/broadcast/stats');
        if (response.ok) {
          const data = await response.json();
          setBroadcastActive(data.stats?.isBroadcasting || false);
          setBroadcastSessionId(data.stats?.sessionId || null);
        } else if (response.status === 401) {
          // Token missing/expired; silently continue without broadcast status
          console.debug('Broadcast stats: No valid auth token');
        }
      } catch (err) {
        // Silent fail for broadcast status polling
        console.debug('Broadcast stats check failed:', err.message);
      }
    }

    // Initial fetch
    initialLoad();
    // Labs feature removed
    checkExamModeStatus();
    checkBroadcastStatus();

    // OPTIMIZED: Consolidated unified poller (1 interval instead of 4)
    // Reduces server load by 80% and prevents memory leaks
    let pollerInterval = null;
    let isVisible = !document.hidden;

    // Read system settings to control unified polling
    let autoRefreshEnabled = true;
    let pollMs = 15000;

    const loadSettings = async () => {
      try {
        const token = tokenStore.getToken();
        if (!token) return; // Skip if not authenticated
        const res = await fetchWithAuth('/api/settings');
        if (res.ok) {
          const data = await res.json();
          const secs = data?.system?.refreshInterval;
          const auto = data?.system?.autoRefresh;
          if (typeof secs === 'number') pollMs = Math.max(1000, secs * 1000);
          if (typeof auto === 'boolean') autoRefreshEnabled = auto;
        }
      } catch {
        // ignore and use defaults
      }
    };

    const unifiedPoll = async () => {
      try {
        // Skip polling if not authenticated
        const token = tokenStore.getToken();
        if (!token) return;
        
        // Parallel fetch all status data (much faster than sequential)
        // NOTE: Device refresh is handled by DeviceContext polling + SSE.
        // Only poll supplemental status endpoints here to avoid double-fetching.
        await Promise.all([
          pollAlerts(),
          checkExamModeStatus(),
          checkBroadcastStatus()
        ]);
      } catch (err) {
        logError(err, 'Unified poll error', { silent: true });
      }
    };
    
    const handleVisibilityChange = () => {
      isVisible = !document.hidden;

      if (isVisible) {
        // Tab visible - resume polling immediately
        if (autoRefreshEnabled) unifiedPoll();
        if (autoRefreshEnabled && !pollerInterval) {
          pollerInterval = setInterval(unifiedPoll, pollMs);
        }
      } else {
        // Tab hidden - pause polling to save resources
        if (pollerInterval) {
          clearInterval(pollerInterval);
          pollerInterval = null;
        }
      }
    };

    const settingsHandler = (e) => {
      const data = e?.detail;
      if (!data) return;
      if (typeof data?.system?.refreshInterval === 'number') pollMs = Math.max(1000, data.system.refreshInterval * 1000);
      if (typeof data?.system?.autoRefresh === 'boolean') autoRefreshEnabled = data.system.autoRefresh;
      if (pollerInterval) {
        clearInterval(pollerInterval);
        pollerInterval = null;
      }
      if (isVisible && autoRefreshEnabled) {
        pollerInterval = setInterval(unifiedPoll, pollMs);
      }
    };

    // Load settings then start unified polling if enabled
    (async () => {
      await loadSettings();
      if (isVisible && autoRefreshEnabled) {
        pollerInterval = setInterval(unifiedPoll, pollMs);
      }
      // Listen for tab visibility changes and settings updates
      document.addEventListener('visibilitychange', handleVisibilityChange);
      window.addEventListener('labmonitor:settings-updated', settingsHandler);
    })();

    return () => {
      if (pollerInterval) clearInterval(pollerInterval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('labmonitor:settings-updated', settingsHandler);
    };
    // Note: avoid depending on `devices` here — it updates frequently (SSE)
  // and would cause this effect to re-run and recreate poll intervals repeatedly.
  // Use the stable handlers `fetchDevices` and `refreshDevices` instead.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchDevices, refreshDevices]);

  // Enhanced command handling
  const handleBroadcastSend = async (command, msg) => {
    try {
      const response = await fetchWithAuth('/api/devices/broadcast', {
        method: 'POST',
        body: JSON.stringify({ command, message: msg })
      });
      
      if (response.ok) {
        handleNotification('success', 'Broadcast command sent successfully!', 'success');

      }
    } catch {
      handleNotification('error', 'Failed to send broadcast command', 'error');
    }
  };

  const onSendCommand = useCallback(async (device, command, params) => {
    // Dangerous commands require confirmation
    const dangerous = ['shutdown', 'reboot', 'restart'];
    if (dangerous.includes(command)) {
      setPendingCommand({ device, command, params });
      setConfirmOpen(true);
      return;
    }

    try {
      const response = await fetchWithAuth(`/api/devices/${device._id}/${command}`, {
        method: 'POST',
        body: JSON.stringify(params)
      });
      
      if (response.ok) {
        handleNotification('success', `${command} executed on ${device.name}`, 'success');
      } else {
        const errorText = await response.text();
        logError(new Error(errorText), 'Send command', { deviceId: device._id, command, status: response.status });
        handleNotification('error', `Failed to execute ${command} on ${device.name}`, 'error');
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Send command', { deviceId: device._id, deviceName: device.name, command });
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    }
  }, [handleNotification]);

  const handleLock = useCallback((device) => {
    onSendCommand(device, 'lock');
    handleNotification('info', `Locked ${device.name}`, 'info');
  }, [onSendCommand, handleNotification]);

  const handleBlock = useCallback((device) => {
    setSelectedDevice(device);
    handleNotification('info', `Opening block settings for ${device.name}`, 'info');
  }, [handleNotification]);



  const handleUpdateBlocklist = useCallback(async (device, blocklist) => {
    try {
      if (blocklist && blocklist.length > 0) {
        const response = await fetchWithAuth(`/api/devices/${device._id}/block_websites`, {
          method: 'POST',
          body: JSON.stringify({ blocklist })
        });
        if (response.ok) {
          handleNotification('success', `Blocklist updated & blocking applied for ${device.name}`, 'success');
        } else {
          const errorData = await response.json().catch(() => ({}));
          handleNotification('error', errorData.error || `Failed to update blocklist for ${device.name}`, 'error');
        }
      } else {
        const response = await fetchWithAuth(`/api/devices/${device._id}/unblock_websites`, {
          method: 'POST',
          body: JSON.stringify({})
        });
        if (response.ok) {
          handleNotification('success', `All websites unblocked for ${device.name}`, 'success');
        } else {
          handleNotification('error', `Failed to unblock websites for ${device.name}`, 'error');
        }
      }
      try { await fetchDevices(); } catch (err) { console.debug('DashboardShell: refresh after blocklist', err); }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Update blocklist', { deviceId: device._id, deviceName: device.name });
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    }
  }, [handleNotification, fetchDevices]);

  const handleUpdateProcList = useCallback(async (device, procList) => {
    try {
      // Update device process list in backend
      const response = await fetchWithAuth(`/api/devices/${device._id}`, {
        method: 'PUT',
        body: JSON.stringify({ procList })
      });
      
      if (response.ok) {
      // Send block_processes command to device
      await onSendCommand(device, 'block_processes', { proc_list: procList });
      handleNotification('success', `Updated process list for ${device.name}`, 'success');
      } else {
        const errorText = await response.text();
        logError(new Error(errorText), 'Update process list', { deviceId: device._id, deviceName: device.name });
        handleNotification('error', `Failed to update process list for ${device.name}`, 'error');
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Update process list', { deviceId: device._id, deviceName: device.name });
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    }
  }, [onSendCommand, handleNotification]);

  const handleSelect = useCallback((id) => {
    setSelected(prev => prev.includes(id) ? prev.filter(d => d !== id) : [...prev, id]);
  }, []);

  const handleSelectAll = useCallback(() => {
    const onlineDevices = devices.filter(d => d.isOnline).map(d => d._id);
    setSelected(prev => prev.length === onlineDevices.length ? [] : onlineDevices);
  }, [devices]);



  // Enhanced quick action handling with logging and robust process name matching
  const handleDeviceQuickAction = useCallback(async (device, action) => {
    if (!device.isOnline) {
      handleNotification('error', `${device.name} is offline`, 'error');
      return;
    }

    try {
      let endpoint = '';
      let params = {};
      let processName = '';
      switch (action) {
                case 'request_roll_number':
                  endpoint = 'command';
                  params = { command: 'request_roll_number' };
                  break;
        case 'lock':
          endpoint = 'lock';
          break;
        case 'shutdown':
          endpoint = 'shutdown';
          break;
        case 'kill_chrome':
          processName = (device.processes || []).find(p => p.name && p.name.toLowerCase().includes('chrome'))?.name || 'chrome';
          endpoint = 'kill_process';
          params = { process_name: processName };
          break;
        case 'block_chrome':
          processName = (device.processes || []).find(p => p.name && p.name.toLowerCase().includes('chrome'))?.name || 'chrome';
          endpoint = 'block_process';
          params = { process_name: processName };
          break;
        case 'kill_telegram':
          processName = (device.processes || []).find(p => p.name && p.name.toLowerCase().includes('telegram'))?.name || 'telegram';
          endpoint = 'kill_process';
          params = { process_name: processName };
          break;
        case 'block_telegram':
          processName = (device.processes || []).find(p => p.name && p.name.toLowerCase().includes('telegram'))?.name || 'telegram';
          endpoint = 'block_process';
          params = { process_name: processName };
          break;
        case 'kill_discord':
          processName = (device.processes || []).find(p => p.name && p.name.toLowerCase().includes('discord'))?.name || 'discord';
          endpoint = 'kill_process';
          params = { process_name: processName };
          break;
        case 'block_discord':
          processName = (device.processes || []).find(p => p.name && p.name.toLowerCase().includes('discord'))?.name || 'discord';
          endpoint = 'block_process';
          params = { process_name: processName };
          break;
        case 'take_screenshot':
          endpoint = 'take_screenshot';
          break;
        case 'show_message': {
          const message = prompt('Enter message to show on device:');
          if (message) {
            endpoint = 'show_message';
            params = { message };
          } else {
            return;
          }
          break;
        }
        case 'view_screen':
          if (broadcastActive) {
            warning('Screen viewing is disabled while a broadcast is active — student privacy is protected.');
            return;
          }
          setSelectedDevice(device);
          setShowScreenViewingModal(true);
          return; // Don't send command, just open modal
        case 'restore_now':
          setRestoreTargetDevice(device._id);
          setRestoreDialogOpen(true);
          return;
        case 'open_settings':
          setSettingsOpen(true);
          return;
        case 'show_agent_ui':
          endpoint = 'show_agent_ui';
          break;
        case 'admin_assign': {
          const name = prompt('Enter student name or roll number:');
          if (name && name.trim()) {
            try {
              const token = tokenStore.getToken();
              const resp = await fetch(`/api/devices/${device._id}/admin-assign`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                body: JSON.stringify({ rollNumber: name.trim() })
              });
              if (resp.ok) {
                handleNotification('success', `Assigned "${name.trim()}" to ${device.name}`, 'success');
              } else {
                const err = await resp.json().catch(() => ({}));
                handleNotification('error', err.error || 'Failed to assign', 'error');
              }
            } catch (e) {
              handleNotification('error', 'Failed to assign: ' + e.message, 'error');
            }
          }
          return;
        }
        case 'unassign': {
          try {
            const token = tokenStore.getToken();
            const resp = await fetch(`/api/devices/${device._id}/unassign`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` }
            });
            if (resp.ok) {
              handleNotification('success', `Unassigned ${device.name}`, 'success');
            } else {
              const err = await resp.json().catch(() => ({}));
              handleNotification('error', err.error || 'Failed to unassign', 'error');
            }
          } catch (e) {
            handleNotification('error', 'Failed to unassign: ' + e.message, 'error');
          }
          return;
        }
        default:
          return;
      }
      await onSendCommand(device, endpoint, params);
      handleNotification('success', `${action.replace('_', ' ')} executed on ${device.name}`, 'success');
    } catch (err) {
      console.error('Quick action error:', err);
      handleNotification('error', `Failed to execute ${action} on ${device.name}`, 'error');
    }
  }, [onSendCommand, handleNotification]);

  const sendConfirmedCommand = async () => {
    if (!pendingCommand) return;
    const { device, command, params } = pendingCommand;
    handleNotification('info', `Sending '${command}' command...`, 'info');
    try {
      const response = await fetchWithAuth(`/api/devices/${device._id}/${command}`, { method: 'POST', body: JSON.stringify(params) });
      if (response.ok) {
        handleNotification('success', `${command} sent to ${device.name}`, 'success');
      } else {
        handleNotification('error', `Failed to send ${command} to ${device.name}`, 'error');
      }
    } catch (e) {
      handleNotification('error', `Network error sending ${command}`, 'error');
    } finally {
      setPendingCommand(null);
    }
  };

  // single-device assign handled via bulk `handleAssignGroup`; remove duplicate helper
  const _handleStartScreenSharing = async (sourceDeviceId, targetDeviceIds, shareType) => {
    try {
      const response = await fetchWithAuth('/api/devices/screen-sharing/start', {
        method: 'POST',
        body: JSON.stringify({ sourceDeviceId, targetDeviceIds, shareType })
      });
      
      if (response.ok) {

        handleNotification('success', 'Screen sharing started!', 'success');
      } else {
        const errorText = await response.text();
        logError(new Error(errorText), 'Start screen sharing', { sourceDeviceId, shareType });
        handleNotification('error', 'Failed to start screen sharing', 'error');
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Start screen sharing', { sourceDeviceId, targetCount: targetDeviceIds?.length });
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    }
  };

  const _handleStopScreenSharing = async () => {
    try {
      const response = await fetchWithAuth('/api/devices/screen-sharing/stop', {
        method: 'POST',
      });
      
      if (response.ok) {

        handleNotification('success', 'Screen sharing stopped!', 'success');
      } else {
        const errorText = await response.text();
        logError(new Error(errorText), 'Stop screen sharing', { status: response.status });
        handleNotification('error', 'Failed to stop screen sharing', 'error');
      }
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      logError(error, 'Stop screen sharing');
      handleNotification('error', `Error: ${errorMessage}`, 'error');
    }
  };



  const connectedDevices = devices.filter(d => d.isOnline);
  const allSelected = selected.length === connectedDevices.length && connectedDevices.length > 0;

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      {/* Responsive Sidebar — temporary drawer on mobile, permanent on desktop */}
      <Drawer
        variant={isMobile ? 'temporary' : 'permanent'}
        open={isMobile ? mobileOpen : true}
        onClose={() => setMobileOpen(false)}
        ModalProps={{ keepMounted: true }}
        sx={{
          width: SIDEBAR_WIDTH,
          flexShrink: 0,
          '& .MuiDrawer-paper': {
            width: SIDEBAR_WIDTH,
            boxSizing: 'border-box',
            bgcolor: 'background.paper',
            borderRight: '1px solid',
            borderColor: 'divider',
          },
        }}
      >
        {/* Logo and Header */}
        <Box sx={{ p: 2, borderBottom: '1px solid', borderColor: 'divider', display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <Box
            component="img"
            src="/lockstep-logo.png"
            alt="Icywall LockStep"
            sx={{ width: 40, height: 40, borderRadius: 1.5, objectFit: 'contain' }}
          />
          <Box>
            <Typography variant="subtitle1" sx={{ fontWeight: 700, lineHeight: 1.2 }}>
              Icywall LockStep
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {{ superadmin: 'Super Admin', admin: 'Administrator', teacher: 'Teacher', assistant: 'Lab Assistant' }[role] || role}
            </Typography>
          </Box>
        </Box>

        {/* Navigation Menu */}
        <Box sx={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', py: 1, px: 1.5, '&::-webkit-scrollbar': { width: 4 }, '&::-webkit-scrollbar-thumb': { bgcolor: 'divider', borderRadius: 2 } }}>
          {/* Helper: check if role has at least this level */}
          {/* superadmin=100, admin=80, teacher=50, assistant=20 */}
          {(() => {
            const lvl = { superadmin: 100, admin: 80, teacher: 50, assistant: 20 }[role] || 0;
            const isAdmin = lvl >= 80;
            const isTeacher = lvl >= 50;
            return (<>
          {/* Main */}
          <Typography variant="overline" sx={{ px: 1.5, pt: 1, pb: 0.5, display: 'block', color: 'text.disabled', fontSize: '0.65rem', letterSpacing: 1.2 }}>Main</Typography>
          <List disablePadding>
            <ListItemButton 
              selected={location.pathname === '/dashboard'}
              onClick={() => handleNav('/dashboard')}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><DashboardIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="Dashboard" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
            <ListItemButton 
              selected={location.pathname === '/dashboard/labs'}
              onClick={() => handleNav('/dashboard/labs')}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><MeetingRoomIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="Labs" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
            {isAdmin && (
            <ListItemButton 
              onClick={() => setShowGroupManagement(true)}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><GroupWorkIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="Device Groups" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
            )}
          </List>

          {isTeacher && (<>
          <Divider sx={{ my: 1.5 }} />

          {/* Academics — teacher+ */}
          <Typography variant="overline" sx={{ px: 1.5, pt: 0.5, pb: 0.5, display: 'block', color: 'text.disabled', fontSize: '0.65rem', letterSpacing: 1.2 }}>Academics</Typography>
          <List disablePadding>
            <ListItemButton 
              selected={location.pathname === '/dashboard/exam-mode'}
              onClick={() => handleNav('/dashboard/exam-mode')}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><SchoolIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="Exam Mode" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
            <ListItemButton 
              selected={location.pathname === '/dashboard/mcq-tests'}
              onClick={() => handleNav('/dashboard/mcq-tests')}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><QuizIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="MCQ Tests" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
            <ListItemButton 
              selected={location.pathname === '/dashboard/practicals'}
              onClick={() => handleNav('/dashboard/practicals')}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><ListAltIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="Practicals" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
            <ListItemButton 
              selected={location.pathname === '/dashboard/file-distribution'}
              onClick={() => handleNav('/dashboard/file-distribution')}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><CloudUploadIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="File Distribution" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
          </List>
          </>)}

          <Divider sx={{ my: 1.5 }} />

          {/* Analytics & Logs — all roles */}
          <Typography variant="overline" sx={{ px: 1.5, pt: 0.5, pb: 0.5, display: 'block', color: 'text.disabled', fontSize: '0.65rem', letterSpacing: 1.2 }}>Analytics</Typography>
          <List disablePadding>
            <ListItemButton 
              selected={location.pathname === '/dashboard/activity-log'}
              onClick={() => handleNav('/dashboard/activity-log')}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><HistoryIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="Activity Log" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
            <ListItemButton 
              selected={location.pathname === '/dashboard/reports'}
              onClick={() => handleNav('/dashboard/reports')}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><AssessmentIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="Reports" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
          </List>

          {isAdmin && (<>
          <Divider sx={{ my: 1.5 }} />

          {/* System — admin+ */}
          <Typography variant="overline" sx={{ px: 1.5, pt: 0.5, pb: 0.5, display: 'block', color: 'text.disabled', fontSize: '0.65rem', letterSpacing: 1.2 }}>System</Typography>
          <List disablePadding>
            <ListItemButton 
              selected={location.pathname === '/dashboard/settings'}
              onClick={() => handleNav('/dashboard/settings')}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><SettingsIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="Settings" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
            <ListItemButton 
              selected={location.pathname === '/dashboard/security'}
              onClick={() => handleNav('/dashboard/security')}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><SecurityIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="Security" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
            {(role === 'superadmin' || role === 'admin') && (
            <ListItemButton 
              selected={location.pathname === '/dashboard/roles'}
              onClick={() => handleNav('/dashboard/roles')}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><PeopleIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="Roles" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
            )}
          </List>
          </>)}
            </>);
          })()}

          <Divider sx={{ my: 1.5 }} />

          {/* Help */}
          <List disablePadding>
            <ListItemButton
              onClick={() => setShowHelpGuide(true)}
              sx={{ borderRadius: 2, mb: 0.5, py: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 36 }}><HelpOutlineIcon fontSize="small" /></ListItemIcon>
              <ListItemText primary="Help & Guide" primaryTypographyProps={{ fontSize: '0.875rem' }} />
            </ListItemButton>
          </List>
        </Box>

        {/* User Profile Section */}
        <Box sx={{ p: 1.5, borderTop: '1px solid', borderColor: 'divider', bgcolor: mode === 'dark' ? 'rgba(255,255,255,0.02)' : 'grey.50' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, mb: 1.5, px: 0.5 }}>
            <Avatar sx={{ bgcolor: 'primary.main', width: 34, height: 34, fontSize: '0.875rem' }}>
              {(user?.username || 'A').charAt(0).toUpperCase()}
            </Avatar>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 600, lineHeight: 1.3 }} noWrap>
                {user?.username || ({ admin: 'Admin', superadmin: 'Super Admin', teacher: 'Teacher', assistant: 'Assistant' }[role] || 'User')}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem' }}>
                {{ superadmin: 'Super Admin', admin: 'Administrator', teacher: 'Teacher', assistant: 'Lab Assistant' }[role] || role}
              </Typography>
            </Box>
            <Tooltip title="MFA Settings">
              <IconButton size="small" onClick={() => setShowMFAModal(true)} aria-label="MFA settings">
                <SecurityIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Box>
          <Button 
            fullWidth 
            variant="outlined" 
            onClick={logout} 
            startIcon={<LogoutIcon />} 
            size="small"
            sx={{ borderRadius: 2, textTransform: 'none' }}
          >
            Sign Out
          </Button>
        </Box>
      </Drawer>

      {/* Main Content Area */}
      <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', bgcolor: 'background.default', minHeight: '100vh', transition: 'background 0.3s' }}>
        {/* Top Bar */}
        <Box sx={{ 
          bgcolor: 'background.paper', 
          borderBottom: '1px solid', 
          borderColor: 'divider', 
          px: { xs: 1.5, sm: 3 }, 
          py: 1.5, 
          display: 'flex', 
          alignItems: 'center', 
          justifyContent: 'space-between', 
          boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
          gap: { xs: 1, sm: 2 },
          flexWrap: 'wrap',
        }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: { xs: 1, sm: 2 } }}>
            {isMobile && (
              <IconButton onClick={() => setMobileOpen(true)} edge="start" size="small" aria-label="Open menu">
                <MenuIcon />
              </IconButton>
            )}
            <Typography variant="h5" sx={{ fontWeight: 700, color: 'text.primary', letterSpacing: -0.5, fontSize: { xs: '1.1rem', sm: '1.5rem' } }}>
              Dashboard
            </Typography>
            <Chip 
              label={`${systemStats.onlineDevices}/${systemStats.totalDevices} online`}
              size="small"
              color={systemStats.onlineDevices > 0 ? 'success' : 'default'}
              variant="outlined"
            />
            {broadcastActive && (
              <Chip 
                icon={<CastIcon sx={{ fontSize: '14px !important' }} />}
                label="LIVE"
                size="small"
                color="error"
                sx={{ animation: 'pulse 2s infinite', '@keyframes pulse': { '0%,100%': { opacity: 1 }, '50%': { opacity: 0.7 } } }}
              />
            )}
            {(broadcastActive || sfu.broadcasting || showScreenSharingModal) && broadcastExitPin && (
              <Chip
                icon={<VpnKeyIcon sx={{ fontSize: '14px !important' }} />}
                label={showPinVisible ? `PIN: ${broadcastExitPin}` : 'PIN: ••••'}
                size="small"
                color="warning"
                variant="outlined"
                onClick={() => setShowPinVisible(v => !v)}
                onDelete={() => setShowPinVisible(v => !v)}
                deleteIcon={
                  <Tooltip title={showPinVisible ? 'Hide PIN' : 'Show PIN'}>
                    {showPinVisible ? <VisibilityOffIcon sx={{ fontSize: '16px !important' }} /> : <VisibilityIcon sx={{ fontSize: '16px !important' }} />}
                  </Tooltip>
                }
                sx={{ cursor: 'pointer', fontFamily: 'monospace', fontWeight: 600 }}
              />
            )}
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
            <Tooltip title="Refresh data">
              <span>
              <IconButton 
                onClick={handleRefresh} 
                disabled={loadingDevices}
                size="small"
                aria-label="Refresh data"
                sx={{ bgcolor: 'action.hover', '&:hover': { bgcolor: 'action.selected' } }}
              >
                {loadingDevices ? <CircularProgress size={18} /> : <RefreshIcon fontSize="small" />}
              </IconButton>
              </span>
            </Tooltip>
            <Tooltip title="Device Status">
              <IconButton 
                onClick={() => setShowRecentDevicesModal(true)}
                size="small"
                aria-label="Device status"
                sx={{ bgcolor: 'action.hover', '&:hover': { bgcolor: 'action.selected' }, display: { xs: 'none', sm: 'inline-flex' } }}
              >
                <ComputerIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Export Report">
              <IconButton 
                onClick={generateReport}
                size="small"
                aria-label="Export report"
                sx={{ bgcolor: 'action.hover', '&:hover': { bgcolor: 'action.selected' }, display: { xs: 'none', sm: 'inline-flex' } }}
              >
                <DownloadIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Divider orientation="vertical" flexItem sx={{ mx: 0.5, display: { xs: 'none', sm: 'block' } }} />
            {(broadcastActive || sfu.broadcasting) ? (
              <Button
                variant="contained"
                color="error"
                size="small"
                startIcon={<StopScreenShareIcon />}
                onClick={async () => {
                  if (sfu.broadcasting) {
                    setStopLoading(true);
                    try {
                      await sfu.stopBroadcast();
                      success('Broadcast stopped');
                    } catch (err) {
                      console.error('SFU stop error:', err);
                      // Fallback: try force-stop-all to ensure DB is clean
                      try { await forceStopAllBroadcasts(); } catch (_) {}
                      warning('Broadcast stopped (with cleanup)');
                    } finally {
                      setBroadcastActive(false);
                      setBroadcastSessionId(null);
                      setBroadcastExitPin(null);
                      setShowPinVisible(false);
                      privacyShield.deactivate();
                      setStopLoading(false);
                    }
                  } else {
                    setShowStopConfirm(true);
                  }
                }}
                disabled={stopLoading}
                sx={{ borderRadius: 2, textTransform: 'none', minWidth: 'auto', px: { xs: 1, sm: 2 } }}
              >
                <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>{stopLoading ? 'Stopping...' : 'Stop Broadcast'}</Box>
                <Box component="span" sx={{ display: { xs: 'inline', sm: 'none' } }}>{stopLoading ? '...' : 'Stop'}</Box>
              </Button>
            ) : (
              <Tooltip title="Force stop any stale broadcasts">
                <span>
                <IconButton
                  onClick={forceStopAllBroadcasts}
                  disabled={stopLoading}
                  size="small"
                  aria-label="Force stop broadcasts"
                  sx={{ bgcolor: 'action.hover', '&:hover': { bgcolor: 'error.dark', color: 'white' } }}
                >
                  <StopScreenShareIcon fontSize="small" />
                </IconButton>
                </span>
              </Tooltip>
            )}
            <Divider orientation="vertical" flexItem sx={{ mx: 0.5, display: { xs: 'none', sm: 'block' } }} />
            {/* Emergency Restore All — visible when any device is in exam mode */}
            {devices.some(d => d.examMode) && (
              <Tooltip title="Emergency Restore All — stop exam mode and restore all restrictions on ALL devices">
                <span>
                <Button
                  variant="contained"
                  size="small"
                  startIcon={emergencyRestoreLoading ? <CircularProgress size={14} color="inherit" /> : <RestoreIcon />}
                  onClick={() => setEmergencyRestoreConfirmOpen(true)}
                  disabled={emergencyRestoreLoading}
                  sx={{ 
                    borderRadius: 2, 
                    textTransform: 'none',
                    bgcolor: 'warning.main',
                    color: 'warning.contrastText',
                    fontWeight: 700,
                    '&:hover': { bgcolor: 'warning.dark' },
                    animation: 'pulse 2s infinite',
                    '@keyframes pulse': { '0%,100%': { opacity: 1 }, '50%': { opacity: 0.85 } },
                  }}
                >
                  <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>Emergency Restore</Box>
                  <Box component="span" sx={{ display: { xs: 'inline', sm: 'none' } }}>Restore</Box>
                </Button>
                </span>
              </Tooltip>
            )}
            <Tooltip title={mode === 'dark' ? 'Light mode' : 'Dark mode'}>
              <IconButton onClick={onModeToggle} size="small" aria-label={mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
                {mode === 'dark' ? <Brightness7Icon fontSize="small" /> : <Brightness4Icon fontSize="small" />}
              </IconButton>
            </Tooltip>
          </Box>
        </Box>

        {/* System Overview */}
        <Box sx={{ px: { xs: 1, sm: 3 }, pt: { xs: 1.5, sm: 2.5 }, pb: { xs: 1, sm: 2 }, bgcolor: 'background.paper', borderBottom: '1px solid', borderColor: 'divider' }}>
          <Grid container spacing={{ xs: 1, sm: 2 }}>
            {/* Total Devices */}
            <Grid size={{ xs: 6, sm: 4, md: 2 }}>
              <Card 
                variant="outlined"
                sx={{ 
                  borderRadius: 3, 
                  cursor: 'pointer',
                  transition: 'all 0.2s',
                  '&:hover': { borderColor: 'primary.main', transform: 'translateY(-2px)', boxShadow: 2 },
                }}
                onClick={() => setShowRecentDevicesModal(true)}
              >
                <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } }, textAlign: 'center' }}>
                  <ComputerIcon sx={{ fontSize: { xs: 22, sm: 28 }, color: 'primary.main', mb: 0.5 }} />
                  <Typography variant="h4" sx={{ fontWeight: 700, lineHeight: 1.2, fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>{systemStats.totalDevices}</Typography>
                  <Typography variant="caption" color="text.secondary">Total</Typography>
                </CardContent>
              </Card>
            </Grid>
            {/* Online */}
            <Grid size={{ xs: 6, sm: 4, md: 2 }}>
              <Card 
                variant="outlined"
                sx={{ 
                  borderRadius: 3,
                  borderColor: 'success.main',
                  borderWidth: systemStats.onlineDevices > 0 ? 2 : 1,
                  cursor: 'pointer',
                  transition: 'all 0.2s',
                  '&:hover': { transform: 'translateY(-2px)', boxShadow: 2 },
                }}
                onClick={() => setShowRecentDevicesModal(true)}
              >
                <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } }, textAlign: 'center' }}>
                  <CheckCircleIcon sx={{ fontSize: { xs: 22, sm: 28 }, color: 'success.main', mb: 0.5 }} />
                  <Typography variant="h4" sx={{ fontWeight: 700, lineHeight: 1.2, color: 'success.main', fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>{systemStats.onlineDevices}</Typography>
                  <Typography variant="caption" color="text.secondary">Online</Typography>
                </CardContent>
              </Card>
            </Grid>
            {/* Offline */}
            <Grid size={{ xs: 6, sm: 4, md: 2 }}>
              <Card 
                variant="outlined"
                sx={{ 
                  borderRadius: 3,
                  borderColor: systemStats.offlineDevices > 0 ? 'error.main' : 'divider',
                  cursor: 'pointer',
                  transition: 'all 0.2s',
                  '&:hover': { transform: 'translateY(-2px)', boxShadow: 2 },
                }}
                onClick={() => setShowRecentDevicesModal(true)}
              >
                <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } }, textAlign: 'center' }}>
                  <OfflineIcon sx={{ fontSize: { xs: 22, sm: 28 }, color: systemStats.offlineDevices > 0 ? 'error.main' : 'text.disabled', mb: 0.5 }} />
                  <Typography variant="h4" sx={{ fontWeight: 700, lineHeight: 1.2, color: systemStats.offlineDevices > 0 ? 'error.main' : 'text.secondary', fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>{systemStats.offlineDevices}</Typography>
                  <Typography variant="caption" color="text.secondary">Offline</Typography>
                </CardContent>
              </Card>
            </Grid>
            {/* Avg CPU */}
            <Grid size={{ xs: 6, sm: 4, md: 2 }}>
              <Card 
                variant="outlined"
                sx={{ 
                  borderRadius: 3,
                  borderColor: systemStats.averageCPU > 80 ? 'error.main' : systemStats.averageCPU > 60 ? 'warning.main' : 'divider',
                  transition: 'all 0.2s',
                }}
              >
                <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } }, textAlign: 'center' }}>
                  <SpeedIcon sx={{ fontSize: { xs: 22, sm: 28 }, color: systemStats.averageCPU > 80 ? 'error.main' : systemStats.averageCPU > 60 ? 'warning.main' : 'primary.main', mb: 0.5 }} />
                  <Typography variant="h4" sx={{ fontWeight: 700, lineHeight: 1.2, fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>{systemStats.averageCPU}%</Typography>
                  <Typography variant="caption" color="text.secondary">Avg CPU</Typography>
                </CardContent>
              </Card>
            </Grid>
            {/* Avg Memory */}
            <Grid size={{ xs: 6, sm: 4, md: 2 }}>
              <Card 
                variant="outlined"
                sx={{ 
                  borderRadius: 3,
                  borderColor: systemStats.averageMemory > 80 ? 'error.main' : systemStats.averageMemory > 60 ? 'warning.main' : 'divider',
                  transition: 'all 0.2s',
                }}
              >
                <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } }, textAlign: 'center' }}>
                  <DataUsageIcon sx={{ fontSize: { xs: 22, sm: 28 }, color: systemStats.averageMemory > 80 ? 'error.main' : systemStats.averageMemory > 60 ? 'warning.main' : 'info.main', mb: 0.5 }} />
                  <Typography variant="h4" sx={{ fontWeight: 700, lineHeight: 1.2, fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>{systemStats.averageMemory}%</Typography>
                  <Typography variant="caption" color="text.secondary">Avg RAM</Typography>
                </CardContent>
              </Card>
            </Grid>
            {/* Avg Disk */}
            <Grid size={{ xs: 6, sm: 4, md: 2 }}>
              <Card 
                variant="outlined"
                sx={{ 
                  borderRadius: 3,
                  borderColor: systemStats.averageDiskUsage > 80 ? 'error.main' : 'divider',
                  transition: 'all 0.2s',
                }}
              >
                <CardContent sx={{ p: { xs: 1.5, sm: 2 }, '&:last-child': { pb: { xs: 1.5, sm: 2 } }, textAlign: 'center' }}>
                  <StorageIcon sx={{ fontSize: { xs: 22, sm: 28 }, color: systemStats.averageDiskUsage > 80 ? 'error.main' : 'text.secondary', mb: 0.5 }} />
                  <Typography variant="h4" sx={{ fontWeight: 700, lineHeight: 1.2, fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>{systemStats.averageDiskUsage || 0}%</Typography>
                  <Typography variant="caption" color="text.secondary">Avg Disk</Typography>
                </CardContent>
              </Card>
            </Grid>
          </Grid>
        </Box>

        {/* Exam Mode & Broadcast — compact status strips */}
        <Box sx={{ px: { xs: 1, sm: 3 }, py: { xs: 1, sm: 1.5 }, display: 'flex', gap: { xs: 0.5, sm: 2 }, flexWrap: 'wrap', alignItems: 'center', borderBottom: '1px solid', borderColor: 'divider', bgcolor: 'background.paper' }}>
          {/* Exam Mode Indicator */}
          <Chip 
            icon={<SchoolIcon sx={{ fontSize: '16px !important' }} />}
            label={examModeEnabled ? 'EXAM MODE ACTIVE' : 'Normal Mode'}
            color={examModeEnabled ? 'error' : 'success'}
            variant={examModeEnabled ? 'filled' : 'outlined'}
            size="small"
            sx={{ fontWeight: 600 }}
            onClick={() => navigate('/dashboard/exam-mode')}
          />
          {/* Quick Exam Toggle */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
            <Switch 
              checked={examModeEnabled} 
              onChange={(e) => toggleExamMode(e.target.checked)} 
              disabled={examModeLoading} 
              size="small"
              color="error"
            />
            {examModeLoading && <CircularProgress size={14} />}
          </Box>

          <Divider orientation="vertical" flexItem />

          {/* Block Websites — All Devices */}
          <Tooltip title="Block websites on all online devices">
            <Button
              variant="outlined"
              color="warning"
              size="small"
              startIcon={<BlockIcon />}
              onClick={() => setShowBlockWebsitesDialog(true)}
              sx={{ borderRadius: 2, textTransform: 'none', py: 0.5 }}
            >
              <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>Block Websites</Box>
              <Box component="span" sx={{ display: { xs: 'inline', sm: 'none' } }}>Block</Box>
            </Button>
          </Tooltip>

          <Divider orientation="vertical" flexItem />

          {/* Broadcast Control — SFU-first with WS fallback */}
          <Button
            variant={(broadcastActive || sfu.broadcasting) ? 'contained' : 'outlined'}
            color={(broadcastActive || sfu.broadcasting) ? 'error' : 'primary'}
            size="small"
            startIcon={<CastIcon />}
            onClick={async () => {
              if (sfu.broadcasting) return; // already broadcasting via SFU
              if (broadcastActive) return;   // already broadcasting via WS
              const targets = selected.length > 0
                ? devices.filter(d => selected.includes(d._id))
                : devices.filter(d => d.isOnline);
              if (targets.length === 0) { warning('No devices selected or online'); return; }
              
              // Ask teacher for a broadcast exit PIN (students need this to exit)
              const enteredPin = window.prompt('Set a PIN for students to exit broadcast (default: 0000):', '0000');
              if (enteredPin === null) return; // cancelled
              const exitPin = enteredPin.trim() || '0000';

              setSfuStarting(true);
              // Acquire screen stream ONCE before retry loop so the user
              // only sees the "Choose what to share" dialog once.
              let sharedStream = null;
              try {
                if (!navigator?.mediaDevices?.getDisplayMedia) {
                  throw new Error(
                    'Screen sharing is not available. ' +
                    (window.isSecureContext === false
                      ? 'Requires HTTPS or localhost. Chrome users: add ' + window.location.origin +
                        ' to chrome://flags/#unsafely-treat-insecure-origin-as-secure'
                      : 'Your browser does not support screen capture.')
                  );
                }
                sharedStream = await navigator.mediaDevices.getDisplayMedia({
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
                console.error('[Dashboard] getDisplayMedia failed:', displayErr.message);
                if (displayErr.name === 'NotAllowedError') {
                  warning('Screen sharing was cancelled');
                } else {
                  error?.(`Screen sharing error: ${displayErr.message}`);
                }
                setSfuStarting(false);
                return;
              }
              // Retry SFU up to 3 times with backoff before falling back to WS
              const SFU_MAX_RETRIES = 3;
              let lastErr = null;
              for (let attempt = 1; attempt <= SFU_MAX_RETRIES; attempt++) {
                try {
                  if (attempt > 1) {
                    info(`Retrying SFU broadcast (attempt ${attempt}/${SFU_MAX_RETRIES})...`);
                    await new Promise(r => setTimeout(r, 2000 * attempt));
                  }
                  const result = await sfu.startBroadcast(targets, user?.username || 'Teacher', attempt > 1, { autoConnect, existingStream: sharedStream, exitPin });
                  if (result?.success) {
                    success('SFU broadcast started — streaming to students');
                    setBroadcastActive(true);
                    setBroadcastSessionId(result.roomId);
                    setBroadcastExitPin(exitPin);
                    setShowPinVisible(false);
                    lastErr = null;
                    break;
                  }
                } catch (err) {
                  lastErr = err;
                  console.warn(`[Dashboard] SFU attempt ${attempt}/${SFU_MAX_RETRIES} failed:`, err.message);
                }
              }
              if (lastErr) {
                // All SFU attempts failed — stop the screen stream and fall back to WS
                try { sharedStream.getTracks().forEach(t => t.stop()); } catch (_) {}
                console.warn('[Dashboard] All SFU attempts failed, falling back to WS modal:', lastErr.message);
                info('SFU unavailable — opening WebSocket broadcast');
                setBroadcastExitPin(exitPin);  // Keep PIN visible even in WS fallback
                setShowScreenSharingModal(true);
              }
              setSfuStarting(false);
            }}
            disabled={(selected.length === 0 && devices.filter(d => d.isOnline).length === 0 && !broadcastActive && !sfu.broadcasting) || sfuStarting}
            sx={{ borderRadius: 2, textTransform: 'none', py: 0.5 }}
          >
            {sfuStarting ? 'Starting...' : (sfu.broadcasting || broadcastActive) ? 'Broadcasting...' : 'Start Broadcast'}
          </Button>

          {/* Open Broadcast Panel — reopen the WS broadcast modal */}
          <Button
            variant="outlined"
            color="secondary"
            size="small"
            startIcon={<CastIcon />}
            onClick={() => setShowScreenSharingModal(true)}
            sx={{ borderRadius: 2, textTransform: 'none', py: 0.5 }}
          >
            Broadcast Panel
          </Button>

          {/* Auto Connect toggle — visible only when not broadcasting */}
          {!sfu.broadcasting && !broadcastActive && (
            <Tooltip title={autoConnect ? 'Agents will auto-join the broadcast' : 'Agents must manually join the broadcast'}>
              <Box sx={{ display: 'flex', alignItems: 'center', ml: 0.5 }}>
                <Switch
                  checked={autoConnect}
                  onChange={(e) => setAutoConnect(e.target.checked)}
                  size="small"
                  color="primary"
                />
                <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                  Auto Connect
                </Typography>
              </Box>
            </Tooltip>
          )}
          {/* SFU live stats chip */}
          {sfu.broadcasting && (
            <>
              <Chip
                size="small"
                label={`SFU · ${sfu.connectionQuality.fps} fps · ${sfu.connectionQuality.bitrate} Mbps`}
                color={sfu.connectionQuality.fps >= 25 ? 'success' : sfu.connectionQuality.fps >= 15 ? 'warning' : 'error'}
                variant="outlined"
                sx={{ ml: 0.5, fontFamily: 'monospace', fontSize: '0.7rem' }}
              />
              <Chip
                size="small"
                label={`${sfu.viewerCount || 0} viewers · ${sfu.connectionQuality.packetLoss}% loss · ${sfu.connectionQuality.rtt}ms RTT`}
                color={sfu.connectionQuality.packetLoss > 5 ? 'error' : sfu.connectionQuality.packetLoss > 1 ? 'warning' : 'default'}
                variant="outlined"
                sx={{ ml: 0.5, fontFamily: 'monospace', fontSize: '0.7rem' }}
              />
              {broadcastExitPin && (
                <Chip
                  icon={<VpnKeyIcon sx={{ fontSize: '14px !important' }} />}
                  size="small"
                  label={showPinVisible ? `PIN: ${broadcastExitPin}` : 'PIN: ••••'}
                  color="warning"
                  onClick={() => setShowPinVisible(v => !v)}
                  onDelete={() => setShowPinVisible(v => !v)}
                  deleteIcon={
                    <Tooltip title={showPinVisible ? 'Hide PIN' : 'Show PIN'}>
                      {showPinVisible ? <VisibilityOffIcon sx={{ fontSize: '16px !important' }} /> : <VisibilityIcon sx={{ fontSize: '16px !important' }} />}
                    </Tooltip>
                  }
                  sx={{ ml: 0.5, cursor: 'pointer', fontFamily: 'monospace', fontWeight: 700 }}
                />
              )}
            </>
          )}
          {selected.length > 0 && !broadcastActive && (
            <Typography variant="caption" color="text.secondary" sx={{ alignSelf: 'center' }}>
              {selected.length} device(s) selected
            </Typography>
          )}
        </Box>

        {/* Quick Actions panel removed from dashboard (unused) */}

        {/* Snackbar for Notifications */}
        {/* Snackbar removed - using NotificationContext instead */}

        {/* Main Dashboard Content */}
        <Box sx={{ flex: 1, p: { xs: 1, sm: 2, md: 3 } }}>
          <Routes>
            <Route path="/" element={
              loadingDevices ? (
                <Box sx={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', height: '60vh', gap: 2 }}>
                  <CircularProgress size={60} color="primary" />
                  <Typography variant="body2" color="text.secondary">Loading devices...</Typography>
                </Box>
              ) : deviceError ? (
                <Box sx={{ textAlign: 'center', mt: 8 }}>
                  <ErrorIcon sx={{ fontSize: 48, mb: 2, color: 'error.main' }} />
                  <Typography variant="h6" color="error.main" sx={{ mb: 1 }}>{deviceError}</Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                    Please check that the backend server is running and you are logged in.
                  </Typography>
                  <Button
                    variant="contained"
                    startIcon={<RefreshIcon />}
                    onClick={async () => {
                      setLoadingDevices(true);
                      setDeviceError('');
                      try { await fetchDevices(); } catch (err) { console.debug('DashboardShell fetchDevices failed', err); }
                      setLoadingDevices(false);
                    }}
                  >
                    Retry
                  </Button>
                </Box>
              ) : devices.length === 0 ? (
                <Box sx={{ textAlign: 'center', mt: 8, color: 'text.secondary' }}>
                  <ComputerIcon sx={{ fontSize: 64, mb: 2, opacity: 0.3 }} />
                  <Typography variant="h5" sx={{ mb: 1 }}>No Devices Found</Typography>
                  <Typography variant="body1" sx={{ mb: 2 }}>
                    Connect a Lockstep agent to a computer to see it here.
                  </Typography>
                  <Button
                    variant="outlined"
                    startIcon={<RefreshIcon />}
                    onClick={async () => {
                      setLoadingDevices(true);
                      try { await fetchDevices(); } catch (err) { console.debug('DashboardShell fetchDevices failed', err); }
                      setLoadingDevices(false);
                    }}
                  >
                    Refresh
                  </Button>
                </Box>
              ) : (
                <DashboardMain
                  devices={devices}
                  onDeviceClick={setSelectedDevice}
                  onLock={handleLock}
                  onBlock={handleBlock}
                  selected={selected}
                  onSelect={handleSelect}
                  onSelectAll={handleSelectAll}
                  allSelected={allSelected}
                  labFilter={labFilter}
                  setLabFilter={setLabFilter}
                  search={search}
                  setSearch={setSearch}
                  groupFilter={groupFilter}
                  setGroupFilter={setGroupFilter}
                  labs={labs}
                  onQuickAction={handleDeviceQuickAction}
                  role={role}
                />
              )
            } />
            {/* Analytics & Logs — all authenticated roles */}
            <Route path="/activity-log" element={<ActivityLog />} />
            <Route path="/reports" element={<ReportsPage />} />

            {/* Teaching tools — teacher+ */}
            <Route path="/mcq-tests" element={<RoleGuard minRole="teacher"><MCQTestsPage /></RoleGuard>} />
            <Route path="/exam-mode" element={<RoleGuard minRole="teacher"><ExamModePage /></RoleGuard>} />
            <Route path="/practicals" element={<RoleGuard minRole="teacher"><PracticalsPage /></RoleGuard>} />
            <Route path="/file-distribution" element={<RoleGuard minRole="teacher"><FileDistributionPage /></RoleGuard>} />

            {/* Admin — admin+ */}
            <Route path="/labs" element={<RoleGuard minRole="admin"><LabsPage /></RoleGuard>} />
            <Route path="/settings" element={<RoleGuard minRole="admin"><SettingsPage /></RoleGuard>} />
            <Route path="/security" element={<RoleGuard minRole="admin"><SecurityPage /></RoleGuard>} />
            <Route path="/roles" element={<RoleGuard minRole="admin"><UserManagement /></RoleGuard>} />
            <Route path="/system-health" element={
              <RoleGuard minRole="admin">
                <ErrorBoundary errorMessage="System Health Dashboard failed to load.">
                  <Suspense fallback={<CircularProgress sx={{ m: 4 }} />}>
                    <SystemHealthDashboard />
                  </Suspense>
                </ErrorBoundary>
              </RoleGuard>
            } />

            {/* Superadmin / Admin only */}
            <Route path="/terminal" element={
              <RoleGuard minRole="admin">
                <ErrorBoundary errorMessage="Web Terminal failed to load.">
                  <Suspense fallback={<CircularProgress sx={{ m: 4 }} />}>
                    <WebTerminal />
                  </Suspense>
                </ErrorBoundary>
              </RoleGuard>
            } />

            {/* Enterprise routes */}
            <Route path="/floor-plans" element={
              <RoleGuard minRole="admin">
                <ErrorBoundary errorMessage="Floor Plan Designer failed to load.">
                  <Suspense fallback={<CircularProgress sx={{ m: 4 }} />}>
                    <FloorPlanDesigner />
                  </Suspense>
                </ErrorBoundary>
              </RoleGuard>
            } />
            <Route path="/enterprise" element={
              <RoleGuard minRole="admin">
                <ErrorBoundary errorMessage="Enterprise Dashboard failed to load.">
                  <Suspense fallback={<CircularProgress sx={{ m: 4 }} />}>
                    <EnterpriseDashboard />
                  </Suspense>
                </ErrorBoundary>
              </RoleGuard>
            } />
          </Routes>
        </Box>
      </Box>

      {/* Enhanced Modals */}
      {selectedDevice && (
        <DeviceDetailsModal
          open={!!selectedDevice}
          onClose={() => setSelectedDevice(null)}
          device={selectedDevice}
          onLock={handleLock}
          onBlock={handleBlock}
          onUpdateBlocklist={handleUpdateBlocklist}
          onUpdateProcList={handleUpdateProcList}
          onSendCommand={onSendCommand}
          onSaved={(updated) => {
            // Refresh devices immediately and notify
            (async () => {
                  try {
                await fetchDevices();
                handleNotification('success', `Lab updated for ${updated.name}`, 'success');
                } catch {
                handleNotification('error', 'Failed to refresh devices after lab save', 'error');
              }
            })();
          }}
        />
      )}

      <BroadcastMessageModal
        open={showBroadcastModal && !selected.length}
        onClose={() => setShowBroadcastModal(false)}
        onSend={handleBroadcastSend}
      />

      {/* Teacher Broadcast Modal - WebSocket/JPEG fallback (used when SFU is unavailable) */}
      <BroadcastModal
        open={showScreenSharingModal}
        onClose={() => setShowScreenSharingModal(false)}
        selectedDevices={selected.length > 0 ? devices.filter(d => selected.includes(d._id)) : devices.filter(d => d.isOnline)}
        teacherName={user?.username || user?.name || 'Teacher'}
        isSfuFallback={true}
        exitPin={broadcastExitPin}
      />

      <ScreenViewingModal
        open={showScreenViewingModal}
        onClose={() => setShowScreenViewingModal(false)}
        device={selectedDevice}
      />

      <NetworkMonitoringModal
        open={showNetworkModal}
        onClose={() => setShowNetworkModal(false)}
        devices={devices.filter(d => d.isOnline)}
      />

      <RecentDevicesModal
        open={showRecentDevicesModal}
        onClose={() => setShowRecentDevicesModal(false)}
        devices={devices}
      />

      <ReportExportModal
        open={showReportExportModal}
        onClose={() => setShowReportExportModal(false)}
        onNotification={handleNotification}
      />

      <Dialog
        open={confirmation.open}
        onClose={() => setConfirmation({ ...confirmation, open: false })}
      >
        <DialogTitle>{confirmation.title}</DialogTitle>
        <DialogContent>
          <DialogContentText>{confirmation.description}</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmation({ ...confirmation, open: false })}>Cancel</Button>
          <Button onClick={() => {
            confirmation.onConfirm();
            setConfirmation({ ...confirmation, open: false });
          }} autoFocus color="error">
            Confirm
          </Button>
        </DialogActions>
      </Dialog>
      {/* Our new dialogs */}
      <RestoreDialog open={restoreDialogOpen} onClose={() => setRestoreDialogOpen(false)} deviceId={restoreTargetDevice} />
      <AgentSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />

      {/* Block Websites Dialog — All Devices */}
      <Dialog open={showBlockWebsitesDialog} onClose={() => setShowBlockWebsitesDialog(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <BlockIcon color="warning" />
          Block Websites on All Devices
        </DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>
            Enter website domains to block on all online devices ({devices.filter(d => d.isOnline).length} online).
            Students will not be able to access these websites.
          </DialogContentText>
          <TextField
            autoFocus
            fullWidth
            multiline
            rows={4}
            label="Websites to block"
            placeholder="Enter domains separated by commas or new lines, e.g.&#10;facebook.com&#10;youtube.com&#10;instagram.com"
            value={blockWebsitesInput}
            onChange={(e) => setBlockWebsitesInput(e.target.value)}
            helperText="Enter domain names (e.g. facebook.com, youtube.com). Separate with commas or new lines."
          />
          <Box sx={{ mt: 2 }}>
            <Typography variant="caption" color="text.secondary" sx={{ mb: 1, display: 'block' }}>Quick presets:</Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
              {[
                { label: 'Social Media', domains: 'facebook.com, instagram.com, twitter.com, tiktok.com, snapchat.com' },
                { label: 'Video/Streaming', domains: 'youtube.com, netflix.com, twitch.tv, hotstar.com' },
                { label: 'Chat/Messaging', domains: 'discord.com, telegram.org, whatsapp.com, reddit.com' },
                { label: 'Gaming', domains: 'store.steampowered.com, epicgames.com, roblox.com' },
              ].map(preset => (
                <Chip
                  key={preset.label}
                  label={preset.label}
                  size="small"
                  variant="outlined"
                  onClick={() => {
                    const current = blockWebsitesInput.trim();
                    setBlockWebsitesInput(current ? `${current}\n${preset.domains}` : preset.domains);
                  }}
                  sx={{ cursor: 'pointer' }}
                />
              ))}
            </Box>
          </Box>
          {/* Currently Blocked Websites */}
          {(() => {
            const allBlocked = [...new Set(devices.flatMap(d => d.blocklist || []))];
            if (allBlocked.length === 0) return null;
            return (
              <Box sx={{ mt: 2, p: 1.5, bgcolor: 'action.hover', borderRadius: 1 }}>
                <Typography variant="subtitle2" sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <BlockIcon fontSize="small" color="error" />
                  Currently Blocked ({allBlocked.length})
                </Typography>
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                  {allBlocked.map(domain => (
                    <Chip
                      key={domain}
                      label={domain}
                      size="small"
                      color="error"
                      variant="outlined"
                      onDelete={() => handleUnblockSingleWebsite(domain)}
                      deleteIcon={<LockOpenIcon fontSize="small" />}
                    />
                  ))}
                </Box>
              </Box>
            );
          })()}
        </DialogContent>
        <DialogActions>
          <Button
            color="success"
            onClick={async () => {
              setShowBlockWebsitesDialog(false);
              await handleUnblockAllWebsites();
            }}
          >
            Unblock All
          </Button>
          <Box sx={{ flex: 1 }} />
          <Button onClick={() => { setShowBlockWebsitesDialog(false); setBlockWebsitesInput(''); }}>Cancel</Button>
          <Button
            variant="contained"
            color="warning"
            disabled={blockWebsitesLoading || !blockWebsitesInput.trim()}
            startIcon={blockWebsitesLoading ? <CircularProgress size={16} color="inherit" /> : <BlockIcon />}
            onClick={async () => {
              const domains = blockWebsitesInput
                .split(/[,\n]+/)
                .map(d => d.trim().toLowerCase())
                .filter(d => d && d.includes('.'));
              if (domains.length === 0) {
                handleNotification('warning', 'Enter at least one valid domain (e.g. facebook.com)', 'warning');
                return;
              }
              setShowBlockWebsitesDialog(false);
              setBlockWebsitesInput('');
              await handleBlockAllWebsites(domains);
            }}
          >
            {blockWebsitesLoading ? 'Blocking...' : 'Block Websites'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Stop Broadcast Confirmation */}
      <Dialog open={showStopConfirm} onClose={() => setShowStopConfirm(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Confirm Stop Broadcast</DialogTitle>
        <DialogContent>
          <DialogContentText>
            Are you sure you want to stop the current broadcast? This will unlock all student devices and end the live screen sharing session.
          </DialogContentText>
          {broadcastSessionId && (
            <Box mt={2}>
              <Typography variant="caption" color="text.secondary">Session ID:</Typography>
              <Typography variant="body2">{broadcastSessionId}</Typography>
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setShowStopConfirm(false)}>Cancel</Button>
          <Button variant="contained" color="error" onClick={confirmStopBroadcast} disabled={stopLoading}>
            {stopLoading ? 'Stopping...' : 'Stop Broadcast'}
          </Button>
        </DialogActions>
      </Dialog>
      
      {/* MFA Settings Modal */}
      <MFASettingsModal
        open={showMFAModal}
        onClose={() => setShowMFAModal(false)}
      />

      {/* Help & Guide Drawer */}
      <HelpGuide open={showHelpGuide} onClose={() => setShowHelpGuide(false)} />

      {/* Confirmation modal for dangerous device commands */}
      <ConfirmActionModal
        open={confirmOpen}
        onClose={() => { setConfirmOpen(false); setPendingCommand(null); }}
        actionName={pendingCommand?.command || ''}
        deviceName={pendingCommand?.device?.name || ''}
        onConfirm={async () => { await sendConfirmedCommand(); setConfirmOpen(false); }}
      />

      {/* Emergency Restore All Confirmation Dialog */}
      <Dialog
        open={emergencyRestoreConfirmOpen}
        onClose={() => setEmergencyRestoreConfirmOpen(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'warning.main' }}>
          <WarningAmberIcon /> Emergency Restore All
        </DialogTitle>
        <DialogContent>
          <DialogContentText>
            This will <strong>immediately stop exam mode</strong> and <strong>restore all restrictions</strong> (internet, USB, keyboard shortcuts, blocked applications) on <strong>ALL devices</strong> currently in exam mode.
          </DialogContentText>
          <DialogContentText sx={{ mt: 1, fontWeight: 600 }}>
            {devices.filter(d => d.examMode).length} device(s) will be affected.
          </DialogContentText>
          <DialogContentText sx={{ mt: 1, color: 'text.secondary', fontSize: '0.85rem' }}>
            This action cannot be undone. Students will regain full access to their machines.
          </DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setEmergencyRestoreConfirmOpen(false)} disabled={emergencyRestoreLoading}>
            Cancel
          </Button>
          <Button
            variant="contained"
            color="warning"
            onClick={handleEmergencyRestoreAll}
            disabled={emergencyRestoreLoading}
            startIcon={emergencyRestoreLoading ? <CircularProgress size={16} color="inherit" /> : <RestoreIcon />}
          >
            {emergencyRestoreLoading ? 'Restoring...' : 'Restore All Devices'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Bulk Actions Toolbar - appears when devices are selected */}
      <BulkActionsToolbar
        selectedCount={selected.length}
        selectedDevices={selected}
        devices={devices}
        groups={deviceGroups}
        onClearSelection={() => setSelected([])}
        onBulkCommand={handleBulkCommand}
        onAssignGroup={handleAssignGroup}
        onRefreshGroups={fetchDeviceGroups}
        role={role}
      />

      {/* Group Management Dialog */}
      <GroupManagementDialog
        open={showGroupManagement}
        onClose={() => setShowGroupManagement(false)}
        groups={deviceGroups}
        onRefreshGroups={fetchDeviceGroups}
        onCreateGroup={handleCreateGroup}
        onRenameGroup={handleRenameGroup}
        onDeleteGroup={handleDeleteGroup}
      />
    </Box>
  );
}

export default DashboardShell; 