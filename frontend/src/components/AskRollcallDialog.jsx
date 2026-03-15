import React from 'react';
import { Dialog, DialogTitle, DialogContent, DialogActions, Button, RadioGroup, FormControlLabel, Radio, Typography } from '@mui/material';

export default function AskRollcallDialog({ open, onClose, scope, setScope, onConfirm, selectedDevices = [], devices = [], currentLab }) {
  return (
    <Dialog open={open} onClose={() => onClose()} maxWidth="sm" fullWidth sx={{ zIndex: 1500 }}>
      <DialogTitle>Ask Rollcall</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ mb: 2 }}>Choose which devices to request roll numbers from.</Typography>
        <RadioGroup value={scope} onChange={(e) => setScope(e.target.value)}>
          <FormControlLabel value="selected" control={<Radio />} label={`Selected devices (${selectedDevices.length})`} />
          <FormControlLabel value="lab" control={<Radio />} label={`Devices in lab: ${currentLab || 'None'}`} />
          <FormControlLabel value="all" control={<Radio />} label={`All devices (${devices.length})`} />
        </RadioGroup>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => onClose()} variant="outlined">Cancel</Button>
        <Button onClick={() => onConfirm(scope)} variant="contained">Confirm</Button>
      </DialogActions>
    </Dialog>
  );
}
