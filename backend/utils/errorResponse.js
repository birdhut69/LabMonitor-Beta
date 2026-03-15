/**
 * Unified Error Response Utility
 * Standardizes all API error responses across the backend
 * 
 * Standard Error Format:
 * {
 *   success: false,
 *   error: {
 *     code: 'ERROR_CODE',
 *     message: 'Human-readable message',
 *     details: { ... } // Optional additional context
 *   }
 * }
 */

/**
 * Error codes mapping
 */
const ERROR_CODES = {
  // Authentication & Authorization (401-403)
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_TOKEN: 'INVALID_TOKEN',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  FORBIDDEN: 'FORBIDDEN',
  
  // Validation (400)
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  MISSING_REQUIRED_FIELD: 'MISSING_REQUIRED_FIELD',
  INVALID_INPUT: 'INVALID_INPUT',
  
  // Not Found (404)
  RESOURCE_NOT_FOUND: 'RESOURCE_NOT_FOUND',
  DEVICE_NOT_FOUND: 'DEVICE_NOT_FOUND',
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  
  // Conflict (409)
  RESOURCE_ALREADY_EXISTS: 'RESOURCE_ALREADY_EXISTS',
  DUPLICATE_ENTRY: 'DUPLICATE_ENTRY',
  
  // Server Errors (500+)
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  DATABASE_ERROR: 'DATABASE_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  NETWORK_ERROR: 'NETWORK_ERROR',
  
  // Business Logic
  OPERATION_FAILED: 'OPERATION_FAILED',
  DEVICE_OFFLINE: 'DEVICE_OFFLINE',
  EXAM_MODE_ACTIVE: 'EXAM_MODE_ACTIVE',
  BROADCAST_FAILED: 'BROADCAST_FAILED',
};

/**
 * Create standardized error response
 * @param {string} code - Error code from ERROR_CODES
 * @param {string} message - Human-readable error message
 * @param {object} details - Optional additional error details
 * @returns {object} - Standardized error response
 */
const createErrorResponse = (code, message, details = null) => {
  const response = {
    success: false,
    error: {
      code,
      message,
    },
  };

  if (details) {
    response.error.details = details;
  }

  return response;
};

/**
 * Express middleware error handler
 * Usage: app.use(errorHandler);
 */
const errorHandler = (err, req, res, next) => {
  // Log error for monitoring
  console.error('[Error Handler]', {
    error: err.message,
    stack: err.stack,
    path: req.path,
    method: req.method,
    ip: req.ip,
    user: req.user?._id,
  });

  // Default to 500 if status code not set
  const statusCode = err.statusCode || res.statusCode === 200 ? 500 : res.statusCode;
  
  // Determine error code
  let errorCode = err.code || ERROR_CODES.INTERNAL_ERROR;
  
  // Map common errors
  if (err.name === 'ValidationError') {
    errorCode = ERROR_CODES.VALIDATION_ERROR;
  } else if (err.name === 'CastError') {
    errorCode = ERROR_CODES.INVALID_INPUT;
  } else if (err.name === 'MongoError' || err.name === 'MongoServerError') {
    errorCode = ERROR_CODES.DATABASE_ERROR;
  }

  // Send standardized error response
  res.status(statusCode).json(
    createErrorResponse(
      errorCode,
      err.message || 'An unexpected error occurred',
      process.env.NODE_ENV === 'development' ? { stack: err.stack } : null
    )
  );
};

/**
 * Create common error responses
 */
const errors = {
  /**
   * 400 Bad Request
   */
  badRequest: (res, message = 'Bad request', details = null) => {
    return res.status(400).json(
      createErrorResponse(ERROR_CODES.VALIDATION_ERROR, message, details)
    );
  },

  /**
   * 401 Unauthorized
   */
  unauthorized: (res, message = 'Unauthorized', details = null) => {
    return res.status(401).json(
      createErrorResponse(ERROR_CODES.UNAUTHORIZED, message, details)
    );
  },

  /**
   * 403 Forbidden
   */
  forbidden: (res, message = 'Access denied', details = null) => {
    return res.status(403).json(
      createErrorResponse(ERROR_CODES.FORBIDDEN, message, details)
    );
  },

  /**
   * 404 Not Found
   */
  notFound: (res, resource = 'Resource', details = null) => {
    return res.status(404).json(
      createErrorResponse(
        ERROR_CODES.RESOURCE_NOT_FOUND,
        `${resource} not found`,
        details
      )
    );
  },

  /**
   * 409 Conflict
   */
  conflict: (res, message = 'Resource already exists', details = null) => {
    return res.status(409).json(
      createErrorResponse(ERROR_CODES.RESOURCE_ALREADY_EXISTS, message, details)
    );
  },

  /**
   * 500 Internal Server Error
   */
  internal: (res, message = 'Internal server error', details = null) => {
    return res.status(500).json(
      createErrorResponse(ERROR_CODES.INTERNAL_ERROR, message, details)
    );
  },

  /**
   * 503 Service Unavailable
   */
  serviceUnavailable: (res, message = 'Service temporarily unavailable', details = null) => {
    return res.status(503).json(
      createErrorResponse(ERROR_CODES.SERVICE_UNAVAILABLE, message, details)
    );
  },

  /**
   * Custom error with status code
   */
  custom: (res, statusCode, code, message, details = null) => {
    return res.status(statusCode).json(
      createErrorResponse(code, message, details)
    );
  },
};

/**
 * Success response helper
 */
const success = (res, data = null, message = null) => {
  const response = {
    success: true,
  };

  if (message) {
    response.message = message;
  }

  if (data !== null) {
    response.data = data;
  }

  return res.json(response);
};

module.exports = {
  ERROR_CODES,
  createErrorResponse,
  errorHandler,
  errors,
  success,
};
