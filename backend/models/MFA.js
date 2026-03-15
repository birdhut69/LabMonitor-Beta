const mongoose = require('mongoose');

/**
 * MFA (Multi-Factor Authentication) Model
 * Stores MFA configuration for users
 */
const mfaSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    unique: true,
    index: true
  },
  
  // MFA enabled status
  enabled: {
    type: Boolean,
    default: false
  },
  
  // TOTP secret (Time-based One-Time Password)
  secret: {
    type: String,
    required: true
  },
  
  // Backup codes for emergency access (hashed)
  backupCodes: [{
    code: {
      type: String,
      required: true
    },
    used: {
      type: Boolean,
      default: false
    },
    usedAt: {
      type: Date,
      default: null
    }
  }],
  
  // Device trust (optional)
  trustedDevices: [{
    deviceId: {
      type: String,
      required: true
    },
    deviceName: {
      type: String,
      required: true
    },
    trustedAt: {
      type: Date,
      default: Date.now
    },
    lastUsed: {
      type: Date,
      default: Date.now
    },
    ipAddress: {
      type: String
    },
    userAgent: {
      type: String
    }
  }],
  
  // Verification attempts tracking
  verificationAttempts: {
    count: {
      type: Number,
      default: 0
    },
    lastAttempt: {
      type: Date,
      default: null
    },
    lockedUntil: {
      type: Date,
      default: null
    }
  },
  
  // Setup information
  setupAt: {
    type: Date,
    default: Date.now
  },
  
  lastVerifiedAt: {
    type: Date,
    default: null
  }
}, {
  timestamps: true
});

// Index for faster queries
mfaSchema.index({ userId: 1, enabled: 1 });

// Method to check if account is locked
mfaSchema.methods.isLocked = function() {
  if (!this.verificationAttempts.lockedUntil) return false;
  return this.verificationAttempts.lockedUntil > new Date();
};

// Method to increment failed attempts
mfaSchema.methods.incrementFailedAttempts = async function() {
  this.verificationAttempts.count += 1;
  this.verificationAttempts.lastAttempt = new Date();
  
  // Lock account after 5 failed attempts for 15 minutes
  if (this.verificationAttempts.count >= 5) {
    this.verificationAttempts.lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
  }
  
  await this.save();
};

// Method to reset failed attempts
mfaSchema.methods.resetFailedAttempts = async function() {
  this.verificationAttempts.count = 0;
  this.verificationAttempts.lastAttempt = null;
  this.verificationAttempts.lockedUntil = null;
  await this.save();
};

// Method to add trusted device
mfaSchema.methods.addTrustedDevice = async function(deviceInfo) {
  // Limit to 5 trusted devices
  if (this.trustedDevices.length >= 5) {
    // Remove oldest device
    this.trustedDevices.sort((a, b) => a.lastUsed - b.lastUsed);
    this.trustedDevices.shift();
  }
  
  this.trustedDevices.push(deviceInfo);
  await this.save();
};

// Method to check if device is trusted
mfaSchema.methods.isTrustedDevice = function(deviceId) {
  return this.trustedDevices.some(device => device.deviceId === deviceId);
};

// Method to use backup code
mfaSchema.methods.useBackupCode = async function(code) {
  const backupCode = this.backupCodes.find(bc => bc.code === code && !bc.used);
  if (backupCode) {
    backupCode.used = true;
    backupCode.usedAt = new Date();
    await this.save();
    return true;
  }
  return false;
};

module.exports = mongoose.model('MFA', mfaSchema);
