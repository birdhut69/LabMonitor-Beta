/**
 * MCQ Tests Page
 * Teacher interface for creating, managing, and assigning MCQ tests
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  FormControlLabel,
  Grid,
  IconButton,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Switch,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Alert,
  Snackbar,
  CircularProgress,
  LinearProgress,
  Checkbox,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  List,
  ListItem,
  ListItemText,
} from '@mui/material';
import {
  Add as AddIcon,
  Delete as DeleteIcon,
  Edit as EditIcon,
  PlayArrow as StartIcon,
  Stop as StopIcon,
  Assignment as AssignIcon,
  Visibility as ViewIcon,
  CheckCircle as PassIcon,
  Cancel as FailIcon,
  Quiz as QuizIcon,
  Warning as WarningIcon,
  Download as DownloadIcon,
  Analytics as AnalyticsIcon,
  Refresh as RefreshIcon,
  ExpandMore as ExpandMoreIcon,
  ContentCopy as CopyIcon,
  Upload as UploadIcon,
  Print as PrintIcon,
  MonitorHeart as LiveIcon,
  Preview as PreviewIcon,
  FiberManualRecord as FiberManualRecordIcon,
  Close as CloseIcon,
} from '@mui/icons-material';
import { fetchWithAuth } from '../utils/fetchWithAuth';
import tokenStore from '../services/tokenStore';
import { useSnackbar } from '../hooks/useSnackbar';
import ContextualHelp from '../components/ContextualHelp';
import { useTheme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';

// Tab Panel Component
function TabPanel({ children, value, index, ...other }) {
  return (
    <div role="tabpanel" hidden={value !== index} {...other}>
      {value === index && <Box sx={{ p: 3 }}>{children}</Box>}
    </div>
  );
}

export default function MCQTestsPage() {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const [tab, setTab] = useState(0);
  const [tests, setTests] = useState([]);
  const [loading, setLoading] = useState(true);
  const [devices, setDevices] = useState([]);
  const [labs, setLabs] = useState([]);
  
  // Dialogs
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  const [resultsDialogOpen, setResultsDialogOpen] = useState(false);
  const [analyticsDialogOpen, setAnalyticsDialogOpen] = useState(false);
  const [previewDialogOpen, setPreviewDialogOpen] = useState(false);
  const [liveMonitorDialogOpen, setLiveMonitorDialogOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [printDialogOpen, setPrintDialogOpen] = useState(false);
  const [selectedTest, setSelectedTest] = useState(null);
  const [testResults, setTestResults] = useState(null);
  const [testAnalytics, setTestAnalytics] = useState(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [previewData, setPreviewData] = useState(null);
  const [liveStatus, setLiveStatus] = useState(null);
  const [printData, setPrintData] = useState(null);
  
  // Notifications
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' });
  
  // Fetch tests
  const fetchTests = useCallback(async () => {
    try {
      setLoading(true);
      const response = await fetchWithAuth('/api/mcq-tests');
      const json = await response.json();
      // support multiple backend shapes
      const payload = json;
      if (!payload) {
        setTests([]);
      } else if (Array.isArray(payload)) {
        setTests(payload);
      } else if (payload.success && Array.isArray(payload.tests)) {
        setTests(payload.tests);
      } else if (Array.isArray(payload.tests)) {
        setTests(payload.tests);
      } else if (Array.isArray(payload.data)) {
        setTests(payload.data);
      } else if (payload.data && Array.isArray(payload.data.tests)) {
        // Backend returns { success, data: { tests: [...], pagination: {...} } }
        setTests(payload.data.tests);
      } else {
        // fallback: try to extract tests or show empty — ensure always an array
        const fallback = payload.tests || payload.data || [];
        setTests(Array.isArray(fallback) ? fallback : []);
      }
    } catch (error) { console.debug('MCQTestsPage fetchTests error', error);
      console.error('Fetch tests error:', error);
      showSnackbar('Failed to load tests', 'error');
    } finally {
      setLoading(false);
    }
  }, []);
  
  // Fetch devices and labs
  const fetchDevicesAndLabs = useCallback(async () => {
    try {
      const [devicesRes, labsRes] = await Promise.all([
        fetchWithAuth('/api/devices').then(r => r.json()),
        fetchWithAuth('/api/labs').then(r => r.json())
      ]);
      setDevices(devicesRes.devices || []);
      setLabs(labsRes.labs || labsRes || []);
    } catch (error) { console.debug('MCQTestsPage fetchDevicesAndLabs error', error);
      console.error('Fetch devices/labs error:', error);
    }
  }, []);
  
  useEffect(() => {
    fetchTests();
    fetchDevicesAndLabs();
  }, [fetchTests, fetchDevicesAndLabs]);
  
  const showSnackbar = (message, severity = 'success') => {
    setSnackbar({ open: true, message, severity });
  };
  
  // Delete test
  const handleDeleteTest = async (testId) => {
    if (!window.confirm('Are you sure you want to delete this test?')) return;
    
    try {
      const res = await fetchWithAuth(`/api/mcq-tests/${testId}`, { method: 'DELETE' });
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || 'Failed to delete test'); }
      showSnackbar('Test deleted successfully');
      fetchTests();
    } catch (error) { console.debug('MCQTestsPage deleteTest error', error);
      showSnackbar(error.message || 'Failed to delete test', 'error');
    }
  };
  
  // Publish test
  const handlePublishTest = async (testId) => {
    try {
      const res = await fetchWithAuth(`/api/mcq-tests/${testId}/publish`, { method: 'POST' });
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || 'Failed to publish test'); }
      showSnackbar('Test published successfully');
      fetchTests();
    } catch (error) { console.debug('MCQTestsPage publishTest error', error);
      showSnackbar(error.message || 'Failed to publish test', 'error');
    }
  };
  
  // Stop test
  const handleStopTest = async (testId) => {
    if (!window.confirm('Are you sure you want to stop this test? All active sessions will be ended.')) return;
    
    try {
      const res = await fetchWithAuth(`/api/mcq-tests/${testId}/stop`, { method: 'POST' });
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || 'Failed to stop test'); }
      showSnackbar('Test stopped successfully');
      fetchTests();
    } catch (error) { console.debug('MCQTestsPage stopTest error', error);
      showSnackbar(error.message || 'Failed to stop test', 'error');
    }
  };
  
  // View results
  const handleViewResults = async (test) => {
    try {
      const response = await fetchWithAuth(`/api/mcq-tests/${test._id}/results`);
      const data = await response.json();
      if (data.success) {
        setTestResults(data.data || data);
        setSelectedTest(test);
        setResultsDialogOpen(true);
      }
    } catch {
      showSnackbar('Failed to load results', 'error');
    }
  };
  
  // View analytics
  const handleViewAnalytics = async (test) => {
    try {
      setAnalyticsLoading(true);
      setSelectedTest(test);
      setAnalyticsDialogOpen(true);
      const response = await fetchWithAuth(`/api/mcq-tests/${test._id}/analytics`);
      const data = await response.json();
      if (data.success) {
        setTestAnalytics(data.data || data);
      }
    } catch {
      showSnackbar('Failed to load analytics', 'error');
    } finally {
      setAnalyticsLoading(false);
    }
  };
  
  // Refresh analytics data
  const refreshAnalytics = async () => {
    if (!selectedTest) return;
    try {
      setAnalyticsLoading(true);
      const response = await fetchWithAuth(`/api/mcq-tests/${selectedTest._id}/analytics`);
      const data = await response.json();
      if (data.success) {
        setTestAnalytics(data);
        showSnackbar('Analytics refreshed');
      }
    } catch {
      showSnackbar('Failed to refresh analytics', 'error');
    } finally {
      setAnalyticsLoading(false);
    }
  };
  
  // Export results to CSV
  const handleExportResults = async (testId, testTitle) => {
    try {
      const response = await fetchWithAuth(`/api/mcq-tests/${testId}/export`);
      const blob = await response.blob();
      
      // Create download link
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `${testTitle.replace(/[^a-z0-9]/gi, '_')}_results.csv`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      
      showSnackbar('Results exported successfully');
    } catch {
      showSnackbar('Failed to export results', 'error');
    }
  };
  
  // Allow retest for selected devices
  const handleRetest = async (testId, deviceIds) => {
    try {
      const response = await fetchWithAuth(`/api/mcq-tests/${testId}/retest`, { method: 'POST', body: JSON.stringify({ deviceIds }) });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || `Server returned ${response.status}`);
      }
      const data = await response.json();
      if (data.success) {
        showSnackbar(data.data?.message || data.message || 'Retest assigned');
        handleViewResults(selectedTest); // Refresh results
      } else {
        showSnackbar(data.error || 'Retest failed', 'error');
      }
    } catch (err) {
      showSnackbar(err.message || 'Failed to assign retest', 'error');
    }
  };
  
  // Open assign dialog
  const handleOpenAssign = (test) => {
    setSelectedTest(test);
    setAssignDialogOpen(true);
  };
  
  // Duplicate test
  const handleDuplicateTest = async (test) => {
    try {
      const response = await fetchWithAuth(`/api/mcq-tests/${test._id}/duplicate`, { method: 'POST' });
      const data = await response.json();
      if (data.success) {
        showSnackbar('Test duplicated successfully');
        fetchTests();
      }
    } catch {
      showSnackbar('Failed to duplicate test', 'error');
    }
  };
  
  // Preview test
  const handlePreviewTest = async (test) => {
    try {
      const response = await fetchWithAuth(`/api/mcq-tests/${test._id}/preview`);
      const data = await response.json();
      if (data.success) {
        setPreviewData(data.data?.test || data.test);
        setSelectedTest(test);
        setPreviewDialogOpen(true);
      }
    } catch {
      showSnackbar('Failed to load preview', 'error');
    }
  };
  
  // Live monitoring
  const handleLiveMonitor = async (test) => {
    try {
      setSelectedTest(test);
      setLiveStatus(null); // Reset before fetch
      const response = await fetchWithAuth(`/api/mcq-tests/${test._id}/live-status`);
      if (!response.ok) throw new Error(`Server returned ${response.status}`);
      const data = await response.json();
      if (data.success) {
        setLiveStatus(data.data?.liveStatus || data.liveStatus);
        setLiveMonitorDialogOpen(true); // Open dialog only on success
      } else {
        throw new Error(data.error || 'Failed to load live status');
      }
    } catch (err) {
      setLiveMonitorDialogOpen(false);
      showSnackbar(err?.message || 'Failed to load live status', 'error');
    }
  };
  
  // Refresh live status
  const refreshLiveStatus = async () => {
    if (!selectedTest) return;
    try {
      const response = await fetchWithAuth(`/api/mcq-tests/${selectedTest._id}/live-status`);
      if (!response.ok) throw new Error(`Server returned ${response.status}`);
      const data = await response.json();
      if (data.success) {
        setLiveStatus(data.data?.liveStatus || data.liveStatus);
      }
    } catch (err) {
      console.error('Failed to refresh live status:', err?.message);
      // Don't spam snackbar on polling failures, but log it
    }
  };
  
  // Export questions
  const handleExportQuestions = async (testId, testTitle) => {
    try {
      const response = await fetchWithAuth(`/api/mcq-tests/${testId}/export-questions?format=download`);
      const blob = await response.blob();
      
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `${testTitle.replace(/[^a-z0-9]/gi, '_')}_questions.json`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      
      showSnackbar('Questions exported successfully');
    } catch {
      showSnackbar('Failed to export questions', 'error');
    }
  };
  
  // Print results
  const handlePrintResults = async (test) => {
    try {
      const response = await fetchWithAuth(`/api/mcq-tests/${test._id}/print-results`);
      const data = await response.json();
      if (data.success) {
        setPrintData(data.data?.printData || data.printData);
        setSelectedTest(test);
        setPrintDialogOpen(true);
      }
    } catch {
      showSnackbar('Failed to load print data', 'error');
    }
  };
  
  // Import questions from JSON
  const [killAllLoading, setKillAllLoading] = useState(false);
  
  // Kill all MCQ tests on all devices (emergency)
  const handleKillAllMCQ = async () => {
    if (!window.confirm('This will force-close all MCQ test windows on ALL online devices. Are you sure?')) return;
    setKillAllLoading(true);
    try {
      const response = await fetchWithAuth('/api/mcq-tests/kill-all', { method: 'POST', body: JSON.stringify({}) });
      const data = await response.json();
      if (data.success) {
        showSnackbar(data.data?.message || 'All MCQ tests killed');
        fetchTests();
      } else {
        showSnackbar(data.error || 'Failed to kill MCQ tests', 'error');
      }
    } catch (err) {
      showSnackbar(err.message || 'Failed to kill MCQ tests', 'error');
    } finally {
      setKillAllLoading(false);
    }
  };
  
  const handleImportQuestions = async (file) => {
    try {
      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          const data = JSON.parse(e.target.result);
          const response = await fetchWithAuth('/api/mcq-tests/import-questions', { method: 'POST', body: JSON.stringify(data) });
          const result = await response.json();
          if (result.success) {
            const importData = result.data || result;
            showSnackbar(`Imported ${importData.importedCount || importData.questionsImported || 0} questions successfully`);
            fetchTests();
            setImportDialogOpen(false);
          }
        } catch {
          showSnackbar('Invalid JSON file', 'error');
        }
      };
      reader.readAsText(file);
    } catch {
      showSnackbar('Failed to import questions', 'error');
    }
  };
  
  const getStatusChip = (status) => {
    const statusConfig = {
      draft: { color: 'default', label: 'Draft' },
      published: { color: 'primary', label: 'Published' },
      active: { color: 'success', label: 'Active' },
      completed: { color: 'secondary', label: 'Completed' },
    };
    const config = statusConfig[status] || statusConfig.draft;
    return <Chip size="small" color={config.color} label={config.label} />;
  };
  
  return (
    <Box sx={{ p: { xs: 1.5, sm: 2, md: 3 } }}>
      {/* Header */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3, flexWrap: 'wrap', gap: 2 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: { xs: 1, sm: 2 } }}>
          <QuizIcon sx={{ fontSize: { xs: 24, sm: 32 }, color: 'primary.main' }} />
          <Typography variant="h4" sx={{ fontSize: { xs: '1.25rem', sm: '1.5rem', md: '2.125rem' } }}>MCQ Tests</Typography>
          <ContextualHelp tooltip="Learn how to create, assign, and monitor MCQ tests" />
        </Box>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          <Button
            variant="outlined"
            color="error"
            startIcon={<StopIcon />}
            onClick={handleKillAllMCQ}
            disabled={killAllLoading}
            size={isMobile ? 'small' : 'medium'}
          >
            {killAllLoading ? 'Killing...' : 'Kill All MCQ'}
          </Button>
          <Button
            variant="outlined"
            startIcon={<UploadIcon />}
            onClick={() => setImportDialogOpen(true)}
            size={isMobile ? 'small' : 'medium'}
          >
            Import
          </Button>
          <Button
            variant="contained"
            startIcon={<AddIcon />}
            onClick={() => setCreateDialogOpen(true)}
            size={isMobile ? 'small' : 'medium'}
          >
            Create Test
          </Button>
        </Box>
      </Box>
      
      {/* Tabs */}
      <Tabs value={tab} onChange={(e, v) => setTab(v)} sx={{ mb: 2 }} variant="scrollable" scrollButtons="auto">
        <Tab label="All Tests" />
        <Tab label="Active Tests" />
        <Tab label="Completed" />
      </Tabs>
      
      {loading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', p: 5 }}>
          <CircularProgress />
        </Box>
      ) : (
        <>
          {/* All Tests */}
          <TabPanel value={tab} index={0}>
            <TestsTable
              tests={tests}
              onEdit={(test) => { setSelectedTest(test); setCreateDialogOpen(true); }}
              onDelete={handleDeleteTest}
              onPublish={handlePublishTest}
              onAssign={handleOpenAssign}
              onStop={handleStopTest}
              onViewResults={handleViewResults}
              onViewAnalytics={handleViewAnalytics}
              onExport={handleExportResults}
              onDuplicate={handleDuplicateTest}
              onPreview={handlePreviewTest}
              onLiveMonitor={handleLiveMonitor}
              onPrint={handlePrintResults}
              onExportQuestions={handleExportQuestions}
              getStatusChip={getStatusChip}
            />
          </TabPanel>
          
          {/* Active Tests */}
          <TabPanel value={tab} index={1}>
            <TestsTable
              tests={tests.filter(t => t.status === 'active')}
              onEdit={(test) => { setSelectedTest(test); setCreateDialogOpen(true); }}
              onDelete={handleDeleteTest}
              onPublish={handlePublishTest}
              onAssign={handleOpenAssign}
              onStop={handleStopTest}
              onViewResults={handleViewResults}
              onViewAnalytics={handleViewAnalytics}
              onExport={handleExportResults}
              onDuplicate={handleDuplicateTest}
              onPreview={handlePreviewTest}
              onLiveMonitor={handleLiveMonitor}
              onPrint={handlePrintResults}
              onExportQuestions={handleExportQuestions}
              getStatusChip={getStatusChip}
            />
          </TabPanel>
          
          {/* Completed Tests */}
          <TabPanel value={tab} index={2}>
            <TestsTable
              tests={tests.filter(t => t.status === 'completed')}
              onEdit={(test) => { setSelectedTest(test); setCreateDialogOpen(true); }}
              onDelete={handleDeleteTest}
              onPublish={handlePublishTest}
              onAssign={handleOpenAssign}
              onStop={handleStopTest}
              onViewResults={handleViewResults}
              onViewAnalytics={handleViewAnalytics}
              onExport={handleExportResults}
              onDuplicate={handleDuplicateTest}
              onPreview={handlePreviewTest}
              onLiveMonitor={handleLiveMonitor}
              onPrint={handlePrintResults}
              onExportQuestions={handleExportQuestions}
              getStatusChip={getStatusChip}
            />
          </TabPanel>
        </>
      )}
      
      {/* Create/Edit Test Dialog */}
      <CreateTestDialog
        open={createDialogOpen}
        onClose={() => { setCreateDialogOpen(false); setSelectedTest(null); }}
        test={selectedTest}
        onSuccess={() => { fetchTests(); showSnackbar(selectedTest ? 'Test updated' : 'Test created'); }}
      />
      
      {/* Assign Test Dialog */}
      <AssignTestDialog
        open={assignDialogOpen}
        onClose={() => { setAssignDialogOpen(false); setSelectedTest(null); }}
        test={selectedTest}
        devices={devices}
        labs={labs}
        onSuccess={() => { fetchTests(); showSnackbar('Test assigned successfully'); }}
      />
      
      {/* Results Dialog */}
      <ResultsDialog
        open={resultsDialogOpen}
        onClose={() => { setResultsDialogOpen(false); setTestResults(null); setSelectedTest(null); }}
        test={selectedTest}
        results={testResults}
        onExport={handleExportResults}
        onRetest={handleRetest}
      />
      
      {/* Analytics Dialog */}
      <AnalyticsDialog
        open={analyticsDialogOpen}
        onClose={() => { setAnalyticsDialogOpen(false); setTestAnalytics(null); setSelectedTest(null); }}
        test={selectedTest}
        analytics={testAnalytics}
        loading={analyticsLoading}
        onRefresh={refreshAnalytics}
      />
      
      {/* Preview Dialog */}
      <PreviewDialog
        open={previewDialogOpen}
        onClose={() => { setPreviewDialogOpen(false); setPreviewData(null); setSelectedTest(null); }}
        test={selectedTest}
        previewData={previewData}
      />
      
      {/* Live Monitor Dialog */}
      <LiveMonitorDialog
        open={liveMonitorDialogOpen}
        onClose={() => { setLiveMonitorDialogOpen(false); setLiveStatus(null); setSelectedTest(null); }}
        test={selectedTest}
        liveStatus={liveStatus}
        onRefresh={refreshLiveStatus}
      />
      
      {/* Print Results Dialog */}
      <PrintResultsDialog
        open={printDialogOpen}
        onClose={() => { setPrintDialogOpen(false); setPrintData(null); setSelectedTest(null); }}
        test={selectedTest}
        printData={printData}
      />
      
      {/* Import Questions Dialog */}
      <ImportQuestionsDialog
        open={importDialogOpen}
        onClose={() => setImportDialogOpen(false)}
        onImport={handleImportQuestions}
      />
      
      {/* Snackbar */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={4000}
        onClose={() => setSnackbar({ ...snackbar, open: false })}
      >
        <Alert severity={snackbar.severity} onClose={() => setSnackbar({ ...snackbar, open: false })}>
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}

// Tests Table Component
function TestsTable({ tests, onEdit, onDelete, onPublish, onAssign, onStop, onViewResults, onViewAnalytics, onExport, onDuplicate, onPreview, onLiveMonitor, onPrint, onExportQuestions, getStatusChip }) {
  if (tests.length === 0) {
    return (
      <Paper sx={{ p: 4, textAlign: 'center' }}>
        <QuizIcon sx={{ fontSize: 48, color: 'text.secondary', mb: 2 }} />
        <Typography variant="h6" color="text.secondary">No tests found</Typography>
        <Typography variant="body2" color="text.secondary">Create your first MCQ test to get started</Typography>
      </Paper>
    );
  }
  
  return (
    <TableContainer component={Paper}>
      <Table>
        <TableHead>
          <TableRow>
            <TableCell>Title</TableCell>
            <TableCell>Subject</TableCell>
            <TableCell>Questions</TableCell>
            <TableCell>Duration</TableCell>
            <TableCell>Status</TableCell>
            <TableCell>Stats</TableCell>
            <TableCell align="right">Actions</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {tests.map((test) => (
            <TableRow key={test._id}>
              <TableCell>
                <Typography variant="subtitle2">{test.title}</Typography>
                <Typography variant="caption" color="text.secondary">
                  {test.description?.substring(0, 50)}
                </Typography>
              </TableCell>
              <TableCell>{test.subject || '-'}</TableCell>
              <TableCell>{test.questions?.length || 0}</TableCell>
              <TableCell>{test.settings?.duration || 30} min</TableCell>
              <TableCell>{getStatusChip(test.status)}</TableCell>
              <TableCell>
                {test.stats?.totalSessions > 0 ? (
                  <Box>
                    <Typography variant="caption" display="block">
                      {test.stats.completedSessions}/{test.stats.totalSessions} completed
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      Avg: {test.stats.averageScore?.toFixed(1) || 0}%
                    </Typography>
                  </Box>
                ) : (
                  <Typography variant="caption" color="text.secondary">No sessions</Typography>
                )}
              </TableCell>
              <TableCell align="right">
                <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                  {/* Preview - always available */}
                  <Tooltip title="Preview Test">
                    <IconButton size="small" onClick={() => onPreview(test)}>
                      <PreviewIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  
                  {test.status === 'draft' && (
                    <>
                      <Tooltip title="Edit">
                        <IconButton size="small" onClick={() => onEdit(test)}>
                          <EditIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="Publish">
                        <IconButton size="small" color="primary" onClick={() => onPublish(test._id)}>
                          <StartIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </>
                  )}
                  
                  {(test.status === 'published' || test.status === 'active') && (
                    <Tooltip title="Assign to Devices">
                      <IconButton size="small" color="primary" onClick={() => onAssign(test)}>
                        <AssignIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  )}
                  
                  {test.status === 'active' && (
                    <>
                      <Tooltip title="Live Monitor">
                        <IconButton size="small" color="warning" onClick={() => onLiveMonitor(test)}>
                          <LiveIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="Stop Test">
                        <IconButton size="small" color="error" onClick={() => onStop(test._id)}>
                          <StopIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </>
                  )}
                  
                  {/* Results & Analytics for non-draft tests */}
                  {test.status !== 'draft' && (
                    <>
                      <Tooltip title="View Results">
                        <IconButton size="small" onClick={() => onViewResults(test)}>
                          <ViewIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="Analytics">
                        <IconButton size="small" color="info" onClick={() => onViewAnalytics(test)}>
                          <AnalyticsIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="Export Results (CSV)">
                        <IconButton size="small" color="success" onClick={() => onExport(test._id, test.title)}>
                          <DownloadIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="Print Results">
                        <IconButton size="small" onClick={() => onPrint(test)}>
                          <PrintIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </>
                  )}
                  
                  {/* Duplicate - always available */}
                  <Tooltip title="Duplicate Test">
                    <IconButton size="small" onClick={() => onDuplicate(test)}>
                      <CopyIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  
                  {/* Export Questions */}
                  <Tooltip title="Export Questions (JSON)">
                    <IconButton size="small" onClick={() => onExportQuestions(test._id, test.title)}>
                      <UploadIcon fontSize="small" sx={{ transform: 'rotate(180deg)' }} />
                    </IconButton>
                  </Tooltip>
                  
                  {test.status !== 'active' && (
                    <Tooltip title="Delete">
                      <IconButton size="small" color="error" onClick={() => onDelete(test._id)}>
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  )}
                </Box>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

// Create/Edit Test Dialog
function CreateTestDialog({ open, onClose, test, onSuccess }) {
  const { showSnackbar } = useSnackbar();
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    subject: '',
    questions: [],
    settings: {
      duration: 30,
      shuffleQuestions: false,
      shuffleOptions: false,
      showResults: true,
      showCorrectAnswers: false,
      passingScore: 50,
      lockdownMode: true,
    }
  });
  const [currentQuestion, setCurrentQuestion] = useState({
    questionText: '',
    type: 'single',
    options: [{ id: 'opt_0', text: '' }, { id: 'opt_1', text: '' }],
    correctAnswers: [],
    points: 1,
  });
  const [saving, setSaving] = useState(false);
  const [questionTab, setQuestionTab] = useState(0);
  
  // Bulk import state
  const [bulkText, setBulkText] = useState('');
  const [bulkParseResult, setBulkParseResult] = useState(null);
  
  // AI generation state
  const [aiTopic, setAiTopic] = useState('');
  const [aiContent, setAiContent] = useState('');
  const [aiCount, setAiCount] = useState(5);
  const [aiDifficulty, setAiDifficulty] = useState('medium');
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiPreviewQuestions, setAiPreviewQuestions] = useState([]);
  
  useEffect(() => {
    if (test) {
      setFormData({
        title: test.title,
        description: test.description || '',
        subject: test.subject || '',
        questions: test.questions || [],
        settings: test.settings || {}
      });
    } else {
      // Use functional update to preserve any existing settings without
      // creating a dependency on `formData.settings` which can cause
      // repeated renders (infinite loop).
      setFormData((prev) => ({
        title: '',
        description: '',
        subject: '',
        questions: [],
        settings: prev.settings || {
          duration: 30,
          shuffleQuestions: false,
          shuffleOptions: false,
          showResults: true,
          showCorrectAnswers: false,
          passingScore: 50,
          lockdownMode: true,
          requireStudentInfo: {
            enabled: true,
            fields: ['name', 'rollNumber', 'email']
          }
        }
      }));
    }
    // Reset bulk/AI state when dialog opens
    setBulkText('');
    setBulkParseResult(null);
    setAiTopic('');
    setAiContent('');
    setAiPreviewQuestions([]);
  // intentionally exclude formData.settings to avoid update loop
  }, [test, open]);
  
  // Parse bulk text into questions
  const parseBulkText = () => {
    const lines = bulkText.trim().split('\n');
    const questions = [];
    let currentQ = null;
    
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      
      // Match question patterns: Q: or Q. or Q) or just number. or number)
      // Match option patterns: A) or A. or a) or - or * (for correct)
      const optionMatch = trimmed.match(/^([A-Ha-h])[.)]\s*(.+?)(\s*\*)?$/);
      const dashOptionMatch = trimmed.match(/^[-•]\s*(.+?)(\s*\*)?$/);
      
      if (optionMatch) {
        if (currentQ) {
          const optId = `opt_${currentQ.options.length}`;
          currentQ.options.push({ id: optId, text: optionMatch[2].trim() });
          if (optionMatch[3]) { // Has * marking as correct
            currentQ.correctAnswers.push(optId);
          }
        }
      } else if (dashOptionMatch) {
        if (currentQ) {
          const optId = `opt_${currentQ.options.length}`;
          currentQ.options.push({ id: optId, text: dashOptionMatch[1].trim() });
          if (dashOptionMatch[2]) {
            currentQ.correctAnswers.push(optId);
          }
        }
      } else if (trimmed.length > 10 || trimmed.endsWith('?')) {
        // Likely a new question
        if (currentQ && currentQ.options.length >= 2) {
          questions.push(currentQ);
        }
        currentQ = {
          _id: Date.now().toString() + '_' + questions.length,
          questionText: trimmed.replace(/^Q[:.)]?\s*/i, '').replace(/^\d+[.)]\s*/, ''),
          type: 'single',
          options: [],
          correctAnswers: [],
          points: 1
        };
      }
    }
    
    // Add last question
    if (currentQ && currentQ.options.length >= 2) {
      questions.push(currentQ);
    }
    
    setBulkParseResult({
      success: questions.length > 0,
      count: questions.length,
      questions,
      warnings: questions.filter(q => q.correctAnswers.length === 0).length > 0 
        ? 'Some questions have no correct answer marked. Use * after an option to mark it correct.' 
        : null
    });
  };
  
  const handleBulkImport = () => {
    if (bulkParseResult?.questions?.length > 0) {
      setFormData({
        ...formData,
        questions: [...formData.questions, ...bulkParseResult.questions]
      });
      setBulkText('');
      setBulkParseResult(null);
      setQuestionTab(1); // Switch to questions tab
    }
  };
  
  // AI Question Generation - generates locally using NLP
  const handleAiGenerate = async () => {
    if (!aiTopic && !aiContent) {
      showSnackbar('Please enter a topic or paste content', 'warning');
      return;
    }
    
    setAiGenerating(true);
    setAiPreviewQuestions([]);
    try {
      const response = await fetchWithAuth('/api/mcq-tests/generate-questions', {
        method: 'POST',
        body: JSON.stringify({
          topic: aiTopic,
          content: aiContent,
          count: aiCount,
          difficulty: aiDifficulty
        })
      });
      const data = await response.json();
      
      const questions = data.data?.questions || data.questions;
      if (data.success && questions?.length > 0) {
        // Show preview instead of directly adding
        setAiPreviewQuestions(questions);
      } else {
        showSnackbar('No questions generated. Try with more detailed content or a different topic.', 'warning');
      }
    } catch (error) {
      console.error('AI generation error:', error);
      showSnackbar('Question generation failed. Please ensure content is substantial enough for analysis.', 'error');
    }
    setAiGenerating(false);
  };
  
  // Add AI preview questions to test
  const handleAddAiQuestions = () => {
    if (aiPreviewQuestions.length > 0) {
      setFormData({
        ...formData,
        questions: [...formData.questions, ...aiPreviewQuestions]
      });
      setAiPreviewQuestions([]);
      setAiTopic('');
      setAiContent('');
      setQuestionTab(1); // Switch to questions tab
    }
  };
  
  // Remove a question from AI preview
  const handleRemoveAiPreviewQuestion = (index) => {
    setAiPreviewQuestions(prev => prev.filter((_, i) => i !== index));
  };
  
  const handleAddOption = () => {
    setCurrentQuestion({
      ...currentQuestion,
      options: [
        ...currentQuestion.options,
        { id: `opt_${currentQuestion.options.length}`, text: '' }
      ]
    });
  };
  
  const handleRemoveOption = (index) => {
    const newOptions = currentQuestion.options.filter((_, i) => i !== index);
    const removedId = currentQuestion.options[index].id;
    setCurrentQuestion({
      ...currentQuestion,
      options: newOptions,
      correctAnswers: currentQuestion.correctAnswers.filter(a => a !== removedId)
    });
  };
  
  const handleOptionChange = (index, value) => {
    const newOptions = [...currentQuestion.options];
    newOptions[index].text = value;
    setCurrentQuestion({ ...currentQuestion, options: newOptions });
  };
  
  const handleCorrectToggle = (optionId) => {
    const { correctAnswers, type } = currentQuestion;
    if (type === 'single') {
      setCurrentQuestion({ ...currentQuestion, correctAnswers: [optionId] });
    } else {
      if (correctAnswers.includes(optionId)) {
        setCurrentQuestion({
          ...currentQuestion,
          correctAnswers: correctAnswers.filter(a => a !== optionId)
        });
      } else {
        setCurrentQuestion({
          ...currentQuestion,
          correctAnswers: [...correctAnswers, optionId]
        });
      }
    }
  };
  
  const handleAddQuestion = () => {
    if (!currentQuestion.questionText.trim()) {
      showSnackbar('Please enter question text', 'warning');
      return;
    }
    if (currentQuestion.options.filter(o => o.text.trim()).length < 2) {
      showSnackbar('Please add at least 2 options', 'warning');
      return;
    }
    if (currentQuestion.correctAnswers.length === 0) {
      showSnackbar('Please select at least one correct answer', 'warning');
      return;
    }
    
    setFormData({
      ...formData,
      questions: [...formData.questions, { ...currentQuestion, _id: Date.now().toString() }]
    });
    
    setCurrentQuestion({
      questionText: '',
      type: 'single',
      options: [{ id: 'opt_0', text: '' }, { id: 'opt_1', text: '' }],
      correctAnswers: [],
      points: 1,
    });
    setQuestionTab(0);
  };
  
  const handleRemoveQuestion = (index) => {
    setFormData({
      ...formData,
      questions: formData.questions.filter((_, i) => i !== index)
    });
  };
  
  const handleSave = async () => {
    if (!formData.title.trim()) {
      showSnackbar('Please enter a title', 'warning');
      return;
    }
    if (formData.questions.length === 0) {
      showSnackbar('Please add at least one question', 'warning');
      return;
    }
    
    setSaving(true);
    try {
      if (test) {
        const res = await fetchWithAuth(`/api/mcq-tests/${test._id}`, { method: 'PUT', body: JSON.stringify(formData) });
        if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || 'Failed to save test'); }
      } else {
        const res = await fetchWithAuth('/api/mcq-tests', { method: 'POST', body: JSON.stringify(formData) });
        if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || 'Failed to save test'); }
      }
      onSuccess();
      onClose();
    } catch (error) {
      showSnackbar(error.message || 'Failed to save test', 'error');
    } finally {
      setSaving(false);
    }
  };
  
  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth fullScreen={useMediaQuery("(max-width:600px)")}>
      <DialogTitle>{test ? 'Edit Test' : 'Create New Test'}</DialogTitle>
      <DialogContent>
        <Tabs value={questionTab} onChange={(e, v) => setQuestionTab(v)} sx={{ mb: 2 }} variant="scrollable" scrollButtons="auto">
          <Tab label="Test Details" />
          <Tab label={`Questions (${formData.questions.length})`} />
          <Tab label="⚡ Bulk Import" />
          <Tab label="🤖 AI Generate" />
          <Tab label="Settings" />
        </Tabs>
        
        {/* Test Details Tab */}
        {questionTab === 0 && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 2 }}>
            <TextField
              label="Title"
              value={formData.title}
              onChange={(e) => setFormData({ ...formData, title: e.target.value })}
              fullWidth
              required
            />
            <TextField
              label="Description"
              value={formData.description}
              onChange={(e) => setFormData({ ...formData, description: e.target.value })}
              fullWidth
              multiline
              rows={2}
            />
            <TextField
              label="Subject"
              value={formData.subject}
              onChange={(e) => setFormData({ ...formData, subject: e.target.value })}
              fullWidth
            />
          </Box>
        )}
        
        {/* Questions Tab */}
        {questionTab === 1 && (
          <Box sx={{ mt: 2 }}>
            {/* Existing Questions */}
            {formData.questions.length > 0 && (
              <Box sx={{ mb: 3 }}>
                <Typography variant="subtitle2" sx={{ mb: 1 }}>Added Questions</Typography>
                {formData.questions.map((q, idx) => (
                  <Paper key={q._id} sx={{ p: 2, mb: 1, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Box>
                      <Typography variant="body2">
                        {idx + 1}. {q.questionText.substring(0, 60)}{q.questionText.length > 60 ? '...' : ''}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {q.options.length} options • {q.points} point(s)
                      </Typography>
                    </Box>
                    <IconButton size="small" color="error" onClick={() => handleRemoveQuestion(idx)}>
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  </Paper>
                ))}
              </Box>
            )}
            
            <Divider sx={{ my: 2 }} />
            
            {/* Add New Question */}
            <Typography variant="subtitle2" sx={{ mb: 2 }}>Add New Question</Typography>
            <TextField
              label="Question Text"
              value={currentQuestion.questionText}
              onChange={(e) => setCurrentQuestion({ ...currentQuestion, questionText: e.target.value })}
              fullWidth
              multiline
              rows={2}
              sx={{ mb: 2 }}
            />
            
            <Box sx={{ display: 'flex', gap: 2, mb: 2 }}>
              <FormControl sx={{ minWidth: 150 }}>
                <InputLabel>Type</InputLabel>
                <Select
                  value={currentQuestion.type}
                  label="Type"
                  onChange={(e) => setCurrentQuestion({ ...currentQuestion, type: e.target.value, correctAnswers: [] })}
                >
                  <MenuItem value="single">Single Choice</MenuItem>
                  <MenuItem value="multiple">Multiple Choice</MenuItem>
                </Select>
              </FormControl>
              <TextField
                label="Points"
                type="number"
                value={currentQuestion.points}
                onChange={(e) => setCurrentQuestion({ ...currentQuestion, points: parseInt(e.target.value) || 1 })}
                sx={{ width: 100 }}
              />
            </Box>
            
            <Typography variant="body2" sx={{ mb: 1 }}>
              Options (click checkbox to mark correct answer{currentQuestion.type === 'multiple' ? 's' : ''})
            </Typography>
            
            {currentQuestion.options.map((opt, idx) => (
              <Box key={opt.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                <FormControlLabel
                  control={
                    <Switch
                      checked={currentQuestion.correctAnswers.includes(opt.id)}
                      onChange={() => handleCorrectToggle(opt.id)}
                      color="success"
                    />
                  }
                  label=""
                />
                <TextField
                  size="small"
                  placeholder={`Option ${idx + 1}`}
                  value={opt.text}
                  onChange={(e) => handleOptionChange(idx, e.target.value)}
                  fullWidth
                />
                {currentQuestion.options.length > 2 && (
                  <IconButton size="small" onClick={() => handleRemoveOption(idx)}>
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                )}
              </Box>
            ))}
            
            <Box sx={{ display: 'flex', gap: 2, mt: 2 }}>
              <Button variant="outlined" size="small" onClick={handleAddOption}>
                Add Option
              </Button>
              <Button variant="contained" size="small" onClick={handleAddQuestion}>
                Add Question
              </Button>
            </Box>
          </Box>
        )}
        
        {/* Bulk Import Tab */}
        {questionTab === 2 && (
          <Box sx={{ mt: 2 }}>
            <Alert severity="info" sx={{ mb: 2 }}>
              <Typography variant="subtitle2" gutterBottom>Quick Format Guide:</Typography>
              <Typography variant="body2" component="div">
                • Each question on its own line (or start with Q: or 1.)<br/>
                • Options: A) Option text, B) Option text, etc.<br/>
                • Mark correct answer with <strong>*</strong> at the end: B) Correct answer *<br/>
                • Leave a blank line between questions
              </Typography>
            </Alert>
            
            <TextField
              label="Paste your questions here"
              value={bulkText}
              onChange={(e) => { setBulkText(e.target.value); setBulkParseResult(null); }}
              fullWidth
              multiline
              rows={12}
              placeholder={`Example:

What is the capital of France?
A) London
B) Paris *
C) Berlin
D) Madrid

What is 2 + 2?
A) 3
B) 4 *
C) 5
D) 6`}
              sx={{ mb: 2, fontFamily: 'monospace' }}
            />
            
            <Box sx={{ display: 'flex', gap: 2, alignItems: 'center' }}>
              <Button 
                variant="outlined" 
                onClick={parseBulkText}
                disabled={!bulkText.trim()}
              >
                Parse Questions
              </Button>
              
              {bulkParseResult && (
                <>
                  {bulkParseResult.success ? (
                    <Alert severity="success" sx={{ flex: 1 }}>
                      Found {bulkParseResult.count} questions
                      {bulkParseResult.warnings && (
                        <Typography variant="caption" display="block" color="warning.main">
                          ⚠️ {bulkParseResult.warnings}
                        </Typography>
                      )}
                    </Alert>
                  ) : (
                    <Alert severity="error" sx={{ flex: 1 }}>
                      No valid questions found. Check the format.
                    </Alert>
                  )}
                  
                  {bulkParseResult.success && (
                    <Button 
                      variant="contained" 
                      color="success"
                      onClick={handleBulkImport}
                    >
                      Import {bulkParseResult.count} Questions
                    </Button>
                  )}
                </>
              )}
            </Box>
            
            {bulkParseResult?.questions?.length > 0 && (
              <Box sx={{ mt: 3, maxHeight: 300, overflow: 'auto' }}>
                <Typography variant="subtitle2" gutterBottom>Preview:</Typography>
                {bulkParseResult.questions.map((q, idx) => (
                  <Paper key={idx} sx={{ p: 1.5, mb: 1, bgcolor: 'grey.50' }} variant="outlined">
                    <Typography variant="body2" fontWeight={500}>
                      {idx + 1}. {q.questionText}
                    </Typography>
                    <Box sx={{ pl: 2, mt: 0.5 }}>
                      {q.options.map((opt, optIdx) => (
                        <Typography 
                          key={opt.id} 
                          variant="caption" 
                          display="block"
                          sx={{ 
                            color: q.correctAnswers.includes(opt.id) ? 'success.main' : 'text.secondary',
                            fontWeight: q.correctAnswers.includes(opt.id) ? 600 : 400
                          }}
                        >
                          {String.fromCharCode(65 + optIdx)}) {opt.text} {q.correctAnswers.includes(opt.id) && '✓'}
                        </Typography>
                      ))}
                    </Box>
                  </Paper>
                ))}
              </Box>
            )}
          </Box>
        )}
        
        {/* AI Generate Tab */}
        {questionTab === 3 && (
          <Box sx={{ mt: 2 }}>
            <Alert severity="info" sx={{ mb: 2 }}>
              📚 <strong>Upload your Syllabus or Course Content</strong> — AI will generate relevant MCQ questions automatically!
            </Alert>
            
            <TextField
              label="Subject / Topic"
              value={aiTopic}
              onChange={(e) => setAiTopic(e.target.value)}
              fullWidth
              placeholder="e.g., Biology - Chapter 5, Computer Science Unit 3, History - World War II"
              sx={{ mb: 2 }}
            />
            
            <Box sx={{ mb: 2, p: 2, border: '2px dashed #1976d2', borderRadius: 2, bgcolor: '#f5f9ff' }}>
              <Typography variant="subtitle2" color="primary" gutterBottom>
                📄 Upload Syllabus / Notes File
              </Typography>
              <input
                type="file"
                accept=".txt,.md,.csv"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    const reader = new FileReader();
                    reader.onload = (event) => {
                      setAiContent(event.target.result);
                    };
                    reader.readAsText(file);
                  }
                }}
                style={{ marginBottom: 8 }}
              />
              <Typography variant="caption" color="text.secondary" display="block">
                Supports: .txt, .md files (paste content below for other formats)
              </Typography>
            </Box>
            
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              Or paste your syllabus / course content directly:
            </Typography>
            
            <TextField
              label="Syllabus / Course Content"
              value={aiContent}
              onChange={(e) => setAiContent(e.target.value)}
              fullWidth
              multiline
              rows={10}
              placeholder={`Paste your syllabus, textbook content, or notes here...

Example:
Unit 1: Cell Biology
- Cell structure and organelles
- Mitosis and Meiosis
- DNA replication

Unit 2: Genetics
- Mendel's laws
- Chromosomes and genes
- Genetic disorders`}
              sx={{ mb: 2 }}
            />
            
            <Box sx={{ display: 'flex', gap: 2, mb: 2 }}>
              <TextField
                label="Number of Questions"
                type="number"
                value={aiCount}
                onChange={(e) => setAiCount(Math.min(20, Math.max(1, parseInt(e.target.value) || 5)))}
                sx={{ width: 150 }}
                inputProps={{ min: 1, max: 20 }}
              />
              <FormControl sx={{ minWidth: 150 }}>
                <InputLabel>Difficulty</InputLabel>
                <Select
                  value={aiDifficulty}
                  label="Difficulty"
                  onChange={(e) => setAiDifficulty(e.target.value)}
                >
                  <MenuItem value="easy">Easy</MenuItem>
                  <MenuItem value="medium">Medium</MenuItem>
                  <MenuItem value="hard">Hard</MenuItem>
                </Select>
              </FormControl>
            </Box>
            
            <Button
              variant="contained"
              onClick={handleAiGenerate}
              disabled={aiGenerating || (!aiTopic && !aiContent)}
              startIcon={aiGenerating ? <CircularProgress size={16} /> : null}
              sx={{ alignSelf: 'flex-start' }}
            >
              {aiGenerating ? 'Generating...' : `🤖 Generate ${aiCount} Questions`}
            </Button>
            
            <Alert severity="info" sx={{ mt: 2 }}>
              <Typography variant="subtitle2" gutterBottom>🚀 Powered by Google Gemini AI (Free)</Typography>
              <Typography variant="body2" component="div">
                • <strong>Syllabus Upload:</strong> Upload your course syllabus and get questions covering all topics<br/>
                • <strong>Chapter Content:</strong> Paste textbook paragraphs for detailed, accurate questions<br/>
                • <strong>Topic-based:</strong> Just enter a topic name for general questions<br/>
                • AI generates plausible wrong answers and explanations automatically
              </Typography>
            </Alert>
            
            {/* AI Generated Questions Preview */}
            {aiPreviewQuestions.length > 0 && (
              <Paper elevation={2} sx={{ mt: 3, p: 2, bgcolor: '#f8f9fa', border: '2px solid #2e7d32' }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                  <Typography variant="h6" color="success.main">
                    ✅ Generated {aiPreviewQuestions.length} Questions
                  </Typography>
                  <Box sx={{ display: 'flex', gap: 1 }}>
                    <Button 
                      variant="outlined" 
                      color="error" 
                      size="small"
                      onClick={() => setAiPreviewQuestions([])}
                    >
                      Discard All
                    </Button>
                    <Button 
                      variant="contained" 
                      color="success"
                      onClick={handleAddAiQuestions}
                    >
                      Add All to Test
                    </Button>
                  </Box>
                </Box>
                
                {aiPreviewQuestions.map((q, idx) => (
                  <Paper key={idx} sx={{ p: 2, mb: 1, position: 'relative' }}>
                    <IconButton
                      size="small"
                      color="error"
                      onClick={() => handleRemoveAiPreviewQuestion(idx)}
                      sx={{ position: 'absolute', top: 8, right: 8 }}
                    >
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                    <Typography variant="subtitle2" color="primary" gutterBottom>
                      Question {idx + 1}
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: 500, mb: 1 }}>
                      {q.questionText}
                    </Typography>
                    <Box sx={{ pl: 2 }}>
                      {q.options.map((opt, optIdx) => (
                        <Typography 
                          key={optIdx} 
                          variant="body2" 
                          sx={{ 
                            color: q.correctAnswers.includes(opt.id) ? 'success.main' : 'text.secondary',
                            fontWeight: q.correctAnswers.includes(opt.id) ? 600 : 400
                          }}
                        >
                          {String.fromCharCode(65 + optIdx)}) {opt.text} 
                          {q.correctAnswers.includes(opt.id) && ' ✓'}
                        </Typography>
                      ))}
                    </Box>
                  </Paper>
                ))}
              </Paper>
            )}
          </Box>
        )}
        
        {/* Settings Tab */}
        {questionTab === 4 && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, mt: 2 }}>
            <TextField
              label="Duration (minutes)"
              type="number"
              value={formData.settings.duration}
              onChange={(e) => setFormData({
                ...formData,
                settings: { ...formData.settings, duration: parseInt(e.target.value) || 30 }
              })}
            />
            <TextField
              label="Passing Score (%)"
              type="number"
              value={formData.settings.passingScore}
              onChange={(e) => setFormData({
                ...formData,
                settings: { ...formData.settings, passingScore: parseInt(e.target.value) || 50 }
              })}
            />
            <FormControlLabel
              control={
                <Switch
                  checked={formData.settings.lockdownMode}
                  onChange={(e) => setFormData({
                    ...formData,
                    settings: { ...formData.settings, lockdownMode: e.target.checked }
                  })}
                />
              }
              label="Lockdown Mode (prevent switching apps)"
            />
            <FormControlLabel
              control={
                <Switch
                  checked={formData.settings.shuffleQuestions}
                  onChange={(e) => setFormData({
                    ...formData,
                    settings: { ...formData.settings, shuffleQuestions: e.target.checked }
                  })}
                />
              }
              label="Shuffle Questions"
            />
            <FormControlLabel
              control={
                <Switch
                  checked={formData.settings.shuffleOptions}
                  onChange={(e) => setFormData({
                    ...formData,
                    settings: { ...formData.settings, shuffleOptions: e.target.checked }
                  })}
                />
              }
              label="Shuffle Options"
            />
            <FormControlLabel
              control={
                <Switch
                  checked={formData.settings.showResults}
                  onChange={(e) => setFormData({
                    ...formData,
                    settings: { ...formData.settings, showResults: e.target.checked }
                  })}
                />
              }
              label="Show Results to Students"
            />
            <FormControlLabel
              control={
                <Switch
                  checked={formData.settings.showCorrectAnswers}
                  onChange={(e) => setFormData({
                    ...formData,
                    settings: { ...formData.settings, showCorrectAnswers: e.target.checked }
                  })}
                />
              }
              label="Show Correct Answers After Submission"
            />
            
            <Divider sx={{ my: 2 }} />
            <Typography variant="subtitle2" gutterBottom>Advanced Settings</Typography>
            
            <FormControlLabel
              control={
                <Switch
                  checked={formData.settings.negativeMarking?.enabled || false}
                  onChange={(e) => setFormData({
                    ...formData,
                    settings: { 
                      ...formData.settings, 
                      negativeMarking: { 
                        ...(formData.settings.negativeMarking || {}),
                        enabled: e.target.checked,
                        percentage: formData.settings.negativeMarking?.percentage || 25
                      }
                    }
                  })}
                />
              }
              label="Enable Negative Marking"
            />
            
            {formData.settings.negativeMarking?.enabled && (
              <TextField
                label="Negative Marking Percentage"
                type="number"
                value={formData.settings.negativeMarking?.percentage || 25}
                onChange={(e) => setFormData({
                  ...formData,
                  settings: { 
                    ...formData.settings, 
                    negativeMarking: { 
                      ...formData.settings.negativeMarking,
                      percentage: parseInt(e.target.value) || 25
                    }
                  }
                })}
                helperText="Percentage of points deducted for wrong answers"
                sx={{ ml: 4 }}
              />
            )}
            
            <FormControlLabel
              control={
                <Switch
                  checked={formData.settings.requireStudentInfo?.enabled || false}
                  onChange={(e) => setFormData({
                    ...formData,
                    settings: { 
                      ...formData.settings, 
                      requireStudentInfo: { 
                        ...(formData.settings.requireStudentInfo || {}),
                        enabled: e.target.checked
                      }
                    }
                  })}
                />
              }
              label="Require Student Info Before Test"
            />
            
            {formData.settings.requireStudentInfo?.enabled && (
              <Box sx={{ ml: 4, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                <FormControlLabel
                  control={
                    <Checkbox
                      checked={formData.settings.requireStudentInfo?.fields?.includes('name') !== false}
                      disabled
                    />
                  }
                  label="Name (required)"
                />
                <FormControlLabel
                  control={
                    <Checkbox
                      checked={formData.settings.requireStudentInfo?.fields?.includes('rollNumber') || false}
                      onChange={(e) => {
                        const fields = formData.settings.requireStudentInfo?.fields || ['name'];
                        setFormData({
                          ...formData,
                          settings: { 
                            ...formData.settings, 
                            requireStudentInfo: { 
                              ...formData.settings.requireStudentInfo,
                              fields: e.target.checked 
                                ? [...fields, 'rollNumber'] 
                                : fields.filter(f => f !== 'rollNumber')
                            }
                          }
                        });
                      }}
                    />
                  }
                  label="Roll Number"
                />
                <FormControlLabel
                  control={
                    <Checkbox
                      checked={formData.settings.requireStudentInfo?.fields?.includes('email') || false}
                      onChange={(e) => {
                        const fields = formData.settings.requireStudentInfo?.fields || ['name'];
                        setFormData({
                          ...formData,
                          settings: { 
                            ...formData.settings, 
                            requireStudentInfo: { 
                              ...formData.settings.requireStudentInfo,
                              fields: e.target.checked 
                                ? [...fields, 'email'] 
                                : fields.filter(f => f !== 'email')
                            }
                          }
                        });
                      }}
                    />
                  }
                  label="Email"
                />
              </Box>
            )}
            
            <FormControlLabel
              control={
                <Switch
                  checked={formData.settings.showInstructions || false}
                  onChange={(e) => setFormData({
                    ...formData,
                    settings: { ...formData.settings, showInstructions: e.target.checked }
                  })}
                />
              }
              label="Show Instructions Before Test"
            />
            
            {formData.settings.showInstructions && (
              <TextField
                label="Instructions"
                value={formData.instructions || ''}
                onChange={(e) => setFormData({ ...formData, instructions: e.target.value })}
                fullWidth
                multiline
                rows={4}
                placeholder="Enter instructions to show students before starting the test..."
                sx={{ mt: 1 }}
              />
            )}
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button onClick={handleSave} variant="contained" disabled={saving}>
          {saving ? <CircularProgress size={20} /> : (test ? 'Update' : 'Create')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// Assign Test Dialog
function AssignTestDialog({ open, onClose, test, devices, labs, onSuccess }) {
  const { showSnackbar } = useSnackbar();
  const [selectedDevices, setSelectedDevices] = useState([]);
  const [selectedLabs, setSelectedLabs] = useState([]);
  const [startImmediately, setStartImmediately] = useState(true);
  const [assigning, setAssigning] = useState(false);
  const [filterLab, setFilterLab] = useState('all');

  // Online devices only
  const onlineDevices = useMemo(() => devices.filter(d => d.isOnline), [devices]);
  
  // Filtered devices based on selected lab filter
  const filteredDevices = useMemo(() => {
    if (filterLab === 'all') return onlineDevices;
    return onlineDevices.filter(d => {
      const deviceLab = d.lab || d.labId || d.labName || '';
      const labObj = labs.find(l => l._id === filterLab);
      if (!labObj) return false;
      return deviceLab === labObj._id || deviceLab === labObj.name || d.lab === labObj.name;
    });
  }, [onlineDevices, filterLab, labs]);
  
  const handleAssign = async () => {
    if (selectedDevices.length === 0 && selectedLabs.length === 0) {
      showSnackbar('Please select at least one device or lab', 'warning');
      return;
    }
    
    setAssigning(true);
    try {
      const res = await fetchWithAuth(`/api/mcq-tests/${test._id}/assign`, {
        method: 'POST',
        body: JSON.stringify({
          deviceIds: selectedDevices,
          labIds: selectedLabs,
          startImmediately
        })
      });
      if (!res.ok) { const err = await res.json().catch(() => ({})); throw new Error(err.error || 'Failed to assign test'); }
      onSuccess();
      onClose();
    } catch (error) {
      showSnackbar(error.message || 'Failed to assign test', 'error');
    } finally {
      setAssigning(false);
    }
  };

  // Select all online devices (respects current lab filter)
  const handleSelectAll = () => {
    setSelectedDevices(filteredDevices.map(d => d._id));
  };

  // Deselect all devices
  const handleDeselectAll = () => {
    setSelectedDevices([]);
  };

  // Select all labs
  const handleSelectAllLabs = () => {
    setSelectedLabs(labs.map(l => l._id));
  };

  // Deselect all labs
  const handleDeselectAllLabs = () => {
    setSelectedLabs([]);
  };
  
  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Assign Test: {test?.title}</DialogTitle>
      <DialogContent>
        <Box sx={{ mt: 2 }}>
          {/* Labs Selection */}
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
            <Typography variant="subtitle2">Select Labs</Typography>
            <Box>
              <Button size="small" onClick={handleSelectAllLabs} disabled={labs.length === 0}>
                Select All
              </Button>
              <Button size="small" onClick={handleDeselectAllLabs} disabled={selectedLabs.length === 0}>
                Clear
              </Button>
            </Box>
          </Box>
          <FormControl fullWidth sx={{ mb: 2 }}>
            <Select
              multiple
              value={selectedLabs}
              onChange={(e) => setSelectedLabs(e.target.value)}
              displayEmpty
              renderValue={(selected) => selected.length === 0 ? (
                <Typography color="text.secondary" variant="body2">Select labs to assign...</Typography>
              ) : (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                  {selected.map((id) => {
                    const lab = labs.find(l => l._id === id);
                    return <Chip key={id} label={lab?.name || id} size="small" color="primary" />;
                  })}
                </Box>
              )}
            >
              {labs.map((lab) => (
                <MenuItem key={lab._id} value={lab._id}>{lab.name}</MenuItem>
              ))}
            </Select>
          </FormControl>
          
          {/* Device Selection with Lab Filter */}
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
            <Typography variant="subtitle2">
              Select Individual Devices ({selectedDevices.length}/{filteredDevices.length} selected)
            </Typography>
            <Box>
              <Button size="small" onClick={handleSelectAll} disabled={filteredDevices.length === 0}>
                Select All
              </Button>
              <Button size="small" onClick={handleDeselectAll} disabled={selectedDevices.length === 0}>
                Clear
              </Button>
            </Box>
          </Box>
          
          {/* Lab filter for devices */}
          {labs.length > 0 && (
            <FormControl size="small" sx={{ mb: 1, minWidth: 180 }}>
              <Select
                value={filterLab}
                onChange={(e) => setFilterLab(e.target.value)}
                size="small"
              >
                <MenuItem value="all">All Labs ({onlineDevices.length} online)</MenuItem>
                {labs.map((lab) => {
                  const count = onlineDevices.filter(d => {
                    const deviceLab = d.lab || d.labId || d.labName || '';
                    return deviceLab === lab._id || deviceLab === lab.name || d.lab === lab.name;
                  }).length;
                  return (
                    <MenuItem key={lab._id} value={lab._id}>
                      {lab.name} ({count} online)
                    </MenuItem>
                  );
                })}
              </Select>
            </FormControl>
          )}
          
          <FormControl fullWidth sx={{ mb: 2 }}>
            <Select
              multiple
              value={selectedDevices}
              onChange={(e) => setSelectedDevices(e.target.value)}
              displayEmpty
              renderValue={(selected) => selected.length === 0 ? (
                <Typography color="text.secondary" variant="body2">Select devices to assign...</Typography>
              ) : (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
                  {selected.map((id) => {
                    const device = devices.find(d => d._id === id);
                    return <Chip key={id} label={device?.name || id} size="small" color="secondary" />;
                  })}
                </Box>
              )}
              MenuProps={{ PaperProps: { sx: { maxHeight: 300 } } }}
            >
              {filteredDevices.map((device) => (
                <MenuItem key={device._id} value={device._id}>
                  <Checkbox checked={selectedDevices.includes(device._id)} size="small" />
                  {device.name} {device.ip ? `(${device.ip})` : ''} {device.lab ? `— ${device.lab}` : ''}
                </MenuItem>
              ))}
              {filteredDevices.length === 0 && (
                <MenuItem disabled>
                  <Typography variant="body2" color="text.secondary">No online devices {filterLab !== 'all' ? 'in this lab' : ''}</Typography>
                </MenuItem>
              )}
            </Select>
          </FormControl>
          
          <FormControlLabel
            control={
              <Switch
                checked={startImmediately}
                onChange={(e) => setStartImmediately(e.target.checked)}
              />
            }
            label="Start test immediately after assignment"
          />
          
          {test?.settings?.lockdownMode && (
            <Alert severity="info" sx={{ mt: 2 }}>
              <strong>Lockdown Mode enabled:</strong> Students will not be able to switch applications during the test.
            </Alert>
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button onClick={handleAssign} variant="contained" disabled={assigning}>
          {assigning ? <CircularProgress size={20} /> : 'Assign Test'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// Results Dialog
function ResultsDialog({ open, onClose, test, results, onExport, onRetest }) {
  const [selectedDevices, setSelectedDevices] = useState([]);
  const [reviewSession, setReviewSession] = useState(null);
  const [reviewData, setReviewData] = useState(null);
  const [loadingReview, setLoadingReview] = useState(false);
  
  if (!results) return null;
  
  const sessions = results.sessions || [];
  const passCount = sessions.filter(s => s.passed).length;
  const failCount = sessions.filter(s => s.status === 'completed' && !s.passed).length;
  const avgScore = sessions.length > 0
    ? sessions.reduce((acc, s) => acc + (s.score?.percentage || 0), 0) / sessions.length
    : 0;
  
  const handleSelectDevice = (deviceId) => {
    setSelectedDevices(prev => 
      prev.includes(deviceId) 
        ? prev.filter(id => id !== deviceId)
        : [...prev, deviceId]
    );
  };
  
  const handleSelectAllFailed = () => {
    const failedDeviceIds = sessions
      .filter(s => s.status === 'completed' && !s.passed)
      .map(s => s.deviceId || s._id);
    setSelectedDevices(failedDeviceIds);
  };
  
  const handleViewAnswers = async (session) => {
    setReviewSession(session);
    setLoadingReview(true);
    try {
      const response = await fetchWithAuth(`/api/mcq-tests/session/${session._id}/review`);
      const data = await response.json();
      if (data.success) {
        setReviewData(data.data || data);
      }
    } catch (error) {
      console.error('Failed to load review:', error);
    }
    setLoadingReview(false);
  };
  
  const handleCloseReview = () => {
    setReviewSession(null);
    setReviewData(null);
  };
  
  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth fullScreen={useMediaQuery("(max-width:600px)")}>
      <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>Test Results: {test?.title}</span>
        <Box>
          <Tooltip title="Export to CSV">
            <IconButton onClick={() => onExport(test?._id, test?.title)} color="success">
              <DownloadIcon />
            </IconButton>
          </Tooltip>
        </Box>
      </DialogTitle>
      <DialogContent>
        {/* Summary Cards */}
        <Grid container spacing={2} sx={{ mb: 3, mt: 1 }}>
          <Grid item xs={6} sm={3}>
            <Card>
              <CardContent sx={{ textAlign: 'center', py: 2 }}>
                <Typography variant="h4" color="primary">{sessions.length}</Typography>
                <Typography variant="body2" color="text.secondary">Total Sessions</Typography>
              </CardContent>
            </Card>
          </Grid>
          <Grid item xs={6} sm={3}>
            <Card>
              <CardContent sx={{ textAlign: 'center', py: 2 }}>
                <Typography variant="h4" color="success.main">{passCount}</Typography>
                <Typography variant="body2" color="text.secondary">Passed</Typography>
              </CardContent>
            </Card>
          </Grid>
          <Grid item xs={6} sm={3}>
            <Card>
              <CardContent sx={{ textAlign: 'center', py: 2 }}>
                <Typography variant="h4" color="error.main">{failCount}</Typography>
                <Typography variant="body2" color="text.secondary">Failed</Typography>
              </CardContent>
            </Card>
          </Grid>
          <Grid item xs={6} sm={3}>
            <Card>
              <CardContent sx={{ textAlign: 'center', py: 2 }}>
                <Typography variant="h4">{avgScore.toFixed(1)}%</Typography>
                <Typography variant="body2" color="text.secondary">Average Score</Typography>
              </CardContent>
            </Card>
          </Grid>
        </Grid>
        
        {/* Retest Actions */}
        {selectedDevices.length > 0 && (
          <Alert 
            severity="info" 
            sx={{ mb: 2 }}
            action={
              <Button 
                color="inherit" 
                size="small"
                onClick={() => {
                  onRetest(test?._id, selectedDevices);
                  setSelectedDevices([]);
                }}
              >
                Allow Retest ({selectedDevices.length})
              </Button>
            }
          >
            {selectedDevices.length} device(s) selected for retest
          </Alert>
        )}
        
        {failCount > 0 && selectedDevices.length === 0 && (
          <Box sx={{ mb: 2 }}>
            <Button size="small" variant="outlined" onClick={handleSelectAllFailed}>
              Select All Failed Students
            </Button>
          </Box>
        )}
        
        {/* Results Table */}
        <TableContainer component={Paper}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell padding="checkbox">
                  <Checkbox
                    checked={selectedDevices.length === sessions.length && sessions.length > 0}
                    indeterminate={selectedDevices.length > 0 && selectedDevices.length < sessions.length}
                    onChange={() => {
                      if (selectedDevices.length === sessions.length) {
                        setSelectedDevices([]);
                      } else {
                        setSelectedDevices(sessions.map(s => s.deviceId || s._id));
                      }
                    }}
                  />
                </TableCell>
                <TableCell>Student Name</TableCell>
                <TableCell>Roll No / Email</TableCell>
                <TableCell>Status</TableCell>
                <TableCell>Score</TableCell>
                <TableCell>Time Spent</TableCell>
                <TableCell>Violations</TableCell>
                <TableCell>Completed</TableCell>
                <TableCell align="center">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {sessions.map((session) => (
                <TableRow 
                  key={session._id}
                  selected={selectedDevices.includes(session.deviceId || session._id)}
                >
                  <TableCell padding="checkbox">
                    <Checkbox
                      checked={selectedDevices.includes(session.deviceId || session._id)}
                      onChange={() => handleSelectDevice(session.deviceId || session._id)}
                    />
                  </TableCell>
                  <TableCell>
                    <Typography fontWeight="medium">
                      {session.studentInfo?.name || session.deviceName || '-'}
                    </Typography>
                  </TableCell>
                  <TableCell>
                    {session.studentInfo?.rollNumber && (
                      <Typography variant="body2">
                        {session.studentInfo.rollNumber}
                      </Typography>
                    )}
                    {session.studentInfo?.email && (
                      <Typography variant="caption" display="block" color="text.secondary">
                        {session.studentInfo.email}
                      </Typography>
                    )}
                    {!session.studentInfo?.rollNumber && !session.studentInfo?.email && '-'}
                  </TableCell>
                  <TableCell>
                    {session.passed ? (
                      <Chip icon={<PassIcon />} label="Passed" size="small" color="success" />
                    ) : session.status === 'completed' ? (
                      <Chip icon={<FailIcon />} label="Failed" size="small" color="error" />
                    ) : (
                      <Chip label={session.status} size="small" />
                    )}
                  </TableCell>
                  <TableCell>
                    {session.score ? (
                      <Box>
                        <Typography variant="body2" fontWeight="bold">
                          {session.score.percentage?.toFixed(1)}%
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {session.score.correct}/{session.score.total} correct
                        </Typography>
                      </Box>
                    ) : '-'}
                  </TableCell>
                  <TableCell>
                    {session.timeSpent ? (
                      `${Math.floor(session.timeSpent / 60)}:${(session.timeSpent % 60).toString().padStart(2, '0')}`
                    ) : '-'}
                  </TableCell>
                  <TableCell>
                    {session.violationCount > 0 ? (
                      <Chip
                        icon={<WarningIcon />}
                        label={session.violationCount}
                        size="small"
                        color="warning"
                      />
                    ) : '-'}
                  </TableCell>
                  <TableCell>
                    {session.completedAt ? new Date(session.completedAt).toLocaleString() : '-'}
                  </TableCell>
                  <TableCell align="center">
                    {session.status === 'completed' && (
                      <Tooltip title="View Answers">
                        <IconButton 
                          size="small" 
                          color="primary"
                          onClick={() => handleViewAnswers(session)}
                        >
                          <PreviewIcon />
                        </IconButton>
                      </Tooltip>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        
        {/* Answer Review Dialog */}
        <Dialog 
          open={!!reviewSession} 
          onClose={handleCloseReview} 
          maxWidth="md" 
          fullWidth
          fullScreen={useMediaQuery("(max-width:600px)")}
          sx={{ '& .MuiDialog-paper': { maxHeight: '90vh' } }}
        >
          <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Box>
              <Typography variant="h6">
                Answer Review: {reviewSession?.studentInfo?.name || reviewSession?.deviceName}
              </Typography>
              {reviewData?.summary && (
                <Typography variant="body2" color="text.secondary">
                  Score: {reviewData.summary.score?.percentage?.toFixed(1)}% • 
                  {reviewData.summary.correctCount}/{reviewData.summary.totalQuestions} correct
                </Typography>
              )}
            </Box>
            <IconButton onClick={handleCloseReview}>
              <CloseIcon />
            </IconButton>
          </DialogTitle>
          <DialogContent dividers>
            {loadingReview ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', p: 5 }}>
                <CircularProgress />
              </Box>
            ) : reviewData?.questions ? (
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {reviewData.questions.map((q) => (
                  <Card 
                    key={q.questionId} 
                    variant="outlined"
                    sx={{ 
                      borderLeft: 4,
                      borderLeftColor: !q.isAnswered ? 'warning.main' : q.isCorrect ? 'success.main' : 'error.main'
                    }}
                  >
                    <CardContent>
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 1 }}>
                        <Typography variant="subtitle2" color="text.secondary">
                          Question {q.index}
                        </Typography>
                        <Chip 
                          label={!q.isAnswered ? 'Unanswered' : q.isCorrect ? 'Correct' : 'Wrong'}
                          size="small"
                          color={!q.isAnswered ? 'warning' : q.isCorrect ? 'success' : 'error'}
                        />
                      </Box>
                      <Typography variant="body1" sx={{ mb: 2 }}>{q.questionText}</Typography>
                      {q.imageUrl && (
                        <Box sx={{ mb: 2 }}>
                          <img src={q.imageUrl} alt="Question" style={{ maxWidth: '100%', maxHeight: 200, borderRadius: 8 }} />
                        </Box>
                      )}
                      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        {q.options.map((opt, optIdx) => {
                          const isSelected = opt.isSelected;
                          const isCorrectOption = opt.isCorrect;
                          let bgColor = 'transparent';
                          let borderColor = 'divider';
                          
                          if (isCorrectOption) {
                            bgColor = 'success.50';
                            borderColor = 'success.main';
                          }
                          if (isSelected && !isCorrectOption) {
                            bgColor = 'error.50';
                            borderColor = 'error.main';
                          }
                          
                          return (
                            <Box 
                              key={opt.id}
                              sx={{ 
                                display: 'flex',
                                alignItems: 'center',
                                p: 1.5,
                                borderRadius: 1,
                                border: 2,
                                borderColor,
                                bgcolor: bgColor
                              }}
                            >
                              <Box 
                                sx={{ 
                                  width: 28, 
                                  height: 28, 
                                  borderRadius: '50%', 
                                  bgcolor: isCorrectOption ? 'success.main' : isSelected ? 'error.main' : 'grey.300',
                                  color: (isCorrectOption || isSelected) ? 'white' : 'text.primary',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontWeight: 600,
                                  fontSize: '0.875rem',
                                  mr: 1.5
                                }}
                              >
                                {String.fromCharCode(65 + optIdx)}
                              </Box>
                              <Typography sx={{ flex: 1 }}>{opt.text}</Typography>
                              {isCorrectOption && <PassIcon color="success" sx={{ ml: 1 }} />}
                              {isSelected && !isCorrectOption && <FailIcon color="error" sx={{ ml: 1 }} />}
                            </Box>
                          );
                        })}
                      </Box>
                      {q.explanation && (
                        <Alert severity="info" sx={{ mt: 2 }} icon={false}>
                          <Typography variant="subtitle2" gutterBottom>💡 Explanation</Typography>
                          <Typography variant="body2">{q.explanation}</Typography>
                        </Alert>
                      )}
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                        Points: {q.pointsEarned} / {q.points}
                      </Typography>
                    </CardContent>
                  </Card>
                ))}
              </Box>
            ) : (
              <Typography color="text.secondary">No review data available</Typography>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={handleCloseReview}>Close</Button>
          </DialogActions>
        </Dialog>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

// Analytics Dialog
function AnalyticsDialog({ open, onClose, test, analytics, loading, onRefresh }) {
  if (!open) return null;
  
  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth fullScreen={useMediaQuery("(max-width:600px)")}>
      <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <AnalyticsIcon color="primary" />
          Test Analytics: {test?.title}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          {analytics?.lastUpdated && (
            <Typography variant="caption" color="text.secondary">
              Updated: {new Date(analytics.lastUpdated).toLocaleTimeString()}
            </Typography>
          )}
          <IconButton onClick={onRefresh} disabled={loading} size="small">
            <RefreshIcon />
          </IconButton>
        </Box>
      </DialogTitle>
      <DialogContent>
        {loading ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', p: 5 }}>
            <CircularProgress />
          </Box>
        ) : analytics ? (
          <Box>
            {/* No data message */}
            {analytics.summary?.completed === 0 && (
              <Alert severity="info" sx={{ mb: 3 }}>
                No completed test sessions yet. Analytics will appear once students complete the test.
              </Alert>
            )}
            
            {/* Summary Stats */}
            <Typography variant="h6" sx={{ mb: 2 }}>Summary</Typography>
            <Grid container spacing={2} sx={{ mb: 2 }}>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5" color="primary">{analytics.summary?.totalAssigned || 0}</Typography>
                    <Typography variant="caption">Assigned</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5" color="warning.main">{analytics.summary?.inProgress || 0}</Typography>
                    <Typography variant="caption">In Progress</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5" color="info.main">{analytics.summary?.completed || 0}</Typography>
                    <Typography variant="caption">Completed</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5" color="success.main">{analytics.summary?.passed || 0}</Typography>
                    <Typography variant="caption">Passed</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5" color="error.main">{analytics.summary?.failed || 0}</Typography>
                    <Typography variant="caption">Failed</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5" color="warning.main">{analytics.summary?.totalViolations || 0}</Typography>
                    <Typography variant="caption">Violations</Typography>
                  </CardContent>
                </Card>
              </Grid>
            </Grid>
            <Grid container spacing={2} sx={{ mb: 4 }}>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5" color="success.main">{analytics.summary?.passRate || 0}%</Typography>
                    <Typography variant="caption">Pass Rate</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5">{analytics.summary?.averageScore || 0}%</Typography>
                    <Typography variant="caption">Avg Score</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5" color="success.main">{analytics.summary?.highestScore || 0}%</Typography>
                    <Typography variant="caption">Highest</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5" color="error.main">{analytics.summary?.lowestScore || 0}%</Typography>
                    <Typography variant="caption">Lowest</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5">{analytics.summary?.averageTimeSpent || 0} min</Typography>
                    <Typography variant="caption">Avg Time</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={4} sm={4} md={2}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h5">{analytics.test?.duration || 0} min</Typography>
                    <Typography variant="caption">Duration</Typography>
                  </CardContent>
                </Card>
              </Grid>
            </Grid>
            
            {/* Score Distribution */}
            <Typography variant="h6" sx={{ mb: 2 }}>Score Distribution</Typography>
            <Box sx={{ display: 'flex', gap: 1, mb: 4, alignItems: 'flex-end', height: 120 }}>
              {analytics.scoreDistribution?.map((range, idx) => {
                const maxCount = Math.max(...analytics.scoreDistribution.map(r => r.count)) || 1;
                const height = (range.count / maxCount) * 100;
                return (
                  <Box key={idx} sx={{ flex: 1, textAlign: 'center' }}>
                    <Box 
                      sx={{ 
                        height: `${height}px`, 
                        bgcolor: idx < 2 ? 'error.main' : idx < 3 ? 'warning.main' : 'success.main',
                        borderRadius: 1,
                        minHeight: range.count > 0 ? 10 : 0,
                        transition: 'height 0.3s'
                      }} 
                    />
                    <Typography variant="caption" display="block">{range.label}</Typography>
                    <Typography variant="caption" color="text.secondary">{range.count}</Typography>
                  </Box>
                );
              })}
            </Box>
            
            {/* Time Distribution */}
            {analytics.timeDistribution && (
              <>
                <Typography variant="h6" sx={{ mb: 2 }}>Time Distribution</Typography>
                <Box sx={{ display: 'flex', gap: 1, mb: 4, alignItems: 'flex-end', height: 120 }}>
                  {analytics.timeDistribution.map((range, idx) => {
                    const maxCount = Math.max(...analytics.timeDistribution.map(r => r.count)) || 1;
                    const height = (range.count / maxCount) * 100;
                    return (
                      <Box key={idx} sx={{ flex: 1, textAlign: 'center' }}>
                        <Box 
                          sx={{ 
                            height: `${height}px`, 
                            bgcolor: 'info.main',
                            borderRadius: 1,
                            minHeight: range.count > 0 ? 10 : 0,
                            transition: 'height 0.3s'
                          }} 
                        />
                        <Typography variant="caption" display="block">{range.label}</Typography>
                        <Typography variant="caption" color="text.secondary">{range.count}</Typography>
                      </Box>
                    );
                  })}
                </Box>
              </>
            )}
            
            {/* Lab-wise Performance */}
            {analytics.labStats?.length > 0 && (
              <>
                <Typography variant="h6" sx={{ mb: 2 }}>Lab-wise Performance</Typography>
                <TableContainer component={Paper} variant="outlined" sx={{ mb: 4 }}>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>Lab</TableCell>
                        <TableCell align="center">Students</TableCell>
                        <TableCell align="center">Passed</TableCell>
                        <TableCell align="center">Failed</TableCell>
                        <TableCell align="center">Pass Rate</TableCell>
                        <TableCell align="center">Avg Score</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {analytics.labStats.map((lab, idx) => (
                        <TableRow key={idx}>
                          <TableCell>{lab.lab}</TableCell>
                          <TableCell align="center">{lab.totalStudents}</TableCell>
                          <TableCell align="center">{lab.passed}</TableCell>
                          <TableCell align="center">{lab.failed}</TableCell>
                          <TableCell align="center">
                            <Chip 
                              label={`${lab.passRate}%`} 
                              size="small" 
                              color={parseFloat(lab.passRate) >= 50 ? 'success' : 'error'}
                            />
                          </TableCell>
                          <TableCell align="center">{lab.averageScore}%</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              </>
            )}
            
            {/* Top Performers */}
            {analytics.topPerformers?.length > 0 && (
              <>
                <Typography variant="h6" sx={{ mb: 2 }}>Top Performers</Typography>
                <TableContainer component={Paper} variant="outlined" sx={{ mb: 4 }}>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>Rank</TableCell>
                        <TableCell>Device</TableCell>
                        <TableCell>Student</TableCell>
                        <TableCell>Roll Number</TableCell>
                        <TableCell align="center">Score</TableCell>
                        <TableCell align="center">Time</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {analytics.topPerformers.slice(0, 10).map((student, idx) => (
                        <TableRow key={idx}>
                          <TableCell>
                            <Chip 
                              label={idx + 1} 
                              size="small" 
                              color={idx === 0 ? 'warning' : idx === 1 ? 'default' : idx === 2 ? 'default' : 'default'}
                              sx={idx === 0 ? { bgcolor: 'gold', color: 'black' } : idx === 1 ? { bgcolor: 'silver' } : idx === 2 ? { bgcolor: '#cd7f32', color: 'white' } : {}}
                            />
                          </TableCell>
                          <TableCell>{student.deviceName}</TableCell>
                          <TableCell>{student.studentName}</TableCell>
                          <TableCell>{student.rollNumber}</TableCell>
                          <TableCell align="center">
                            <Typography fontWeight="bold">{student.score}%</Typography>
                          </TableCell>
                          <TableCell align="center">{student.timeSpent} min</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              </>
            )}
            
            {/* Question Analysis */}
            <Typography variant="h6" sx={{ mb: 2 }}>Question-wise Analysis</Typography>
            {analytics.questionAnalytics?.map((q, idx) => (
              <Accordion key={idx} variant="outlined">
                <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, width: '100%' }}>
                    <Chip label={`Q${q.questionNumber}`} size="small" />
                    <Typography sx={{ flex: 1 }} noWrap>{q.questionText}</Typography>
                    <Chip 
                      label={q.stats.difficulty} 
                      size="small" 
                      color={q.stats.difficulty === 'Easy' ? 'success' : q.stats.difficulty === 'Medium' ? 'warning' : 'error'}
                    />
                    <Typography variant="body2" color="text.secondary">
                      {q.stats.correctPercentage}% correct
                    </Typography>
                  </Box>
                </AccordionSummary>
                <AccordionDetails>
                  <Grid container spacing={2}>
                    <Grid item xs={12} sm={4}>
                      <Typography variant="subtitle2" gutterBottom>Stats</Typography>
                      <List dense>
                        <ListItem>
                          <ListItemText primary="Correct" secondary={q.stats.correct} />
                        </ListItem>
                        <ListItem>
                          <ListItemText primary="Wrong" secondary={q.stats.wrong} />
                        </ListItem>
                        <ListItem>
                          <ListItemText primary="Unanswered" secondary={q.stats.unanswered} />
                        </ListItem>
                      </List>
                    </Grid>
                    <Grid item xs={8}>
                      <Typography variant="subtitle2" gutterBottom>Option Distribution</Typography>
                      {q.optionDistribution?.map((opt, optIdx) => (
                        <Box key={optIdx} sx={{ mb: 1 }}>
                          <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                            <Typography variant="body2" sx={{ color: opt.isCorrect ? 'success.main' : 'text.primary' }}>
                              {opt.isCorrect && '✓ '}{opt.text}
                            </Typography>
                            <Typography variant="body2">{opt.count} ({opt.percentage}%)</Typography>
                          </Box>
                          <LinearProgress 
                            variant="determinate" 
                            value={parseFloat(opt.percentage) || 0} 
                            color={opt.isCorrect ? 'success' : 'primary'}
                            sx={{ height: 8, borderRadius: 1 }}
                          />
                        </Box>
                      ))}
                    </Grid>
                  </Grid>
                </AccordionDetails>
              </Accordion>
            ))}
          </Box>
        ) : (
          <Typography color="text.secondary" textAlign="center">No analytics data available</Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

// Preview Dialog - View test as student will see it
function PreviewDialog({ open, onClose, test, previewData }) {
  const [currentQuestion, setCurrentQuestion] = useState(0);
  
  useEffect(() => {
    if (open) setCurrentQuestion(0);
  }, [open]);
  
  if (!open || !previewData) return null;
  
  const question = previewData.questions?.[currentQuestion];
  
  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth fullScreen={useMediaQuery("(max-width:600px)")}>
      <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <PreviewIcon color="primary" />
          Preview: {test?.title}
        </Box>
        <Chip label={`${previewData.questionCount} Questions`} size="small" />
      </DialogTitle>
      <DialogContent>
        {/* Test Info */}
        <Alert severity="info" sx={{ mb: 2 }}>
          <strong>Duration:</strong> {previewData.settings?.duration} minutes | 
          <strong> Passing Score:</strong> {previewData.settings?.passingScore}% | 
          <strong> Total Points:</strong> {previewData.totalPoints}
        </Alert>
        
        {/* Instructions */}
        {previewData.instructions && (
          <Paper sx={{ p: 2, mb: 2, bgcolor: 'grey.50' }}>
            <Typography variant="subtitle2" gutterBottom>Instructions:</Typography>
            <Typography variant="body2">{previewData.instructions}</Typography>
          </Paper>
        )}
        
        {/* Question Navigator */}
        <Box sx={{ display: 'flex', gap: 1, mb: 2, flexWrap: 'wrap' }}>
          {previewData.questions?.map((_, idx) => (
            <Button 
              key={idx} 
              size="small" 
              variant={currentQuestion === idx ? 'contained' : 'outlined'}
              onClick={() => setCurrentQuestion(idx)}
              sx={{ minWidth: 40 }}
            >
              {idx + 1}
            </Button>
          ))}
        </Box>
        
        {/* Current Question */}
        {question && (
          <Paper sx={{ p: 3 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 2 }}>
              <Typography variant="h6">Question {currentQuestion + 1}</Typography>
              <Chip label={`${question.points} point(s)`} size="small" color="primary" />
            </Box>
            <Typography variant="body1" sx={{ mb: 3 }}>{question.questionText}</Typography>
            
            <Divider sx={{ mb: 2 }} />
            
            {question.options?.map((opt, idx) => {
              const isCorrect = question.correctAnswers?.includes(opt.id);
              return (
                <Box 
                  key={idx} 
                  sx={{ 
                    p: 2, 
                    mb: 1, 
                    borderRadius: 1,
                    border: 1,
                    borderColor: isCorrect ? 'success.main' : 'grey.300',
                    bgcolor: isCorrect ? 'success.50' : 'transparent',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 2
                  }}
                >
                  <Chip label={String.fromCharCode(65 + idx)} size="small" />
                  <Typography>{opt.text}</Typography>
                  {isCorrect && <Chip label="Correct" size="small" color="success" sx={{ ml: 'auto' }} />}
                </Box>
              );
            })}
            
            {question.explanation && (
              <Alert severity="info" sx={{ mt: 2 }}>
                <strong>Explanation:</strong> {question.explanation}
              </Alert>
            )}
          </Paper>
        )}
      </DialogContent>
      <DialogActions>
        <Button disabled={currentQuestion === 0} onClick={() => setCurrentQuestion(c => c - 1)}>
          Previous
        </Button>
        <Button 
          disabled={currentQuestion >= previewData.questions?.length - 1} 
          onClick={() => setCurrentQuestion(c => c + 1)}
        >
          Next
        </Button>
        <Button onClick={onClose} variant="contained">Close</Button>
      </DialogActions>
    </Dialog>
  );
}

// Live Monitor Dialog - Real-time test progress
function LiveMonitorDialog({ open, onClose, test, liveStatus, onRefresh }) {
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [sortBy, setSortBy] = useState('progress'); // progress, name, status, time
  const [filterStatus, setFilterStatus] = useState('all'); // all, in_progress, completed, pending
  const sseConnectedRef = React.useRef(false);
  
  // Subscribe to SSE for real-time updates (debounced to max 1 refresh/sec)
  useEffect(() => {
    if (!open || !test?._id) return;
    
    let es;
    let debounceTimer;
    let cancelled = false;
    let retried = false;
    sseConnectedRef.current = false;

    function connectSSE() {
      const token = tokenStore.getToken() || '';
      const streamUrl = token
        ? `/api/mcq-tests/${test._id}/stream?token=${encodeURIComponent(token)}`
        : `/api/mcq-tests/${test._id}/stream`;
      es = new EventSource(streamUrl);
      es.addEventListener('session-update', () => {
        sseConnectedRef.current = true;
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          try { onRefresh(); } catch (e) { console.debug('SSE session update error', e); }
        }, 1000);
      });
      es.onopen = () => { sseConnectedRef.current = true; retried = false; };
      es.onerror = () => {
        sseConnectedRef.current = false;
        if (cancelled) return;
        // On error (likely 401 expired token), try refreshing token and reconnect once
        if (!retried) {
          retried = true;
          try { es.close(); } catch (_) {}
          fetch('/api/auth/refresh', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' } })
            .then(r => r.ok ? r.json() : null)
            .then(data => {
              if (cancelled) return;
              if (data?.token) {
                tokenStore.setToken(data.token);
                connectSSE();
              }
            })
            .catch(() => {});
        }
      };
    }

    try {
      connectSSE();
    } catch (e) {
      // SSE not supported
    }
    
    return () => {
      cancelled = true;
      clearTimeout(debounceTimer);
      try { es?.close(); } catch (e) { console.debug('MCQTestsPage: es.close ignored', e); }
    };
  }, [open, test?._id, onRefresh]);

  // Polling fallback: only poll when SSE is not connected (5s interval)
  useEffect(() => {
    if (open && autoRefresh) {
      const interval = setInterval(() => {
        // Only poll if SSE is not actively connected
        if (!sseConnectedRef.current) {
          onRefresh();
        }
      }, 5000);
      return () => clearInterval(interval);
    }
  }, [open, autoRefresh, onRefresh]);
  
  // Filter and sort sessions
  const processedSessions = React.useMemo(() => {
    if (!liveStatus?.sessions) return [];
    
    let sessions = [...liveStatus.sessions];
    
    // Filter
    if (filterStatus !== 'all') {
      sessions = sessions.filter(s => s.status === filterStatus);
    }
    
    // Sort
    sessions.sort((a, b) => {
      switch (sortBy) {
        case 'name':
          return (a.studentInfo?.name || '').localeCompare(b.studentInfo?.name || '');
        case 'status': {
          const statusOrder = { in_progress: 0, pending: 1, completed: 2, timed_out: 3 };
          return (statusOrder[a.status] || 99) - (statusOrder[b.status] || 99);
        }
        case 'time':
          return (b.timeRemaining || 0) - (a.timeRemaining || 0);
        case 'progress':
        default:
          return (parseFloat(b.progress) || 0) - (parseFloat(a.progress) || 0);
      }
    });
    
    return sessions;
  }, [liveStatus?.sessions, filterStatus, sortBy]);
  
  // Calculate question number from progress percentage
  const getQuestionProgress = (session) => {
    if (!session || !test) return null;
    const totalQuestions = test.questions?.length || liveStatus?.totalQuestions || 0;
    if (totalQuestions === 0) return null;
    
    const progressPct = parseFloat(session.progress) || 0;
    const currentQuestion = Math.ceil((progressPct / 100) * totalQuestions);
    
    return {
      current: Math.max(0, currentQuestion),
      total: totalQuestions
    };
  };
  
  if (!open) return null;
  
  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth fullScreen={useMediaQuery("(max-width:600px)")}>
      <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <FiberManualRecordIcon color="error" sx={{ animation: 'pulse 1s infinite' }} />
          Live Monitor: {test?.title}
          <Chip 
            size="small" 
            label={autoRefresh ? 'Live' : 'Paused'} 
            color={autoRefresh ? 'success' : 'default'}
            sx={{ ml: 1 }}
          />
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <FormControl size="small" sx={{ minWidth: 100 }}>
            <Select 
              value={filterStatus} 
              onChange={(e) => setFilterStatus(e.target.value)}
              size="small"
              displayEmpty
            >
              <MenuItem value="all">All Status</MenuItem>
              <MenuItem value="in_progress">In Progress</MenuItem>
              <MenuItem value="completed">Completed</MenuItem>
              <MenuItem value="pending">Pending</MenuItem>
              <MenuItem value="timed_out">Timed Out</MenuItem>
            </Select>
          </FormControl>
          <FormControlLabel
            control={<Switch checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} size="small" />}
            label="Auto Refresh"
          />
          <IconButton onClick={onRefresh} size="small">
            <RefreshIcon />
          </IconButton>
        </Box>
      </DialogTitle>
      <DialogContent>
        {liveStatus ? (
          <>
            {/* Summary Cards */}
            <Grid container spacing={2} sx={{ mb: 3 }}>
              <Grid item xs={6} sm={4} md={2.4}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h4" color="primary">{liveStatus.totalAssigned}</Typography>
                    <Typography variant="caption">Assigned</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={6} sm={4} md={2.4}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h4" color="text.secondary">{liveStatus.notStarted}</Typography>
                    <Typography variant="caption">Not Started</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={6} sm={4} md={2.4}>
                <Card variant="outlined" sx={{ border: 2, borderColor: 'warning.main' }}>
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h4" color="warning.main">{liveStatus.inProgress}</Typography>
                    <Typography variant="caption">In Progress</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={6} sm={4} md={2.4}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h4" color="success.main">{liveStatus.completed}</Typography>
                    <Typography variant="caption">Completed</Typography>
                  </CardContent>
                </Card>
              </Grid>
              <Grid item xs={6} sm={4} md={2.4}>
                <Card variant="outlined">
                  <CardContent sx={{ textAlign: 'center', py: 1 }}>
                    <Typography variant="h4" color="error.main">{liveStatus.timedOut}</Typography>
                    <Typography variant="caption">Timed Out</Typography>
                  </CardContent>
                </Card>
              </Grid>
            </Grid>
            
            {/* Sessions Table */}
            <TableContainer component={Paper} variant="outlined">
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell 
                      sx={{ cursor: 'pointer', userSelect: 'none' }} 
                      onClick={() => setSortBy('name')}
                    >
                      Device / Student {sortBy === 'name' && '↓'}
                    </TableCell>
                    <TableCell 
                      sx={{ cursor: 'pointer', userSelect: 'none' }}
                      onClick={() => setSortBy('status')}
                    >
                      Status {sortBy === 'status' && '↓'}
                    </TableCell>
                    <TableCell 
                      sx={{ cursor: 'pointer', userSelect: 'none', minWidth: 200 }}
                      onClick={() => setSortBy('progress')}
                    >
                      Progress {sortBy === 'progress' && '↓'}
                    </TableCell>
                    <TableCell 
                      sx={{ cursor: 'pointer', userSelect: 'none' }}
                      onClick={() => setSortBy('time')}
                    >
                      Time Left {sortBy === 'time' && '↓'}
                    </TableCell>
                    <TableCell>Violations</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {processedSessions.length > 0 ? processedSessions.map((session) => {
                    const questionProgress = getQuestionProgress(session);
                    return (
                    <TableRow 
                      key={session._id}
                      sx={{ 
                        bgcolor: session.status === 'in_progress' ? 'action.hover' : 'transparent',
                        '&:hover': { bgcolor: 'action.selected' }
                      }}
                    >
                      <TableCell>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                          <Box 
                            sx={{ 
                              width: 10, 
                              height: 10, 
                              borderRadius: '50%', 
                              bgcolor: session.deviceOnline ? 'success.main' : 'grey.400',
                              boxShadow: session.deviceOnline ? '0 0 8px rgba(76, 175, 80, 0.6)' : 'none'
                            }} 
                          />
                          <Box>
                            <Typography variant="body2" sx={{ fontWeight: 500 }}>
                              {session.deviceName}
                            </Typography>
                            <Typography variant="caption" color="text.secondary">
                              {session.studentInfo?.name || 'No student info'}
                            </Typography>
                          </Box>
                        </Box>
                      </TableCell>
                      <TableCell>
                        <Chip 
                          label={session.status?.replace('_', ' ')} 
                          size="small" 
                          color={
                            session.status === 'completed' ? 'success' : 
                            session.status === 'in_progress' ? 'warning' : 
                            session.status === 'timed_out' ? 'error' : 'default'
                          }
                        />
                      </TableCell>
                      <TableCell>
                        {session.status === 'in_progress' && questionProgress && (
                          <Box>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
                              <Typography variant="body2" fontWeight={600} color="warning.main">
                                Question {questionProgress.current} of {questionProgress.total}
                              </Typography>
                            </Box>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                              <LinearProgress 
                                variant="determinate" 
                                value={parseFloat(session.progress) || 0} 
                                sx={{ flex: 1, height: 8, borderRadius: 1 }}
                                color="warning"
                              />
                              <Typography variant="caption">{session.progress}%</Typography>
                            </Box>
                          </Box>
                        )}
                        {session.status === 'completed' && (
                          <Chip label="100% Complete" size="small" color="success" />
                        )}
                        {session.status === 'pending' && (
                          <Typography variant="caption" color="text.secondary">Not started</Typography>
                        )}
                        {session.status === 'timed_out' && (
                          <Chip label="Timed out" size="small" color="error" />
                        )}
                      </TableCell>
                      <TableCell>
                        {session.timeRemaining !== null ? (
                          <Typography 
                            variant="body2" 
                            color={session.timeRemaining < 300 ? 'error.main' : 'text.primary'}
                          >
                            {Math.floor(session.timeRemaining / 60)}:{String(session.timeRemaining % 60).padStart(2, '0')}
                          </Typography>
                        ) : '-'}
                      </TableCell>
                      <TableCell>
                        {session.violations > 0 && (
                          <Chip icon={<WarningIcon />} label={session.violations} size="small" color="warning" />
                        )}
                      </TableCell>
                    </TableRow>
                    );
                  }) : (
                    <TableRow>
                      <TableCell colSpan={6} align="center">No sessions yet</TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </TableContainer>
          </>
        ) : (
          <Box sx={{ display: 'flex', justifyContent: 'center', p: 5 }}>
            <CircularProgress />
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

// Print Results Dialog
function PrintResultsDialog({ open, onClose, test, printData }) {
  if (!open || !printData) return null;
  
  const handlePrint = () => {
    window.print();
  };
  
  return (
    <Dialog open={open} onClose={onClose} maxWidth="lg" fullWidth fullScreen={useMediaQuery("(max-width:600px)")}>
      <DialogTitle sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <PrintIcon color="primary" />
          Print Results: {test?.title}
        </Box>
        <Button variant="contained" startIcon={<PrintIcon />} onClick={handlePrint}>
          Print
        </Button>
      </DialogTitle>
      <DialogContent id="print-content">
        {/* Header */}
        <Box sx={{ textAlign: 'center', mb: 3, borderBottom: 1, borderColor: 'divider', pb: 2 }}>
          <Typography variant="h5">{printData.test?.title}</Typography>
          <Typography color="text.secondary">
            Subject: {printData.test?.subject || '-'} | Duration: {printData.test?.duration} min | 
            Passing Score: {printData.test?.passingScore}%
          </Typography>
          <Typography variant="caption">Generated: {printData.generatedAt}</Typography>
        </Box>
        
        {/* Summary */}
        <Paper sx={{ p: 2, mb: 3, bgcolor: 'grey.50' }}>
          <Grid container spacing={2}>
            <Grid item xs={4} sm={4} md={2}>
              <Typography variant="subtitle2">Total Students</Typography>
              <Typography variant="h6">{printData.summary?.totalStudents}</Typography>
            </Grid>
            <Grid item xs={4} sm={4} md={2}>
              <Typography variant="subtitle2">Passed</Typography>
              <Typography variant="h6" color="success.main">{printData.summary?.passed}</Typography>
            </Grid>
            <Grid item xs={4} sm={4} md={2}>
              <Typography variant="subtitle2">Failed</Typography>
              <Typography variant="h6" color="error.main">{printData.summary?.failed}</Typography>
            </Grid>
            <Grid item xs={4} sm={4} md={2}>
              <Typography variant="subtitle2">Average</Typography>
              <Typography variant="h6">{printData.summary?.averageScore}%</Typography>
            </Grid>
            <Grid item xs={4} sm={4} md={2}>
              <Typography variant="subtitle2">Highest</Typography>
              <Typography variant="h6">{printData.summary?.highestScore}%</Typography>
            </Grid>
            <Grid item xs={4} sm={4} md={2}>
              <Typography variant="subtitle2">Lowest</Typography>
              <Typography variant="h6">{printData.summary?.lowestScore}%</Typography>
            </Grid>
          </Grid>
        </Paper>
        
        {/* Results Table */}
        <TableContainer component={Paper} variant="outlined">
          <Table size="small">
            <TableHead>
              <TableRow sx={{ bgcolor: 'grey.100' }}>
                <TableCell>Rank</TableCell>
                <TableCell>Device</TableCell>
                <TableCell>Lab</TableCell>
                <TableCell>Student Name</TableCell>
                <TableCell>Roll No.</TableCell>
                <TableCell align="center">Score</TableCell>
                <TableCell align="center">Correct</TableCell>
                <TableCell align="center">Wrong</TableCell>
                <TableCell align="center">Time</TableCell>
                <TableCell align="center">Result</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {printData.results?.map((result) => (
                <TableRow key={result.rank}>
                  <TableCell>{result.rank}</TableCell>
                  <TableCell>{result.deviceName}</TableCell>
                  <TableCell>{result.lab}</TableCell>
                  <TableCell>{result.studentName}</TableCell>
                  <TableCell>{result.rollNumber}</TableCell>
                  <TableCell align="center"><strong>{result.score}%</strong></TableCell>
                  <TableCell align="center">{result.correct}</TableCell>
                  <TableCell align="center">{result.wrong}</TableCell>
                  <TableCell align="center">{result.timeSpent}</TableCell>
                  <TableCell align="center">
                    <Chip 
                      label={result.passed} 
                      size="small" 
                      color={result.passed === 'PASS' ? 'success' : 'error'}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

// Import Questions Dialog
function ImportQuestionsDialog({ open, onClose, onImport }) {
  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const fileInputRef = React.useRef(null);
  
  const handleDrag = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };
  
  const handleDrop = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      setSelectedFile(e.dataTransfer.files[0]);
    }
  };
  
  const handleFileSelect = (e) => {
    if (e.target.files && e.target.files[0]) {
      setSelectedFile(e.target.files[0]);
    }
  };
  
  const handleImportClick = () => {
    if (selectedFile) {
      onImport(selectedFile);
      setSelectedFile(null);
    }
  };
  
  const handleClose = () => {
    setSelectedFile(null);
    onClose();
  };
  
  return (
    <Dialog open={open} onClose={handleClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <UploadIcon color="primary" />
        Import Questions from JSON
      </DialogTitle>
      <DialogContent>
        <Alert severity="info" sx={{ mb: 2 }}>
          Import questions from a JSON file. The file should contain test details and questions array. 
          You can use the "Export Questions" feature to get a template.
        </Alert>
        
        <Box
          onDragEnter={handleDrag}
          onDragLeave={handleDrag}
          onDragOver={handleDrag}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          sx={{
            border: 2,
            borderStyle: 'dashed',
            borderColor: dragActive ? 'primary.main' : 'grey.300',
            borderRadius: 2,
            p: 4,
            textAlign: 'center',
            cursor: 'pointer',
            bgcolor: dragActive ? 'primary.50' : 'grey.50',
            transition: 'all 0.2s',
            '&:hover': {
              borderColor: 'primary.main',
              bgcolor: 'primary.50',
            }
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            onChange={handleFileSelect}
            style={{ display: 'none' }}
          />
          <UploadIcon sx={{ fontSize: 48, color: 'grey.500', mb: 1 }} />
          <Typography variant="body1" gutterBottom>
            {selectedFile ? selectedFile.name : 'Drag & drop a JSON file here or click to browse'}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            Only .json files are accepted
          </Typography>
        </Box>
        
        {selectedFile && (
          <Alert severity="success" sx={{ mt: 2 }}>
            Selected file: <strong>{selectedFile.name}</strong> ({Math.round(selectedFile.size / 1024)} KB)
          </Alert>
        )}
        
        <Accordion sx={{ mt: 2 }}>
          <AccordionSummary expandIcon={<ExpandMoreIcon />}>
            <Typography variant="subtitle2">JSON Format Example</Typography>
          </AccordionSummary>
          <AccordionDetails>
            <Paper sx={{ p: 2, bgcolor: 'grey.100', fontFamily: 'monospace', fontSize: 12, overflow: 'auto' }}>
              <pre>{`{
  "title": "Sample Test",
  "subject": "General Knowledge",
  "description": "A sample test",
  "settings": {
    "duration": 30,
    "passingScore": 50,
    "shuffleQuestions": true
  },
  "questions": [
    {
      "questionText": "What is 2 + 2?",
      "options": [
        { "id": "a", "text": "3" },
        { "id": "b", "text": "4" },
        { "id": "c", "text": "5" }
      ],
      "correctAnswers": ["b"],
      "points": 1,
      "explanation": "Basic addition"
    }
  ]
}`}</pre>
            </Paper>
          </AccordionDetails>
        </Accordion>
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose}>Cancel</Button>
        <Button 
          variant="contained" 
          onClick={handleImportClick}
          disabled={!selectedFile}
          startIcon={<UploadIcon />}
        >
          Import
        </Button>
      </DialogActions>
    </Dialog>
  );
}
