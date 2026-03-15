import React, { useState } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Box,
  Typography,
  Card,
  CardContent,
  CardActionArea,
  Chip,
  CircularProgress,
  Alert,
  Divider,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Grid
} from '@mui/material';
import {
  TableChart as ExcelIcon,
  PictureAsPdf as PdfIcon,
  TableRows as CsvIcon,
  Code as JsonIcon,
  Download as DownloadIcon,
  Close as CloseIcon,
  CheckCircle as SuccessIcon,
  Error as ErrorIcon,
  Info as InfoIcon
} from '@mui/icons-material';
import reportService from '../services/reportService';

const ReportExportModal = ({ open, onClose, onNotification }) => {
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(null);
  const [result, setResult] = useState(null);

  const reportTypes = [
    {
      type: 'excel',
      title: 'Excel Report',
      description: 'Comprehensive report with multiple sheets (Devices, Logs, Statistics)',
      icon: <ExcelIcon sx={{ fontSize: 40, color: '#217346' }} />,
      features: [
        'Multiple worksheets',
        'Formatted tables',
        'Charts and graphs ready',
        'Professional layout'
      ],
      color: '#217346'
    },
    {
      type: 'pdf',
      title: 'PDF Report',
      description: 'Professional PDF document with system summary and device details',
      icon: <PdfIcon sx={{ fontSize: 40, color: '#dc3545' }} />,
      features: [
        'Professional formatting',
        'Print-ready layout',
        'System summary',
        'Device details table'
      ],
      color: '#dc3545'
    },
    {
      type: 'csv',
      title: 'CSV Files',
      description: 'Separate CSV files for devices and activity logs',
      icon: <CsvIcon sx={{ fontSize: 40, color: '#28a745' }} />,
      features: [
        'Separate device and log files',
        'Easy to import',
        'Spreadsheet compatible',
        'Lightweight format'
      ],
      color: '#28a745'
    },
    {
      type: 'json',
      title: 'JSON Data',
      description: 'Raw data export for integration with other systems',
      icon: <JsonIcon sx={{ fontSize: 40, color: '#6f42c1' }} />,
      features: [
        'Complete raw data',
        'API integration ready',
        'Programmatic access',
        'Full data structure'
      ],
      color: '#6f42c1'
    }
  ];

  const handleExport = async (type) => {
    setLoading(true);
    setExporting(type);
    setResult(null);

    try {
      const result = await reportService.exportReport(type);
      setResult(result);
      
      if (result.success) {
        onNotification('success', result.message, 'success');
      } else {
        onNotification('error', result.message, 'error');
      }
    } catch (error) {
      const errorResult = { success: false, message: error.message };
      setResult(errorResult);
      onNotification('error', errorResult.message, 'error');
    } finally {
      setLoading(false);
      setExporting(null);
    }
  };

  const handleClose = () => {
    setResult(null);
    setExporting(null);
    onClose();
  };

  return (
    <Dialog 
      open={open} 
      onClose={handleClose} 
      maxWidth="md" 
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: 3,
          maxHeight: '80vh'
        }
      }}
    >
      <DialogTitle sx={{ 
        display: 'flex', 
        justifyContent: 'space-between', 
        alignItems: 'center',
        pb: 1
      }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <DownloadIcon sx={{ color: 'primary.main' }} />
          <Typography variant="h6" sx={{ fontWeight: 600 }}>
            Export System Report
          </Typography>
        </Box>
        <Button onClick={handleClose} startIcon={<CloseIcon />} variant="outlined" size="small">
          Close
        </Button>
      </DialogTitle>

      <DialogContent sx={{ p: 0 }}>
        {result && (
          <Box sx={{ p: 2, mb: 2 }}>
            <Alert 
              severity={result.success ? 'success' : 'error'}
              icon={result.success ? <SuccessIcon /> : <ErrorIcon />}
            >
              {result.message}
            </Alert>
          </Box>
        )}

        <Box sx={{ p: 2 }}>
          <Typography variant="body1" color="text.secondary" sx={{ mb: 3 }}>
            Choose a format to export your comprehensive system report. Each format includes device information, 
            activity logs, and system statistics.
          </Typography>

          <Grid container spacing={3}>
            {reportTypes.map((reportType) => (
              <Grid xs={12} sm={6} key={reportType.type}>
                <Card 
                  sx={{ 
                    height: '100%',
                    border: exporting === reportType.type ? `2px solid ${reportType.color}` : '1px solid',
                    borderColor: exporting === reportType.type ? reportType.color : 'divider',
                    transition: 'all 0.3s',
                    '&:hover': {
                      transform: 'translateY(-2px)',
                      boxShadow: 4
                    }
                  }}
                >
                  <CardActionArea 
                    onClick={() => handleExport(reportType.type)}
                    disabled={loading}
                    sx={{ height: '100%', p: 2 }}
                  >
                    <CardContent sx={{ textAlign: 'center' }}>
                      <Box sx={{ mb: 2 }}>
                        {exporting === reportType.type ? (
                          <CircularProgress size={40} sx={{ color: reportType.color }} />
                        ) : (
                          reportType.icon
                        )}
                      </Box>
                      
                      <Typography variant="h6" sx={{ fontWeight: 600, mb: 1 }}>
                        {reportType.title}
                      </Typography>
                      
                      <Typography variant="body2" color="text.secondary" component="div" sx={{ mb: 2 }}>
                        {reportType.description}
                      </Typography>

                      <Divider sx={{ my: 2 }} />

                      <List dense sx={{ textAlign: 'left' }}>
                        {reportType.features.map((feature, index) => (
                          <ListItem key={index} sx={{ py: 0.5 }}>
                            <ListItemIcon sx={{ minWidth: 24 }}>
                              <InfoIcon sx={{ fontSize: 16, color: 'primary.main' }} />
                            </ListItemIcon>
                            <ListItemText 
                              primary={feature} 
                              primaryTypographyProps={{ variant: 'body2' }}
                            />
                          </ListItem>
                        ))}
                      </List>

                      <Box sx={{ mt: 2 }}>
                        <Chip 
                          label={exporting === reportType.type ? 'Exporting...' : 'Export'} 
                          color="primary" 
                          variant="outlined"
                          icon={exporting === reportType.type ? <CircularProgress size={16} /> : <DownloadIcon />}
                        />
                      </Box>
                    </CardContent>
                  </CardActionArea>
                </Card>
              </Grid>
            ))}
          </Grid>

          {loading && (
            <Box sx={{ textAlign: 'center', mt: 3 }}>
              <CircularProgress size={40} />
              <Typography variant="body2" color="text.secondary" component="div" sx={{ mt: 1 }}>
                Generating report... Please wait
              </Typography>
            </Box>
          )}
        </Box>
      </DialogContent>

      <DialogActions sx={{ p: 2, pt: 1 }}>
        <Button onClick={handleClose} variant="outlined">
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default ReportExportModal; 