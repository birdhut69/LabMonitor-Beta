/**
 * jwtAuth.js — Re-exports from the canonical auth middleware (middleware/auth.js).
 * Kept for backward compatibility so existing `require('../middleware/jwtAuth')` imports continue to work.
 */
const { requireAuth, optionalAuth, requireAdmin, requireSuperAdmin, requireAuthOrDevice } = require('./auth');

module.exports = {
  requireAuth,
  optionalAuth,
  requireAdmin,
  requireSuperAdmin,
  requireAuthOrDevice
};
