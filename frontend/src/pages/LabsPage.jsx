import React, { useState, useEffect, useCallback } from 'react';
import { useDevices } from '../contexts/DeviceContext';
import {
  Box,
  Typography,
  Paper,
  Grid,
  Card,
  CardContent,
  CardActions,
  Button,
  TextField,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  IconButton,
  Chip,
  Alert,
  Snackbar,
  Tooltip,
  Divider,
  InputAdornment,
  Skeleton,
  Avatar,
  Checkbox,
  FormControlLabel,
  Tabs,
  Tab
} from '@mui/material';
import {
  Add as AddIcon,
  Edit as EditIcon,
  Delete as DeleteIcon,
  Computer as ComputerIcon,
  LocationOn as LocationIcon,
  People as PeopleIcon,
  Search as SearchIcon,
  Refresh as RefreshIcon,
  CheckCircle as OnlineIcon,
  Cancel as OfflineIcon,
  MeetingRoom as LabIcon,
  DevicesOther as DevicesIcon,
  RemoveCircle as RemoveIcon,
  AddCircle as AddCircleIcon
} from '@mui/icons-material';
import { fetchWithAuth } from '../utils/fetchWithAuth';

function LabsPage() {
  const { devices, fetchDevices, refreshDevices } = useDevices();
  const [labs, setLabs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingLab, setEditingLab] = useState(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [labToDelete, setLabToDelete] = useState(null);
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' });
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    location: '',
    capacity: 30
  });
  
  // Device management state
  const [deviceDialogOpen, setDeviceDialogOpen] = useState(false);
  const [managingLab, setManagingLab] = useState(null);
  const [selectedDevices, setSelectedDevices] = useState([]);
  const [deviceSearch, setDeviceSearch] = useState('');
  const [deviceTab, setDeviceTab] = useState(0); // 0 = current devices, 1 = add devices
  const [savingDevices, setSavingDevices] = useState(false);

  const fetchLabs = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetchWithAuth('/api/labs');
      if (res.ok) {
        const data = await res.json();
        setLabs(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      console.error('Failed to fetch labs:', err);
      setSnackbar({ open: true, message: 'Failed to load labs', severity: 'error' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchLabs();
    fetchDevices(); // from DeviceContext
  }, [fetchLabs, fetchDevices]);

  const handleOpenDialog = (lab = null) => {
    if (lab) {
      setEditingLab(lab);
      setFormData({
        name: lab.name || '',
        description: lab.description || '',
        location: lab.location || '',
        capacity: lab.capacity || 30
      });
    } else {
      setEditingLab(null);
      setFormData({ name: '', description: '', location: '', capacity: 30 });
    }
    setDialogOpen(true);
  };

  const handleCloseDialog = () => {
    setDialogOpen(false);
    setEditingLab(null);
    setFormData({ name: '', description: '', location: '', capacity: 30 });
  };

  const handleSave = async () => {
    if (!formData.name.trim()) {
      setSnackbar({ open: true, message: 'Lab name is required', severity: 'warning' });
      return;
    }

    try {
      const url = editingLab ? `/api/labs/${editingLab._id}` : '/api/labs';
      const method = editingLab ? 'PUT' : 'POST';
      
      const res = await fetchWithAuth(url, {
        method,
        body: JSON.stringify(formData)
      });

      if (res.ok) {
        setSnackbar({ 
          open: true, 
          message: editingLab ? 'Lab updated successfully' : 'Lab created successfully', 
          severity: 'success' 
        });
        handleCloseDialog();
        fetchLabs();
      } else {
        const err = await res.json();
        const errMsg = typeof err.error === 'string' ? err.error : (err.error?.message || err.message || 'Failed to save lab');
        setSnackbar({ open: true, message: errMsg, severity: 'error' });
      }
    } catch (err) {
      console.error('Save lab error:', err);
      setSnackbar({ open: true, message: 'Failed to save lab', severity: 'error' });
    }
  };

  const handleDeleteConfirm = (lab) => {
    setLabToDelete(lab);
    setDeleteConfirmOpen(true);
  };

  const handleDelete = async () => {
    if (!labToDelete) return;

    try {
      const res = await fetchWithAuth(`/api/labs/${labToDelete._id}`, {
        method: 'DELETE'
      });

      if (res.ok) {
        setSnackbar({ open: true, message: 'Lab deleted successfully', severity: 'success' });
        fetchLabs();
      } else {
        setSnackbar({ open: true, message: 'Failed to delete lab', severity: 'error' });
      }
    } catch (err) {
      console.error('Delete lab error:', err);
      setSnackbar({ open: true, message: 'Failed to delete lab', severity: 'error' });
    } finally {
      setDeleteConfirmOpen(false);
      setLabToDelete(null);
    }
  };

  const getLabDevices = (labName) => {
    return devices.filter(d => d.lab === labName);
  };

  const getOnlineCount = (labName) => {
    return getLabDevices(labName).filter(d => d.isOnline).length;
  };

  // Device management functions
  const handleOpenDeviceDialog = (lab) => {
    setManagingLab(lab);
    setSelectedDevices([]);
    setDeviceSearch('');
    setDeviceTab(0);
    setDeviceDialogOpen(true);
  };

  const handleCloseDeviceDialog = () => {
    setDeviceDialogOpen(false);
    setManagingLab(null);
    setSelectedDevices([]);
    setDeviceSearch('');
  };

  const getDevicesInLab = () => {
    if (!managingLab) return [];
    return devices.filter(d => d.lab === managingLab.name);
  };

  const getDevicesNotInLab = () => {
    if (!managingLab) return [];
    return devices.filter(d => d.lab !== managingLab.name);
  };

  const toggleDeviceSelection = (deviceId) => {
    setSelectedDevices(prev => 
      prev.includes(deviceId) 
        ? prev.filter(id => id !== deviceId)
        : [...prev, deviceId]
    );
  };

  const selectAllDevices = (deviceList) => {
    const ids = deviceList.map(d => d._id);
    const allSelected = ids.every(id => selectedDevices.includes(id));
    if (allSelected) {
      setSelectedDevices(prev => prev.filter(id => !ids.includes(id)));
    } else {
      setSelectedDevices(prev => [...new Set([...prev, ...ids])]);
    }
  };

  const handleAddDevicesToLab = async () => {
    if (!managingLab || selectedDevices.length === 0) return;
    
    setSavingDevices(true);
    try {
      const res = await fetchWithAuth(`/api/labs/${managingLab._id}/devices`, {
        method: 'POST',
        body: JSON.stringify({ deviceIds: selectedDevices })
      });

      const responseData = await res.json();
      
      if (res.ok) {
        setSnackbar({ 
          open: true, 
          message: `Added ${responseData.assigned} device(s) to ${managingLab.name}`, 
          severity: 'success' 
        });
        setSelectedDevices([]);
        await refreshDevices({ force: true });
      } else {
        const errMsg = typeof responseData.error === 'string' ? responseData.error : (responseData.error?.message || 'Failed to add devices');
        setSnackbar({ open: true, message: errMsg, severity: 'error' });
      }
    } catch (err) {
      console.error('[Labs] Add devices error:', err);
      setSnackbar({ open: true, message: 'Failed to add devices', severity: 'error' });
    } finally {
      setSavingDevices(false);
    }
  };

  const handleRemoveDevicesFromLab = async () => {
    if (!managingLab || selectedDevices.length === 0) return;
    
    setSavingDevices(true);
    try {
      const res = await fetchWithAuth(`/api/labs/${managingLab._id}/devices`, {
        method: 'DELETE',
        body: JSON.stringify({ deviceIds: selectedDevices, targetLab: '' })
      });

      const data = await res.json();
      
      if (res.ok) {
        setSnackbar({ 
          open: true, 
          message: `Removed ${data.removed} device(s) from ${managingLab.name}`, 
          severity: 'success' 
        });
        setSelectedDevices([]);
        await refreshDevices({ force: true });
      } else {
        const errMsg = typeof data.error === 'string' ? data.error : (data.error?.message || 'Failed to remove devices');
        setSnackbar({ open: true, message: errMsg, severity: 'error' });
      }
    } catch (err) {
      console.error('Remove devices error:', err);
      setSnackbar({ open: true, message: 'Failed to remove devices', severity: 'error' });
    } finally {
      setSavingDevices(false);
    }
  };

  const filterDevicesBySearch = (deviceList) => {
    if (!deviceSearch) return deviceList;
    const s = deviceSearch.toLowerCase();
    return deviceList.filter(d => 
      d.name?.toLowerCase().includes(s) ||
      d.ip?.toLowerCase().includes(s) ||
      d.assignedTo?.toLowerCase().includes(s) ||
      d.currentUser?.toLowerCase().includes(s)
    );
  };

  const filteredLabs = labs.filter(lab => 
    lab.name?.toLowerCase().includes(search.toLowerCase()) ||
    lab.location?.toLowerCase().includes(search.toLowerCase()) ||
    lab.description?.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <Box sx={{ p: { xs: 1.5, sm: 3 } }}>
      {/* Header */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4" sx={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 1, fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>
            <LabIcon color="primary" fontSize="large" />
            Labs Management
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            Manage computer labs and their configurations
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Tooltip title="Refresh">
            <IconButton onClick={() => { fetchLabs(); refreshDevices({ force: true }); }} color="primary">
              <RefreshIcon />
            </IconButton>
          </Tooltip>
          <Button
            variant="contained"
            startIcon={<AddIcon />}
            onClick={() => handleOpenDialog()}
            sx={{ borderRadius: 2 }}
          >
            Create Lab
          </Button>
        </Box>
      </Box>

      {/* Search */}
      <Paper sx={{ p: 2, mb: 3 }}>
        <TextField
          fullWidth
          placeholder="Search labs by name, location, or description..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon color="action" />
              </InputAdornment>
            ),
          }}
          sx={{ '& .MuiOutlinedInput-root': { borderRadius: 2 } }}
        />
      </Paper>

      {/* Labs Grid */}
      {loading ? (
        <Grid container spacing={3}>
          {[1, 2, 3, 4].map(i => (
            <Grid item xs={12} sm={6} md={4} lg={3} key={i}>
              <Skeleton variant="rectangular" height={200} sx={{ borderRadius: 2 }} />
            </Grid>
          ))}
        </Grid>
      ) : filteredLabs.length === 0 ? (
        <Paper sx={{ p: 6, textAlign: 'center' }}>
          <LabIcon sx={{ fontSize: 64, color: 'text.disabled', mb: 2 }} />
          <Typography variant="h6" color="text.secondary">
            {search ? 'No labs match your search' : 'No labs created yet'}
          </Typography>
          <Typography variant="body2" color="text.disabled" sx={{ mb: 3 }}>
            {search ? 'Try adjusting your search terms' : 'Create your first lab to get started'}
          </Typography>
          {!search && (
            <Button variant="contained" startIcon={<AddIcon />} onClick={() => handleOpenDialog()}>
              Create First Lab
            </Button>
          )}
        </Paper>
      ) : (
        <Grid container spacing={3}>
          {filteredLabs.map(lab => {
            const labDevices = getLabDevices(lab.name);
            const onlineCount = getOnlineCount(lab.name);
            const offlineCount = labDevices.length - onlineCount;
            
            return (
              <Grid item xs={12} sm={6} md={4} lg={3} key={lab._id}>
                <Card 
                  sx={{ 
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    transition: 'all 0.2s ease',
                    '&:hover': {
                      transform: 'translateY(-4px)',
                      boxShadow: 6
                    }
                  }}
                >
                  <CardContent sx={{ flexGrow: 1 }}>
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 2 }}>
                      <Avatar sx={{ bgcolor: 'primary.main', width: 48, height: 48 }}>
                        <LabIcon />
                      </Avatar>
                      <Box sx={{ display: 'flex', gap: 0.5 }}>
                        <Tooltip title="Edit">
                          <IconButton size="small" onClick={() => handleOpenDialog(lab)}>
                            <EditIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title="Delete">
                          <IconButton size="small" color="error" onClick={() => handleDeleteConfirm(lab)}>
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </Box>
                    </Box>

                    <Typography variant="h6" sx={{ fontWeight: 600, mb: 1 }}>
                      {lab.name}
                    </Typography>
                    
                    {lab.description && (
                      <Typography variant="body2" color="text.secondary" sx={{ mb: 2, minHeight: 40 }}>
                        {lab.description}
                      </Typography>
                    )}

                    <Divider sx={{ my: 1.5 }} />

                    {lab.location && (
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                        <LocationIcon fontSize="small" color="action" />
                        <Typography variant="body2" color="text.secondary">
                          {lab.location}
                        </Typography>
                      </Box>
                    )}

                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                      <PeopleIcon fontSize="small" color="action" />
                      <Typography variant="body2" color="text.secondary">
                        Capacity: {lab.capacity || 'N/A'}
                      </Typography>
                    </Box>

                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <ComputerIcon fontSize="small" color="action" />
                      <Typography variant="body2" color="text.secondary">
                        {labDevices.length} devices
                      </Typography>
                    </Box>
                  </CardContent>

                  <CardActions sx={{ px: 2, pb: 2, pt: 0, justifyContent: 'space-between' }}>
                    <Box sx={{ display: 'flex', gap: 1 }}>
                      <Chip 
                        icon={<OnlineIcon />} 
                        label={`${onlineCount} Online`} 
                        size="small" 
                        color="success"
                        variant="outlined"
                      />
                      <Chip 
                        icon={<OfflineIcon />} 
                        label={`${offlineCount} Offline`} 
                        size="small" 
                        color="default"
                        variant="outlined"
                      />
                    </Box>
                    <Button
                      size="small"
                      startIcon={<DevicesIcon />}
                      onClick={() => handleOpenDeviceDialog(lab)}
                      sx={{ textTransform: 'none' }}
                    >
                      Manage
                    </Button>
                  </CardActions>
                </Card>
              </Grid>
            );
          })}
        </Grid>
      )}

      {/* Create/Edit Dialog */}
      <Dialog open={dialogOpen} onClose={handleCloseDialog} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ pb: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <LabIcon color="primary" />
            {editingLab ? 'Edit Lab' : 'Create New Lab'}
          </Box>
        </DialogTitle>
        <DialogContent>
          <Box sx={{ pt: 1 }}>
            <TextField
              fullWidth
              label="Lab Name"
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              required
              sx={{ mb: 2 }}
            />
            <TextField
              fullWidth
              label="Description"
              value={formData.description}
              onChange={(e) => setFormData({ ...formData, description: e.target.value })}
              multiline
              rows={2}
              sx={{ mb: 2 }}
            />
            <TextField
              fullWidth
              label="Location"
              value={formData.location}
              onChange={(e) => setFormData({ ...formData, location: e.target.value })}
              placeholder="e.g., Building A, Room 101"
              sx={{ mb: 2 }}
            />
            <TextField
              fullWidth
              label="Capacity"
              type="number"
              value={formData.capacity}
              onChange={(e) => setFormData({ ...formData, capacity: parseInt(e.target.value) || 0 })}
              inputProps={{ min: 1 }}
            />
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={handleCloseDialog}>Cancel</Button>
          <Button variant="contained" onClick={handleSave}>
            {editingLab ? 'Update' : 'Create'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog open={deleteConfirmOpen} onClose={() => setDeleteConfirmOpen(false)}>
        <DialogTitle>Delete Lab</DialogTitle>
        <DialogContent>
          <Typography>
            Are you sure you want to delete <strong>{labToDelete?.name}</strong>? 
            This action cannot be undone.
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteConfirmOpen(false)}>Cancel</Button>
          <Button variant="contained" color="error" onClick={handleDelete}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>

      {/* Device Management Dialog */}
      <Dialog 
        open={deviceDialogOpen} 
        onClose={handleCloseDeviceDialog} 
        maxWidth="md" 
        fullWidth
      >
        <DialogTitle sx={{ pb: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <DevicesIcon color="primary" />
            Manage Devices - {managingLab?.name}
          </Box>
        </DialogTitle>
        <DialogContent sx={{ pt: 2 }}>
          <Tabs 
            value={deviceTab} 
            onChange={(e, v) => { setDeviceTab(v); setSelectedDevices([]); }}
            sx={{ borderBottom: 1, borderColor: 'divider', mb: 2 }}
          >
            <Tab 
              icon={<DevicesIcon />} 
              iconPosition="start" 
              label={`In Lab (${getDevicesInLab().length})`} 
            />
            <Tab 
              icon={<AddCircleIcon />} 
              iconPosition="start" 
              label={`Add Devices (${getDevicesNotInLab().length})`} 
            />
          </Tabs>

          <TextField
            fullWidth
            size="small"
            placeholder="Search by name, IP, user..."
            value={deviceSearch}
            onChange={(e) => setDeviceSearch(e.target.value)}
            sx={{ mb: 2 }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon />
                </InputAdornment>
              ),
            }}
          />

          {/* Tab 0: Devices in this lab */}
          {deviceTab === 0 && (
            <Box>
              {(() => {
                const devicesInLab = filterDevicesBySearch(getDevicesInLab());
                if (devicesInLab.length === 0) {
                  return (
                    <Box sx={{ textAlign: 'center', py: 4 }}>
                      <Typography color="text.secondary">
                        No devices assigned to this lab
                      </Typography>
                    </Box>
                  );
                }
                return (
                  <>
                    <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
                      <FormControlLabel
                        control={
                          <Checkbox
                            checked={devicesInLab.every(d => selectedDevices.includes(d._id))}
                            indeterminate={
                              devicesInLab.some(d => selectedDevices.includes(d._id)) &&
                              !devicesInLab.every(d => selectedDevices.includes(d._id))
                            }
                            onChange={() => selectAllDevices(devicesInLab)}
                          />
                        }
                        label={<Typography variant="body2" color="text.secondary">Select All</Typography>}
                      />
                      {selectedDevices.length > 0 && (
                        <Button
                          size="small"
                          color="error"
                          startIcon={<RemoveIcon />}
                          onClick={handleRemoveDevicesFromLab}
                          disabled={savingDevices}
                          sx={{ ml: 'auto' }}
                        >
                          Remove Selected ({selectedDevices.length})
                        </Button>
                      )}
                    </Box>
                    <Box sx={{ maxHeight: 350, overflow: 'auto' }}>
                      {devicesInLab.map(device => (
                        <Box
                          key={device._id}
                          sx={{
                            display: 'flex',
                            alignItems: 'center',
                            p: 1.5,
                            borderRadius: 1,
                            mb: 0.5,
                            bgcolor: selectedDevices.includes(device._id) ? 'action.selected' : 'background.paper',
                            '&:hover': { bgcolor: 'action.hover' },
                            cursor: 'pointer',
                            border: '1px solid',
                            borderColor: 'divider'
                          }}
                          onClick={() => toggleDeviceSelection(device._id)}
                        >
                          <Checkbox
                            checked={selectedDevices.includes(device._id)}
                            onChange={() => toggleDeviceSelection(device._id)}
                            onClick={e => e.stopPropagation()}
                          />
                          <Box sx={{ flex: 1, ml: 1 }}>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                              <Typography variant="body1" fontWeight={500}>
                                {device.name || device.assignedTo || 'Unnamed Device'}
                              </Typography>
                              <Chip
                                size="small"
                                label={device.isOnline ? 'Online' : 'Offline'}
                                color={device.isOnline ? 'success' : 'default'}
                                variant="outlined"
                                sx={{ height: 20, '& .MuiChip-label': { px: 1, fontSize: '0.7rem' } }}
                              />
                            </Box>
                            <Typography variant="caption" color="text.secondary">
                              {device.ip} {(device.assignedTo || device.currentUser) && (
                                <span style={{ color: '#2e7d32', fontWeight: 600 }}> • USER: {device.assignedTo || device.currentUser}</span>
                              )}
                            </Typography>
                          </Box>
                        </Box>
                      ))}
                    </Box>
                  </>
                );
              })()}
            </Box>
          )}

          {/* Tab 1: Add new devices */}
          {deviceTab === 1 && (
            <Box>
              {(() => {
                const devicesNotInLab = filterDevicesBySearch(getDevicesNotInLab());
                if (devicesNotInLab.length === 0) {
                  return (
                    <Box sx={{ textAlign: 'center', py: 4 }}>
                      <Typography color="text.secondary">
                        {getDevicesNotInLab().length === 0 
                          ? 'All devices are already assigned to this lab'
                          : 'No devices match your search'}
                      </Typography>
                    </Box>
                  );
                }
                return (
                  <>
                    <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
                      <FormControlLabel
                        control={
                          <Checkbox
                            checked={devicesNotInLab.every(d => selectedDevices.includes(d._id))}
                            indeterminate={
                              devicesNotInLab.some(d => selectedDevices.includes(d._id)) &&
                              !devicesNotInLab.every(d => selectedDevices.includes(d._id))
                            }
                            onChange={() => selectAllDevices(devicesNotInLab)}
                          />
                        }
                        label={<Typography variant="body2" color="text.secondary">Select All</Typography>}
                      />
                      {selectedDevices.length > 0 && (
                        <Button
                          size="small"
                          color="primary"
                          startIcon={<AddCircleIcon />}
                          onClick={handleAddDevicesToLab}
                          disabled={savingDevices}
                          sx={{ ml: 'auto' }}
                        >
                          Add Selected ({selectedDevices.length})
                        </Button>
                      )}
                    </Box>
                    <Box sx={{ maxHeight: 350, overflow: 'auto' }}>
                      {devicesNotInLab.map(device => (
                        <Box
                          key={device._id}
                          sx={{
                            display: 'flex',
                            alignItems: 'center',
                            p: 1.5,
                            borderRadius: 1,
                            mb: 0.5,
                            bgcolor: selectedDevices.includes(device._id) ? 'action.selected' : 'background.paper',
                            '&:hover': { bgcolor: 'action.hover' },
                            cursor: 'pointer',
                            border: '1px solid',
                            borderColor: 'divider'
                          }}
                          onClick={() => toggleDeviceSelection(device._id)}
                        >
                          <Checkbox
                            checked={selectedDevices.includes(device._id)}
                            onChange={() => toggleDeviceSelection(device._id)}
                            onClick={e => e.stopPropagation()}
                          />
                          <Box sx={{ flex: 1, ml: 1 }}>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                              <Typography variant="body1" fontWeight={500}>
                                {device.name || device.assignedTo || 'Unnamed Device'}
                              </Typography>
                              <Chip
                                size="small"
                                label={device.isOnline ? 'Online' : 'Offline'}
                                color={device.isOnline ? 'success' : 'default'}
                                variant="outlined"
                                sx={{ height: 20, '& .MuiChip-label': { px: 1, fontSize: '0.7rem' } }}
                              />
                              {device.lab && (
                                <Chip
                                  size="small"
                                  label={device.lab}
                                  color="info"
                                  variant="outlined"
                                  sx={{ height: 20, '& .MuiChip-label': { px: 1, fontSize: '0.7rem' } }}
                                />
                              )}
                            </Box>
                            <Typography variant="caption" color="text.secondary">
                              {device.ip} {(device.assignedTo || device.currentUser) && (
                                <span style={{ color: '#2e7d32', fontWeight: 600 }}> • USER: {device.assignedTo || device.currentUser}</span>
                              )}
                            </Typography>
                          </Box>
                        </Box>
                      ))}
                    </Box>
                  </>
                );
              })()}
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={handleCloseDeviceDialog}>Close</Button>
        </DialogActions>
      </Dialog>

      {/* Snackbar */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={4000}
        onClose={() => setSnackbar({ ...snackbar, open: false })}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        <Alert 
          onClose={() => setSnackbar({ ...snackbar, open: false })} 
          severity={snackbar.severity}
          variant="filled"
        >
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}

export default LabsPage;
