import React, { useState, useEffect, useCallback } from 'react';
import {
  Box, Typography, Paper, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, Button, IconButton, Dialog, DialogTitle,
  DialogContent, DialogActions, TextField, Select, MenuItem, FormControl,
  InputLabel, Chip, Alert, Snackbar, Tooltip, CircularProgress,
  InputAdornment, Avatar, Card, CardContent, Divider, Stack
} from '@mui/material';
import {
  Edit as EditIcon, Delete as DeleteIcon,
  Lock as LockIcon, Search as SearchIcon, Refresh as RefreshIcon,
  PersonAdd as PersonAddIcon, Visibility, VisibilityOff,
  ContentCopy as CopyIcon, CheckCircle as CheckCircleIcon,
  AdminPanelSettings as AdminIcon, School as TeacherIcon,
  Person as AssistantIcon, Shield as SuperAdminIcon
} from '@mui/icons-material';
import { fetchWithAuth } from '../utils/fetchWithAuth';

const ROLE_LABELS = { superadmin: 'Super Admin', admin: 'Admin', teacher: 'Teacher', assistant: 'Assistant' };
const ROLE_COLORS = { superadmin: 'error', admin: 'primary', teacher: 'info', assistant: 'default' };
const STATUS_COLORS = { active: 'success', inactive: 'default', suspended: 'warning' };
const ROLE_ICONS = {
  superadmin: <SuperAdminIcon fontSize="small" />,
  admin: <AdminIcon fontSize="small" />,
  teacher: <TeacherIcon fontSize="small" />,
  assistant: <AssistantIcon fontSize="small" />,
};

export default function UserManagement() {
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editUser, setEditUser] = useState(null);
  const [form, setForm] = useState({ username: '', password: '', email: '', role: 'assistant' });
  const [saving, setSaving] = useState(false);
  const [showFormPassword, setShowFormPassword] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [resetPwDialog, setResetPwDialog] = useState(null);
  const [newPassword, setNewPassword] = useState('');
  const [showResetPw, setShowResetPw] = useState(false);
  const [createdCredentials, setCreatedCredentials] = useState({});
  const [visiblePasswords, setVisiblePasswords] = useState({});
  const [credentialDialog, setCredentialDialog] = useState(null);
  const [copied, setCopied] = useState(false);

  const fetchUsers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchWithAuth('/api/users/manage');
      const data = await res.json();
      if (data.success) setUsers(data.users || []);
    } catch (err) {
      setSnackbar({ open: true, message: 'Failed to load users', severity: 'error' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchUsers(); }, [fetchUsers]);

  const handleCreate = () => {
    setEditUser(null);
    setForm({ username: '', password: '', email: '', role: 'assistant' });
    setShowFormPassword(false);
    setDialogOpen(true);
  };

  const handleEdit = (user) => {
    setEditUser(user);
    setForm({ username: user.username, password: '', email: user.email || '', role: user.role, status: user.status || 'active' });
    setDialogOpen(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (editUser) {
        const res = await fetchWithAuth('/api/users/manage/' + editUser._id, {
          method: 'PUT',
          body: JSON.stringify({ role: form.role, email: form.email, status: form.status }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Update failed');
        setSnackbar({ open: true, message: 'User \'' + editUser.username + '\' updated', severity: 'success' });
      } else {
        if (!form.username || !form.password) {
          setSnackbar({ open: true, message: 'Username and password are required', severity: 'warning' });
          setSaving(false);
          return;
        }
        const res = await fetchWithAuth('/api/users/manage', {
          method: 'POST',
          body: JSON.stringify(form),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Create failed');
        setCreatedCredentials(prev => ({ ...prev, [form.username.toLowerCase()]: form.password }));
        setCredentialDialog({ username: form.username.toLowerCase(), password: form.password, role: form.role });
      }
      setDialogOpen(false);
      fetchUsers();
    } catch (err) {
      setSnackbar({ open: true, message: err.message, severity: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteConfirm) return;
    try {
      const res = await fetchWithAuth('/api/users/manage/' + deleteConfirm._id, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed');
      setSnackbar({ open: true, message: 'User \'' + deleteConfirm.username + '\' deleted', severity: 'success' });
      setCreatedCredentials(prev => {
        const n = { ...prev };
        delete n[deleteConfirm.username];
        return n;
      });
      setDeleteConfirm(null);
      fetchUsers();
    } catch (err) {
      setSnackbar({ open: true, message: err.message, severity: 'error' });
    }
  };

  const handleResetPassword = async () => {
    if (!resetPwDialog || !newPassword) return;
    try {
      const res = await fetchWithAuth('/api/users/manage/' + resetPwDialog._id + '/reset-password', {
        method: 'PUT',
        body: JSON.stringify({ newPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Reset failed');
      setCreatedCredentials(prev => ({ ...prev, [resetPwDialog.username]: newPassword }));
      setSnackbar({ open: true, message: 'Password reset successfully', severity: 'success' });
      setResetPwDialog(null);
      setNewPassword('');
      setShowResetPw(false);
    } catch (err) {
      setSnackbar({ open: true, message: err.message, severity: 'error' });
    }
  };

  const handleStatusToggle = async (user) => {
    const newStatus = user.status === 'active' ? 'suspended' : 'active';
    try {
      const res = await fetchWithAuth('/api/users/manage/' + user._id, {
        method: 'PUT',
        body: JSON.stringify({ status: newStatus }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Update failed');
      setSnackbar({ open: true, message: 'User ' + (newStatus === 'active' ? 'activated' : 'suspended'), severity: 'success' });
      fetchUsers();
    } catch (err) {
      setSnackbar({ open: true, message: err.message, severity: 'error' });
    }
  };

  const togglePwVis = (u) => setVisiblePasswords(p => ({ ...p, [u]: !p[u] }));

  const copyClip = async (t) => {
    try {
      await navigator.clipboard.writeText(t);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) { console.debug('UserManagement: ignored error', e); }
  };

  const filtered = users.filter(u =>
    u.username.toLowerCase().includes(search.toLowerCase()) ||
    (u.email || '').toLowerCase().includes(search.toLowerCase()) ||
    u.role.toLowerCase().includes(search.toLowerCase())
  );

  const roleBg = (r) => {
    if (r === 'superadmin') return 'error.main';
    if (r === 'admin') return 'primary.main';
    if (r === 'teacher') return 'info.main';
    return 'grey.500';
  };

  return (
    <Box sx={{ p: { xs: 1.5, sm: 3 }, maxWidth: 1400, mx: 'auto' }}>
      {/* Header */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 1 }}>
            <SuperAdminIcon color="primary" /> Roles &amp; Users
          </Typography>
          <Typography variant="body2" color="text.secondary">Create, manage, and assign roles to users</Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <IconButton onClick={fetchUsers} disabled={loading}><RefreshIcon /></IconButton>
          <Button variant="contained" startIcon={<PersonAddIcon />} onClick={handleCreate} size="large">Create User</Button>
        </Box>
      </Box>

      {/* Role Summary Cards */}
      <Box sx={{ display: 'flex', gap: 2, mb: 3, flexWrap: 'wrap' }}>
        {Object.entries(ROLE_LABELS).map(([key, label]) => (
          <Card key={key} variant="outlined" sx={{ minWidth: { xs: 100, sm: 140 }, flex: '1 1 auto' }}>
            <CardContent sx={{ py: 1.5, px: 2, '&:last-child': { pb: 1.5 }, display: 'flex', alignItems: 'center', gap: 1.5 }}>
              <Avatar sx={{ bgcolor: roleBg(key), width: 36, height: 36 }}>{ROLE_ICONS[key]}</Avatar>
              <Box>
                <Typography variant="h6" sx={{ fontWeight: 700, lineHeight: 1.2 }}>
                  {users.filter(u => u.role === key).length}
                </Typography>
                <Typography variant="caption" color="text.secondary">{label}s</Typography>
              </Box>
            </CardContent>
          </Card>
        ))}
        <Card variant="outlined" sx={{ minWidth: { xs: 100, sm: 140 }, flex: '1 1 auto' }}>
          <CardContent sx={{ py: 1.5, px: 2, '&:last-child': { pb: 1.5 }, display: 'flex', alignItems: 'center', gap: 1.5 }}>
            <Avatar sx={{ bgcolor: 'grey.600', width: 36, height: 36 }}>
              <Typography sx={{ fontWeight: 700, color: '#fff' }}>#</Typography>
            </Avatar>
            <Box>
              <Typography variant="h6" sx={{ fontWeight: 700, lineHeight: 1.2 }}>{users.length}</Typography>
              <Typography variant="caption" color="text.secondary">Total</Typography>
            </Box>
          </CardContent>
        </Card>
      </Box>

      {/* Search */}
      <TextField
        fullWidth size="small"
        placeholder="Search by username, email, or role..."
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        sx={{ mb: 2 }}
        InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }}
      />

      {/* Users Table */}
      {loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}><CircularProgress /></Box>
      ) : (
        <TableContainer component={Paper} sx={{ borderRadius: 2 }}>
          <Table size="small" sx={{ minWidth: 800 }}>
            <TableHead>
              <TableRow sx={{ bgcolor: 'action.hover' }}>
                <TableCell sx={{ fontWeight: 700, py: 1.5 }}>User</TableCell>
                <TableCell sx={{ fontWeight: 700, py: 1.5 }}>Password</TableCell>
                <TableCell sx={{ fontWeight: 700, py: 1.5 }}>Role</TableCell>
                <TableCell sx={{ fontWeight: 700, py: 1.5 }}>Status</TableCell>
                <TableCell sx={{ fontWeight: 700, py: 1.5 }}>Last Login</TableCell>
                <TableCell sx={{ fontWeight: 700, py: 1.5 }}>Created</TableCell>
                <TableCell sx={{ fontWeight: 700, py: 1.5 }} align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {filtered.map(user => {
                const pw = createdCredentials[user.username];
                const vis = visiblePasswords[user.username];
                return (
                  <TableRow key={user._id} hover>
                    <TableCell>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                        <Avatar sx={{ width: 32, height: 32, fontSize: '0.85rem', bgcolor: roleBg(user.role) }}>
                          {user.username.charAt(0).toUpperCase()}
                        </Avatar>
                        <Box>
                          <Typography variant="body2" sx={{ fontWeight: 600 }}>{user.username}</Typography>
                          {user.email && <Typography variant="caption" color="text.secondary">{user.email}</Typography>}
                        </Box>
                      </Box>
                    </TableCell>
                    <TableCell>
                      {pw ? (
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>
                            {vis ? pw : '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022'}
                          </Typography>
                          <IconButton size="small" onClick={() => togglePwVis(user.username)}>
                            {vis ? <VisibilityOff sx={{ fontSize: 16 }} /> : <Visibility sx={{ fontSize: 16 }} />}
                          </IconButton>
                          <IconButton size="small" onClick={() => copyClip(pw)}>
                            <CopyIcon sx={{ fontSize: 14 }} />
                          </IconButton>
                        </Box>
                      ) : (
                        <Typography variant="caption" color="text.secondary" sx={{ fontStyle: 'italic' }}>
                          {'\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022'}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell>
                      <Chip
                        icon={ROLE_ICONS[user.role]}
                        label={ROLE_LABELS[user.role] || user.role}
                        color={ROLE_COLORS[user.role] || 'default'}
                        size="small" variant="outlined"
                      />
                    </TableCell>
                    <TableCell>
                      <Chip
                        label={user.status || 'active'}
                        color={STATUS_COLORS[user.status] || 'success'}
                        size="small" variant="outlined"
                        onClick={() => handleStatusToggle(user)}
                        sx={{ cursor: 'pointer', textTransform: 'capitalize' }}
                      />
                    </TableCell>
                    <TableCell>
                      <Typography variant="caption" color="text.secondary">
                        {user.lastLogin ? new Date(user.lastLogin).toLocaleString() : 'Never'}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      <Typography variant="caption" color="text.secondary">
                        {new Date(user.createdAt).toLocaleDateString()}
                      </Typography>
                    </TableCell>
                    <TableCell align="right">
                      <Stack direction="row" spacing={0} justifyContent="flex-end">
                        <Tooltip title="Edit Role">
                          <IconButton size="small" onClick={() => handleEdit(user)}>
                            <EditIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title="Reset Password">
                          <IconButton size="small" onClick={() => { setResetPwDialog(user); setNewPassword(''); setShowResetPw(false); }}>
                            <LockIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title="Delete User">
                          <IconButton size="small" color="error" onClick={() => setDeleteConfirm(user)}>
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </Stack>
                    </TableCell>
                  </TableRow>
                );
              })}
              {filtered.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} align="center" sx={{ py: 6 }}>
                    <Typography color="text.secondary">No users found</Typography>
                    <Button variant="outlined" startIcon={<PersonAddIcon />} onClick={handleCreate} sx={{ mt: 2 }}>
                      Create First User
                    </Button>
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
      )}

      {/* Create/Edit Dialog */}
      <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle sx={{ fontWeight: 700 }}>
          {editUser ? 'Edit User \u2014 ' + editUser.username : 'Create New User'}
        </DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: '16px !important' }}>
          {!editUser && (
            <TextField
              label="Username" value={form.username}
              onChange={(e) => setForm(f => ({ ...f, username: e.target.value }))}
              required autoFocus helperText="Lowercase, no spaces"
            />
          )}
          {!editUser && (
            <TextField
              label="Password" type={showFormPassword ? 'text' : 'password'}
              value={form.password}
              onChange={(e) => setForm(f => ({ ...f, password: e.target.value }))}
              required helperText="Minimum 6 characters"
              InputProps={{
                endAdornment: (
                  <InputAdornment position="end">
                    <IconButton size="small" onClick={() => setShowFormPassword(v => !v)}>
                      {showFormPassword ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
                    </IconButton>
                  </InputAdornment>
                )
              }}
            />
          )}
          <TextField
            label="Email (optional)" type="email" value={form.email}
            onChange={(e) => setForm(f => ({ ...f, email: e.target.value }))}
          />
          <FormControl fullWidth>
            <InputLabel>Role</InputLabel>
            <Select value={form.role} label="Role" onChange={(e) => setForm(f => ({ ...f, role: e.target.value }))}>
              <MenuItem value="assistant">
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}><AssistantIcon fontSize="small" /> Assistant</Box>
              </MenuItem>
              <MenuItem value="teacher">
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}><TeacherIcon fontSize="small" /> Teacher</Box>
              </MenuItem>
              <MenuItem value="admin">
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}><AdminIcon fontSize="small" /> Admin</Box>
              </MenuItem>
            </Select>
          </FormControl>
          {editUser && (
            <FormControl fullWidth>
              <InputLabel>Status</InputLabel>
              <Select value={form.status || 'active'} label="Status" onChange={(e) => setForm(f => ({ ...f, status: e.target.value }))}>
                <MenuItem value="active">Active</MenuItem>
                <MenuItem value="suspended">Suspended</MenuItem>
                <MenuItem value="inactive">Inactive</MenuItem>
              </Select>
            </FormControl>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setDialogOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={handleSave} disabled={saving}>
            {saving ? <CircularProgress size={20} /> : editUser ? 'Save Changes' : 'Create User'}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Credentials Success Dialog */}
      <Dialog open={!!credentialDialog} onClose={() => setCredentialDialog(null)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 700, color: 'success.main' }}>
          <CheckCircleIcon /> User Created Successfully
        </DialogTitle>
        <DialogContent>
          <Alert severity="info" sx={{ mb: 2 }}>Save these credentials &mdash; the password cannot be retrieved later.</Alert>
          <Paper variant="outlined" sx={{ p: 2, bgcolor: 'action.hover', fontFamily: 'monospace' }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 1 }}>
              <Typography variant="body2" color="text.secondary">Username</Typography>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>{credentialDialog?.username}</Typography>
            </Box>
            <Divider sx={{ my: 1 }} />
            <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 1 }}>
              <Typography variant="body2" color="text.secondary">Password</Typography>
              <Typography variant="body2" sx={{ fontWeight: 700 }}>{credentialDialog?.password}</Typography>
            </Box>
            <Divider sx={{ my: 1 }} />
            <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
              <Typography variant="body2" color="text.secondary">Role</Typography>
              <Chip
                label={ROLE_LABELS[credentialDialog?.role] || credentialDialog?.role}
                color={ROLE_COLORS[credentialDialog?.role]}
                size="small"
              />
            </Box>
          </Paper>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button
            startIcon={copied ? <CheckCircleIcon /> : <CopyIcon />}
            onClick={() => copyClip(
              'Username: ' + credentialDialog?.username +
              '\nPassword: ' + credentialDialog?.password +
              '\nRole: ' + ROLE_LABELS[credentialDialog?.role]
            )}
          >
            {copied ? 'Copied!' : 'Copy Credentials'}
          </Button>
          <Button variant="contained" onClick={() => setCredentialDialog(null)}>Done</Button>
        </DialogActions>
      </Dialog>

      {/* Delete Dialog */}
      <Dialog open={!!deleteConfirm} onClose={() => setDeleteConfirm(null)}>
        <DialogTitle sx={{ fontWeight: 700 }}>Delete User</DialogTitle>
        <DialogContent>
          <Alert severity="error" sx={{ mb: 2 }}>This action cannot be undone.</Alert>
          <Typography>
            Are you sure you want to permanently delete <strong>{deleteConfirm?.username}</strong> ({ROLE_LABELS[deleteConfirm?.role]})?
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setDeleteConfirm(null)}>Cancel</Button>
          <Button variant="contained" color="error" onClick={handleDelete}>Delete User</Button>
        </DialogActions>
      </Dialog>

      {/* Reset Password Dialog */}
      <Dialog open={!!resetPwDialog} onClose={() => setResetPwDialog(null)} maxWidth="xs" fullWidth>
        <DialogTitle sx={{ fontWeight: 700 }}>
          Reset Password &mdash; {resetPwDialog?.username}
        </DialogTitle>
        <DialogContent sx={{ pt: '16px !important' }}>
          <TextField
            label="New Password" type={showResetPw ? 'text' : 'password'}
            fullWidth value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            autoFocus helperText="Minimum 6 characters"
            InputProps={{
              endAdornment: (
                <InputAdornment position="end">
                  <IconButton size="small" onClick={() => setShowResetPw(v => !v)}>
                    {showResetPw ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
                  </IconButton>
                </InputAdornment>
              )
            }}
          />
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={() => setResetPwDialog(null)}>Cancel</Button>
          <Button variant="contained" onClick={handleResetPassword} disabled={newPassword.length < 6}>
            Reset Password
          </Button>
        </DialogActions>
      </Dialog>

      {/* Snackbar */}
      <Snackbar open={snackbar.open} autoHideDuration={4000} onClose={() => setSnackbar(s => ({ ...s, open: false }))}>
        <Alert severity={snackbar.severity} onClose={() => setSnackbar(s => ({ ...s, open: false }))}>
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}
