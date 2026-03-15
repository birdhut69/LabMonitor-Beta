const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const config = require('../config');
const logger = require('../utils/logger');

// Dev-only token mint endpoint. Extremely sensitive: only enabled when
// ENABLE_DEV_ENDPOINTS=true and guarded by DEV_ADMIN_SECRET. Never enable in production.
router.post('/mint-token', (req, res) => {
  try {
    if (process.env.NODE_ENV === 'production') return res.status(403).json({ error: 'Disabled in production' });
    if (process.env.ENABLE_DEV_ENDPOINTS !== 'true') return res.status(403).json({ error: 'Dev endpoints disabled' });
    const secret = process.env.DEV_ADMIN_SECRET;
    if (!secret) return res.status(500).json({ error: 'Server not configured for dev token minting' });

    const provided = req.headers['x-dev-secret'] || req.body.devSecret || req.query.devSecret;
    if (!provided || provided !== secret) return res.status(401).json({ error: 'Invalid dev secret' });

    const username = (req.body && req.body.username) ? String(req.body.username) : 'dev-admin';
    const role = 'admin';
    // Short-lived token for development only
    const token = jwt.sign({ username, role }, config.auth.jwtSecret, { expiresIn: '15m' });
    return res.json({ token, expiresIn: 15 * 60 });
  } catch (err) {
    logger.error('Dev token mint error', err);
    return res.status(500).json({ error: 'Dev token mint failed' });
  }
});

module.exports = router;
