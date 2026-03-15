/**
 * Input Validation Module
 * 
 * Provides validation middleware and utilities for API endpoints
 * Prevents injection attacks, malformed requests, and invalid data
 */

const { body, param, query, validationResult } = require('express-validator');
const logger = require('./logger');

/**
 * Handle validation errors
 */
function handleValidationErrors(req, res, next) {
  const errors = validationResult(req);
  
  if (!errors.isEmpty()) {
    logger.warn({
      path: req.path,
      method: req.method,
      errors: errors.array(),
      ip: req.ip
    }, 'Validation failed');

    return res.status(400).json({
      error: 'Validation failed',
      details: errors.array().map(err => ({
        field: err.param,
        message: err.msg,
        value: err.value
      }))
    });
  }
  
  next();
}

/**
 * Common validation rules
 */
const validators = {
  // User validation
  username: () => 
    body('username')
      .trim()
      .isLength({ min: 3, max: 50 })
      .withMessage('Username must be 3-50 characters')
      .matches(/^[a-zA-Z0-9_-]+$/)
      .withMessage('Username can only contain letters, numbers, underscores, and hyphens')
      .escape(),

  email: () =>
    body('email')
      .trim()
      .isEmail()
      .withMessage('Must be a valid email address')
      .normalizeEmail()
      .isLength({ max: 255 })
      .withMessage('Email too long'),

  password: () =>
    body('password')
      .isLength({ min: 8, max: 128 })
      .withMessage('Password must be 8-128 characters')
      .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]/)
      .withMessage('Password must contain uppercase, lowercase, number, and special character'),

  // Device validation
  deviceId: (location = 'param') => {
    const validator = location === 'param' ? param('deviceId') : body('deviceId');
    return validator
      .trim()
      .notEmpty()
      .withMessage('Device ID is required')
      .isLength({ min: 1, max: 100 })
      .withMessage('Device ID must be 1-100 characters')
      .matches(/^[a-zA-Z0-9_-]+$/)
      .withMessage('Invalid device ID format');
  },

  deviceName: () =>
    body('deviceName')
      .trim()
      .isLength({ min: 1, max: 100 })
      .withMessage('Device name must be 1-100 characters')
      .escape(),

  // Lab validation
  labId: (location = 'param') => {
    const validator = location === 'param' ? param('labId') : body('labId');
    return validator
      .trim()
      .notEmpty()
      .withMessage('Lab ID is required')
      .isMongoId()
      .withMessage('Invalid lab ID format');
  },

  labName: () =>
    body('name')
      .trim()
      .isLength({ min: 1, max: 200 })
      .withMessage('Lab name must be 1-200 characters')
      .escape(),

  // Command validation
  command: () =>
    body('command')
      .trim()
      .notEmpty()
      .withMessage('Command is required')
      .isLength({ max: 10000 })
      .withMessage('Command too long')
      .custom((value) => {
        // Block potentially dangerous commands
        const dangerous = ['rm -rf', 'format', 'del /f', 'shutdown', ':(){:|:&};:'];
        const lower = value.toLowerCase();
        if (dangerous.some(cmd => lower.includes(cmd))) {
          throw new Error('Command contains dangerous patterns');
        }
        return true;
      }),

  // Broadcast validation
  sessionId: () =>
    body('sessionId')
      .optional()
      .trim()
      .isLength({ min: 1, max: 100 })
      .withMessage('Invalid session ID'),

  // Query pagination
  page: () =>
    query('page')
      .optional()
      .isInt({ min: 1, max: 10000 })
      .withMessage('Page must be a positive integer')
      .toInt(),

  limit: () =>
    query('limit')
      .optional()
      .isInt({ min: 1, max: 100 })
      .withMessage('Limit must be 1-100')
      .toInt(),

  // Date validation
  dateRange: () => [
    query('startDate')
      .optional()
      .isISO8601()
      .withMessage('Start date must be valid ISO 8601 date')
      .toDate(),
    query('endDate')
      .optional()
      .isISO8601()
      .withMessage('End date must be valid ISO 8601 date')
      .toDate()
      .custom((endDate, { req }) => {
        if (req.query.startDate && endDate < new Date(req.query.startDate)) {
          throw new Error('End date must be after start date');
        }
        return true;
      })
  ],

  // MongoDB ObjectId
  mongoId: (field, location = 'param') => {
    const validator = location === 'param' ? param(field) : body(field);
    return validator
      .trim()
      .isMongoId()
      .withMessage(`Invalid ${field} format`);
  },

  // Boolean
  boolean: (field) =>
    body(field)
      .optional()
      .isBoolean()
      .withMessage(`${field} must be true or false`)
      .toBoolean(),

  // Array validation
  arrayOfStrings: (field, options = {}) =>
    body(field)
      .isArray({ min: options.min || 0, max: options.max || 1000 })
      .withMessage(`${field} must be an array`)
      .custom((arr) => {
        if (!arr.every(item => typeof item === 'string')) {
          throw new Error(`${field} must contain only strings`);
        }
        return true;
      }),

  // IP address validation
  ipAddress: (field = 'ip') =>
    body(field)
      .optional()
      .isIP()
      .withMessage('Must be a valid IP address'),

  // URL validation
  url: (field, options = {}) =>
    body(field)
      .trim()
      .isURL({
        protocols: options.protocols || ['http', 'https'],
        require_protocol: options.requireProtocol !== false,
      })
      .withMessage(`${field} must be a valid URL`)
      .isLength({ max: 2048 })
      .withMessage('URL too long'),

  // File validation
  fileName: () =>
    body('fileName')
      .optional()
      .trim()
      .isLength({ min: 1, max: 255 })
      .withMessage('File name must be 1-255 characters')
      .matches(/^[^<>:"/\\|?*\x00-\x1F]+$/)
      .withMessage('File name contains invalid characters'),

  // Exam mode settings
  examSettings: () => [
    body('disableTaskManager').optional().isBoolean().toBoolean(),
    body('disablePrinting').optional().isBoolean().toBoolean(),
    body('blockAltTab').optional().isBoolean().toBoolean(),
    body('blockUsb').optional().isBoolean().toBoolean(),
    body('blockInternet').optional().isBoolean().toBoolean(),
    body('blockedWebsites').optional().isArray(),
    body('allowedApplications').optional().isArray(),
  ],
};

/**
 * Validation rule sets for specific endpoints
 */
const validationRules = {
  // Authentication
  login: [
    validators.username().or(validators.email()),
    body('password').notEmpty().withMessage('Password is required'),
    handleValidationErrors
  ],

  register: [
    validators.username(),
    validators.email(),
    validators.password(),
    body('role')
      .optional()
      .isIn(['admin', 'teacher', 'student'])
      .withMessage('Invalid role'),
    handleValidationErrors
  ],

  changePassword: [
    body('currentPassword').notEmpty().withMessage('Current password is required'),
    validators.password(),
    body('confirmPassword')
      .custom((value, { req }) => value === req.body.password)
      .withMessage('Passwords do not match'),
    handleValidationErrors
  ],

  // Devices
  enrollDevice: [
    validators.deviceId('body'),
    validators.deviceName(),
    body('backendUrl').optional().isURL().withMessage('Invalid backend URL'),
    handleValidationErrors
  ],

  updateDevice: [
    validators.deviceId('param'),
    validators.deviceName().optional(),
    body('status')
      .optional()
      .isIn(['online', 'offline', 'locked'])
      .withMessage('Invalid status'),
    validators.labId('body').optional(),
    handleValidationErrors
  ],

  deleteDevice: [
    validators.deviceId('param'),
    handleValidationErrors
  ],

  // Labs
  createLab: [
    validators.labName(),
    body('description')
      .optional()
      .trim()
      .isLength({ max: 500 })
      .withMessage('Description too long')
      .escape(),
    body('capacity')
      .optional()
      .isInt({ min: 1, max: 1000 })
      .withMessage('Capacity must be 1-1000')
      .toInt(),
    handleValidationErrors
  ],

  updateLab: [
    validators.labId('param'),
    validators.labName().optional(),
    body('description').optional().trim().isLength({ max: 500 }).escape(),
    body('capacity').optional().isInt({ min: 1, max: 1000 }).toInt(),
    handleValidationErrors
  ],

  // Commands
  sendCommand: [
    body('deviceIds')
      .isArray({ min: 1, max: 100 })
      .withMessage('Must specify 1-100 device IDs'),
    body('deviceIds.*').isMongoId().withMessage('Invalid device ID'),
    body('type')
      .isIn(['EXECUTE', 'SCREENSHOT', 'RESTART', 'SHUTDOWN', 'LOCK', 'UNLOCK', 'MESSAGE'])
      .withMessage('Invalid command type'),
    body('payload')
      .optional()
      .isObject()
      .withMessage('Payload must be an object'),
    handleValidationErrors
  ],

  // Broadcasting
  startBroadcast: [
    body('deviceIds')
      .isArray({ min: 1, max: 100 })
      .withMessage('Must specify 1-100 device IDs'),
    body('deviceIds.*').isString(),
    body('useSfu').optional().isBoolean().toBoolean(),
    body('quality')
      .optional()
      .isInt({ min: 1, max: 100 })
      .withMessage('Quality must be 1-100')
      .toInt(),
    handleValidationErrors
  ],

  stopBroadcast: [
    validators.sessionId(),
    handleValidationErrors
  ],

  // Exam mode
  startExam: [
    body('deviceIds')
      .isArray({ min: 1, max: 1000 })
      .withMessage('Must specify 1-1000 device IDs'),
    validators.examSettings(),
    body('duration')
      .optional()
      .isInt({ min: 1, max: 480 })
      .withMessage('Duration must be 1-480 minutes')
      .toInt(),
    handleValidationErrors
  ],

  // Pagination
  pagination: [
    validators.page(),
    validators.limit(),
    handleValidationErrors
  ],

  // Logs query
  logsQuery: [
    validators.page(),
    validators.limit(),
    query('level')
      .optional()
      .isIn(['info', 'warn', 'error', 'debug'])
      .withMessage('Invalid log level'),
    query('deviceId').optional().isMongoId(),
    ...validators.dateRange(),
    handleValidationErrors
  ],
};

/**
 * Sanitize user input to prevent XSS
 */
function sanitizeInput(input) {
  if (typeof input !== 'string') return input;
  
  return input
    .replace(/[<>]/g, '') // Remove angle brackets
    .replace(/javascript:/gi, '') // Remove javascript: protocol
    .replace(/on\w+=/gi, '') // Remove event handlers
    .trim();
}

/**
 * Validate file upload
 */
function validateFileUpload(options = {}) {
  const {
    maxSize = 10 * 1024 * 1024, // 10MB default
    allowedTypes = ['image/jpeg', 'image/png', 'image/gif'],
    allowedExtensions = ['.jpg', '.jpeg', '.png', '.gif']
  } = options;

  return (req, res, next) => {
    if (!req.file && !req.files) {
      return next();
    }

    const file = req.file || (req.files && req.files[0]);
    
    if (!file) {
      return next();
    }

    // Check file size
    if (file.size > maxSize) {
      return res.status(400).json({
        error: 'File too large',
        maxSize: maxSize,
        actualSize: file.size
      });
    }

    // Check file type
    if (!allowedTypes.includes(file.mimetype)) {
      return res.status(400).json({
        error: 'Invalid file type',
        allowedTypes,
        actualType: file.mimetype
      });
    }

    // Check file extension
    const ext = '.' + file.originalname.split('.').pop().toLowerCase();
    if (!allowedExtensions.includes(ext)) {
      return res.status(400).json({
        error: 'Invalid file extension',
        allowedExtensions,
        actualExtension: ext
      });
    }

    next();
  };
}

module.exports = {
  validators,
  validationRules,
  handleValidationErrors,
  sanitizeInput,
  validateFileUpload,
};
