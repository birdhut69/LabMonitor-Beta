const express = require('express');
const cors = require('cors');
const os = require('os');
let rateLimit = null;
try {
  rateLimit = require('express-rate-limit');
} catch (e) {
  if (process.env.NODE_ENV === 'production') {
    console.error('❌ express-rate-limit is REQUIRED in production. Run `npm install express-rate-limit`.');
    process.exit(1);
  }
  console.warn('⚠️ Optional dependency express-rate-limit not installed. Skipping API rate limiting. Run `npm install express-rate-limit` to enable it.');
}
const http = require('http');
const https = require('https');
require('dotenv').config();

// Global error handlers are registered after gracefulShutdown is defined (see bottom of file).
// Early handlers were removed to prevent duplicate uncaughtException processing.

// Load centralized configuration
const config = require('./config');

const mongoose = require('mongoose');

const app = express();
const server = http.createServer(app);
const logger = require('./utils/logger');
// Validate critical environment variables early and fail-fast in production
try {
  const envValidator = require('./utils/envValidator');
  // In production we must exit on errors. Skip full validation in non-production
  // to avoid noisy startup failures during local development and tests.
  const exitOnError = process.env.NODE_ENV === 'production';
  const skipValidation = process.env.NODE_ENV !== 'production';
  envValidator.validateEnvironment({ skipValidation, exitOnError });
} catch (e) {
  console.error('❌ Environment validation failed unexpectedly:', e && e.message ? e.message : e);
  if (process.env.NODE_ENV === 'production') process.exit(1);
}
const metrics = require('./utils/metrics');

// Optional Sentry initialization (best-effort)
try {
  if (process.env.SENTRY_DSN) {
    try {
      const Sentry = require('@sentry/node');
      Sentry.init({ dsn: process.env.SENTRY_DSN, environment: process.env.NODE_ENV || 'development' });
      app.use(Sentry.Handlers.requestHandler());
      logger.info('Sentry initialized');
    } catch (e) {
      logger.warn('Sentry module not installed or failed to initialize', e && e.message ? e.message : e);
    }
  }
} catch (e) {
  // swallow any Sentry init errors to avoid breaking startup
}
const redisPubSub = require('./utils/redisPubSub');
// Session cleaner to auto-revoke expired sessions
const sessionCleaner = require('./services/sessionCleaner');
const { securityHeaders } = require('./middleware/security');

// Simple Redis-backed rate limiter middleware factory (uses INCR + EXPIRE)
function createRedisRateLimiter(windowMs, max) {
  const windowSec = Math.max(1, Math.floor(windowMs / 1000));
  return async function redisLimiter(req, res, next) {
    try {
      const clients = redisPubSub.getClients && redisPubSub.getClients();
      const client = clients && clients.publisher;
      if (!client) return next(); // Redis not configured: skip this middleware

      // Use device token when present to avoid shared-IP collisions
      const token = req.headers['x-device-token'] || req.headers['x-device-token'.toLowerCase()];
      const keyId = token ? `rl:device:${token}` : `rl:ip:${req.ip || req.connection.remoteAddress || 'unknown'}`;

      // INCR and set expire if first
      const current = await client.incr(keyId);
      if (current === 1) {
        await client.expire(keyId, windowSec);
      }

      if (current > max) {
        // Emit small metric if available
        try { if (metrics && metrics.rateLimitExceeded) metrics.rateLimitExceeded.inc(); } catch (e) {}
        // Send Retry-After header with seconds remaining
        let ttl = 0;
        try { ttl = await client.ttl(keyId); if (ttl < 0) ttl = windowSec; } catch (e) { ttl = windowSec; }
        res.set('Retry-After', String(ttl));
        return res.status(429).json({ error: 'Too many requests, please try again later.' });
      }
      return next();
    } catch (err) {
      // On Redis error, fall back to in-memory rate limiting
      try { logger.error({ err: err.message || err }, 'Redis rate limiter error — using in-memory fallback'); } catch (e) {}
      // Simple in-memory fallback: allow the request but track count
      if (!createRedisRateLimiter._memFallback) createRedisRateLimiter._memFallback = new Map();
      const fb = createRedisRateLimiter._memFallback;
      const keyId = req.ip || 'unknown';
      const now = Date.now();
      const entry = fb.get(keyId);
      if (entry && (now - entry.start) < windowMs) {
        entry.count++;
        if (entry.count > max) {
          res.set('Retry-After', String(Math.ceil((windowMs - (now - entry.start)) / 1000)));
          return res.status(429).json({ error: 'Too many requests, please try again later.' });
        }
      } else {
        fb.set(keyId, { count: 1, start: now });
      }
      // Periodically clean up stale entries (every 100 requests)
      if (fb.size > 10000) {
        for (const [k, v] of fb) { if (now - v.start > windowMs) fb.delete(k); }
      }
      return next();
    }
  };
}

// Restrict CORS to allowed origins (use config or env var)
// When performing LAN testing, set LAN_TESTING=true or ALLOW_CORS_ALL=true
// to allow any origin (useful for classroom/dev lab environments).
// SECURITY: In production, ALWAYS specify explicit ALLOWED_ORIGINS
const allowed = process.env.ALLOWED_ORIGINS 
  ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim())
  : config.SECURITY.CORS_ORIGINS;

const allowAllCors = (process.env.LAN_TESTING === 'true' || process.env.ALLOW_CORS_ALL === 'true');
const isProduction = process.env.NODE_ENV === 'production';

// SECURITY: Warn if production without explicit origins
if (isProduction && !process.env.ALLOWED_ORIGINS) {
  logger.warn('SECURITY WARNING: Running in production without explicit ALLOWED_ORIGINS. Set ALLOWED_ORIGINS environment variable!');
}

app.use(cors({ 
  origin: (origin, cb) => {
    // allow non-browser requests (curl, server-side, agents) — safe for LAN lab
    if (!origin) return cb(null, true);

    // Allow Electron renderer origins used by the desktop agent (file://, app://)
    // These originate from local app files and are safe to permit for agent clients.
    if (typeof origin === 'string' && (origin.startsWith('file://') || origin.startsWith('app://'))) {
      return cb(null, true);
    }
    // Accept explicit 'null' origin (sandboxed iframes, file:// redirects) — only in non-production
    // or when LAN_TESTING is explicitly enabled, to prevent CORS bypass via Origin: null.
    if (origin === 'null' && (!isProduction || process.env.LAN_TESTING === 'true')) {
      return cb(null, true);
    }
    // Short-circuit: explicit LAN testing override allows any origin.
    // SECURITY: In production we do NOT allow a wildcard CORS policy unless
    // explicit allowed origins are configured. If `LAN_TESTING` or
    // `ALLOW_CORS_ALL` is set on a production server without an
    // `ALLOWED_ORIGINS` list, we block the request to avoid accidental
    // wide-open CORS in production environments.
    if (allowAllCors) {
      // If running in production but the operator provided an explicit
      // ALLOWED_ORIGINS list, respect that and continue to the normal
      // allowed-origins checks below. Only reject when no explicit
      // allowed origins have been configured.
      if (isProduction && !process.env.ALLOWED_ORIGINS) {
        logger.error({ origin }, 'SECURITY BLOCKED: ALLOW_CORS_ALL or LAN_TESTING is enabled in production without ALLOWED_ORIGINS! Rejecting request.');
        return cb(new Error('CORS wildcard is disabled in production'));
      }
      // Otherwise allow (development or explicit ALLOWED_ORIGINS present)
      return cb(null, true);
    }

    // If allowed origins contains a wildcard marker, allow any origin **only in non-production**
    if (Array.isArray(allowed) && allowed.includes('*') && !isProduction) return cb(null, true);
    if (allowed.includes(origin)) return cb(null, true);
    
    // Allow localhost variations ONLY in development
    if (!isProduction && (origin.includes('localhost') || origin.includes('127.0.0.1'))) {
      return cb(null, true);
    }

    // Allow private/LAN IPs (10.x, 172.16-31.x, 192.168.x) for lab environments.
    // LabMonitor is designed for LAN deployments — always allow private IPs.
    // In production with public-facing servers, set STRICT_CORS=true to require explicit LAN_TESTING=true.
    const allowLanCors = !isProduction || process.env.LAN_TESTING === 'true' || process.env.STRICT_CORS !== 'true';
    if (allowLanCors && /^https?:\/\/(10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+)(:\d+)?$/.test(origin)) {
      return cb(null, true);
    }
    
    logger.warn({ origin, allowed }, 'CORS policy violation - origin not allowed');
    cb(new Error('CORS policy violation'));
  },
  credentials: true, // Allow cookies and auth headers
  maxAge: 86400, // Cache preflight responses for 24h to reduce OPTIONS requests
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Requested-With',
    'Accept',
    'Origin',
    'x-csrf-token',
    'x-session-id',
    'x-device-token'
  ]
}));

// ============================================================================
// REQUEST TRACING: Unique request IDs for correlation and debugging
// ============================================================================
const { requestId: requestIdMiddleware, correlationId: correlationIdMiddleware } = require('./middleware/requestId');
app.use(requestIdMiddleware);
app.use(correlationIdMiddleware);

// ============================================================================
// SECURITY: LAN-Only Mode — reject connections from non-private IP ranges
// ============================================================================
if (process.env.FORCE_LAN_ONLY === 'true') {
  const _isPrivateIp = (ip) => {
    if (!ip) return true; // localhost fallback
    // Strip IPv6 prefix (::ffff:)
    const cleaned = ip.replace(/^::ffff:/, '');
    // Allow loopback
    if (cleaned === '127.0.0.1' || cleaned === '::1' || cleaned === 'localhost') return true;
    // Private IPv4 ranges: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
    const parts = cleaned.split('.').map(Number);
    if (parts.length === 4) {
      if (parts[0] === 10) return true;
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
      if (parts[0] === 192 && parts[1] === 168) return true;
      if (parts[0] === 169 && parts[1] === 254) return true; // link-local
    }
    // IPv6 link-local (fe80::)
    if (cleaned.startsWith('fe80:')) return true;
    // IPv6 ULA (fd00::/8)
    if (cleaned.startsWith('fd')) return true;
    return false;
  };
  app.use((req, res, next) => {
    const clientIp = req.ip || req.connection.remoteAddress || '';
    if (!_isPrivateIp(clientIp)) {
      logger.warn({ ip: clientIp, path: req.path }, 'LAN-ONLY: Rejected non-LAN connection');
      return res.status(403).json({ error: 'Access denied: LAN connections only' });
    }
    next();
  });
  logger.info('LAN-ONLY mode enabled: only private network IPs are accepted');
}

// ============================================================================
// SECURITY: Scrub internal error details from 5xx responses in production
// ============================================================================
const { scrubErrorResponses } = require('./utils/safeError');
app.use(scrubErrorResponses);

// ============================================================================
// SECURITY: HTTP headers and HTTPS enforcement
// ============================================================================
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const mongoSanitize = require('express-mongo-sanitize');
const hpp = require('hpp');
const crypto = require('crypto');

// Request timeout middleware — prevents hanging requests from tying up connections
const REQUEST_TIMEOUT_MS = parseInt(process.env.REQUEST_TIMEOUT_MS, 10) || 30000;
app.use((req, res, next) => {
  // Skip SSE and WebSocket upgrade requests
  if (req.url.includes('/stream') || req.url.includes('/ws') || req.headers.upgrade) return next();
  req.setTimeout(REQUEST_TIMEOUT_MS);
  res.setTimeout(REQUEST_TIMEOUT_MS, () => {
    if (!res.headersSent) {
      res.status(504).json({ error: 'Request timeout' });
    }
  });
  next();
});

// Use helmet to set secure HTTP headers.
// When running HTTP-only (LAN / offline), disable HSTS, COOP and Origin-Agent-Cluster
// because they cause browsers to upgrade requests to HTTPS (which the server doesn't support)
// or produce console warnings on HTTP origins.
const isHttpOnly = process.env.FORCE_HTTPS === 'false' || process.env.OFFLINE_MODE === 'true';
app.use(helmet({
  // HSTS tells the browser "always use HTTPS". On a LAN HTTP server this causes
  // ERR_SSL_PROTOCOL_ERROR on every asset load.
  hsts: isHttpOnly ? false : { maxAge: 31536000, includeSubDomains: true },
  // Cross-Origin-Opener-Policy is ignored by browsers for non-HTTPS origins
  // and prints a console warning. Disable for HTTP.
  crossOriginOpenerPolicy: isHttpOnly ? false : { policy: 'same-origin' },
  // Origin-Agent-Cluster header conflicts on mixed HTTP origins
  originAgentCluster: isHttpOnly ? false : true,
  // Content Security Policy — configured below, disable the default here
  contentSecurityPolicy: false,
}));
app.use(securityHeaders);
// Apply CSP separately with our custom directives

// Dynamically enumerate all LAN IPs for CSP
// (reuse existing os import if present)
function getLanCspSources(ports = [4000, 5173, 4002]) {
  const sources = [
    'http://127.0.0.1:*', 'https://127.0.0.1:*',
    'http://localhost:*', 'https://localhost:*'
  ];
  try {
    const interfaces = os.networkInterfaces();
    for (const addrs of Object.values(interfaces)) {
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal) {
          for (const port of ports) {
            sources.push(`http://${addr.address}:${port}`);
            sources.push(`https://${addr.address}:${port}`);
          }
          // Also allow any port for this IP (for dev flexibility)
          sources.push(`http://${addr.address}:*`);
          sources.push(`https://${addr.address}:*`);
        }
      }
    }
  } catch (e) {
    // fallback: do nothing
  }
  return sources;
}

const lanCspSources = getLanCspSources([4000, 5173, 4002]);

app.use(helmet.contentSecurityPolicy({
  directives: {
    defaultSrc: ["'self'"],
    scriptSrc: ["'self'"],
    // LAN deployments: allow http:/https: so the frontend can reach the SFU
    // server on any LAN IP (e.g. 192.x.x.x:4002). ws:/wss: are already open.
    connectSrc: ["'self'", 'ws:', 'wss:', 'http:', 'https:', 'blob:'].concat(lanCspSources),
    imgSrc: ["'self'", 'data:', 'blob:'],
    mediaSrc: ["'self'", 'blob:', 'http:', 'https:'].concat(lanCspSources),
    workerSrc: ["'self'", 'blob:'],
    styleSrc: ["'self'", "'unsafe-inline'"],
    fontSrc: ["'self'"],
    frameAncestors: ["'self'"],
    baseUri: ["'self'"],
    // CRITICAL: Disable upgrade-insecure-requests on HTTP/LAN deployments.
    // Helmet adds this CSP directive by default, which tells browsers to
    // rewrite all HTTP URLs to HTTPS — causing ERR_SSL_PROTOCOL_ERROR
    // when the server only supports HTTP.
    upgradeInsecureRequests: isHttpOnly ? null : [],
  }
}));

// Additional security headers
app.use((req, res, next) => {
  // Skip aggressive no-cache for frontend static assets served from dist.
  // Hashed filenames under /assets/ handle cache-busting automatically.
  // Public files at the root (e.g., /lockstep-logo.jpg, /vite.svg) also benefit from caching.
  if (process.env.SERVE_FRONTEND_PROD === 'true') {
    if (req.path.startsWith('/assets/')) return next();
    // Skip for common static file extensions served from frontend/public/
    const ext = req.path.split('.').pop().toLowerCase();
    if (['jpg','jpeg','png','gif','svg','ico','webp','woff','woff2','ttf','eot','css','js','map'].includes(ext) &&
        !req.path.startsWith('/api/')) {
      return next();
    }
  }
  // Prevent caching of sensitive API responses
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');
  // Prevent clickjacking (SAMEORIGIN allows the dashboard to be embedded by the Electron iframe)
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  // Prevent MIME type sniffing
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // XSS Protection (legacy but still useful)
  res.setHeader('X-XSS-Protection', '1; mode=block');
  // Referrer Policy
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Permissions Policy (restrict browser features)
  // IMPORTANT: camera=(self) and display-capture=(self) are needed for teacher broadcast
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=(self), display-capture=(self), payment=(), usb=()');
  next();
});

// Start session cleaner after DB is connected (start later in mongoose connect callback if present)
try {
  sessionCleaner.start();
} catch (e) {
  console.warn('Failed to start session cleaner', e && e.message ? e.message : e);
}

// Start screenshot cleanup scheduler
try {
  if (process.env.NODE_ENV !== 'test') {
    const screenshotCleanup = require('./services/screenshotCleanup');
    screenshotCleanup.startScheduler();
  } else {
    logger.info('NODE_ENV=test -> skipping screenshot cleanup scheduler');
  }
} catch (e) {
  console.warn('Failed to start screenshot cleanup scheduler', e && e.message ? e.message : e);
}

// Start exam mode auto-expiry scheduler (checks every 60s for timed-out exams)
try {
  if (process.env.NODE_ENV !== 'test') {
    const examService = require('./services/ExamService');
    const EXAM_CHECK_INTERVAL = parseInt(process.env.EXAM_CHECK_INTERVAL_MS || '60000', 10);
    const examCheckTimer = setInterval(async () => {
      try {
        const count = await examService.autoDisableExpiredExams();
        if (count > 0) {
          logger.info({ count }, 'Auto-disabled expired exams');
        }
      } catch (e) {
        logger.warn({ error: e }, 'Exam auto-disable check failed');
      }
    }, EXAM_CHECK_INTERVAL);
    // Track for cleanup on shutdown
    if (typeof global._shutdownTimers === 'undefined') global._shutdownTimers = [];
    global._shutdownTimers.push(examCheckTimer);
    logger.info({ intervalMs: EXAM_CHECK_INTERVAL }, 'Exam auto-expiry scheduler started');
  }
} catch (e) {
  console.warn('Failed to start exam auto-expiry scheduler', e && e.message ? e.message : e);
}

// Parse cookies so we can set/read HttpOnly refresh token cookies
app.use(cookieParser());

// Honor reverse proxy headers so secure cookies and client IP detection work
// when running behind Heroku/NGINX/load-balancers.
// Set TRUST_PROXY env var to configure (e.g., 'false' when not behind a proxy).
try {
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy === 'false' || trustProxy === '0') {
    app.set('trust proxy', false);
  } else if (trustProxy) {
    app.set('trust proxy', isNaN(Number(trustProxy)) ? trustProxy : Number(trustProxy));
  } else {
    // Default: trust 1 proxy hop (standard for NGINX/LB setups)
    app.set('trust proxy', 1);
  }
} catch (e) {}

// Session middleware: enable Redis-backed sessions when Redis is configured.
// Falls back to in-memory store (not for production) if Redis/connect-redis
// or express-session aren't available. Requires `SESSION_SECRET` to be set
// in production.
try {
  const session = require('express-session');
  let RedisStore;
  try {
    // connect-redis v9+ exports a class directly (not a factory function)
    const ConnectRedis = require('connect-redis');
    RedisStore = ConnectRedis.default || ConnectRedis;
  } catch (e) {
    // connect-redis not installed; will use default store
    RedisStore = null;
  }

  const sessionSecret = process.env.SESSION_SECRET;
  if (!sessionSecret && process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET environment variable is required in production. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(64).toString(\'hex\'))"');
  }
  const secureCookie = (process.env.NODE_ENV === 'production') && (process.env.FORCE_HTTPS !== 'false');

  let sessionOptions = {
    secret: sessionSecret || require('crypto').randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: secureCookie,
      sameSite: process.env.NODE_ENV === 'production' ? 'Strict' : 'Lax',
      maxAge: 24 * 60 * 60 * 1000 // 1 day
    }
  };

  // If Redis is initialized by redisPubSub, reuse its client for session store
  try {
    const clients = redisPubSub.getClients && redisPubSub.getClients();
    const redisClient = clients && (clients.publisher || clients.client);
    if (RedisStore && redisClient) {
      sessionOptions.store = new RedisStore({ client: redisClient, prefix: 'sess:' });
      logger.info('Using Redis-backed session store');
    } else if (RedisStore && process.env.REDIS_URL && !redisClient) {
      // If redisPubSub hasn't started yet but a REDIS_URL exists, attempt lightweight client
      try {
        const { createClient } = require('redis');
        const tempClient = createClient({ url: process.env.REDIS_URL });
        tempClient.connect().catch(() => {});
        sessionOptions.store = new RedisStore({ client: tempClient, prefix: 'sess:' });
        logger.info('Using Redis-backed session store (new client)');
      } catch (e) {
        logger.warn('Could not create standalone Redis client for session store; using in-memory store');
      }
    } else {
      logger.warn('Using in-memory session store (not recommended for production)');
    }
  } catch (e) {
    logger.warn('Session store initialization failed, using default store', e && e.message ? e.message : e);
  }

  app.use(session(sessionOptions));
} catch (e) {
  logger.warn('express-session not installed; skipping server-side session support');
}

// ============================================================================
// SECURITY: Request sanitization and parameter pollution protection
// ============================================================================
// MongoDB query injection prevention - sanitize user input
app.use(mongoSanitize({
  replaceWith: '_',
  onSanitize: ({ req, key }) => {
    logger.warn({ path: req.path, key }, 'NoSQL injection attempt detected and sanitized');
  }
}));

// HTTP Parameter Pollution prevention
app.use(hpp({
  whitelist: ['sort', 'fields', 'page', 'limit', 'filter'] // Allow these as arrays
}));

// Deep sanitization middleware - removes dangerous prototype pollution patterns
app.use((req, res, next) => {
  const sanitize = (obj) => {
    if (obj && typeof obj === 'object') {
      for (const key of Object.keys(obj)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) {
          delete obj[key];
          logger.warn({ path: req.path, key }, 'Prototype pollution attempt blocked');
        } else if (typeof obj[key] === 'object') {
          sanitize(obj[key]);
        }
      }
    }
    return obj;
  };
  if (req.body) sanitize(req.body);
  if (req.query) sanitize(req.query);
  if (req.params) sanitize(req.params);
  next();
});

// ============================================================================
// SECURITY: CSRF Protection (stateless HMAC-based, cluster-safe)
// ============================================================================
// Derive CSRF_SECRET from JWT_SECRET when not explicitly set so all PM2
// cluster workers share the same secret deterministically.
const CSRF_SECRET = process.env.CSRF_SECRET
  || (config.auth.jwtSecret
      ? crypto.createHash('sha256').update('csrf:' + config.auth.jwtSecret).digest('hex')
      : crypto.randomBytes(32).toString('hex'));

// CSRF token generation endpoint — uses HMAC signing so no server-side storage is needed.
// This is cluster-safe: any worker can verify a token signed by any other worker.
app.get('/api/csrf-token', (req, res) => {
  // Always generate a cryptographically random session ID server-side.
  // Do NOT trust client-provided x-session-id for CSRF token generation.
  const sessionId = crypto.randomBytes(16).toString('hex');
  const timestamp = Date.now().toString(36);
  const nonce = crypto.randomBytes(8).toString('hex');
  const payload = `${sessionId}.${timestamp}.${nonce}`;
  const signature = crypto.createHmac('sha256', CSRF_SECRET).update(payload).digest('hex');
  const token = `${payload}.${signature}`;
  
  res.json({ csrfToken: token, sessionId });
});

// CSRF protection middleware for state-changing methods
const csrfProtection = (req, res, next) => {
  // Skip for safe methods
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  
  // Skip for agent endpoints (they use device token auth)
  if (req.headers['x-device-token']) return next();
  
  // Skip for WebSocket upgrade requests
  if (req.headers.upgrade === 'websocket') return next();
  
  // Skip for authentication endpoints — these run before the user has a CSRF
  // token and have their own security controls (credentials, email tokens, MFA).
  // NOTE: Use req.originalUrl (full path) because req.path is relative to the
  // mount point when middleware is mounted via app.use('/api', csrfProtection).
  const authExemptPaths = [
    '/api/users/login', '/api/login', '/api/auth/login',
    '/api/auth/refresh', '/api/auth/refresh-token',
    '/api/mfa/verify',
    '/api/password-reset/request', '/api/password-reset/reset',
    '/api/users/register',           // enrollment-token protected
    '/api/devices/register',          // device-token protected
    '/api/enroll/token',              // admin JWT protected — CSRF exempt for CLI/API usage
    '/api/distributions/webhook/ack', // agent file distribution ack (token-secured)
  ];
  if (authExemptPaths.some(p => req.originalUrl === p || req.originalUrl.startsWith(p + '?'))) return next();
  
  // Verify CSRF token
  const sessionId = req.headers['x-session-id'];
  const csrfToken = req.headers['x-csrf-token'];
  
  if (!sessionId || !csrfToken) {
    // CSRF can be disabled only via explicit env var AND non-production environment
    if (process.env.CSRF_ENABLED === 'false' && process.env.NODE_ENV !== 'production') return next();
    return res.status(403).json({ error: 'CSRF token required' });
  }
  
  // Verify HMAC signature (stateless — no Map or Redis needed)
  try {
    const parts = csrfToken.split('.');
    if (parts.length !== 4) throw new Error('Invalid CSRF token format');
    const [tokenSessionId, timestamp, nonce, signature] = parts;
    
    // Verify session ID matches
    if (tokenSessionId !== sessionId) throw new Error('Session mismatch');
    
    // Verify token age (max 2 hours)
    const tokenAge = Date.now() - parseInt(timestamp, 36);
    if (tokenAge > 7200000 || tokenAge < 0) throw new Error('CSRF token expired');
    
    // Verify HMAC signature
    const payload = `${tokenSessionId}.${timestamp}.${nonce}`;
    const expectedSig = crypto.createHmac('sha256', CSRF_SECRET).update(payload).digest('hex');
    if (!crypto.timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expectedSig, 'hex'))) {
      throw new Error('Invalid signature');
    }
    
    return next();
  } catch (err) {
    logger.warn({ path: req.path, sessionId, error: err.message }, 'CSRF token validation failed');
    return res.status(403).json({ error: 'Invalid CSRF token' });
  }
};

// Apply CSRF protection to API routes (after rate limiting setup)
// Will be applied later in the middleware chain

// In production, optionally redirect plain HTTP to HTTPS.
// Set FORCE_HTTPS=false in .env to disable for LAN deployments without SSL.
// NOTE: HSTS is already handled in the helmet() config above based on isHttpOnly.
const forceHttps = process.env.FORCE_HTTPS !== 'false';
if (process.env.NODE_ENV === 'production' && forceHttps) {
  // Redirect HTTP to HTTPS when not already secure. Honor common proxy header.
  app.use((req, res, next) => {
    try {
      const proto = (req.headers['x-forwarded-proto'] || '').toLowerCase();
      const isSecure = req.secure || proto === 'https';
      if (!isSecure) {
        const host = req.headers.host;
        return res.redirect(301, 'https://' + host + req.originalUrl);
      }
    } catch (e) {
      // swallow and continue
    }
    return next();
  });
} else if (process.env.NODE_ENV === 'production') {
  console.log('⚠️  HTTPS redirect disabled (FORCE_HTTPS=false) - suitable for LAN deployment');
}

// Basic rate limiting for API endpoints — reads from centralized config
const RATE_LIMIT_WINDOW_MS = config.auth.rateLimit.windowMs;
const RATE_LIMIT_MAX = config.auth.rateLimit.maxRequests;
// Agent-specific higher limits (heartbeats/command polls)
const RATE_LIMIT_AGENT_MAX = parseInt(process.env.RATE_LIMIT_AGENT_MAX || '10000', 10);
// Agent limiter (mounted before global limiter) to allow frequent agent heartbeats/command polls
// If Redis is available, create a Redis-backed store for express-rate-limit to make counters distributed
let redisRateLimitStore = null;
try {
  const clients = redisPubSub.getClients && redisPubSub.getClients();
  const redisClientForLimiter = clients && clients.publisher;
  if (redisClientForLimiter) {
    class RedisRateLimitStore {
      constructor(client, windowMs) {
        this.client = client;
        this.windowMs = windowMs;
      }

      // express-rate-limit expects (key, cb) and `cb(err, current, resetTime)`
      async incr(key, cb) {
        try {
          const current = await this.client.incr(key);
          if (current === 1) {
            await this.client.expire(key, Math.max(1, Math.floor(this.windowMs / 1000)));
          }
          let ttl = await this.client.ttl(key);
          if (ttl < 0) ttl = Math.max(1, Math.floor(this.windowMs / 1000));
          const resetTime = Date.now() + ttl * 1000;
          cb(null, current, resetTime);
        } catch (err) {
          cb(err);
        }
      }

      async decrement(key) {
        try { await this.client.decr(key); } catch (e) {}
      }

      async resetKey(key) {
        try { await this.client.del(key); } catch (e) {}
      }
    }
    redisRateLimitStore = new RedisRateLimitStore(redisClientForLimiter, RATE_LIMIT_WINDOW_MS);
    logger.info('Using Redis-backed store for express-rate-limit');
  }
} catch (e) {
  logger.warn({ err: e }, 'Failed to initialize Redis-backed rate limit store; falling back to in-memory limiter');
}

const agentLimiter = rateLimit ? rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_AGENT_MAX,
  store: redisRateLimitStore || undefined,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    try { const token = req.headers['x-device-token'] || req.headers['x-device-token'.toLowerCase()]; if (token) return String(token); } catch (e) {}
    return req.ip || req.connection.remoteAddress || 'unknown';
  },
  handler: (req, res) => {
    try { logger.warn({ ip: req.ip, endpoint: req.originalUrl, deviceToken: req.headers['x-device-token'] || null }, 'Agent endpoint rate limit exceeded'); } catch (e) {}
    res.status(429).json({ error: 'Too many requests from agent, please try again later.' });
  }
}) : ((req, res, next) => next());

const apiLimiter = rateLimit ? rateLimit({ 
  windowMs: RATE_LIMIT_WINDOW_MS, 
  max: RATE_LIMIT_MAX,
  store: redisRateLimitStore || undefined,
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false,
  // Allow skipping rate limiting for local development (useful for dev/testing)
  skip: (req, res) => {
    try {
      // If explicitly set, allow skipping local rate limits in non-production
      if (process.env.SKIP_RATE_LIMIT_LOCAL === 'true' && process.env.NODE_ENV !== 'production') return true;
      // Default: skip if request originates from loopback in non-production
      if (process.env.NODE_ENV !== 'production') {
        const ip = (req.ip || req.connection.remoteAddress || '').toString();
        return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
      }
    } catch (e) {}
    return false;
  },
  // Use device token when present to rate-limit per-device instead of per-IP (helps NAT/shared IP)
  keyGenerator: (req /*, res*/) => {
    try {
      const token = req.headers['x-device-token'] || req.headers['x-device-token'.toLowerCase()];
      if (token) return String(token);
    } catch (e) {}
    return req.ip || req.connection.remoteAddress || 'unknown';
  },
  // Custom handler to log rate-limit events with useful context
  handler: (req, res /*, next*/) => {
    try {
      const ip = req.ip || req.connection.remoteAddress || 'unknown';
      const devToken = req.headers['x-device-token'] || req.headers['x-device-token'.toLowerCase()] || null;
      const endpoint = req.originalUrl || req.url || 'unknown';
      logger.warn({ ip, deviceToken: devToken, endpoint }, '429 Too Many Requests - rate limit exceeded');
    } catch (e) {
      logger.warn('429 Too Many Requests - rate limit exceeded (logging failed)');
    }
    res.status(429).json({ error: 'Too many requests, please try again later.' });
  }
}) : ((req, res, next) => next());
// Mount agent-specific limiter on heartbeat and command endpoints before global limiter
// Prefer Redis-backed limiter when Redis is configured for accurate distributed limiting
const agentRedisLimiter = createRedisRateLimiter(RATE_LIMIT_WINDOW_MS, RATE_LIMIT_AGENT_MAX);
app.use('/api/devices/:id/heartbeat', agentRedisLimiter, agentLimiter);
app.use('/api/devices/:id/commands', agentRedisLimiter, agentLimiter);

app.use('/api/', apiLimiter);

// Stricter rate limiting for authentication endpoints
const authLimiter = rateLimit ? rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // 5 attempts
  message: 'Too many authentication attempts, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
}) : ((req, res, next) => next());

// Apply auth rate limiter to actual auth endpoints used by the frontend
app.use('/api/users/login', authLimiter);
app.use('/api/password-reset', authLimiter);
app.use('/api/users/register', authLimiter);
app.use('/api/auth/refresh', authLimiter);

// ============================================================================
// PERFORMANCE: Response Compression
// ============================================================================
const compression = require('compression');

// Enable gzip/brotli compression for all responses
// This significantly reduces bandwidth usage (60-80% smaller responses)
app.use(compression({
  level: 6, // Balanced compression level (1-9, higher = more compression but slower)
  threshold: 1024, // Only compress responses larger than 1KB
  filter: (req, res) => {
    // Don't compress if client doesn't support it
    if (req.headers['x-no-compression']) return false;
    // Use default compression filter
    return compression.filter(req, res);
  }
}));

// ============================================================================
// PERFORMANCE: In-Memory Response Cache
// ============================================================================
const responseCache = new Map();
const CACHE_MAX_SIZE = 100;
const CACHE_DEFAULT_TTL = 5000; // 5 seconds default

// Simple LRU-like cache cleanup
function cleanCache() {
  if (responseCache.size > CACHE_MAX_SIZE) {
    const keysToDelete = Array.from(responseCache.keys()).slice(0, CACHE_MAX_SIZE / 2);
    keysToDelete.forEach(key => responseCache.delete(key));
  }
}

// TTL sweep: periodically evict expired cache entries (every 30s)
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of responseCache) {
    if (now - entry.timestamp > (entry.ttl || CACHE_DEFAULT_TTL)) {
      responseCache.delete(key);
    }
  }
}, 30000).unref();

// Cache middleware for GET requests
function cacheMiddleware(ttl = CACHE_DEFAULT_TTL) {
  return (req, res, next) => {
    // Only cache GET requests
    if (req.method !== 'GET') return next();
    
    const cacheKey = req.originalUrl;
    const cached = responseCache.get(cacheKey);
    
    if (cached && Date.now() - cached.timestamp < ttl) {
      // Return cached response
      res.set('X-Cache', 'HIT');
      return res.json(cached.data);
    }
    
    // Store original json method
    const originalJson = res.json.bind(res);
    
    // Override json method to cache response (only cache successful responses)
    res.json = (data) => {
      // Only cache 2xx responses — never cache errors
      if (res.statusCode >= 200 && res.statusCode < 300) {
        responseCache.set(cacheKey, { data, timestamp: Date.now(), ttl });
        cleanCache();
      }
      res.set('X-Cache', 'MISS');
      return originalJson(data);
    };
    
    next();
  };
}

// Export cache middleware for use in routes
app.set('cacheMiddleware', cacheMiddleware);

// SECURITY: Default body size limit is conservative. Screenshot/upload routes
// that need larger payloads use route-specific overrides.
// Skip global JSON parsing for routes that define their own body limit
const globalJsonParser = express.json({ limit: '2mb' });
app.use((req, res, next) => {
  if (/\/api\/devices\/[^/]+\/screenshot$/.test(req.path)) return next();
  globalJsonParser(req, res, next);
});
app.use(express.urlencoded({ limit: '2mb', extended: true }));

// Request timeout — prevent hanging requests from consuming resources
const requestTimeout = require('./middleware/requestTimeout');
app.use(requestTimeout(30000));

// Graceful degradation — serve cached data when DB is temporarily down
const { gracefulDegradation } = require('./middleware/gracefulDegradation');
app.use(gracefulDegradation(['/api/devices', '/api/labs', '/api/health', '/api/settings']));

// Serve screenshots directory behind JWT authentication
// Prevents unauthorized access to captured device screenshots
const path = require('path');
const screenshotPath = path.join(__dirname, 'screenshots');
app.use('/screenshots', (req, res, next) => {
  // Require valid JWT for screenshot access
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : req.query.token;
  if (!token) {
    return res.status(401).json({ error: 'Authentication required for screenshots' });
  }
  try {
    const jwt = require('jsonwebtoken');
    const config = require('./config');
    jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}, express.static(screenshotPath));

// Mongoose connection configuration and resilient connect logic
// Disable long command buffering so we fail fast when DB is unreachable.
mongoose.set('bufferCommands', false);
// Avoid auto-creating indexes at model-compile time (do indexes explicitly after connect)
mongoose.set('autoIndex', false);

// Database connection with retry logic and optimized connection pooling
async function connectWithRetry(attempt = 0) {
  const maxAttempts = 10;
  const delayMs = Math.min(30000, 1000 * Math.pow(2, Math.min(attempt, 6)));// exponential backoff up to 30s
  try {
    // Enhanced connection options with connection pooling for production
    const connectionOptions = {
      ...config.database.options,
      maxPoolSize: parseInt(process.env.MONGO_MAX_POOL_SIZE) || 50,  // Max connections (default 100)
      minPoolSize: parseInt(process.env.MONGO_MIN_POOL_SIZE) || 10,  // Min connections to maintain
      socketTimeoutMS: 45000,  // Close sockets after 45s of inactivity
      serverSelectionTimeoutMS: 30000,  // Allow time for MongoDB to warm up after cold start
      family: 4  // Use IPv4, skip trying IPv6 (faster connection)
    };
    
    await mongoose.connect(config.database.uri, connectionOptions);
    // Mask credentials in MongoDB URI before logging
    const safeUri = config.database.uri ? config.database.uri.replace(/:([^@/]+)@/, ':****@') : 'unknown';
    logger.info({ 
      mongoUri: safeUri,
      poolSize: `${connectionOptions.minPoolSize}-${connectionOptions.maxPoolSize}`
    }, 'MongoDB connected with optimized connection pool');
  } catch (err) {
    logger.error({ err, attempt }, `MongoDB connection failed (attempt=${attempt})`);
    if (attempt < maxAttempts) {
      logger.info({ delayMs }, `Retrying MongoDB connection in ${delayMs}ms`);
      await new Promise(r => setTimeout(r, delayMs));
      return connectWithRetry(attempt + 1);
    }
    console.error('MongoDB connection failed after retries:', err);
    // Let process continue to start (health endpoints will indicate DB down). Do not crash here.
  }
}

// Start connect attempts immediately when not running tests. Tests provide their
// own in-memory MongoDB instance and call `setupMongo.connect()` before
// requiring this module; calling connectWithRetry unconditionally causes
// multiple mongoose connections and test failures. Skip auto-start in test env.
if (process.env.NODE_ENV !== 'test') {
  connectWithRetry();
} else {
  logger.info('NODE_ENV=test -> skipping auto MongoDB connect (tests manage DB)');
}

// Log mongoose connection state transitions for easier debugging
mongoose.connection.on('connected', async () => {
  logger.info('Mongoose connection: connected');
  try {
    // Seed admin user on startup if not present
    const seeder = require('./utils/seedAdmin');
    await seeder.seedAdmin();
  } catch (e) {
    logger.warn({ err: e && e.message ? e.message : e }, 'Admin seeding failed');
  }
  // Clean up any stale active broadcasts left over from a previous server session.
  // These can never be streaming anymore since the server restarted.
  try {
    const { cleanupStaleBroadcasts } = require('./controllers/broadcastController');
    const stopped = await cleanupStaleBroadcasts();
    if (stopped > 0) logger.info(`Startup: cleaned up ${stopped} stale broadcast(s)`);
  } catch (e) {
    logger.warn({ err: e && e.message ? e.message : e }, 'Startup broadcast cleanup failed');
  }
  // Run self-diagnostics to auto-fix common issues
  try {
    const { SelfDiagnostic } = require('./utils/selfDiagnostic');
    const diag = new SelfDiagnostic();
    const diagResult = await diag.run();
    if (!diagResult.ok) {
      logger.warn({ diagnostics: diagResult.results }, 'Self-diagnostic found issues');
    }
  } catch (e) {
    logger.debug({ err: e && e.message ? e.message : e }, 'Self-diagnostic failed (non-fatal)');
  }
});
mongoose.connection.on('reconnected', () => logger.info('Mongoose connection: reconnected'));
mongoose.connection.on('disconnected', () => logger.warn('Mongoose connection: disconnected'));
mongoose.connection.on('error', (err) => logger.error({ err }, 'Mongoose connection error'));

// Root endpoint — serve SPA when frontend is served from this port,
// otherwise return a simple JSON health response.
app.get('/', (req, res, next) => {
  if (process.env.SERVE_FRONTEND_PROD === 'true') {
    return next(); // Let SPA catch-all serve index.html
  }
  res.json({ 
    status: 'ok', 
    message: 'LabMonitor backend is running.',
    version: '1.0.0',
    timestamp: new Date().toISOString()
  });
});

// Prometheus metrics endpoint (protected: requires auth in all environments)
app.get('/metrics', async (req, res) => {
  try {
    const metricsToken = process.env.METRICS_TOKEN;
    const authHeader = req.headers.authorization;
    const providedToken = authHeader && authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : null;
    
    if (metricsToken && providedToken === metricsToken) {
      // Valid metrics token — allow
    } else if (providedToken) {
      // Try JWT verification
      try {
        const jwt = require('jsonwebtoken');
        const decoded = jwt.verify(providedToken, config.auth.jwtSecret, { algorithms: ['HS256'] });
        const User = require('./models/User');
        const user = await User.findById(decoded.userId || decoded.id).select('role status');
        if (!user || user.status === 'inactive' || (user.role !== 'admin' && user.role !== 'superadmin')) {
          return res.status(403).send('Admin access required');
        }
      } catch (jwtErr) {
        return res.status(401).send('Authentication required for metrics');
      }
    } else {
      return res.status(401).send('Authentication required for metrics');
    }
    res.set('Content-Type', metrics.client.register.contentType);
    const m = await metrics.client.register.metrics();
    res.send(m);
  } catch (e) {
    logger.warn({ err: e && e.message ? e.message : e }, 'Failed to collect metrics');
    res.status(500).send('metrics collection error');
  }
});

// ============================================================================
// PERFORMANCE: Enhanced health and performance monitoring endpoints
// ============================================================================
const { performanceManager, getReport } = require('./config/performance');

// Health endpoint cache to avoid running aggregation on every load-balancer poll
let _healthCache = null;
const HEALTH_CACHE_TTL = 15000; // 15 seconds

app.get('/api/health', async (req, res) => {
  try {
    // Quick database ping
    const dbStatus = mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
    
    // Get connected devices count (cached for 15s to reduce DB load from health polls)
    let deviceCount = 0;
    let onlineCount = 0;
    try {
      const now = Date.now();
      if (_healthCache && (now - _healthCache.ts) < HEALTH_CACHE_TTL) {
        deviceCount = _healthCache.total;
        onlineCount = _healthCache.online;
      } else {
        const Device = require('./models/Device');
        const counts = await Device.aggregate([
          { $group: { _id: null, total: { $sum: 1 }, online: { $sum: { $cond: ['$isOnline', 1, 0] } } } }
        ]).allowDiskUse(true);
        if (counts.length > 0) {
          deviceCount = counts[0].total;
          onlineCount = counts[0].online;
        }
        _healthCache = { total: deviceCount, online: onlineCount, ts: now };
      }
    } catch (e) {}
    
    // Update performance manager
    performanceManager.setDeviceCount(deviceCount);
    
    res.json({ 
      status: 'ok', 
      message: 'LabMonitor backend is running.',
      database: dbStatus,
      devices: { total: deviceCount, online: onlineCount },
      uptime: Math.round(process.uptime()),
      memoryUsage: Math.round(process.memoryUsage().heapUsed / 1024 / 1024) + 'MB',
      circuitBreakers: (() => { try { return require('./utils/circuitBreaker').getAllStats(); } catch { return {}; } })(),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ status: 'error', message: error.message });
  }
});

// Server network info endpoint — agents use this to discover all backend IPs/ports
// Unauthenticated so agents can find server across subnets before registering
app.get('/api/server-info', (req, res) => {
  try {
    const interfaces = require('os').networkInterfaces();
    const ips = [];
    for (const iface of Object.values(interfaces)) {
      for (const alias of iface) {
        if (alias.family === 'IPv4' && !alias.internal) {
          ips.push(alias.address);
        }
      }
    }
    res.json({
      serverIps: ips,
      ports: {
        api: config.server.port,
        sfu: parseInt(process.env.SFU_PORT, 10) || 4002,
        ws: config.websocket.port
      },
      version: require('./package.json').version || '1.0.0',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ status: 'error', message: error.message });
  }
});

// Performance monitoring endpoint (admin only — protected)
const { requireAuth: requireAuthMiddleware, requireAdmin: requireAdminMiddleware } = require('./middleware/auth');
app.get('/api/performance', requireAuthMiddleware, requireAdminMiddleware, (req, res) => {
  try {
    const report = getReport();
    const memUsage = process.memoryUsage();
    
    res.json({
      success: true,
      performance: {
        ...report,
        process: {
          uptime: Math.round(process.uptime()),
          memory: {
            heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024),
            heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024),
            external: Math.round(memUsage.external / 1024 / 1024),
            rss: Math.round(memUsage.rss / 1024 / 1024)
          },
          pid: process.pid
        },
        system: {
          platform: os.platform(),
          arch: os.arch(),
          hostname: os.hostname(),
          cpus: os.cpus().length,
          totalMemory: Math.round(os.totalmem() / 1024 / 1024),
          freeMemory: Math.round(os.freemem() / 1024 / 1024),
          loadAverage: os.loadavg().map(l => l.toFixed(2))
        }
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Server info endpoint (protected — only authenticated users)
app.get('/api/info', requireAuthMiddleware, (req, res) => {
  res.json({
    name: 'LabMonitor Backend',
    version: process.env.npm_package_version || '1.0.0',
    environment: process.env.NODE_ENV || 'development',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    features: {
      webrtc: true,
      broadcasts: true,
      examMode: true,
      mcqTests: true,
      remoteControl: true
    }
  });
});

// Readiness endpoint for orchestration (checks DB + optional Redis)
app.get(['/ready', '/api/ready'], (req, res) => {
  const mongoReady = mongoose.connection.readyState === 1; // 1 = connected
  let redisReady = true;
  try { redisReady = redisPubSub.isReady(); } catch (e) { redisReady = false; }
  const ready = mongoReady && redisReady;
  res.status(ready ? 200 : 503).json({ ready, mongo: mongoose.connection.readyState, redis: redisReady });
});


// API Routes
// Devices routes (includes enrollment endpoints)
// Middleware: return 503 for API calls that require DB when Mongo isn't connected.
// Allowlist contains endpoints that should work without DB (health, metrics, readiness).
app.use('/api', (req, res, next) => {
  const allowlist = ['/health', '/metrics', '/ready', '/ide/execute'];
  try {
    const mongoose = require('mongoose');
    if (allowlist.includes(req.path) || allowlist.some(p => req.path.startsWith(p))) return next();
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database unavailable', ready: false });
    }
    return next();
  } catch (e) {
    return next();
  }
});


// Health check routes (public)
app.use('/', require('./routes/health'));

// CA certificate endpoint (public) — allows Agent/Admin apps to download CA cert
// for trusting the backend's self-signed HTTPS server
app.get('/api/ca-cert', (req, res) => {
  try {
    const { getCACertPem } = require('./utils/selfSignedCert');
    const caPem = getCACertPem();
    if (caPem) {
      res.type('application/x-pem-file').send(caPem);
    } else {
      res.status(404).json({ error: 'CA certificate not available' });
    }
  } catch (e) {
    res.status(500).json({ error: 'Failed to read CA certificate' });
  }
});

// ============================================================================
// SECURITY: Audit logging for sensitive endpoints (debounced)
// ============================================================================
const sensitiveEndpoints = ['/api/users/login', '/api/users/register', '/api/password-reset', '/api/mfa', '/api/security'];

// Simple in-memory debounce map to avoid flooding logs from aggressive polling
// Keyed by `${ip}|${method}|${path}` and stores last-logged timestamp (ms).
const _auditLastLogged = new Map();
const AUDIT_LOG_MIN_INTERVAL_MS = parseInt(process.env.AUDIT_LOG_MIN_INTERVAL_MS || '10000', 10); // default 10s

app.use((req, res, next) => {
  const isSensitive = sensitiveEndpoints.some(ep => req.path.startsWith(ep));
  if (!isSensitive) return next();

  try {
    const ip = req.ip || req.connection?.remoteAddress || 'unknown';
    const key = `${ip}|${req.method}|${req.path}`;
    const now = Date.now();
    const last = _auditLastLogged.get(key) || 0;

    if (now - last >= AUDIT_LOG_MIN_INTERVAL_MS) {
      // record last-logged time
      _auditLastLogged.set(key, now);

      // occasional cleanup to prevent unbounded memory growth
      if (_auditLastLogged.size > 5000) {
        // remove entries older than 1 hour
        const cutoff = now - 60 * 60 * 1000;
        for (const [k, v] of _auditLastLogged) {
          if (v < cutoff) _auditLastLogged.delete(k);
        }
      }

      logger.info({
        event: 'security_audit',
        method: req.method,
        path: req.path,
        ip,
        userAgent: req.headers['user-agent'],
        timestamp: new Date().toISOString()
      }, `Security audit: ${req.method} ${req.path}`);
    }
  } catch (err) {
    // Keep request flow stable even if logging fails
    try { logger.warn({ err }, 'Audit logging failed'); } catch (e) {}
  }

  next();
});

// Apply CSRF protection to state-changing API routes (optional in dev)
app.use('/api', csrfProtection);

// Usage Tracking Middleware (after auth, before route handlers)
app.use(require('./middleware/usageTracking'));

// ============================================================================
// API v1 — Versioned route mounting
// ============================================================================
const v1Router = require('./routes/v1');

// Canonical versioned path
app.use('/api/v1', v1Router);

// Backward-compatible alias (deprecated — agents and frontends should migrate to /api/v1)
app.use('/api', v1Router);

// Extract performanceRoutes from v1 for WebSocket wiring below
const performanceRoutes = v1Router.performanceRoutes;

// Initialize WebSocket server for real-time screen viewing (agent gateway)
let screenshotWSS;
try {
  const agentGateway = require('./services/agentGateway');
  screenshotWSS = agentGateway.init(server);
} catch (e) {
  // Fallback to legacy implementation if agent gateway fails
  const ScreenshotWebSocketServer = require('./websocket-server');
  screenshotWSS = new ScreenshotWebSocketServer(server);
  console.warn('Agent gateway failed to initialize; using legacy ScreenshotWebSocketServer', e && e.message ? e.message : e);
}

// Connect performance routes to WebSocket server for monitoring
if (performanceRoutes && typeof performanceRoutes.setWebSocketServer === 'function') {
  performanceRoutes.setWebSocketServer(screenshotWSS);
}

// Connect tamper detection routes to WebSocket server for real-time alerts
try {
  const tamperRoutes = require('./routes/tamper');
  if (tamperRoutes.setWebSocketServer) {
    tamperRoutes.setWebSocketServer(screenshotWSS);
    console.log('🔒 Tamper alerts connected to WebSocket server');
  }
} catch (e) {
  console.warn('Failed to connect tamper alerts to WebSocket:', e && e.message ? e.message : e);
}

// Initialize WebRTC signaling server.
// Use the legacy stateful `webrtc-signaling` implementation during tests
// (some integration tests expect its behavior). In production prefer the
// decoupled stateless `services/signalingServer` that uses Redis pub/sub.
let webrtcSignaling;
if (process.env.NODE_ENV === 'test') {
  const LegacySignaling = require('./webrtc-signaling');
  webrtcSignaling = new LegacySignaling(server);
} else {
  const SignalingServer = require('./services/signalingServer');
  webrtcSignaling = new SignalingServer(server);
}

// Make WebSocket servers available to routes
app.locals.screenshotWSS = screenshotWSS;
app.locals.webrtcSignaling = webrtcSignaling;

// Initialize BroadcastWebSocketServer for screen streaming
let broadcastWebSocketServer;
try {
  const BroadcastWebSocketServer = require('./broadcast-websocket-server');
  broadcastWebSocketServer = new BroadcastWebSocketServer(server);
  // Make available globally for signaling server to forward messages
  global.broadcastWebSocketServer = broadcastWebSocketServer;
  app.locals.broadcastWebSocketServer = broadcastWebSocketServer;
  console.log('📺 BroadcastWebSocketServer initialized');
} catch (err) {
  console.warn('BroadcastWebSocketServer failed to initialize:', err && err.message ? err.message : err);
}

// Initialize Redis pub/sub utility (best-effort) and background workers.
// Skip these during tests to avoid background timers and extra connections.
if (process.env.NODE_ENV !== 'test') {
  try {
    redisPubSub.initRedis();
  } catch (err) {
    console.warn('Redis init skipped:', err.message || err);
  }

  // Start background workers
  try {
    const cmdWorker = require('./workers/commandRetry');
    // Start command retry worker only after MongoDB is connected to avoid
    // `Cannot call ... before initial connection` errors when bufferCommands=false.
    if (mongoose.connection.readyState === 1) {
      cmdWorker.start();
    } else {
      mongoose.connection.once('connected', () => {
        try { cmdWorker.start(); } catch (e) { console.warn('Command worker failed to start after DB connect', e); }
      });
    }
    // start activity summary aggregator (precompute hourly summaries)
    try {
      const activityAggregator = require('./workers/activitySummaryAggregator');
      if (mongoose.connection.readyState === 1) {
        activityAggregator.start();
      } else {
        mongoose.connection.once('connected', () => {
          try { activityAggregator.start(); } catch (e) { console.warn('Activity summary aggregator failed to start', e); }
        });
      }
    } catch (e) {
      console.warn('Activity summary aggregator not started:', e && e.message ? e.message : e);
    }
  } catch (err) {
    console.warn('Command retry worker not started:', err && err.message ? err.message : err);
  }
    // Start thumbnail generator worker
    try {
      const thumbWorker = require('./workers/thumbnailGenerator');
      if (mongoose.connection.readyState === 1) {
        thumbWorker.start();
      } else {
        mongoose.connection.once('connected', () => {
          try { thumbWorker.start(); } catch (e) { console.warn('Thumbnail worker failed to start after DB connect', e); }
        });
      }
    } catch (e) {
      console.warn('Thumbnail worker not started:', e && e.message ? e.message : e);
    }
} else {
  logger.info('NODE_ENV=test -> skipping Redis init and background workers');
}

// Start screenshot cleanup worker (periodic deletion of old screenshot binaries)
try {
  const cleanupWorker = require('./workers/cleanupScreenshots');
  cleanupWorker.start();
} catch (e) {
  console.warn('Screenshot cleanup worker not started:', e && e.message ? e.message : e);
}

// Initialize Web Terminal service WebSocket server
let webTerminalWSS = null;
try {
  const WebSocket = require('ws');
  const WebTerminalService = require('./services/webTerminalService');
  webTerminalWSS = { wss: new WebSocket.Server({ noServer: true }) };
  webTerminalWSS.wss.on('connection', (ws, req) => {
    const urlParams = new URL(req.url, 'http://localhost').searchParams;
    const sessionId = urlParams.get('sessionId');
    if (sessionId) {
      WebTerminalService.handleAdminConnection(ws, sessionId);
    } else {
      ws.close(1008, 'Missing sessionId');
    }
  });
  app.locals.webTerminalWSS = webTerminalWSS;
} catch (e) {
  console.warn('WebTerminal WSS not started:', e && e.message ? e.message : e);
}

// Centralize WebSocket upgrade routing in a dedicated service
try {
  const registerWsUpgradeHandler = require('./services/wsUpgradeRouter');
  registerWsUpgradeHandler(server, { screenshotWSS, webrtcSignaling, broadcastWebSocketServer, webTerminalWSS, logger });
} catch (e) {
  console.warn('Failed to register WebSocket upgrade handler:', e && e.message ? e.message : e);
}

// Start UDP LAN discovery broadcasting (agents auto-discover this server)
try {
  const { startBroadcasting } = require('./utils/udpDiscovery');
  startBroadcasting();
} catch (e) {
  console.warn('UDP discovery not started:', e && e.message ? e.message : e);
}

const PORT = config.server.port;
const HOST = config.server.host;
const { closeAll: closeQueues } = require('./services/queueService');

// Graceful shutdown handler for production
let isShuttingDown = false;

function gracefulShutdown(signal) {
  if (isShuttingDown) {
    logger.warn(`Shutdown already in progress, ignoring ${signal}`);
    return;
  }
  
  isShuttingDown = true;
  logger.info(`${signal} received, starting graceful shutdown...`);
  
  // Stop accepting new connections
  server.close(async (err) => {
    if (err) {
      logger.error({ err }, 'Error during server.close()');
      process.exit(1);
    }
    
    logger.info('HTTP server closed, cleaning up...');
    
    try {
      // Clear all tracked timers/intervals to prevent delayed code execution
      if (global._shutdownTimers && Array.isArray(global._shutdownTimers)) {
        for (const id of global._shutdownTimers) {
          try { clearInterval(id); clearTimeout(id); } catch (_) {}
        }
        logger.info(`Cleared ${global._shutdownTimers.length} tracked timers`);
      }

      // Close WebSocket servers
      if (screenshotWSS && typeof screenshotWSS.destroy === 'function') {
        screenshotWSS.destroy();
        logger.info('Screenshot WebSocket server destroyed (full cleanup)');
      } else if (screenshotWSS && screenshotWSS.wss) {
        screenshotWSS.wss.close();
        logger.info('Screenshot WebSocket server closed');
      }

      // Close broadcast WebSocket server
      if (broadcastWebSocketServer && typeof broadcastWebSocketServer.stop === 'function') {
        broadcastWebSocketServer.stop();
        logger.info('Broadcast WebSocket server stopped');
      }

      // Stop background workers that have stop() methods
      try {
        const workerStops = [];
        try { workerStops.push(sessionCleaner.stop()); } catch (_) {}
        try { const sc = require('./services/screenshotCleanup'); sc.stopScheduler(); } catch (_) {}
        try { const cr = require('./workers/commandRetry'); cr.stop(); } catch (_) {}
        try { const aa = require('./workers/activitySummaryAggregator'); aa.stop(); } catch (_) {}
        await Promise.allSettled(workerStops);
        logger.info('Background workers stopped');
      } catch (e) {
        logger.warn({ error: e }, 'Worker stop failed');
      }
      
      // Close database connection
      if (mongoose.connection.readyState === 1) {
        await mongoose.connection.close();
        logger.info('MongoDB connection closed');
      }
      
      // Close Redis connection
      try {
        await redisPubSub.close();
        logger.info('Redis connection closed');
      } catch (e) {
        logger.warn({ error: e }, 'Redis close skipped or failed');
      }

      // Close any active Bull queues
      try {
        await closeQueues();
        logger.info('Queues closed');
      } catch (e) {
        logger.warn({ error: e }, 'Queue close skipped or failed');
      }
      
      // Flush pending batchers (heartbeat, status, logs) before shutting down
      try {
        const { heartbeatBatcher, statusBatcher } = require('./utils/heartbeatBatcher');
        const { logBatcher } = require('./utils/logBatcher');
        await Promise.allSettled([
          heartbeatBatcher.shutdown(),
          statusBatcher.shutdown(),
          logBatcher.shutdown()
        ]);
        logger.info('Batchers flushed');
      } catch (e) {
        logger.warn({ error: e }, 'Batcher flush failed');
      }
      
      logger.info('Graceful shutdown completed');
      process.exit(0);
    } catch (error) {
      logger.error({ error }, 'Error during graceful shutdown');
      process.exit(1);
    }
  });
  
  // Force shutdown after 30 seconds
  setTimeout(() => {
    logger.error('Graceful shutdown timeout, forcing exit');
    process.exit(1);
  }, 30000);
}

// Register shutdown handlers
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Windows-specific: PM2 on Windows sends 'shutdown' message instead of SIGTERM
// Also handle SIGHUP for Windows console close events
if (process.platform === 'win32') {
  process.on('message', (msg) => {
    if (msg === 'shutdown') gracefulShutdown('PM2-shutdown');
  });
  // readline interface to capture Ctrl+C properly on Windows
  try {
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    rl.on('SIGINT', () => gracefulShutdown('SIGINT'));
  } catch (e) {
    // stdin may not be available (e.g. running as service)
  }
}

// Handle uncaught exceptions and unhandled rejections
process.on('uncaughtException', (error) => {
  logger.error({ error }, 'Uncaught Exception');
  gracefulShutdown('uncaughtException');
});

process.on('unhandledRejection', (reason, promise) => {
  logger.error({ reason, promise }, 'Unhandled Rejection');
});

if (require.main === module) {
  // Use configured host (localhost by default, 0.0.0.0 for network access)
  server.listen(PORT, HOST, () => {
    logger.info({ port: PORT, host: HOST }, `LabMonitor backend running on ${HOST}:${PORT}`);
    console.log(`\n🚀 Backend Server: ${config.URLS.BACKEND_URL}`);
    console.log(`📊 Frontend URL: ${config.URLS.FRONTEND_URL}`);
    console.log(`🎥 SFU Server: ${config.URLS.SFU_URL}`);

    // === HTTPS SERVER for secure context (screen sharing) ===
    // Browsers require https:// for getDisplayMedia(). Start an HTTPS server
    // alongside HTTP so LAN users can access via https://<ip>:4443.
    // Uses CA-signed certificates — Agent/Admin apps trust the CA automatically.
    const HTTPS_PORT = parseInt(process.env.HTTPS_PORT || '4443', 10);
    try {
      const { loadCertBuffers, CA_CERT_FILE } = require('./utils/selfSignedCert');
      const tlsOpts = loadCertBuffers();
      if (tlsOpts) {
        const httpsServer = https.createServer(tlsOpts, app);
        // Attach WebSocket upgrade to HTTPS server too
        try {
          const registerWsUpgradeHttps = require('./services/wsUpgradeRouter');
          registerWsUpgradeHttps(httpsServer, { screenshotWSS, webrtcSignaling, broadcastWebSocketServer, webTerminalWSS, logger });
        } catch (_) { /* WS upgrade on HTTPS is best-effort */ }
        // Handle HTTPS listen errors gracefully (e.g. EADDRINUSE) instead of
        // letting them bubble as uncaught exceptions that crash the process.
        httpsServer.on('error', (err) => {
          if (err.code === 'EADDRINUSE') {
            console.warn(`⚠️  HTTPS port ${HTTPS_PORT} already in use — skipping HTTPS server. HTTP backend continues normally.`);
            logger.warn({ port: HTTPS_PORT, code: err.code }, 'HTTPS port in use, continuing without HTTPS');
          } else {
            console.warn(`⚠️  HTTPS server error: ${err.message}`);
            logger.error({ error: err }, 'HTTPS server error');
          }
        });
        httpsServer.listen(HTTPS_PORT, HOST, () => {
          console.log(`🔒 HTTPS Server: https://0.0.0.0:${HTTPS_PORT} (CA-signed — screen sharing enabled)`);
          console.log(`🔑 CA Cert: ${CA_CERT_FILE} (distribute to Agent/Admin apps for trust)`);
        });
      } else {
        console.log('⚠️  HTTPS disabled — could not generate/load certificates. Screen sharing requires https:// or localhost.');
      }
    } catch (e) {
      console.warn('⚠️  HTTPS server failed to start:', e.message);
    }

    // === CROSS-SUBNET AWARENESS ===
    // Log ALL server IPs so admins know which subnets can reach the backend.
    // Critical for multi-subnet lab deployments (e.g., 172.16.2.x + 172.16.3.x).
    try {
      const _os = require('os');
      const nets = _os.networkInterfaces();
      const lanIps = [];
      for (const [ifName, addrs] of Object.entries(nets)) {
        for (const addr of addrs) {
          if (addr.family === 'IPv4' && !addr.internal) {
            lanIps.push({ ip: addr.address, iface: ifName });
          }
        }
      }
      if (lanIps.length > 0) {
        console.log(`\n🌐 Server accessible on these IPs (all subnets):`);
        for (const { ip, iface } of lanIps) {
          console.log(`   http://${ip}:${PORT}  (${iface})`);
        }
        if (lanIps.length > 1) {
          console.log(`   ℹ️  Multi-homed server — agents on ANY of these subnets can connect.`);
          console.log(`   ℹ️  Set BACKEND_URL to the IP reachable by most devices.`);
        }
      }
    } catch (e) { /* best-effort */ }
    console.log('');
  });
}

// Optionally spawn the mediasoup SFU as a child process so running the backend also runs the SFU.
// Controlled by env RUN_SFU_INTEGRATED (default: true — SFU auto-starts with backend).
// Set RUN_SFU_INTEGRATED=false to disable if running SFU separately.
let sfuProcess = null;
async function tryStartSfu() {
  try {
    const runSfu = (process.env.RUN_SFU_INTEGRATED || 'true').toLowerCase();
    if (runSfu === 'false' || runSfu === '0') {
      console.log('🔌 SFU integration disabled via RUN_SFU_INTEGRATED=false');
      return;
    }

    const { spawn } = require('child_process');
    const path = require('path');
    const sfuEntry = path.join(__dirname, 'sfu', 'server.js');
    // Only attempt if file exists
    const fs = require('fs');
    if (!fs.existsSync(sfuEntry)) {
      console.log('⚠️ SFU entry not found at', sfuEntry);
      return;
    }

    console.log('🔌 Spawning integrated SFU process...');
      // Check if SFU port is already in use to avoid EADDRINUSE errors
      try {
        const net = require('net');
        const sfuPort = parseInt(process.env.SFU_PORT || '4002', 10);
        const checkPromise = new Promise((resolve) => {
          const socket = net.connect({ port: sfuPort, host: '127.0.0.1' }, () => {
            socket.end();
            resolve(true);
          });
          socket.on('error', () => resolve(false));
          setTimeout(() => resolve(false), 400);
        });
        const inUse = await checkPromise;
        if (inUse) {
          console.log(`⚠️ SFU port ${sfuPort} appears in use; skipping integrated SFU spawn`);
          return;
        }
      } catch (e) {
        // ignore port check failures and attempt to spawn
      }

      sfuProcess = spawn(process.execPath, [sfuEntry], {
      env: Object.assign({}, process.env, {
        SFU_PORT: process.env.SFU_PORT || '4002',  // Explicit SFU port so it doesn't inherit backend's PORT
        PORT: process.env.SFU_PORT || '4002'        // Override PORT for SFU child
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });

    sfuProcess.stdout.on('data', (chunk) => {
      process.stdout.write(`[sfu] ${chunk}`);
    });
    sfuProcess.stderr.on('data', (chunk) => {
      process.stderr.write(`[sfu][err] ${chunk}`);
    });

    sfuProcess.on('exit', (code, signal) => {
      if (code === 1) {
        console.log('⚠️ SFU process failed to start (likely missing mediasoup module).');
        console.log('   To fix: cd backend && npm install mediasoup');
        console.log('   Or disable: set RUN_SFU_INTEGRATED=false in .env');
      } else {
        console.log(`⚠️ SFU process exited with code=${code} signal=${signal}`);
      }
      sfuProcess = null;

      // Auto-restart SFU after unexpected exit (not during shutdown)
      if (!isShuttingDown) {
        const restartDelay = code === 1 ? 10000 : 3000; // longer delay if it failed to start
        console.log(`🔄 Will restart SFU in ${restartDelay / 1000}s...`);
        setTimeout(() => {
          if (!isShuttingDown && !sfuProcess) {
            console.log('🔄 Restarting SFU process...');
            tryStartSfu().catch(err => console.error('SFU restart failed:', err));
          }
        }, restartDelay);
      }
    });

    // Ensure SFU is killed when backend exits.
    // NOTE: We only use 'exit' event here. SIGINT/SIGTERM are handled by the
    // main gracefulShutdown() function above. Registering duplicate signal
    // handlers here would bypass the graceful shutdown logic and cause data loss.
    const cleanup = () => {
      try {
        if (sfuProcess && !sfuProcess.killed) {
          sfuProcess.kill('SIGTERM');
        }
      } catch (e) {}
    };
    process.on('exit', cleanup);

    // Poll SFU health until it's ready (workers created and listening)
    const sfuPort = parseInt(process.env.SFU_PORT || '4002', 10);
    const maxWait = 30000; // 30 seconds max
    const pollInterval = 500;
    let waited = 0;
    let sfuReady = false;
    const httpLib = require('http');
    while (waited < maxWait) {
      await new Promise(r => setTimeout(r, pollInterval));
      waited += pollInterval;
      try {
        const result = await new Promise((resolve) => {
          const req = httpLib.get(`http://127.0.0.1:${sfuPort}/health`, { timeout: 1500 }, (res) => {
            let body = '';
            res.on('data', c => body += c);
            res.on('end', () => {
              try { resolve(JSON.parse(body)); } catch (_) { resolve(null); }
            });
          });
          req.on('error', () => resolve(null));
          req.on('timeout', () => { req.destroy(); resolve(null); });
        });
        if (result && result.ok === true && (result.workers || 0) > 0) {
          sfuReady = true;
          console.log(`✅ SFU ready after ${waited}ms (${result.workers} workers, port ${sfuPort})`);
          break;
        }
      } catch (_) {}
    }
    if (!sfuReady) {
      console.warn(`⚠️ SFU did not become ready within ${maxWait}ms — broadcasts may fail. Check [sfu] logs above.`);
    }
  } catch (err) {
    console.error('Failed to spawn integrated SFU:', err);
  }
}

// Start SFU when backend is executed as main module
if (require.main === module) {
  tryStartSfu();
}

// Centralized error handler — returns JSON and logs the error.
// Place after all routes and before exporting the app so all errors are captured.
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');

// Optional Sentry error handler (best-effort)
try {
  if (process.env.SENTRY_DSN) {
    try {
      const Sentry = require('@sentry/node');
      app.use(Sentry.Handlers.errorHandler());
      logger.info('Sentry error handler attached');
    } catch (e) {
      logger.warn('Failed to attach Sentry error handler', e && e.message ? e.message : e);
    }
  }
} catch (e) {}

// Serve frontend SPA in production when SERVE_FRONTEND_PROD=true
// This allows the backend on port 4000 to serve both the API and the built frontend,
// eliminating the need for a separate static file server on port 5173.
if (process.env.SERVE_FRONTEND_PROD === 'true') {
  const fs = require('fs');
  // Support custom frontend dist path (set by admin app for packaged deploys)
  const candidates = [
    process.env.FRONTEND_DIST_PATH,
    path.join(__dirname, '..', 'frontend', 'dist'),
    path.join(__dirname, '..', 'frontend-dist'),
  ].filter(Boolean);
  const frontendDist = candidates.find(p => fs.existsSync(p) && fs.existsSync(path.join(p, 'index.html')));
  if (frontendDist) {
    // Serve hashed assets with long-lived cache (Vite uses content hashes in filenames)
    app.use(express.static(frontendDist, {
      maxAge: '1y',
      immutable: true,
      index: false  // Don't auto-serve index.html for '/' — let SPA fallback handle it
    }));
    // SPA fallback: any GET request that doesn't match API/WS/static file gets index.html
    app.get('*', (req, res, next) => {
      // Don't serve index.html for API, WebSocket, or screenshot routes
      if (req.path.startsWith('/api') || req.path.startsWith('/ws') ||
          req.path.startsWith('/webrtc') || req.path.startsWith('/broadcast') ||
          req.path.startsWith('/screenshots')) {
        return next();
      }
      res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
    logger.info(`Serving frontend SPA from ${frontendDist} on backend port`);
  } else {
    logger.warn(`SERVE_FRONTEND_PROD=true but frontend dist not found`, { tried: candidates });
  }
}

// Handle 404 - Must be after all other routes
app.use(notFoundHandler);

// Global error handler - Must be last
app.use(errorHandler);

module.exports = { app, server };