const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const RefreshToken = require('../models/RefreshToken');
const User = require('../models/User');
const { requireAuth } = require('../middleware/jwtAuth');
const config = require('../config');
const logger = require('../utils/logger');

// POST /api/auth/refresh - Exchange a valid refresh token for a new access token
// Implements token rotation with reuse detection (family-based)
router.post('/refresh', async (req, res) => {
  try {
    // Accept refresh token from body or HttpOnly cookie (cookie preferred)
    const fromBody = (req.body && req.body.refreshToken) ? req.body.refreshToken : null;
    const fromCookie = req.cookies && req.cookies.refreshToken ? req.cookies.refreshToken : null;
    const refreshToken = fromCookie || fromBody;
    if (!refreshToken) return res.status(400).json({ error: 'refreshToken required' });

    // Look up token (hash-based lookup with legacy fallback)
    const doc = await RefreshToken.findByRawToken(refreshToken);
    if (!doc) return res.status(401).json({ error: 'Invalid refresh token' });

    // ---- Reuse detection: if an already-revoked token is presented,
    //      someone may have stolen the old token. Revoke the entire family.
    if (doc.revoked) {
      if (doc.family) {
        const revokedCount = await RefreshToken.revokeFamily(doc.family);
        logger.warn({ userId: doc.userId, family: doc.family, revokedCount }, 'Refresh token reuse detected — entire family revoked');
      }
      return res.status(401).json({ error: 'Refresh token revoked (possible reuse detected)' });
    }

    if (typeof doc.isExpired === 'function' && doc.isExpired()) return res.status(401).json({ error: 'Refresh token expired' });

    // Load user
    const user = await User.findById(doc.userId).select('-passwordHash');
    if (!user) return res.status(401).json({ error: 'Invalid token user' });
    if (user.status === 'inactive') return res.status(401).json({ error: 'Account disabled' });

    // Rotate refresh token: revoke the old one and issue a new one (same family)
    doc.revoked = true;
    doc.revokedReason = 'rotation';
    await doc.save();

    const clientIp = req.ip || req.connection?.remoteAddress || null;
    const clientUA = req.headers['user-agent'] || null;

    const newRefresh = await RefreshToken.createTokenForUser(user._id, {
      deviceId: doc.deviceId || null,
      expiresDays: parseInt(process.env.REFRESH_TOKEN_EXPIRES_DAYS || '30', 10),
      ipAddress: clientIp,
      userAgent: clientUA,
      family: doc.family // keep same family for rotation chain
    });

    const token = jwt.sign({ userId: user._id, username: user.username, role: user.role }, config.auth.jwtSecret, { expiresIn: config.auth.jwtExpiresIn });

    // The raw token for the client (not stored in DB as plaintext after migration)
    const rawNewToken = newRefresh._rawToken || newRefresh.token;

    // Set new refresh token cookie
    try {
      const isHttps = process.env.FORCE_HTTPS === 'true' || process.env.REFRESH_COOKIE_SECURE === 'true';
      const cookieOpts = {
        httpOnly: true,
        secure: isHttps,
        sameSite: process.env.REFRESH_COOKIE_SAMESITE || (isHttps ? 'strict' : 'lax'),
        path: process.env.REFRESH_COOKIE_PATH || '/',
        maxAge: (parseInt(process.env.REFRESH_TOKEN_EXPIRES_DAYS || '30', 10) * 24 * 60 * 60 * 1000)
      };
      res.cookie('refreshToken', rawNewToken, cookieOpts);
      logger.info({ userId: user._id.toString() }, 'Refresh token rotated');
    } catch (e) {}

    res.json({ token, refreshToken: rawNewToken });
  } catch (err) {
    logger.error('Refresh token error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/auth/logout - Revoke provided refresh token or all tokens for current user
router.post('/logout', requireAuth, async (req, res) => {
  try {
    const { refreshToken } = req.body || {};
    if (refreshToken) {
      // Use findByRawToken (hash-based lookup) instead of plaintext field query
      const tokenDoc = await RefreshToken.findByRawToken(refreshToken);
      if (tokenDoc && tokenDoc.userId?.toString() === req.userId?.toString()) {
        tokenDoc.revoked = true;
        await tokenDoc.save();
      }
    } else {
      // Revoke all refresh tokens for the user
      await RefreshToken.updateMany({ userId: req.userId }, { revoked: true });
    }

    // Clear cookie if present (use same path strategy as when we set it)
    try {
      const clearPath = process.env.NODE_ENV === 'production' ? '/api/auth' : '/';
      res.clearCookie('refreshToken', { path: clearPath });
    } catch (e) {}
    return res.json({ success: true });
  } catch (err) {
    logger.error('Logout error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
