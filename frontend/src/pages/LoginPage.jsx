import React, { useState } from 'react';
import {
  Box,
  CardContent,
  TextField,
  Button,
  Typography,
  Switch,
  FormControlLabel,
  Alert,
  Paper,
  InputAdornment,
  IconButton,
  Fade,
  Slide
} from '@mui/material';
import {
  Visibility,
  VisibilityOff,
  Lock as LockIcon,
  Person as PersonIcon,
  School as SchoolIcon,
  Security as SecurityIcon
} from '@mui/icons-material';
import MFALoginDialog from '../components/MFALoginDialog';

function LoginPage({ onLogin }) {
  // Force login-only UI (signup disabled)
  const isLogin = true;
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('assistant');
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [failures, setFailures] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(null);
  const [passwordStrength, setPasswordStrength] = useState(0);
  
  // MFA state
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaError, setMfaError] = useState('');
  const [_mfaUserId, _setMfaUserId] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    // client-side rate limiting / temporary lockout
    if (lockedUntil && new Date() < new Date(lockedUntil)) {
      setError(`Too many failed attempts. Try again at ${new Date(lockedUntil).toLocaleTimeString()}`);
      return;
    }

    setIsLoading(true);

    if (!username.trim() || !password.trim()) {
      setError('Please enter both username and password');
      setIsLoading(false);
      return;
    }

    if (username.trim().length < 3) {
      setError('Username must be at least 3 characters long');
      setIsLoading(false);
      return;
    }

    if (password.length < 6) {
      setError('Password must be at least 6 characters long');
      setIsLoading(false);
      return;
    }

    try {
      const endpoint = isLogin ? '/api/login' : '/api/register';
      
      // Generate device ID for MFA trusted devices
      let deviceId = localStorage.getItem('deviceId');
      if (!deviceId) {
        deviceId = 'device_' + (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substr(2, 9));
        localStorage.setItem('deviceId', deviceId);
      }
      
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Ensure cookies are included for refresh-token HttpOnly cookie
        credentials: 'include',
        body: JSON.stringify({ 
          username: username.trim().toLowerCase(), 
          password: password,
          role: role,
          deviceId: deviceId
        })
      });

      const data = await response.json();

      if (response.ok) {
        if (isLogin) {
          // Do not persist tokens in localStorage; use centralized in-memory store in App
          onLogin(data.token, data.username, data.role, rememberMe);
        } else {
          // Registration path is disabled in this build; just clear form
          setError('');
          setUsername('');
          setPassword('');
          setRole('assistant');
        }
        // reset failure counter on success
        setFailures(0);
        setLockedUntil(null);
      } else {
        // Check if MFA is required
          if (data.mfaRequired && data.userId) {
          setMfaRequired(true);
          _setMfaUserId(data.userId);
          setMfaError('');
        } else {
          const errObj = data && data.error;
          const errMsg = typeof errObj === 'string' ? errObj : (errObj && errObj.message) ? errObj.message : (errObj ? JSON.stringify(errObj) : 'An error occurred');
          setError(errMsg);
          const newFailures = failures + 1;
          setFailures(newFailures);
          // simple exponential backoff lockout after 5 failures
          if (newFailures >= 5) {
            const lockMs = Math.min(5 * 60 * 1000, (newFailures - 4) * 60 * 1000); // up to 5 minutes
            setLockedUntil(new Date(Date.now() + lockMs).toISOString());
          }
        }
      }
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };
  
  const handleMFAVerify = async (mfaCode, trustDevice) => {
    setIsLoading(true);
    setMfaError('');
    
    try {
      let deviceId = localStorage.getItem('deviceId');
      if (!deviceId) {
        deviceId = 'device_' + (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substr(2, 9));
        localStorage.setItem('deviceId', deviceId);
      }
      
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ 
          username: username.trim().toLowerCase(), 
          password: password,
          mfaToken: mfaCode,
          deviceId: deviceId,
          trustDevice: trustDevice,
          deviceName: navigator.userAgent || 'Unknown Device'
        })
      });

      const data = await response.json();

      if (response.ok) {
        setMfaRequired(false);
        // Do not persist token to localStorage; App will store in-memory
        onLogin(data.token, data.username, data.role, rememberMe);
        // reset failure counter on success
        setFailures(0);
        setLockedUntil(null);
        } else {
        const mErr = data && data.error;
        const mErrMsg = typeof mErr === 'string' ? mErr : (mErr && mErr.message) ? mErr.message : (mErr ? JSON.stringify(mErr) : 'Invalid MFA code');
        if (data.attemptsRemaining !== undefined) {
          setMfaError(`${mErrMsg}. ${data.attemptsRemaining} attempts remaining.`);
        } else {
          setMfaError(mErrMsg);
        }
      }
    } catch {
      setMfaError('Network error. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };
  
  const handleMFAClose = () => {
    setMfaRequired(false);
    setMfaError('');
    _setMfaUserId('');
  };

  // signup toggle removed — registration is disabled

  const evaluatePassword = (pw) => {
    if (!pw) return 0;
    let score = 0;
    if (pw.length >= 8) score += 1;
    if (/[A-Z]/.test(pw)) score += 1;
    if (/[0-9]/.test(pw)) score += 1;
    if (/[^A-Za-z0-9]/.test(pw)) score += 1;
    setPasswordStrength(score);
  };

  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
        p: 2
      }}
    >
      <Slide direction="up" in={true} mountOnEnter unmountOnExit>
        <Paper
          elevation={24}
          sx={{
            maxWidth: 450,
            width: '100%',
            borderRadius: 4,
            overflow: 'hidden',
            background: 'rgba(255, 255, 255, 0.95)',
            backdropFilter: 'blur(10px)',
            border: '1px solid rgba(255, 255, 255, 0.2)'
          }}
        >
          {/* Header */}
          <Box
            sx={{
              background: 'linear-gradient(135deg, #1976d2 0%, #1565c0 100%)',
              color: 'white',
              p: { xs: 2.5, sm: 4 },
              textAlign: 'center',
              position: 'relative',
              overflow: 'hidden'
            }}
          >
            <Box
              sx={{
                position: 'absolute',
                top: -50,
                right: -50,
                width: 100,
                height: 100,
                borderRadius: '50%',
                background: 'rgba(255, 255, 255, 0.1)',
                animation: 'float 6s ease-in-out infinite'
              }}
            />
            <Box
              sx={{
                position: 'absolute',
                bottom: -30,
                left: -30,
                width: 80,
                height: 80,
                borderRadius: '50%',
                background: 'rgba(255, 255, 255, 0.1)',
                animation: 'float 8s ease-in-out infinite reverse'
              }}
            />
            
            <Box
              component="img"
              src="/lockstep-logo.png"
              alt="Icywall LockStep"
              sx={{
                width: { xs: 72, sm: 100 },
                height: { xs: 72, sm: 100 },
                mx: 'auto',
                mb: 2,
                borderRadius: 3,
                objectFit: 'contain',
                bgcolor: 'rgba(255, 255, 255, 0.9)',
                p: 0.5,
              }}
            />
            
            <Typography variant="h4" sx={{ fontWeight: 700, mb: 1, fontSize: { xs: '1.5rem', sm: '2.125rem' } }}>
              Icywall LockStep
            </Typography>
            <Typography variant="body2" sx={{ opacity: 0.7, mb: 1 }}>
              icywall.tech
            </Typography>
            <Typography variant="body1" sx={{ opacity: 0.9 }}>
              {isLogin ? 'Welcome back!' : 'Create your account'}
            </Typography>
          </Box>

          {/* Form */}
          <CardContent sx={{ p: { xs: 2.5, sm: 4 } }}>
            <Fade in={true} timeout={800}>
              <Box component="form" onSubmit={handleSubmit}>
                {error && (
                  <Alert severity="error" sx={{ mb: 3, borderRadius: 2 }}>
                    {error}
                  </Alert>
                )}

                {/* Username Field */}
                <TextField
                  fullWidth
                  label="Username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  margin="normal"
                  variant="outlined"
                  InputProps={{
                    startAdornment: (
                      <InputAdornment position="start">
                        <PersonIcon color="primary" />
                      </InputAdornment>
                    ),
                  }}
                  sx={{
                    '& .MuiOutlinedInput-root': {
                      borderRadius: 2,
                      '&:hover fieldset': {
                        borderColor: 'primary.main',
                      },
                    },
                  }}
                />

                {/* Password Field */}
                <TextField
                  fullWidth
                  label="Password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); evaluatePassword(e.target.value); }}
                  margin="normal"
                  variant="outlined"
                  inputProps={{ 'aria-describedby': 'password-help' }}
                  InputProps={{
                    startAdornment: (
                      <InputAdornment position="start">
                        <LockIcon color="primary" />
                      </InputAdornment>
                    ),
                    endAdornment: (
                      <InputAdornment position="end">
                        <IconButton
                          onClick={() => setShowPassword(!showPassword)}
                          edge="end"
                        >
                          {showPassword ? <VisibilityOff /> : <Visibility />}
                        </IconButton>
                      </InputAdornment>
                    ),
                  }}
                  sx={{
                    '& .MuiOutlinedInput-root': {
                      borderRadius: 2,
                      '&:hover fieldset': {
                        borderColor: 'primary.main',
                      },
                    },
                  }}
                />

                {/* Password strength meter */}
                <Box sx={{ mt: 1, mb: 1 }} aria-hidden>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <Box sx={{ width: '100%', bgcolor: '#eee', height: 8, borderRadius: 2, overflow: 'hidden' }}>
                      <Box sx={{ width: `${(passwordStrength/4)*100}%`, height: '100%', bgcolor: passwordStrength >= 3 ? 'success.main' : 'warning.main', transition: 'width 200ms' }} />
                    </Box>
                    <Typography variant="caption" sx={{ width: 96, textAlign: 'right' }} id="password-help">
                      {password ? (['Very weak','Weak','Okay','Good','Strong'][passwordStrength]) : 'Enter a password'}
                    </Typography>
                  </Box>
                </Box>

                {/* Role Selection (for registration) */}
                {!isLogin && (
                  <Box sx={{ mt: 2, mb: 2 }}>
                    <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
                      Select your role:
                    </Typography>
                    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                      <Button
                        variant={role === 'assistant' ? 'contained' : 'outlined'}
                        onClick={() => setRole('assistant')}
                        startIcon={<SchoolIcon />}
                        sx={{ 
                          flex: '1 1 30%', 
                          borderRadius: 2,
                          py: 1.2,
                          fontSize: '0.8rem'
                        }}
                      >
                        Assistant
                      </Button>
                      <Button
                        variant={role === 'teacher' ? 'contained' : 'outlined'}
                        onClick={() => setRole('teacher')}
                        startIcon={<SchoolIcon />}
                        sx={{ 
                          flex: '1 1 30%', 
                          borderRadius: 2,
                          py: 1.2,
                          fontSize: '0.8rem'
                        }}
                      >
                        Teacher
                      </Button>
                      <Button
                        variant={role === 'admin' ? 'contained' : 'outlined'}
                        onClick={() => setRole('admin')}
                        startIcon={<SecurityIcon />}
                        sx={{ 
                          flex: '1 1 30%', 
                          borderRadius: 2,
                          py: 1.2,
                          fontSize: '0.8rem'
                        }}
                      >
                        Admin
                      </Button>
                    </Box>
                  </Box>
                )}

                {/* Remember me */}
                {isLogin && (
                  <FormControlLabel
                    control={<Switch checked={rememberMe} onChange={(e) => setRememberMe(e.target.checked)} inputProps={{ 'aria-label': 'Remember me' }} />}
                    label="Remember me"
                    sx={{ mt: 1 }}
                  />
                )}

                {/* Submit Button */}
                <Button
                  type="submit"
                  fullWidth
                  variant="contained"
                  disabled={isLoading}
                  sx={{
                    mt: 3,
                    mb: 2,
                    py: 1.5,
                    borderRadius: 2,
                    fontSize: '1.1rem',
                    fontWeight: 600,
                    background: 'linear-gradient(135deg, #1976d2 0%, #1565c0 100%)',
                    '&:hover': {
                      background: 'linear-gradient(135deg, #1565c0 0%, #0d47a1 100%)',
                      transform: 'translateY(-2px)',
                      boxShadow: 4
                    },
                    transition: 'all 0.3s ease'
                  }}
                >
                  {isLoading ? (
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Box
                        sx={{
                          width: 20,
                          height: 20,
                          border: '2px solid rgba(255,255,255,0.3)',
                          borderTop: '2px solid white',
                          borderRadius: '50%',
                          animation: 'spin 1s linear infinite'
                        }}
                      />
                      {isLogin ? 'Signing in...' : 'Creating account...'}
                    </Box>
                  ) : (
                    isLogin ? 'Sign In' : 'Create Account'
                  )}
                </Button>

                {/* Forgot Password Link */}
                {isLogin && (
                  <Box sx={{ textAlign: 'center', mt: 2 }}>
                    <Button
                      variant="text"
                      size="small"
                      onClick={() => window.location.href = '/password-reset'}
                      sx={{
                        color: 'text.secondary',
                        '&:hover': {
                          color: 'primary.main'
                        }
                      }}
                    >
                      Forgot your password?
                    </Button>
                  </Box>
                )}

                {/* Signup option removed; registration disabled */}
              </Box>
            </Fade>
          </CardContent>
        </Paper>
      </Slide>
      
      {/* MFA Login Dialog */}
      <MFALoginDialog
        open={mfaRequired}
        onClose={handleMFAClose}
        onVerify={handleMFAVerify}
        loading={isLoading}
        error={mfaError}
        username={username}
      />

      {/* CSS Animations */}
      <style>
        {`
          @keyframes float {
            0%, 100% { transform: translateY(0px); }
            50% { transform: translateY(-20px); }
          }
          @keyframes spin {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
          }
        `}
      </style>
    </Box>
  );
}

export default LoginPage; 