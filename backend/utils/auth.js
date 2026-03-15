const crypto = require('crypto');
const DeviceToken = require('../models/DeviceToken');
const config = require('../config');
const logger = require('./logger');

/**
 * Constant-time string comparison to prevent timing attacks.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Validate a WebSocket token sent as query param 'token' or header 'x-device-token'.
 * Preferred: token lookup in DeviceToken collection (supports rotation & revocation).
 * Fallback: legacy SESSION_SECRET method (sha256(deviceId + secret)).
 */
async function validateWsToken(req) {
  try {
    const url = new URL(req.url, 'http://localhost');
    const deviceId = url.searchParams.get('deviceId');
    const wsType = url.searchParams.get('type') || url.searchParams.get('role') || 'unknown';
    // Accept token from query param, x-device-token header, or ws_session cookie
    const tokenFromQuery = url.searchParams.get('token');
    const tokenFromHeader = req.headers['x-device-token'] || req.headers['x-device-token'.toLowerCase()];
    // Parse cookies (lightweight) to extract ws_session cookie if present
    let tokenFromCookie = null;
    try {
      const cookieHeader = req.headers && (req.headers.cookie || req.headers.Cookie || '');
      if (cookieHeader) {
        cookieHeader.split(';').forEach(pair => {
          const idx = pair.indexOf('=');
          if (idx === -1) return;
          const key = pair.substring(0, idx).trim();
          const val = pair.substring(idx + 1).trim();
          if (key === 'ws_session') tokenFromCookie = decodeURIComponent(val);
        });
      }
    } catch (e) {}
    const token = tokenFromQuery || tokenFromHeader || tokenFromCookie;
    
    // Debug: log token sources for broadcast connections
    const isBroadcast = req.url && req.url.includes('/broadcast');
    if (isBroadcast) {
      logger.debug({ deviceId, wsType, hasQueryToken: !!tokenFromQuery, hasHeaderToken: !!tokenFromHeader, hasCookieToken: !!tokenFromCookie }, 'WS Auth: broadcast auth attempt');
    }

    // If no token provided at all, reject
      // Additionally, accept JWT from Authorization header (teacher/admin connections)
      const authHeader = req.headers && (req.headers.authorization || req.headers.Authorization);
      if (!token && authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        try {
          const jwt = require('jsonwebtoken');
          // Use module-level config (avoid shadowing outer variable)
          const decoded = jwt.verify(authHeader.substring(7).trim(), config.auth.jwtSecret, { algorithms: ['HS256'] });
          const User = require('../models/User');
          const user = await User.findById(decoded.userId || decoded.id).select('role status');
          if (!user) return false;
          if (user.status === 'inactive') return false;
          // Allow teachers and admins
          if (user.role === 'teacher' || user.role === 'admin' || user.role === 'superadmin') {
            // Attach user info to request for downstream role verification
            req._wsUser = { id: user._id, role: user.role };
            return true;
          }
          return false;
        } catch (e) {
          // Fall through to other token checks
        }
      }

      // If token comes from query param and looks like a JWT, accept it by verifying
      if (!token) {
        if (isBroadcast) logger.debug({ deviceId }, 'WS Auth: rejected, no token');
        return false;
      }

      // If tokenFromQuery looks like a JWT (three dot parts), try verifying as JWT
      if (tokenFromQuery && typeof tokenFromQuery === 'string' && tokenFromQuery.split('.').length === 3) {
        try {
          const jwt = require('jsonwebtoken');
          const decoded = jwt.verify(tokenFromQuery, config.auth.jwtSecret, { algorithms: ['HS256'] });
          const User = require('../models/User');
          const user = await User.findById(decoded.userId || decoded.id).select('role status');
          if (!user) return false;
          if (user.status === 'inactive') return false;
          if (user.role === 'teacher' || user.role === 'admin' || user.role === 'superadmin') {
            // Attach user info to request for downstream role verification
            req._wsUser = { id: user._id, role: user.role };
            return true;
          }
        } catch (e) {
          // not a valid JWT - fall through to other checks
        }
      }

      // Prefer DB-backed token lookup (supports rotation & revocation)
      try {
        const row = await DeviceToken.findOne({ token, revoked: false }).exec();
        if (row) {
          if (row.expiresAt && row.expiresAt < new Date()) {
            logger.debug({ deviceId }, 'WS Auth: DB token expired');
            return false;
          }
          // Validate deviceId association: the WS deviceId may be a hostname
          // (e.g. "ASHU" or "Abhays-Laptop.local") while row.deviceId is a MongoDB ObjectId.
          // Resolve the WS deviceId to an ObjectId before comparing.
          if (row.deviceId && deviceId) {
            let resolvedDeviceId = deviceId;
            // If deviceId doesn't look like a valid 24-char hex ObjectId, resolve by device name
            const isObjectId = /^[0-9a-fA-F]{24}$/.test(deviceId);
            if (!isObjectId) {
              try {
                const Device = require('../models/Device');
                const device = await Device.findOne({ $or: [{ name: deviceId }, { hostname: deviceId }, { deviceId: deviceId }] }).select('_id').lean();
                if (device) {
                  resolvedDeviceId = String(device._id);
                } else {
                  // Device not found by name — token is valid but deviceId can't be verified.
                  // In production, reject unresolvable device IDs for security.
                  // In development/LAN mode, accept to ease setup.
                  if (process.env.NODE_ENV === 'production' && process.env.LAN_TESTING !== 'true') {
                    return false;
                  }
                  return true;
                }
              } catch (e) {
                // DB lookup failed — reject in production for safety
                if (process.env.NODE_ENV === 'production' && process.env.LAN_TESTING !== 'true') {
                  return false;
                }
                return true;
              }
            }
            if (String(row.deviceId) !== String(resolvedDeviceId)) {
              logger.warn({ deviceId }, 'WS Auth: DB token deviceId mismatch');
              return false;
            }
          }
          logger.debug({ deviceId }, 'WS Auth: success via DB token');
          return true;
        } else {
          // Diagnostic: check if the token exists but is revoked or mismatched
          const prefix = token ? token.substring(0, 8) : '(none)';
          try {
            const anyRow = await DeviceToken.findOne({ token }).lean().exec();
            if (anyRow) {
              logger.warn({ deviceId, tokenPrefix: prefix, revoked: anyRow.revoked, tokenDeviceId: String(anyRow.deviceId), expiresAt: anyRow.expiresAt }, 'WS Auth: token exists but excluded by {revoked:false} filter');
            } else {
              logger.warn({ deviceId, tokenPrefix: prefix }, 'WS Auth: token not found in DB at all — agent may have a stale token');
            }
          } catch (_) {}
        }
      } catch (dbErr) {
        logger.error({ err: dbErr }, 'DeviceToken DB lookup failed during WS token validation');
        // fall through to legacy fallback below
      }

      // Legacy fallback: accept session tokens derived from deviceId + SESSION_SECRET.
      // Controlled by ALLOW_LEGACY_TOKENS env var. Defaults to FALSE for security.
      // Set ALLOW_LEGACY_TOKENS=true explicitly if old agents still need this.
      // NOTE: Removed auto-enable in test environment — must be explicitly opted in.
      const allowLegacy = process.env.ALLOW_LEGACY_TOKENS === 'true';
      if (allowLegacy) {
        try {
          if (deviceId) {
            const expected = crypto.createHash('sha256')
              .update(String(deviceId) + config.auth.sessionSecret)
              .digest('hex');
            if (timingSafeEqual(token, expected)) {
              logger.warn({ deviceId }, 'DEPRECATED: Legacy SHA256 token used. Update agent to use enrollment tokens.');
              return true;
            }
          }
        } catch (err) {
          logger.error({ err }, 'Legacy token fallback error');
        }
      }

      // No valid token found
      if (isBroadcast) logger.debug({ deviceId }, 'WS Auth: all validation paths failed');
      return false;
  } catch (err) {
    logger.error({ err }, 'Token validation error');
    return false;
  }
}

module.exports = { validateWsToken };
