import React, { useState } from 'react';
import {
  Dialog, DialogTitle, DialogContent, DialogActions,
  Typography, Box, Button, Checkbox, FormControlLabel,
  FormControl, InputLabel, Select, MenuItem, Alert,
} from '@mui/material';
import ScreenShareIcon from '@mui/icons-material/ScreenShare';
import StopScreenShareIcon from '@mui/icons-material/StopScreenShare';
import ComputerIcon from '@mui/icons-material/Computer';

export default function ScreenSharingModal({ open, onClose, devices, onStartSharing, onStopSharing }) {
  const [sourceDevice, setSourceDevice] = useState('');
  const [targetDevices, setTargetDevices] = useState([]);
  const [sharingActive, setSharingActive] = useState(false);
  const [shareType, setShareType] = useState('instructor');

  const handleStartSharing = () => {
    if (sourceDevice && targetDevices.length > 0) {
      onStartSharing(sourceDevice, targetDevices, shareType);
      setSharingActive(true);
    }
  };

  const handleStopSharing = () => {
    onStopSharing();
    setSharingActive(false);
    setSourceDevice('');
    setTargetDevices([]);
  };

  const onlineDevices = devices.filter(d => d.isOnline);

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <ScreenShareIcon />
          Screen Sharing & Demonstration Mode
        </Box>
      </DialogTitle>
      <DialogContent>
        <Box sx={{ mb: 3 }}>
          <Typography variant="h6" sx={{ mb: 2 }}>Share Type</Typography>
          <Box sx={{ display: 'flex', gap: 2 }}>
            <FormControlLabel
              control={<Checkbox checked={shareType === 'instructor'} onChange={() => setShareType('instructor')} />}
              label="Instructor to Students (Share your screen with class)"
            />
            <FormControlLabel
              control={<Checkbox checked={shareType === 'student'} onChange={() => setShareType('student')} />}
              label="Student to Class (Share student screen with class)"
            />
          </Box>
        </Box>

        <Box sx={{ mb: 3 }}>
          <Typography variant="h6" sx={{ mb: 2 }}>
            {shareType === 'instructor' ? 'Source Device (Your Screen)' : 'Source Device (Student Screen)'}
          </Typography>
          <FormControl fullWidth>
            <InputLabel>Select Source Device</InputLabel>
            <Select value={sourceDevice} onChange={(e) => setSourceDevice(e.target.value)} label="Select Source Device">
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
        </Box>

        <Box sx={{ mb: 3 }}>
          <Typography variant="h6" sx={{ mb: 2 }}>Target Devices (Viewers)</Typography>
          <Box sx={{ maxHeight: 200, overflow: 'auto', border: 1, borderColor: 'divider', borderRadius: 1, p: 1 }}>
            {onlineDevices.map(device => (
              <FormControlLabel
                key={device._id}
                control={
                  <Checkbox
                    checked={targetDevices.includes(device._id)}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setTargetDevices([...targetDevices, device._id]);
                      } else {
                        setTargetDevices(targetDevices.filter(id => id !== device._id));
                      }
                    }}
                    disabled={device._id === sourceDevice}
                  />
                }
                label={
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <ComputerIcon />
                    {device.name} ({device.ip})
                  </Box>
                }
              />
            ))}
          </Box>
        </Box>

        {sharingActive && (
          <Alert severity="info" sx={{ mb: 2 }}>
            Screen sharing is active. Students can view the shared screen on their devices.
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        {!sharingActive ? (
          <Button variant="contained" color="primary" startIcon={<ScreenShareIcon />} onClick={handleStartSharing} disabled={!sourceDevice || targetDevices.length === 0}>
            Start Sharing
          </Button>
        ) : (
          <Button variant="contained" color="error" startIcon={<StopScreenShareIcon />} onClick={handleStopSharing}>
            Stop Sharing
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
