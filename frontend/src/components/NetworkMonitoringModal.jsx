import React, { useState, useEffect } from 'react';
import {
  Dialog, DialogTitle, DialogContent, DialogActions,
  Box, Typography, Button, Card, CardContent, Paper, Chip,
  FormControl, InputLabel, Select, MenuItem,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  List, ListItem, ListItemIcon, ListItemText,
  Grid,
} from '@mui/material';
import NetworkCheckIcon from '@mui/icons-material/NetworkCheck';
import SpeedIcon from '@mui/icons-material/Speed';
import DataUsageIcon from '@mui/icons-material/DataUsage';
import WarningIcon from '@mui/icons-material/Warning';
import ComputerIcon from '@mui/icons-material/Computer';
import { fetchWithAuth } from '../utils/fetchWithAuth';

export default function NetworkMonitoringModal({ open, onClose, devices }) {
  const [networkData, setNetworkData] = useState({});
  const [selectedDevice, setSelectedDevice] = useState('');
  const [timeRange, setTimeRange] = useState('1h');

  useEffect(() => {
    if (open && devices.length > 0) {
      setSelectedDevice(devices[0]._id);
      fetchNetworkData(devices[0]._id, timeRange);
    }
  }, [open, devices, timeRange]);

  const fetchNetworkData = async (deviceId, range) => {
    try {
      const res = await fetchWithAuth(`/api/devices/${deviceId}/network-stats?range=${range}`);
      const data = await res.json();
      setNetworkData(data);
    } catch (err) {
      console.error('Failed to fetch network data:', err);
    }
  };

  const handleDeviceChange = (deviceId) => {
    setSelectedDevice(deviceId);
    fetchNetworkData(deviceId, timeRange);
  };

  const onlineDevices = devices.filter(d => d.isOnline);

  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth>
      <DialogTitle>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <NetworkCheckIcon />
          Network Monitoring
        </Box>
      </DialogTitle>
      <DialogContent>
        <Box sx={{ mb: 3 }}>
          <Grid container spacing={2} alignItems="center">
            <Grid xs={12} md={6}>
              <FormControl fullWidth>
                <InputLabel>Select Device</InputLabel>
                <Select
                  value={selectedDevice}
                  onChange={(e) => handleDeviceChange(e.target.value)}
                  label="Select Device"
                >
                  {onlineDevices.map(device => (
                    <MenuItem key={device._id} value={device._id}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        <ComputerIcon />
                        {device.name} ({device.ip})
                      </Box>
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Grid>
            <Grid xs={12} md={6}>
              <FormControl fullWidth>
                <InputLabel>Time Range</InputLabel>
                <Select
                  value={timeRange}
                  onChange={(e) => setTimeRange(e.target.value)}
                  label="Time Range"
                >
                  <MenuItem value="1h">Last Hour</MenuItem>
                  <MenuItem value="6h">Last 6 Hours</MenuItem>
                  <MenuItem value="24h">Last 24 Hours</MenuItem>
                </Select>
              </FormControl>
            </Grid>
          </Grid>
        </Box>

        {networkData && Object.keys(networkData).length > 0 ? (
          <>
            <Grid container spacing={3} sx={{ mb: 3 }}>
              <Grid xs={12} md={3}>
                <Card>
                  <CardContent>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <SpeedIcon color="primary" />
                      <Typography variant="h6">Download Speed</Typography>
                    </Box>
                    <Typography variant="h4" color="primary">
                      {networkData.downloadSpeed || '0'} Mbps
                    </Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid xs={12} md={3}>
                <Card>
                  <CardContent>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <SpeedIcon color="secondary" />
                      <Typography variant="h6">Upload Speed</Typography>
                    </Box>
                    <Typography variant="h4" color="secondary">
                      {networkData.uploadSpeed || '0'} Mbps
                    </Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid xs={12} md={3}>
                <Card>
                  <CardContent>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <DataUsageIcon color="success" />
                      <Typography variant="h6">Data Used</Typography>
                    </Box>
                    <Typography variant="h4" color="success.main">
                      {networkData.dataUsed || '0'} GB
                    </Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid xs={12} md={3}>
                <Card>
                  <CardContent>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <NetworkCheckIcon color="warning" />
                      <Typography variant="h6">Latency</Typography>
                    </Box>
                    <Typography variant="h4" color="warning.main">
                      {networkData.latency || '0'} ms
                    </Typography>
                  </CardContent>
                </Card>
              </Grid>
            </Grid>

            <Box sx={{ mb: 3 }}>
              <Typography variant="h6" sx={{ mb: 2 }}>Network Usage History</Typography>
              <Paper variant="outlined" sx={{ p: 2, height: 300, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Typography color="text.secondary">
                  Network usage chart would be displayed here
                </Typography>
              </Paper>
            </Box>

            <Box sx={{ mb: 3 }}>
              <Typography variant="h6" sx={{ mb: 2 }}>Active Connections</Typography>
              <TableContainer component={Paper} variant="outlined">
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableCell>Protocol</TableCell>
                      <TableCell>Local Address</TableCell>
                      <TableCell>Remote Address</TableCell>
                      <TableCell>Status</TableCell>
                      <TableCell>Data Transferred</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {(networkData.connections || []).map((conn, idx) => (
                      <TableRow key={idx}>
                        <TableCell>{conn.protocol}</TableCell>
                        <TableCell>{conn.localAddress}</TableCell>
                        <TableCell>{conn.remoteAddress}</TableCell>
                        <TableCell>
                          <Chip 
                            label={conn.status} 
                            color={conn.status === 'ESTABLISHED' ? 'success' : 'default'}
                            size="small"
                          />
                        </TableCell>
                        <TableCell>{conn.dataTransferred}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            </Box>

            <Box>
              <Typography variant="h6" sx={{ mb: 2 }}>Network Alerts</Typography>
              <List>
                {(networkData.alerts || []).map((alert, idx) => (
                  <ListItem key={idx}>
                    <ListItemIcon>
                      <WarningIcon color="warning" />
                    </ListItemIcon>
                    <ListItemText
                      primary={alert.message}
                      secondary={new Date(alert.timestamp).toLocaleString()}
                    />
                  </ListItem>
                ))}
              </List>
            </Box>
          </>
        ) : (
          <Box sx={{ textAlign: 'center', py: 4 }}>
            <NetworkCheckIcon sx={{ fontSize: 64, color: 'text.secondary', mb: 2 }} />
            <Typography variant="h6" color="text.secondary">
              No network data available
            </Typography>
            <Typography variant="body2" color="text.secondary" component="div">
              Select a device to view network statistics
            </Typography>
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
