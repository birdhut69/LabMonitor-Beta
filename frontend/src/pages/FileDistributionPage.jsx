/**
 * FileDistributionPage — Teacher UI for distributing files to student devices.
 *
 * Features:
 *   - Drag & drop file upload
 *   - Target selection: all devices, specific labs, specific devices
 *   - Destination path with friendly presets
 *   - Distribution list with real-time progress tracking
 *   - Device detail dialog with names and status
 *   - Retry / Cancel / Delete actions
 *   - Auto-refresh for active distributions
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Box, Typography, Button, Paper, Grid, TextField, MenuItem,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  Dialog, DialogTitle, DialogContent, DialogActions,
  LinearProgress, Chip, IconButton, Tooltip, Alert, CircularProgress,
  FormControlLabel, Switch, Select, InputLabel, FormControl,
  Card, CardContent, Stack, Snackbar, Checkbox, ListItemText,
  OutlinedInput, Autocomplete
} from '@mui/material';
import CloudUploadIcon from '@mui/icons-material/CloudUpload';
import RefreshIcon from '@mui/icons-material/Refresh';
import CancelIcon from '@mui/icons-material/Cancel';
import ReplayIcon from '@mui/icons-material/Replay';
import DeleteIcon from '@mui/icons-material/Delete';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import FolderIcon from '@mui/icons-material/Folder';
import DevicesIcon from '@mui/icons-material/Devices';
import WifiIcon from '@mui/icons-material/Wifi';
import WifiOffIcon from '@mui/icons-material/WifiOff';
import DescriptionIcon from '@mui/icons-material/Description';
import SendIcon from '@mui/icons-material/Send';
import { fetchWithAuth } from '../utils/fetchWithAuth';

// ── Constants ─────────────────────────────────────────────────────────────────

const DESTINATION_PRESETS = [
  { label: 'Downloads', value: '{DOWNLOADS}', icon: '📥' },
  { label: 'Desktop', value: '{DESKTOP}', icon: '🖥️' },
  { label: 'Documents', value: '{DOCUMENTS}', icon: '📄' },
  { label: 'Home', value: '{HOME}', icon: '🏠' },
  { label: 'Custom Path', value: '', icon: '📁' },
];

const STATUS_CONFIG = {
  pending:               { color: 'default',  label: 'Pending',             icon: '⏳' },
  in_progress:           { color: 'primary',  label: 'In Progress',         icon: '🔄' },
  completed:             { color: 'success',  label: 'Completed',           icon: '✅' },
  completed_with_errors: { color: 'warning',  label: 'Completed with Errors', icon: '⚠️' },
  failed:                { color: 'error',    label: 'Failed',              icon: '❌' },
  cancelled:             { color: 'default',  label: 'Cancelled',           icon: '🚫' },
};

// ── Utilities ─────────────────────────────────────────────────────────────────

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function formatDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  const now = new Date();
  const diff = now - d;
  if (diff < 60000) return 'Just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000 && d.getDate() === now.getDate()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' +
         d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Safely extract a displayable error string from API response */
function extractError(data, fallback = 'Something went wrong') {
  if (!data) return fallback;
  if (data.error) {
    if (typeof data.error === 'string') return data.error;
    if (data.error.message) return data.error.message;
    return JSON.stringify(data.error);
  }
  if (Array.isArray(data.errors) && data.errors.length) {
    return data.errors.map(e => e.msg || e.message || JSON.stringify(e)).join('; ');
  }
  return fallback;
}

// ── Main Component ────────────────────────────────────────────────────────────

export default function FileDistributionPage() {
  // ── State ─────────────────────────────────────────────────────────────────
  const [distributions, setDistributions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [pagination, setPagination] = useState({ page: 1, total: 0, pages: 0 });
  const [stats, setStats] = useState(null);

  // Snackbar notifications (auto-dismiss)
  const [snack, setSnack] = useState({ open: false, message: '', severity: 'info' });
  const showSnack = (message, severity = 'success') => setSnack({ open: true, message, severity });

  // Create dialog
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [targetType, setTargetType] = useState('all');
  const [selectedLabs, setSelectedLabs] = useState([]);
  const [selectedDeviceIds, setSelectedDeviceIds] = useState([]);
  const [destinationPath, setDestinationPath] = useState('{DOWNLOADS}');
  const [customDestination, setCustomDestination] = useState('');
  const [overwriteExisting, setOverwriteExisting] = useState(true);
  const [dragOver, setDragOver] = useState(false);

  // Lab & device lists
  const [labs, setLabs] = useState([]);
  const [devices, setDevices] = useState([]);

  // Detail dialog
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailDist, setDetailDist] = useState(null);
  const [deviceStatuses, setDeviceStatuses] = useState([]);
  const [detailLoading, setDetailLoading] = useState(false);

  const fileInputRef = useRef(null);
  const pollInterval = useRef(null);

  // Derived
  const onlineDeviceCount = devices.filter(d => d.isOnline).length;
  const totalDeviceCount = devices.length;

  // ── Data Fetching ─────────────────────────────────────────────────────────

  const fetchDistributions = useCallback(async (page = 1) => {
    try {
      setLoading(true);
      const res = await fetchWithAuth(`/api/distributions?page=${page}&limit=20`);
      const data = await res.json();
      if (data.success) {
        setDistributions(data.data || []);
        setPagination(data.pagination || { page: 1, total: 0, pages: 0 });
      }
    } catch (err) {
      showSnack('Failed to load distributions', 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchStats = useCallback(async () => {
    try {
      const res = await fetchWithAuth('/api/distributions/stats/summary');
      const data = await res.json();
      if (data.success) setStats(data.data);
    } catch (_) {}
  }, []);

  const fetchLabsAndDevices = useCallback(async () => {
    try {
      const [labRes, devRes] = await Promise.all([
        fetchWithAuth('/api/labs').then(r => r.json()).catch(() => ({ data: [] })),
        fetchWithAuth('/api/devices?limit=500').then(r => r.json()).catch(() => ({ data: [] })),
      ]);
      setLabs(labRes.data || labRes.labs || []);
      setDevices(devRes.data || devRes.devices || []);
    } catch (_) {}
  }, []);

  useEffect(() => {
    fetchDistributions();
    fetchStats();
    fetchLabsAndDevices();
  }, [fetchDistributions, fetchStats, fetchLabsAndDevices]);

  // Auto-refresh active distributions
  useEffect(() => {
    const hasActive = distributions.some(d => d.status === 'in_progress' || d.status === 'pending');
    if (hasActive) {
      pollInterval.current = setInterval(() => {
        fetchDistributions(pagination.page);
        fetchStats();
      }, 8000);
    }
    return () => { if (pollInterval.current) clearInterval(pollInterval.current); };
  }, [distributions, fetchDistributions, fetchStats, pagination.page]);

  // ── Actions ───────────────────────────────────────────────────────────────

  const handleCreate = async () => {
    if (!selectedFile) {
      showSnack('Please select a file to distribute', 'warning');
      return;
    }
    if (!title.trim()) {
      showSnack('Please enter a title for this distribution', 'warning');
      return;
    }
    setCreating(true);
    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('title', title.trim());
      if (description.trim()) formData.append('description', description.trim());
      formData.append('targetType', targetType);

      if (targetType === 'labs' && selectedLabs.length > 0) {
        formData.append('labIds', JSON.stringify(selectedLabs));
      } else if (targetType === 'devices' && selectedDeviceIds.length > 0) {
        formData.append('deviceIds', JSON.stringify(selectedDeviceIds));
      }

      const dest = destinationPath === '' ? customDestination : destinationPath;
      formData.append('destinationPath', dest || '{DOWNLOADS}');
      formData.append('overwriteExisting', String(overwriteExisting));
      formData.append('schedulingType', 'immediate');

      const res = await fetchWithAuth('/api/distributions', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (data.success) {
        showSnack(`"${title}" is being distributed to devices`);
        setCreateOpen(false);
        resetForm();
        fetchDistributions();
        fetchStats();
      } else {
        showSnack(extractError(data, 'Failed to create distribution'), 'error');
      }
    } catch (err) {
      showSnack(err.message || 'Failed to create distribution', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleExecute = async (id) => {
    try {
      const res = await fetchWithAuth(`/api/distributions/${id}/execute`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showSnack(data.message || 'Distribution started');
        fetchDistributions();
      } else {
        showSnack(extractError(data, 'Failed to execute'), 'error');
      }
    } catch (_) { showSnack('Failed to execute distribution', 'error'); }
  };

  const handleCancel = async (id) => {
    try {
      const res = await fetchWithAuth(`/api/distributions/${id}/cancel`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showSnack('Distribution cancelled');
        fetchDistributions();
      } else {
        showSnack(extractError(data, 'Failed to cancel'), 'error');
      }
    } catch (_) { showSnack('Failed to cancel', 'error'); }
  };

  const handleRetry = async (id) => {
    try {
      const res = await fetchWithAuth(`/api/distributions/${id}/retry`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showSnack(data.message || 'Retrying failed devices');
        fetchDistributions();
      } else {
        showSnack(extractError(data, 'Failed to retry'), 'error');
      }
    } catch (_) { showSnack('Failed to retry', 'error'); }
  };

  const handleResend = async (id) => {
    try {
      const res = await fetchWithAuth(`/api/distributions/${id}/resend`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showSnack(data.message || 'Resending to pending devices');
        fetchDistributions();
        fetchStats();
      } else {
        showSnack(extractError(data, 'Failed to resend'), 'error');
      }
    } catch (_) { showSnack('Failed to resend', 'error'); }
  };

  const handleResetStale = async (id) => {
    try {
      const res = await fetchWithAuth(`/api/distributions/${id}/reset-stale`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showSnack(data.message || 'Reset stuck devices');
        fetchDistributions();
        fetchStats();
      } else {
        showSnack(extractError(data, 'Failed to reset'), 'error');
      }
    } catch (_) { showSnack('Failed to reset stuck devices', 'error'); }
  };

  const handleDelete = async (id) => {
    try {
      const res = await fetchWithAuth(`/api/distributions/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        showSnack('Distribution deleted');
        fetchDistributions();
        fetchStats();
      } else {
        showSnack(extractError(data, 'Failed to delete'), 'error');
      }
    } catch (_) { showSnack('Failed to delete', 'error'); }
  };

  const handleViewDetail = async (dist) => {
    setDetailDist(dist);
    setDetailOpen(true);
    setDetailLoading(true);
    try {
      const res = await fetchWithAuth(`/api/distributions/${dist._id}/devices`);
      const data = await res.json();
      if (data.success) {
        setDeviceStatuses(data.data?.deviceStatuses || []);
      }
    } catch (_) {}
    setDetailLoading(false);
  };

  const resetForm = () => {
    setSelectedFile(null);
    setTitle('');
    setDescription('');
    setTargetType('all');
    setSelectedLabs([]);
    setSelectedDeviceIds([]);
    setDestinationPath('{DOWNLOADS}');
    setCustomDestination('');
    setOverwriteExisting(true);
    setDragOver(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // ── Drag & Drop ───────────────────────────────────────────────────────────

  const handleDragOver = (e) => { e.preventDefault(); e.stopPropagation(); setDragOver(true); };
  const handleDragLeave = (e) => { e.preventDefault(); e.stopPropagation(); setDragOver(false); };
  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const files = e.dataTransfer.files;
    if (files.length > 0) {
      setSelectedFile(files[0]);
      if (!title.trim()) setTitle(files[0].name.replace(/\.[^/.]+$/, ''));
    }
  };

  // Compute target device info for the create dialog
  const getTargetInfo = () => {
    if (targetType === 'all') {
      return { total: totalDeviceCount, online: onlineDeviceCount };
    }
    if (targetType === 'labs') {
      const labDevices = devices.filter(d => selectedLabs.includes(d.lab));
      return { total: labDevices.length, online: labDevices.filter(d => d.isOnline).length };
    }
    if (targetType === 'devices') {
      const selected = devices.filter(d => selectedDeviceIds.includes(d._id || d.deviceId));
      return { total: selected.length, online: selected.filter(d => d.isOnline).length };
    }
    return { total: 0, online: 0 };
  };

  const targetInfo = getTargetInfo();

  // Get unique lab names from devices
  const uniqueLabs = [...new Set(devices.map(d => d.lab).filter(Boolean))].sort();

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <Box sx={{ p: { xs: 2, md: 3 }, maxWidth: 1200, mx: 'auto' }}>
      {/* ── Header ── */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h5" fontWeight={700} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <DescriptionIcon color="primary" /> File Distribution
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            Share files with student devices securely &middot;{' '}
            <Box component="span" sx={{ color: onlineDeviceCount > 0 ? 'success.main' : 'text.disabled', fontWeight: 500 }}>
              {onlineDeviceCount} device{onlineDeviceCount !== 1 ? 's' : ''} online
            </Box>
            {' '} of {totalDeviceCount} total
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Tooltip title="Refresh">
            <IconButton onClick={() => { fetchDistributions(); fetchStats(); fetchLabsAndDevices(); }}>
              <RefreshIcon />
            </IconButton>
          </Tooltip>
          <Button
            variant="contained"
            startIcon={<CloudUploadIcon />}
            onClick={() => { setCreateOpen(true); fetchLabsAndDevices(); }}
            size="medium"
          >
            Distribute File
          </Button>
        </Box>
      </Box>

      {/* ── Stats Cards ── */}
      {stats && Object.keys(stats.byStatus || {}).length > 0 && (
        <Grid container spacing={1.5} sx={{ mb: 3 }}>
          {Object.entries(stats.byStatus || {}).map(([status, info]) => {
            const cfg = STATUS_CONFIG[status] || { color: 'default', label: status, icon: '📦' };
            return (
              <Grid size={{ xs: 6, sm: 4, md: 2 }} key={status}>
                <Card variant="outlined" sx={{ borderColor: info.count > 0 ? `${cfg.color}.main` : 'divider' }}>
                  <CardContent sx={{ py: 1.5, px: 2, '&:last-child': { pb: 1.5 } }}>
                    <Typography variant="caption" color="text.secondary" sx={{ textTransform: 'uppercase', fontSize: '0.65rem' }}>
                      {cfg.icon} {cfg.label}
                    </Typography>
                    <Typography variant="h6" fontWeight={600}>{info.count}</Typography>
                    <Typography variant="caption" color="text.secondary">{formatBytes(info.totalSize)}</Typography>
                  </CardContent>
                </Card>
              </Grid>
            );
          })}
        </Grid>
      )}

      {/* ── Distributions Table ── */}
      <TableContainer component={Paper} variant="outlined" sx={{ borderRadius: 2 }}>
        {loading && <LinearProgress />}
        <Table size="small">
          <TableHead>
            <TableRow sx={{ '& th': { fontWeight: 600, fontSize: '0.8rem', color: 'text.secondary', py: 1.5 } }}>
              <TableCell>Title</TableCell>
              <TableCell>File</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Progress</TableCell>
              <TableCell>Created</TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {distributions.length === 0 && !loading && (
              <TableRow>
                <TableCell colSpan={6} align="center" sx={{ py: 6 }}>
                  <CloudUploadIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }} />
                  <Typography variant="body1" color="text.secondary" fontWeight={500}>
                    No distributions yet
                  </Typography>
                  <Typography variant="body2" color="text.disabled" sx={{ mb: 2 }}>
                    Click &quot;Distribute File&quot; to send files to student devices
                  </Typography>
                  <Button variant="outlined" startIcon={<CloudUploadIcon />} onClick={() => setCreateOpen(true)}>
                    Create First Distribution
                  </Button>
                </TableCell>
              </TableRow>
            )}
            {distributions.map((dist) => {
              const progress = dist.progress || {};
              const pct = progress.total > 0 ? Math.round(((progress.completed || 0) / progress.total) * 100) : 0;
              const inProgressCount = Math.max(0, (progress.total || 0) - (progress.completed || 0) - (progress.failed || 0) - (progress.pending || 0));
              const cfg = STATUS_CONFIG[dist.status] || { color: 'default', label: dist.status, icon: '📦' };
              return (
                <TableRow
                  key={dist._id}
                  hover
                  sx={{ cursor: 'pointer', '&:last-child td': { borderBottom: 0 } }}
                  onClick={() => handleViewDetail(dist)}
                >
                  <TableCell>
                    <Typography variant="body2" fontWeight={500} noWrap sx={{ maxWidth: 200 }}>{dist.title}</Typography>
                    {dist.description && (
                      <Typography variant="caption" color="text.secondary" noWrap sx={{ maxWidth: 200, display: 'block' }}>
                        {dist.description}
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell>
                    <Typography variant="body2" noWrap sx={{ maxWidth: 150 }}>{dist.file?.originalName || '—'}</Typography>
                    <Typography variant="caption" color="text.secondary">{formatBytes(dist.file?.sizeBytes)}</Typography>
                  </TableCell>
                  <TableCell>
                    <Chip
                      label={cfg.label}
                      color={cfg.color}
                      size="small"
                      variant={dist.status === 'in_progress' ? 'filled' : 'outlined'}
                      sx={{ fontWeight: 500, fontSize: '0.7rem' }}
                    />
                    {['in_progress', 'pending'].includes(dist.status) && inProgressCount > 0 && (progress.completed || 0) === 0 && (
                      <Typography variant="caption" display="block" color="text.secondary" sx={{ mt: 0.25, fontSize: '0.65rem' }}>
                        {inProgressCount} device{inProgressCount !== 1 ? 's' : ''} stuck
                      </Typography>
                    )}
                    {['in_progress', 'pending'].includes(dist.status) && (progress.pending || 0) > 0 && inProgressCount === 0 && (
                      <Typography variant="caption" display="block" color="text.secondary" sx={{ mt: 0.25, fontSize: '0.65rem' }}>
                        {progress.pending} offline
                      </Typography>
                    )}
                  </TableCell>
                  <TableCell sx={{ minWidth: 160 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <LinearProgress
                        variant="determinate"
                        value={pct}
                        sx={{ flex: 1, height: 6, borderRadius: 3 }}
                        color={progress.failed > 0 ? 'warning' : 'primary'}
                      />
                      <Typography variant="caption" fontWeight={500} sx={{ minWidth: 42, textAlign: 'right' }}>
                        {pct}%
                      </Typography>
                    </Box>
                    <Typography variant="caption" color="text.secondary">
                      {progress.completed || 0} done
                      {inProgressCount > 0 && (
                        <Box component="span" sx={{ color: 'info.main' }}> · {inProgressCount} in progress</Box>
                      )}
                      {progress.failed > 0 && (
                        <Box component="span" sx={{ color: 'error.main' }}> · {progress.failed} failed</Box>
                      )}{progress.pending > 0 && (
                        <Box component="span"> · {progress.pending} waiting</Box>
                      )} / {progress.total || 0} total
                    </Typography>
                  </TableCell>
                  <TableCell>
                    <Typography variant="caption" color="text.secondary">{formatDate(dist.createdAt)}</Typography>
                  </TableCell>
                  <TableCell align="right" onClick={(e) => e.stopPropagation()}>
                    <Box sx={{ display: 'flex', gap: 0.25, justifyContent: 'flex-end' }}>
                      {dist.status === 'pending' && (
                        <Tooltip title="Send to devices now">
                          <IconButton size="small" color="primary" onClick={() => handleExecute(dist._id)}>
                            <PlayArrowIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                      {['in_progress', 'pending'].includes(dist.status) && ((progress.pending || 0) > 0 || inProgressCount > 0) && (
                        <Tooltip title={inProgressCount > 0 ? `Reset ${inProgressCount} stuck + resend` : `Resend to ${progress.pending} pending`}>
                          <IconButton size="small" color="info" onClick={() => handleResend(dist._id)}>
                            <SendIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                      {(dist.status === 'in_progress' || dist.status === 'pending') && (
                        <Tooltip title="Cancel distribution">
                          <IconButton size="small" color="warning" onClick={() => handleCancel(dist._id)}>
                            <CancelIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                      {(dist.status === 'failed' || dist.status === 'completed_with_errors') && (
                        <Tooltip title="Retry failed devices">
                          <IconButton size="small" color="info" onClick={() => handleRetry(dist._id)}>
                            <ReplayIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                      {['completed', 'cancelled', 'failed', 'completed_with_errors'].includes(dist.status) && (
                        <Tooltip title="Delete distribution">
                          <IconButton size="small" color="error" onClick={() => handleDelete(dist._id)}>
                            <DeleteIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      )}
                    </Box>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </TableContainer>

      {/* ── Pagination ── */}
      {pagination.pages > 1 && (
        <Box sx={{ display: 'flex', justifyContent: 'center', gap: 1, mt: 2 }}>
          <Button size="small" disabled={pagination.page <= 1} onClick={() => fetchDistributions(pagination.page - 1)}>Previous</Button>
          <Typography variant="body2" sx={{ lineHeight: '32px', color: 'text.secondary' }}>
            Page {pagination.page} of {pagination.pages}
          </Typography>
          <Button size="small" disabled={pagination.page >= pagination.pages} onClick={() => fetchDistributions(pagination.page + 1)}>Next</Button>
        </Box>
      )}

      {/* ═══════════════════════════════════════════════════════════════════════
           CREATE DISTRIBUTION DIALOG
         ═══════════════════════════════════════════════════════════════════════ */}
      <Dialog
        open={createOpen}
        onClose={() => { if (!creating) { setCreateOpen(false); resetForm(); } }}
        maxWidth="sm"
        fullWidth
        disableRestoreFocus
        PaperProps={{ sx: { borderRadius: 3 } }}
      >
        <DialogTitle component="div" sx={{ pb: 1 }}>
          <Typography variant="h6" component="span" fontWeight={600}>Distribute File</Typography>
          <Typography variant="body2" color="text.secondary">
            Upload a file and send it to student devices
          </Typography>
        </DialogTitle>
        <DialogContent dividers sx={{ px: 3 }}>
          <Stack spacing={2.5} sx={{ mt: 1 }}>

            {/* ── File Drop Zone ── */}
            <Box
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              sx={{
                border: '2px dashed',
                borderColor: dragOver ? 'primary.main' : selectedFile ? 'success.main' : 'divider',
                borderRadius: 2.5,
                p: 3,
                textAlign: 'center',
                cursor: 'pointer',
                bgcolor: dragOver ? 'primary.50' : selectedFile ? 'success.50' : 'transparent',
                transition: 'all 0.2s ease',
                '&:hover': { borderColor: 'primary.main', bgcolor: 'action.hover' }
              }}
              onClick={() => fileInputRef.current?.click()}
            >
              <input
                type="file"
                ref={fileInputRef}
                hidden
                onChange={(e) => {
                  const file = e.target.files[0];
                  if (file) {
                    setSelectedFile(file);
                    if (!title.trim()) setTitle(file.name.replace(/\.[^/.]+$/, ''));
                  }
                }}
              />
              {selectedFile ? (
                <Box>
                  <CheckCircleIcon color="success" sx={{ fontSize: 36, mb: 0.5 }} />
                  <Typography variant="body1" fontWeight={500}>{selectedFile.name}</Typography>
                  <Typography variant="caption" color="text.secondary">{formatBytes(selectedFile.size)}</Typography>
                  <Typography variant="caption" display="block" color="primary" sx={{ mt: 0.5, cursor: 'pointer' }}>
                    Click to change file
                  </Typography>
                </Box>
              ) : (
                <Box>
                  <CloudUploadIcon sx={{ fontSize: 40, color: dragOver ? 'primary.main' : 'text.disabled' }} />
                  <Typography variant="body1" color={dragOver ? 'primary.main' : 'text.secondary'} fontWeight={500}>
                    {dragOver ? 'Drop file here' : 'Drag & drop or click to select'}
                  </Typography>
                  <Typography variant="caption" color="text.disabled">
                    Max 500 MB · Executable files (.exe, .bat, .ps1) are blocked
                  </Typography>
                </Box>
              )}
            </Box>

            {/* ── Title & Description ── */}
            <TextField
              label="Title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              fullWidth
              size="small"
              placeholder="e.g., Lab Assignment Week 5"
            />
            <TextField
              label="Description (optional)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              fullWidth
              size="small"
              multiline
              rows={2}
              placeholder="Brief description of the file..."
            />

            {/* ── Target Selection ── */}
            <Box>
              <Typography variant="subtitle2" gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <DevicesIcon fontSize="small" /> Send To
              </Typography>
              <FormControl fullWidth size="small">
                <Select value={targetType} onChange={(e) => { setTargetType(e.target.value); setSelectedLabs([]); setSelectedDeviceIds([]); }}>
                  <MenuItem value="all">All Online Devices ({onlineDeviceCount} of {totalDeviceCount})</MenuItem>
                  <MenuItem value="labs">Specific Labs</MenuItem>
                  <MenuItem value="devices">Specific Devices</MenuItem>
                </Select>
              </FormControl>

              {targetType === 'labs' && uniqueLabs.length > 0 && (
                <FormControl fullWidth size="small" sx={{ mt: 1.5 }}>
                  <InputLabel>Select Labs</InputLabel>
                  <Select
                    multiple
                    value={selectedLabs}
                    label="Select Labs"
                    onChange={(e) => setSelectedLabs(typeof e.target.value === 'string' ? e.target.value.split(',') : e.target.value)}
                    input={<OutlinedInput label="Select Labs" />}
                    renderValue={(sel) => sel.join(', ')}
                  >
                    {uniqueLabs.map((labName) => {
                      const labDevices = devices.filter(d => d.lab === labName);
                      const labOnlineCount = labDevices.filter(d => d.isOnline).length;
                      return (
                        <MenuItem key={labName} value={labName}>
                          <Checkbox checked={selectedLabs.indexOf(labName) > -1} size="small" />
                          <ListItemText
                            primary={labName}
                            secondary={`${labDevices.length} devices (${labOnlineCount} online)`}
                          />
                        </MenuItem>
                      );
                    })}
                  </Select>
                </FormControl>
              )}
              {targetType === 'labs' && uniqueLabs.length === 0 && (
                <Alert severity="info" sx={{ mt: 1 }}>No labs found. Make sure devices have lab assignments.</Alert>
              )}

              {targetType === 'devices' && (
                <Autocomplete
                  multiple
                  size="small"
                  sx={{ mt: 1.5 }}
                  options={devices}
                  getOptionLabel={(d) => d.name || d.deviceId || d._id || ''}
                  value={devices.filter(d => selectedDeviceIds.includes(d._id))}
                  onChange={(_, newVal) => setSelectedDeviceIds(newVal.map(d => d._id))}
                  isOptionEqualToValue={(option, value) => option._id === value._id}
                  renderOption={(props, option) => {
                    const { key, ...rest } = props;
                    return (
                      <li key={option._id} {...rest}>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, width: '100%' }}>
                          {option.isOnline ? <WifiIcon fontSize="small" color="success" /> : <WifiOffIcon fontSize="small" color="disabled" />}
                          <Box>
                            <Typography variant="body2">{option.name || option.deviceId}</Typography>
                            <Typography variant="caption" color="text.secondary">{option.lab || 'No lab'}</Typography>
                          </Box>
                        </Box>
                      </li>
                    );
                  }}
                  renderInput={(params) => <TextField {...params} label="Search and select devices" placeholder="Type to search..." />}
                  disableCloseOnSelect
                  limitTags={3}
                />
              )}

              {/* Target summary */}
              <Box sx={{ mt: 1.5, p: 1.5, bgcolor: 'action.hover', borderRadius: 1.5, display: 'flex', alignItems: 'center', gap: 1 }}>
                {targetInfo.online > 0 ? (
                  <WifiIcon fontSize="small" color="success" />
                ) : (
                  <WifiOffIcon fontSize="small" color="disabled" />
                )}
                <Typography variant="body2" color={targetInfo.online > 0 ? 'text.primary' : 'text.secondary'}>
                  <b>{targetInfo.online}</b> of <b>{targetInfo.total}</b> target device{targetInfo.total !== 1 ? 's' : ''} online
                  {targetInfo.online > 0 && (
                    <Box component="span" sx={{ color: 'success.main' }}>
                      {' '}— file will be sent to online devices only
                    </Box>
                  )}
                  {targetInfo.online === 0 && targetInfo.total > 0 && (
                    <Box component="span" sx={{ color: 'warning.main' }}>
                      {' '}— no devices are online to receive the file
                    </Box>
                  )}
                </Typography>
              </Box>
            </Box>

            {/* ── Destination Path ── */}
            <Box>
              <Typography variant="subtitle2" gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <FolderIcon fontSize="small" /> Save To (on student device)
              </Typography>
              <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', mb: 1 }}>
                {DESTINATION_PRESETS.map((p) => (
                  <Chip
                    key={p.value || 'custom'}
                    label={`${p.icon} ${p.label}`}
                    size="small"
                    variant={destinationPath === p.value ? 'filled' : 'outlined'}
                    color={destinationPath === p.value ? 'primary' : 'default'}
                    onClick={() => setDestinationPath(p.value)}
                    sx={{ fontWeight: destinationPath === p.value ? 600 : 400 }}
                  />
                ))}
              </Box>
              {destinationPath === '' && (
                <TextField
                  label="Custom path"
                  value={customDestination}
                  onChange={(e) => setCustomDestination(e.target.value)}
                  fullWidth
                  size="small"
                  placeholder="e.g., C:\SharedFiles or /tmp/lab-files"
                  helperText="Use {DOWNLOADS}, {DESKTOP}, {DOCUMENTS} placeholders or an absolute path"
                />
              )}
            </Box>

            <FormControlLabel
              control={<Switch checked={overwriteExisting} onChange={(e) => setOverwriteExisting(e.target.checked)} size="small" />}
              label={<Typography variant="body2">Overwrite if file already exists</Typography>}
            />
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}>
          <Button onClick={() => { setCreateOpen(false); resetForm(); }} disabled={creating}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={handleCreate}
            disabled={creating || !selectedFile || !title.trim() || targetInfo.online === 0}
            startIcon={creating ? <CircularProgress size={16} color="inherit" /> : <CloudUploadIcon />}
          >
            {creating ? 'Distributing...' : `Distribute to ${targetInfo.online} Online Device${targetInfo.online !== 1 ? 's' : ''}`}
          </Button>
        </DialogActions>
      </Dialog>

      {/* ═══════════════════════════════════════════════════════════════════════
           DETAIL / DEVICE STATUS DIALOG
         ═══════════════════════════════════════════════════════════════════════ */}
      <Dialog
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        maxWidth="md"
        fullWidth
        disableRestoreFocus
        PaperProps={{ sx: { borderRadius: 3 } }}
      >
        {detailDist && (
          <>
            <DialogTitle component="div" sx={{ pb: 1 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                <Typography variant="h6" component="span" fontWeight={600} sx={{ flex: 1 }}>{detailDist.title}</Typography>
                <Chip
                  label={(STATUS_CONFIG[detailDist.status] || {}).label || detailDist.status}
                  color={(STATUS_CONFIG[detailDist.status] || {}).color || 'default'}
                  size="small"
                  sx={{ fontWeight: 500 }}
                />
              </Box>
              {detailDist.description && (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{detailDist.description}</Typography>
              )}
            </DialogTitle>
            <DialogContent dividers>
              {/* Summary cards */}
              {(() => {
                const dp = detailDist.progress || {};
                const detailInProgress = Math.max(0, (dp.total || 0) - (dp.completed || 0) - (dp.failed || 0) - (dp.pending || 0));
                return (
                  <>
                    <Grid container spacing={2} sx={{ mb: 2.5 }}>
                      <Grid size={{ xs: 6, sm: 3 }}>
                        <Box sx={{ textAlign: 'center', p: 1.5, bgcolor: 'action.hover', borderRadius: 2 }}>
                          <Typography variant="caption" color="text.secondary">File</Typography>
                          <Typography variant="body2" fontWeight={500} noWrap>{detailDist.file?.originalName}</Typography>
                          <Typography variant="caption" color="text.secondary">{formatBytes(detailDist.file?.sizeBytes)}</Typography>
                        </Box>
                      </Grid>
                      <Grid size={{ xs: 6, sm: 3 }}>
                        <Box sx={{ textAlign: 'center', p: 1.5, bgcolor: 'success.50', borderRadius: 2 }}>
                          <Typography variant="caption" color="text.secondary">Completed</Typography>
                          <Typography variant="h6" component="span" fontWeight={700} color="success.main">{dp.completed || 0}</Typography>
                        </Box>
                      </Grid>
                      <Grid size={{ xs: 6, sm: 3 }}>
                        <Box sx={{ textAlign: 'center', p: 1.5, bgcolor: 'error.50', borderRadius: 2 }}>
                          <Typography variant="caption" color="text.secondary">Failed</Typography>
                          <Typography variant="h6" component="span" fontWeight={700} color="error.main">{dp.failed || 0}</Typography>
                        </Box>
                      </Grid>
                      <Grid size={{ xs: 6, sm: 3 }}>
                        <Box sx={{ textAlign: 'center', p: 1.5, bgcolor: 'action.hover', borderRadius: 2 }}>
                          <Typography variant="caption" color="text.secondary">Pending</Typography>
                          <Typography variant="h6" component="span" fontWeight={700}>{dp.pending || 0}</Typography>
                        </Box>
                      </Grid>
                    </Grid>

                    {/* Alert for stuck in_progress devices */}
                    {detailInProgress > 0 && ['in_progress', 'pending'].includes(detailDist.status) && (
                      <Alert severity="warning" sx={{ mb: 2 }} action={
                        <Button color="inherit" size="small" onClick={() => { handleResetStale(detailDist._id); setDetailOpen(false); }}>
                          Reset &amp; Resend
                        </Button>
                      }>
                        <strong>{detailInProgress}</strong> device{detailInProgress !== 1 ? 's are' : ' is'} stuck in &quot;in progress&quot; from a prior attempt.
                        Click &quot;Reset &amp; Resend&quot; to recover them.
                      </Alert>
                    )}

                    {/* Info alert for pending devices */}
                    {(dp.pending || 0) > 0 && detailInProgress === 0 && detailDist.status !== 'cancelled' && (
                      <Alert severity="info" sx={{ mb: 2 }}>
                        <strong>{dp.pending}</strong> device{dp.pending !== 1 ? 's are' : ' is'} still waiting
                        — {detailDist.status === 'pending'
                          ? 'click "Execute Now" to send to online devices.'
                          : 'these devices were offline when the distribution was sent. Click "Resend" to try again.'}
                      </Alert>
                    )}
                  </>
                );
              })()}

              {/* Progress bar */}
              {detailDist.progress?.total > 0 && (
                <Box sx={{ mb: 2.5 }}>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                    <Typography variant="caption" color="text.secondary">Overall Progress</Typography>
                    <Typography variant="caption" fontWeight={500}>
                      {Math.round(((detailDist.progress?.completed || 0) / detailDist.progress.total) * 100)}%
                    </Typography>
                  </Box>
                  <LinearProgress
                    variant="determinate"
                    value={Math.round(((detailDist.progress?.completed || 0) / detailDist.progress.total) * 100)}
                    sx={{ height: 8, borderRadius: 4 }}
                    color={detailDist.progress?.failed > 0 ? 'warning' : 'primary'}
                  />
                </Box>
              )}

              <Typography variant="subtitle2" gutterBottom sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <DevicesIcon fontSize="small" /> Device Status ({deviceStatuses.length})
              </Typography>

              {detailLoading ? (
                <Box sx={{ textAlign: 'center', py: 4 }}><CircularProgress size={28} /></Box>
              ) : deviceStatuses.length === 0 ? (
                <Box sx={{ textAlign: 'center', py: 4 }}>
                  <Typography variant="body2" color="text.secondary">No device data available yet</Typography>
                </Box>
              ) : (
                <TableContainer sx={{ maxHeight: 400, borderRadius: 1.5, border: '1px solid', borderColor: 'divider' }}>
                  <Table size="small" stickyHeader>
                    <TableHead>
                      <TableRow sx={{ '& th': { fontWeight: 600, fontSize: '0.75rem', bgcolor: 'background.default' } }}>
                        <TableCell>Device</TableCell>
                        <TableCell>Status</TableCell>
                        <TableCell>Started</TableCell>
                        <TableCell>Completed</TableCell>
                        <TableCell>Error</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {deviceStatuses.map((ds, i) => {
                        // Try to find device name from our devices list
                        const deviceInfo = devices.find(d =>
                          d._id === (ds.deviceId?._id || ds.deviceId) ||
                          d.deviceId === (ds.deviceId?.deviceId || ds.deviceId)
                        );
                        const deviceName = ds.deviceId?.name || deviceInfo?.name || ds.deviceId?.deviceId || (typeof ds.deviceId === 'string' ? ds.deviceId : ds.deviceId?._id || '—');
                        const deviceLab = ds.deviceId?.lab || deviceInfo?.lab || '';

                        return (
                          <TableRow key={i} sx={{ '&:last-child td': { borderBottom: 0 } }}>
                            <TableCell>
                              <Typography variant="body2" fontWeight={500}>{deviceName}</Typography>
                              {deviceLab && <Typography variant="caption" color="text.secondary">{deviceLab}</Typography>}
                            </TableCell>
                            <TableCell>
                              <Chip
                                label={ds.status || 'pending'}
                                color={
                                  ds.status === 'completed' ? 'success' :
                                  ds.status === 'failed' ? 'error' :
                                  ds.status === 'in_progress' ? 'primary' :
                                  'default'
                                }
                                size="small"
                                variant="outlined"
                                sx={{ fontSize: '0.7rem' }}
                              />
                            </TableCell>
                            <TableCell><Typography variant="caption">{formatDate(ds.startedAt)}</Typography></TableCell>
                            <TableCell><Typography variant="caption">{formatDate(ds.completedAt)}</Typography></TableCell>
                            <TableCell>
                              {ds.error && (
                                <Tooltip title={ds.error}>
                                  <Typography variant="caption" color="error" noWrap sx={{ maxWidth: 200, display: 'block' }}>
                                    {ds.error}
                                  </Typography>
                                </Tooltip>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </TableContainer>
              )}

              {/* Timestamps */}
              <Box sx={{ mt: 2, display: 'flex', gap: 3 }}>
                <Typography variant="caption" color="text.secondary">
                  Created: {formatDate(detailDist.createdAt)}
                </Typography>
                {detailDist.startedAt && (
                  <Typography variant="caption" color="text.secondary">
                    Started: {formatDate(detailDist.startedAt)}
                  </Typography>
                )}
                {detailDist.completedAt && (
                  <Typography variant="caption" color="text.secondary">
                    Completed: {formatDate(detailDist.completedAt)}
                  </Typography>
                )}
              </Box>
            </DialogContent>
            <DialogActions sx={{ px: 3, py: 1.5 }}>
              {(detailDist.status === 'failed' || detailDist.status === 'completed_with_errors') && (
                <Button
                  variant="outlined"
                  color="info"
                  startIcon={<ReplayIcon />}
                  onClick={() => { handleRetry(detailDist._id); setDetailOpen(false); }}
                  sx={{ mr: 'auto' }}
                >
                  Retry Failed
                </Button>
              )}
              {['in_progress', 'pending'].includes(detailDist.status) && (() => {
                const dp = detailDist.progress || {};
                const stuck = Math.max(0, (dp.total || 0) - (dp.completed || 0) - (dp.failed || 0) - (dp.pending || 0));
                return ((dp.pending || 0) > 0 || stuck > 0);
              })() && (
                <Button
                  variant="outlined"
                  color="info"
                  startIcon={<SendIcon />}
                  onClick={() => { handleResend(detailDist._id); setDetailOpen(false); }}
                  sx={{ mr: 'auto' }}
                >
                  Resend to Pending
                </Button>
              )}
              {detailDist.status === 'pending' && (() => {
                const dp = detailDist.progress || {};
                const stuck = Math.max(0, (dp.total || 0) - (dp.completed || 0) - (dp.failed || 0) - (dp.pending || 0));
                return stuck === 0;
              })() && (
                <Button
                  variant="outlined"
                  color="primary"
                  startIcon={<PlayArrowIcon />}
                  onClick={() => { handleExecute(detailDist._id); setDetailOpen(false); }}
                  sx={{ mr: 'auto' }}
                >
                  Execute Now
                </Button>
              )}
              <Button onClick={() => setDetailOpen(false)}>Close</Button>
            </DialogActions>
          </>
        )}
      </Dialog>

      {/* ═══ Snackbar Notifications (auto-dismiss) ═══ */}
      <Snackbar
        open={snack.open}
        autoHideDuration={5000}
        onClose={() => setSnack(s => ({ ...s, open: false }))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          severity={snack.severity}
          variant="filled"
          onClose={() => setSnack(s => ({ ...s, open: false }))}
          sx={{ width: '100%' }}
        >
          {snack.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}
