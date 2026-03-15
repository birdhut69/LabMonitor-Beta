import React, { useState, useEffect } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Box,
  Typography,
  TextField,
  Alert,
  Stepper,
  Step,
  StepLabel,
  CircularProgress,
  IconButton,
  List,
  ListItem,
  ListItemText,
  ListItemSecondaryAction,
  Divider,
  Paper,
  Grid
} from '@mui/material';
import {
  Security as SecurityIcon,
  Close as CloseIcon,
  ContentCopy as CopyIcon,
  CheckCircle as CheckCircleIcon,
  Warning as WarningIcon,
  Smartphone as SmartphoneIcon,
  VpnKey as KeyIcon,
  Delete as DeleteIcon,
  Refresh as RefreshIcon
} from '@mui/icons-material';
import axios from 'axios';
import tokenStore from '../services/tokenStore';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

const MFASettingsModal = ({ open, onClose }) => {
  const [activeStep, setActiveStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  
  // MFA status
  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [mfaStatus, setMfaStatus] = useState(null);
  
  // Setup state
  const [qrCode, setQrCode] = useState('');
  const [secret, setSecret] = useState('');
  const [backupCodes, setBackupCodes] = useState([]);
  const [verificationCode, setVerificationCode] = useState('');
  
  // Trust devices
  const [trustedDevices, setTrustedDevices] = useState([]);
  
  const steps = ['Scan QR Code', 'Verify Code', 'Save Backup Codes'];

  useEffect(() => {
    if (open) {
      fetchMFAStatus();
    }
  }, [open]);

  const fetchMFAStatus = async () => {
    try {
      setLoading(true);
      const token = tokenStore.getToken();
      const response = await axios.get(`${API_BASE_URL}/mfa/status`, {
        headers: { Authorization: `Bearer ${token || ''}` },
        withCredentials: true
      });
      
      setMfaStatus(response.data);
      setMfaEnabled(response.data.enabled);
      setTrustedDevices(response.data.trustedDevices || []);
      setError('');
    } catch (err) {
      console.error('Failed to fetch MFA status:', err);
      const apiErr = err.response?.data?.error;
      setError(typeof apiErr === 'string' ? apiErr : (apiErr?.message || 'Failed to fetch MFA status'));
    } finally {
      setLoading(false);
    }
  };

  const handleEnableMFA = async () => {
    try {
      setLoading(true);
      setError('');
      
      const token = tokenStore.getToken();
      const response = await axios.post(
        `${API_BASE_URL}/mfa/setup`,
        {},
        { headers: { Authorization: `Bearer ${token || ''}` }, withCredentials: true }
      );
      
      setQrCode(response.data.qrCode);
      setSecret(response.data.secret);
      setActiveStep(0);
    } catch (err) {
      console.error('Failed to setup MFA:', err);
      const apiErr = err.response?.data?.error;
      setError(typeof apiErr === 'string' ? apiErr : (apiErr?.message || 'Failed to setup MFA'));
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyAndEnable = async () => {
    if (!verificationCode || verificationCode.length !== 6) {
      setError('Please enter a valid 6-digit code');
      return;
    }

    try {
      setLoading(true);
      setError('');
      
      const token = tokenStore.getToken();
      const response = await axios.post(
        `${API_BASE_URL}/mfa/verify-setup`,
        { token: verificationCode },
        { headers: { Authorization: `Bearer ${token || ''}` }, withCredentials: true }
      );
      
      setBackupCodes(response.data.backupCodes);
      setMfaEnabled(true);
      setSuccess('MFA enabled successfully!');
      setActiveStep(2);
    } catch (err) {
      console.error('Failed to enable MFA:', err);
      const apiErr = err.response?.data?.error;
      setError(typeof apiErr === 'string' ? apiErr : (apiErr?.message || 'Failed to enable MFA. Invalid code.'));
    } finally {
      setLoading(false);
    }
  };

  const handleDisableMFA = async () => {
    if (!window.confirm('Are you sure you want to disable Two-Factor Authentication? This will make your account less secure.')) {
      return;
    }

    try {
      setLoading(true);
      setError('');
      
      const token = tokenStore.getToken();
      await axios.post(
        `${API_BASE_URL}/mfa/disable`,
        {},
        { headers: { Authorization: `Bearer ${token || ''}` }, withCredentials: true }
      );
      
      setMfaEnabled(false);
      setSuccess('MFA disabled successfully');
      setQrCode('');
      setSecret('');
      setBackupCodes([]);
      setVerificationCode('');
      setActiveStep(0);
      fetchMFAStatus();
    } catch (err) {
      console.error('Failed to disable MFA:', err);
      const apiErr = err.response?.data?.error;
      setError(typeof apiErr === 'string' ? apiErr : (apiErr?.message || 'Failed to disable MFA'));
    } finally {
      setLoading(false);
    }
  };

  const handleRegenerateBackupCodes = async () => {
    if (!window.confirm('This will invalidate your current backup codes. Continue?')) {
      return;
    }

    try {
      setLoading(true);
      setError('');
      
      const token = tokenStore.getToken();
      const response = await axios.post(
        `${API_BASE_URL}/mfa/regenerate-backup-codes`,
        {},
        { headers: { Authorization: `Bearer ${token || ''}` }, withCredentials: true }
      );
      
      setBackupCodes(response.data.backupCodes);
      setSuccess('Backup codes regenerated successfully!');
    } catch (err) {
      console.error('Failed to regenerate backup codes:', err);
      const apiErr = err.response?.data?.error;
      setError(typeof apiErr === 'string' ? apiErr : (apiErr?.message || 'Failed to regenerate backup codes'));
    } finally {
      setLoading(false);
    }
  };

  const handleRemoveTrustedDevice = async (deviceId) => {
    try {
      setLoading(true);
      const token = tokenStore.getToken();
      await axios.delete(`${API_BASE_URL}/mfa/trusted-devices/${deviceId}`, {
        headers: { Authorization: `Bearer ${token || ''}` },
        withCredentials: true
      });
      
      setSuccess('Device removed successfully');
      fetchMFAStatus();
    } catch (err) {
      console.error('Failed to remove device:', err);
      const apiErr = err.response?.data?.error;
      setError(typeof apiErr === 'string' ? apiErr : (apiErr?.message || 'Failed to remove device'));
    } finally {
      setLoading(false);
    }
  };

  const copyToClipboard = (text) => {
    navigator.clipboard.writeText(text);
    setSuccess('Copied to clipboard!');
  };

  const downloadBackupCodes = () => {
    const text = `LabMonitor Backup Codes\n\n${backupCodes.join('\n')}\n\nKeep these codes safe!`;
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'labmonitor-backup-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleNext = () => {
    if (activeStep === 0) {
      setActiveStep(1);
    } else if (activeStep === 1) {
      handleVerifyAndEnable();
    } else if (activeStep === 2) {
      onClose();
      fetchMFAStatus();
    }
  };

  const handleBack = () => {
    setActiveStep((prev) => prev - 1);
    setError('');
  };

  const handleCloseModal = () => {
    setActiveStep(0);
    setQrCode('');
    setSecret('');
    setBackupCodes([]);
    setVerificationCode('');
    setError('');
    setSuccess('');
    onClose();
  };

  const renderSetupStep = () => {
    switch (activeStep) {
      case 0:
        return (
          <Box sx={{ textAlign: 'center', py: 2 }}>
            <Typography variant="h6" gutterBottom>
              Scan QR Code
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              Open your authenticator app (Google Authenticator, Authy, etc.) and scan this QR code
            </Typography>
            
            {qrCode && (
              <Box sx={{ display: 'flex', justifyContent: 'center', mb: 2 }}>
                <img src={qrCode} alt="QR Code" style={{ width: 250, height: 250 }} />
              </Box>
            )}
            
            <Divider sx={{ my: 2 }} />
            
            <Typography variant="body2" color="text.secondary" gutterBottom>
              Or enter this code manually:
            </Typography>
            <Paper sx={{ p: 2, backgroundColor: 'grey.100', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Typography variant="h6" sx={{ fontFamily: 'monospace', mr: 1 }}>
                {secret}
              </Typography>
              <IconButton size="small" onClick={() => copyToClipboard(secret)}>
                <CopyIcon fontSize="small" />
              </IconButton>
            </Paper>
          </Box>
        );
      
      case 1:
        return (
          <Box sx={{ py: 2 }}>
            <Typography variant="h6" gutterBottom>
              Verify Code
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              Enter the 6-digit code from your authenticator app
            </Typography>
            
            <TextField
              fullWidth
              label="Verification Code"
              value={verificationCode}
              onChange={(e) => setVerificationCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="000000"
              inputProps={{ 
                maxLength: 6,
                style: { fontSize: '24px', textAlign: 'center', letterSpacing: '8px' }
              }}
              sx={{ mb: 2 }}
            />
            
            <Alert severity="info" icon={<SmartphoneIcon />}>
              The code changes every 30 seconds. Make sure to enter it before it expires.
            </Alert>
          </Box>
        );
      
      case 2:
        return (
          <Box sx={{ py: 2 }}>
            <Typography variant="h6" gutterBottom>
              Save Backup Codes
            </Typography>
            <Alert severity="warning" sx={{ mb: 2 }}>
              <Typography variant="body2" fontWeight="bold">
                Important: Save these backup codes!
              </Typography>
              <Typography variant="body2">
                Store them in a safe place. You can use them to access your account if you lose your device.
              </Typography>
            </Alert>
            
            <Paper sx={{ p: 2, backgroundColor: 'grey.50', maxHeight: 300, overflow: 'auto' }}>
              <Grid container spacing={1}>
                {backupCodes.map((code, index) => (
                  <Grid size={{ xs: 6 }} key={index}>
                    <Paper sx={{ p: 1.5, backgroundColor: 'white', fontFamily: 'monospace', textAlign: 'center' }}>
                      {code}
                    </Paper>
                  </Grid>
                ))}
              </Grid>
            </Paper>
            
            <Box sx={{ display: 'flex', gap: 1, mt: 2 }}>
              <Button
                variant="outlined"
                startIcon={<CopyIcon />}
                onClick={() => copyToClipboard(backupCodes.join('\n'))}
                fullWidth
              >
                Copy All
              </Button>
              <Button
                variant="outlined"
                startIcon={<KeyIcon />}
                onClick={downloadBackupCodes}
                fullWidth
              >
                Download
              </Button>
            </Box>
          </Box>
        );
      
      default:
        return null;
    }
  };

  if (loading && !mfaStatus) {
    return (
      <Dialog open={open} onClose={handleCloseModal} maxWidth="sm" fullWidth>
        <DialogContent>
          <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', py: 4 }}>
            <CircularProgress />
          </Box>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onClose={handleCloseModal} maxWidth="md" fullWidth>
      <DialogTitle>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <SecurityIcon color="primary" />
            <Typography variant="h6">Two-Factor Authentication</Typography>
          </Box>
          <IconButton onClick={handleCloseModal} size="small">
            <CloseIcon />
          </IconButton>
        </Box>
      </DialogTitle>
      
      <DialogContent dividers>
        {error && (
          <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>
            {error}
          </Alert>
        )}
        
        {success && (
          <Alert severity="success" sx={{ mb: 2 }} onClose={() => setSuccess('')}>
            {success}
          </Alert>
        )}
        
        {!mfaEnabled && !qrCode ? (
          <Box>
            <Alert severity="info" icon={<SecurityIcon />} sx={{ mb: 3 }}>
              <Typography variant="body2">
                Two-Factor Authentication adds an extra layer of security to your account. 
                You'll need your password and a code from your phone to sign in.
              </Typography>
            </Alert>
            
            <Box sx={{ textAlign: 'center', py: 3 }}>
              <SecurityIcon sx={{ fontSize: 80, color: 'primary.main', mb: 2 }} />
              <Typography variant="h6" gutterBottom>
                Enable Two-Factor Authentication
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                Protect your account with an extra layer of security
              </Typography>
              
              <Button
                variant="contained"
                size="large"
                onClick={handleEnableMFA}
                disabled={loading}
                startIcon={loading ? <CircularProgress size={20} /> : <SecurityIcon />}
              >
                Get Started
              </Button>
            </Box>
          </Box>
        ) : !mfaEnabled && qrCode ? (
          <Box>
            <Stepper activeStep={activeStep} sx={{ mb: 3 }}>
              {steps.map((label) => (
                <Step key={label}>
                  <StepLabel>{label}</StepLabel>
                </Step>
              ))}
            </Stepper>
            
            {renderSetupStep()}
          </Box>
        ) : (
          <Box>
            <Alert severity="success" icon={<CheckCircleIcon />} sx={{ mb: 3 }}>
              Two-Factor Authentication is <strong>enabled</strong>
            </Alert>
            
            <Box sx={{ mb: 3 }}>
              <Typography variant="subtitle1" gutterBottom fontWeight="bold">
                Backup Codes
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                {mfaStatus?.unusedBackupCodes || 0} unused backup codes remaining
              </Typography>
              <Button
                variant="outlined"
                size="small"
                startIcon={<RefreshIcon />}
                onClick={handleRegenerateBackupCodes}
                disabled={loading}
              >
                Regenerate Backup Codes
              </Button>
            </Box>
            
            <Divider sx={{ my: 3 }} />
            
            <Box sx={{ mb: 3 }}>
              <Typography variant="subtitle1" gutterBottom fontWeight="bold">
                Trusted Devices
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                Devices that don't require 2FA when signing in
              </Typography>
              
              {trustedDevices.length === 0 ? (
                <Alert severity="info">No trusted devices</Alert>
              ) : (
                <List>
                  {trustedDevices.map((device) => (
                    <ListItem key={device.deviceId}>
                      <ListItemText
                        primary={device.deviceName}
                        secondary={`Added: ${new Date(device.trustedAt).toLocaleDateString()}`}
                      />
                      <ListItemSecondaryAction>
                        <IconButton
                          edge="end"
                          onClick={() => handleRemoveTrustedDevice(device.deviceId)}
                          disabled={loading}
                        >
                          <DeleteIcon />
                        </IconButton>
                      </ListItemSecondaryAction>
                    </ListItem>
                  ))}
                </List>
              )}
            </Box>
            
            <Divider sx={{ my: 3 }} />
            
            <Box>
              <Button
                variant="outlined"
                color="error"
                startIcon={<WarningIcon />}
                onClick={handleDisableMFA}
                disabled={loading}
                fullWidth
              >
                Disable Two-Factor Authentication
              </Button>
            </Box>
          </Box>
        )}
      </DialogContent>
      
      {!mfaEnabled && qrCode && (
        <DialogActions>
          {activeStep > 0 && (
            <Button onClick={handleBack} disabled={loading}>
              Back
            </Button>
          )}
          <Button onClick={handleCloseModal} disabled={loading}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={handleNext}
            disabled={loading || (activeStep === 1 && verificationCode.length !== 6)}
            startIcon={loading ? <CircularProgress size={20} /> : null}
          >
            {activeStep === steps.length - 1 ? 'Finish' : 'Next'}
          </Button>
        </DialogActions>
      )}
    </Dialog>
  );
};

export default MFASettingsModal;
