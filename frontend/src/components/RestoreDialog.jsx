import React, { useState, useEffect } from 'react';
import {
  Dialog, DialogTitle, DialogContent, DialogActions, DialogContentText,
  Typography, Box, Button, Paper,
} from '@mui/material';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import { useSnackbar } from '../hooks/useSnackbar';

export default function RestoreDialog({ open, onClose, deviceId }) {
  const { showSnackbar } = useSnackbar();
  const [loading, setLoading] = React.useState(false);
  const [logs, setLogs] = React.useState([]);

  useEffect(() => {
    if (!open) return;
    setLogs([]);
  }, [open, deviceId]);

  const handleRestore = async () => {
    setLoading(true);
    try {
      const res = await fetchWithAuth(`/api/devices/exam-mode/emergency-override/${deviceId}`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Manual restore from UI' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Restore failed');

      const logsRes = await fetchWithAuth(`/api/logs?deviceId=${deviceId}&type=emergency_override&limit=20`);
      const logsJson = await logsRes.json();
      setLogs(logsJson || []);
      showSnackbar(data.message || 'Restore command sent', 'success');
    } catch (err) {
      console.error(err);
      showSnackbar('Restore failed: ' + err.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Emergency Restore</DialogTitle>
      <DialogContent dividers>
        <DialogContentText>
          This will send an emergency restore command to the device and attempt to undo exam-mode changes.
        </DialogContentText>

        <Box sx={{ mt: 2 }}>
          <Button variant="contained" color="error" onClick={handleRestore} disabled={loading}>
            {loading ? 'Restoring...' : 'Restore Now'}
          </Button>
        </Box>

        <Box sx={{ mt: 2 }}>
          <Typography variant="subtitle2">Recent emergency logs</Typography>
          {logs.length === 0 ? (
            <Typography variant="body2" color="text.secondary">No logs yet</Typography>
          ) : (
            logs.map(l => (
              <Paper key={l._id} sx={{ p: 1, mt: 1 }}>
                <Typography variant="caption">{new Date(l.timestamp).toLocaleString()}</Typography>
                <Typography variant="body2">{l.message}</Typography>
              </Paper>
            ))
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
