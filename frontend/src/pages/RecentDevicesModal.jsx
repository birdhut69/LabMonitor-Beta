import React, { useState } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Box,
  Typography,
  List,
  ListItem,
  ListItemText,
  ListItemIcon,
  Chip,
  Tabs,
  Tab,
  Divider,
  IconButton,
  Tooltip,
  CircularProgress,
  Alert
} from '@mui/material';
import {
  Computer as ComputerIcon,
  WifiOff as OfflineIcon,
  Wifi as OnlineIcon,
  AccessTime as RecentIcon,
  Refresh as RefreshIcon,
  Close as CloseIcon
} from '@mui/icons-material';

function RecentDevicesModal({ open, onClose, devices }) {
  const [activeTab, setActiveTab] = useState(0);
  const [loading, setLoading] = useState(false);
  const [lastSeenThreshold] = useState(24); // Hours

  // Calculate recent devices (seen in last 24 hours)
  const recentDevices = devices.filter(device => {
    if (!device.lastSeen) return false;
    const hoursSinceLastSeen = (Date.now() - new Date(device.lastSeen).getTime()) / (1000 * 60 * 60);
    return hoursSinceLastSeen <= lastSeenThreshold;
  });

  // Get offline devices
  const offlineDevices = devices.filter(device => !device.isOnline);

  // Get online devices
  const onlineDevices = devices.filter(device => device.isOnline);

  const handleRefresh = async () => {
    setLoading(true);
    // Simulate refresh delay
    setTimeout(() => setLoading(false), 1000);
  };

  const formatLastSeen = (lastSeen) => {
    if (!lastSeen) return 'Never';
    const now = new Date();
    const lastSeenDate = new Date(lastSeen);
    const diffMs = now - lastSeenDate;
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    const diffMinutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
    
    if (diffHours > 0) {
      return `${diffHours}h ${diffMinutes}m ago`;
    } else {
      return `${diffMinutes}m ago`;
    }
  };

  const getDeviceStatusColor = (device) => {
    if (device.isOnline) return 'success';
    if (device.lastSeen) {
      const hoursSinceLastSeen = (Date.now() - new Date(device.lastSeen).getTime()) / (1000 * 60 * 60);
      if (hoursSinceLastSeen <= 1) return 'warning';
      if (hoursSinceLastSeen <= 24) return 'info';
    }
    return 'error';
  };

  const renderDeviceList = (deviceList, emptyMessage) => (
    <Box>
      {deviceList.length === 0 ? (
        <Box sx={{ textAlign: 'center', py: 4 }}>
          <Typography variant="body1" color="text.secondary">
            {emptyMessage}
          </Typography>
        </Box>
      ) : (
        <List sx={{ maxHeight: 400, overflow: 'auto' }}>
          {deviceList.map((device, index) => (
            <React.Fragment key={device._id}>
              <ListItem sx={{ py: 2 }}>
                <ListItemIcon>
                  <Box sx={{ position: 'relative' }}>
                    <ComputerIcon 
                      sx={{ 
                        fontSize: 32, 
                        color: device.isOnline ? 'success.main' : 'grey.500' 
                      }} 
                    />
                    {device.isOnline ? (
                      <OnlineIcon 
                        sx={{ 
                          position: 'absolute', 
                          bottom: -2, 
                          right: -2, 
                          fontSize: 16, 
                          color: 'success.main',
                          bgcolor: 'white',
                          borderRadius: '50%'
                        }} 
                      />
                    ) : (
                      <OfflineIcon 
                        sx={{ 
                          position: 'absolute', 
                          bottom: -2, 
                          right: -2, 
                          fontSize: 16, 
                          color: 'error.main',
                          bgcolor: 'white',
                          borderRadius: '50%'
                        }} 
                      />
                    )}
                  </Box>
                </ListItemIcon>
                <ListItemText
                  primaryTypographyProps={{ component: 'div' }}
                  primary={
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
                      <Typography variant="h6" sx={{ fontWeight: 600 }} component="span">
                        {device.name}
                      </Typography>
                      <Chip 
                        label={device.isOnline ? 'Online' : 'Offline'} 
                        size="small" 
                        color={device.isOnline ? 'success' : 'error'}
                        variant="outlined"
                      />
                    </Box>
                  }
                  secondaryTypographyProps={{ component: 'div' }}
                  secondary={
                    <Box>
                      <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
                        IP: {device.ip}
                      </Typography>
                      {/* Lab information removed */}
                      {device.lastSeen && (
                        <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
                          Last seen: {formatLastSeen(device.lastSeen)}
                        </Typography>
                      )}
                                             {device.cpu !== undefined && (
                         <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
                           CPU: {device.cpu}% | RAM: {device.memory}%
                           {device.diskUsage !== undefined && device.diskUsage > 0 && ` | Disk: ${device.diskUsage}%`}
                         </Typography>
                       )}
                       {device.uptime && device.uptime > 0 && (
                         <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
                           Uptime: {Math.floor(device.uptime / 3600)}h {Math.floor((device.uptime % 3600) / 60)}m
                         </Typography>
                       )}
                       {device.networkStats && (
                         <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
                           Network: {(device.networkStats.bytesReceived / 1024 / 1024).toFixed(1)}MB ↓ {(device.networkStats.bytesSent / 1024 / 1024).toFixed(1)}MB ↑
                         </Typography>
                       )}
                    </Box>
                  }
                />
                <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 1 }}>
                  <Chip 
                    label={device.status || 'Unknown'} 
                    size="small" 
                    color={getDeviceStatusColor(device)}
                    variant="outlined"
                  />
                  {device.processes && (
                    <Typography variant="caption" color="text.secondary">
                      {device.processes.length} processes
                    </Typography>
                  )}
                </Box>
              </ListItem>
              {index < deviceList.length - 1 && <Divider />}
            </React.Fragment>
          ))}
        </List>
      )}
    </Box>
  );

  return (
    <Dialog 
      open={open} 
      onClose={onClose} 
      maxWidth="md" 
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: 3,
          maxHeight: '80vh'
        }
      }}
    >
      <DialogTitle sx={{ 
        display: 'flex', 
        justifyContent: 'space-between', 
        alignItems: 'center',
        pb: 1
      }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <RecentIcon sx={{ color: 'primary.main' }} />
          <Typography variant="h6" sx={{ fontWeight: 600 }}>
            Device Status Overview
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Tooltip title="Refresh">
            <IconButton 
              onClick={handleRefresh} 
              disabled={loading}
              size="small"
            >
              {loading ? <CircularProgress size={20} /> : <RefreshIcon />}
            </IconButton>
          </Tooltip>
          <IconButton onClick={onClose} size="small">
            <CloseIcon />
          </IconButton>
        </Box>
      </DialogTitle>

      <DialogContent sx={{ p: 0 }}>
        <Box sx={{ borderBottom: 1, borderColor: 'divider' }}>
          <Tabs 
            value={activeTab} 
            onChange={(e, newValue) => setActiveTab(newValue)}
            sx={{ px: 2 }}
          >
            <Tab 
              label={
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <OnlineIcon fontSize="small" />
                  Online ({onlineDevices.length})
                </Box>
              } 
            />
            <Tab 
              label={
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <OfflineIcon fontSize="small" />
                  Offline ({offlineDevices.length})
                </Box>
              } 
            />
            <Tab 
              label={
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <RecentIcon fontSize="small" />
                  Recent ({recentDevices.length})
                </Box>
              } 
            />
          </Tabs>
        </Box>

        <Box sx={{ p: 2 }}>
          {activeTab === 0 && (
            <Box>
              <Alert severity="info" sx={{ mb: 2 }}>
                Devices currently connected and responding to monitoring
              </Alert>
              {renderDeviceList(onlineDevices, 'No devices are currently online')}
            </Box>
          )}
          
          {activeTab === 1 && (
            <Box>
              <Alert severity="warning" sx={{ mb: 2 }}>
                Devices that are not responding to monitoring requests
              </Alert>
              {renderDeviceList(offlineDevices, 'All devices are currently online')}
            </Box>
          )}
          
          {activeTab === 2 && (
            <Box>
              <Alert severity="info" sx={{ mb: 2 }}>
                Devices that have been active in the last {lastSeenThreshold} hours
              </Alert>
              {renderDeviceList(recentDevices, 'No devices have been active recently')}
            </Box>
          )}
        </Box>
      </DialogContent>

      <DialogActions sx={{ p: 2, pt: 1 }}>
        <Button onClick={onClose} variant="outlined">
          Close
        </Button>
        <Button 
          onClick={handleRefresh} 
          variant="contained" 
          disabled={loading}
          startIcon={loading ? <CircularProgress size={16} /> : <RefreshIcon />}
        >
          {loading ? 'Refreshing...' : 'Refresh'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default RecentDevicesModal; 