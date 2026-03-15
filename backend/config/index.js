/**
 * Centralized Configuration Management
 * All environment variables and configuration in one place
 */

const crypto = require('crypto');

// Generate a random secret for non-production environments.
// This avoids hardcoded defaults that could be exploited if left in staging/QA.
const _randomSecretCache = {};
function randomDevSecret(key) {
  // If the env var is already set, return it — no warning needed.
  // This avoids false-alarm warnings when the value IS provided via
  // spawn env but randomDevSecret is called during argument evaluation
  // before required() checks process.env.
  if (process.env[key]) {
    return process.env[key];
  }
  if (!_randomSecretCache[key]) {
    _randomSecretCache[key] = crypto.randomBytes(32).toString('hex');
    console.warn(`⚠️  ${key} not set — generated random secret for this session. Set via env var before production!`);
  }
  return _randomSecretCache[key];
}

/**
 * Get required environment variable or throw error in production
 */
const KNOWN_WEAK_SECRETS = new Set([
  'dev-jwt-secret-change-in-production-min32chars',
  'dev-jwt-secret-change-in-production',
  'dev-session-secret-change-in-prod-min32chars',
  'dev-session-secret-change-in-production',
  'dev-encryption-key-32ch',
  'test-jwt-secret',
  'test-jwt-secret-do-not-use-in-production',
  'changeme',
  'secret',
  'your-super-secret-jwt-key-change-in-production',
  'labmonitor-secret',
]);

function required(key, defaultValue = null) {
  const value = process.env[key];
  
  if (!value) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(`❌ FATAL: ${key} environment variable is required in production but not set!`);
    }
    
    if (defaultValue === null) {
      console.warn(`⚠️  WARNING: ${key} not set, using insecure default. Set this before production!`);
    }
    
    return defaultValue;
  }

  // Reject known weak/dev secrets in production
  if (KNOWN_WEAK_SECRETS.has(value)) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(`❌ FATAL: ${key} is set to a known weak/development secret. Generate a unique secret for production!`);
    }
    console.warn(`⚠️  WARNING: ${key} uses a known weak secret. Change before production!`);
  }
  
  return value;
}

/**
 * Parse boolean environment variable
 */
function parseBoolean(value, defaultValue = false) {
  if (value === undefined || value === null) return defaultValue;
  if (typeof value === 'boolean') return value;
  return value.toLowerCase() === 'true' || value === '1';
}

/**
 * Parse integer environment variable
 */
function parseIntValue(value, defaultValue) {
  const parsed = Number.parseInt(value, 10);
  return isNaN(parsed) ? defaultValue : parsed;
}

module.exports = {
  // Environment
  env: process.env.NODE_ENV || 'development',
  isDevelopment: process.env.NODE_ENV !== 'production',
  isProduction: process.env.NODE_ENV === 'production',
  
  // Offline / LAN-only mode — disables all external network dependencies
  offlineMode: parseBoolean(process.env.OFFLINE_MODE, false),
  
  // Server Configuration
  server: {
    port: (() => {
      const p = parseIntValue(process.env.PORT, 4000);
      if (p < 1 || p > 65535) {
        console.error(`Invalid PORT value: ${p}. Must be between 1 and 65535. Using default 4000.`);
        return 4000;
      }
      return p;
    })(),
    host: process.env.HOST || '0.0.0.0',
    apiPrefix: '/api'
  },
  
  // Database Configuration
  database: {
    uri: process.env.MONGODB_URI || 'mongodb://localhost:27017/labmonitor',
    options: {
      serverSelectionTimeoutMS: 30000,
      socketTimeoutMS: 45000,
      // Connection pooling — sized for 100+ concurrent device connections
      maxPoolSize: parseIntValue(process.env.MONGO_MAX_POOL_SIZE, 100),
      minPoolSize: parseIntValue(process.env.MONGO_MIN_POOL_SIZE, 20),
      // Keep connections alive to reduce reconnect overhead
      maxIdleTimeMS: 60000,
      // Compress wire protocol for LAN efficiency (zlib is built-in to Node.js)
      compressors: ['zlib'],
    }
  },
  
  // Security & Authentication
  auth: {
    jwtSecret: required('JWT_SECRET', process.env.NODE_ENV === 'test' ? 'test-jwt-secret' : randomDevSecret('JWT_SECRET')),
    // Use short-lived access tokens by default (1 hour). Refresh tokens will be used
    // to obtain new access tokens. Production can override via JWT_EXPIRES_IN env var.
    jwtExpiresIn: (() => {
      const val = process.env.JWT_EXPIRES_IN || '1h';
      // Validate JWT expiry isn't unreasonably long (max 30 days)
      const match = val.match(/^(\d+)([smhd])$/);
      if (match) {
        const num = parseInt(match[1], 10);
        const unit = match[2];
        const seconds = unit === 's' ? num : unit === 'm' ? num * 60 : unit === 'h' ? num * 3600 : num * 86400;
        if (seconds > 30 * 86400) {
          console.warn(`JWT_EXPIRES_IN (${val}) exceeds 30 days. Capping at 30d for security.`);
          return '30d';
        }
      }
      return val;
    })(),
    // SESSION_SECRET is used for legacy device token validation (sha256(deviceId + secret))
    // MUST be set via environment variable - no insecure fallback
    sessionSecret: required('SESSION_SECRET', process.env.NODE_ENV === 'test' ? 'test-session-secret' : randomDevSecret('SESSION_SECRET')),
    bcryptRounds: parseIntValue(process.env.BCRYPT_ROUNDS, 12),
    // AES-256 requires exactly 32 bytes
    encryptionKey: required('ENCRYPTION_KEY', process.env.NODE_ENV === 'test' ? 'test-encryption-key-32-chars!x' : randomDevSecret('ENCRYPTION_KEY')),
    
    // MFA
    mfaIssuer: process.env.MFA_ISSUER || 'LabMonitor',
    
    // Rate Limiting
    rateLimit: {
      windowMs: parseIntValue(process.env.RATE_LIMIT_WINDOW_MS || process.env.RATE_LIMIT_WINDOW, 15 * 60 * 1000), // 15 minutes
      maxRequests: parseIntValue(process.env.RATE_LIMIT_MAX, 5000), // 5000 per window — sufficient for 100 devices + dashboard users on shared IPs
      authWindowMs: parseIntValue(process.env.AUTH_RATE_LIMIT_WINDOW, 15 * 60 * 1000),
      authMaxRequests: parseIntValue(process.env.AUTH_RATE_LIMIT_MAX, 10)
    }
  },
  
  // Redis Configuration (optional, for pub/sub and caching)
  redis: {
    enabled: parseBoolean(process.env.REDIS_ENABLED, false),
    url: process.env.REDIS_URL || 'redis://localhost:6379',
    password: process.env.REDIS_PASSWORD,
    db: parseIntValue(process.env.REDIS_DB, 0)
  },

  // Sentry error tracking (optional)
  sentry: {
    dsn: process.env.SENTRY_DSN || null,
  },
  
  // WebSocket/WebRTC Configuration
  websocket: {
    port: parseIntValue(process.env.WEBSOCKET_PORT, 4001),
    pingInterval: parseIntValue(process.env.WS_PING_INTERVAL, 30000),
    pingTimeout: parseIntValue(process.env.WS_PING_TIMEOUT, 60000)
  },
  
  mediasoup: {
    worker: {
      rtcMinPort: parseIntValue(process.env.MEDIASOUP_MIN_PORT, 10000),
      rtcMaxPort: parseIntValue(process.env.MEDIASOUP_MAX_PORT, 10500),
      logLevel: process.env.MEDIASOUP_LOG_LEVEL || 'warn'
    },
    router: {
      mediaCodecs: [
        {
          kind: 'audio',
          mimeType: 'audio/opus',
          clockRate: 48000,
          channels: 2
        },
        {
          kind: 'video',
          mimeType: 'video/VP8',
          clockRate: 90000,
          parameters: {
            'x-google-start-bitrate': 1000
          }
        }
      ]
    },
    webRtcTransport: {
      listenIps: [
        {
          ip: process.env.MEDIASOUP_LISTEN_IP || '0.0.0.0',
          announcedIp: process.env.MEDIASOUP_ANNOUNCED_IP || null
        }
      ],
      maxIncomingBitrate: parseIntValue(process.env.MEDIASOUP_MAX_BITRATE, 1500000)
    },
    // ICE servers for WebRTC. On a LAN (OFFLINE_MODE=true) no STUN/TURN is needed.
    iceServers: (() => {
      if (!process.env.ICE_SERVERS) {
        return parseBoolean(process.env.OFFLINE_MODE, false) ? [] : [];
      }
      try {
        return JSON.parse(process.env.ICE_SERVERS);
      } catch (e) {
        console.error('FATAL: ICE_SERVERS environment variable contains invalid JSON:', e.message);
        if (process.env.NODE_ENV === 'production') process.exit(1);
        return [];
      }
    })()
  },
  
  // Storage Configuration
  storage: {
    provider: process.env.STORAGE_PROVIDER || 'local', // 'local' or 's3'
    local: {
      uploadsDir: process.env.UPLOADS_DIR || './uploads',
      // Default to ./screenshots to align with express static mount in index.js
      screenshotsDir: process.env.SCREENSHOTS_DIR || './screenshots'
    },
    s3: {
      bucket: process.env.S3_BUCKET || process.env.STORAGE_BUCKET || process.env.AWS_S3_BUCKET,
      region: process.env.S3_REGION || process.env.AWS_REGION || 'us-east-1',
      accessKeyId: process.env.S3_ACCESS_KEY_ID || process.env.STORAGE_ACCESS_KEY || process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || process.env.STORAGE_SECRET_KEY || process.env.AWS_SECRET_ACCESS_KEY,
      endpoint: process.env.S3_ENDPOINT || process.env.STORAGE_ENDPOINT, // For MinIO or other S3-compatible
      presignedUrlExpiry: parseIntValue(process.env.S3_PRESIGNED_EXPIRY, 3600) // 1 hour
    }
  },
  
  // Email Configuration
  email: {
    enabled: parseBoolean(process.env.OFFLINE_MODE, false) ? false : parseBoolean(process.env.EMAIL_ENABLED, false),
    provider: process.env.EMAIL_PROVIDER || 'smtp', // 'smtp' or 'sendgrid'
    from: process.env.EMAIL_FROM || 'noreply@labmonitor.local',
    
    // SMTP
    smtp: {
      host: process.env.SMTP_HOST || 'localhost',
      port: parseIntValue(process.env.SMTP_PORT, 587),
      secure: parseBoolean(process.env.SMTP_SECURE, false),
      user: process.env.SMTP_USER,
      password: process.env.SMTP_PASSWORD
    },
    
    // SendGrid
    sendgrid: {
      apiKey: process.env.SENDGRID_API_KEY
    }
  },
  
  // Monitoring & Observability
  monitoring: {
    enabled: parseBoolean(process.env.MONITORING_ENABLED, true),
    prometheus: {
      enabled: parseBoolean(process.env.PROMETHEUS_ENABLED, true),
      port: parseIntValue(process.env.PROMETHEUS_PORT, 9090),
      path: process.env.PROMETHEUS_PATH || '/metrics'
    },
    healthCheck: {
      enabled: parseBoolean(process.env.HEALTH_CHECK_ENABLED, true),
      path: process.env.HEALTH_CHECK_PATH || '/health'
    }
  },
  
  // Agent Configuration
  agent: {
    heartbeatInterval: parseIntValue(process.env.AGENT_HEARTBEAT_INTERVAL, 10000), // 10 seconds
    commandPollInterval: parseIntValue(process.env.AGENT_COMMAND_POLL_INTERVAL, 5000), // 5 seconds
    screenshotQuality: parseIntValue(process.env.AGENT_SCREENSHOT_QUALITY, 60),
    thumbnailWidth: parseIntValue(process.env.AGENT_THUMBNAIL_WIDTH, 320),
    offlineThreshold: parseIntValue(process.env.AGENT_OFFLINE_THRESHOLD, 30000) // 30 seconds
    ,
    // Optional HMAC signing key used to sign commands sent to agents
    signingKey: process.env.AGENT_SIGNING_KEY || null
  },
  
  // Feature Flags
  features: {
    analytics: parseBoolean(process.env.OFFLINE_MODE, false) ? false : parseBoolean(process.env.FEATURE_ANALYTICS, true),
    multiTenancy: parseBoolean(process.env.FEATURE_MULTI_TENANCY, false),
    emailNotifications: parseBoolean(process.env.OFFLINE_MODE, false) ? false : parseBoolean(process.env.FEATURE_EMAIL_NOTIFICATIONS, false),
    s3Storage: parseBoolean(process.env.OFFLINE_MODE, false) ? false : parseBoolean(process.env.FEATURE_S3_STORAGE, false),
    // Enterprise features — disabled by default for lab-only deployments
    billing: parseBoolean(process.env.FEATURE_BILLING, false),
    enterprise: parseBoolean(process.env.FEATURE_ENTERPRISE, false),
    floorPlans: parseBoolean(process.env.FEATURE_FLOOR_PLANS, false),
    dataRetention: parseBoolean(process.env.FEATURE_DATA_RETENTION, false),
    webTerminal: parseBoolean(process.env.FEATURE_WEB_TERMINAL, false),
    peripheralAudit: parseBoolean(process.env.FEATURE_PERIPHERAL_AUDIT, false),
    organizationTheme: parseBoolean(process.env.FEATURE_ORG_THEME, false)
  },
  
  // Logging Configuration
  logging: {
    level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
    pretty: parseBoolean(process.env.LOG_PRETTY, process.env.NODE_ENV !== 'production'),
    file: {
      enabled: parseBoolean(process.env.LOG_FILE_ENABLED, true),
      path: process.env.LOG_FILE_PATH || './logs/app.log',
      maxSize: process.env.LOG_FILE_MAX_SIZE || '10m',
      maxFiles: parseIntValue(process.env.LOG_FILE_MAX_FILES, 3)
    }
  },
  
  // CORS Configuration — never combine '*' with credentials in production
  cors: {
    origin: process.env.CORS_ORIGIN || (process.env.NODE_ENV === 'production' ? undefined : 'http://localhost:5173'),
    credentials: parseBoolean(process.env.CORS_CREDENTIALS, true)
  },
  
  // Backward compatibility with old config.js structure
  // Auto-include all server LAN IPs in CORS origins for cross-subnet lab access
  SECURITY: {
    CORS_ORIGINS: process.env.ALLOWED_ORIGINS 
      ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim())
      : (() => {
          const origins = ['http://localhost:3000', 'http://localhost:5173', 'http://localhost:5174'];
          // Auto-add all server LAN IPs with common frontend ports
          try {
            const os = require('os');
            const interfaces = os.networkInterfaces();
            for (const addrs of Object.values(interfaces)) {
              for (const addr of addrs) {
                if (addr.family === 'IPv4' && !addr.internal) {
                  origins.push(`http://${addr.address}:${parseIntValue(process.env.FRONTEND_PORT, 5173)}`);
                  origins.push(`http://${addr.address}:${parseIntValue(process.env.PORT, 4000)}`);
                }
              }
            }
          } catch (_) {}
          return origins;
        })()
  },
  NETWORK: {
    BACKEND_PORT: parseIntValue(process.env.PORT, 4000),
    BACKEND_HOST: process.env.HOST || '0.0.0.0',
    FRONTEND_PORT: parseIntValue(process.env.FRONTEND_PORT, 5173)
  },
  URLS: {
    BACKEND_URL: process.env.BACKEND_URL || `http://localhost:${parseIntValue(process.env.PORT, 4000)}`,
    FRONTEND_URL: process.env.FRONTEND_URL || `http://localhost:${parseIntValue(process.env.FRONTEND_PORT, 5173)}`,
    SFU_URL: process.env.SFU_URL || `http://localhost:${parseIntValue(process.env.SFU_PORT, 4002)}`
  }
};

// Validate critical configuration on load
if (module.exports.isProduction) {
  console.log('🔍 Validating production configuration...');
  
  const criticalChecks = [
    { name: 'JWT_SECRET', value: process.env.JWT_SECRET, required: true },
    { name: 'SESSION_SECRET', value: process.env.SESSION_SECRET, required: true },
    { name: 'ENCRYPTION_KEY', value: process.env.ENCRYPTION_KEY, required: true },
    { name: 'MONGODB_URI', value: process.env.MONGODB_URI, required: true }
  ];
  
  const missing = criticalChecks.filter(check => check.required && !check.value);
  const warnings = [];
  
  // Check for insecure defaults
  if (process.env.JWT_SECRET && (
    process.env.JWT_SECRET.includes('dev-only') ||
    process.env.JWT_SECRET.includes('change-this') ||
    process.env.JWT_SECRET.includes('dev-insecure') ||
    process.env.JWT_SECRET.includes('change-in-production') ||
    process.env.JWT_SECRET.length < 32
  )) {
    warnings.push('JWT_SECRET appears insecure (too short or contains placeholder text)');
  }
  
  if (process.env.SESSION_SECRET && (
    process.env.SESSION_SECRET.includes('dev-insecure') ||
    process.env.SESSION_SECRET.includes('change-in-production') ||
    process.env.SESSION_SECRET.length < 32
  )) {
    warnings.push('SESSION_SECRET appears insecure (too short or contains placeholder text)');
  }
  
  if (process.env.ENCRYPTION_KEY && process.env.ENCRYPTION_KEY.length < 32) {
    warnings.push('ENCRYPTION_KEY must be at least 32 characters');
  }
  
  if (missing.length > 0) {
    console.error('❌ PRODUCTION CONFIGURATION ERROR:');
    console.error('Missing required environment variables:');
    missing.forEach(check => {
      console.error(`  - ${check.name}`);
    });
    console.error('\nSet these variables before starting in production!');
    process.exit(1);
  }
  
  if (warnings.length > 0) {
    console.error('⚠️  PRODUCTION SECURITY WARNINGS:');
    warnings.forEach(warning => {
      console.error(`  - ${warning}`);
    });
    console.error('\nAddress these security issues before deploying!');
    process.exit(1);
  }
  
  console.log('✅ Production configuration validated');
}
