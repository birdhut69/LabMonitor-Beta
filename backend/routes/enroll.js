const express = require('express');
const router = express.Router();
const Device = require('../models/Device');
const DeviceToken = require('../models/DeviceToken');
const logger = require('../utils/logger');
const jwt = require('jsonwebtoken');
const config = require('../config');
const User = require('../models/User');

// POST /api/enroll
// body: { name: string, ip?: string, role?: 'device'|'admin', lab?: string, adminToken?: string }
// SECURITY: In production, requires ENROLLMENT_TOKEN header or admin JWT to prevent
// unauthorized devices from registering. Set ENROLLMENT_TOKEN env var to enable.
router.post('/', async (req, res) => {
  try {
    const { name, ip, role, lab, adminToken } = req.body;
    if (!name) return res.status(400).json({ error: 'name is required' });

    // SECURITY: Validate enrollment token in production
    const enrollmentToken = process.env.ENROLLMENT_TOKEN;
    if (process.env.NODE_ENV === 'production' || enrollmentToken) {
      const providedEnrollToken = req.headers['x-enrollment-token'] || req.body.enrollmentToken;
      const providedAdminToken = req.headers['x-admin-token'] || adminToken || '';
      
      // Allow if valid enrollment token OR valid admin token
      // Use timing-safe comparison to prevent timing side-channel attacks
      const crypto = require('crypto');
      const timingSafeCompare = (a, b) => {
        if (!a || !b) return false;
        const bufA = Buffer.from(String(a));
        const bufB = Buffer.from(String(b));
        if (bufA.length !== bufB.length) return false;
        return crypto.timingSafeEqual(bufA, bufB);
      };
      const enrollValid = enrollmentToken && timingSafeCompare(providedEnrollToken, enrollmentToken);
      const adminValid = process.env.ADMIN_TOKEN && timingSafeCompare(providedAdminToken, process.env.ADMIN_TOKEN);
      
      // Also allow if user has valid JWT (admin/superadmin)
      let jwtValid = false;
      try {
        const authHeader = req.headers.authorization;
        if (authHeader && authHeader.startsWith('Bearer ')) {
          const decoded = jwt.verify(authHeader.substring(7).trim(), config.auth.jwtSecret, { algorithms: ['HS256'] });
          const user = await User.findById(decoded.userId || decoded.id).select('role status');
          if (user && user.status !== 'inactive' && (user.role === 'admin' || user.role === 'superadmin')) {
            jwtValid = true;
          }
        }
      } catch (e) { /* JWT validation failed */ }
      
      if (!enrollValid && !adminValid && !jwtValid) {
        logger.warn({ ip: req.ip, name }, 'Enrollment rejected: missing or invalid enrollment token');
        return res.status(403).json({ error: 'enrollment_token_required', message: 'Valid enrollment token, admin token, or admin JWT required' });
      }
    }

    // If requesting admin role and server requires admin enrollments, validate admin token
    if (role === 'admin' && (process.env.REQUIRE_ADMIN_ENROLL === 'true' || process.env.REQUIRE_ADMIN_ENROLL === '1')) {
      const provided = (req.headers['x-admin-token'] || adminToken || '').toString();
      if (!provided || provided !== process.env.ADMIN_TOKEN) {
        return res.status(403).json({ error: 'admin_enroll_forbidden' });
      }
    }

    const device = new Device({ name, ip: ip || '0.0.0.0', role: role || 'device', lab: lab || undefined });
    await device.save();

    const token = new DeviceToken({ deviceId: device._id });
    // default expiration: 30 days
    token.expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30);
    await token.save();

    return res.json({ deviceId: device._id, token: token.token });
  } catch (err) {
    logger.error('enroll error', err);
    return res.status(500).json({ error: 'internal' });
  }
});

module.exports = router;
