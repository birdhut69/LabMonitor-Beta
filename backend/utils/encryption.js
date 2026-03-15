/**
 * Encryption Utilities
 * Provides encryption/decryption for sensitive data at rest
 */

const crypto = require('crypto');
const config = require('../config');

// Encryption algorithm
const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32; // 256 bits
const IV_LENGTH = 16; // 128 bits
const SALT_LENGTH = 64;
const TAG_LENGTH = 16;
const TAG_POSITION = SALT_LENGTH + IV_LENGTH;
const ENCRYPTED_POSITION = TAG_POSITION + TAG_LENGTH;

/**
 * Get encryption key from config
 */
function getEncryptionKey() {
  const key = config.auth.encryptionKey;
  
  if (!key) {
    if (config.isProduction) {
      throw new Error('ENCRYPTION_KEY must be set in production');
    }
    // Use a default for development (insecure!)
    console.warn('⚠️  Using default encryption key - DO NOT USE IN PRODUCTION');
    return Buffer.from('dev-insecure-key-change-this!!'.padEnd(KEY_LENGTH, '0'));
  }
  
  // Derive a 256-bit key from the encryption key
  return crypto.scryptSync(key, 'salt', KEY_LENGTH);
}

/**
 * Encrypt a string value
 * @param {string} text - Plain text to encrypt
 * @returns {string} Encrypted text in base64 format
 */
function encrypt(text) {
  if (!text) return text;
  
  try {
    const key = getEncryptionKey();
    
    // Generate random salt and IV
    const salt = crypto.randomBytes(SALT_LENGTH);
    const iv = crypto.randomBytes(IV_LENGTH);
    
    // Create cipher
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    
    // Encrypt the text
    const encrypted = Buffer.concat([
      cipher.update(String(text), 'utf8'),
      cipher.final()
    ]);
    
    // Get auth tag
    const tag = cipher.getAuthTag();
    
    // Combine salt + iv + tag + encrypted
    const result = Buffer.concat([salt, iv, tag, encrypted]);
    
    // Return as base64
    return result.toString('base64');
  } catch (error) {
    console.error('Encryption error:', error);
    throw new Error('Failed to encrypt data');
  }
}

/**
 * Decrypt an encrypted string
 * @param {string} encryptedText - Encrypted text in base64 format
 * @returns {string} Decrypted plain text
 */
function decrypt(encryptedText) {
  if (!encryptedText) return encryptedText;
  
  try {
    const key = getEncryptionKey();
    
    // Convert from base64
    const buffer = Buffer.from(encryptedText, 'base64');
    
    // Extract components
    const salt = buffer.slice(0, SALT_LENGTH);
    const iv = buffer.slice(SALT_LENGTH, TAG_POSITION);
    const tag = buffer.slice(TAG_POSITION, ENCRYPTED_POSITION);
    const encrypted = buffer.slice(ENCRYPTED_POSITION);
    
    // Create decipher
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    
    // Decrypt the text
    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final()
    ]);
    
    return decrypted.toString('utf8');
  } catch (error) {
    console.error('Decryption error:', error);
    throw new Error('Failed to decrypt data');
  }
}

/**
 * Hash a value (one-way, for verification)
 * @param {string} value - Value to hash
 * @returns {string} Hashed value
 */
function hash(value) {
  return crypto
    .createHash('sha256')
    .update(String(value))
    .digest('hex');
}

/**
 * Generate a random token
 * @param {number} length - Token length in bytes (default: 32)
 * @returns {string} Random token in hex format
 */
function generateToken(length = 32) {
  return crypto.randomBytes(length).toString('hex');
}

/**
 * Generate a secure random password
 * @param {number} length - Password length (default: 16)
 * @returns {string} Random password
 */
function generatePassword(length = 16) {
  const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*';
  const charsetLength = charset.length;
  let password = '';
  
  const randomBytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i++) {
    password += charset[randomBytes[i] % charsetLength];
  }
  
  return password;
}

/**
 * Compare a plain text value with a hash
 * @param {string} value - Plain text value
 * @param {string} hashedValue - Hashed value to compare
 * @returns {boolean} True if values match
 */
function compareHash(value, hashedValue) {
  return hash(value) === hashedValue;
}

/**
 * Encrypt object fields
 * @param {object} obj - Object with fields to encrypt
 * @param {string[]} fields - Array of field names to encrypt
 * @returns {object} Object with encrypted fields
 */
function encryptFields(obj, fields) {
  const encrypted = { ...obj };
  
  fields.forEach(field => {
    if (encrypted[field]) {
      encrypted[field] = encrypt(encrypted[field]);
    }
  });
  
  return encrypted;
}

/**
 * Decrypt object fields
 * @param {object} obj - Object with encrypted fields
 * @param {string[]} fields - Array of field names to decrypt
 * @returns {object} Object with decrypted fields
 */
function decryptFields(obj, fields) {
  const decrypted = { ...obj };
  
  fields.forEach(field => {
    if (decrypted[field]) {
      try {
        decrypted[field] = decrypt(decrypted[field]);
      } catch (error) {
        console.error(`Failed to decrypt field ${field}:`, error.message);
        // Leave field encrypted if decryption fails
      }
    }
  });
  
  return decrypted;
}

/**
 * Create HMAC signature
 * @param {string} data - Data to sign
 * @param {string} secret - Secret key
 * @returns {string} HMAC signature
 */
function createHMAC(data, secret = null) {
  const key = secret || config.auth.jwtSecret;
  return crypto
    .createHmac('sha256', key)
    .update(String(data))
    .digest('hex');
}

/**
 * Verify HMAC signature
 * @param {string} data - Original data
 * @param {string} signature - HMAC signature to verify
 * @param {string} secret - Secret key
 * @returns {boolean} True if signature is valid
 */
function verifyHMAC(data, signature, secret = null) {
  const expectedSignature = createHMAC(data, secret);
  return crypto.timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(expectedSignature)
  );
}

module.exports = {
  encrypt,
  decrypt,
  hash,
  generateToken,
  generatePassword,
  compareHash,
  encryptFields,
  decryptFields,
  createHMAC,
  verifyHMAC
};
