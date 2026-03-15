import React, { useState } from 'react';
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
  FormControlLabel,
  Checkbox,
  IconButton,
  CircularProgress,
  Link
} from '@mui/material';
import {
  Security as SecurityIcon,
  Close as CloseIcon,
  Smartphone as SmartphoneIcon
} from '@mui/icons-material';

const MFALoginDialog = ({ 
  open, 
  onClose, 
  onVerify, 
  loading = false,
  error = '',
  username = ''
}) => {
  const [mfaCode, setMfaCode] = useState('');
  const [trustDevice, setTrustDevice] = useState(false);
  const [useBackupCode, setUseBackupCode] = useState(false);

  const handleVerify = () => {
    if (mfaCode.length === 6 || (useBackupCode && mfaCode.length === 8)) {
      onVerify(mfaCode, trustDevice);
    }
  };

  const handleKeyPress = (e) => {
    if (e.key === 'Enter' && (mfaCode.length === 6 || (useBackupCode && mfaCode.length === 8))) {
      handleVerify();
    }
  };

  const handleClose = () => {
    setMfaCode('');
    setTrustDevice(false);
    setUseBackupCode(false);
    onClose();
  };

  return (
    <Dialog open={open} onClose={handleClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <SecurityIcon color="primary" />
            <Typography variant="h6">Two-Factor Authentication</Typography>
          </Box>
          <IconButton onClick={handleClose} size="small">
            <CloseIcon />
          </IconButton>
        </Box>
      </DialogTitle>
      
      <DialogContent>
        {error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        )}
        
        <Alert severity="info" icon={<SmartphoneIcon />} sx={{ mb: 3 }}>
          <Typography variant="body2">
            {useBackupCode 
              ? 'Enter one of your backup codes'
              : 'Enter the 6-digit code from your authenticator app'}
          </Typography>
        </Alert>
        
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Logging in as: <strong>{username}</strong>
        </Typography>
        
        <TextField
          fullWidth
          autoFocus
          label={useBackupCode ? 'Backup Code' : 'Verification Code'}
          value={mfaCode}
          onChange={(e) => {
            const value = useBackupCode 
              ? e.target.value.toUpperCase().replace(/[^A-F0-9]/g, '').slice(0, 8)
              : e.target.value.replace(/\D/g, '').slice(0, 6);
            setMfaCode(value);
          }}
          onKeyPress={handleKeyPress}
          placeholder={useBackupCode ? 'XXXXXXXX' : '000000'}
          inputProps={{ 
            maxLength: useBackupCode ? 8 : 6,
            style: { 
              fontSize: '24px', 
              textAlign: 'center', 
              letterSpacing: '8px',
              fontFamily: 'monospace'
            }
          }}
          sx={{ mb: 2 }}
          disabled={loading}
        />
        
        <FormControlLabel
          control={
            <Checkbox
              checked={trustDevice}
              onChange={(e) => setTrustDevice(e.target.checked)}
              disabled={loading}
            />
          }
          label="Trust this device for 30 days"
        />
        
        <Box sx={{ mt: 2, textAlign: 'center' }}>
          <Link
            component="button"
            variant="body2"
            onClick={() => {
              setUseBackupCode(!useBackupCode);
              setMfaCode('');
            }}
            disabled={loading}
            sx={{ cursor: 'pointer' }}
          >
            {useBackupCode 
              ? 'Use authenticator code instead'
              : 'Lost your device? Use a backup code'}
          </Link>
        </Box>
      </DialogContent>
      
      <DialogActions>
        <Button onClick={handleClose} disabled={loading}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={handleVerify}
          disabled={loading || (useBackupCode ? mfaCode.length !== 8 : mfaCode.length !== 6)}
          startIcon={loading ? <CircularProgress size={20} /> : <SecurityIcon />}
        >
          Verify
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default MFALoginDialog;
