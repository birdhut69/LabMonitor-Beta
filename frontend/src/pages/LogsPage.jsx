import React, { useState, useEffect } from 'react';
import { 
  Box, 
  Typography, 
  Paper, 
  Table, 
  TableBody, 
  TableCell, 
  TableContainer, 
  TableHead, 
  TableRow, 
  Select, 
  MenuItem, 
  Button, 
  FormControl, 
  InputLabel, 
  Stack, 
  TextField, 
  Snackbar, 
  Alert, 
  IconButton,
  Chip,
  Skeleton,
  TablePagination,
  Tooltip,
  Card,
  CardContent,
  Grid,
  InputAdornment
} from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import DownloadIcon from '@mui/icons-material/Download';
import SearchIcon from '@mui/icons-material/Search';
import HistoryIcon from '@mui/icons-material/History';
import ComputerIcon from '@mui/icons-material/Computer';
import ErrorIcon from '@mui/icons-material/Error';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import WarningIcon from '@mui/icons-material/Warning';
import SchoolIcon from '@mui/icons-material/School';
import TerminalIcon from '@mui/icons-material/Terminal';
import GroupIcon from '@mui/icons-material/Group';
import { fetchWithAuth } from '../utils/fetchWithAuth';

function friendlyTimeAgo(dateString) {
  if (!dateString) return 'never';
  const now = Date.now();
  const then = new Date(dateString).getTime();
  const diff = Math.floor((now - then) / 1000);
  if (diff < 10) return 'just now';
  if (diff < 60) return `${diff} seconds ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)} minutes ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} hours ago`;
  return new Date(dateString).toLocaleString();
}

// Patch: Always treat devices as array for .map
function normalizeDevices(devices) {
  if (Array.isArray(devices)) return devices;
  if (devices && Array.isArray(devices.devices)) return devices.devices;
  return [];
}

const getTypeConfig = (type) => {
  const configs = {
    status: { color: 'info', icon: <CheckCircleIcon fontSize="small" /> },
    command: { color: 'primary', icon: <TerminalIcon fontSize="small" /> },
    error: { color: 'error', icon: <ErrorIcon fontSize="small" /> },
    exam_mode: { color: 'success', icon: <SchoolIcon fontSize="small" /> },
    bulk_command: { color: 'warning', icon: <GroupIcon fontSize="small" /> },
    warning: { color: 'warning', icon: <WarningIcon fontSize="small" /> }
  };
  return configs[type] || { color: 'default', icon: null };
};

function LogsPage() {
  const [logs, setLogs] = useState([]);
  const [devices, setDevices] = useState([]);
  const [pcFilter, setPcFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [search, setSearch] = useState('');
  const [snackbarOpen, setSnackbarOpen] = useState(false);
  const [snackbarMsg, setSnackbarMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);

  useEffect(() => {
    async function fetchDevices() {
      try {
        const res = await fetchWithAuth('/api/devices');
        const data = await res.json();
        setDevices(normalizeDevices(data));
      } catch (err) {
        console.error('Failed to fetch devices:', err);
      }
    }
    fetchDevices();
  }, []);

  useEffect(() => {
    async function fetchLogs() {
      setLoading(true);
      try {
        const params = [];
        if (pcFilter) params.push(`deviceId=${pcFilter}`);
        if (typeFilter) params.push(`type=${typeFilter}`);
        if (search) params.push(`search=${encodeURIComponent(search)}`);
        const url = `/api/logs${params.length ? '?' + params.join('&') : ''}`;
        const res = await fetchWithAuth(url);
        const data = await res.json();
        setLogs(Array.isArray(data) ? data : []);
      } catch (err) {
        console.error('Failed to fetch logs:', err);
        setLogs([]);
      } finally {
        setLoading(false);
      }
    }
    fetchLogs();
    
    // Auto-refresh logs every 10 seconds
    const interval = setInterval(fetchLogs, 10000);
    return () => clearInterval(interval);
  }, [pcFilter, typeFilter, search]);

  const handleExport = () => {
    const params = [];
    if (pcFilter) params.push(`deviceId=${pcFilter}`);
    if (typeFilter) params.push(`type=${typeFilter}`);
    if (search) params.push(`search=${encodeURIComponent(search)}`);
    const url = `/api/logs/export${params.length ? '?' + params.join('&') : ''}`;
    window.open(url, '_blank', 'noopener,noreferrer');
    setSnackbarMsg('Exporting filtered logs as CSV...');
    setSnackbarOpen(true);
  };

  const handleClearFilters = () => {
    setPcFilter('');
    setTypeFilter('');
    setSearch('');
    setPage(0);
  };

  // Calculate stats
  const errorCount = logs.filter(l => l.type === 'error').length;
  const commandCount = logs.filter(l => l.type === 'command' || l.type === 'bulk_command').length;
  const examModeCount = logs.filter(l => l.type === 'exam_mode').length;

  // Paginated logs
  const paginatedLogs = logs.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage);

  return (
    <Box sx={{ p: 3 }}>
      {/* Header */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3 }}>
        <Box>
          <Typography variant="h4" fontWeight={700} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <HistoryIcon fontSize="large" color="primary" />
            Activity Logs
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            View and filter all system activity logs
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button
            variant="outlined"
            startIcon={<DownloadIcon />}
            onClick={handleExport}
            disabled={logs.length === 0}
          >
            Export CSV
          </Button>
          <Tooltip title="Clear Filters">
            <IconButton 
              onClick={handleClearFilters}
              sx={{ bgcolor: 'primary.main', color: 'white', '&:hover': { bgcolor: 'primary.dark' } }}
            >
              <RefreshIcon />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>

      {/* Stats Cards */}
      <Grid container spacing={2} sx={{ mb: 3 }}>
        <Grid item xs={6} sm={3}>
          <Card sx={{ borderLeft: 4, borderColor: 'primary.main' }}>
            <CardContent sx={{ py: 1.5 }}>
              <Typography variant="caption" color="text.secondary">Total Logs</Typography>
              <Typography variant="h5" fontWeight={700}>{logs.length}</Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Card sx={{ borderLeft: 4, borderColor: 'error.main' }}>
            <CardContent sx={{ py: 1.5 }}>
              <Typography variant="caption" color="text.secondary">Errors</Typography>
              <Typography variant="h5" fontWeight={700} color="error.main">{errorCount}</Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Card sx={{ borderLeft: 4, borderColor: 'info.main' }}>
            <CardContent sx={{ py: 1.5 }}>
              <Typography variant="caption" color="text.secondary">Commands</Typography>
              <Typography variant="h5" fontWeight={700} color="info.main">{commandCount}</Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Card sx={{ borderLeft: 4, borderColor: 'success.main' }}>
            <CardContent sx={{ py: 1.5 }}>
              <Typography variant="caption" color="text.secondary">Exam Mode</Typography>
              <Typography variant="h5" fontWeight={700} color="success.main">{examModeCount}</Typography>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      {/* Filters */}
      <Paper sx={{ p: 2, mb: 3 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems="center">
          <FormControl sx={{ minWidth: 180 }} size="small">
            <InputLabel>Device</InputLabel>
            <Select value={pcFilter} label="Device" onChange={e => { setPcFilter(e.target.value); setPage(0); }}>
              <MenuItem value="">All Devices</MenuItem>
              {devices.map(d => (
                <MenuItem key={d._id} value={d._id}>{d.name || d.hostname} ({d.ip || d.ipAddress})</MenuItem>
              ))}
            </Select>
          </FormControl>
          <FormControl sx={{ minWidth: 150 }} size="small">
            <InputLabel>Type</InputLabel>
            <Select value={typeFilter} label="Type" onChange={e => { setTypeFilter(e.target.value); setPage(0); }}>
              <MenuItem value="">All Types</MenuItem>
              <MenuItem value="status">Status</MenuItem>
              <MenuItem value="command">Command</MenuItem>
              <MenuItem value="error">Error</MenuItem>
              <MenuItem value="exam_mode">Exam Mode</MenuItem>
              <MenuItem value="bulk_command">Bulk Command</MenuItem>
            </Select>
          </FormControl>
          <TextField 
            label="Search" 
            size="small" 
            value={search} 
            onChange={e => { setSearch(e.target.value); setPage(0); }}
            sx={{ flexGrow: 1, minWidth: 200 }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              )
            }}
            placeholder="Search in details..."
          />
        </Stack>
      </Paper>

      {/* Logs Table */}
      <Paper sx={{ overflow: 'hidden' }}>
        <TableContainer sx={{ maxHeight: 600 }}>
          <Table stickyHeader size="small">
            <TableHead>
              <TableRow>
                <TableCell sx={{ fontWeight: 600, bgcolor: 'background.paper' }}>Time</TableCell>
                <TableCell sx={{ fontWeight: 600, bgcolor: 'background.paper' }}>Device</TableCell>
                <TableCell sx={{ fontWeight: 600, bgcolor: 'background.paper' }}>Type</TableCell>
                <TableCell sx={{ fontWeight: 600, bgcolor: 'background.paper' }}>Details</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {loading ? (
                [...Array(10)].map((_, i) => (
                  <TableRow key={i}>
                    <TableCell><Skeleton width={100} /></TableCell>
                    <TableCell><Skeleton width={120} /></TableCell>
                    <TableCell><Skeleton width={80} /></TableCell>
                    <TableCell><Skeleton /></TableCell>
                  </TableRow>
                ))
              ) : paginatedLogs.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} align="center" sx={{ py: 6 }}>
                    <HistoryIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }} />
                    <Typography color="text.secondary">No logs found</Typography>
                    <Typography variant="body2" color="text.disabled">
                      {pcFilter || typeFilter || search ? 'Try adjusting your filters' : 'Activity logs will appear here'}
                    </Typography>
                  </TableCell>
                </TableRow>
              ) : (
                paginatedLogs.map(log => {
                  const typeConfig = getTypeConfig(log.type);
                  const device = devices.find(d => d._id === log.deviceId);
                  return (
                    <TableRow 
                      key={log._id} 
                      hover
                      sx={{ 
                        '&:hover': { bgcolor: 'action.hover' },
                        borderLeft: 3,
                        borderColor: log.type === 'error' ? 'error.main' : 
                                    log.type === 'exam_mode' ? 'success.main' : 'transparent'
                      }}
                    >
                      <TableCell>
                        <Tooltip title={new Date(log.timestamp).toLocaleString()}>
                          <Typography variant="body2">{friendlyTimeAgo(log.timestamp)}</Typography>
                        </Tooltip>
                      </TableCell>
                      <TableCell>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                          <ComputerIcon fontSize="small" color="action" />
                          <Typography variant="body2">
                            {device ? `${device.name || device.hostname}` : `Device ${log.deviceId?.slice(-6) || 'Unknown'}`}
                          </Typography>
                        </Box>
                      </TableCell>
                      <TableCell>
                        <Chip
                          icon={typeConfig.icon}
                          label={log.type?.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase()) || 'Unknown'}
                          size="small"
                          color={typeConfig.color}
                          variant="outlined"
                        />
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" sx={{ maxWidth: 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {log.message || '-'}
                        </Typography>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>
        </TableContainer>
        {!loading && logs.length > 0 && (
          <TablePagination
            component="div"
            count={logs.length}
            page={page}
            onPageChange={(e, newPage) => setPage(newPage)}
            rowsPerPage={rowsPerPage}
            onRowsPerPageChange={(e) => { setRowsPerPage(parseInt(e.target.value, 10)); setPage(0); }}
            rowsPerPageOptions={[10, 25, 50, 100]}
          />
        )}
      </Paper>

      {/* Snackbar */}
      <Snackbar open={snackbarOpen} autoHideDuration={3000} onClose={() => setSnackbarOpen(false)}>
        <Alert onClose={() => setSnackbarOpen(false)} severity="info" variant="filled">
          {snackbarMsg}
        </Alert>
      </Snackbar>
    </Box>
  );
}

export default LogsPage;