const express = require('express');
const router = express.Router();
const MFAService = require('../services/mfaService');
const { requireAuth } = require('../middleware/jwtAuth');
const logger = require('../utils/logger');
const config = require('../config');

/**
 * @route GET /api/mfa/status
 * @desc Get MFA status for current user
 * @access Private
 */
router.get('/status', requireAuth, async (req, res) => {
  try {
    const userId = req.user._id;
    const status = await MFAService.getMFAStatus(userId);
    
    res.json({
      success: true,
      ...status
    });
  } catch (error) {
    logger.error('Get MFA status error:', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Failed to get MFA status',
      message: error.message
    });
  }
});

/**
 * @route POST /api/mfa/setup
 * @desc Generate MFA secret and QR code for setup
 * @access Private
 */
router.post('/setup', requireAuth, async (req, res) => {
  try {
    const userId = req.user._id;
    const username = req.user.username;
    
    // Generate secret and QR code
    const { secret, qrCode, otpauthUrl } = await MFAService.generateSecret(username);
    
    // Setup MFA (but don't enable yet)
    const { mfa, backupCodes } = await MFAService.setupMFA(userId, secret);
    
    res.json({
      success: true,
      message: 'MFA setup initiated. Scan the QR code with your authenticator app.',
      qrCode,
      secret,
      otpauthUrl,
      backupCodes, // Show backup codes once during setup
      enabled: false
    });
  } catch (error) {
    logger.error('MFA setup error:', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Failed to setup MFA',
      message: error.message
    });
  }
});

/**
 * @route POST /api/mfa/verify-setup
 * @desc Verify MFA token and enable MFA
 * @access Private
 */
router.post('/verify-setup', requireAuth, async (req, res) => {
  try {
    const userId = req.user._id;
    const { token } = req.body;
    
    if (!token) {
      return res.status(400).json({
        success: false,
        error: 'Token is required'
      });
    }

    // Verify the token
    const result = await MFAService.verifyMFAToken(userId, token);
    
    if (result.success) {
      // Enable MFA
      await MFAService.enableMFA(userId);
      
      return res.json({
        success: true,
        message: 'MFA enabled successfully',
        enabled: true
      });
    } else {
      return res.status(400).json({
        success: false,
        error: result.error,
        attemptsRemaining: result.attemptsRemaining
      });
    }
  } catch (error) {
    logger.error('MFA verify setup error:', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Failed to verify MFA setup',
      message: error.message
    });
  }
});

/**
 * @route POST /api/mfa/verify
 * @desc Verify MFA token during login
 * @access Public (but requires userId in body)
 */
router.post('/verify', async (req, res) => {
  try {
    const { userId: rawUserId, mfaChallengeToken, token, deviceId, trustDevice } = req.body;
    
    // Resolve userId: prefer secure mfaChallengeToken, fallback to raw userId for backward compat
    let userId = rawUserId;
    if (mfaChallengeToken) {
      try {
        const jwt = require('jsonwebtoken');
        const decoded = jwt.verify(mfaChallengeToken, config.auth.jwtSecret, { algorithms: ['HS256'] });
        if (decoded.purpose !== 'mfa-challenge') {
          return res.status(400).json({ success: false, error: 'Invalid challenge token' });
        }
        userId = decoded.userId;
      } catch (e) {
        return res.status(400).json({ success: false, error: 'Challenge token expired or invalid' });
      }
    }

    if (!userId || !token) {
      return res.status(400).json({
        success: false,
        error: 'Challenge token and MFA code are required'
      });
    }

    const result = await MFAService.verifyMFAToken(userId, token, deviceId);
    
    if (result.success) {
      // If user wants to trust this device
      if (trustDevice && deviceId) {
        const deviceInfo = {
          deviceId,
          deviceName: req.body.deviceName || 'Unknown Device',
          ipAddress: req.ip || req.connection.remoteAddress,
          userAgent: req.headers['user-agent']
        };
        
        await MFAService.addTrustedDevice(userId, deviceInfo);
      }
      
      return res.json({
        success: true,
        message: 'MFA verification successful',
        method: result.method,
        trusted: result.trusted || false
      });
    } else {
      return res.status(400).json({
        success: false,
        error: result.error,
        attemptsRemaining: result.attemptsRemaining,
        lockedUntil: result.lockedUntil
      });
    }
  } catch (error) {
    logger.error('MFA verify error:', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Failed to verify MFA token',
      message: error.message
    });
  }
});

/**
 * @route POST /api/mfa/disable
 * @desc Disable MFA for current user
 * @access Private
 */
router.post('/disable', requireAuth, async (req, res) => {
  try {
    const userId = req.user._id;
    const { token, password } = req.body;
    
    // Require either MFA token or password to disable
    if (!token && !password) {
      return res.status(400).json({
        success: false,
        error: 'MFA token or password is required to disable MFA'
      });
    }

    // If MFA token provided, verify it
    if (token) {
      const result = await MFAService.verifyMFAToken(userId, token);
      if (!result.success) {
        return res.status(400).json({
          success: false,
          error: 'Invalid MFA token'
        });
      }
    }
    
    // If password provided, verify it (implement password verification)
    if (password) {
      const User = require('../models/User');
      const bcrypt = require('bcryptjs');
      const user = await User.findById(userId);
      
      const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
      if (!isPasswordValid) {
        return res.status(400).json({
          success: false,
          error: 'Invalid password'
        });
      }
    }

    await MFAService.disableMFA(userId);
    
    res.json({
      success: true,
      message: 'MFA disabled successfully',
      enabled: false
    });
  } catch (error) {
    logger.error('MFA disable error:', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Failed to disable MFA',
      message: error.message
    });
  }
});

/**
 * @route POST /api/mfa/regenerate-backup-codes
 * @desc Regenerate backup codes
 * @access Private
 */
router.post('/regenerate-backup-codes', requireAuth, async (req, res) => {
  try {
    const userId = req.user._id;
    const { token } = req.body;
    
    if (!token) {
      return res.status(400).json({
        success: false,
        error: 'MFA token is required'
      });
    }

    // Verify MFA token before regenerating
    const result = await MFAService.verifyMFAToken(userId, token);
    if (!result.success) {
      return res.status(400).json({
        success: false,
        error: 'Invalid MFA token'
      });
    }

    const backupCodes = await MFAService.regenerateBackupCodes(userId);
    
    res.json({
      success: true,
      message: 'Backup codes regenerated successfully',
      backupCodes
    });
  } catch (error) {
    logger.error('Regenerate backup codes error:', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Failed to regenerate backup codes',
      message: error.message
    });
  }
});

/**
 * @route GET /api/mfa/trusted-devices
 * @desc Get list of trusted devices
 * @access Private
 */
router.get('/trusted-devices', requireAuth, async (req, res) => {
  try {
    const userId = req.user._id;
    const MFA = require('../models/MFA');
    
    const mfa = await MFA.findOne({ userId });
    if (!mfa) {
      return res.json({
        success: true,
        trustedDevices: []
      });
    }

    res.json({
      success: true,
      trustedDevices: mfa.trustedDevices.map(device => ({
        deviceId: device.deviceId,
        deviceName: device.deviceName,
        trustedAt: device.trustedAt,
        lastUsed: device.lastUsed,
        ipAddress: device.ipAddress
      }))
    });
  } catch (error) {
    logger.error('Get trusted devices error:', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Failed to get trusted devices',
      message: error.message
    });
  }
});

/**
 * @route DELETE /api/mfa/trusted-devices/:deviceId
 * @desc Remove a trusted device
 * @access Private
 */
router.delete('/trusted-devices/:deviceId', requireAuth, async (req, res) => {
  try {
    const userId = req.user._id;
    const { deviceId } = req.params;
    
    await MFAService.removeTrustedDevice(userId, deviceId);
    
    res.json({
      success: true,
      message: 'Trusted device removed successfully'
    });
  } catch (error) {
    logger.error('Remove trusted device error:', { error: error.message });
    res.status(500).json({
      success: false,
      error: 'Failed to remove trusted device',
      message: error.message
    });
  }
});

module.exports = router;
