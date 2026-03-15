/**
 * Centralized Error Handler Middleware
 * Handles all errors consistently and prevents stack trace leakage
 */

const logger = require('../utils/logger');
const crypto = require('crypto');

/**
 * Custom Application Error class
 */
class AppError extends Error {
  constructor(message, statusCode = 500, isOperational = true) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    this.timestamp = new Date().toISOString();
    
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Generate a short request ID for error correlation
 */
function generateRequestId() {
  return crypto.randomBytes(8).toString('hex');
}

/**
 * Error handler middleware - should be last middleware in the chain
 */
const errorHandler = (err, req, res, next) => {
  // If headers already sent (e.g., partial response streamed), delegate to Express default handler
  if (res.headersSent) {
    return next(err);
  }

  // Generate request ID for correlation if not already set
  const requestId = req.id || req.headers['x-request-id'] || generateRequestId();

  let error = { ...err };
  error.message = err.message;
  error.stack = err.stack;

  // Default error values
  let statusCode = error.statusCode || err.status || 500;
  let message = error.message || 'Internal Server Error';
  let errorCode = 'INTERNAL_ERROR';

  // Mongoose bad ObjectId
  if (err.name === 'CastError') {
    message = 'Resource not found';
    statusCode = 404;
    errorCode = 'RESOURCE_NOT_FOUND';
  }

  // Mongoose duplicate key
  if (err.code === 11000) {
    const field = err.keyPattern ? Object.keys(err.keyPattern)[0] : 'field';
    message = `${field} already exists`;
    statusCode = 400;
    errorCode = 'DUPLICATE_KEY';
  }

  // Mongoose validation error
  if (err.name === 'ValidationError') {
    const errors = Object.values(err.errors).map(e => e.message);
    message = errors.join(', ');
    statusCode = 400;
    errorCode = 'VALIDATION_ERROR';
  }

  // JWT errors
  if (err.name === 'JsonWebTokenError') {
    message = 'Invalid token';
    statusCode = 401;
    errorCode = 'INVALID_TOKEN';
  }

  if (err.name === 'TokenExpiredError') {
    message = 'Token expired';
    statusCode = 401;
    errorCode = 'TOKEN_EXPIRED';
  }

  // Multer file upload errors
  if (err.name === 'MulterError') {
    errorCode = 'UPLOAD_ERROR';
    if (err.code === 'LIMIT_FILE_SIZE') {
      message = 'File too large';
      statusCode = 413;
    } else if (err.code === 'LIMIT_FILE_COUNT') {
      message = 'Too many files';
      statusCode = 400;
    } else {
      message = 'File upload error';
      statusCode = 400;
    }
  }

  // Payload too large
  if (err.type === 'entity.too.large') {
    message = 'Request payload too large';
    statusCode = 413;
    errorCode = 'PAYLOAD_TOO_LARGE';
  }

  // Malformed JSON
  if (err.type === 'entity.parse.failed') {
    message = 'Malformed JSON in request body';
    statusCode = 400;
    errorCode = 'MALFORMED_JSON';
  }

  // MongoDB connection errors
  if (err.name === 'MongoNetworkError' || err.name === 'MongoServerSelectionError') {
    message = 'Service temporarily unavailable';
    statusCode = 503;
    errorCode = 'DATABASE_UNAVAILABLE';
  }

  // Rate limit errors (express-rate-limit)
  if (statusCode === 429) {
    errorCode = 'RATE_LIMITED';
  }

  // Default error code for 4xx that didn't match a specific category above
  if (errorCode === 'INTERNAL_ERROR' && statusCode >= 400 && statusCode < 500) {
    errorCode = 'REQUEST_ERROR';
  }

  // Log error details (always log 5xx, conditionally log 4xx)
  const logData = {
    error: {
      message: err.message,
      statusCode,
      errorCode,
      name: err.name,
      ...(statusCode >= 500 && { stack: error.stack }),
    },
    request: {
      method: req.method,
      url: req.url,
      ip: req.ip,
      userId: req.user?.userId || req.user?._id,
      requestId,
    }
  };

  if (statusCode >= 500) {
    logger.error(logData, 'Server error');
  } else if (statusCode >= 400) {
    logger.warn(logData, 'Client error');
  }
  if (process.env.NODE_ENV === 'production' && statusCode >= 500) {
    message = 'Internal server error';
  }

  const response = {
    success: false,
    error: {
      code: errorCode,
      message
    },
    requestId,
    ...(process.env.NODE_ENV === 'development' && {
      stack: error.stack,
      details: error
    })
  };

  res.status(statusCode).json(response);
};

/**
 * 404 Not Found handler
 */
const notFoundHandler = (req, res, next) => {
  const error = new AppError(
    `Route ${req.originalUrl} not found`,
    404
  );
  next(error);
};

/**
 * Async handler wrapper to catch errors in async routes
 */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

/**
 * Validation error formatter
 */
const formatValidationErrors = (errors) => {
  return errors.map(err => ({
    field: err.path || err.param,
    message: err.msg,
    value: err.value
  }));
};

module.exports = {
  AppError,
  errorHandler,
  notFoundHandler,
  asyncHandler,
  formatValidationErrors
};
