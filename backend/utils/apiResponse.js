/**
 * Enterprise API Response Utilities
 * Provides standardized JSON envelopes for all API responses
 * 
 * Success Format:
 * { success: true, data: {...}, message: "Optional message" }
 * 
 * Error Format:
 * { success: false, error: "ERROR_CODE", message: "User-friendly error" }
 */

const logger = require('./logger');

/**
 * Error codes for consistent API responses
 */
const ErrorCodes = {
  // Authentication & Authorization
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_TOKEN: 'INVALID_TOKEN',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  FORBIDDEN: 'FORBIDDEN',
  MFA_REQUIRED: 'MFA_REQUIRED',
  
  // Validation
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  MISSING_REQUIRED_FIELD: 'MISSING_REQUIRED_FIELD',
  INVALID_INPUT: 'INVALID_INPUT',
  INVALID_FORMAT: 'INVALID_FORMAT',
  
  // Resources
  NOT_FOUND: 'NOT_FOUND',
  DEVICE_NOT_FOUND: 'DEVICE_NOT_FOUND',
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  ORGANIZATION_NOT_FOUND: 'ORGANIZATION_NOT_FOUND',
  
  // Conflicts
  ALREADY_EXISTS: 'ALREADY_EXISTS',
  DUPLICATE_ENTRY: 'DUPLICATE_ENTRY',
  CONFLICT: 'CONFLICT',
  
  // Business Logic
  OPERATION_FAILED: 'OPERATION_FAILED',
  DEVICE_OFFLINE: 'DEVICE_OFFLINE',
  EXAM_MODE_ACTIVE: 'EXAM_MODE_ACTIVE',
  ENROLLMENT_FAILED: 'ENROLLMENT_FAILED',
  ENROLLMENT_TOKEN_EXPIRED: 'ENROLLMENT_TOKEN_EXPIRED',
  ENROLLMENT_TOKEN_INVALID: 'ENROLLMENT_TOKEN_INVALID',
  TAMPER_DETECTED: 'TAMPER_DETECTED',
  RATE_LIMITED: 'RATE_LIMITED',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  
  // Server Errors
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  DATABASE_ERROR: 'DATABASE_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  NETWORK_ERROR: 'NETWORK_ERROR',
  TIMEOUT: 'TIMEOUT',
};

/**
 * Create standardized success response
 * @param {Object} res - Express response object
 * @param {*} data - Response data
 * @param {string} message - Optional success message
 * @param {number} statusCode - HTTP status code (default: 200)
 */
const successResponse = (res, data = null, message = null, statusCode = 200) => {
  const response = { success: true };
  
  if (data !== null && data !== undefined) {
    response.data = data;
  }
  
  if (message) {
    response.message = message;
  }

  // Attach request ID for tracing (set by requestId middleware)
  const req = res.req;
  if (req && req.id) response.requestId = req.id;
  
  return res.status(statusCode).json(response);
};

/**
 * Create standardized error response
 * @param {Object} res - Express response object
 * @param {string} errorCode - Error code from ErrorCodes
 * @param {string} message - User-friendly error message
 * @param {number} statusCode - HTTP status code
 * @param {Object} details - Optional additional details (dev only)
 */
const errorResponse = (res, errorCode, message, statusCode = 500, details = null) => {
  const response = {
    success: false,
    error: { code: errorCode, message: message },
  };
  
  // Include details in development mode only
  if (details && process.env.NODE_ENV === 'development') {
    response.details = details;
  }

  // Attach request ID for tracing (set by requestId middleware)
  const req = res.req;
  if (req && req.id) response.requestId = req.id;
  
  return res.status(statusCode).json(response);
};

/**
 * Paginated response helper
 * @param {Object} res - Express response object
 * @param {Array} items - Array of items
 * @param {Object} pagination - Pagination metadata
 */
const paginatedResponse = (res, items, pagination) => {
  return successResponse(res, {
    items,
    pagination: {
      page: pagination.page || 1,
      limit: pagination.limit || 20,
      total: pagination.total || items.length,
      totalPages: Math.ceil((pagination.total || items.length) / (pagination.limit || 20)),
      hasNext: pagination.page < Math.ceil((pagination.total || items.length) / (pagination.limit || 20)),
      hasPrev: (pagination.page || 1) > 1,
    },
  });
};

/**
 * Shorthand error response helpers
 */
const errors = {
  badRequest: (res, message = 'Bad request') => 
    errorResponse(res, ErrorCodes.VALIDATION_ERROR, message, 400),
  
  unauthorized: (res, message = 'Unauthorized') => 
    errorResponse(res, ErrorCodes.UNAUTHORIZED, message, 401),
  
  forbidden: (res, message = 'Access denied') => 
    errorResponse(res, ErrorCodes.FORBIDDEN, message, 403),
  
  notFound: (res, resource = 'Resource') => 
    errorResponse(res, ErrorCodes.NOT_FOUND, `${resource} not found`, 404),
  
  conflict: (res, message = 'Resource already exists') => 
    errorResponse(res, ErrorCodes.ALREADY_EXISTS, message, 409),
  
  rateLimited: (res, message = 'Too many requests. Please try again later.') => 
    errorResponse(res, ErrorCodes.RATE_LIMITED, message, 429),
  
  internal: (res, message = 'An unexpected error occurred') => 
    errorResponse(res, ErrorCodes.INTERNAL_ERROR, message, 500),
  
  serviceUnavailable: (res, message = 'Service temporarily unavailable') => 
    errorResponse(res, ErrorCodes.SERVICE_UNAVAILABLE, message, 503),
};

/**
 * Async handler wrapper with automatic error handling
 * @param {Function} fn - Async route handler function
 */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch((err) => {
    logger.error('Unhandled async error', {
      error: err.message,
      stack: err.stack,
      path: req.path,
      method: req.method,
      userId: req.user?._id,
    });
    
    // Map common error types
    if (err.name === 'ValidationError') {
      return errors.badRequest(res, err.message);
    }
    if (err.name === 'CastError') {
      return errors.badRequest(res, 'Invalid ID format');
    }
    if (err.code === 11000) {
      return errors.conflict(res, 'Duplicate entry');
    }
    
    return errors.internal(res, err.message || 'An unexpected error occurred');
  });
};

/**
 * Validate required fields middleware generator
 * @param {Array} fields - Array of required field names
 */
const requireFields = (...fields) => (req, res, next) => {
  const missing = fields.filter(f => !req.body[f] && req.body[f] !== 0 && req.body[f] !== false);
  if (missing.length > 0) {
    return errorResponse(
      res,
      ErrorCodes.MISSING_REQUIRED_FIELD,
      `Missing required fields: ${missing.join(', ')}`,
      400
    );
  }
  next();
};

/**
 * Scope query to organization (multi-tenancy helper)
 * @param {Object} query - Mongoose query object
 * @param {Object} user - User object with organizationId
 * @returns {Object} - Scoped query
 */
const scopeToOrganization = (query, user) => {
  if (user && user.organizationId) {
    return { ...query, organizationId: user.organizationId };
  }
  return query;
};

module.exports = {
  ErrorCodes,
  successResponse,
  errorResponse,
  paginatedResponse,
  errors,
  asyncHandler,
  requireFields,
  scopeToOrganization,
};
