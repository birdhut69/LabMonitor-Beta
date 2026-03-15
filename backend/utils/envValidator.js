/**
 * Environment Validation Module
 * 
 * Validates all required environment variables on startup
 * Prevents the application from starting with missing or invalid configuration
 */

const logger = require('./logger');

/**
 * Environment variable definitions with validation rules
 */
const ENV_SCHEMA = {
  // Critical Security Variables
  JWT_SECRET: {
    required: true,
    minLength: 32,
    description: 'JWT signing secret (min 32 characters)',
    generate: 'openssl rand -base64 32'
  },
  SESSION_SECRET: {
    required: true,
    minLength: 32,
    description: 'Session secret (min 32 characters)',
    generate: 'openssl rand -base64 32'
  },
  ENCRYPTION_KEY: {
    required: process.env.NODE_ENV === 'production',
    minLength: 32,
    description: 'Encryption key for sensitive data',
    generate: 'openssl rand -base64 32'
  },

  // Database Configuration
  MONGODB_URI: {
    required: true,
    pattern: /^mongodb(\+srv)?:\/\/.+/,
    description: 'MongoDB connection string',
    example: 'mongodb://localhost:27017/labmonitor'
  },

  // Redis Configuration (optional but recommended for production)
  REDIS_URL: {
    required: false,
    pattern: /^redis:\/\/.+/,
    description: 'Redis connection URL',
    example: 'redis://localhost:6379'
  },

  // Server Configuration
  PORT: {
    required: false,
    type: 'number',
    min: 1,
    max: 65535,
    default: 4000,
    description: 'Backend server port'
  },
  NODE_ENV: {
    required: true,
    enum: ['development', 'production', 'test'],
    default: 'development',
    description: 'Node environment'
  },

  // CORS Configuration
  ALLOWED_ORIGINS: {
    required: false,
    type: 'string',
    description: 'Comma-separated list of allowed CORS origins',
    example: 'http://localhost:5173,https://labmonitor.com'
  },

  // Rate Limiting
  RATE_LIMIT_WINDOW_MS: {
    required: false,
    type: 'number',
    default: 900000, // 15 minutes
    description: 'Rate limit window in milliseconds'
  },
  RATE_LIMIT_MAX: {
    required: false,
    type: 'number',
    default: 1000,
    description: 'Maximum requests per window'
  },

  // File Storage
  SCREENSHOT_RETENTION_MS: {
    required: false,
    type: 'number',
    default: 86400000, // 24 hours
    description: 'Screenshot retention time in milliseconds'
  },
  SCREENSHOT_CLEANUP_INTERVAL_MS: {
    required: false,
    type: 'number',
    default: 900000, // 15 minutes
    description: 'Screenshot cleanup interval in milliseconds'
  },

  // Broadcasting
  SFU_URL: {
    required: false,
    pattern: /^https?:\/\/.+/,
    description: 'SFU server URL for WebRTC',
    example: 'http://localhost:4002'
  },

  // Logging
  LOG_LEVEL: {
    required: false,
    enum: ['debug', 'info', 'warn', 'error'],
    default: 'info',
    description: 'Logging level'
  },
};

/**
 * Validation result class
 */
class ValidationResult {
  constructor() {
    this.errors = [];
    this.warnings = [];
    this.suggestions = [];
  }

  addError(variable, message, suggestion = null) {
    this.errors.push({ variable, message, suggestion });
  }

  addWarning(variable, message) {
    this.warnings.push({ variable, message });
  }

  addSuggestion(variable, suggestion) {
    this.suggestions.push({ variable, suggestion });
  }

  get isValid() {
    return this.errors.length === 0;
  }

  format() {
    let output = '';

    if (this.errors.length > 0) {
      output += '\n❌ CRITICAL ERRORS:\n';
      this.errors.forEach(({ variable, message, suggestion }) => {
        output += `  - ${variable}: ${message}\n`;
        if (suggestion) {
          output += `    💡 ${suggestion}\n`;
        }
      });
    }

    if (this.warnings.length > 0) {
      output += '\n⚠️  WARNINGS:\n';
      this.warnings.forEach(({ variable, message }) => {
        output += `  - ${variable}: ${message}\n`;
      });
    }

    if (this.suggestions.length > 0) {
      output += '\n💡 SUGGESTIONS:\n';
      this.suggestions.forEach(({ variable, suggestion }) => {
        output += `  - ${variable}: ${suggestion}\n`;
      });
    }

    return output;
  }
}

/**
 * Validate a single environment variable
 */
function validateVariable(name, schema, result) {
  const value = process.env[name];

  // Check if required
  if (schema.required && !value) {
    const suggestion = schema.generate 
      ? `Generate with: ${schema.generate}`
      : schema.example 
        ? `Example: ${schema.example}`
        : `Set ${name} in .env file`;
    
    result.addError(name, `Required variable is missing`, suggestion);
    return;
  }

  // If not provided and has default, use default
  if (!value && schema.default !== undefined) {
    process.env[name] = String(schema.default);
    result.addSuggestion(name, `Using default value: ${schema.default}`);
    return;
  }

  // Skip further validation if not provided and not required
  if (!value) {
    if (schema.description) {
      result.addWarning(name, `Optional variable not set: ${schema.description}`);
    }
    return;
  }

  // Type validation
  if (schema.type === 'number') {
    const numValue = Number(value);
    if (isNaN(numValue)) {
      result.addError(name, `Must be a number, got: ${value}`);
      return;
    }
    if (schema.min !== undefined && numValue < schema.min) {
      result.addError(name, `Must be >= ${schema.min}, got: ${numValue}`);
      return;
    }
    if (schema.max !== undefined && numValue > schema.max) {
      result.addError(name, `Must be <= ${schema.max}, got: ${numValue}`);
      return;
    }
  }

  // Enum validation
  if (schema.enum && !schema.enum.includes(value)) {
    result.addError(name, `Must be one of: ${schema.enum.join(', ')}, got: ${value}`);
    return;
  }

  // Pattern validation
  if (schema.pattern && !schema.pattern.test(value)) {
    result.addError(name, `Invalid format. ${schema.description || ''}`);
    return;
  }

  // Length validation
  if (schema.minLength && value.length < schema.minLength) {
    result.addError(
      name,
      `Must be at least ${schema.minLength} characters, got: ${value.length}`,
      schema.generate ? `Generate with: ${schema.generate}` : undefined
    );
    return;
  }

  // Security checks for production
  if (process.env.NODE_ENV === 'production') {
    // Check for default/weak secrets
    const weakPatterns = [
      /change.*production/i,
      /your.*(secret|key)/i,
      /^(admin|password|secret|key|test)/i,
    ];

    if (name.includes('SECRET') || name.includes('KEY')) {
      if (weakPatterns.some(pattern => pattern.test(value))) {
        result.addError(
          name,
          `SECURITY RISK: Using default or weak value in production`,
          schema.generate ? `Generate with: ${schema.generate}` : 'Use a strong random value'
        );
        return;
      }
    }
  }
}

/**
 * Validate all environment variables
 */
function validateEnvironment(options = {}) {
  const { skipValidation = false, exitOnError = true } = options;

  // Skip validation if explicitly disabled (for testing)
  if (skipValidation || process.env.SKIP_ENV_VALIDATION === 'true') {
    logger.warn('⚠️  Environment validation skipped');
    return { isValid: true, warnings: [], errors: [] };
  }

  const result = new ValidationResult();

  // Validate each variable
  for (const [name, schema] of Object.entries(ENV_SCHEMA)) {
    validateVariable(name, schema, result);
  }

  // Additional cross-variable validation
  if (process.env.NODE_ENV === 'production') {
    // Redis should be configured in production for scaling
    if (!process.env.REDIS_URL && !process.env.REDIS_HOST) {
      result.addWarning(
        'REDIS',
        'Redis not configured in production - limiting to single-node deployment'
      );
    }

    // SFU should be configured for broadcasting
    if (!process.env.SFU_URL) {
      result.addWarning(
        'SFU_URL',
        'SFU not configured - broadcasting will use fallback mode'
      );
    }

    // HTTPS should be used in production (skip warning for LAN/offline deployments)
    if (process.env.ALLOWED_ORIGINS && process.env.FORCE_HTTPS !== 'false' && process.env.OFFLINE_MODE !== 'true') {
      const origins = process.env.ALLOWED_ORIGINS.split(',');
      const hasInsecureOrigin = origins.some(origin => origin.trim().startsWith('http://'));
      if (hasInsecureOrigin) {
        result.addWarning(
          'ALLOWED_ORIGINS',
          'Some CORS origins use HTTP instead of HTTPS - security risk in production'
        );
      }
    }
  }

  // Log results
  if (!result.isValid || result.warnings.length > 0) {
    const formattedOutput = result.format();
    console.error(formattedOutput);

    if (!result.isValid) {
      logger.error('Environment validation failed');
      
      if (exitOnError) {
        console.error('\n❌ Cannot start application with invalid configuration');
        console.error('Please fix the errors above and try again.\n');
        process.exit(1);
      }
    } else {
      logger.warn('Environment validation passed with warnings');
    }
  } else {
    logger.info('✅ Environment validation passed');
  }

  return {
    isValid: result.isValid,
    errors: result.errors,
    warnings: result.warnings,
    suggestions: result.suggestions
  };
}

/**
 * Get configuration value with default
 */
function getConfig(key, defaultValue) {
  return process.env[key] || defaultValue;
}

/**
 * Get required configuration value (throws if missing)
 */
function getRequiredConfig(key) {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Required configuration ${key} is not set`);
  }
  return value;
}

/**
 * Get configuration as number
 */
function getConfigNumber(key, defaultValue) {
  const value = process.env[key];
  if (!value) return defaultValue;
  const num = Number(value);
  if (isNaN(num)) {
    logger.warn(`Invalid number for ${key}: ${value}, using default: ${defaultValue}`);
    return defaultValue;
  }
  return num;
}

/**
 * Get configuration as boolean
 */
function getConfigBoolean(key, defaultValue) {
  const value = process.env[key];
  if (!value) return defaultValue;
  return value.toLowerCase() === 'true' || value === '1';
}

/**
 * Print current configuration (with secrets masked)
 */
function printConfiguration() {
  const config = {};
  const sensitiveKeys = ['SECRET', 'KEY', 'PASSWORD', 'TOKEN'];

  for (const key in process.env) {
    if (ENV_SCHEMA[key]) {
      const isSensitive = sensitiveKeys.some(s => key.includes(s));
      config[key] = isSensitive ? '***MASKED***' : process.env[key];
    }
  }

  logger.info({ config }, 'Current configuration');
}

module.exports = {
  validateEnvironment,
  getConfig,
  getRequiredConfig,
  getConfigNumber,
  getConfigBoolean,
  printConfiguration,
  ENV_SCHEMA,
};
