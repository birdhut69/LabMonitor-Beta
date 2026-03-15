const express = require('express');
const router = express.Router();
const User = require('../models/User');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const RefreshToken = require('../models/RefreshToken');
const logger = require('../utils/logger');
const { validateLogin, validateRegister, sanitizeInput } = require('../middleware/validation');
const config = require('../config');

// Apply input sanitization to all routes
router.use(sanitizeInput);

// POST /api/register
// Registration is disabled by default in production. Enable by setting
// ALLOW_REGISTRATION=true in .env if you explicitly want runtime registration.
const allowRegister = process.env.ALLOW_REGISTRATION === 'true';
router.post('/register', validateRegister, async (req, res) => {
  if (!allowRegister) {
    return res.status(403).json({ error: 'Registration is disabled' });
  }
  try {
    const { username, password, role } = req.body;
    
    // Check if username already exists
    const existingUser = await User.findOne({ username: username.toLowerCase() });
    if (existingUser) {
      return res.status(400).json({ error: 'Username already exists' });
    }
    
    // Hash password with configured salt rounds for security
    const passwordHash = await bcrypt.hash(password, config.auth.bcryptRounds);
    
    // Prevent self-registration as superadmin — only existing superadmins can promote
    const safeRole = (role === 'superadmin') ? 'assistant' : (role || 'assistant');
    
    // Create user
    const user = await User.create({ 
      username: username.toLowerCase(), 
      passwordHash, 
      role: safeRole
    });
    
    res.status(201).json({ 
      message: 'User registered successfully',
      username: user.username, 
      role: user.role 
    });
  } catch (err) {
    logger.error('Registration error:', { error: err.message });
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/login
router.post('/login', validateLogin, async (req, res) => {
  try {
    const { username, email, password, mfaToken, deviceId, trustDevice } = req.body;
    
    // Find user by username or email (case-insensitive)
    let user;
    if (email) {
      user = await User.findOne({ email: email.toLowerCase() });
    } else if (username) {
      user = await User.findOne({ username: username.toLowerCase() });
    }
    
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    // Check if account is locked
    if (user.lockedUntil && user.lockedUntil > Date.now()) {
      const remainingMinutes = Math.ceil((user.lockedUntil - Date.now()) / 60000);
      return res.status(423).json({ 
        error: `Account locked due to too many failed attempts. Try again in ${remainingMinutes} minutes.`,
        lockedUntil: user.lockedUntil
      });
    }
    
    // Verify password
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      // Increment failed login attempts
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      
      // Lock account after 5 failed attempts
      if (user.failedLoginAttempts >= 5) {
        user.lockedUntil = Date.now() + (15 * 60 * 1000); // Lock for 15 minutes
        await user.save();
        return res.status(423).json({ 
          error: 'Account locked due to too many failed attempts. Try again in 15 minutes.',
          lockedUntil: user.lockedUntil
        });
      }
      
      await user.save();
      return res.status(401).json({ 
        error: 'Invalid username or password'
      });
    }
    
    // Reset failed login attempts on successful login
    user.failedLoginAttempts = 0;
    user.lockedUntil = null;
    
    // Check if MFA is enabled for this user
    const MFAService = require('../services/mfaService');
    const mfaStatus = await MFAService.getMFAStatus(user._id);
    
    // If MFA is enabled and no MFA token provided, require MFA
    if (mfaStatus.enabled && !mfaToken) {
      // Check if device is trusted
      if (deviceId) {
        const MFA = require('../models/MFA');
        const mfa = await MFA.findOne({ userId: user._id });
        if (mfa && mfa.isTrustedDevice(deviceId)) {
          // Device is trusted, skip MFA
          // (continue to token generation below)
        } else {
          // Require MFA token — use short-lived JWT challenge instead of raw userId
          const mfaChallengeToken = require('jsonwebtoken').sign(
            { userId: user._id.toString(), purpose: 'mfa-challenge' },
            config.auth.jwtSecret,
            { expiresIn: '5m', algorithm: 'HS256' }
          );
          return res.status(403).json({
            error: 'MFA required',
            mfaRequired: true,
            mfaChallengeToken
          });
        }
      } else {
        // Require MFA token — use short-lived JWT challenge instead of raw userId
        const mfaChallengeToken = require('jsonwebtoken').sign(
          { userId: user._id.toString(), purpose: 'mfa-challenge' },
          config.auth.jwtSecret,
          { expiresIn: '5m', algorithm: 'HS256' }
        );
        return res.status(403).json({
          error: 'MFA required',
          mfaRequired: true,
          mfaChallengeToken
        });
      }
    }
    
    // If MFA token provided, verify it
    if (mfaToken) {
      const mfaResult = await MFAService.verifyMFAToken(user._id, mfaToken, deviceId);
      
      if (!mfaResult.success) {
        return res.status(401).json({
          error: mfaResult.error || 'Invalid MFA token',
          attemptsRemaining: mfaResult.attemptsRemaining,
          lockedUntil: mfaResult.lockedUntil
        });
      }
      
      // If user wants to trust this device
      if (trustDevice && deviceId && !mfaResult.trusted) {
        const deviceInfo = {
          deviceId,
          deviceName: req.body.deviceName || 'Unknown Device',
          ipAddress: req.ip || req.connection.remoteAddress,
          userAgent: req.headers['user-agent']
        };
        
        await MFAService.addTrustedDevice(user._id, deviceInfo);
      }
    }
    
    // Create a refresh token document and sign a short-lived JWT access token
    const refreshDoc = await RefreshToken.createTokenForUser(user._id, { deviceId, expiresDays: parseInt(process.env.REFRESH_TOKEN_EXPIRES_DAYS || '30', 10) });

    // Sign access token
    const tokenPayload = { userId: user._id.toString(), username: user.username, role: user.role };
    const token = jwt.sign(tokenPayload, config.auth.jwtSecret, { algorithm: 'HS256', expiresIn: config.auth.jwtExpiresIn || '1h' });

    // Try setting refresh token cookie (best-effort)
    try {
      // Use explicit environment variables to control cookie behavior
      const cookiePath = process.env.REFRESH_COOKIE_PATH || (process.env.NODE_ENV === 'production' ? '/api/auth' : '/');
      const sameSite = process.env.REFRESH_COOKIE_SAMESITE || (process.env.NODE_ENV === 'production' ? 'strict' : 'lax');
      const secure = process.env.REFRESH_COOKIE_SECURE !== undefined
        ? process.env.REFRESH_COOKIE_SECURE === 'true'
        : (process.env.FORCE_HTTPS === 'true');
      const maxAgeDays = parseInt(process.env.REFRESH_COOKIE_MAX_AGE_DAYS || process.env.REFRESH_TOKEN_EXPIRES_DAYS || '30', 10);
      const cookieOpts = {
        httpOnly: true,
        secure,
        sameSite,
        path: cookiePath,
        maxAge: (maxAgeDays * 24 * 60 * 60 * 1000)
      };
      res.cookie('refreshToken', refreshDoc.token, cookieOpts);
      try { const logger = require('../utils/logger'); logger.info({ userId: user._id.toString(), path: cookieOpts.path, sameSite: cookieOpts.sameSite }, 'Set refresh token cookie'); } catch (e) {}
    } catch (e) {
      // best-effort: don't fail login if cookie can't be set
      logger.warn('Failed to set refresh token cookie', { error: e && e.message ? e.message : e });
    }
    
    // Update last login time (optional)
    user.lastLogin = new Date();
    await user.save();

    // Return token — refresh token is ONLY sent via HttpOnly cookie to prevent XSS capture.
    // API-only clients that need the refresh token should use a dedicated /api/auth/token endpoint.
    res.json({
      message: 'Login successful',
      token,
      username: user.username,
      role: user.role,
      mfaEnabled: mfaStatus.enabled
    });
  } catch (err) {
    logger.error('Login error:', { error: err.message });
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Middleware to require JWT (local to this routes file)
function requireAuth(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) {
    return res.status(401).json({ 
      success: false,
      error: 'Missing token',
      message: 'Authorization header is required'
    });
  }
  try {
    req.user = jwt.verify(auth.slice(7), config.auth.jwtSecret, { algorithms: ['HS256'] });
    next();
  } catch (error) {
    res.status(401).json({ 
      success: false,
      error: 'Invalid token',
      message: 'Token verification failed'
    });
  }
}

// GET /api/me
router.get('/me', requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ username: user.username, role: user.role });
  } catch (error) {
    logger.error({ error }, 'Error fetching current user');
    res.status(500).json({ error: 'Failed to fetch user' });
  }
});

// ──────────────────────────────────────────────────────────────────────────────
// User Management API (superadmin & admin only)
// ──────────────────────────────────────────────────────────────────────────────
const { protect, requireMinRole, ROLE_LEVELS } = require('../middleware/auth');

// GET /api/users/manage — List all users
router.get('/manage', protect, requireMinRole('admin'), async (req, res) => {
  try {
    const filter = {};
    // Non-superadmins can only see users at or below their level
    if (req.user.role !== 'superadmin' && req.user.organizationId) {
      filter.organizationId = req.user.organizationId;
    }
    const users = await User.find(filter)
      .select('username email role status lastLogin createdAt organizationId')
      .sort({ createdAt: -1 })
      .lean();
    res.json({ success: true, users });
  } catch (err) {
    logger.error('List users error:', { error: err.message });
    res.status(500).json({ error: 'Failed to list users' });
  }
});

// Password policy enforcer — matches registration requirements
const VALID_ROLES = ['assistant', 'teacher', 'admin', 'superadmin'];
function validatePasswordPolicy(password) {
  if (!password || typeof password !== 'string') return 'Password is required';
  if (password.length < 12) return 'Password must be at least 12 characters';
  if (password.length > 128) return 'Password must not exceed 128 characters';
  if (!/[A-Z]/.test(password)) return 'Password must contain at least one uppercase letter';
  if (!/[a-z]/.test(password)) return 'Password must contain at least one lowercase letter';
  if (!/[0-9]/.test(password)) return 'Password must contain at least one number';
  if (!/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(password)) return 'Password must contain at least one special character';
  return null;
}

function validateUsername(username) {
  if (!username || typeof username !== 'string') return 'Username is required';
  if (username.length < 3) return 'Username must be at least 3 characters';
  if (username.length > 50) return 'Username must not exceed 50 characters';
  if (!/^[a-zA-Z0-9_.-]+$/.test(username)) return 'Username may only contain letters, numbers, underscores, dots, and hyphens';
  return null;
}

// POST /api/users/manage — Create a new user (superadmin/admin)
router.post('/manage', protect, requireMinRole('admin'), async (req, res) => {
  try {
    const { username, password, email, role } = req.body;

    // Validate username format
    const usernameError = validateUsername(username);
    if (usernameError) return res.status(400).json({ error: usernameError });

    // Enforce password policy
    const passwordError = validatePasswordPolicy(password);
    if (passwordError) return res.status(400).json({ error: passwordError });

    // Validate role
    if (role && !VALID_ROLES.includes(role)) {
      return res.status(400).json({ error: `Invalid role. Must be one of: ${VALID_ROLES.join(', ')}` });
    }

    // Validate email format if provided
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Invalid email format' });
    }

    // Prevent creating users with higher or equal role (admins can't make admins)
    const callerLevel = ROLE_LEVELS[req.user.role] || 0;
    const targetLevel = ROLE_LEVELS[role] || 0;
    if (targetLevel >= callerLevel) {
      return res.status(403).json({ error: 'Cannot create a user with equal or higher role than your own' });
    }

    const existing = await User.findOne({ username: username.toLowerCase() });
    if (existing) return res.status(400).json({ error: 'Username already exists' });

    const passwordHash = await bcrypt.hash(password, config.auth.bcryptRounds);
    const newUser = await User.create({
      username: username.toLowerCase(),
      passwordHash,
      email: email ? email.toLowerCase() : undefined,
      role: role || 'assistant',
      organizationId: req.user.organizationId || undefined,
    });

    res.status(201).json({
      success: true,
      user: { _id: newUser._id, username: newUser.username, role: newUser.role, status: newUser.status }
    });
  } catch (err) {
    logger.error('Create user error:', { error: err.message });
    res.status(500).json({ error: 'Failed to create user' });
  }
});

// PUT /api/users/manage/:id — Update user role / status
router.put('/manage/:id', protect, requireMinRole('admin'), async (req, res) => {
  try {
    const targetUser = await User.findById(req.params.id);
    if (!targetUser) return res.status(404).json({ error: 'User not found' });

    const callerLevel = ROLE_LEVELS[req.user.role] || 0;
    const currentTargetLevel = ROLE_LEVELS[targetUser.role] || 0;

    // Can't edit users at or above your own level (unless you are superadmin editing yourself)
    if (currentTargetLevel >= callerLevel && req.user._id.toString() !== targetUser._id.toString()) {
      return res.status(403).json({ error: 'Cannot modify a user with equal or higher role' });
    }

    const { role, status, email } = req.body;

    // If changing role, ensure new role is below caller's level
    if (role) {
      const newTargetLevel = ROLE_LEVELS[role] || 0;
      if (newTargetLevel >= callerLevel) {
        return res.status(403).json({ error: 'Cannot promote user to equal or higher role than your own' });
      }
      targetUser.role = role;
    }

    if (status && ['active', 'inactive', 'suspended'].includes(status)) {
      targetUser.status = status;
    }
    if (email !== undefined) targetUser.email = email ? email.toLowerCase() : undefined;

    await targetUser.save();
    res.json({
      success: true,
      user: { _id: targetUser._id, username: targetUser.username, role: targetUser.role, status: targetUser.status }
    });
  } catch (err) {
    logger.error('Update user error:', { error: err.message });
    res.status(500).json({ error: 'Failed to update user' });
  }
});

// DELETE /api/users/manage/:id — Delete user (superadmin only)
router.delete('/manage/:id', protect, requireMinRole('superadmin'), async (req, res) => {
  try {
    const targetUser = await User.findById(req.params.id);
    if (!targetUser) return res.status(404).json({ error: 'User not found' });

    // Prevent deleting yourself
    if (req.user._id.toString() === targetUser._id.toString()) {
      return res.status(400).json({ error: 'Cannot delete your own account' });
    }

    await User.deleteOne({ _id: targetUser._id });
    // Clean up related refresh tokens
    try { await RefreshToken.deleteMany({ userId: targetUser._id }); } catch (_) {}

    res.json({ success: true, message: `User '${targetUser.username}' deleted` });
  } catch (err) {
    logger.error('Delete user error:', { error: err.message });
    res.status(500).json({ error: 'Failed to delete user' });
  }
});

// PUT /api/users/manage/:id/reset-password — Reset user password (admin+)
router.put('/manage/:id/reset-password', protect, requireMinRole('admin'), async (req, res) => {
  try {
    const targetUser = await User.findById(req.params.id);
    if (!targetUser) return res.status(404).json({ error: 'User not found' });

    const callerLevel = ROLE_LEVELS[req.user.role] || 0;
    const targetLevel = ROLE_LEVELS[targetUser.role] || 0;
    if (targetLevel >= callerLevel) {
      return res.status(403).json({ error: 'Cannot reset password of a user with equal or higher role' });
    }

    const { newPassword } = req.body;
    const pwError = validatePasswordPolicy(newPassword);
    if (pwError) {
      return res.status(400).json({ error: pwError });
    }

    targetUser.passwordHash = await bcrypt.hash(newPassword, config.auth.bcryptRounds);
    targetUser.failedLoginAttempts = 0;
    targetUser.lockedUntil = null;
    await targetUser.save();

    // Invalidate all refresh tokens for this user
    try { await RefreshToken.deleteMany({ userId: targetUser._id }); } catch (_) {}

    res.json({ success: true, message: 'Password reset successfully' });
  } catch (err) {
    logger.error('Reset password error:', { error: err.message });
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

module.exports = router; 
