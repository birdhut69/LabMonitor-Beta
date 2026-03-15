import React from 'react';
import { Dialog, DialogTitle, DialogContent, DialogActions, Button, Typography } from '@mui/material';

export default function ConfirmActionModal({ open, onClose, actionName, deviceName, onConfirm }) {
  const title = `Confirm ${actionName}`;
  const message = `Are you sure you want to ${actionName.toUpperCase()} the device named '${deviceName}'? This action may be disruptive.`;
  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Typography variant="body1">{message}</Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button color="error" variant="contained" onClick={() => { onConfirm && onConfirm(); onClose(); }}>
          Yes, {actionName}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
