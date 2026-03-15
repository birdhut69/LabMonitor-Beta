import React, { useState, useEffect } from 'react';
import {
  Dialog, DialogTitle, DialogContent, DialogActions,
  TextField, Box, Button, FormControlLabel, Switch,
  FormControl, InputLabel, Select, MenuItem,
} from '@mui/material';
import { useSnackbar } from '../hooks/useSnackbar';

export default function AgentSettingsModal({ open, onClose }) {
  const { showSnackbar } = useSnackbar();
  const [backendUrl, setBackendUrl] = useState('');
  const [testing, setTesting] = useState(false);
  const [autoStart, setAutoStart] = useState(false);
  const [allowInsecure, setAllowInsecure] = useState(true);
  const [logLevel, setLogLevel] = useState('info');

  useEffect(() => {
    (async () => {
      try {
        let url = '';
        if (window.electronAPI && window.electronAPI.getBackendUrl) {
          try { url = await window.electronAPI.getBackendUrl(); } catch { url = ''; } 
        } else {
          url = localStorage.getItem('BACKEND_URL') || '';
        }
        setBackendUrl(url || '');

        if (window.electronAPI && window.electronAPI.getAutostart) {
          try { const as = await window.electronAPI.getAutostart(); setAutoStart(!!as); } catch { setAutoStart(false); }
        }

        if (window.electronAPI && window.electronAPI.getAllowInsecureTLS) {
          try { const ai = await window.electronAPI.getAllowInsecureTLS(); setAllowInsecure(!!ai); } catch { console.debug('AgentSettingsModal: getAllowInsecureTLS error'); }
        }
        if (window.electronAPI && window.electronAPI.getLogLevel) {
          try { const ll = await window.electronAPI.getLogLevel(); setLogLevel(ll || 'info'); } catch { console.debug('AgentSettingsModal: getLogLevel error'); }
        }
      } catch (e) {
        console.error(e);
      }
    })();
  }, [open]);

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await window.electronAPI.testConnection(backendUrl);
      if (res && res.success) showSnackbar('Connection OK: ' + res.url, 'success');
      else showSnackbar('Connection failed: ' + (res.error || 'unknown'), 'error');
    } catch (e) {
      showSnackbar('Test failed: ' + e.message, 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    try {
      await window.electronAPI.setBackendUrl(backendUrl, { force: true });
      await window.electronAPI.setAutostart(!!autoStart);
      if (window.electronAPI.setAllowInsecureTLS) await window.electronAPI.setAllowInsecureTLS(!!allowInsecure);
      if (window.electronAPI.setLogLevel) await window.electronAPI.setLogLevel(logLevel);
      showSnackbar('Settings saved.', 'success');
      onClose();
    } catch (e) {
      showSnackbar('Save failed: ' + e.message, 'error');
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Agent Settings</DialogTitle>
      <DialogContent>
        <TextField label="Backend URL" fullWidth value={backendUrl} onChange={e => setBackendUrl(e.target.value)} sx={{ mb: 2 }} />
        <Box sx={{ display: 'flex', gap: 1, mb: 2 }}>
          <Button variant="outlined" onClick={handleTest} disabled={testing}>{testing ? 'Testing...' : 'Test Connection'}</Button>
          <Button variant="outlined" onClick={() => { setBackendUrl('http://127.0.0.1:5001'); }}>Use Local</Button>
        </Box>

        <FormControlLabel control={<Switch checked={autoStart} onChange={e => setAutoStart(e.target.checked)} />} label="Start agent at login" />
        <FormControlLabel control={<Switch checked={allowInsecure} onChange={e => setAllowInsecure(e.target.checked)} />} label="Allow insecure TLS (accept self-signed certs)" />

        <FormControl fullWidth sx={{ mt: 2 }}>
          <InputLabel id="log-level-label">Log Level</InputLabel>
          <Select labelId="log-level-label" value={logLevel} label="Log Level" onChange={e => setLogLevel(e.target.value)}>
            <MenuItem value="debug">debug</MenuItem>
            <MenuItem value="info">info</MenuItem>
            <MenuItem value="warn">warn</MenuItem>
            <MenuItem value="error">error</MenuItem>
          </Select>
        </FormControl>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={handleSave}>Save</Button>
      </DialogActions>
    </Dialog>
  );
}
