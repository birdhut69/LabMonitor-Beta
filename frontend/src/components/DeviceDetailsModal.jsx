import React, { useState, useEffect } from 'react';
import {
  Dialog, DialogTitle, DialogContent, DialogActions,
  Typography, Box, IconButton, Chip, Button, Divider, TextField, Tooltip,
  List as MuiList, ListItem as MuiListItem, ListItemText as MuiListItemText,
} from '@mui/material';
import Timeline from '@mui/lab/Timeline';
import TimelineItem from '@mui/lab/TimelineItem';
import TimelineSeparator from '@mui/lab/TimelineSeparator';
import TimelineConnector from '@mui/lab/TimelineConnector';
import TimelineContent from '@mui/lab/TimelineContent';
import TimelineDot from '@mui/lab/TimelineDot';
import DeleteIcon from '@mui/icons-material/Delete';
import PowerOffIcon from '@mui/icons-material/PowerOff';
import PowerSettingsNewIcon from '@mui/icons-material/PowerSettingsNew';
import MessageIcon from '@mui/icons-material/Message';
import AdminMessageDialog from './AdminMessageDialog';
import { fetchWithAuth } from '../utils/fetchWithAuth';

export default function DeviceDetailsModal({ open, onClose, device, onLock, onBlock, onUpdateBlocklist, onUpdateProcList, onSendCommand }) {
  const [blockInput, setBlockInput] = useState('');
  const [localBlocklist, setLocalBlocklist] = useState(device?.blocklist || []);
  const [procInput, setProcInput] = useState('');
  const [localProcList, setLocalProcList] = useState(device?.procList || []);
  const [logs, setLogs] = useState([]);
  const [showMsgDialog, setShowMsgDialog] = useState(false);
  const [customMsg, setCustomMsg] = useState('');
  const [blocklistSaving, setBlocklistSaving] = useState(false);
  const [blockInputError, setBlockInputError] = useState('');

  useEffect(() => {
    if (!open) {
      setShowMsgDialog(false);
      setCustomMsg('');
    }
  }, [open, device]);

  useEffect(() => {
    setLocalBlocklist(device?.blocklist || []);
    setLocalProcList(device?.procList || []);
    if (device && device._id) {
      const controller = new AbortController();
      fetchWithAuth(`/api/devices/${device._id}/logs`, { signal: controller.signal })
        .then(res => res.json())
        .then(data => {
          if (controller.signal.aborted) return;
          if (Array.isArray(data)) {
            setLogs(data);
          } else if (data && Array.isArray(data.logs)) {
            setLogs(data.logs);
          } else {
            setLogs([]);
          }
        })
        .catch((err) => {
          if (err?.name !== 'AbortError') setLogs([]);
        });
      return () => controller.abort();
    } else {
      setLogs([]);
    }
  }, [device]);

  const validateDomain = (input) => {
    if (!input) return 'Domain is required';
    // Clean input: remove protocol, path, whitespace
    let cleaned = input.trim().toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/^www\./, '');
    if (!cleaned) return 'Invalid domain';
    // Basic domain format: letters/digits/hyphens with at least one dot
    const domainRegex = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
    if (!domainRegex.test(cleaned)) return 'Invalid domain format (e.g. example.com)';
    return null;
  };

  const cleanDomain = (input) => {
    return input.trim().toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/^www\./, '');
  };

  const handleAddBlock = () => {
    const cleaned = cleanDomain(blockInput);
    const error = validateDomain(blockInput);
    if (error) {
      setBlockInputError(error);
      return;
    }
    if (localBlocklist.includes(cleaned)) {
      setBlockInputError('Domain already in list');
      return;
    }
    setLocalBlocklist([...localBlocklist, cleaned]);
    setBlockInput('');
    setBlockInputError('');
  };
  
  const handleRemoveBlock = (domain) => {
    setLocalBlocklist(localBlocklist.filter(d => d !== domain));
  };
  
  const handleSaveBlocklist = async () => {
    setBlocklistSaving(true);
    try {
      await onUpdateBlocklist(device, localBlocklist);
    } finally {
      setBlocklistSaving(false);
    }
  };

  const handleAddProc = () => {
    if (procInput && !localProcList.includes(procInput)) {
      setLocalProcList([...localProcList, procInput]);
      setProcInput('');
    }
  };
  
  const handleRemoveProc = (proc) => {
    setLocalProcList(localProcList.filter(p => p !== proc));
  };
  
  const handleSaveProcList = () => {
    onUpdateProcList(device, localProcList);
  };

  if (!device) return null;
  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Device Details - {device.name}</DialogTitle>
      <DialogContent dividers>
        <Typography variant="subtitle1">IP Address: {device.ip}</Typography>
        <Box sx={{ mt: 1, mb: 1 }}>
          <Chip label={device.isOnline ? 'On' : 'Offline'} color={device.isOnline ? 'primary' : 'default'} size="small" sx={{ mr: 1 }} />
          <Chip label={`CPU: ${device.cpu}%`} color={device.cpu > 80 ? 'error' : 'primary'} size="small" sx={{ mr: 1 }} />
          <Chip label={`Mem: ${device.memory}%`} color={device.memory > 80 ? 'error' : 'primary'} size="small" />
        </Box>
        <Typography variant="body2" sx={{ mt: 1, fontWeight: 500 }}>Processes:</Typography>
        <MuiList dense>
          {(device.processes || []).map((proc, idx) => (
            <MuiListItem key={proc.pid || idx}>
              <MuiListItemText 
                primary={typeof proc === 'object' ? `${proc.name} (PID: ${proc.pid})` : proc}
                secondary={typeof proc === 'object' ? `CPU: ${proc.cpu}% | Mem: ${proc.memory} MB` : ''}
              />
            </MuiListItem>
          ))}
        </MuiList>
        <Divider sx={{ my: 2 }} />
        <Typography variant="h6" sx={{ mb: 1 }}>Blocked Domains (This PC)</Typography>
        <Box sx={{ display: 'flex', gap: 1, mb: 1 }}>
          <TextField
            label="Add domain (e.g. facebook.com)"
            size="small"
            value={blockInput}
            onChange={e => { setBlockInput(e.target.value); setBlockInputError(''); }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleAddBlock(); } }}
            error={!!blockInputError}
            helperText={blockInputError}
            sx={{ flex: 1 }}
          />
          <Button variant="contained" onClick={handleAddBlock} disabled={!blockInput.trim()}>Add</Button>
        </Box>
        {localBlocklist.length === 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>No domains blocked. Add domains above to block them.</Typography>
        )}
        <MuiList dense>
          {(localBlocklist || []).map((domain) => (
            <MuiListItem key={domain} secondaryAction={
              <IconButton edge="end" onClick={() => handleRemoveBlock(domain)}><DeleteIcon /></IconButton>
            }>
              <MuiListItemText primary={domain} />
            </MuiListItem>
          ))}
        </MuiList>
        <Button
          onClick={handleSaveBlocklist}
          color="success"
          variant="contained"
          sx={{ mt: 1, mb: 2 }}
          disabled={blocklistSaving || !device.isOnline}
        >
          {blocklistSaving ? 'Saving & Blocking...' : 'Save & Apply Blocklist'}
        </Button>
        {!device.isOnline && (
          <Typography variant="caption" color="text.secondary" sx={{ ml: 1 }}>Device must be online to apply</Typography>
        )}
        <Divider sx={{ my: 2 }} />
        <Typography variant="h6" sx={{ mb: 1 }}>Restricted Processes (This PC)</Typography>
        <Box sx={{ display: 'flex', gap: 1, mb: 2 }}>
          <TextField label="Add process" size="small" value={procInput} onChange={e => setProcInput(e.target.value)} />
          <Button variant="contained" onClick={handleAddProc}>Add</Button>
        </Box>
        <MuiList dense>
          {(localProcList || []).map((proc) => (
            <MuiListItem key={proc} secondaryAction={
              <IconButton edge="end" onClick={() => handleRemoveProc(proc)}><DeleteIcon /></IconButton>
            }>
              <MuiListItemText primary={proc} />
            </MuiListItem>
          ))}
        </MuiList>
        <Button onClick={handleSaveProcList} color="success" variant="contained" sx={{ mt: 1 }}>Save Process List</Button>
        <Divider sx={{ my: 2 }} />
        <Typography variant="h6" sx={{ mb: 1 }}>Device History</Typography>
        {!Array.isArray(logs) || logs.length === 0 ? (
          <Typography variant="body2" color="text.secondary" component="div">No history available.</Typography>
        ) : (
          <Timeline position="right" sx={{ p: 0, mt: 1 }}>
            {logs.map(log => (
              <TimelineItem key={log._id}>
                <TimelineSeparator>
                  <TimelineDot color={log.type === 'status' ? 'primary' : log.type === 'command' ? 'secondary' : 'warning'} />
                  <TimelineConnector />
                </TimelineSeparator>
                <TimelineContent>
                  <Typography variant="body2">{log.message}</Typography>
                  <Typography variant="caption" color="text.secondary">{new Date(log.timestamp).toLocaleString()}</Typography>
                </TimelineContent>
              </TimelineItem>
            ))}
          </Timeline>
        )}
        <Divider sx={{ my: 2 }} />
        <Typography variant="h6" sx={{ mb: 1 }}>Remote Commands</Typography>
        <Box sx={{ display: 'flex', gap: 2, mb: 2 }}>
          <Tooltip title="Lock this PC" arrow>
            <span><Button variant="outlined" startIcon={<PowerOffIcon />} onClick={() => onSendCommand(device, 'lock')} disabled={!device.isOnline}>Lock</Button></span>
          </Tooltip>
          <Tooltip title="Shutdown this PC" arrow>
            <span><Button variant="contained" color="error" startIcon={<PowerSettingsNewIcon />} onClick={() => onSendCommand(device, 'shutdown')} disabled={!device.isOnline}>Shutdown</Button></span>
          </Tooltip>
          <Tooltip title="Show a message on this PC" arrow>
            <span><Button variant="contained" color="info" startIcon={<MessageIcon />} onClick={() => setShowMsgDialog(true)} disabled={!device.isOnline}>Show Message</Button></span>
          </Tooltip>
        </Box>
        <AdminMessageDialog
          open={showMsgDialog}
          message={customMsg}
          onClose={() => {
            setShowMsgDialog(false);
            setCustomMsg('');
          }}
        />
        {showMsgDialog && (
          <Box sx={{ mt: 2, mb: 2, display: 'flex', gap: 1 }}>
            <TextField
              label="Message"
              value={customMsg}
              onChange={e => setCustomMsg(e.target.value)}
              fullWidth
              multiline
              minRows={2}
              sx={{ background: '#fff', borderRadius: 1 }}
              autoFocus
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && customMsg.trim()) {
                  e.preventDefault();
                  onSendCommand(device, 'show_message', { message: customMsg });
                  setShowMsgDialog(false);
                  setCustomMsg('');
                }
              }}
            />
            <Button
              variant="contained"
              color="primary"
              disabled={!customMsg.trim()}
              onClick={() => {
                onSendCommand(device, 'show_message', { message: customMsg });
                setShowMsgDialog(false);
                setCustomMsg('');
              }}
              sx={{ height: '56px', alignSelf: 'flex-end' }}
            >
              Send
            </Button>
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" color="primary" onClick={() => onLock(device)}>Lock</Button>
        <Button variant="contained" color="warning" onClick={() => onBlock(device)}>Block Site</Button>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
