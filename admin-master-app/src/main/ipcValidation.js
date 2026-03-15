/**
 * Icywall LockStep — IPC Payload Validation
 *
 * Runtime validation for all IPC handler arguments.
 * Prevents malicious or malformed payloads from reaching business logic.
 */

const VALID_SERVICE_NAMES = ['Backend', 'SFU'];
const MAX_STRING_LENGTH = 1024;
const MAX_LAB_NAME_LENGTH = 100;
const MAX_PORT = 65535;
const MIN_PORT = 1024;

class ValidationError extends Error {
  constructor(channel, message) {
    super(`IPC validation failed [${channel}]: ${message}`);
    this.name = 'ValidationError';
    this.channel = channel;
  }
}

/**
 * Validate service name argument
 */
function validateServiceName(channel, name) {
  if (typeof name !== 'string') {
    throw new ValidationError(channel, 'serviceName must be a string');
  }
  if (!VALID_SERVICE_NAMES.includes(name)) {
    throw new ValidationError(channel, `Invalid service name: ${name}. Must be one of: ${VALID_SERVICE_NAMES.join(', ')}`);
  }
  return name;
}

/**
 * Validate port number
 */
function validatePort(channel, port, fieldName = 'port') {
  const num = Number(port);
  if (!Number.isInteger(num) || num < MIN_PORT || num > MAX_PORT) {
    throw new ValidationError(channel, `${fieldName} must be an integer between ${MIN_PORT} and ${MAX_PORT}`);
  }
  return num;
}

/**
 * Validate MongoDB URI
 */
function validateMongoUri(channel, uri) {
  if (typeof uri !== 'string' || uri.length === 0 || uri.length > MAX_STRING_LENGTH) {
    throw new ValidationError(channel, 'mongoUri must be a non-empty string');
  }
  if (!/^mongodb(\+srv)?:\/\/.+/i.test(uri)) {
    throw new ValidationError(channel, 'mongoUri must start with mongodb:// or mongodb+srv://');
  }
  return uri;
}

/**
 * Validate safe string (no nulls, reasonable length)
 */
function validateString(channel, value, fieldName, maxLen = MAX_STRING_LENGTH) {
  if (typeof value !== 'string') {
    throw new ValidationError(channel, `${fieldName} must be a string`);
  }
  if (value.length > maxLen) {
    throw new ValidationError(channel, `${fieldName} exceeds maximum length of ${maxLen}`);
  }
  // Block null bytes
  if (value.includes('\0')) {
    throw new ValidationError(channel, `${fieldName} contains invalid characters`);
  }
  return value;
}

/**
 * Validate boolean
 */
function validateBoolean(channel, value, fieldName) {
  if (typeof value !== 'boolean') {
    throw new ValidationError(channel, `${fieldName} must be a boolean`);
  }
  return value;
}

/**
 * Validate external URL (only http/https, no javascript: etc.)
 */
function validateExternalUrl(channel, url) {
  if (typeof url !== 'string' || url.length === 0 || url.length > 2048) {
    throw new ValidationError(channel, 'URL must be a non-empty string under 2048 chars');
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ValidationError(channel, `URL protocol not allowed: ${parsed.protocol}`);
    }
    return url;
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError(channel, `Invalid URL: ${url}`);
  }
}

/**
 * Validate setup config object shape
 */
function validateSetupConfig(channel, config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new ValidationError(channel, 'config must be a plain object');
  }

  const validated = {};

  if (config.labName !== undefined) {
    validated.labName = validateString(channel, String(config.labName), 'labName', MAX_LAB_NAME_LENGTH);
  }
  if (config.backendPort !== undefined) {
    validated.backendPort = validatePort(channel, config.backendPort, 'backendPort');
  }
  if (config.sfuPort !== undefined) {
    validated.sfuPort = validatePort(channel, config.sfuPort, 'sfuPort');
  }
  if (config.mongoUri !== undefined) {
    validated.mongoUri = validateMongoUri(channel, String(config.mongoUri));
  }

  return validated;
}

/**
 * Validate log query options
 */
function validateLogOpts(channel, opts) {
  if (!opts || typeof opts !== 'object') {
    return { count: 200, level: null };
  }
  const validated = {};
  validated.count = Math.min(Math.max(Number(opts.count) || 200, 1), 5000);
  if (opts.level) {
    const validLevels = ['error', 'warn', 'info', 'debug'];
    if (typeof opts.level === 'string' && validLevels.includes(opts.level)) {
      validated.level = opts.level;
    } else {
      validated.level = null;
    }
  } else {
    validated.level = null;
  }
  return validated;
}

module.exports = {
  ValidationError,
  validateServiceName,
  validatePort,
  validateMongoUri,
  validateString,
  validateBoolean,
  validateExternalUrl,
  validateSetupConfig,
  validateLogOpts,
  VALID_SERVICE_NAMES,
  MAX_STRING_LENGTH,
  MIN_PORT,
  MAX_PORT,
};
