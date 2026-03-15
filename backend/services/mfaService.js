const speakeasy = require('speakeasy');
const QRCode = require('qrcode');
const crypto = require('crypto');
const MFA = require('../models/MFA');

/**
 * MFA Service
 * Handles Multi-Factor Authentication operations
 */

class MFAService {
  /**
   * Generate a new MFA secret for a user
   * @param {string} username - User's username
   * @param {string} email - User's email (optional)
   * @returns {Object} Secret and QR code data
   */
  static async generateSecret(username, email = null) {
    const secret = speakeasy.generateSecret({
      name: `LabMonitor (${username})`,
      issuer: 'LabMonitor',
      length: 32
    });

    // Generate QR code
    const qrCodeDataURL = await QRCode.toDataURL(secret.otpauth_url);

    return {
      secret: secret.base32,
      qrCode: qrCodeDataURL,
      otpauthUrl: secret.otpauth_url
    };
  }

  /**
   * Verify a TOTP token
   * @param {string} secret - User's MFA secret
   * @param {string} token - 6-digit token from authenticator app
   * @param {number} window - Time window for validation (default: 1)
   * @returns {boolean} True if token is valid
   */
  static verifyToken(secret, token, window = 1) {
    return speakeasy.totp.verify({
      secret: secret,
      encoding: 'base32',
      token: token,
      window: window // Allow tokens from previous/next time windows
    });
  }

  /**
   * Generate backup codes
   * @param {number} count - Number of backup codes to generate (default: 10)
   * @returns {Array} Array of backup codes
   */
  static generateBackupCodes(count = 10) {
    const codes = [];
    for (let i = 0; i < count; i++) {
      // Generate 8-character backup code
      const code = crypto.randomBytes(4).toString('hex').toUpperCase();
      codes.push(code);
    }
    return codes;
  }

  /**
   * Hash backup codes for secure storage
   * @param {Array} codes - Plain text backup codes
   * @returns {Array} Hashed backup codes
   */
  static hashBackupCodes(codes) {
    return codes.map(code => ({
      code: crypto.createHash('sha256').update(code).digest('hex'),
      used: false,
      usedAt: null
    }));
  }

  /**
   * Verify a backup code
   * @param {string} plainCode - Plain text backup code
   * @param {string} hashedCode - Hashed backup code from database
   * @returns {boolean} True if codes match
   */
  static verifyBackupCode(plainCode, hashedCode) {
    const hash = crypto.createHash('sha256').update(plainCode).digest('hex');
    return hash === hashedCode;
  }

  /**
   * Setup MFA for a user
   * @param {string} userId - User ID
   * @param {string} secret - MFA secret
   * @returns {Object} MFA configuration and backup codes
   */
  static async setupMFA(userId, secret) {
    // Generate backup codes
    const plainBackupCodes = this.generateBackupCodes(10);
    const hashedBackupCodes = this.hashBackupCodes(plainBackupCodes);

    // Create or update MFA record
    let mfa = await MFA.findOne({ userId });
    
    if (mfa) {
      mfa.secret = secret;
      mfa.backupCodes = hashedBackupCodes;
      mfa.enabled = false; // User must verify to enable
      mfa.setupAt = new Date();
    } else {
      mfa = new MFA({
        userId,
        secret,
        backupCodes: hashedBackupCodes,
        enabled: false
      });
    }

    await mfa.save();

    return {
      mfa,
      backupCodes: plainBackupCodes // Return plain codes to show user once
    };
  }

  /**
   * Enable MFA after successful verification
   * @param {string} userId - User ID
   * @returns {Object} Updated MFA record
   */
  static async enableMFA(userId) {
    const mfa = await MFA.findOne({ userId });
    if (!mfa) {
      throw new Error('MFA not set up for this user');
    }

    mfa.enabled = true;
    mfa.lastVerifiedAt = new Date();
    await mfa.resetFailedAttempts();
    await mfa.save();

    return mfa;
  }

  /**
   * Disable MFA for a user
   * @param {string} userId - User ID
   * @returns {Object} Updated MFA record
   */
  static async disableMFA(userId) {
    const mfa = await MFA.findOne({ userId });
    if (!mfa) {
      throw new Error('MFA not found for this user');
    }

    mfa.enabled = false;
    await mfa.save();

    return mfa;
  }

  /**
   * Verify MFA token for a user
   * @param {string} userId - User ID
   * @param {string} token - TOTP token or backup code
   * @param {string} deviceId - Device ID (optional, for trusted devices)
   * @returns {Object} Verification result
   */
  static async verifyMFAToken(userId, token, deviceId = null) {
    const mfa = await MFA.findOne({ userId });
    
    if (!mfa || !mfa.enabled) {
      return { success: false, error: 'MFA not enabled' };
    }

    // Check if account is locked
    if (mfa.isLocked()) {
      return { 
        success: false, 
        error: 'Account temporarily locked due to too many failed attempts',
        lockedUntil: mfa.verificationAttempts.lockedUntil
      };
    }

    // Check if device is trusted (skip MFA)
    if (deviceId && mfa.isTrustedDevice(deviceId)) {
      // Update last used time
      const device = mfa.trustedDevices.find(d => d.deviceId === deviceId);
      if (device) {
        device.lastUsed = new Date();
        await mfa.save();
      }
      return { success: true, trusted: true };
    }

    // Try TOTP token first
    const isValidToken = this.verifyToken(mfa.secret, token);
    
    if (isValidToken) {
      mfa.lastVerifiedAt = new Date();
      await mfa.resetFailedAttempts();
      await mfa.save();
      return { success: true, method: 'totp' };
    }

    // Try backup codes
    for (const backupCode of mfa.backupCodes) {
      if (!backupCode.used && this.verifyBackupCode(token, backupCode.code)) {
        backupCode.used = true;
        backupCode.usedAt = new Date();
        mfa.lastVerifiedAt = new Date();
        await mfa.resetFailedAttempts();
        await mfa.save();
        return { success: true, method: 'backup_code' };
      }
    }

    // Invalid token
    await mfa.incrementFailedAttempts();
    return { 
      success: false, 
      error: 'Invalid verification code',
      attemptsRemaining: Math.max(0, 5 - mfa.verificationAttempts.count)
    };
  }

  /**
   * Get MFA status for a user
   * @param {string} userId - User ID
   * @returns {Object} MFA status
   */
  static async getMFAStatus(userId) {
    const mfa = await MFA.findOne({ userId });
    
    if (!mfa) {
      return { enabled: false, setup: false };
    }

    const unusedBackupCodes = mfa.backupCodes.filter(bc => !bc.used).length;

    return {
      enabled: mfa.enabled,
      setup: true,
      setupAt: mfa.setupAt,
      lastVerifiedAt: mfa.lastVerifiedAt,
      backupCodesRemaining: unusedBackupCodes,
      trustedDevicesCount: mfa.trustedDevices.length,
      isLocked: mfa.isLocked(),
      lockedUntil: mfa.verificationAttempts.lockedUntil
    };
  }

  /**
   * Regenerate backup codes
   * @param {string} userId - User ID
   * @returns {Array} New backup codes
   */
  static async regenerateBackupCodes(userId) {
    const mfa = await MFA.findOne({ userId });
    if (!mfa) {
      throw new Error('MFA not set up for this user');
    }

    const plainBackupCodes = this.generateBackupCodes(10);
    const hashedBackupCodes = this.hashBackupCodes(plainBackupCodes);

    mfa.backupCodes = hashedBackupCodes;
    await mfa.save();

    return plainBackupCodes;
  }

  /**
   * Add a trusted device
   * @param {string} userId - User ID
   * @param {Object} deviceInfo - Device information
   * @returns {Object} Updated MFA record
   */
  static async addTrustedDevice(userId, deviceInfo) {
    const mfa = await MFA.findOne({ userId });
    if (!mfa) {
      throw new Error('MFA not set up for this user');
    }

    await mfa.addTrustedDevice(deviceInfo);
    return mfa;
  }

  /**
   * Remove a trusted device
   * @param {string} userId - User ID
   * @param {string} deviceId - Device ID to remove
   * @returns {Object} Updated MFA record
   */
  static async removeTrustedDevice(userId, deviceId) {
    const mfa = await MFA.findOne({ userId });
    if (!mfa) {
      throw new Error('MFA not set up for this user');
    }

    mfa.trustedDevices = mfa.trustedDevices.filter(d => d.deviceId !== deviceId);
    await mfa.save();
    return mfa;
  }
}

module.exports = MFAService;
