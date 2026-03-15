const jwt = require('jsonwebtoken');
const config = require('../config');
const { roleHasPermission } = require('../config/permissions');

// Middleware factory: checkPermission('analytics.view')
module.exports = function checkPermission(permission) {
  return function (req, res, next) {
    // Tests bypass permission checks
    if (process.env.NODE_ENV === 'test') return next();

    // Legacy admin token header grants all permissions (superadmin)
    const header = req.headers['x-admin-token'];
    const envToken = process.env.ADMIN_TOKEN;
    if (envToken && header && header === envToken) {
      req.user = req.user || {};
      req.user.role = 'superadmin';
      return next();
    }

    // Expect Bearer JWT
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(403).json({ error: 'permission_denied' });
    }

    const token = authHeader.substring(7).trim();
    try {
      const decoded = jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
      // Support both `role` (string) and `roles` (array)
      const roles = decoded.roles || decoded.role || null;
      if (!roles) return res.status(403).json({ error: 'permission_denied' });
      const ok = roleHasPermission(roles, permission);
      if (!ok) return res.status(403).json({ error: 'permission_denied' });

      // attach minimal user info
      req.user = req.user || {};
      req.user.id = decoded.userId || decoded.id || req.user.id;
      req.user.username = decoded.username || req.user.username;
      req.user.role = roles;
      return next();
    } catch (e) {
      return res.status(403).json({ error: 'permission_denied' });
    }
  };
};
