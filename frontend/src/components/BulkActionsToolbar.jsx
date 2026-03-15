import React, { useState } from 'react';
import {
  Box,
  Paper,
  Typography,
  Button,
  IconButton,
  Menu,
  MenuItem,
  Divider,
  Tooltip,
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Select,
  FormControl,
  InputLabel,
  CircularProgress,
  Slide,
  Alert,
} from '@mui/material';
import {
  Close as CloseIcon,
  Lock as LockIcon,
  LockOpen as LockOpenIcon,
  PowerSettingsNew as PowerIcon,
  Refresh as RestartIcon,
  Message as MessageIcon,
  Folder as GroupIcon,
  MoreVert as MoreIcon,
  Block as BlockIcon,
  PhotoCamera as ScreenshotIcon,
  PersonAdd as RollNumberIcon,
  Language as WebsiteIcon,
  LinkOff as UnblockIcon,
} from '@mui/icons-material';

/**
 * BulkActionsToolbar - A floating action bar that appears when devices are selected
 * Provides quick access to bulk commands like lock, shutdown, message, and group assignment
 */
export default function BulkActionsToolbar({
  selectedCount = 0,
  selectedDevices = [],
  devices = [],
  groups = [],
  onClearSelection,
  onBulkCommand,
  onAssignGroup,
  onRefreshGroups,
  role = 'assistant',
}) {
  const isAdmin = role === 'admin' || role === 'superadmin';
  const isTeacher = isAdmin || role === 'teacher';
  const [anchorEl, setAnchorEl] = useState(null);
  const [messageDialogOpen, setMessageDialogOpen] = useState(false);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [websiteDialogOpen, setWebsiteDialogOpen] = useState(false);
  const [websiteInput, setWebsiteInput] = useState('');
  const [message, setMessage] = useState('');
  const [selectedGroup, setSelectedGroup] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);

  // Get selected device names for display
  const selectedDeviceNames = React.useMemo(() => {
    return selectedDevices
      .map(id => {
        const device = devices.find(d => d._id === id);
        return device ? (device.name + (device.assignedTo ? ` (${device.assignedTo})` : '')) : id;
      })
      .slice(0, 5); // Show max 5 names
  }, [selectedDevices, devices]);

  const moreCount = selectedDevices.length > 5 ? selectedDevices.length - 5 : 0;

  // Check if there are any online devices selected
  const onlineSelectedCount = React.useMemo(() => {
    return selectedDevices.filter(id => {
      const device = devices.find(d => d._id === id);
      return device && device.isOnline;
    }).length;
  }, [selectedDevices, devices]);

  const handleMenuOpen = (event) => {
    setAnchorEl(event.currentTarget);
  };

  const handleMenuClose = () => {
    setAnchorEl(null);
  };

  const handleBulkAction = async (command, params = {}) => {
    handleMenuClose();
    setLoading(true);
    setResult(null);
    
    try {
      const response = await onBulkCommand(command, params, selectedDevices);
      setResult({ success: true, message: response.message || `${command} sent to ${response.count || selectedDevices.length} devices` });
    } catch (error) {
      setResult({ success: false, message: error.message || 'Failed to send command' });
    } finally {
      setLoading(false);
    }
  };

  const handleSendMessage = async () => {
    if (!message.trim()) return;
    
    await handleBulkAction('show_message', { message: message.trim() });
    setMessage('');
    setMessageDialogOpen(false);
  };

  const handleAssignGroup = async () => {
    setLoading(true);
    try {
      await onAssignGroup(selectedDevices, selectedGroup);
      setResult({ success: true, message: selectedGroup 
        ? `Assigned ${selectedDevices.length} devices to group "${selectedGroup}"`
        : `Removed ${selectedDevices.length} devices from groups` 
      });
      setGroupDialogOpen(false);
      setSelectedGroup('');
      if (onRefreshGroups) onRefreshGroups();
    } catch (error) {
      setResult({ success: false, message: error.message || 'Failed to assign group' });
    } finally {
      setLoading(false);
    }
  };

  if (selectedCount === 0) return null;

  return (
    <>
      <Slide direction="up" in={selectedCount > 0} mountOnEnter unmountOnExit>
        <Paper
          elevation={8}
          sx={{
            position: 'fixed',
            bottom: { xs: 8, sm: 24 },
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1300,
            display: 'flex',
            alignItems: 'center',
            gap: { xs: 1, sm: 2 },
            px: { xs: 1.5, sm: 3 },
            py: { xs: 1, sm: 1.5 },
            borderRadius: 3,
            bgcolor: 'background.paper',
            border: '1px solid',
            borderColor: 'primary.main',
            minWidth: { xs: 'auto', sm: 400 },
            maxWidth: '95vw',
            flexWrap: 'wrap',
            justifyContent: 'center',
          }}
        >
          {/* Selection Info */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Chip 
              label={`${selectedCount} selected`}
              color="primary"
              size="small"
            />
            {onlineSelectedCount < selectedCount && (
              <Chip 
                label={`${onlineSelectedCount} online`}
                color="success"
                size="small"
                variant="outlined"
              />
            )}
          </Box>

          <Divider orientation="vertical" flexItem sx={{ display: { xs: 'none', sm: 'block' } }} />

          {/* Quick Actions */}
          <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap' }}>
            {isAdmin && (
            <Tooltip title="Lock Devices">
              <span>
                <IconButton
                  onClick={() => handleBulkAction('lock_screen')}
                  disabled={loading || onlineSelectedCount === 0}
                  color="warning"
                  size="small"
                  aria-label="Lock devices"
                >
                  <LockIcon />
                </IconButton>
              </span>
            </Tooltip>
            )}

            {isAdmin && (
            <Tooltip title="Shutdown Devices">
              <span>
                <IconButton
                  onClick={() => handleBulkAction('shutdown')}
                  disabled={loading || onlineSelectedCount === 0}
                  color="error"
                  size="small"
                  aria-label="Shutdown devices"
                >
                  <PowerIcon />
                </IconButton>
              </span>
            </Tooltip>
            )}

            {isAdmin && (
            <Tooltip title="Restart Devices">
              <span>
                <IconButton
                  onClick={() => handleBulkAction('restart')}
                  disabled={loading || onlineSelectedCount === 0}
                  size="small"
                  aria-label="Restart devices"
                >
                  <RestartIcon />
                </IconButton>
              </span>
            </Tooltip>
            )}

            {isTeacher && (
            <Tooltip title="Send Message">
              <span>
                <IconButton
                  onClick={() => setMessageDialogOpen(true)}
                  disabled={loading || onlineSelectedCount === 0}
                  color="info"
                  size="small"
                  aria-label="Send message"
                >
                  <MessageIcon />
                </IconButton>
              </span>
            </Tooltip>
            )}

            {isAdmin && (
            <Tooltip title="Assign to Group">
              <span>
                <IconButton
                  onClick={() => setGroupDialogOpen(true)}
                  disabled={loading}
                  color="secondary"
                  size="small"
                  aria-label="Assign to group"
                >
                  <GroupIcon />
                </IconButton>
              </span>
            </Tooltip>
            )}

            <Tooltip title="Take Screenshot">
              <span>
                <IconButton
                  onClick={() => handleBulkAction('take_screenshot')}
                  disabled={loading || onlineSelectedCount === 0}
                  size="small"
                  aria-label="Take screenshot"
                >
                  <ScreenshotIcon />
                </IconButton>
              </span>
            </Tooltip>

            <Tooltip title="Request Roll Number">
              <span>
                <IconButton
                  onClick={() => handleBulkAction('request_roll_number')}
                  disabled={loading || onlineSelectedCount === 0}
                  size="small"
                  aria-label="Request roll number"
                >
                  <RollNumberIcon />
                </IconButton>
              </span>
            </Tooltip>

            {/* More Actions Menu */}
            <Tooltip title="More Actions">
              <IconButton
                onClick={handleMenuOpen}
                disabled={loading}
                size="small"
                aria-label="More actions"
              >
                <MoreIcon />
              </IconButton>
            </Tooltip>
          </Box>

          <Divider orientation="vertical" flexItem sx={{ display: { xs: 'none', sm: 'block' } }} />

          {/* Loading Indicator */}
          {loading && <CircularProgress size={24} />}

          {/* Clear Selection Button */}
          <Tooltip title="Clear Selection">
            <IconButton onClick={onClearSelection} size="small" aria-label="Clear selection">
              <CloseIcon />
            </IconButton>
          </Tooltip>
        </Paper>
      </Slide>

      {/* More Actions Menu */}
      <Menu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={handleMenuClose}
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <MenuItem 
          onClick={() => handleBulkAction('unlock')} 
          disabled={onlineSelectedCount === 0}
        >
          <LockOpenIcon fontSize="small" sx={{ mr: 1 }} />
          Unlock Devices
        </MenuItem>
        <MenuItem 
          onClick={() => handleBulkAction('kill_process', { process_name: 'chrome' })} 
          disabled={onlineSelectedCount === 0}
        >
          <BlockIcon fontSize="small" sx={{ mr: 1 }} />
          Kill Chrome
        </MenuItem>
        <MenuItem 
          onClick={() => handleBulkAction('kill_process', { process_name: 'discord' })} 
          disabled={onlineSelectedCount === 0}
        >
          <BlockIcon fontSize="small" sx={{ mr: 1 }} />
          Kill Discord
        </MenuItem>
        <MenuItem 
          onClick={() => handleBulkAction('kill_process', { process_name: 'telegram' })} 
          disabled={onlineSelectedCount === 0}
        >
          <BlockIcon fontSize="small" sx={{ mr: 1 }} />
          Kill Telegram
        </MenuItem>
        <Divider />
        <MenuItem 
          onClick={() => { handleMenuClose(); setWebsiteDialogOpen(true); }} 
          disabled={onlineSelectedCount === 0}
        >
          <WebsiteIcon fontSize="small" sx={{ mr: 1 }} />
          Block Websites
        </MenuItem>
        <MenuItem 
          onClick={() => { handleMenuClose(); handleBulkAction('block_websites', { blocklist: ['facebook.com','youtube.com','twitter.com','instagram.com','tiktok.com','snapchat.com','reddit.com','discord.com','telegram.org','whatsapp.com'] }); }} 
          disabled={onlineSelectedCount === 0}
        >
          <BlockIcon fontSize="small" sx={{ mr: 1 }} />
          Block Common Social Media
        </MenuItem>
        <MenuItem 
          onClick={() => handleBulkAction('unblock_websites', {})} 
          disabled={onlineSelectedCount === 0}
        >
          <UnblockIcon fontSize="small" sx={{ mr: 1 }} />
          Unblock All Websites
        </MenuItem>
        <Divider />
        <MenuItem 
          onClick={() => handleBulkAction('restore_now')} 
          disabled={onlineSelectedCount === 0}
        >
          <RestartIcon fontSize="small" sx={{ mr: 1 }} />
          Emergency Restore
        </MenuItem>
      </Menu>

      {/* Message Dialog */}
      <Dialog
        open={messageDialogOpen}
        onClose={() => setMessageDialogOpen(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Send Message to {selectedCount} Device(s)</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            margin="dense"
            label="Message"
            fullWidth
            multiline
            rows={3}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Enter message to display on selected devices..."
          />
          <Typography variant="caption" color="text.secondary" sx={{ mt: 1, display: 'block' }}>
            Selected devices: {selectedDeviceNames.join(', ')}
            {moreCount > 0 && ` and ${moreCount} more...`}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setMessageDialogOpen(false)}>Cancel</Button>
          <Button 
            onClick={handleSendMessage} 
            variant="contained" 
            disabled={!message.trim() || loading}
          >
            Send Message
          </Button>
        </DialogActions>
      </Dialog>

      {/* Group Assignment Dialog */}
      <Dialog
        open={groupDialogOpen}
        onClose={() => setGroupDialogOpen(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Assign Devices to Group</DialogTitle>
        <DialogContent>
          <FormControl fullWidth margin="dense">
            <InputLabel>Select Group</InputLabel>
            <Select
              value={selectedGroup}
              onChange={(e) => setSelectedGroup(e.target.value)}
              label="Select Group"
            >
              <MenuItem value="">
                <em>No Group (Remove from groups)</em>
              </MenuItem>
              {groups.map((group) => (
                <MenuItem key={group.name || group} value={group.name || group}>
                  {group.name || group}
                  {group.deviceCount !== undefined && (
                    <Chip 
                      label={`${group.deviceCount} devices`} 
                      size="small" 
                      sx={{ ml: 1 }} 
                    />
                  )}
                </MenuItem>
              ))}
            </Select>
          </FormControl>
          <Typography variant="caption" color="text.secondary" sx={{ mt: 2, display: 'block' }}>
            {selectedCount} device(s) will be {selectedGroup ? `assigned to "${selectedGroup}"` : 'removed from groups'}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setGroupDialogOpen(false)}>Cancel</Button>
          <Button 
            onClick={handleAssignGroup} 
            variant="contained" 
            disabled={loading}
          >
            {selectedGroup ? 'Assign to Group' : 'Remove from Groups'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Website Block Dialog */}
      <Dialog
        open={websiteDialogOpen}
        onClose={() => setWebsiteDialogOpen(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Block Websites on {selectedCount} Device(s)</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            margin="dense"
            label="Websites to block"
            placeholder="Enter domains separated by commas, e.g. facebook.com, youtube.com"
            fullWidth
            multiline
            rows={4}
            value={websiteInput}
            onChange={(e) => setWebsiteInput(e.target.value)}
            helperText="Enter domain names separated by commas or new lines. Example: facebook.com, youtube.com"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setWebsiteDialogOpen(false)}>Cancel</Button>
          <Button
            onClick={async () => {
              const domains = websiteInput
                .split(/[,\n]+/)
                .map(d => d.trim().toLowerCase())
                .filter(d => d && d.includes('.'));
              if (domains.length === 0) {
                setWebsiteDialogOpen(false);
                setWebsiteInput('');
                return;
              }
              setWebsiteDialogOpen(false);
              setWebsiteInput('');
              await handleBulkAction('block_websites', { blocklist: domains });
            }}
            variant="contained"
            disabled={loading || !websiteInput.trim()}
          >
            Block
          </Button>
        </DialogActions>
      </Dialog>

      {/* Result Snackbar */}
      {result && (
        <Alert
          severity={result.success ? 'success' : 'error'}
          onClose={() => setResult(null)}
          sx={{
            position: 'fixed',
            bottom: 100,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 1400,
            minWidth: 300,
          }}
        >
          {result.message}
        </Alert>
      )}
    </>
  );
}
