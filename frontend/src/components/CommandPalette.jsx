import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Dialog,
  DialogContent,
  TextField,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Typography,
  Box,
  Chip,
  InputAdornment,
  Divider,
  alpha,
  useTheme
} from '@mui/material';
import {
  Search as SearchIcon,
  Computer as DeviceIcon,
  PowerSettingsNew as PowerIcon,
  Message as MessageIcon,
  Lock as LockIcon,
  Refresh as RefreshIcon,
  Settings as SettingsIcon,
  School as ExamIcon,
  Screenshot as ScreenshotIcon,
  Dashboard as DashboardIcon,
  Group as GroupIcon,
  History as HistoryIcon
} from '@mui/icons-material';
import { useNavigate } from 'react-router-dom';
import { useDevices } from '../contexts/DeviceContext';

/**
 * Command Palette - Global Cmd+K / Ctrl+K quick action dialog
 * Provides fast access to navigation, device commands, and search
 */
const CommandPalette = () => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const navigate = useNavigate();
  const theme = useTheme();
  const { devices, selectedDevices, getOnlineDevices } = useDevices();

  // Command categories
  const commands = useMemo(() => {
    const onlineCount = getOnlineDevices?.()?.length || 0;
    const selectedCount = selectedDevices?.length || 0;

    return [
      // Navigation commands
      {
        id: 'nav-dashboard',
        label: 'Go to Dashboard',
        category: 'Navigation',
        icon: <DashboardIcon />,
        shortcut: 'G then D',
        action: () => navigate('/dashboard')
      },
      {
        id: 'nav-devices',
        label: 'Go to Devices',
        category: 'Navigation',
        icon: <DeviceIcon />,
        shortcut: 'G then V',
        action: () => navigate('/dashboard')
      },
      {
        id: 'nav-mcq',
        label: 'Go to MCQ Tests',
        category: 'Navigation',
        icon: <ExamIcon />,
        action: () => navigate('/dashboard/mcq-tests')
      },
      {
        id: 'nav-settings',
        label: 'Go to Settings',
        category: 'Navigation',
        icon: <SettingsIcon />,
        action: () => navigate('/dashboard/settings')
      },
      {
        id: 'nav-logs',
        label: 'Go to Activity Logs',
        category: 'Navigation',
        icon: <HistoryIcon />,
        action: () => navigate('/dashboard/activity-log')
      },
      {
        id: 'nav-users',
        label: 'Manage Users',
        category: 'Navigation',
        icon: <GroupIcon />,
        action: () => navigate('/dashboard/roles')
      },
      // Device commands (bulk actions)
      {
        id: 'cmd-refresh',
        label: 'Refresh All Devices',
        category: 'Commands',
        icon: <RefreshIcon />,
        shortcut: 'R',
        description: `Refresh status for ${onlineCount} online devices`,
        action: () => {
          window.dispatchEvent(new CustomEvent('labmonitor:refresh-devices'));
          setOpen(false);
        }
      },
      {
        id: 'cmd-screenshot',
        label: 'Take Screenshots',
        category: 'Commands',
        icon: <ScreenshotIcon />,
        description: selectedCount > 0 ? `${selectedCount} selected` : `${onlineCount} online`,
        disabled: onlineCount === 0,
        action: () => {
          window.dispatchEvent(new CustomEvent('labmonitor:bulk-screenshot'));
          setOpen(false);
        }
      },
      {
        id: 'cmd-message',
        label: 'Send Message',
        category: 'Commands',
        icon: <MessageIcon />,
        description: 'Broadcast to selected devices',
        disabled: selectedCount === 0,
        action: () => {
          window.dispatchEvent(new CustomEvent('labmonitor:send-message'));
          setOpen(false);
        }
      },
      {
        id: 'cmd-lock',
        label: 'Lock Screens',
        category: 'Commands',
        icon: <LockIcon />,
        description: selectedCount > 0 ? `${selectedCount} selected` : 'Select devices first',
        disabled: selectedCount === 0,
        action: () => {
          window.dispatchEvent(new CustomEvent('labmonitor:lock-screens'));
          setOpen(false);
        }
      },
      {
        id: 'cmd-shutdown',
        label: 'Shutdown Devices',
        category: 'Commands',
        icon: <PowerIcon color="error" />,
        description: 'Requires confirmation',
        disabled: selectedCount === 0,
        action: () => {
          window.dispatchEvent(new CustomEvent('labmonitor:shutdown-devices'));
          setOpen(false);
        }
      },
      {
        id: 'cmd-exam-start',
        label: 'Start Exam Mode',
        category: 'Exam',
        icon: <ExamIcon />,
        description: selectedCount > 0 ? `${selectedCount} devices` : 'Select devices',
        disabled: selectedCount === 0,
        action: () => {
          window.dispatchEvent(new CustomEvent('labmonitor:exam-mode', { detail: { enable: true } }));
          setOpen(false);
        }
      },
      {
        id: 'cmd-exam-stop',
        label: 'Stop Exam Mode',
        category: 'Exam',
        icon: <ExamIcon color="secondary" />,
        description: 'End exam mode on selected devices',
        disabled: selectedCount === 0,
        action: () => {
          window.dispatchEvent(new CustomEvent('labmonitor:exam-mode', { detail: { enable: false } }));
          setOpen(false);
        }
      },
      // Quick search - devices
      ...devices.slice(0, 10).map(device => ({
        id: `device-${device._id}`,
        label: device.name || device.deviceId || 'Unknown Device',
        category: 'Devices',
        icon: <DeviceIcon color={device.isOnline ? 'success' : 'disabled'} />,
        description: `${device.lab || 'No lab'} • ${device.ip || 'No IP'}`,
        meta: device.isOnline ? 'Online' : 'Offline',
        action: () => {
          navigate(`/devices/${device._id}`);
        }
      }))
    ];
  }, [devices, selectedDevices, getOnlineDevices, navigate]);

  // Filtered commands based on query
  const filteredCommands = useMemo(() => {
    if (!query.trim()) return commands;
    const q = query.toLowerCase();
    return commands.filter(cmd => 
      cmd.label.toLowerCase().includes(q) ||
      cmd.category.toLowerCase().includes(q) ||
      cmd.description?.toLowerCase().includes(q)
    );
  }, [commands, query]);

  // Group commands by category
  const groupedCommands = useMemo(() => {
    const groups = {};
    filteredCommands.forEach(cmd => {
      if (!groups[cmd.category]) groups[cmd.category] = [];
      groups[cmd.category].push(cmd);
    });
    return groups;
  }, [filteredCommands]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Cmd+K or Ctrl+K to open
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setOpen(prev => !prev);
        setQuery('');
        setSelectedIndex(0);
      }
      
      // Escape to close
      if (e.key === 'Escape' && open) {
        setOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  // Handle navigation within list
  const handleInputKeyDown = useCallback((e) => {
    const flatCommands = filteredCommands;
    
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex(prev => Math.min(prev + 1, flatCommands.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex(prev => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const selected = flatCommands[selectedIndex];
      if (selected && !selected.disabled) {
        selected.action();
        setOpen(false);
      }
    }
  }, [filteredCommands, selectedIndex]);

  // Scroll selected item into view
  useEffect(() => {
    if (listRef.current) {
      const selectedEl = listRef.current.querySelector(`[data-index="${selectedIndex}"]`);
      selectedEl?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  // Focus input when opened
  useEffect(() => {
    if (open && inputRef.current) {
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [open]);

  // Reset selected index when query changes
  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  let currentIndex = -1;

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      maxWidth="sm"
      fullWidth
      PaperProps={{
        sx: {
          position: 'fixed',
          top: '15%',
          m: 0,
          borderRadius: 2,
          maxHeight: '60vh',
          backgroundColor: theme.palette.mode === 'dark' 
            ? alpha(theme.palette.background.paper, 0.95) 
            : theme.palette.background.paper,
          backdropFilter: 'blur(20px)',
          boxShadow: theme.shadows[24]
        }
      }}
      slotProps={{
        backdrop: {
          sx: {
            backgroundColor: alpha(theme.palette.common.black, 0.5),
            backdropFilter: 'blur(4px)'
          }
        }
      }}
    >
      <DialogContent sx={{ p: 0 }}>
        {/* Search Input */}
        <Box sx={{ p: 2, borderBottom: `1px solid ${theme.palette.divider}` }}>
          <TextField
            inputRef={inputRef}
            fullWidth
            placeholder="Search commands, devices, or navigate..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            variant="standard"
            InputProps={{
              disableUnderline: true,
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon color="action" />
                </InputAdornment>
              ),
              endAdornment: (
                <InputAdornment position="end">
                  <Chip 
                    label="esc" 
                    size="small" 
                    variant="outlined" 
                    sx={{ height: 20, fontSize: '0.7rem' }} 
                  />
                </InputAdornment>
              ),
              sx: { fontSize: '1.1rem' }
            }}
          />
        </Box>

        {/* Command List */}
        <List ref={listRef} sx={{ py: 1, maxHeight: 400, overflow: 'auto' }}>
          {Object.entries(groupedCommands).map(([category, cmds], groupIdx) => (
            <React.Fragment key={category}>
              {groupIdx > 0 && <Divider sx={{ my: 1 }} />}
              <Typography 
                variant="caption" 
                color="text.secondary" 
                sx={{ px: 2, py: 0.5, display: 'block', fontWeight: 600 }}
              >
                {category}
              </Typography>
              {cmds.map((cmd) => {
                currentIndex++;
                const idx = currentIndex;
                return (
                  <ListItem
                    key={cmd.id}
                    data-index={idx}
                    button
                    selected={selectedIndex === idx}
                    disabled={cmd.disabled}
                    onClick={() => {
                      if (!cmd.disabled) {
                        cmd.action();
                        setOpen(false);
                      }
                    }}
                    sx={{
                      mx: 1,
                      borderRadius: 1,
                      '&.Mui-selected': {
                        backgroundColor: alpha(theme.palette.primary.main, 0.15)
                      },
                      '&:hover': {
                        backgroundColor: alpha(theme.palette.primary.main, 0.08)
                      }
                    }}
                  >
                    <ListItemIcon sx={{ minWidth: 36 }}>
                      {cmd.icon}
                    </ListItemIcon>
                    <ListItemText 
                      primary={cmd.label}
                      secondary={cmd.description}
                      primaryTypographyProps={{ variant: 'body2' }}
                      secondaryTypographyProps={{ variant: 'caption' }}
                    />
                    {cmd.shortcut && (
                      <Chip 
                        label={cmd.shortcut} 
                        size="small" 
                        variant="outlined"
                        sx={{ height: 20, fontSize: '0.65rem', ml: 1 }}
                      />
                    )}
                    {cmd.meta && (
                      <Chip 
                        label={cmd.meta} 
                        size="small" 
                        color={cmd.meta === 'Online' ? 'success' : 'default'}
                        sx={{ height: 20, fontSize: '0.65rem', ml: 1 }}
                      />
                    )}
                  </ListItem>
                );
              })}
            </React.Fragment>
          ))}
          
          {filteredCommands.length === 0 && (
            <Box sx={{ p: 3, textAlign: 'center' }}>
              <Typography color="text.secondary">
                No commands found for "{query}"
              </Typography>
            </Box>
          )}
        </List>

        {/* Footer hint */}
        <Box 
          sx={{ 
            p: 1.5, 
            borderTop: `1px solid ${theme.palette.divider}`,
            display: 'flex',
            gap: 2,
            justifyContent: 'center'
          }}
        >
          <Typography variant="caption" color="text.secondary">
            <kbd style={{ 
              padding: '2px 6px', 
              borderRadius: 3, 
              border: `1px solid ${theme.palette.divider}`,
              backgroundColor: theme.palette.action.hover
            }}>↑↓</kbd> Navigate
          </Typography>
          <Typography variant="caption" color="text.secondary">
            <kbd style={{ 
              padding: '2px 6px', 
              borderRadius: 3, 
              border: `1px solid ${theme.palette.divider}`,
              backgroundColor: theme.palette.action.hover
            }}>↵</kbd> Select
          </Typography>
          <Typography variant="caption" color="text.secondary">
            <kbd style={{ 
              padding: '2px 6px', 
              borderRadius: 3, 
              border: `1px solid ${theme.palette.divider}`,
              backgroundColor: theme.palette.action.hover
            }}>esc</kbd> Close
          </Typography>
        </Box>
      </DialogContent>
    </Dialog>
  );
};

export default CommandPalette;
