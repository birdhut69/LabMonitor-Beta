import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Drawer,
  Box,
  Typography,
  IconButton,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Chip,
  Badge,
  Divider,
  Tooltip,
  alpha,
  useTheme,
  Collapse,
  Button,
  CircularProgress
} from '@mui/material';
import {
  Notifications as NotificationsIcon,
  Close as CloseIcon,
  Warning as WarningIcon,
  Error as ErrorIcon,
  Info as InfoIcon,
  CheckCircle as SuccessIcon,
  Message as MessageIcon,
  School as ExamIcon,
  Security as SecurityIcon,
  Usb as UsbIcon,
  Delete as DeleteIcon,
  ExpandLess,
  ExpandMore,
  Refresh as RefreshIcon
} from '@mui/icons-material';
import { formatDistanceToNow } from 'date-fns';
import { fetchWithAuth } from '../utils/fetchWithAuth';

/**
 * Activity Feed - Real-time activity sidebar showing device events and alerts
 * Subscribes to SSE and global events for live updates
 */
const ActivityFeed = () => {
  const [open, setOpen] = useState(false);
  const [activities, setActivities] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [filter, setFilter] = useState('all'); // all, alerts, commands, status
  const [expandedItems, setExpandedItems] = useState(new Set());
  const [loading, setLoading] = useState(false);
  const theme = useTheme();

  // Limit activities to prevent memory issues
  const MAX_ACTIVITIES = 100;

  // Add new activity to the feed
  const addActivity = useCallback((activity) => {
    setActivities(prev => {
      const newActivities = [{
        id: activity.id || `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
        timestamp: activity.timestamp || new Date().toISOString(),
        read: false,
        ...activity
      }, ...prev];
      return newActivities.slice(0, MAX_ACTIVITIES);
    });
    setUnreadCount(prev => prev + 1);
  }, []);

  // Load initial activities from API
  const loadActivities = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetchWithAuth('/api/logs?limit=50&types=command,device,tamper');
      if (response.ok) {
        const data = await response.json();
        const logs = data.logs || data || [];
        const mapped = logs.map(log => ({
          id: log._id,
          type: mapLogType(log.type),
          severity: mapLogSeverity(log.type),
          title: log.message || log.type,
          description: log.details ? JSON.stringify(log.details).slice(0, 100) : null,
          deviceId: log.deviceId,
          deviceName: log.deviceName,
          timestamp: log.createdAt || log.timestamp,
          read: true
        }));
        setActivities(mapped);
      }
    } catch (err) {
      console.warn('Failed to load activities:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  // Map log types to activity types
  const mapLogType = (type) => {
    if (type?.includes('tamper')) return 'security';
    if (type?.includes('command')) return 'command';
    if (type?.includes('connect') || type?.includes('disconnect')) return 'status';
    if (type?.includes('exam')) return 'exam';
    return 'info';
  };

  const mapLogSeverity = (type) => {
    if (type?.includes('tamper') || type?.includes('error')) return 'critical';
    if (type?.includes('warning')) return 'warning';
    if (type?.includes('success')) return 'success';
    return 'info';
  };

  // Subscribe to real-time events
  useEffect(() => {
    // Listen for tamper alerts from DeviceContext
    const handleTamperAlert = (e) => {
      const { deviceName, deviceId, severity, message, details } = e.detail || {};
      addActivity({
        type: 'security',
        severity: 'critical',
        title: message || 'Tamper Detected',
        description: `Files modified: ${details?.files?.length || 0}`,
        deviceId,
        deviceName: deviceName || deviceId,
        icon: 'security'
      });
    };

    // Listen for command events
    const handleCommand = (e) => {
      const { command, deviceName, deviceId, status } = e.detail || {};
      addActivity({
        type: 'command',
        severity: status === 'failed' ? 'warning' : 'info',
        title: `Command: ${command || 'Unknown'}`,
        description: `${status || 'sent'} to ${deviceName || deviceId}`,
        deviceId,
        deviceName,
        icon: 'command'
      });
    };

    // Listen for device status changes
    const handleDeviceStatus = (e) => {
      const { deviceName, deviceId, isOnline, previousStatus } = e.detail || {};
      if (typeof isOnline !== 'boolean' || isOnline === previousStatus) return;
      addActivity({
        type: 'status',
        severity: isOnline ? 'success' : 'warning',
        title: isOnline ? 'Device Online' : 'Device Offline',
        description: deviceName || deviceId,
        deviceId,
        deviceName,
        icon: 'device'
      });
    };

    // Listen for USB alert events (dispatched by DeviceContext)
    const handleUsbAlert = (e) => {
      const { deviceName, deviceId, usbDeviceName, isExamViolation, message } = e.detail || {};
      addActivity({
        type: isExamViolation ? 'security' : 'info',
        severity: isExamViolation ? 'critical' : 'warning',
        title: isExamViolation ? 'USB Violation — Exam Mode' : 'USB Device Connected',
        description: message || `${usbDeviceName || 'USB device'} on ${deviceName || deviceId}`,
        deviceId,
        deviceName,
        icon: isExamViolation ? 'security' : 'usb'
      });
    };

    window.addEventListener('labmonitor:tamper-alert', handleTamperAlert);
    window.addEventListener('labmonitor:command-sent', handleCommand);
    window.addEventListener('labmonitor:device-status', handleDeviceStatus);
    window.addEventListener('labmonitor:usb-alert', handleUsbAlert);

    // Load initial activities
    loadActivities();

    return () => {
      window.removeEventListener('labmonitor:tamper-alert', handleTamperAlert);
      window.removeEventListener('labmonitor:command-sent', handleCommand);
      window.removeEventListener('labmonitor:device-status', handleDeviceStatus);
      window.removeEventListener('labmonitor:usb-alert', handleUsbAlert);
    };
  }, [addActivity, loadActivities]);

  // Also listen for exam mode changes dispatched by DeviceContext
  useEffect(() => {
    const handleExamMode = (e) => {
      const { deviceName, deviceId, examMode } = e.detail || {};
      addActivity({
        type: 'exam',
        severity: 'info',
        title: examMode ? 'Exam Mode Started' : 'Exam Mode Ended',
        description: deviceName || deviceId,
        deviceId,
        deviceName,
        icon: 'exam'
      });
    };

    window.addEventListener('labmonitor:exam-mode-change', handleExamMode);
    return () => {
      window.removeEventListener('labmonitor:exam-mode-change', handleExamMode);
    };
  }, [addActivity]);

  // Mark all as read when drawer opens
  useEffect(() => {
    if (open) {
      setUnreadCount(0);
      setActivities(prev => prev.map(a => ({ ...a, read: true })));
    }
  }, [open]);

  // Filtered activities
  const filteredActivities = useMemo(() => {
    if (filter === 'all') return activities;
    return activities.filter(a => a.type === filter);
  }, [activities, filter]);

  // Toggle item expansion
  const toggleExpand = (id) => {
    setExpandedItems(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Clear all activities
  const clearAll = () => {
    setActivities([]);
    setUnreadCount(0);
  };

  // Get icon for activity type
  const getActivityIcon = (activity) => {
    const iconProps = { fontSize: 'small' };
    const severity = activity.severity;
    
    if (activity.type === 'security') {
      return <SecurityIcon {...iconProps} color="error" />;
    }
    if (activity.type === 'command') {
      return <MessageIcon {...iconProps} color="primary" />;
    }
    if (activity.type === 'exam') {
      return <ExamIcon {...iconProps} color="secondary" />;
    }
    if (activity.icon === 'usb') {
      return <UsbIcon {...iconProps} color="warning" />;
    }
    if (activity.type === 'status') {
      return activity.severity === 'success' 
        ? <SuccessIcon {...iconProps} color="success" />
        : <WarningIcon {...iconProps} color="warning" />;
    }
    
    // Default by severity
    if (severity === 'critical') return <ErrorIcon {...iconProps} color="error" />;
    if (severity === 'warning') return <WarningIcon {...iconProps} color="warning" />;
    if (severity === 'success') return <SuccessIcon {...iconProps} color="success" />;
    return <InfoIcon {...iconProps} color="info" />;
  };

  // Get severity chip color
  const getSeverityColor = (severity) => {
    switch (severity) {
      case 'critical': return 'error';
      case 'warning': return 'warning';
      case 'success': return 'success';
      default: return 'info';
    }
  };

  return (
    <>
      {/* Floating Action Button */}
      <Tooltip title="Activity Feed (Recent Events)">
        <IconButton
          onClick={() => setOpen(true)}
          sx={{
            position: 'fixed',
            bottom: 24,
            right: 24,
            backgroundColor: theme.palette.primary.main,
            color: theme.palette.primary.contrastText,
            '&:hover': {
              backgroundColor: theme.palette.primary.dark
            },
            zIndex: theme.zIndex.speedDial,
            boxShadow: theme.shadows[8]
          }}
        >
          <Badge badgeContent={unreadCount} color="error" max={99}>
            <NotificationsIcon />
          </Badge>
        </IconButton>
      </Tooltip>

      {/* Activity Drawer */}
      <Drawer
        anchor="right"
        open={open}
        onClose={() => setOpen(false)}
        PaperProps={{
          sx: {
            width: { xs: '100%', sm: 400 },
            backgroundColor: alpha(theme.palette.background.paper, 0.98),
            backdropFilter: 'blur(10px)'
          }
        }}
      >
        {/* Header */}
        <Box 
          sx={{ 
            p: 2, 
            display: 'flex', 
            alignItems: 'center', 
            justifyContent: 'space-between',
            borderBottom: `1px solid ${theme.palette.divider}`
          }}
        >
          <Typography variant="h6" sx={{ fontWeight: 600 }}>
            Activity Feed
          </Typography>
          <Box>
            <Tooltip title="Refresh">
              <IconButton size="small" onClick={loadActivities} disabled={loading}>
                {loading ? <CircularProgress size={18} /> : <RefreshIcon fontSize="small" />}
              </IconButton>
            </Tooltip>
            <Tooltip title="Clear All">
              <IconButton size="small" onClick={clearAll}>
                <DeleteIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <IconButton size="small" onClick={() => setOpen(false)}>
              <CloseIcon fontSize="small" />
            </IconButton>
          </Box>
        </Box>

        {/* Filters */}
        <Box sx={{ p: 1.5, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          {[
            { value: 'all', label: 'All' },
            { value: 'security', label: 'Security', color: 'error' },
            { value: 'command', label: 'Commands', color: 'primary' },
            { value: 'status', label: 'Status', color: 'success' },
            { value: 'exam', label: 'Exam', color: 'secondary' }
          ].map(f => (
            <Chip
              key={f.value}
              label={f.label}
              size="small"
              variant={filter === f.value ? 'filled' : 'outlined'}
              color={filter === f.value ? (f.color || 'primary') : 'default'}
              onClick={() => setFilter(f.value)}
              sx={{ cursor: 'pointer' }}
            />
          ))}
        </Box>

        <Divider />

        {/* Activity List */}
        <List sx={{ overflow: 'auto', flexGrow: 1 }}>
          {filteredActivities.length === 0 && !loading && (
            <Box sx={{ p: 4, textAlign: 'center' }}>
              <NotificationsIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }} />
              <Typography color="text.secondary">
                No activities yet
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Real-time events will appear here
              </Typography>
            </Box>
          )}

          {filteredActivities.map((activity, index) => (
            <React.Fragment key={activity.id}>
              <ListItem
                alignItems="flex-start"
                sx={{
                  py: 1.5,
                  px: 2,
                  cursor: activity.description ? 'pointer' : 'default',
                  backgroundColor: !activity.read 
                    ? alpha(theme.palette.primary.main, 0.05) 
                    : 'transparent',
                  '&:hover': {
                    backgroundColor: alpha(theme.palette.action.hover, 0.5)
                  },
                  borderLeft: activity.severity === 'critical' 
                    ? `3px solid ${theme.palette.error.main}` 
                    : 'none'
                }}
                onClick={() => activity.description && toggleExpand(activity.id)}
              >
                <ListItemIcon sx={{ minWidth: 36, mt: 0.5 }}>
                  {getActivityIcon(activity)}
                </ListItemIcon>
                <ListItemText
                  primary={
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Typography variant="body2" sx={{ fontWeight: activity.read ? 400 : 600 }}>
                        {activity.title}
                      </Typography>
                      {activity.severity === 'critical' && (
                        <Chip 
                          label="Critical" 
                          size="small" 
                          color="error" 
                          sx={{ height: 18, fontSize: '0.65rem' }} 
                        />
                      )}
                    </Box>
                  }
                  secondary={
                    <Box component="span">
                      {activity.deviceName && (
                        <Typography 
                          variant="caption" 
                          color="text.secondary" 
                          component="span"
                          sx={{ display: 'block' }}
                        >
                          {activity.deviceName}
                        </Typography>
                      )}
                      <Typography 
                        variant="caption" 
                        color="text.disabled" 
                        component="span"
                      >
                        {formatDistanceToNow(new Date(activity.timestamp), { addSuffix: true })}
                      </Typography>
                    </Box>
                  }
                />
                {activity.description && (
                  <IconButton size="small">
                    {expandedItems.has(activity.id) ? <ExpandLess /> : <ExpandMore />}
                  </IconButton>
                )}
              </ListItem>
              
              {activity.description && (
                <Collapse in={expandedItems.has(activity.id)}>
                  <Box 
                    sx={{ 
                      px: 2, 
                      py: 1, 
                      ml: 6, 
                      mr: 2, 
                      mb: 1,
                      backgroundColor: alpha(theme.palette.action.hover, 0.3),
                      borderRadius: 1
                    }}
                  >
                    <Typography variant="caption" color="text.secondary">
                      {activity.description}
                    </Typography>
                  </Box>
                </Collapse>
              )}
              
              {index < filteredActivities.length - 1 && (
                <Divider variant="inset" component="li" />
              )}
            </React.Fragment>
          ))}
        </List>

        {/* Footer */}
        <Box 
          sx={{ 
            p: 1.5, 
            borderTop: `1px solid ${theme.palette.divider}`,
            textAlign: 'center'
          }}
        >
          <Typography variant="caption" color="text.secondary">
            Showing {filteredActivities.length} of {activities.length} activities
          </Typography>
        </Box>
      </Drawer>
    </>
  );
};

export default ActivityFeed;
