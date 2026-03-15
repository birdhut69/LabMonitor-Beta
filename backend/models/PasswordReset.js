const mongoose = require('mongoose');
const crypto = require('crypto');
const Schema = mongoose.Schema;

/**
 * PasswordReset Model - Token-based password recovery
 */
const passwordResetSchema = new Schema({
  userId: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  email: {
    type: String,
    required: true,
    lowercase: true,
    trim: true,
    index: true
  },
  token: {
    type: String,
    required: true,
    unique: true
  },
  expiresAt: {
    type: Date,
    required: true,
    default: () => new Date(Date.now() + 60 * 60 * 1000) // 1 hour from now
    // TTL index defined below — do not add field-level index: true
  },
  used: {
    type: Boolean,
    default: false,
    index: true
  },
  usedAt: Date,
  ipAddress: String,
  userAgent: String,
  createdAt: {
    type: Date,
    default: Date.now,
    index: true
  }
});

// Index for cleanup of expired tokens
passwordResetSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Static method: Generate password reset token
passwordResetSchema.statics.generateToken = function() {
  return crypto.randomBytes(32).toString('hex');
};

// Static method: Create password reset request
passwordResetSchema.statics.createResetToken = async function(userId, email, ipAddress, userAgent) {
  // Invalidate any existing unused tokens for this user
  await this.updateMany(
    { userId, used: false },
    { $set: { used: true, usedAt: new Date() } }
  );

  // Generate new token
  const token = this.generateToken();
  
  const resetToken = new this({
    userId,
    email,
    token,
    ipAddress,
    userAgent
  });

  await resetToken.save();
  return token;
};

// Static method: Verify token and get user
passwordResetSchema.statics.verifyToken = async function(token) {
  const resetToken = await this.findOne({
    token,
    used: false,
    expiresAt: { $gt: new Date() }
  }).populate('userId');

  if (!resetToken) {
    return { valid: false, error: 'Invalid or expired token' };
  }

  return { valid: true, resetToken };
};

// Method: Mark token as used
passwordResetSchema.methods.markAsUsed = async function() {
  this.used = true;
  this.usedAt = new Date();
  await this.save();
};

const PasswordReset = mongoose.model('PasswordReset', passwordResetSchema);

module.exports = PasswordReset;
