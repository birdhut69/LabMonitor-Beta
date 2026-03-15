/* eslint-disable react-refresh/only-export-components */
import React, { createContext, useContext, useState, useCallback } from 'react';
import { Snackbar, Alert } from '@mui/material';

/**
 * Notification Context
 * Manages global notifications and snackbar alerts
 */

const NotificationContext = createContext(null);

export const useNotifications = () => {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error('useNotifications must be used within a NotificationProvider');
  }
  return context;
};

export const NotificationProvider = ({ children }) => {
  const [queue, setQueue] = useState([]);
  const [open, setOpen] = useState(false);
  const [currentNotification, setCurrentNotification] = useState(null);

  /**
   * Process notification queue
   */
  const processQueue = useCallback(() => {
    if (queue.length > 0 && !open) {
      setCurrentNotification(queue[0]);
      setQueue(prev => prev.slice(1));
      setOpen(true);
    }
  }, [queue, open]);

  /**
   * Add notification to queue (capped at 15 to prevent flood)
   */
  const MAX_QUEUE = 15;
  const notify = useCallback((message, severity = 'info', duration = 4000) => {
    const notification = {
      id: Date.now() + Math.random(),
      message,
      severity,
      duration
    };

    setQueue(prev => {
      const next = [...prev, notification];
      return next.length > MAX_QUEUE ? next.slice(next.length - MAX_QUEUE) : next;
    });
  }, []);

  /**
   * Show success notification
   */
  const success = useCallback((message, duration = 4000) => {
    notify(message, 'success', duration);
  }, [notify]);

  /**
   * Show error notification
   */
  const error = useCallback((message, duration = 6000) => {
    notify(message, 'error', duration);
  }, [notify]);

  /**
   * Show warning notification
   */
  const warning = useCallback((message, duration = 5000) => {
    notify(message, 'warning', duration);
  }, [notify]);

  /**
   * Show info notification
   */
  const info = useCallback((message, duration = 4000) => {
    notify(message, 'info', duration);
  }, [notify]);

  /**
   * Handle close
   */
  const handleClose = useCallback((event, reason) => {
    if (reason === 'clickaway') {
      return;
    }
    setOpen(false);
  }, []);

  /**
   * Process queue when it changes
   */
  React.useEffect(() => {
    processQueue();
  }, [processQueue, queue, open]);

  /**
   * Handle transition exit (when notification finishes closing)
   */
  const handleExited = useCallback(() => {
    setCurrentNotification(null);
  }, []);

  const value = {
    notify,
    success,
    error,
    warning,
    info
  };

  return (
    <NotificationContext.Provider value={value}>
      {children}
      <Snackbar
        open={open}
        autoHideDuration={currentNotification?.duration || 4000}
        onClose={handleClose}
        TransitionProps={{ onExited: handleExited }}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      >
        {currentNotification && (
          <Alert
            onClose={handleClose}
            severity={currentNotification.severity}
            variant="filled"
            elevation={6}
            sx={{ width: '100%' }}
          >
            {currentNotification.message}
          </Alert>
        )}
      </Snackbar>
    </NotificationContext.Provider>
  );
};

// Intentionally not exporting the raw context as default to keep this
// module focused on the provider and hooks so fast-refresh remains happy.
