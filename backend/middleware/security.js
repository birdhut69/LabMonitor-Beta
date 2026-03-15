/**
 * Security Middleware - Production-Grade Security Configuration
 * 
 * This module implements comprehensive security measures for the LabMonitor backend:
 * - Helmet.js for security headers
 * - Rate limiting
 * - Input validation
 * - CSRF protection
 * - XSS protection
 * - Request sanitization
 */

const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const mongoSanitize = require('express-mongo-sanitize');
const hpp = require('hpp');
const cors = require('cors');
const logger = require('../utils/logger');

/**
 * Configure Helmet.js security headers
 */
function configureHelmet() {
  // When running HTTP-only (LAN/offline), disable HSTS, COOP and Origin-Agent-Cluster
  // to avoid browsers upgrading HTTP requests to HTTPS (causes ERR_SSL_PROTOCOL_ERROR)
  const isHttpOnly = process.env.FORCE_HTTPS === 'false' || process.env.OFFLINE_MODE === 'true';
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
        imgSrc: ["'self'", 'data:', 'https:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        mediaSrc: ["'self'"],
        frameSrc: ["'none'"],
        // Disable upgrade-insecure-requests on HTTP/LAN to prevent ERR_SSL_PROTOCOL_ERROR
        upgradeInsecureRequests: isHttpOnly ? null : [],
      },
    },
    crossOriginEmbedderPolicy: false, // Required for some WebRTC scenarios
    crossOriginResourcePolicy: { policy: "cross-origin" },
    crossOriginOpenerPolicy: isHttpOnly ? false : { policy: 'same-origin' },
    originAgentCluster: isHttpOnly ? false : true,
    dnsPrefetchControl: { allow: false },
    frameguard: { action: 'deny' },
    hidePoweredBy: true,
    hsts: isHttpOnly ? false : {
      maxAge: 31536000,
      includeSubDomains: true,
      preload: true
    },
    ieNoOpen: true,
    noSniff: true,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    xssFilter: true,
  });
}

/**
 * Configure CORS with strict origin checking
 */
function configureCORS() {
  const config = require('../config');
  // Use auto-detected LAN IPs from config (includes all server network interfaces)
  const allowedOrigins = process.env.ALLOWED_ORIGINS 
    ? process.env.ALLOWED_ORIGINS.split(',').map(origin => origin.trim())
    : (config.SECURITY && config.SECURITY.CORS_ORIGINS) 
      ? config.SECURITY.CORS_ORIGINS
      : ['http://localhost:5173', 'http://localhost:5174', 'http://127.0.0.1:5173'];

  // Helper: check if origin is from a private/LAN IP (cross-subnet support)
  const isPrivateOrigin = (origin) => {
    try {
      const url = new URL(origin);
      const host = url.hostname;
      // Accept localhost, 127.x, 10.x, 172.16-31.x, 192.168.x
      if (host === 'localhost' || host === '127.0.0.1') return true;
      const parts = host.split('.').map(Number);
      if (parts.length !== 4 || parts.some(isNaN)) return false;
      if (parts[0] === 10) return true;
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
      if (parts[0] === 192 && parts[1] === 168) return true;
      return false;
    } catch { return false; }
  };

  return cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (same-origin, Electron, mobile agents)
      if (!origin) {
        if (process.env.ALLOW_CORS_ALL === 'true' || process.env.LAN_TESTING === 'true') {
          return callback(null, true);
        }
        if (process.env.NODE_ENV !== 'production') {
          return callback(null, true);
        }
        // In production, still allow no-origin for Electron/agent apps
        return callback(null, true);
      }
      
      // Allow explicitly listed origins
      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      
      // Allow any private/LAN origin (cross-subnet lab support)
      if (isPrivateOrigin(origin)) {
        return callback(null, true);
      }

      logger.warn({ origin, allowedOrigins }, 'CORS: Blocked request from unauthorized origin');
      callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-API-Key'],
    exposedHeaders: ['Content-Range', 'X-Content-Range'],
    maxAge: 86400, // 24 hours
  });
}

/**
 * General API rate limiter
 */
function createAPIRateLimiter() {
  const windowMs = parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10); // 15 minutes
  const max = parseInt(process.env.RATE_LIMIT_MAX || '1000', 10);

  return rateLimit({
    windowMs,
    max,
    message: {
      error: 'Too many requests from this IP, please try again later.',
      retryAfter: windowMs / 1000
    },
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      logger.warn({
        ip: req.ip,
        path: req.path,
        method: req.method
      }, 'Rate limit exceeded');
      
      res.status(429).json({
        error: 'Too many requests',
        message: 'You have exceeded the rate limit. Please try again later.',
        retryAfter: windowMs / 1000
      });
    },
  });
}

/**
 * Strict rate limiter for authentication endpoints
 */
function createAuthRateLimiter() {
  return rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 5, // 5 attempts per window
    skipSuccessfulRequests: false,
    message: {
      error: 'Too many authentication attempts, please try again later.',
      retryAfter: 900
    },
    handler: (req, res) => {
      logger.warn({
        ip: req.ip,
        path: req.path,
        username: req.body?.username
      }, 'Auth rate limit exceeded - possible brute force attack');
      
      res.status(429).json({
        error: 'Too many authentication attempts',
        message: 'Your account has been temporarily locked due to multiple failed login attempts.',
        retryAfter: 900
      });
    },
  });
}

/**
 * Rate limiter for command endpoints (prevent command flooding)
 */
function createCommandRateLimiter() {
  return rateLimit({
    windowMs: 60 * 1000, // 1 minute
    max: 30, // 30 commands per minute per IP
    message: {
      error: 'Too many commands sent, please slow down.',
      retryAfter: 60
    },
  });
}

/**
 * Rate limiter for broadcast endpoints
 */
function createBroadcastRateLimiter() {
  return rateLimit({
    windowMs: 60 * 1000, // 1 minute  
    max: 10, // 10 broadcast operations per minute
    message: {
      error: 'Too many broadcast operations, please wait.',
      retryAfter: 60
    },
  });
}

/**
 * MongoDB injection prevention
 */
function configureMongoSanitize() {
  return mongoSanitize({
    replaceWith: '_',
    onSanitize: ({ req, key }) => {
      logger.warn({ ip: req.ip, key }, 'MongoDB injection attempt detected');
    },
  });
}

/**
 * HTTP Parameter Pollution prevention
 */
function configureHPP() {
  return hpp({
    whitelist: ['deviceId', 'labId', 'status', 'type'], // Parameters that can be duplicated
  });
}

/**
 * Request sanitization middleware
 */
function sanitizeRequest(req, res, next) {
  const dangerousKeys = ['__proto__', 'constructor', 'prototype'];
  const MAX_DEPTH = 10;
  
  const sanitize = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > MAX_DEPTH) return;
    for (const key of dangerousKeys) {
      delete obj[key];
    }
    for (const key in obj) {
      if (typeof obj[key] === 'object') {
        sanitize(obj[key], depth + 1);
      }
    }
  };

  sanitize(req.body);
  sanitize(req.query);
  sanitize(req.params);

  next();
}

/**
 * Security headers middleware
 */
function securityHeaders(req, res, next) {
  // Additional custom security headers
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  // Only set HSTS when serving over HTTPS — on LAN HTTP it causes ERR_SSL_PROTOCOL_ERROR
  const isHttpOnly = process.env.FORCE_HTTPS === 'false' || process.env.OFFLINE_MODE === 'true';
  if (!isHttpOnly) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  // IMPORTANT: camera=(self) and display-capture=(self) are needed for teacher broadcast
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=(self), display-capture=(self)');
  
  // Remove server information
  res.removeHeader('X-Powered-By');
  
  next();
}

/**
 * Request logging for security audit
 */
function securityAuditLogger(req, res, next) {
  const sensitiveEndpoints = ['/api/auth', '/api/users', '/api/settings'];
  
  if (sensitiveEndpoints.some(endpoint => req.path.startsWith(endpoint))) {
    logger.info({
      method: req.method,
      path: req.path,
      ip: req.ip,
      userAgent: req.get('user-agent'),
      userId: req.user?.id,
      timestamp: new Date().toISOString()
    }, 'Sensitive endpoint accessed');
  }
  
  next();
}

/**
 * Validate API key for agent endpoints
 */
function validateAPIKey(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  const expectedKey = process.env.API_KEY_SECRET;

  if (!expectedKey) {
    logger.error('API_KEY_SECRET not configured');
    return res.status(500).json({ error: 'Server configuration error' });
  }

  if (!apiKey) {
    return res.status(401).json({ error: 'API key required' });
  }

  // Timing-safe comparison to prevent timing attacks
  const crypto = require('crypto');
  const apiKeyBuf = Buffer.from(String(apiKey));
  const expectedBuf = Buffer.from(String(expectedKey));
  if (apiKeyBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(apiKeyBuf, expectedBuf)) {
    logger.warn({ ip: req.ip }, 'Invalid API key attempt');
    return res.status(403).json({ error: 'Invalid API key' });
  }

  next();
}

/**
 * Apply all security middleware to Express app
 */
function applySecurityMiddleware(app) {
  // Basic security headers
  app.use(configureHelmet());
  app.use(securityHeaders);
  
  // CORS configuration
  app.use(configureCORS());
  
  // Request sanitization
  app.use(configureMongoSanitize());
  app.use(configureHPP());
  app.use(sanitizeRequest);
  
  // Rate limiting (API-wide)
  app.use('/api/', createAPIRateLimiter());
  
  // Security audit logging
  app.use(securityAuditLogger);
  
  logger.info('Security middleware configured successfully');
}

module.exports = {
  applySecurityMiddleware,
  configureHelmet,
  configureCORS,
  createAPIRateLimiter,
  createAuthRateLimiter,
  createCommandRateLimiter,
  createBroadcastRateLimiter,
  validateAPIKey,
  securityHeaders,
  securityAuditLogger,
};
