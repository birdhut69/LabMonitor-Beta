const jwt = require('jsonwebtoken');
const User = require('../models/User');
const DeviceToken = require('../models/DeviceToken');
const Device = require('../models/Device');
const config = require('../config');
const AuditLog = require('../models/AuditLog');
const logger = require('../utils/logger');

/**
 * protect middleware (test-friendly): calls `next(err)` on failure
 */
async function protect(req, res, next) {
	try {
		const authHeader = req.headers.authorization;
		if (!authHeader || !authHeader.startsWith('Bearer ')) {
			// ensure no stale req.user remains (tests expect undefined)
			if (Object.prototype.hasOwnProperty.call(req, 'user')) delete req.user;
			// Log failed access attempt for security monitoring (best-effort)
			try {
				AuditLog.log({
					event: 'security.unauthorized_access',
					actor: { type: 'system', ipAddress: req.ip || req.connection?.remoteAddress, userAgent: req.get('User-Agent') || '' },
					target: { type: 'system', id: 'dashboard' },
					action: { method: req.method, endpoint: req.originalUrl, status: 401, errorMessage: 'Authorization token missing' },
					metadata: { requestHeaders: { origin: req.headers.origin } },
					timestamp: new Date()
				});
			} catch (e) { /* swallow logging errors */ }
			return next({ statusCode: 401, message: 'Authorization token is required' });
		}

		const token = authHeader.substring(7).trim();
		if (!token || !token.includes('.')) {
			if (Object.prototype.hasOwnProperty.call(req, 'user')) delete req.user;
			try {
				AuditLog.log({
					event: 'security.unauthorized_access',
					actor: { type: 'system', ipAddress: req.ip || req.connection?.remoteAddress, userAgent: req.get('User-Agent') || '' },
					target: { type: 'system', id: 'dashboard' },
					action: { method: req.method, endpoint: req.originalUrl, status: 401, errorMessage: 'Invalid token format' },
					metadata: {},
					timestamp: new Date()
				});
			} catch (e) {}
			return next({ statusCode: 401, message: 'Invalid token format' });
		}

		let decoded;
		try {
			decoded = jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
		} catch (err) {
			if (err.name === 'TokenExpiredError') return next({ statusCode: 401, message: 'Token expired' });
			return next({ statusCode: 401, message: 'Invalid token' });
		}

		const user = await User.findById(decoded.userId || decoded.id).select('-passwordHash');
		if (!user) {
			if (Object.prototype.hasOwnProperty.call(req, 'user')) delete req.user;
			try { AuditLog.log({ event: 'auth.failed_login', actor: { type: 'system', ipAddress: req.ip }, action: { method: req.method, endpoint: req.originalUrl, status: 401, errorMessage: 'User not found' }, timestamp: new Date() }); } catch (e) {}
			return next({ statusCode: 401, message: 'User not found' });
		}
		if (user.status === 'inactive') {
			if (Object.prototype.hasOwnProperty.call(req, 'user')) delete req.user;
			try { AuditLog.log({ event: 'auth.failed_login', actor: { type: 'user', id: user._id, username: user.username, ipAddress: req.ip }, action: { method: req.method, endpoint: req.originalUrl, status: 401, errorMessage: 'Account inactive' }, timestamp: new Date() }); } catch (e) {}
			return next({ statusCode: 401, message: 'Account inactive' });
		}

		req.user = user;
		req.userId = user._id;
		return next();
	} catch (error) {
		return next({ statusCode: 500, message: 'Authentication error' });
	}
}

/**
 * optionalAuth middleware: attempts authentication but allows request to proceed without it
 * Attaches req.user if valid token provided, otherwise continues without authentication
 */
async function optionalAuth(req, res, next) {
	try {
		const authHeader = req.headers.authorization;
		if (!authHeader || !authHeader.startsWith('Bearer ')) {
			// No token provided - continue without authentication
			return next();
		}

		const token = authHeader.substring(7).trim();
		if (!token || !token.includes('.')) {
			// Invalid token format - continue without authentication
			return next();
		}

		let decoded;
		try {
			decoded = jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
		} catch (err) {
			// Token invalid/expired - continue without authentication
			return next();
		}

		const user = await User.findById(decoded.userId || decoded.id).select('-passwordHash');
		if (user && user.status !== 'inactive') {
			req.user = user;
			req.userId = user._id;
		}
		
		return next();
	} catch (error) {
		// On any error, continue without authentication
		return next();
	}
}

function restrictTo(...roles) {
	return (req, res, next) => {
		if (!req.user) return next({ statusCode: 401, message: 'Authentication required' });
		if (!roles.includes(req.user.role)) return next({ statusCode: 403, message: 'You do not have permission to perform this action' });
		return next();
	};
}

async function deviceAuth(req, res, next) {
	try {
		const token = req.headers['x-device-token'] || req.query.token;
		if (!token) return next({ statusCode: 401, message: 'missing device token' });

		const row = await DeviceToken.findOne({ token, revoked: false }).exec();

		if (!row) {
			// Diagnostic: check if the token exists but is revoked or expired
			const prefix = typeof token === 'string' ? token.substring(0, 8) : '(non-string)';
			const anyRow = await DeviceToken.findOne({ token }).lean().exec();
			if (anyRow) {
				logger.warn({ tokenPrefix: prefix, revoked: anyRow.revoked, expiresAt: anyRow.expiresAt, deviceId: anyRow.deviceId?.toString() }, 'deviceAuth: token exists but is revoked/expired');
			} else {
				logger.warn({ tokenPrefix: prefix, url: req.originalUrl }, 'deviceAuth: token not found in DB at all');
			}
			return next({ statusCode: 401, message: 'invalid device token' });
		}

		// Check expiry
		if (row.expiresAt && row.expiresAt < new Date()) return next({ statusCode: 401, message: 'device token expired' });

		// Attach device info for downstream handlers
		req.device = { deviceId: row.deviceId };
		req.deviceId = row.deviceId;
		return next();
	} catch (err) {
		logger.error({ err: err.message }, 'deviceAuth: unexpected error');
		return next({ statusCode: 500, message: 'device auth error' });
	}
}

// requireRole: compatible wrapper for restrictTo — accepts both spread args and an array
function requireRole(...args) {
	const roles = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
	return restrictTo(...roles);
}

/**
 * Role hierarchy: superadmin > admin > teacher > assistant
 * ROLE_LEVELS maps each role to a numeric level for hierarchy checks.
 */
const ROLE_LEVELS = { superadmin: 100, admin: 80, teacher: 50, assistant: 20 };

/**
 * requireMinRole — require the user has at least the given role level.
 *   e.g. requireMinRole('teacher') allows teacher, admin, superadmin
 */
function requireMinRole(minRole) {
	const minLevel = ROLE_LEVELS[minRole] || 0;
	return (req, res, next) => {
		if (!req.user) return next({ statusCode: 401, message: 'Authentication required' });
		const userLevel = ROLE_LEVELS[req.user.role] || 0;
		if (userLevel < minLevel) return next({ statusCode: 403, message: 'Insufficient privileges' });
		return next();
	};
}

/**
 * requireAuth — same JWT verification as protect, but returns JSON responses
 * directly (res.status().json()) instead of calling next(err).
 * Used by routes that prefer direct error responses.
 */
async function requireAuth(req, res, next) {
	try {
		const authHeader = req.headers.authorization;
		if (!authHeader || !authHeader.startsWith('Bearer ')) {
			return res.status(401).json({ success: false, error: 'No token provided', message: 'Authorization token is required' });
		}

		const token = authHeader.substring(7).trim();
		if (!token || token === 'undefined' || token === 'null' || !token.includes('.')) {
			return res.status(401).json({ success: false, error: 'Invalid token format', message: 'Please login again' });
		}

		const tokenParts = token.split('.');
		if (tokenParts.length !== 3) {
			return res.status(401).json({ success: false, error: 'Invalid token format', message: 'Please login again' });
		}

		const decoded = jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
		const user = await User.findById(decoded.userId || decoded.id).select('-passwordHash -password');

		if (!user) {
			return res.status(401).json({ success: false, error: 'Invalid token', message: 'User not found' });
		}
		if (user.status === 'inactive') {
			return res.status(401).json({ success: false, error: 'Account inactive', message: 'Your account has been deactivated' });
		}

		req.user = user;
		req.userId = user._id;
		next();
	} catch (error) {
		if (error.name === 'JsonWebTokenError') {
			return res.status(401).json({ success: false, error: 'Invalid token', message: 'Token is malformed or invalid' });
		}
		if (error.name === 'TokenExpiredError') {
			return res.status(401).json({ success: false, error: 'Token expired', message: 'Your session has expired, please login again' });
		}
		return res.status(500).json({ success: false, error: 'Authentication error', message: 'Failed to authenticate token' });
	}
}

/**
 * requireAdmin — requires admin or superadmin role (must be used after requireAuth)
 */
function requireAdmin(req, res, next) {
	if (!req.user) {
		return res.status(401).json({ success: false, error: 'Authentication required', message: 'You must be logged in' });
	}
	if (req.user.role !== 'admin' && req.user.role !== 'superadmin') {
		return res.status(403).json({ success: false, error: 'Access denied', message: 'Admin privileges required' });
	}
	next();
}

/**
 * requireSuperAdmin — requires superadmin role (must be used after requireAuth)
 */
function requireSuperAdmin(req, res, next) {
	if (!req.user) {
		return res.status(401).json({ success: false, error: 'Authentication required', message: 'You must be logged in' });
	}
	if (req.user.role !== 'superadmin') {
		return res.status(403).json({ success: false, error: 'Access denied', message: 'Superadmin privileges required' });
	}
	next();
}

/**
 * requireAuthOrDevice — accepts either a valid JWT (user auth) OR a valid
 * device token (x-device-token header). Used by endpoints that agents poll
 * where the caller may not have a JWT.
 */
async function requireAuthOrDevice(req, res, next) {
	const authHeader = req.headers.authorization;
	const deviceTokenHeader = req.headers['x-device-token'] || req.query.token;

	// Try JWT first if it looks like a valid JWT (has dots)
	if (authHeader && authHeader.startsWith('Bearer ')) {
		const token = authHeader.substring(7).trim();
		if (token && token.includes('.') && token.split('.').length === 3) {
			try {
				const decoded = jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
				const user = await User.findById(decoded.userId || decoded.id).select('-passwordHash -password');
				if (user && user.status !== 'inactive') {
					req.user = user;
					req.userId = user._id;
					return next();
				}
			} catch (_) {
				// JWT failed — fall through to device token
			}
		}
	}

	// Try device token (x-device-token header, Authorization: Bearer <device-token>, or query param)
	let dToken = deviceTokenHeader;
	if (!dToken && authHeader && authHeader.startsWith('Bearer ')) {
		dToken = authHeader.substring(7).trim();
	}
	if (dToken) {
		try {
			const row = await DeviceToken.findOne({ token: dToken, revoked: false }).exec();
			if (row && (!row.expiresAt || row.expiresAt >= new Date())) {
				req.device = { deviceId: row.deviceId };
				req.deviceId = row.deviceId;
				// Create a minimal user-like object so downstream handlers work
				req.user = { _id: row.deviceId, role: 'device', deviceId: row.deviceId };
				return next();
			}
		} catch (_) {
			// device token lookup failed
		}
	}

	return res.status(401).json({ success: false, error: 'Authentication required', message: 'Provide a valid JWT or device token' });
}

module.exports = {
	protect,
	optionalAuth,
	restrictTo,
	deviceAuth,
	authenticate: protect,
	requireRole,
	requireMinRole,
	requireAuth,
	requireAuthOrDevice,
	requireAdmin,
	requireSuperAdmin,
	ROLE_LEVELS
};
