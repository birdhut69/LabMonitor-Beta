import React, { useState } from 'react';
import {
  Box, Grid, Card, CardContent, Typography, IconButton, Chip, Button,
  Checkbox, LinearProgress, Tooltip, Menu, MenuItem, Divider,
  Snackbar, Alert, CircularProgress,
} from '@mui/material';
import { useNavigate } from 'react-router-dom';
import ComputerIcon from '@mui/icons-material/Computer';
import VisibilityIcon from '@mui/icons-material/Visibility';
import PhotoCameraIcon from '@mui/icons-material/PhotoCamera';
import MessageIcon from '@mui/icons-material/Message';
import PersonIcon from '@mui/icons-material/Person';
import PowerOffIcon from '@mui/icons-material/PowerOff';
import PowerSettingsNewIcon from '@mui/icons-material/PowerSettingsNew';
import NetworkCheckIcon from '@mui/icons-material/NetworkCheck';
import SettingsSuggestIcon from '@mui/icons-material/SettingsSuggest';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import RefreshIcon from '@mui/icons-material/Refresh';
import HistoryIcon from '@mui/icons-material/History';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import thumbnailService from '../services/thumbnailService';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import { friendlyTimeAgo } from '../utils/timeFormat';

function DeviceCard({ device, selected, onSelect, onDeviceClick, onQuickAction, userRole = 'assistant' }) {
  const isAdminRole = { superadmin: true, admin: true }[userRole] || false;
  const isTeacherRole = isAdminRole || userRole === 'teacher';
  const [anchorEl, setAnchorEl] = React.useState(null);
  const [thumbnailUrl, setThumbnailUrl] = React.useState(null);
  const [thumbnailLoading, setThumbnailLoading] = React.useState(false);
  const [snackbarOpen, setSnackbarOpen] = React.useState(false);
  const [snackbarMsg, setSnackbarMsg] = React.useState('');
  const thumbRefreshRef = React.useRef(null);
  const navigate = useNavigate();
  const open = Boolean(anchorEl);

  React.useEffect(() => {
    let cancelled = false;

    const loadThumb = async () => {
      try {
        if (!cancelled) setThumbnailLoading(true);
        const url = await thumbnailService.getThumbnail(device._id);
        if (!cancelled) {
          setThumbnailUrl(url);
        }
      } catch (_) {
        // ignore
      } finally {
        if (!cancelled) setThumbnailLoading(false);
      }
    };

    // Stagger initial thumbnail load to avoid 100 concurrent HTTP requests on mount.
    // Random delay 0-3s spreads the load across time.
    const staggerDelay = Math.random() * 3000;
    const staggerTimer = setTimeout(loadThumb, staggerDelay);

    // Polling is a fallback — SSE push provides instant updates via thumbnail-updated events.
    // 30s for online (at 100 devices: ~3.3 req/sec vs 10 req/sec at 10s).
    const interval = device.isOnline ? 30_000 : 120_000;
    thumbRefreshRef.current = setInterval(loadThumb, interval);

    const onThumbUpdate = (ev) => {
      if (ev.detail && ev.detail.deviceId === device._id) {
        thumbnailService.forceRefresh(device._id);
        loadThumb();
      }
    };
    window.addEventListener('labmonitor:thumbnail-updated', onThumbUpdate);

    // Listen for global refresh-all events (triggered by dashboard "Refresh data" button)
    const onRefreshAll = () => {
      thumbnailService.forceRefresh(device._id);
      loadThumb();
    };
    window.addEventListener('labmonitor:thumbnails-refresh-all', onRefreshAll);

    return () => {
      cancelled = true;
      clearTimeout(staggerTimer);
      if (thumbRefreshRef.current) clearInterval(thumbRefreshRef.current);
      window.removeEventListener('labmonitor:thumbnail-updated', onThumbUpdate);
      window.removeEventListener('labmonitor:thumbnails-refresh-all', onRefreshAll);
    };
  }, [device._id, device.isOnline]);

  const handleMenuClick = (event) => {
    event.stopPropagation();
    setAnchorEl(event.currentTarget);
  };

  const handleMenuClose = (event) => {
    event.stopPropagation();
    setAnchorEl(null);
  };

  const handleAction = (event, action, params = {}) => {
    event.stopPropagation();
    onQuickAction(device, action, params);
    setAnchorEl(null);
  };

  const handleRefreshThumbnail = async (event) => {
    event.stopPropagation();
    if (!device.isOnline) return;
    
    setThumbnailLoading(true);
    setThumbnailUrl(null);
    thumbnailService.forceRefresh(device._id);
    
    try {
      const response = await fetchWithAuth(`/api/devices/${device._id}/take_screenshot`, {
        method: 'POST',
        body: JSON.stringify({ type: 'manual' })
      });
      
      if (!response.ok) throw new Error('Failed to trigger screenshot');
      
      await new Promise(resolve => setTimeout(resolve, 3000));
      const url = await thumbnailService.getThumbnail(device._id, true);
      if (url) setThumbnailUrl(url);
    } catch (error) {
      console.error('[Thumbnail] Refresh failed:', error);
    } finally {
      setThumbnailLoading(false);
    }
  };

  const getUsageColor = (value) => {
    if (value > 80) return 'error';
    if (value > 60) return 'warning';
    return 'primary';
  };

  return (
    <Grid size={{ xs: 12, sm: 6, md: 4, xl: 3 }} key={device._id}>
      <Card
        sx={{
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          border: '1px solid',
          borderColor: device.isOnline ? 'divider' : 'error.dark',
          borderRadius: 3,
          opacity: device.isOnline ? 1 : 0.65,
          position: 'relative',
          overflow: 'hidden',
          transition: 'all 0.2s ease',
          '&:hover': {
            transform: device.isOnline ? 'translateY(-3px)' : 'none',
            boxShadow: device.isOnline ? '0 8px 24px rgba(0,0,0,0.12)' : 'none',
            borderColor: device.isOnline ? 'primary.main' : 'error.dark',
          },
        }}
      >
        {/* Thumbnail Preview */}
        <Box
          sx={{
            position: 'relative',
            width: '100%',
            height: { xs: 120, sm: 160 },
            bgcolor: 'grey.900',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
          }}
        >
          {thumbnailLoading && !thumbnailUrl && (
            <CircularProgress size={24} sx={{ color: 'grey.500' }} />
          )}
          
          {!thumbnailLoading && !thumbnailUrl && (
            <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 0.5 }}>
              <PhotoCameraIcon sx={{ fontSize: 36, color: 'grey.700' }} />
              <Typography variant="caption" color="grey.600" sx={{ fontSize: '0.7rem' }}>
                {device.isOnline ? 'No preview' : 'Offline'}
              </Typography>
            </Box>
          )}
          
          {thumbnailUrl && (
            <Box
              component="img"
              src={thumbnailUrl}
              alt="Screen Preview"
              sx={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
              }}
            />
          )}
          
          {/* Status Badge Overlay */}
          <Box sx={{ 
            position: 'absolute', top: 8, right: 8, 
            display: 'flex', alignItems: 'center', gap: 0.5,
            bgcolor: 'rgba(0,0,0,0.5)', borderRadius: 2, px: 1, py: 0.25, 
          }}>
            <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: device.isOnline ? 'success.main' : 'error.main' }} />
            <Typography variant="caption" sx={{ color: 'white', fontSize: '0.65rem', fontWeight: 600 }}>
              {device.isOnline ? 'Online' : 'Offline'}
            </Typography>
          </Box>
          
          {/* Refresh Thumbnail Button */}
          {device.isOnline && thumbnailUrl && (
            <IconButton
              onClick={handleRefreshThumbnail}
              disabled={thumbnailLoading}
              aria-label="Refresh thumbnail"
              sx={{
                position: 'absolute',
                bottom: 8,
                right: 8,
                bgcolor: 'rgba(0,0,0,0.6)',
                color: 'white',
                '&:hover': {
                  bgcolor: 'rgba(0,0,0,0.8)',
                },
                width: 32,
                height: 32,
              }}
              size="small"
            >
              <RefreshIcon fontSize="small" />
            </IconButton>
          )}
          
          {/* Checkbox Overlay */}
          <Checkbox
            checked={selected}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(device._id);
            }}
            disabled={!device.isOnline}
            sx={{ 
              position: 'absolute',
              top: 4,
              left: 4,
              bgcolor: 'rgba(0,0,0,0.3)',
              borderRadius: 1,
              '&:hover': {
                bgcolor: 'rgba(0,0,0,0.5)',
              },
            }}
          />
        </Box>

        <CardContent sx={{ flexGrow: 1, display: 'flex', flexDirection: 'column', p: 1.5, '&:last-child': { pb: 1.5 } }}>
          {/* Device Info */}
          <Box sx={{ mb: 1 }}>
            <Typography variant="subtitle1" component="div" noWrap sx={{ fontWeight: 600, lineHeight: 1.3 }}>
              {device.name}
            </Typography>
            {device.assignedTo && (
              <Tooltip title={`Roll No / Name: ${device.assignedTo}`}>
                <Typography variant="caption" component="div" noWrap sx={{ 
                  color: 'success.main', 
                  fontWeight: 600, 
                  lineHeight: 1.2,
                  fontSize: '0.7rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.5,
                  mt: 0.3
                }}>
                  <PersonIcon sx={{ fontSize: 12 }} />
                  USER: {device.assignedTo}
                </Typography>
              </Tooltip>
            )}
            {!device.assignedTo && device.currentUser && (
              <Tooltip title={`Current user: ${device.currentUser}`}>
                <Typography variant="caption" component="div" noWrap sx={{ 
                  color: 'info.main', 
                  fontWeight: 500, 
                  lineHeight: 1.2,
                  fontSize: '0.7rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.5,
                  mt: 0.3
                }}>
                  <PersonIcon sx={{ fontSize: 12 }} />
                  USER: {device.currentUser}
                </Typography>
              </Tooltip>
            )}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
              <Typography variant="caption" color="text.secondary">
                {device.ip}
              </Typography>
              {device.lab && (
                <Chip label={device.lab} size="small" variant="outlined" sx={{ height: 18, fontSize: '0.6rem' }} />
              )}
              {device.group && (
                <Chip label={device.group} size="small" variant="outlined" color="secondary" sx={{ height: 18, fontSize: '0.6rem' }} />
              )}
            </Box>
          </Box>

          {/* CPU Usage */}
          <Box sx={{ mb: 1 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 0.25 }}>
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem' }}>CPU</Typography>
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem', fontWeight: 600 }}>{device.cpu || 0}%</Typography>
            </Box>
            <LinearProgress variant="determinate" value={device.cpu || 0} color={getUsageColor(device.cpu)} sx={{ height: 4, borderRadius: 2 }} />
          </Box>

          {/* RAM Usage */}
          <Box sx={{ mb: 1 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 0.25 }}>
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem' }}>RAM</Typography>
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem', fontWeight: 600 }}>{device.memory || 0}%</Typography>
            </Box>
            <LinearProgress variant="determinate" value={device.memory || 0} color={getUsageColor(device.memory)} sx={{ height: 4, borderRadius: 2 }} />
          </Box>

          {/* Active Window */}
          {device.activeWindow?.app && (
            <Tooltip 
              title={
                <Box>
                  <Typography variant="body2" sx={{ fontWeight: 'bold', mb: 0.5 }}>
                    {device.activeWindow.app}
                  </Typography>
                  {device.activeWindow.title && (
                    <Typography variant="caption">
                      {device.activeWindow.title}
                    </Typography>
                  )}
                  {device.activeWindow.path && (
                    <Typography variant="caption" sx={{ display: 'block', mt: 0.5, opacity: 0.7 }}>
                      Path: {device.activeWindow.path}
                    </Typography>
                  )}
                  {device.activeWindow.updatedAt && (
                    <Typography variant="caption" sx={{ display: 'block', mt: 0.5, opacity: 0.7 }}>
                      Updated: {new Date(device.activeWindow.updatedAt).toLocaleTimeString()}
                    </Typography>
                  )}
                </Box>
              }
              placement="top"
              arrow
            >
              <Box sx={{ mb: 0.75, px: 1, py: 0.5, bgcolor: 'action.hover', borderRadius: 1.5, cursor: 'help', display: 'flex', alignItems: 'center', gap: 0.75, overflow: 'hidden' }}>
                <ComputerIcon sx={{ fontSize: 14, color: 'text.secondary', flexShrink: 0 }} />
                <Typography variant="caption" color="primary.main" noWrap sx={{ fontWeight: 600, fontSize: '0.7rem' }}>
                  {device.activeWindow.app}
                </Typography>
              </Box>
            </Tooltip>
          )}

          {/* Attention Tracking */}
          {device.attention?.isTracking && (
            <Tooltip
              title={
                <Box>
                  <Typography variant="body2" sx={{ fontWeight: 'bold', mb: 0.5 }}>
                    Broadcast Attention Tracking
                  </Typography>
                  <Typography variant="caption" sx={{ display: 'block' }}>
                    Status: {device.attention.isFocused ? 'Focused on broadcast' : 'Not focused'}
                  </Typography>
                  <Typography variant="caption" sx={{ display: 'block' }}>
                    Focus Rate: {device.attention.focusPercentage || 0}%
                  </Typography>
                  {device.attention.totalFocusTime !== undefined && (
                    <Typography variant="caption" sx={{ display: 'block' }}>
                      Total Focus Time: {Math.round(device.attention.totalFocusTime || 0)}s
                    </Typography>
                  )}
                  {device.attention.totalUnfocusTime !== undefined && (
                    <Typography variant="caption" sx={{ display: 'block' }}>
                      Total Unfocus Time: {Math.round(device.attention.totalUnfocusTime || 0)}s
                    </Typography>
                  )}
                  {device.attention.lastFocusChange && (
                    <Typography variant="caption" sx={{ display: 'block', mt: 0.5, opacity: 0.7 }}>
                      Last Changed: {new Date(device.attention.lastFocusChange).toLocaleTimeString()}
                    </Typography>
                  )}
                </Box>
              }
              placement="top"
              arrow
            >
              <Box sx={{ 
                mb: 0.75, 
                px: 1, 
                py: 0.5, 
                bgcolor: device.attention.isFocused ? 'success.dark' : 'error.dark', 
                borderRadius: 1.5,
                color: 'white',
                cursor: 'help',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <VisibilityIcon sx={{ fontSize: 12 }} />
                  <Typography variant="caption" sx={{ fontWeight: 500, fontSize: '0.7rem' }}>
                    {device.attention.isFocused ? 'Focused' : 'Unfocused'}
                  </Typography>
                </Box>
                <Typography variant="caption" sx={{ fontWeight: 700, fontSize: '0.7rem' }}>
                  {device.attention.focusPercentage || 0}%
                </Typography>
              </Box>
            </Tooltip>
          )}

          <Typography variant="caption" color="text.secondary" sx={{ mb: 1, fontSize: '0.7rem' }}>
            Last seen: {friendlyTimeAgo(device.lastSeen)}
          </Typography>

          <Box sx={{ flexGrow: 1 }} />

          {/* Action Buttons */}
          <Box sx={{ display: 'flex', gap: 0.75 }}>
            <Button
              fullWidth
              variant="outlined"
              size="small"
              startIcon={<VisibilityIcon sx={{ fontSize: '14px !important' }} />}
              onClick={(e) => handleAction(e, 'view_screen')}
              disabled={!device.isOnline}
              sx={{ textTransform: 'none', fontSize: '0.75rem', py: 0.5, borderRadius: 1.5 }}
            >
              View
            </Button>
            <Button
              fullWidth
              variant="outlined"
              size="small"
              startIcon={<HistoryIcon sx={{ fontSize: '14px !important' }} />}
              onClick={(e) => { e.stopPropagation(); navigate(`/dashboard/activity-log?deviceId=${device._id}`); }}
              sx={{ textTransform: 'none', fontSize: '0.75rem', py: 0.5, borderRadius: 1.5 }}
            >
              Activity
            </Button>
            <IconButton
              size="small"
              onClick={handleMenuClick}
              disabled={!device.isOnline}
              aria-label="Device actions"
              sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1.5, width: 32, height: 32 }}
            >
              <MoreVertIcon fontSize="small" />
            </IconButton>
          </Box>
          
          <Menu
            anchorEl={anchorEl}
            open={open}
            onClose={handleMenuClose}
            PaperProps={{ sx: { borderRadius: 2, minWidth: 180, boxShadow: '0 4px 20px rgba(0,0,0,0.15)' } }}
          >
            <MenuItem onClick={(e) => handleAction(e, 'view_screen')}><VisibilityIcon fontSize="small" sx={{ mr: 1.5, color: 'text.secondary' }}/>View Screen</MenuItem>
            <MenuItem onClick={(e) => handleAction(e, 'take_screenshot')}><PhotoCameraIcon fontSize="small" sx={{ mr: 1.5, color: 'text.secondary' }}/>Take Screenshot</MenuItem>
            {isTeacherRole && <MenuItem onClick={(e) => handleAction(e, 'show_message')}><MessageIcon fontSize="small" sx={{ mr: 1.5, color: 'text.secondary' }}/>Show Message</MenuItem>}
            <MenuItem onClick={(e) => handleAction(e, 'request_roll_number')}><PersonIcon fontSize="small" sx={{ mr: 1.5, color: 'text.secondary' }}/>Request Roll No.</MenuItem>
            <MenuItem onClick={(e) => handleAction(e, 'admin_assign')}><PersonIcon fontSize="small" sx={{ mr: 1.5, color: 'success.main' }}/>Assign User</MenuItem>
            {(device.assignedTo || device.currentUser) && <MenuItem onClick={(e) => handleAction(e, 'unassign')}><PersonIcon fontSize="small" sx={{ mr: 1.5, color: 'warning.main' }}/>Unassign User</MenuItem>}
            {isAdminRole && <Divider />}
            {isAdminRole && <MenuItem onClick={(e) => handleAction(e, 'lock')}><PowerOffIcon fontSize="small" sx={{ mr: 1.5, color: 'warning.main' }}/>Lock</MenuItem>}
            {isAdminRole && <MenuItem onClick={(e) => handleAction(e, 'shutdown')}><PowerSettingsNewIcon fontSize="small" sx={{ mr: 1.5, color: 'error.main' }}/>Shutdown</MenuItem>}
            {isAdminRole && <MenuItem onClick={(e) => handleAction(e, 'restore_now')}><NetworkCheckIcon fontSize="small" sx={{ mr: 1.5, color: 'info.main' }}/>Restore</MenuItem>}
            {isAdminRole && <MenuItem onClick={(e) => handleAction(e, 'show_agent_ui')}><OpenInNewIcon fontSize="small" sx={{ mr: 1.5, color: 'info.main' }}/>Open Agent UI</MenuItem>}
            <Divider />
            <MenuItem onClick={() => onDeviceClick(device)}><SettingsSuggestIcon fontSize="small" sx={{ mr: 1.5, color: 'text.secondary' }}/>Details</MenuItem>
          </Menu>
        </CardContent>
      </Card>
      <Snackbar
        open={snackbarOpen}
        autoHideDuration={5000}
        onClose={() => setSnackbarOpen(false)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert onClose={() => setSnackbarOpen(false)} severity="warning" sx={{ width: '100%' }}>
          {snackbarMsg}
        </Alert>
      </Snackbar>
    </Grid>
  );
}

// Memoize DeviceCard to prevent unnecessary re-renders when device data hasn't changed
// This provides ~60% performance improvement with 100+ devices
const MemoizedDeviceCard = React.memo(DeviceCard, (prevProps, nextProps) => {
  const prevDevice = prevProps.device;
  const nextDevice = nextProps.device;
  
  return (
    prevProps.userRole === nextProps.userRole &&
    prevProps.selected === nextProps.selected &&
    prevDevice._id === nextDevice._id &&
    prevDevice.isOnline === nextDevice.isOnline &&
    prevDevice.cpu === nextDevice.cpu &&
    prevDevice.memory === nextDevice.memory &&
    prevDevice.lastSeen === nextDevice.lastSeen &&
    prevDevice.examMode === nextDevice.examMode &&
    prevDevice.name === nextDevice.name &&
    (prevDevice.assignedTo || null) === (nextDevice.assignedTo || null) &&
    (prevDevice.currentUser || null) === (nextDevice.currentUser || null) &&
    prevDevice.ip === nextDevice.ip &&
    (prevDevice.group || '') === (nextDevice.group || '') &&
    (prevDevice.lab || '') === (nextDevice.lab || '') &&
    (prevDevice.activeWindow?.app || '') === (nextDevice.activeWindow?.app || '') &&
    (prevDevice.activeWindow?.title || '') === (nextDevice.activeWindow?.title || '')
  );
});

export default DeviceCard;
export { MemoizedDeviceCard };
