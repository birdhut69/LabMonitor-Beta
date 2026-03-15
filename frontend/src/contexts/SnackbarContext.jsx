/**
 * Global Snackbar / Notification context.
 *
 * Wraps MUI Snackbar + Alert so any component can call
 *   const { showSnackbar } = useSnackbar();
 *   showSnackbar('Saved!', 'success');
 *
 * Severities: 'success' | 'error' | 'warning' | 'info' (default: 'info')
 */
import React, { useState, useCallback } from 'react';
import { Snackbar, Alert } from '@mui/material';
import SnackbarContext from './snackbarContextCore';

export function SnackbarProvider({ children }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [severity, setSeverity] = useState('info');

  const showSnackbar = useCallback((msg, sev = 'info') => {
    setMessage(msg);
    setSeverity(sev);
    setOpen(true);
  }, []);

  const handleClose = useCallback((_event, reason) => {
    if (reason === 'clickaway') return;
    setOpen(false);
  }, []);

  return (
    <SnackbarContext.Provider value={{ showSnackbar }}>
      {children}
      <Snackbar
        open={open}
        autoHideDuration={4000}
        onClose={handleClose}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert onClose={handleClose} severity={severity} variant="filled" sx={{ width: '100%' }}>
          {message}
        </Alert>
      </Snackbar>
    </SnackbarContext.Provider>
  );
}
