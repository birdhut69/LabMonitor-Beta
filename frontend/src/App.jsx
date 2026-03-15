import React, { useState, useEffect, lazy, Suspense, useCallback } from 'react';
import { Routes, Route, Navigate, useNavigate } from 'react-router-dom';
import LoginPage from './pages/LoginPage';
import PasswordReset from './pages/PasswordReset';
import DashboardShell from './pages/DashboardShell';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import CssBaseline from '@mui/material/CssBaseline';
import { Box, CircularProgress } from '@mui/material';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { DeviceProvider } from './contexts/DeviceContext';
import { NotificationProvider } from './contexts/NotificationContext';
import { SnackbarProvider } from './contexts/SnackbarContext';
import ErrorBoundary from './components/ErrorBoundary';
import PrivacyShield from './components/PrivacyShield';

// Lazy load global UX components
const CommandPalette = lazy(() => import('./components/CommandPalette'));
const ActivityFeed = lazy(() => import('./components/ActivityFeed'));

const getDesignTokens = (mode) => ({
  palette: {
    mode,
    ...(mode === 'light'
      ? {
          // Light mode palette - Modern and clean
          primary: { 
            main: '#2196f3',
            light: '#64b5f6',
            dark: '#1976d2',
          },
          secondary: { 
            main: '#ff6b6b',
            light: '#ff8787',
            dark: '#c92a2a', 
          },
          success: {
            main: '#10b981',
            light: '#34d399',
            dark: '#059669',
          },
          warning: {
            main: '#f59e0b',
            light: '#fbbf24',
            dark: '#d97706',
          },
          error: {
            main: '#ef4444',
            light: '#f87171',
            dark: '#dc2626',
          },
          info: {
            main: '#3b82f6',
            light: '#60a5fa',
            dark: '#2563eb',
          },
          background: {
            default: '#f8fafc',
            paper: '#ffffff',
          },
          text: {
            primary: '#1e293b',
            secondary: '#64748b',
          },
          divider: '#e2e8f0',
        }
      : {
          // Dark mode palette - Sleek and modern
          primary: { 
            main: '#3b82f6',
            light: '#60a5fa',
            dark: '#2563eb',
          },
          secondary: { 
            main: '#f472b6',
            light: '#f9a8d4',
            dark: '#ec4899',
          },
          success: {
            main: '#10b981',
            light: '#34d399',
            dark: '#059669',
          },
          warning: {
            main: '#f59e0b',
            light: '#fbbf24',
            dark: '#d97706',
          },
          error: {
            main: '#ef4444',
            light: '#f87171',
            dark: '#dc2626',
          },
          info: {
            main: '#3b82f6',
            light: '#60a5fa',
            dark: '#2563eb',
          },
          background: {
            default: '#0f172a',
            paper: '#1e293b',
          },
          text: {
            primary: '#f1f5f9',
            secondary: '#94a3b8',
          },
          divider: '#334155',
        }),
  },
  typography: {
    fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    h1: { fontWeight: 800, letterSpacing: '-0.025em' },
    h2: { fontWeight: 700, letterSpacing: '-0.025em' },
    h3: { fontWeight: 700, letterSpacing: '-0.015em' },
    h4: { fontWeight: 700, letterSpacing: '-0.015em' },
    h5: { fontWeight: 600, letterSpacing: '-0.01em' },
    h6: { fontWeight: 600, letterSpacing: '-0.01em' },
    subtitle1: { fontWeight: 500, lineHeight: 1.75 },
    subtitle2: { fontWeight: 500, lineHeight: 1.57 },
    body1: { lineHeight: 1.625 },
    body2: { lineHeight: 1.5 },
    button: { 
      textTransform: 'none', 
      fontWeight: 600,
      letterSpacing: '0.01em',
    },
  },
  shape: {
    borderRadius: 12,
  },
  shadows: [
    'none',
    mode === 'dark' 
      ? '0 1px 3px 0 rgba(0, 0, 0, 0.5), 0 1px 2px 0 rgba(0, 0, 0, 0.3)'
      : '0 1px 3px 0 rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.06)',
    mode === 'dark'
      ? '0 4px 6px -1px rgba(0, 0, 0, 0.5), 0 2px 4px -1px rgba(0, 0, 0, 0.3)'
      : '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)',
    mode === 'dark'
      ? '0 10px 15px -3px rgba(0, 0, 0, 0.5), 0 4px 6px -2px rgba(0, 0, 0, 0.3)'
      : '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.05)',
    mode === 'dark'
      ? '0 20px 25px -5px rgba(0, 0, 0, 0.5), 0 10px 10px -5px rgba(0, 0, 0, 0.3)'
      : '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
    ...Array(20).fill(mode === 'dark' 
      ? '0 25px 50px -12px rgba(0, 0, 0, 0.6)'
      : '0 25px 50px -12px rgba(0, 0, 0, 0.25)'),
  ],
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: {
          scrollbarWidth: 'thin',
          scrollbarColor: mode === 'dark' ? '#475569 #1e293b' : '#cbd5e1 #f1f5f9',
          '&::-webkit-scrollbar': {
            width: '8px',
            height: '8px',
          },
          '&::-webkit-scrollbar-track': {
            background: mode === 'dark' ? '#1e293b' : '#f1f5f9',
          },
          '&::-webkit-scrollbar-thumb': {
            background: mode === 'dark' ? '#475569' : '#cbd5e1',
            borderRadius: '4px',
            '&:hover': {
              background: mode === 'dark' ? '#64748b' : '#94a3b8',
            },
          },
        },
      },
    },
    MuiPaper: {
      styleOverrides: {
        root: {
          backgroundImage: 'none',
        },
        elevation1: {
          boxShadow: mode === 'dark' 
            ? '0 1px 3px 0 rgba(0, 0, 0, 0.5)'
            : '0 1px 3px 0 rgba(0, 0, 0, 0.1)',
        },
      },
    },
    MuiCard: {
      styleOverrides: {
        root: {
          boxShadow: mode === 'dark' 
            ? '0 4px 6px -1px rgba(0, 0, 0, 0.5), 0 2px 4px -1px rgba(0, 0, 0, 0.3)'
            : '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)',
          borderRadius: 16,
          border: `1px solid ${mode === 'dark' ? '#334155' : '#e2e8f0'}`,
          transition: 'transform 0.2s ease-in-out, box-shadow 0.2s ease-in-out',
          '&:hover': {
            transform: 'translateY(-2px)',
            boxShadow: mode === 'dark'
              ? '0 10px 15px -3px rgba(0, 0, 0, 0.6), 0 4px 6px -2px rgba(0, 0, 0, 0.4)'
              : '0 10px 15px -3px rgba(0, 0, 0, 0.15), 0 4px 6px -2px rgba(0, 0, 0, 0.08)',
          },
        },
      },
    },
    MuiButton: {
      styleOverrides: {
        root: {
          borderRadius: 10,
          padding: '8px 20px',
          fontSize: '0.9375rem',
          fontWeight: 600,
          boxShadow: 'none',
          transition: 'all 0.2s ease-in-out',
          '&:hover': {
            boxShadow: 'none',
            transform: 'translateY(-1px)',
          },
          '&:active': {
            transform: 'translateY(0)',
          },
        },
        contained: {
          '&:hover': {
            boxShadow: mode === 'dark'
              ? '0 4px 12px rgba(0, 0, 0, 0.4)'
              : '0 4px 12px rgba(0, 0, 0, 0.15)',
          },
        },
        outlined: {
          borderWidth: '2px',
          '&:hover': {
            borderWidth: '2px',
          },
        },
      },
    },
    MuiChip: {
      styleOverrides: {
        root: {
          fontWeight: 600,
          fontSize: '0.8125rem',
          borderRadius: 8,
        },
      },
    },
    MuiDrawer: {
      styleOverrides: {
        paper: {
          borderRight: 'none',
          backgroundImage: 'none',
        },
      },
    },
    MuiAppBar: {
      styleOverrides: {
        root: {
          boxShadow: 'none',
          borderBottom: `1px solid ${mode === 'dark' ? '#334155' : '#e2e8f0'}`,
          backdropFilter: 'blur(8px)',
          backgroundColor: mode === 'dark' ? 'rgba(30, 41, 59, 0.9)' : 'rgba(255, 255, 255, 0.9)',
        },
      },
    },
    MuiTextField: {
      styleOverrides: {
        root: {
          '& .MuiOutlinedInput-root': {
            borderRadius: 10,
            transition: 'all 0.2s ease-in-out',
            '&:hover': {
              '& > fieldset': {
                borderColor: mode === 'dark' ? '#64748b' : '#94a3b8',
              },
            },
          },
        },
      },
    },
    MuiDialog: {
      styleOverrides: {
        paper: {
          borderRadius: 16,
          boxShadow: mode === 'dark'
            ? '0 20px 25px -5px rgba(0, 0, 0, 0.6), 0 10px 10px -5px rgba(0, 0, 0, 0.4)'
            : '0 20px 25px -5px rgba(0, 0, 0, 0.2), 0 10px 10px -5px rgba(0, 0, 0, 0.1)',
        },
      },
    },
    MuiTooltip: {
      styleOverrides: {
        tooltip: {
          borderRadius: 8,
          fontSize: '0.8125rem',
          padding: '8px 12px',
        },
      },
    },
  },
});

function App() {
  const [mode, setMode] = useState(() => localStorage.getItem('labmonitor_mode') || 'light');

  const handleModeToggle = () => {
    const newMode = mode === 'light' ? 'dark' : 'light';
    setMode(newMode);
    localStorage.setItem('labmonitor_mode', newMode);
  };

  const theme = createTheme(getDesignTokens(mode));

  return (
    <ErrorBoundary componentName="App Root">
      <NotificationProvider>
        <ErrorBoundary componentName="AuthProvider">
          <AuthProvider>
            <ErrorBoundary componentName="DeviceProvider">
              <DeviceProvider>
                <ThemeProvider theme={theme}>
                  <CssBaseline />
                  <SnackbarProvider>
                    <AppContent mode={mode} onModeToggle={handleModeToggle} />
                  </SnackbarProvider>
                </ThemeProvider>
              </DeviceProvider>
            </ErrorBoundary>
          </AuthProvider>
        </ErrorBoundary>
      </NotificationProvider>
    </ErrorBoundary>
  );
}

/**
 * Inner component that lives inside AuthProvider and consumes useAuth().
 * All auth-gated routing and login/logout orchestration lives here.
 */
function AppContent({ mode, onModeToggle }) {
  const navigate = useNavigate();
  const { isAuthenticated, role, loginWithToken, rehydrateFromRefresh } = useAuth();
  const [rehydrated, setRehydrated] = useState(false);

  // Redirect to login when not authenticated (only after rehydration attempt)
  useEffect(() => {
    if (rehydrated && !isAuthenticated) {
      navigate('/login');
    }
  }, [isAuthenticated, rehydrated, navigate]);

  // Cleanup legacy tokens from localStorage
  useEffect(() => {
    try {
      localStorage.removeItem('labmonitor_refreshToken');
      localStorage.removeItem('refreshToken');
    } catch (e) {
      console.debug('Ignored error clearing legacy tokens', e);
    }
  }, []);

  // Rehydrate access token from HttpOnly refresh cookie on mount (run once)
  // Also check for auto-login token passed via URL hash from the Electron shell
  useEffect(() => {
    let handled = false;
    try {
      const hash = window.location.hash;
      if (hash) {
        const params = new URLSearchParams(hash.substring(1));
        const autoToken = params.get('autoToken');
        if (autoToken) {
          // Clear the hash to avoid token leaking in URL
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
          loginWithToken(autoToken, '', '');
          handled = true;
          setRehydrated(true);
        }
      }
    } catch (e) { console.debug('Auto-token handling error', e); }
    if (!handled) {
      rehydrateFromRefresh().finally(() => setRehydrated(true));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dev helper: seed an access token from Vite env var when present
  useEffect(() => {
    try {
      if (import.meta.env?.VITE_SEED_TOKEN && !import.meta.env.PROD) {
        loginWithToken(import.meta.env.VITE_SEED_TOKEN, 'dev-user', 'admin');
      }
    } catch (e) { console.debug('Dev seed token handling error', e); }
  }, [loginWithToken]);

  const handleLogin = useCallback((token, username, userRole, _rememberMe) => {
    loginWithToken(token, username, userRole);
    navigate('/dashboard');
  }, [loginWithToken, navigate]);

  return (
    <>
      {/* Show loading indicator during auth rehydration */}
      {!rehydrated && (
        <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh' }}>
          <CircularProgress size={40} />
        </Box>
      )}
      {rehydrated && (
        <>
          {/* Privacy Shield - hides dashboard during screen share (Ctrl+Shift+H) */}
          {isAuthenticated && <PrivacyShield />}
          {/* Global UX Components - Available everywhere when logged in */}
          {isAuthenticated && (
            <Suspense fallback={null}>
              <CommandPalette />
              <ActivityFeed />
            </Suspense>
          )}
          <Routes>
            <Route path="/login" element={<LoginPage onLogin={handleLogin} />} />
            <Route path="/password-reset" element={<PasswordReset />} />
            <Route 
              path="/dashboard/*" 
              element={
                isAuthenticated ? (
                  <ErrorBoundary componentName="DashboardShell">
                    <DashboardShell 
                      mode={mode} 
                      onModeToggle={onModeToggle} 
                    />
                  </ErrorBoundary>
                ) : (
                  <Navigate to="/login" />
                )
              } 
            />
            <Route path="*" element={<Navigate to={isAuthenticated ? "/dashboard" : "/login"} />} />
          </Routes>
        </>
      )}
    </>
  );
}

export default App; 