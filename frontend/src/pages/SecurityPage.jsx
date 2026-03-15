import React, { useEffect, useState } from 'react';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import { 
  Box, 
  Typography, 
  Table, 
  TableHead, 
  TableRow, 
  TableCell, 
  TableBody, 
  Paper, 
  CircularProgress,
  Chip,
  IconButton,
  Tooltip,
  TextField,
  InputAdornment,
  Card,
  CardContent,
  Grid,
  TableContainer,
  TablePagination,
  FormControl,
  InputLabel,
  Select,
  MenuItem
} from '@mui/material';
import {
  Security as SecurityIcon,
  Refresh as RefreshIcon,
  Search as SearchIcon,
  Error as ErrorIcon,
  Info as InfoIcon,
  Person as PersonIcon,
  Computer as DeviceIcon,
  Login as LoginIcon,
  Block as BlockIcon
} from '@mui/icons-material';

const SecurityPage = () => {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState('');
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [stats, setStats] = useState({
    total: 0,
    loginAttempts: 0,
    blockedAttempts: 0,
    errors: 0
  });

  const load = async () => {
    setLoading(true);
    try {
      const res = await fetchWithAuth('/api/security/events');
      if (res.ok) {
        const data = await res.json();
        const eventList = data.events || [];
        setEvents(eventList);
        
        // Calculate stats
        setStats({
          total: eventList.length,
          loginAttempts: eventList.filter(e => e.event?.includes('login')).length,
          blockedAttempts: eventList.filter(e => e.event?.includes('block') || e.event?.includes('denied')).length,
          errors: eventList.filter(e => e.event?.includes('error') || e.event?.includes('fail')).length
        });
      }
    } catch (e) {
      console.error('Failed to load security events', e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const getEventIcon = (event) => {
    const eventLower = (event || '').toLowerCase();
    if (eventLower.includes('login') || eventLower.includes('auth')) return <LoginIcon fontSize="small" />;
    if (eventLower.includes('block') || eventLower.includes('denied')) return <BlockIcon fontSize="small" />;
    if (eventLower.includes('error') || eventLower.includes('fail')) return <ErrorIcon fontSize="small" />;
    return <InfoIcon fontSize="small" />;
  };

  const getEventColor = (event) => {
    const eventLower = (event || '').toLowerCase();
    if (eventLower.includes('success') || eventLower.includes('granted')) return 'success';
    if (eventLower.includes('block') || eventLower.includes('denied') || eventLower.includes('fail')) return 'error';
    if (eventLower.includes('warning') || eventLower.includes('attempt')) return 'warning';
    return 'default';
  };

  const filteredEvents = events.filter(e => {
    const matchSearch = !search || 
      e.event?.toLowerCase().includes(search.toLowerCase()) ||
      e.actor?.id?.toLowerCase().includes(search.toLowerCase()) ||
      e.target?.id?.toLowerCase().includes(search.toLowerCase());
    const matchType = !filterType || e.event?.toLowerCase().includes(filterType.toLowerCase());
    return matchSearch && matchType;
  });

  const paginatedEvents = filteredEvents.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage);

  return (
    <Box sx={{ p: { xs: 1.5, sm: 3 } }}>
      {/* Header */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h4" sx={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 1, fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>
            <SecurityIcon color="primary" fontSize="large" />
            Security Events
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            Monitor security events and authentication activity
          </Typography>
        </Box>
        <Tooltip title="Refresh">
          <IconButton onClick={load} color="primary" disabled={loading}>
            <RefreshIcon />
          </IconButton>
        </Tooltip>
      </Box>

      {/* Stats Cards */}
      <Grid container spacing={2} sx={{ mb: 3 }}>
        <Grid item xs={6} sm={3}>
          <Card>
            <CardContent sx={{ textAlign: 'center', py: 2 }}>
              <Typography variant="h4" color="primary">{stats.total}</Typography>
              <Typography variant="body2" color="text.secondary">Total Events</Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Card>
            <CardContent sx={{ textAlign: 'center', py: 2 }}>
              <Typography variant="h4" color="info.main">{stats.loginAttempts}</Typography>
              <Typography variant="body2" color="text.secondary">Login Attempts</Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Card>
            <CardContent sx={{ textAlign: 'center', py: 2 }}>
              <Typography variant="h4" color="error.main">{stats.blockedAttempts}</Typography>
              <Typography variant="body2" color="text.secondary">Blocked</Typography>
            </CardContent>
          </Card>
        </Grid>
        <Grid item xs={6} sm={3}>
          <Card>
            <CardContent sx={{ textAlign: 'center', py: 2 }}>
              <Typography variant="h4" color="warning.main">{stats.errors}</Typography>
              <Typography variant="body2" color="text.secondary">Errors</Typography>
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      {/* Filters */}
      <Paper sx={{ p: 2, mb: 3 }}>
        <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
          <TextField
            placeholder="Search events..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            size="small"
            sx={{ minWidth: { xs: '100%', sm: 250 } }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon color="action" />
                </InputAdornment>
              )
            }}
          />
          <FormControl size="small" sx={{ minWidth: 150 }}>
            <InputLabel>Event Type</InputLabel>
            <Select
              value={filterType}
              label="Event Type"
              onChange={(e) => setFilterType(e.target.value)}
            >
              <MenuItem value="">All</MenuItem>
              <MenuItem value="login">Login</MenuItem>
              <MenuItem value="block">Blocked</MenuItem>
              <MenuItem value="error">Errors</MenuItem>
              <MenuItem value="command">Commands</MenuItem>
            </Select>
          </FormControl>
        </Box>
      </Paper>

      {/* Events Table */}
      <Paper sx={{ width: '100%', overflow: 'hidden' }}>
        {loading ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: 300 }}>
            <CircularProgress />
          </Box>
        ) : filteredEvents.length === 0 ? (
          <Box sx={{ p: 6, textAlign: 'center' }}>
            <SecurityIcon sx={{ fontSize: 64, color: 'text.disabled', mb: 2 }} />
            <Typography variant="h6" color="text.secondary">No security events found</Typography>
            <Typography variant="body2" color="text.disabled">
              {search || filterType ? 'Try adjusting your filters' : 'Security events will appear here'}
            </Typography>
          </Box>
        ) : (
          <>
            <TableContainer sx={{ maxHeight: 600 }}>
              <Table stickyHeader size="small">
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ fontWeight: 600, width: 180 }}>Timestamp</TableCell>
                    <TableCell sx={{ fontWeight: 600, width: 200 }}>Event</TableCell>
                    <TableCell sx={{ fontWeight: 600, width: 150 }}>Actor</TableCell>
                    <TableCell sx={{ fontWeight: 600, width: 150 }}>Target</TableCell>
                    <TableCell sx={{ fontWeight: 600 }}>Details</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {paginatedEvents.map((e, idx) => (
                    <TableRow 
                      key={e._id || `${e.timestamp}-${idx}`}
                      sx={{ '&:hover': { bgcolor: 'action.hover' } }}
                    >
                      <TableCell>
                        <Typography variant="body2">
                          {new Date(e.timestamp).toLocaleString()}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <Chip 
                          icon={getEventIcon(e.event)}
                          label={e.event} 
                          size="small" 
                          color={getEventColor(e.event)}
                          variant="outlined"
                        />
                      </TableCell>
                      <TableCell>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          {e.actor?.type === 'user' ? <PersonIcon fontSize="small" color="action" /> : <DeviceIcon fontSize="small" color="action" />}
                          <Typography variant="body2" sx={{ maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {e.actor?.id || e.actor?.type || '-'}
                          </Typography>
                        </Box>
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" sx={{ maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {e.target?.type} {e.target?.id ? `(${e.target.id})` : ''}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {e.action?.errorMessage || e.action?.status || e.action?.method || (e.metadata && JSON.stringify(e.metadata).slice(0, 100)) || '-'}
                        </Typography>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
            <TablePagination
              component="div"
              count={filteredEvents.length}
              page={page}
              onPageChange={(_, newPage) => setPage(newPage)}
              rowsPerPage={rowsPerPage}
              onRowsPerPageChange={(e) => { setRowsPerPage(parseInt(e.target.value, 10)); setPage(0); }}
              rowsPerPageOptions={[10, 25, 50, 100]}
            />
          </>
        )}
      </Paper>
    </Box>
  );
};

export default SecurityPage;
