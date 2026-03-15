import React, { useEffect, useState } from 'react';
import { Box, IconButton, Badge, Menu, MenuItem, ListItemText, ListItemSecondaryAction, Tooltip, Typography, Divider } from '@mui/material';
import SecurityIcon from '@mui/icons-material/Security';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import WarningIcon from '@mui/icons-material/Warning';

export default function SecurityWidget({ pollInterval = 10000, maxItems = 5 }) {
  const [anchorEl, setAnchorEl] = useState(null);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(false);

  const open = Boolean(anchorEl);

  const fetchEvents = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchWithAuth('/api/security/events?limit=' + maxItems);
      if (!res.ok) return;
      const data = await res.json();
      setEvents(data.events || []);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [maxItems]);

  useEffect(() => {
    fetchEvents();
    const t = setInterval(fetchEvents, pollInterval);
    return () => clearInterval(t);
  }, [fetchEvents, pollInterval]);

  const handleOpen = (e) => setAnchorEl(e.currentTarget);
  const handleClose = () => setAnchorEl(null);

  const unreadCount = events.length;

  return (
    <Box>
      <Tooltip title="Security events" arrow>
        <IconButton size="large" color={unreadCount ? 'error' : 'default'} onClick={handleOpen}>
          <Badge badgeContent={unreadCount} color="error">
            <SecurityIcon />
          </Badge>
        </IconButton>
      </Tooltip>

      <Menu anchorEl={anchorEl} open={open} onClose={handleClose} PaperProps={{ sx: { width: 360 } }}>
        <Box sx={{ p: 1 }}>
          <Typography variant="subtitle1">Recent Security Events</Typography>
        </Box>
        <Divider />
        {events.length === 0 ? (
          <MenuItem disabled>
            <ListItemText primary={loading ? 'Loading...' : 'No recent security events'} />
          </MenuItem>
        ) : events.map((e) => (
          <MenuItem key={e._id || e.timestamp}>
            <ListItemText
              primary={<span style={{ display: 'flex', alignItems: 'center', gap: 8 }}><WarningIcon color="error" fontSize="small" />{e.event}</span>}
              secondary={e.actor ? `${e.actor.type}${e.actor.id ? ` (${e.actor.id})` : ''}` : (e.target && `${e.target.type} ${e.target.id || ''}`)}
            />
            <ListItemSecondaryAction>
              <Typography variant="caption" sx={{ mr: 1 }}>{new Date(e.timestamp).toLocaleString()}</Typography>
            </ListItemSecondaryAction>
          </MenuItem>
        ))}
        <Divider />
        <MenuItem onClick={() => { handleClose(); window.location.href = '/dashboard/security'; }}>
          <ListItemText primary="Open security page" />
        </MenuItem>
      </Menu>
    </Box>
  );
}
