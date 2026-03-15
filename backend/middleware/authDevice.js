/**
 * authDevice.js — Re-exports deviceAuth from the canonical auth middleware (middleware/auth.js).
 * Kept for backward compatibility so existing `require('../middleware/authDevice')` imports continue to work.
 */
const { deviceAuth } = require('./auth');

module.exports = deviceAuth;
