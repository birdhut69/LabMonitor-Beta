import React from 'react';
import {
  Typography, TextField, Checkbox, FormControlLabel, Button,
  Chip, Dialog, DialogTitle, DialogContent, DialogActions,
} from '@mui/material';
import SchoolIcon from '@mui/icons-material/School';
import PersonIcon from '@mui/icons-material/Person';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import AskRollcallDialog from './AskRollcallDialog';
import { useDevices } from '../contexts/DeviceContext';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import { useSnackbar } from '../hooks/useSnackbar';

export default function ExamControls({ selected, devices }) {
  const { showSnackbar } = useSnackbar();
  const { filters } = useDevices();
  const [askOpen, setAskOpen] = React.useState(false);
  const [askScope, setAskScope] = React.useState('selected');
  const [open, setOpen] = React.useState(false);
  const [examName, setExamName] = React.useState('');
  const [duration, setDuration] = React.useState(0);
  const [blockInternet, setBlockInternet] = React.useState(true);
  const [blockUSB, setBlockUSB] = React.useState(true);
  const [disableTaskManager, setDisableTaskManager] = React.useState(true);
  const [blockApplications, setBlockApplications] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [statusMessage, setStatusMessage] = React.useState('');

  const selectedDevices = React.useMemo(() => selected || [], [selected]);
  
  const selectedDeviceNames = React.useMemo(() => {
    if (!devices || !selectedDevices.length) return [];
    return selectedDevices
      .map(id => devices.find(d => d._id === id)?.name || id)
      .filter(Boolean);
  }, [selectedDevices, devices]);

  const anyAssigned = React.useMemo(() => {
    if (!devices || !selectedDevices.length) return false;
    return selectedDevices.some(id => {
      const d = devices.find(x => x._id === id);
      return !!(d && d.assignedTo);
    });
  }, [devices, selectedDevices]);

  const sendRequestToDevice = async (deviceId) => {
    try {
      await fetchWithAuth(`/api/devices/${deviceId}/command`, {
        method: 'POST',
        body: JSON.stringify({ command: 'request_roll_number', params: { prompt: 'Please enter your roll number' } })
      });
      return true;
    } catch { return false; }
  };

  const handleConfirmAsk = async (scope) => {
    setLoading(true);
    try {
      let targetIds = [];
      if (scope === 'selected') {
        if (selectedDevices.length === 0) { showSnackbar('No devices selected', 'warning'); setLoading(false); return; }
        targetIds = selectedDevices;
      } else if (scope === 'lab') {
        if (!filters.lab) { showSnackbar('Select a lab filter first', 'warning'); setLoading(false); return; }
        const res = await fetchWithAuth(`/api/devices?lab=${encodeURIComponent(filters.lab)}&limit=1000`);
        const data = await res.json();
        targetIds = (data.devices || data).map(d => d._id);
      } else {
        const res = await fetchWithAuth(`/api/devices?limit=10000`);
        const data = await res.json();
        targetIds = (data.devices || data).map(d => d._id);
      }

      if (!targetIds.length) { showSnackbar('No target devices found', 'warning'); setLoading(false); return; }

      const batch = 50;
      for (let i = 0; i < targetIds.length; i += batch) {
        const slice = targetIds.slice(i, i + batch);
        await Promise.all(slice.map(id => sendRequestToDevice(id)));
      }

      showSnackbar(`Requested roll number on ${targetIds.length} devices`, 'success');
      setAskOpen(false);
    } catch (err) {
      console.error('Ask rollcall error', err);
      showSnackbar('Failed to send rollcall requests', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleStart = async () => {
    if (selectedDevices.length === 0) {
      showSnackbar('Please select at least one device', 'warning');
      return;
    }
    
    const examNameToUse = examName.trim() || `Exam_${new Date().toISOString().slice(0,10)}_${Date.now()}`;
    
    setLoading(true);
    setStatusMessage('Starting exam mode...');
    
    try {
      const res = await fetchWithAuth('/api/devices/exam-mode/start', {
        method: 'POST',
        body: JSON.stringify({
          examName: examNameToUse,
          deviceIds: selectedDevices,
          settings: {
            examDuration: duration,
            blockInternet,
            blockUSB,
            disableTaskManager,
            blockApplications: blockApplications.split(',').map(s=>s.trim()).filter(Boolean)
          }
        })
      });
      
      const data = await res.json();
      
      if (!res.ok) {
        throw new Error(data.error || data.details || 'Failed to start exam');
      }
      
      const successCount = data.results?.filter(r => r.success).length || 0;
      const totalCount = data.results?.length || selectedDevices.length;
      const onlineCount = data.results?.filter(r => r.isOnline).length || 0;
      
      let message = `Exam mode started successfully!\n\nSummary:\n`;
      message += `${successCount}/${totalCount} devices configured\n`;
      message += `${onlineCount} devices online\n`;
      
      if (data.errors && data.errors.length > 0) {
        message += `\nErrors:\n`;
        data.errors.forEach(err => {
          message += `- ${err.deviceName}: ${err.error}\n`;
        });
      }
      
      showSnackbar(message, 'success');
      setStatusMessage('');
      setOpen(false);
      setExamName('');
      setDuration(0);
      
    } catch (err) {
      console.error('Exam start error:', err);
      setStatusMessage('');
      showSnackbar(`Failed to start exam mode: ${err.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleStop = async () => {
    if (selectedDevices.length === 0) {
      showSnackbar('Please select at least one device', 'warning');
      return;
    }
    
    if (!confirm(`Stop exam mode on ${selectedDevices.length} selected device(s)?`)) {
      return;
    }
    
    setLoading(true);
    setStatusMessage('Stopping exam mode...');
    
    try {
      const res = await fetchWithAuth('/api/devices/exam-mode/stop', {
        method: 'POST',
        body: JSON.stringify({ 
          examName: null, 
          deviceIds: selectedDevices 
        })
      });
      
      const data = await res.json();
      
      if (!res.ok) {
        throw new Error(data.error || data.details || 'Failed to stop exam');
      }
      
      const successCount = data.results?.filter(r => r.success).length || 0;
      const totalCount = data.results?.length || selectedDevices.length;
      const onlineCount = data.results?.filter(r => r.isOnline).length || 0;
      
      let message = `Exam mode stopped successfully!\n\nSummary:\n`;
      message += `${successCount}/${totalCount} devices cleared\n`;
      message += `${onlineCount} devices online\n`;
      
      if (data.errors && data.errors.length > 0) {
        message += `\nErrors:\n`;
        data.errors.forEach(err => {
          message += `- ${err.deviceName}: ${err.error}\n`;
        });
      }
      
      showSnackbar(message, 'success');
      setStatusMessage('');
    
    } catch (err) {
      console.error('Exam stop error:', err);
      setStatusMessage('');
      showSnackbar(`Failed to stop exam mode: ${err.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <AskRollcallDialog
        open={askOpen}
        onClose={() => setAskOpen(false)}
        scope={askScope}
        setScope={setAskScope}
        onConfirm={handleConfirmAsk}
        selectedDevices={selected}
        devices={devices}
        currentLab={filters.lab}
      />

      <Button
        variant="contained"
        color="warning"
        startIcon={<SchoolIcon />}
        onClick={() => setOpen(true)}
        disabled={selectedDevices.length === 0 || loading}
      >
        Start Exam
      </Button>
      {anyAssigned && (
        <Chip label="Some selected devices assigned" size="small" color="secondary" sx={{ ml: 1 }} />
      )}
      <Button 
        variant="outlined" 
        color="primary" 
        startIcon={<PlayArrowIcon />} 
        onClick={handleStop} 
        disabled={selectedDevices.length === 0 || loading} 
        sx={{ ml: 1 }}
      >
        Stop Exam
      </Button>

      <Button
        variant="outlined"
        color="primary"
        startIcon={<PersonIcon />}
        onClick={() => setAskOpen(true)}
        sx={{ ml: 1 }}
      >
        Ask Rollcall
      </Button>

      <Dialog open={open} onClose={() => !loading && setOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>
          Start Exam Mode
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            {selectedDevices.length} device(s) selected: {selectedDeviceNames.join(', ')}
          </Typography>
        </DialogTitle>
        <DialogContent>
          {statusMessage && (
            <Typography variant="body2" color="primary" sx={{ mb: 2 }}>
              {statusMessage}
            </Typography>
          )}
          <TextField 
            label="Exam Name" 
            fullWidth 
            value={examName} 
            onChange={e => setExamName(e.target.value)} 
            placeholder="e.g., Final Exam - Mathematics"
            sx={{ mb: 2 }} 
            disabled={loading}
          />
          <TextField 
            label="Duration (minutes)" 
            type="number" 
            fullWidth 
            value={duration} 
            onChange={e => setDuration(Number(e.target.value))} 
            helperText="0 = indefinite, ends when manually stopped"
            sx={{ mb: 2 }} 
            disabled={loading}
          />
          <FormControlLabel 
            control={<Checkbox checked={blockInternet} onChange={e => setBlockInternet(e.target.checked)} disabled={loading} />} 
            label="Block Internet Access" 
          />
          <FormControlLabel 
            control={<Checkbox checked={blockUSB} onChange={e => setBlockUSB(e.target.checked)} disabled={loading} />} 
            label="Disable USB Storage" 
          />
          <FormControlLabel 
            control={<Checkbox checked={disableTaskManager} onChange={e => setDisableTaskManager(e.target.checked)} disabled={loading} />} 
            label="Disable Task Manager" 
          />
          <TextField
            label="Blocked Applications (comma-separated)"
            fullWidth
            value={blockApplications}
            onChange={e => setBlockApplications(e.target.value)}
            placeholder="chrome,discord,calculator"
            sx={{ mt: 2 }}
            disabled={loading}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleStart} disabled={loading}>Start</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
