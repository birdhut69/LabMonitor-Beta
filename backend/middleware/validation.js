/**
 * Input Validation Middleware
 * Centralized validation rules using express-validator
 */

const { body, param, query, validationResult } = require('express-validator');

/**
 * Middleware to check validation results and return errors
 */
const handleValidationErrors = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      errors: errors.array().map(err => ({
        field: err.path,
        message: err.msg,
        value: err.value
      }))
    });
  }
  next();
};

/**
 * Authentication validation rules
 */
const validateLogin = [
  body('username')
    .optional()
    .trim()
    .isLength({ min: 3, max: 50 })
    .withMessage('Username must be between 3 and 50 characters'),
  body('email')
    .optional()
    .trim()
    .isEmail()
    .withMessage('Must be a valid email address')
    .normalizeEmail(),
  body('password')
    .notEmpty()
    .withMessage('Password is required'),
  // Custom validator to ensure either username or email is provided
  (req, res, next) => {
    if (!req.body.username && !req.body.email) {
      return res.status(400).json({
        success: false,
        errors: [{ field: 'username', message: 'Username or email is required' }]
      });
    }
    next();
  },
  handleValidationErrors
];

const validateRegister = [
  body('username')
    .trim()
    .isLength({ min: 3, max: 50 })
    .withMessage('Username must be between 3 and 50 characters')
    .matches(/^[a-zA-Z0-9_-]+$/)
    .withMessage('Username can only contain letters, numbers, underscores, and hyphens'),
  body('password')
    .isLength({ min: 12 })
    .withMessage('Password must be at least 12 characters')
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
    .withMessage('Password must contain at least one uppercase letter, one lowercase letter, and one number'),
  body('email')
    .optional()
    .isEmail()
    .withMessage('Must be a valid email address')
    .normalizeEmail(),
  body('role')
    .optional()
    .isIn(['admin', 'assistant', 'superadmin'])
    .withMessage('Invalid role'),
  handleValidationErrors
];

/**
 * Device validation rules
 */
const validateDeviceId = [
  param('deviceId')
    .isMongoId()
    .withMessage('Invalid device ID format'),
  handleValidationErrors
];

const validateDeviceRegistration = [
  body('name')
    .trim()
    .isLength({ min: 1, max: 100 })
    .withMessage('Device name must be between 1 and 100 characters'),
  body('ip')
    .optional()
    .isIP()
    .withMessage('Invalid IP address'),
  body('mac')
    .optional()
    .matches(/^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$/)
    .withMessage('Invalid MAC address format'),
  body('platform')
    .optional()
    .isIn(['win32', 'darwin', 'linux'])
    .withMessage('Invalid platform'),
  handleValidationErrors
];

/**
 * Command validation rules
 */
const validateCommand = [
  body('deviceId')
    .isMongoId()
    .withMessage('Invalid device ID format'),
  body('type')
    .isIn(['lock', 'unlock', 'shutdown', 'restart', 'show_message', 'block_domain', 'block_process', 'exam_mode_start', 'exam_mode_end'])
    .withMessage('Invalid command type'),
  body('payload')
    .optional()
    .isObject()
    .withMessage('Payload must be an object'),
  handleValidationErrors
];

/**
 * Screenshot validation rules
 */
const validateScreenshotQuery = [
  query('limit')
    .optional()
    .isInt({ min: 1, max: 100 })
    .withMessage('Limit must be between 1 and 100')
    .toInt(),
  query('offset')
    .optional()
    .isInt({ min: 0 })
    .withMessage('Offset must be a non-negative integer')
    .toInt(),
  handleValidationErrors
];

/**
 * Pagination validation
 */
const validatePagination = [
  query('page')
    .optional()
    .isInt({ min: 1 })
    .withMessage('Page must be a positive integer')
    .toInt(),
  query('limit')
    .optional()
    .isInt({ min: 1, max: 100 })
    .withMessage('Limit must be between 1 and 100')
    .toInt(),
  query('sortBy')
    .optional()
    .isString()
    .withMessage('SortBy must be a string'),
  query('sortOrder')
    .optional()
    .isIn(['asc', 'desc', '1', '-1'])
    .withMessage('SortOrder must be asc or desc'),
  handleValidationErrors
];

/**
 * MFA validation rules
 */
const validateMFASetup = [
  body('password')
    .isLength({ min: 6 })
    .withMessage('Password is required'),
  handleValidationErrors
];

const validateMFAVerify = [
  body('token')
    .isLength({ min: 6, max: 6 })
    .withMessage('MFA token must be 6 digits')
    .isNumeric()
    .withMessage('MFA token must be numeric'),
  handleValidationErrors
];

/**
 * Sanitize user input to prevent NoSQL injection
 */
const sanitizeInput = (req, res, next) => {
  // Recursively sanitize all string values in body, query, and params
  const sanitize = (obj) => {
    if (typeof obj === 'string') {
      // Remove potential NoSQL operators
      return obj.replace(/\$/g, '').replace(/\./g, '');
    }
    if (typeof obj === 'object' && obj !== null) {
      Object.keys(obj).forEach(key => {
        // Remove keys that start with $ (MongoDB operators)
        if (key.startsWith('$')) {
          delete obj[key];
        } else {
          obj[key] = sanitize(obj[key]);
        }
      });
    }
    return obj;
  };

  if (req.body) req.body = sanitize(req.body);
  if (req.query) req.query = sanitize(req.query);
  if (req.params) req.params = sanitize(req.params);
  
  next();
};

module.exports = {
  validateLogin,
  validateRegister,
  validateDeviceId,
  validateDeviceRegistration,
  validateCommand,
  validateScreenshotQuery,
  validatePagination,
  validateMFASetup,
  validateMFAVerify,
  sanitizeInput,
  handleValidationErrors
};
