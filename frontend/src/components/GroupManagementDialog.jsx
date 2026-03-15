import React, { useState, useEffect } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  List,
  ListItem,
  ListItemText,
  ListItemSecondaryAction,
  IconButton,
  Typography,
  Box,
  Chip,
  Divider,
  CircularProgress,
  Alert,
  Tooltip,
  InputAdornment,
} from '@mui/material';
import {
  Delete as DeleteIcon,
  Edit as EditIcon,
  Add as AddIcon,
  Folder as GroupIcon,
  Search as SearchIcon,
  Check as CheckIcon,
  Close as CloseIcon,
} from '@mui/icons-material';

/**
 * GroupManagementDialog - Dialog for managing device groups
 * Supports creating, renaming, and deleting groups
 */
export default function GroupManagementDialog({
  open,
  onClose,
  groups = [],
  onRefreshGroups,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);
  const [newGroupName, setNewGroupName] = useState('');
  const [editingGroup, setEditingGroup] = useState(null);
  const [editName, setEditName] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [deleteConfirmGroup, setDeleteConfirmGroup] = useState(null);

  // Filter groups based on search
  const filteredGroups = React.useMemo(() => {
    if (!searchQuery.trim()) return groups;
    const query = searchQuery.toLowerCase();
    return groups.filter(g => 
      (g.name || g).toLowerCase().includes(query)
    );
  }, [groups, searchQuery]);

  // Clear messages after delay
  useEffect(() => {
    if (success) {
      const timer = setTimeout(() => setSuccess(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [success]);

  useEffect(() => {
    if (error) {
      const timer = setTimeout(() => setError(null), 5000);
      return () => clearTimeout(timer);
    }
  }, [error]);

  const handleCreateGroup = async () => {
    if (!newGroupName.trim()) return;

    setLoading(true);
    setError(null);
    try {
      await onCreateGroup(newGroupName.trim());
      setSuccess(`Group "${newGroupName.trim()}" created successfully`);
      setNewGroupName('');
      if (onRefreshGroups) onRefreshGroups();
    } catch (err) {
      setError(err.message || 'Failed to create group');
    } finally {
      setLoading(false);
    }
  };

  const handleStartEdit = (group) => {
    setEditingGroup(group.name || group);
    setEditName(group.name || group);
  };

  const handleCancelEdit = () => {
    setEditingGroup(null);
    setEditName('');
  };

  const handleSaveEdit = async () => {
    if (!editName.trim() || editName === editingGroup) {
      handleCancelEdit();
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await onRenameGroup(editingGroup, editName.trim());
      setSuccess(`Group renamed to "${editName.trim()}"`);
      handleCancelEdit();
      if (onRefreshGroups) onRefreshGroups();
    } catch (err) {
      setError(err.message || 'Failed to rename group');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteGroup = async (groupName) => {
    setLoading(true);
    setError(null);
    try {
      await onDeleteGroup(groupName);
      setSuccess(`Group "${groupName}" deleted`);
      setDeleteConfirmGroup(null);
      if (onRefreshGroups) onRefreshGroups();
    } catch (err) {
      setError(err.message || 'Failed to delete group');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      PaperProps={{
        sx: { minHeight: 400 }
      }}
    >
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <GroupIcon color="primary" />
        Manage Device Groups
      </DialogTitle>

      <DialogContent dividers>
        {/* Status Messages */}
        {error && (
          <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {success && (
          <Alert severity="success" sx={{ mb: 2 }} onClose={() => setSuccess(null)}>
            {success}
          </Alert>
        )}

        {/* Create New Group */}
        <Box sx={{ mb: 3 }}>
          <Typography variant="subtitle2" color="text.secondary" gutterBottom>
            Create New Group
          </Typography>
          <Box sx={{ display: 'flex', gap: 1 }}>
            <TextField
              fullWidth
              size="small"
              placeholder="Enter group name (e.g., Row 1, Section A)"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              onKeyPress={(e) => e.key === 'Enter' && handleCreateGroup()}
              disabled={loading}
            />
            <Button
              variant="contained"
              startIcon={<AddIcon />}
              onClick={handleCreateGroup}
              disabled={loading || !newGroupName.trim()}
            >
              Create
            </Button>
          </Box>
        </Box>

        <Divider sx={{ my: 2 }} />

        {/* Search Groups */}
        <TextField
          fullWidth
          size="small"
          placeholder="Search groups..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          sx={{ mb: 2 }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon color="action" />
              </InputAdornment>
            ),
          }}
        />

        {/* Groups List */}
        <Typography variant="subtitle2" color="text.secondary" gutterBottom>
          Existing Groups ({groups.length})
        </Typography>

        {loading && groups.length === 0 ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
            <CircularProgress />
          </Box>
        ) : filteredGroups.length === 0 ? (
          <Box sx={{ textAlign: 'center', py: 4, color: 'text.secondary' }}>
            <GroupIcon sx={{ fontSize: 48, opacity: 0.5, mb: 1 }} />
            <Typography variant="body2">
              {searchQuery ? 'No groups match your search' : 'No groups created yet'}
            </Typography>
            <Typography variant="caption">
              Create a group above to organize devices by rows or sections
            </Typography>
          </Box>
        ) : (
          <List dense>
            {filteredGroups.map((group) => {
              const groupName = group.name || group;
              const isEditing = editingGroup === groupName;
              const isDeleting = deleteConfirmGroup === groupName;

              return (
                <ListItem
                  key={groupName}
                  sx={{
                    bgcolor: 'action.hover',
                    borderRadius: 1,
                    mb: 0.5,
                    '&:hover': {
                      bgcolor: 'action.selected',
                    },
                  }}
                >
                  {isEditing ? (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%' }}>
                      <TextField
                        autoFocus
                        size="small"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        onKeyPress={(e) => e.key === 'Enter' && handleSaveEdit()}
                        sx={{ flexGrow: 1 }}
                      />
                      <IconButton size="small" onClick={handleSaveEdit} color="success">
                        <CheckIcon />
                      </IconButton>
                      <IconButton size="small" onClick={handleCancelEdit}>
                        <CloseIcon />
                      </IconButton>
                    </Box>
                  ) : isDeleting ? (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%' }}>
                      <Typography variant="body2" color="error">
                        Delete "{groupName}"? Devices will be unassigned.
                      </Typography>
                      <Button
                        size="small"
                        color="error"
                        onClick={() => handleDeleteGroup(groupName)}
                        disabled={loading}
                      >
                        Delete
                      </Button>
                      <Button
                        size="small"
                        onClick={() => setDeleteConfirmGroup(null)}
                      >
                        Cancel
                      </Button>
                    </Box>
                  ) : (
                    <>
                      <ListItemText
                        primary={
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                            <GroupIcon fontSize="small" color="action" />
                            {groupName}
                          </Box>
                        }
                        secondary={
                          group.deviceCount !== undefined && (
                            <Box sx={{ display: 'flex', gap: 1, mt: 0.5 }}>
                              <Chip
                                size="small"
                                label={`${group.deviceCount} devices`}
                                variant="outlined"
                              />
                              {group.onlineCount !== undefined && (
                                <Chip
                                  size="small"
                                  label={`${group.onlineCount} online`}
                                  color="success"
                                  variant="outlined"
                                />
                              )}
                            </Box>
                          )
                        }
                      />
                      <ListItemSecondaryAction>
                        <Tooltip title="Rename">
                          <IconButton
                            size="small"
                            onClick={() => handleStartEdit(group)}
                            disabled={loading}
                          >
                            <EditIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title="Delete">
                          <IconButton
                            size="small"
                            onClick={() => setDeleteConfirmGroup(groupName)}
                            disabled={loading}
                            color="error"
                          >
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </ListItemSecondaryAction>
                    </>
                  )}
                </ListItem>
              );
            })}
          </List>
        )}
      </DialogContent>

      <DialogActions>
        <Button onClick={onRefreshGroups} disabled={loading}>
          Refresh
        </Button>
        <Button onClick={onClose} variant="outlined">
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
