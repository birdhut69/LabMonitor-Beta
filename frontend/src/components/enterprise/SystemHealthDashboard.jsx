import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Box,
  Card,
  CardContent,
  Typography,
  Grid,
  Chip,
  LinearProgress,
  IconButton,
  Tooltip,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TableSortLabel,
  TextField,
  InputAdornment,
  Select,
  MenuItem,
  FormControl,
  InputLabel,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  CircularProgress,
  Alert,
  Tabs,
  Tab,
  useTheme
} from '@mui/material';
import {
  Search as SearchIcon,
  Refresh as RefreshIcon,
  Warning as WarningIcon,
  Error as ErrorIcon,
  CheckCircle as CheckIcon,
  Computer as ComputerIcon,
  Memory as MemoryIcon,
  Storage as StorageIcon,
  Speed as SpeedIcon,
  Download as DownloadIcon,
  TrendingUp as TrendingIcon,
  FilterList as FilterIcon
} from '@mui/icons-material';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  Legend
} from 'recharts';
import axios from 'axios';

// Risk level colors
const RISK_COLORS = {
  critical: '#f44336',
  high: '#ff9800',
  medium: '#ffeb3b',
  low: '#4caf50',
  healthy: '#4caf50'
};

// Severity icons
const SEVERITY_ICONS = {
  critical: <ErrorIcon color="error" />,
  high: <WarningIcon sx={{ color: '#ff9800' }} />,
  medium: <WarningIcon sx={{ color: '#ffeb3b' }} />,
  low: <CheckIcon color="success" />,
  healthy: <CheckIcon color="success" />
};

/**
 * System Health Dashboard Component
 */
const SystemHealthDashboard = ({ organizationId }) => {
  const theme = useTheme();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [activeTab, setActiveTab] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterLab, setFilterLab] = useState('all');
  const [filterRisk, setFilterRisk] = useState('all');
  const [sortField, setSortField] = useState('riskScore');
  const [sortDirection, setSortDirection] = useState('desc');
  const [selectedDevice, setSelectedDevice] = useState(null);
  const [deviceHistoryOpen, setDeviceHistoryOpen] = useState(false);
  const [deviceHistory, setDeviceHistory] = useState([]);
  const [autoRefresh, setAutoRefresh] = useState(true);

  // Dashboard data
  const [dashboardData, setDashboardData] = useState({
    summary: {
      totalDevices: 0,
      healthyDevices: 0,
      atRiskDevices: 0,
      criticalDevices: 0,
      averageHealth: 0
    },
    riskDistribution: [],
    issueTypes: [],
    labStats: [],
    recentAlerts: []
  });

  const [atRiskDevices, setAtRiskDevices] = useState([]);
  const [labs, setLabs] = useState([]);

  // Fetch dashboard data
  const fetchDashboard = useCallback(async () => {
    try {
      setLoading(true);
      const headers = organizationId ? { 'X-Organization-ID': organizationId } : {};
      
      const [dashboardRes, atRiskRes, labsRes] = await Promise.all([
        axios.get('/api/health/dashboard', { headers }),
        axios.get('/api/health/at-risk', { headers }),
        axios.get('/api/labs', { headers })
      ]);

      if (dashboardRes.data?.success) {
        setDashboardData(dashboardRes.data.data);
      }
      
      if (atRiskRes.data?.success) {
        setAtRiskDevices(atRiskRes.data.data);
      }
      
      if (labsRes.data?.success || Array.isArray(labsRes.data)) {
        setLabs(Array.isArray(labsRes.data) ? labsRes.data : labsRes.data.data || []);
      }
      
      setError(null);
    } catch (err) {
      console.error('Failed to fetch health dashboard:', err);
      setError('Failed to load health data. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [organizationId]);

  // Fetch device history
  const fetchDeviceHistory = async (deviceId) => {
    try {
      const headers = organizationId ? { 'X-Organization-ID': organizationId } : {};
      const response = await axios.get(`/api/health/devices/${deviceId}/history`, { headers });
      
      if (response.data?.success) {
        setDeviceHistory(response.data.data);
      }
    } catch (err) {
      console.error('Failed to fetch device history:', err);
    }
  };

  // Export data
  const handleExport = async () => {
    try {
      const headers = organizationId ? { 'X-Organization-ID': organizationId } : {};
      const response = await axios.get('/api/health/export', {
        headers,
        responseType: 'blob'
      });
      
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `health-report-${new Date().toISOString().split('T')[0]}.csv`);
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      console.error('Failed to export:', err);
    }
  };

  // Initial load and auto-refresh
  useEffect(() => {
    fetchDashboard();
    
    let interval;
    if (autoRefresh) {
      interval = setInterval(fetchDashboard, 30000); // Refresh every 30 seconds
    }
    
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [fetchDashboard, autoRefresh]);

  // Open device history dialog
  const handleDeviceClick = (device) => {
    setSelectedDevice(device);
    fetchDeviceHistory(device.deviceId);
    setDeviceHistoryOpen(true);
  };

  // Filter and sort devices
  const filteredDevices = useMemo(() => {
    let filtered = [...atRiskDevices];
    
    // Search filter
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(d => 
        d.name?.toLowerCase().includes(query) ||
        d.deviceId?.toLowerCase().includes(query) ||
        d.ip?.toLowerCase().includes(query)
      );
    }
    
    // Lab filter
    if (filterLab !== 'all') {
      filtered = filtered.filter(d => d.lab === filterLab);
    }
    
    // Risk filter
    if (filterRisk !== 'all') {
      filtered = filtered.filter(d => d.riskLevel === filterRisk);
    }
    
    // Sort
    filtered.sort((a, b) => {
      let aVal = a[sortField];
      let bVal = b[sortField];
      
      if (typeof aVal === 'string') {
        aVal = aVal.toLowerCase();
        bVal = bVal.toLowerCase();
      }
      
      if (sortDirection === 'asc') {
        return aVal > bVal ? 1 : -1;
      }
      return aVal < bVal ? 1 : -1;
    });
    
    return filtered;
  }, [atRiskDevices, searchQuery, filterLab, filterRisk, sortField, sortDirection]);

  // Summary cards data
  const summaryCards = [
    {
      title: 'Total Devices',
      value: dashboardData.summary?.totalDevices || 0,
      icon: <ComputerIcon sx={{ fontSize: 40 }} />,
      color: theme.palette.primary.main
    },
    {
      title: 'Healthy',
      value: dashboardData.summary?.healthyDevices || 0,
      icon: <CheckIcon sx={{ fontSize: 40 }} />,
      color: RISK_COLORS.healthy
    },
    {
      title: 'At Risk',
      value: dashboardData.summary?.atRiskDevices || 0,
      icon: <WarningIcon sx={{ fontSize: 40 }} />,
      color: RISK_COLORS.high
    },
    {
      title: 'Critical',
      value: dashboardData.summary?.criticalDevices || 0,
      icon: <ErrorIcon sx={{ fontSize: 40 }} />,
      color: RISK_COLORS.critical
    }
  ];

  if (loading && !dashboardData.summary?.totalDevices) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" minHeight={400}>
        <CircularProgress />
      </Box>
    );
  }

  return (
    <Box p={3}>
      {/* Header */}
      <Box display="flex" justifyContent="space-between" alignItems="center" mb={3}>
        <Typography variant="h4" fontWeight={600}>
          System Health Dashboard
        </Typography>
        <Box display="flex" gap={2}>
          <Button
            variant="outlined"
            startIcon={<DownloadIcon />}
            onClick={handleExport}
          >
            Export Report
          </Button>
          <Tooltip title={autoRefresh ? 'Auto-refresh enabled' : 'Auto-refresh disabled'}>
            <IconButton
              onClick={() => setAutoRefresh(!autoRefresh)}
              color={autoRefresh ? 'primary' : 'default'}
            >
              <RefreshIcon />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>

      {error && (
        <Alert severity="error" sx={{ mb: 3 }}>{error}</Alert>
      )}

      {/* Summary Cards */}
      <Grid container spacing={3} mb={4}>
        {summaryCards.map((card, index) => (
          <Grid item columnSpan={12} md={3} sm={6} key={index}>
            <Card>
              <CardContent>
                <Box display="flex" justifyContent="space-between" alignItems="center">
                  <Box>
                    <Typography variant="body2" color="textSecondary">
                      {card.title}
                    </Typography>
                    <Typography variant="h3" fontWeight={700} sx={{ color: card.color }}>
                      {card.value}
                    </Typography>
                  </Box>
                  <Box sx={{ color: card.color, opacity: 0.8 }}>
                    {card.icon}
                  </Box>
                </Box>
              </CardContent>
            </Card>
          </Grid>
        ))}
      </Grid>

      {/* Average Health Progress */}
      <Card sx={{ mb: 4 }}>
        <CardContent>
          <Typography variant="h6" gutterBottom>
            Overall Fleet Health
          </Typography>
          <Box display="flex" alignItems="center" gap={2}>
            <Box flexGrow={1}>
              <LinearProgress
                variant="determinate"
                value={dashboardData.summary?.averageHealth || 0}
                sx={{
                  height: 20,
                  borderRadius: 10,
                  '& .MuiLinearProgress-bar': {
                    backgroundColor: dashboardData.summary?.averageHealth > 70
                      ? RISK_COLORS.healthy
                      : dashboardData.summary?.averageHealth > 40
                      ? RISK_COLORS.high
                      : RISK_COLORS.critical
                  }
                }}
              />
            </Box>
            <Typography variant="h5" fontWeight={600}>
              {Math.round(dashboardData.summary?.averageHealth || 0)}%
            </Typography>
          </Box>
        </CardContent>
      </Card>

      {/* Tabs */}
      <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 3 }}>
        <Tabs value={activeTab} onChange={(e, v) => setActiveTab(v)}>
          <Tab label="At-Risk Devices" />
          <Tab label="Charts & Analytics" />
          <Tab label="Lab Statistics" />
        </Tabs>
      </Box>

      {/* Tab Panels */}
      {activeTab === 0 && (
        <Box>
          {/* Filters */}
          <Box display="flex" gap={2} mb={3} flexWrap="wrap">
            <TextField
              size="small"
              placeholder="Search devices..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon />
                  </InputAdornment>
                )
              }}
              sx={{ minWidth: 250 }}
            />
            
            <FormControl size="small" sx={{ minWidth: 150 }}>
              <InputLabel>Lab</InputLabel>
              <Select
                value={filterLab}
                label="Lab"
                onChange={(e) => setFilterLab(e.target.value)}
              >
                <MenuItem value="all">All Labs</MenuItem>
                {labs.map((lab) => (
                  <MenuItem key={lab._id} value={lab._id}>
                    {lab.name}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            
            <FormControl size="small" sx={{ minWidth: 150 }}>
              <InputLabel>Risk Level</InputLabel>
              <Select
                value={filterRisk}
                label="Risk Level"
                onChange={(e) => setFilterRisk(e.target.value)}
              >
                <MenuItem value="all">All Levels</MenuItem>
                <MenuItem value="critical">Critical</MenuItem>
                <MenuItem value="high">High</MenuItem>
                <MenuItem value="medium">Medium</MenuItem>
                <MenuItem value="low">Low</MenuItem>
              </Select>
            </FormControl>
          </Box>

          {/* Devices Table */}
          <TableContainer component={Paper}>
            <Table>
              <TableHead>
                <TableRow>
                  <TableCell>
                    <TableSortLabel
                      active={sortField === 'name'}
                      direction={sortDirection}
                      onClick={() => {
                        setSortField('name');
                        setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
                      }}
                    >
                      Device
                    </TableSortLabel>
                  </TableCell>
                  <TableCell>Lab</TableCell>
                  <TableCell align="center">
                    <TableSortLabel
                      active={sortField === 'riskLevel'}
                      direction={sortDirection}
                      onClick={() => {
                        setSortField('riskLevel');
                        setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
                      }}
                    >
                      Risk
                    </TableSortLabel>
                  </TableCell>
                  <TableCell align="center">CPU</TableCell>
                  <TableCell align="center">Memory</TableCell>
                  <TableCell align="center">Disk</TableCell>
                  <TableCell>Issues</TableCell>
                  <TableCell>Last Seen</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {filteredDevices.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} align="center">
                      <Typography color="textSecondary" py={4}>
                        {atRiskDevices.length === 0 
                          ? 'All devices are healthy!' 
                          : 'No devices match your filters'}
                      </Typography>
                    </TableCell>
                  </TableRow>
                ) : (
                  filteredDevices.map((device) => (
                    <TableRow
                      key={device.deviceId}
                      hover
                      onClick={() => handleDeviceClick(device)}
                      sx={{ cursor: 'pointer' }}
                    >
                      <TableCell>
                        <Box display="flex" alignItems="center" gap={1}>
                          <ComputerIcon fontSize="small" />
                          <Box>
                            <Typography variant="body2" fontWeight={500}>
                              {device.name || device.deviceId}
                            </Typography>
                            <Typography variant="caption" color="textSecondary">
                              {device.ip}
                            </Typography>
                          </Box>
                        </Box>
                      </TableCell>
                      <TableCell>{device.labName || 'Unknown'}</TableCell>
                      <TableCell align="center">
                        <Chip
                          size="small"
                          label={device.riskLevel}
                          icon={SEVERITY_ICONS[device.riskLevel]}
                          sx={{
                            backgroundColor: RISK_COLORS[device.riskLevel] + '22',
                            color: RISK_COLORS[device.riskLevel],
                            fontWeight: 600
                          }}
                        />
                      </TableCell>
                      <TableCell align="center">
                        <HealthBar value={device.cpu} />
                      </TableCell>
                      <TableCell align="center">
                        <HealthBar value={device.memory} />
                      </TableCell>
                      <TableCell align="center">
                        <HealthBar value={device.disk} />
                      </TableCell>
                      <TableCell>
                        {device.issues?.slice(0, 2).map((issue, i) => (
                          <Chip
                            key={i}
                            size="small"
                            label={issue}
                            variant="outlined"
                            sx={{ mr: 0.5, mb: 0.5 }}
                          />
                        ))}
                        {device.issues?.length > 2 && (
                          <Chip size="small" label={`+${device.issues.length - 2}`} />
                        )}
                      </TableCell>
                      <TableCell>
                        {device.lastSeen 
                          ? new Date(device.lastSeen).toLocaleString() 
                          : 'Never'}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </TableContainer>
        </Box>
      )}

      {activeTab === 1 && (
        <Grid container columns={{ xs: 12, md: 12 }} spacing={3}>
          {/* Risk Distribution Pie Chart */}
          <Grid item columnSpan={12} md={6}>
            <Card>
              <CardContent>
                <Typography variant="h6" gutterBottom>
                  Risk Distribution
                </Typography>
                <ResponsiveContainer width="100%" height={300}>
                  <PieChart>
                    <Pie
                      data={dashboardData.riskDistribution || []}
                      cx="50%"
                      cy="50%"
                      innerRadius={60}
                      outerRadius={100}
                      paddingAngle={5}
                      dataKey="count"
                      nameKey="level"
                      label={({ level, count }) => `${level}: ${count}`}
                    >
                      {(dashboardData.riskDistribution || []).map((entry, index) => (
                        <Cell
                          key={`cell-${index}`}
                          fill={RISK_COLORS[entry.level] || theme.palette.grey[400]}
                        />
                      ))}
                    </Pie>
                    <RechartsTooltip />
                    <Legend />
                  </PieChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          </Grid>

          {/* Issue Types Bar Chart */}
          <Grid item columnSpan={12} md={6}>
            <Card>
              <CardContent>
                <Typography variant="h6" gutterBottom>
                  Top Issues
                </Typography>
                <ResponsiveContainer width="100%" height={300}>
                  <BarChart data={dashboardData.issueTypes || []}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="type" />
                    <YAxis />
                    <RechartsTooltip />
                    <Bar dataKey="count" fill={theme.palette.primary.main} />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          </Grid>

          {/* Health Trend (if available) */}
          <Grid item xs={12}>
            <Card>
              <CardContent>
                <Typography variant="h6" gutterBottom>
                  Fleet Health Trend (24h)
                </Typography>
                <ResponsiveContainer width="100%" height={300}>
                  <AreaChart data={dashboardData.healthTrend || []}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="time" />
                    <YAxis domain={[0, 100]} />
                    <RechartsTooltip />
                    <Area
                      type="monotone"
                      dataKey="avgHealth"
                      stroke={theme.palette.primary.main}
                      fill={theme.palette.primary.light}
                      fillOpacity={0.3}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          </Grid>
        </Grid>
      )}

      {activeTab === 2 && (
        <Grid container columns={{ xs: 12, md: 12, lg: 12 }} spacing={3}>
          {(dashboardData.labStats || []).map((lab) => (
            <Grid item columnSpan={12} md={6} lg={4} key={lab.labId}>
              <Card>
                <CardContent>
                  <Typography variant="h6" gutterBottom>
                    {lab.labName}
                  </Typography>
                  <Box display="flex" justifyContent="space-between" mb={2}>
                    <Typography variant="body2" color="textSecondary">
                      {lab.deviceCount} devices
                    </Typography>
                    <Chip
                      size="small"
                      label={`${lab.healthyCount} healthy`}
                      color="success"
                    />
                  </Box>
                  <Box mb={2}>
                    <Typography variant="body2" color="textSecondary" gutterBottom>
                      Average Health
                    </Typography>
                    <LinearProgress
                      variant="determinate"
                      value={lab.avgHealth || 0}
                      sx={{ height: 8, borderRadius: 4 }}
                    />
                    <Typography variant="caption" color="textSecondary">
                      {Math.round(lab.avgHealth || 0)}%
                    </Typography>
                  </Box>
                  {lab.topIssue && (
                    <Box>
                      <Typography variant="body2" color="textSecondary">
                        Top Issue: <strong>{lab.topIssue}</strong>
                      </Typography>
                    </Box>
                  )}
                </CardContent>
              </Card>
            </Grid>
          ))}
        </Grid>
      )}

      {/* Device History Dialog */}
      <Dialog
        open={deviceHistoryOpen}
        onClose={() => setDeviceHistoryOpen(false)}
        maxWidth="md"
        fullWidth
      >
        <DialogTitle>
          Device Health History: {selectedDevice?.name || selectedDevice?.deviceId}
        </DialogTitle>
        <DialogContent>
          {deviceHistory.length > 0 ? (
            <ResponsiveContainer width="100%" height={400}>
              <AreaChart data={deviceHistory}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis
                  dataKey="timestamp"
                  tickFormatter={(ts) => new Date(ts).toLocaleTimeString()}
                />
                <YAxis domain={[0, 100]} />
                <RechartsTooltip
                  labelFormatter={(ts) => new Date(ts).toLocaleString()}
                />
                <Legend />
                <Area
                  type="monotone"
                  dataKey="cpu"
                  stackId="1"
                  stroke="#8884d8"
                  fill="#8884d8"
                  fillOpacity={0.3}
                  name="CPU %"
                />
                <Area
                  type="monotone"
                  dataKey="memory"
                  stackId="2"
                  stroke="#82ca9d"
                  fill="#82ca9d"
                  fillOpacity={0.3}
                  name="Memory %"
                />
                <Area
                  type="monotone"
                  dataKey="disk"
                  stackId="3"
                  stroke="#ffc658"
                  fill="#ffc658"
                  fillOpacity={0.3}
                  name="Disk %"
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <Box display="flex" justifyContent="center" py={4}>
              <CircularProgress />
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeviceHistoryOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

/**
 * Health Bar Mini Component
 */
const HealthBar = ({ value }) => {
  const color = value > 90 ? RISK_COLORS.critical
    : value > 70 ? RISK_COLORS.high
    : value > 50 ? RISK_COLORS.medium
    : RISK_COLORS.healthy;

  return (
    <Box display="flex" alignItems="center" gap={1}>
      <LinearProgress
        variant="determinate"
        value={value || 0}
        sx={{
          width: 60,
          height: 6,
          borderRadius: 3,
          '& .MuiLinearProgress-bar': {
            backgroundColor: color
          }
        }}
      />
      <Typography variant="caption" fontWeight={500}>
        {Math.round(value || 0)}%
      </Typography>
    </Box>
  );
};

export default SystemHealthDashboard;
