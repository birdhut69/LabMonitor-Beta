/**
 * High-performance device grid using react-window for 100+ devices
 * Provides 60+ FPS rendering even with hundreds of devices
 */

/* eslint-disable react-refresh/only-export-components */

import React, { useCallback, useMemo, useRef, useEffect, useState } from 'react';
import { Grid } from 'react-window';
import { Box, Card, CardContent, Typography, Chip, IconButton, Menu, MenuItem, Tooltip, Divider, Snackbar, Alert } from '@mui/material';
import { useNavigate } from 'react-router-dom';
import ComputerIcon from '@mui/icons-material/Computer';
import PowerOffIcon from '@mui/icons-material/PowerOff';
import PowerSettingsNewIcon from '@mui/icons-material/PowerSettingsNew';
import MessageIcon from '@mui/icons-material/Message';
import PhotoCameraIcon from '@mui/icons-material/PhotoCamera';
import PersonIcon from '@mui/icons-material/Person';
import VisibilityIcon from '@mui/icons-material/Visibility';
import HistoryIcon from '@mui/icons-material/History';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import SettingsSuggestIcon from '@mui/icons-material/SettingsSuggest';
import SchoolIcon from '@mui/icons-material/School';
import thumbnailService from '../services/thumbnailService';
import { isDeviceStale, getRealOnlineStatus, friendlyTimeAgo, STALE_THRESHOLD_MS } from '../utils/deviceStatus';

// Constants for grid layout — responsive via getCardDimensions()
const CARD_GAP = 24;

function getCardDimensions(containerWidth) {
  if (containerWidth < 480) return { cardWidth: 260, cardHeight: 340, gap: 12 };
  if (containerWidth < 768) return { cardWidth: 280, cardHeight: 360, gap: 16 };
  return { cardWidth: 320, cardHeight: 380, gap: CARD_GAP };
}

/**
 * Individual Device Card component optimized for virtualization
 */
const VirtualDeviceCard = React.memo(({ device, selected, onSelect, onDeviceClick, onQuickAction }) => {
  const [anchorEl, setAnchorEl] = useState(null);
  const [thumbnailUrl, setThumbnailUrl] = useState(null);
  const [thumbLoading, setThumbLoading] = useState(false);
  const [thumbError, setThumbError] = useState(false);
  const [snackbarOpen, setSnackbarOpen] = useState(false);
  const [snackbarMsg, setSnackbarMsg] = useState('');
  const navigate = useNavigate();
  const open = Boolean(anchorEl);
  const thumbRefreshRef = useRef(null);

  // Calculate real online status
  const isReallyOnline = useMemo(() => getRealOnlineStatus(device), [device.isOnline, device.lastSeen]);
  const isStale = useMemo(() => device.isOnline && isDeviceStale(device), [device.isOnline, device.lastSeen]);

  // Auto-load and refresh thumbnail for all devices.
  // SSE push provides instant updates; polling is a fallback with staggered intervals
  // to avoid thundering herd with 100+ devices.
  useEffect(() => {
    let cancelled = false;

    const loadThumb = async () => {
      try {
        setThumbLoading(true);
        const url = await thumbnailService.getThumbnail(device._id);
        if (!cancelled) {
          setThumbnailUrl(url);
          setThumbError(false);
        }
      } catch (_) {
        if (!cancelled) setThumbError(true);
      } finally {
        if (!cancelled) setThumbLoading(false);
      }
    };

    // Initial load with random stagger (0-3s) to prevent 100 simultaneous requests
    const stagger = Math.random() * 3000;
    const initialTimer = setTimeout(loadThumb, stagger);

    // Auto-refresh: 30s for online (SSE push handles instant updates), 120s for offline
    // At 100 online devices with 30s interval: ~3.3 req/sec (vs 10 req/sec at 10s)
    const interval = isReallyOnline ? 30_000 : 120_000;
    // Stagger the polling start to spread requests across the interval window
    const pollStartDelay = stagger + 1000;
    const pollTimer = setTimeout(() => {
      if (cancelled) return;
      thumbRefreshRef.current = setInterval(loadThumb, interval);
    }, pollStartDelay);

    // Listen for SSE-pushed thumbnail updates for THIS device — instant refresh
    const onThumbUpdate = (ev) => {
      if (ev.detail && ev.detail.deviceId === device._id) {
        thumbnailService.forceRefresh(device._id);
        loadThumb();
      }
    };
    window.addEventListener('labmonitor:thumbnail-updated', onThumbUpdate);

    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
      clearTimeout(pollTimer);
      if (thumbRefreshRef.current) clearInterval(thumbRefreshRef.current);
      window.removeEventListener('labmonitor:thumbnail-updated', onThumbUpdate);
    };
  }, [device._id, isReallyOnline]);

  const handleMenuClick = (e) => {
    e.stopPropagation();
    setAnchorEl(e.currentTarget);
  };

  const handleMenuClose = () => {
    setAnchorEl(null);
  };

  const handleAction = (e, action) => {
    e.stopPropagation();
    handleMenuClose();
    onQuickAction && onQuickAction(device, action);
  };

  const handleCardClick = () => {
    onSelect && onSelect(device._id);
  };

  return (
    <Card 
      onClick={handleCardClick}
      sx={{ 
        cursor: 'pointer',
        transition: 'all 0.15s ease-in-out',
        border: selected ? '2px solid' : '1px solid',
        borderColor: selected ? 'primary.main' : 'divider',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        opacity: isReallyOnline ? 1 : 0.7,
        '&:hover': { 
          transform: 'translateY(-2px)', 
          boxShadow: 3 
        }
      }}
    >
      {/* Screen Thumbnail — always visible */}
      <Box
        sx={{
          width: '100%',
          height: 140,
          bgcolor: 'grey.900',
          position: 'relative',
          overflow: 'hidden',
          borderTopLeftRadius: 'inherit',
          borderTopRightRadius: 'inherit',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {thumbnailUrl ? (
          <img
            src={thumbnailUrl}
            alt={`${device.name} screen`}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            onError={() => setThumbError(true)}
          />
        ) : (
          <Box sx={{ textAlign: 'center', color: 'grey.500' }}>
            <ComputerIcon sx={{ fontSize: 40, color: 'grey.600' }} />
            <Typography variant="caption" display="block" sx={{ color: 'grey.500', mt: 0.5 }}>
              {thumbLoading ? 'Loading...' : isReallyOnline ? 'No preview' : 'Offline'}
            </Typography>
          </Box>
        )}
        {/* Online indicator dot */}
        <Box
          sx={{
            position: 'absolute',
            top: 8,
            right: 8,
            width: 10,
            height: 10,
            borderRadius: '50%',
            bgcolor: isReallyOnline ? 'success.main' : isStale ? 'warning.main' : 'grey.500',
            boxShadow: isReallyOnline ? '0 0 6px rgba(76,175,80,0.6)' : 'none',
            border: '1.5px solid rgba(255,255,255,0.8)',
          }}
        />
        {/* Exam mode badge */}
        {device.examMode && (
          <Chip
            icon={<SchoolIcon sx={{ fontSize: 14 }} />}
            label="Exam"
            color="warning"
            size="small"
            sx={{ position: 'absolute', top: 6, left: 6, height: 22, fontSize: '0.7rem' }}
          />
        )}
      </Box>

      <CardContent sx={{ display: 'flex', flexDirection: 'column', flex: 1, p: 1.5, '&:last-child': { pb: 1.5 } }}>
        {/* Header */}
        <Box sx={{ display: 'flex', alignItems: 'center', mb: 0.5 }}>
          <Typography variant="subtitle2" noWrap sx={{ flex: 1, fontWeight: 600 }}>
            {device.name}
          </Typography>
          <Chip 
            label={isReallyOnline ? 'Online' : isStale ? 'Stale' : 'Offline'} 
            color={isReallyOnline ? 'success' : isStale ? 'warning' : 'default'} 
            size="small"
            sx={{ height: 20, fontSize: '0.65rem' }}
          />
        </Box>

        {/* Assigned User */}
        {device.assignedTo && (
          <Typography variant="caption" noWrap sx={{ color: 'success.main', fontWeight: 600, fontSize: '0.7rem', display: 'flex', alignItems: 'center', gap: 0.3 }}>
            <PersonIcon sx={{ fontSize: 12 }} /> USER: {device.assignedTo}
          </Typography>
        )}
        {!device.assignedTo && device.currentUser && (
          <Typography variant="caption" noWrap sx={{ color: 'info.main', fontWeight: 500, fontSize: '0.7rem', display: 'flex', alignItems: 'center', gap: 0.3 }}>
            <PersonIcon sx={{ fontSize: 12 }} /> USER: {device.currentUser}
          </Typography>
        )}

        {/* Device Info */}
        <Typography variant="caption" color="text.secondary" noWrap>
          {device.ip}{device.lab ? ` • ${device.lab}` : ''}
        </Typography>

        {/* Stats */}
        <Box sx={{ display: 'flex', gap: 0.5, mt: 0.5, mb: 0.5 }}>
          <Chip label={`CPU ${device.cpu || 0}%`} color={device.cpu > 80 ? 'error' : 'primary'} size="small" variant="outlined" sx={{ height: 20, fontSize: '0.65rem' }} />
          <Chip label={`Mem ${device.memory || 0}%`} color={device.memory > 80 ? 'error' : 'primary'} size="small" variant="outlined" sx={{ height: 20, fontSize: '0.65rem' }} />
        </Box>

        {/* Last seen */}
        <Typography variant="caption" color={isStale ? 'warning.main' : 'text.secondary'} sx={{ fontSize: '0.65rem' }}>
          {friendlyTimeAgo(device.lastSeen)}{isStale ? ' ⚠️' : ''}
        </Typography>

        <Box sx={{ flexGrow: 1 }} />

        {/* Action Buttons — compact */}
        <Box sx={{ display: 'flex', gap: 0.5, mt: 0.5 }}>
          <Tooltip title="View Screen">
            <span>
              <IconButton
                size="small"
                onClick={(e) => handleAction(e, 'view_screen')}
                disabled={!isReallyOnline}
                color="primary"
              >
                <VisibilityIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title="Take Screenshot">
            <span>
              <IconButton
                size="small"
                onClick={(e) => handleAction(e, 'take_screenshot')}
                disabled={!isReallyOnline}
              >
                <PhotoCameraIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title="Send Message">
            <span>
              <IconButton
                size="small"
                onClick={(e) => handleAction(e, 'show_message')}
                disabled={!isReallyOnline}
              >
                <MessageIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title="Activity Log">
            <IconButton
              size="small"
              onClick={(e) => { e.stopPropagation(); navigate(`/dashboard/activity-log?deviceId=${device._id}`); }}
            >
              <HistoryIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Box sx={{ flex: 1 }} />
          <Tooltip title="More Actions">
            <span>
              <IconButton
                size="small"
                onClick={handleMenuClick}
                disabled={!isReallyOnline}
              >
                <MoreVertIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </Box>

        <Menu anchorEl={anchorEl} open={open} onClose={handleMenuClose}>
          <MenuItem onClick={(e) => handleAction(e, 'lock')}>
            <PowerOffIcon fontSize="small" sx={{ mr: 1 }}/>Lock
          </MenuItem>
          <MenuItem onClick={(e) => handleAction(e, 'shutdown')}>
            <PowerSettingsNewIcon fontSize="small" sx={{ mr: 1 }}/>Shutdown
          </MenuItem>
          <MenuItem onClick={(e) => handleAction(e, 'request_roll_number')}>
            <PersonIcon fontSize="small" sx={{ mr: 1 }}/>Request Roll Number
          </MenuItem>
          <Divider />
          <MenuItem onClick={() => { handleMenuClose(); onDeviceClick && onDeviceClick(device); }}>
            <SettingsSuggestIcon fontSize="small" sx={{ mr: 1 }}/>More Details...
          </MenuItem>
        </Menu>
      </CardContent>

      <Snackbar
        open={snackbarOpen}
        autoHideDuration={5000}
        onClose={() => setSnackbarOpen(false)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert onClose={() => setSnackbarOpen(false)} severity="warning">
          {snackbarMsg}
        </Alert>
      </Snackbar>
    </Card>
  );
});

VirtualDeviceCard.displayName = 'VirtualDeviceCard';

/**
 * Main Virtualized Device Grid Component
 */
export default function VirtualizedDeviceGrid({ 
  devices, 
  selected = [], 
  onSelect, 
  onDeviceClick, 
  onQuickAction 
}) {
  const gridRef = useRef(null);

  // Calculate grid dimensions based on device count
  const getColumnCount = useCallback((width) => {
    const { cardWidth, gap } = getCardDimensions(width);
    return Math.max(1, Math.floor(width / (cardWidth + gap)));
  }, []);

  // Cell renderer for react-window v2
  // In v2, custom data is passed via cellProps (not itemData/data).
  // The cell component receives: columnIndex, rowIndex, style, plus any cellProps.
  const Cell = useCallback(({ columnIndex, rowIndex, style, devices: cellDevices, columnCount: cellColumnCount, selected: cellSelected, onSelect: cellOnSelect, onDeviceClick: cellOnDeviceClick, onQuickAction: cellOnQuickAction, containerWidth }) => {
    const index = rowIndex * cellColumnCount + columnIndex;
    
    if (index >= cellDevices.length) {
      return null;
    }

    const device = cellDevices[index];
    const isSelected = cellSelected.includes(device._id);
    const { gap } = getCardDimensions(containerWidth || 1024);

    return (
      <div style={{
        ...style,
        padding: gap / 2,
        boxSizing: 'border-box'
      }}>
        <VirtualDeviceCard
          device={device}
          selected={isSelected}
          onSelect={cellOnSelect}
          onDeviceClick={cellOnDeviceClick}
          onQuickAction={cellOnQuickAction}
        />
      </div>
    );
  }, []);

  // Empty state
  if (!devices || devices.length === 0) {
    return (
      <Box sx={{ textAlign: 'center', mt: 8, color: 'text.secondary' }}>
        <Typography variant="h6">No devices to display</Typography>
        <Typography variant="body2">Devices will appear here once they connect.</Typography>
      </Box>
    );
  }

  return (
    <Box sx={{ width: '100%', height: 'calc(100vh - 280px)', minHeight: 400 }}>
      <GridSizer
        devices={devices}
        selected={selected}
        onSelect={onSelect}
        onDeviceClick={onDeviceClick}
        onQuickAction={onQuickAction}
        getColumnCount={getColumnCount}
        Cell={Cell}
        gridRef={gridRef}
      />
    </Box>
  );
}

/**
 * Inner component that measures its parent and renders the react-window Grid.
 * Uses ResizeObserver so the grid adapts when the viewport changes.
 */
function GridSizer({ devices, selected, onSelect, onDeviceClick, onQuickAction, getColumnCount, Cell, gridRef }) {
  const containerRef = useRef(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        setSize(prev => {
          if (prev.width === Math.round(width) && prev.height === Math.round(height)) return prev;
          return { width: Math.round(width), height: Math.round(height) };
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { width, height } = size;
  const columnCount = width > 0 ? getColumnCount(width) : 1;
  const rowCount = Math.ceil(devices.length / columnCount);
  const { cardHeight, gap } = getCardDimensions(width);

  return (
    <div ref={containerRef} style={{ width: '100%', height: '100%' }}>
      {width > 0 && height > 0 && (
        <Grid
          gridRef={gridRef}
          cellComponent={Cell}
          columnCount={columnCount}
          columnWidth={width / columnCount}
          rowCount={rowCount}
          rowHeight={cardHeight + gap}
          overscanCount={2}
          cellProps={{
            devices,
            columnCount,
            selected,
            onSelect,
            onDeviceClick,
            onQuickAction,
            containerWidth: width
          }}
          style={{ height, width }}
        />
      )}
    </div>
  );
}

// Re-export utility functions for backward compatibility
export { isDeviceStale, getRealOnlineStatus, friendlyTimeAgo, STALE_THRESHOLD_MS };
