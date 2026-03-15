const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const PasswordReset = require('../models/PasswordReset');
const emailService = require('../services/emailService');
const config = require('../config');
const { body, validationResult } = require('express-validator');
const logger = require('../utils/logger');

/**
 * @route POST /api/password-reset/request
 * @desc Request password reset token
 * @access Public
 */
router.post('/request',
  [
    body('email')
      .isEmail()
      .normalizeEmail()
      .withMessage('Valid email is required')
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    try {
      const { email } = req.body;
      
      // Find user by email
      const user = await User.findOne({ email: email.toLowerCase() });
      
      // Always return success (security: don't reveal if email exists)
      const successResponse = {
        success: true,
        message: 'If an account exists with this email, a password reset link has been sent.'
      };

      if (!user) {
        logger.info({ email }, 'Password reset requested for non-existent email');
        return res.json(successResponse);
      }

      // Check if user is active
      if (user.status !== 'active') {
        logger.warn({ email, status: user.status }, 'Password reset requested for inactive user');
        return res.json(successResponse);
      }

      // Create reset token
      const token = await PasswordReset.createResetToken(
        user._id,
        email,
        req.ip,
        req.get('user-agent')
      );

      // Send reset email
      await emailService.sendPasswordReset(email, token, user.username);

      logger.info({ userId: user._id, email }, 'Password reset token sent');
      
      res.json(successResponse);
    } catch (error) {
      logger.error({ error, email: req.body.email }, 'Password reset request failed');
      res.status(500).json({
        success: false,
        error: 'Failed to process password reset request'
      });
    }
  }
);

/**
 * @route POST /api/password-reset/verify
 * @desc Verify reset token validity
 * @access Public
 */
router.post('/verify',
  [
    body('token')
      .notEmpty()
      .withMessage('Token is required')
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    try {
      const { token } = req.body;
      
      const result = await PasswordReset.verifyToken(token);
      
      if (!result.valid) {
        return res.status(400).json({
          success: false,
          error: result.error
        });
      }

      res.json({
        success: true,
        message: 'Token is valid',
        email: result.resetToken.email
      });
    } catch (error) {
      logger.error({ error }, 'Token verification failed');
      res.status(500).json({
        success: false,
        error: 'Failed to verify token'
      });
    }
  }
);

/**
 * @route POST /api/password-reset/reset
 * @desc Reset password with token
 * @access Public
 */
router.post('/reset',
  [
    body('token')
      .notEmpty()
      .withMessage('Token is required'),
    body('password')
      .isLength({ min: 12 })
      .withMessage('Password must be at least 12 characters')
      .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?])/)
      .withMessage('Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character')
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array()
      });
    }

    try {
      const { token, password } = req.body;
      
      // Verify token
      const result = await PasswordReset.verifyToken(token);
      
      if (!result.valid) {
        return res.status(400).json({
          success: false,
          error: result.error
        });
      }

      const { resetToken } = result;
      
      // Get user
      const user = await User.findById(resetToken.userId);
      if (!user) {
        return res.status(404).json({
          success: false,
          error: 'User not found'
        });
      }

      // Hash new password using centralized bcrypt rounds config
      const salt = await bcrypt.genSalt(config.auth.bcryptRounds || 12);
      const hashedPassword = await bcrypt.hash(password, salt);

      // Update user passwordHash (the actual schema field — NOT user.password)
      user.passwordHash = hashedPassword;
      user.updatedAt = new Date();
      await user.save();

      // Mark token as used
      await resetToken.markAsUsed();

      logger.info({ userId: user._id }, 'Password reset successful');

      res.json({
        success: true,
        message: 'Password has been reset successfully. You can now login with your new password.'
      });
    } catch (error) {
      logger.error({ error }, 'Password reset failed');
      res.status(500).json({
        success: false,
        error: 'Failed to reset password'
      });
    }
  }
);

module.exports = router;
