import React, { useState } from 'react';
import {
  Dialog, DialogTitle, DialogContent, DialogActions,
  TextField, MenuItem, Button,
} from '@mui/material';

export default function BroadcastMessageModal({ open, onClose, onSend }) {
  const [message, setMessage] = useState('');
  const [command, setCommand] = useState('show_message');
  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Broadcast Command</DialogTitle>
      <DialogContent dividers>
        <TextField
          select
          label="Command"
          value={command}
          onChange={e => setCommand(e.target.value)}
          fullWidth
          sx={{ mb: 2 }}
        >
          <MenuItem value="show_message">Show Message</MenuItem>
          <MenuItem value="lock">Lock Screen</MenuItem>
          <MenuItem value="shutdown">Shutdown</MenuItem>
        </TextField>
        {command === 'show_message' && (
          <TextField
            label="Message to broadcast"
            multiline
            rows={4}
            fullWidth
            value={message}
            onChange={e => setMessage(e.target.value)}
          />
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={() => { onSend(command, message); setMessage(''); }}>Send</Button>
      </DialogActions>
    </Dialog>
  );
}
