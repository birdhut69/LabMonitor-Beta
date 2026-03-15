import React, { useState, useEffect, useCallback } from 'react';
import {
  Box,
  Container,
  Paper,
  Typography,
  Button,
  CircularProgress,
  Alert,
  Snackbar,
  Grid,
  Card,
  CardContent,
  Tab,
  Tabs,
  Divider,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Chip,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  IconButton,
  Tooltip,
  LinearProgress
} from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';
import RefreshIcon from '@mui/icons-material/Refresh';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import TrendingDownIcon from '@mui/icons-material/TrendingDown';
import DevicesIcon from '@mui/icons-material/Devices';
import PeopleIcon from '@mui/icons-material/People';
import AssessmentIcon from '@mui/icons-material/Assessment';
import ScheduleIcon from '@mui/icons-material/Schedule';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorIcon from '@mui/icons-material/Error';
import PrintIcon from '@mui/icons-material/Print';

import reportService from '../services/reportService';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import ContextualHelp from '../components/ContextualHelp';

const ReportsPage = () => {
  const [activeTab, setActiveTab] = useState(0);
  const [dateRange, setDateRange] = useState(30);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [reportData, setReportData] = useState({});
  const [error, setError] = useState(null);
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'info' });
  const [reports, setReports] = useState([]);

  // Metric Card Component
  const MetricCard = ({ title, value, subtitle, icon: Icon, trend, color = 'primary' }) => (
    <Card sx={{ height: '100%' }}>
      <CardContent>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <Box>
            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
              {title}
            </Typography>
            <Typography variant="h4" component="div" sx={{ fontWeight: 600 }}>
              {value}
            </Typography>
            {subtitle && (
              <Typography variant="caption" color="text.secondary">
                {subtitle}
              </Typography>
            )}
          </Box>
          <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
            {Icon && (
              <Icon sx={{ color: `${color}.main`, fontSize: 32, mb: 1 }} />
            )}
            {trend !== undefined && (
              <Chip
                size="small"
                icon={trend >= 0 ? <TrendingUpIcon /> : <TrendingDownIcon />}
                label={`${trend >= 0 ? '+' : ''}${trend}%`}
                color={trend >= 0 ? 'success' : 'error'}
                sx={{ height: 24 }}
              />
            )}
          </Box>
        </Box>
      </CardContent>
    </Card>
  );

  // Progress Bar Component for statistics
  const StatBar = ({ label, value, max, color = 'primary' }) => {
    const percent = max > 0 ? (value / max) * 100 : 0;
    return (
      <Box sx={{ mb: 2 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
          <Typography variant="body2">{label}</Typography>
          <Typography variant="body2" fontWeight={600}>{value}</Typography>
        </Box>
        <LinearProgress
          variant="determinate"
          value={Math.min(percent, 100)}
          color={color}
          sx={{ height: 8, borderRadius: 1 }}
        />
      </Box>
    );
  };

  

  const getDefaultOverview = () => ({ dau: [], mau: 0, totalEvents: 0, successfulEvents: 0, overallSuccessRate: 0 });
  const getDefaultDeviceStats = () => ({ total: 0, online: 0, offline: 0, examMode: 0, attention: 0 });

  const fetchReportData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const overviewResp = await fetchWithAuth(`/api/analytics/public/overview?days=${dateRange}`);
      const overviewJson = overviewResp.ok ? await overviewResp.json() : {};
      // Support both { data: {...} } and flat response shapes
      const overview = overviewJson.data || overviewJson || getDefaultOverview();
      const deviceStats = overview.deviceStats || getDefaultDeviceStats();

      setReportData({ overview, devices: [], deviceStats, isEmpty: false });
    } catch (err) {
      console.error('Error fetching report data:', err);
      setError('Failed to load report data');
      setReportData({ overview: getDefaultOverview(), devices: [], deviceStats: getDefaultDeviceStats(), isEmpty: true });
    } finally {
      setLoading(false);
    }
  }, [dateRange]);

  const fetchReports = useCallback(async () => {
    try {
      const res = await fetchWithAuth('/api/reports');
      if (!res.ok) {
        setReports([]);
        return;
      }
      const data = await res.json();
      setReports(Array.isArray(data) ? data : []);
    } catch (err) {
      console.warn('Reports fetch failed:', err);
      setReports([]);
    }
  }, []);

  useEffect(() => {
    fetchReportData();
    fetchReports();
  }, [fetchReportData, fetchReports]);

  const handleExport = async (format) => {
    setExporting(true);
    try {
      await reportService.exportReport(format);
      setSnackbar({ open: true, message: `Report exported successfully as ${format.toUpperCase()}`, severity: 'success' });
    } catch (err) {
      console.error('Export error:', err);
      setSnackbar({ open: true, message: 'Failed to export report', severity: 'error' });
    } finally {
      setExporting(false);
    }
  };

  return (
    <Container maxWidth="xl" sx={{ py: { xs: 1.5, sm: 3 }, px: { xs: 1, sm: 3 } }}>
      {/* Header */}
      <Paper sx={{ p: 2, mb: 3 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 2 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
            <AssessmentIcon sx={{ fontSize: 32, color: 'primary.main' }} />
            <Box>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <Typography variant="h5" fontWeight={600}>Reports & Analytics</Typography>
                <ContextualHelp tooltip="Learn how to generate and export lab reports" />
              </Box>
              <Typography variant="body2" color="text.secondary">
                Comprehensive overview of lab usage and device statistics
              </Typography>
            </Box>
          </Box>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <FormControl size="small" sx={{ minWidth: 120 }}>
              <InputLabel>Time Range</InputLabel>
              <Select
                value={dateRange}
                label="Time Range"
                onChange={(e) => setDateRange(e.target.value)}
              >
                <MenuItem value={7}>Last 7 days</MenuItem>
                <MenuItem value={30}>Last 30 days</MenuItem>
                <MenuItem value={90}>Last 90 days</MenuItem>
                <MenuItem value={365}>Last year</MenuItem>
              </Select>
            </FormControl>
            <Tooltip title="Refresh data">
              <IconButton onClick={() => { fetchReportData(); fetchReports(); }} disabled={loading}>
                <RefreshIcon />
              </IconButton>
            </Tooltip>
            <Button
              variant="outlined"
              startIcon={<PrintIcon />}
              onClick={() => window.print()}
            >
              Print
            </Button>
            <Button
              variant="contained"
              startIcon={<DownloadIcon />}
              onClick={() => handleExport('csv')}
              disabled={exporting}
            >
              {exporting ? 'Exporting...' : 'Export CSV'}
            </Button>
          </Box>
        </Box>
      </Paper>

      {/* Tabs */}
      <Paper sx={{ mb: 3 }}>
        <Tabs value={activeTab} onChange={(_, v) => setActiveTab(v)} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile>
          <Tab label="Overview" icon={<AssessmentIcon />} iconPosition="start" />
          <Tab label="Devices" icon={<DevicesIcon />} iconPosition="start" />
          <Tab label="Usage" icon={<ScheduleIcon />} iconPosition="start" />
          <Tab label="Reports" icon={<DownloadIcon />} iconPosition="start" />
        </Tabs>
      </Paper>

      {loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', p: 8 }}>
          <CircularProgress size={48} />
        </Box>
      ) : error ? (
        <Alert severity="error" sx={{ mb: 3 }}>{error}</Alert>
      ) : (
        <>
          {/* Overview Tab */}
          {activeTab === 0 && (
            <Grid container spacing={3}>
              {/* Key Metrics */}
              <Grid item xs={12} md={3} sm={6}>
                <MetricCard
                  title="Total Devices"
                  value={reportData.deviceStats?.total || 0}
                  subtitle={`${reportData.deviceStats?.online || 0} currently online`}
                  icon={DevicesIcon}
                  color="primary"
                />
              </Grid>
              <Grid item xs={12} md={3} sm={6}>
                <MetricCard
                  title="Active Users"
                  value={reportData.overview?.mau || 0}
                  subtitle="Monthly active users"
                  icon={PeopleIcon}
                  color="success"
                />
              </Grid>
              <Grid item xs={12} md={3} sm={6}>
                <MetricCard
                  title="Total Events"
                  value={reportData.overview?.totalEvents || 0}
                  subtitle={`${reportData.overview?.overallSuccessRate?.toFixed(1) || 0}% success rate`}
                  icon={AssessmentIcon}
                  trend={reportData.overview?.overallSuccessRate > 90 ? 5 : -2}
                  color="info"
                />
              </Grid>
              <Grid item xs={12} md={3} sm={6}>
                <MetricCard
                  title="Uptime"
                  value={`${reportData.overview?.uptimePercent?.toFixed(1) || 99.9}%`}
                  subtitle={`${dateRange} day average`}
                  icon={CheckCircleIcon}
                  color="success"
                />
              </Grid>

              {/* Device Status Breakdown */}
              <Grid item xs={12} md={6}>
                <Paper sx={{ p: 3, height: '100%' }}>
                  <Typography variant="h6" gutterBottom>Device Status</Typography>
                  <Divider sx={{ mb: 2 }} />
                  <StatBar
                    label="Online"
                    value={reportData.deviceStats?.online || 0}
                    max={reportData.deviceStats?.total || 1}
                    color="success"
                  />
                  <StatBar
                    label="Offline"
                    value={reportData.deviceStats?.offline || 0}
                    max={reportData.deviceStats?.total || 1}
                    color="error"
                  />
                  <StatBar
                    label="In Exam Mode"
                    value={reportData.deviceStats?.examMode || 0}
                    max={reportData.deviceStats?.total || 1}
                    color="warning"
                  />
                  <StatBar
                    label="Attention Required"
                    value={reportData.deviceStats?.attention || 0}
                    max={reportData.deviceStats?.total || 1}
                    color="info"
                  />
                </Paper>
              </Grid>

              {/* Daily Activity */}
              <Grid item xs={12} md={6}>
                <Paper sx={{ p: 3, height: '100%' }}>
                  <Typography variant="h6" gutterBottom>Daily Activity</Typography>
                  <Divider sx={{ mb: 2 }} />
                  {reportData.overview?.dau?.length > 0 ? (
                    <TableContainer>
                      <Table size="small">
                        <TableHead>
                          <TableRow>
                            <TableCell>Date</TableCell>
                            <TableCell align="right">Active Users</TableCell>
                            <TableCell align="right">Events</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {reportData.overview.dau.slice(0, 7).map((day, i) => (
                            <TableRow key={i}>
                              <TableCell>{new Date(day.date).toLocaleDateString()}</TableCell>
                              <TableCell align="right">{day.users || 0}</TableCell>
                              <TableCell align="right">{day.events || 0}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                  ) : (
                    <Typography color="text.secondary" sx={{ py: 4, textAlign: 'center' }}>
                      No activity data available
                    </Typography>
                  )}
                </Paper>
              </Grid>
            </Grid>
          )}

          {/* Devices Tab */}
          {activeTab === 1 && (
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>Device Inventory</Typography>
              <Divider sx={{ mb: 2 }} />
              <Grid container spacing={2}>
                <Grid item xs={12} md={4}>
                  <Card variant="outlined" sx={{ p: 2, textAlign: 'center' }}>
                    <CheckCircleIcon sx={{ fontSize: 48, color: 'success.main' }} />
                    <Typography variant="h4">{reportData.deviceStats?.online || 0}</Typography>
                    <Typography variant="body2" color="text.secondary">Online Devices</Typography>
                  </Card>
                </Grid>
                <Grid item xs={12} md={4}>
                  <Card variant="outlined" sx={{ p: 2, textAlign: 'center' }}>
                    <ErrorIcon sx={{ fontSize: 48, color: 'error.main' }} />
                    <Typography variant="h4">{reportData.deviceStats?.offline || 0}</Typography>
                    <Typography variant="body2" color="text.secondary">Offline Devices</Typography>
                  </Card>
                </Grid>
                <Grid item xs={12} md={4}>
                  <Card variant="outlined" sx={{ p: 2, textAlign: 'center' }}>
                    <DevicesIcon sx={{ fontSize: 48, color: 'primary.main' }} />
                    <Typography variant="h4">{reportData.deviceStats?.total || 0}</Typography>
                    <Typography variant="body2" color="text.secondary">Total Devices</Typography>
                  </Card>
                </Grid>
              </Grid>
            </Paper>
          )}

          {/* Usage Tab */}
          {activeTab === 2 && (
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>Usage Statistics</Typography>
              <Divider sx={{ mb: 2 }} />
              <Box sx={{ py: 4, textAlign: 'center' }}>
                <Typography variant="body1" color="text.secondary">
                  Usage analytics for the last {dateRange} days
                </Typography>
                <Box sx={{ mt: 2 }}>
                  <Chip label={`${reportData.overview?.totalEvents || 0} total events`} sx={{ m: 0.5 }} />
                  <Chip label={`${reportData.overview?.successfulEvents || 0} successful`} color="success" sx={{ m: 0.5 }} />
                  <Chip label={`${(reportData.overview?.totalEvents || 0) - (reportData.overview?.successfulEvents || 0)} failed`} color="error" sx={{ m: 0.5 }} />
                </Box>
              </Box>
            </Paper>
          )}

          {/* Reports Tab */}
          {activeTab === 3 && (
            <Paper sx={{ p: 3 }}>
              <Typography variant="h6" gutterBottom>Generated Reports</Typography>
              <Divider sx={{ mb: 2 }} />
              {reports.length > 0 ? (
                <TableContainer>
                  <Table>
                    <TableHead>
                      <TableRow>
                        <TableCell>Report Name</TableCell>
                        <TableCell>Generated</TableCell>
                        <TableCell>Format</TableCell>
                        <TableCell align="right">Actions</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {reports.map((report, i) => (
                        <TableRow key={i}>
                          <TableCell>{report.name || `Report ${i + 1}`}</TableCell>
                          <TableCell>{new Date(report.createdAt).toLocaleString()}</TableCell>
                          <TableCell><Chip size="small" label={report.format || 'CSV'} /></TableCell>
                          <TableCell align="right">
                            <IconButton size="small" onClick={() => handleExport(report.format)}>
                              <DownloadIcon />
                            </IconButton>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              ) : (
                <Box sx={{ py: 4, textAlign: 'center' }}>
                  <Typography color="text.secondary">No reports generated yet</Typography>
                  <Button
                    variant="contained"
                    sx={{ mt: 2 }}
                    startIcon={<DownloadIcon />}
                    onClick={() => handleExport('csv')}
                  >
                    Generate Report
                  </Button>
                </Box>
              )}
            </Paper>
          )}
        </>
      )}

      <Snackbar
        open={snackbar.open}
        autoHideDuration={4000}
        onClose={() => setSnackbar(s => ({ ...s, open: false }))}
      >
        <Alert severity={snackbar.severity} onClose={() => setSnackbar(s => ({ ...s, open: false }))}>
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Container>
  );
};

export default ReportsPage;

