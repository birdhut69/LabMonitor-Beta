import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Box,
  Card,
  CardContent,
  TextField,
  Button,
  Typography,
  Alert,
  Container,
  Link,
  CircularProgress,
  IconButton,
  InputAdornment
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import EmailIcon from '@mui/icons-material/Email';
import LockResetIcon from '@mui/icons-material/LockReset';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import { getErrorMessage, logError } from '../utils/errorHandling';

/**
 * Password Reset Component
 * Handles both password reset request and password reset with token
 */
function PasswordReset() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const resetToken = searchParams.get('token');
  const isResetMode = Boolean(resetToken);

  // Form state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // UI state
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState('');

  /**
   * Validate email format
   */
  const validateEmail = (email) => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
  };

  /**
   * Validate password strength
   */
  const validatePassword = (password) => {
    if (password.length < 8) {
      return 'Password must be at least 8 characters long';
    }
    if (!/[A-Z]/.test(password)) {
      return 'Password must contain at least one uppercase letter';
    }
    if (!/[a-z]/.test(password)) {
      return 'Password must contain at least one lowercase letter';
    }
    if (!/[0-9]/.test(password)) {
      return 'Password must contain at least one number';
    }
    return null;
  };

  /**
   * Handle password reset request (send email)
   */
  const handleRequestReset = async (e) => {
    e.preventDefault();
    setError('');

    // Validate email
    if (!email) {
      setError('Email is required');
      return;
    }
    if (!validateEmail(email)) {
      setError('Please enter a valid email address');
      return;
    }

    setLoading(true);

    try {
      const response = await fetch('/api/password-reset/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });

      if (response.ok) {
        setSuccess(true);
        logError(null, 'Password reset requested', { email, silent: true });
      } else {
        const data = await response.json();
        const errorMessage = typeof data.error === 'string' ? data.error : (data.error?.message || 'Failed to send reset email');
        setError(errorMessage);
        logError(new Error(errorMessage), 'Password reset request', { email, status: response.status });
      }
    } catch (err) {
      const errorMessage = getErrorMessage(err);
      setError(errorMessage);
      logError(err, 'Password reset request', { email });
    } finally {
      setLoading(false);
    }
  };

  /**
   * Handle password reset with token
   */
  const handleResetPassword = async (e) => {
    e.preventDefault();
    setError('');

    // Validate passwords
    if (!password || !confirmPassword) {
      setError('Both password fields are required');
      return;
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      setError(passwordError);
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }

    setLoading(true);

    try {
      const response = await fetch('/api/password-reset/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: resetToken, newPassword: password })
      });

      if (response.ok) {
        setSuccess(true);
        logError(null, 'Password reset successful', { silent: true });
        
        // Redirect to login after 3 seconds
        setTimeout(() => {
          navigate('/login');
        }, 3000);
      } else {
        const data = await response.json();
        const errorMessage = typeof data.error === 'string' ? data.error : (data.error?.message || 'Failed to reset password');
        setError(errorMessage);
        logError(new Error(errorMessage), 'Password reset', { status: response.status });
      }
    } catch (err) {
      const errorMessage = getErrorMessage(err);
      setError(errorMessage);
      logError(err, 'Password reset');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Container maxWidth="sm">
      <Box
        sx={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          py: 4
        }}
      >
        <Card sx={{ width: '100%', maxWidth: 500 }}>
          <CardContent sx={{ p: 4 }}>
            {/* Header */}
            <Box sx={{ display: 'flex', alignItems: 'center', mb: 3 }}>
              <IconButton
                onClick={() => navigate('/login')}
                sx={{ mr: 1 }}
                aria-label="Back to login"
              >
                <ArrowBackIcon />
              </IconButton>
              <Typography variant="h5" component="h1" fontWeight="bold">
                {isResetMode ? 'Reset Password' : 'Forgot Password'}
              </Typography>
            </Box>

            {/* Success Message */}
            {success && (
              <Alert severity="success" sx={{ mb: 3 }}>
                {isResetMode
                  ? 'Password reset successfully! Redirecting to login...'
                  : 'Password reset email sent! Please check your inbox.'}
              </Alert>
            )}

            {/* Error Message */}
            {error && (
              <Alert severity="error" sx={{ mb: 3 }} onClose={() => setError('')}>
                {error}
              </Alert>
            )}

            {!success && (
              <>
                {/* Instructions */}
                <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
                  {isResetMode
                    ? 'Enter your new password below. Make sure it meets all security requirements.'
                    : 'Enter your email address and we will send you a link to reset your password.'}
                </Typography>

                {/* Form */}
                <form onSubmit={isResetMode ? handleResetPassword : handleRequestReset}>
                  {/* Email Input (Request Mode) */}
                  {!isResetMode && (
                    <TextField
                      fullWidth
                      label="Email Address"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      disabled={loading}
                      required
                      autoFocus
                      sx={{ mb: 3 }}
                      InputProps={{
                        startAdornment: (
                          <InputAdornment position="start">
                            <EmailIcon />
                          </InputAdornment>
                        )
                      }}
                    />
                  )}

                  {/* Password Inputs (Reset Mode) */}
                  {isResetMode && (
                    <>
                      <TextField
                        fullWidth
                        label="New Password"
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        disabled={loading}
                        required
                        autoFocus
                        sx={{ mb: 2 }}
                        helperText="At least 8 characters with uppercase, lowercase, and numbers"
                        InputProps={{
                          startAdornment: (
                            <InputAdornment position="start">
                              <LockResetIcon />
                            </InputAdornment>
                          ),
                          endAdornment: (
                            <InputAdornment position="end">
                              <IconButton
                                onClick={() => setShowPassword(!showPassword)}
                                edge="end"
                                aria-label="Toggle password visibility"
                              >
                                {showPassword ? <VisibilityOffIcon /> : <VisibilityIcon />}
                              </IconButton>
                            </InputAdornment>
                          )
                        }}
                      />

                      <TextField
                        fullWidth
                        label="Confirm Password"
                        type={showConfirmPassword ? 'text' : 'password'}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        disabled={loading}
                        required
                        sx={{ mb: 3 }}
                        InputProps={{
                          startAdornment: (
                            <InputAdornment position="start">
                              <LockResetIcon />
                            </InputAdornment>
                          ),
                          endAdornment: (
                            <InputAdornment position="end">
                              <IconButton
                                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                                edge="end"
                                aria-label="Toggle confirm password visibility"
                              >
                                {showConfirmPassword ? <VisibilityOffIcon /> : <VisibilityIcon />}
                              </IconButton>
                            </InputAdornment>
                          )
                        }}
                      />
                    </>
                  )}

                  {/* Submit Button */}
                  <Button
                    type="submit"
                    variant="contained"
                    fullWidth
                    size="large"
                    disabled={loading}
                    sx={{ mb: 2 }}
                  >
                    {loading ? (
                      <CircularProgress size={24} color="inherit" />
                    ) : isResetMode ? (
                      'Reset Password'
                    ) : (
                      'Send Reset Link'
                    )}
                  </Button>

                  {/* Back to Login Link */}
                  <Box sx={{ textAlign: 'center' }}>
                    <Typography variant="body2">
                      Remember your password?{' '}
                      <Link
                        href="/login"
                        onClick={(e) => {
                          e.preventDefault();
                          navigate('/login');
                        }}
                        sx={{ cursor: 'pointer' }}
                      >
                        Back to Login
                      </Link>
                    </Typography>
                  </Box>
                </form>
              </>
            )}
          </CardContent>
        </Card>
      </Box>
    </Container>
  );
}

export default PasswordReset;
