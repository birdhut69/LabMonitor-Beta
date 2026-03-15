/**
 * Test Authentication Helper
 * Provides utilities for authentication in tests
 */

const jwt = require('jsonwebtoken');
const config = require('../../config');

/**
 * Generate a test JWT token
 */
function generateToken(payload = {}, options = {}) {
  const defaultPayload = {
    id: 'test-user-id',
    username: 'testuser',
    email: 'test@example.com',
    role: 'assistant',
    ...payload
  };
  
  const defaultOptions = {
    expiresIn: '1h',
    ...options
  };
  
  return jwt.sign(defaultPayload, config.auth.jwtSecret, defaultOptions);
}

/**
 * Generate an expired JWT token
 */
function generateExpiredToken(payload = {}) {
  return generateToken(payload, { expiresIn: '-1h' });
}

/**
 * Generate an admin token
 */
function generateAdminToken(payload = {}) {
  return generateToken({ ...payload, role: 'admin' });
}

/**
 * Generate a superadmin token
 */
function generateSuperadminToken(payload = {}) {
  return generateToken({ ...payload, role: 'superadmin' });
}

/**
 * Generate a device token
 */
function generateDeviceToken(deviceId) {
  const crypto = require('crypto');
  return crypto.createHash('sha256')
    .update(`${deviceId}-${Date.now()}-${crypto.randomBytes(16).toString('hex')}`)
    .digest('hex');
}

/**
 * Create authorization header
 */
function authHeader(token) {
  return { Authorization: `Bearer ${token}` };
}

/**
 * Create device token header
 */
function deviceAuthHeader(token) {
  return { 'X-Device-Token': token };
}

/**
 * Verify a JWT token
 */
function verifyToken(token) {
  try {
    return jwt.verify(token, config.auth.jwtSecret);
  } catch (error) {
    return null;
  }
}

/**
 * Decode a JWT token without verification (for testing)
 */
function decodeToken(token) {
  return jwt.decode(token);
}

/**
 * Generate a password reset token
 */
function generatePasswordResetToken(userId) {
  const crypto = require('crypto');
  return crypto.createHash('sha256')
    .update(`${userId}-${Date.now()}-${crypto.randomBytes(32).toString('hex')}`)
    .digest('hex');
}

/**
 * Generate an MFA secret
 */
function generateMFASecret() {
  const speakeasy = require('speakeasy');
  return speakeasy.generateSecret({ length: 32 });
}

/**
 * Generate an MFA token
 */
function generateMFAToken(secret) {
  const speakeasy = require('speakeasy');
  return speakeasy.totp({
    secret: secret,
    encoding: 'base32'
  });
}

module.exports = {
  generateToken,
  generateExpiredToken,
  generateAdminToken,
  generateSuperadminToken,
  generateDeviceToken,
  authHeader,
  deviceAuthHeader,
  verifyToken,
  decodeToken,
  generatePasswordResetToken,
  generateMFASecret,
  generateMFAToken
};
