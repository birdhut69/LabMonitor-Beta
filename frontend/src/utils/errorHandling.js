/**
 * Error Handling Utilities
 * Consistent error handling and user notifications across the app
 */

/**
 * Extract meaningful error message from various error types
 * @param {Error|Object|string} error - Error object, response, or message
 * @returns {string} - Human-readable error message
 */
export const getErrorMessage = (error) => {
  if (!error) return 'An unknown error occurred';

  // String error
  if (typeof error === 'string') return error;

  // Fetch/Axios response error
  if (error.response) {
    const { data, status, statusText } = error.response;
    
    if (data?.error) {
      if (typeof data.error === 'string') return data.error;
      if (typeof data.error === 'object' && data.error.message) return data.error.message;
    }
    if (data?.message && typeof data.message === 'string') return data.message;
    if (status === 401) return 'Unauthorized. Please log in again.';
    if (status === 403) return 'Forbidden. You do not have permission.';
    if (status === 404) return 'Resource not found.';
    if (status === 500) return 'Server error. Please try again later.';
    if (status === 503) return 'Service unavailable. Please try again later.';
    
    return statusText || `Request failed with status ${status}`;
  }

  // Network error
  if (error.request) {
    return 'Network error. Please check your connection.';
  }

  // Standard Error object
  if (error.message) return error.message;

  // Fallback
  return 'An unexpected error occurred';
};

/**
 * Log error with context
 * @param {Error} error - Error object
 * @param {string} context - Context where error occurred
 * @param {Object} extra - Additional context data
 */
export const logError = (error, context = '', extra = {}) => {
  const timestamp = new Date().toISOString();
  const errorMessage = getErrorMessage(error);

  console.error(`[${timestamp}] Error in ${context}:`, {
    message: errorMessage,
    error: error instanceof Error ? error : null,
    stack: error?.stack,
    ...extra
  });

  // Send to external logging service if configured
  if (window.logErrorToService && typeof window.logErrorToService === 'function') {
    window.logErrorToService({
      timestamp,
      context,
      message: errorMessage,
      error: error instanceof Error ? error.toString() : error,
      extra
    });
  }
};

/**
 * Handle API fetch errors consistently
 * @param {Response} response - Fetch response object
 * @param {string} context - Context for logging
 * @returns {Promise<never>} - Throws formatted error
 */
export const handleFetchError = async (response, context = 'API call') => {
  if (!response.ok) {
    let errorMessage = `${context} failed`;
    
    try {
      const data = await response.json();
      errorMessage = data.error || data.message || errorMessage;
    } catch {
      // Response is not JSON
      errorMessage = response.statusText || errorMessage;
    }

    const error = new Error(errorMessage);
    error.status = response.status;
    error.statusText = response.statusText;
    
    throw error;
  }
  
  return response;
};

/**
 * Create error handler function with snackbar notification
 * @param {Function} setSnackbar - Snackbar state setter
 * @param {string} context - Error context
 * @returns {Function} - Error handler function
 */
export const createErrorHandler = (setSnackbar, context = '') => {
  return (error) => {
    const message = getErrorMessage(error);
    logError(error, context);
    
    if (setSnackbar) {
      setSnackbar({
        open: true,
        message,
        severity: 'error'
      });
    }
  };
};

/**
 * Retry wrapper for async operations
 * @param {Function} fn - Async function to retry
 * @param {number} maxRetries - Maximum retry attempts
 * @param {number} delay - Delay between retries (ms)
 * @returns {Promise} - Result of function
 */
export const retryOperation = async (fn, maxRetries = 3, delay = 1000) => {
  let lastError;
  
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      
      if (attempt < maxRetries) {
        console.warn(`Attempt ${attempt} failed, retrying in ${delay}ms...`);
        await new Promise(resolve => setTimeout(resolve, delay));
        delay *= 2; // Exponential backoff
      }
    }
  }
  
  throw lastError;
};

/**
 * Wrap async function with error handling
 * @param {Function} fn - Async function
 * @param {Object} errorHandler - Error handler options
 * @returns {Function} - Wrapped function
 */
export const withErrorHandling = (fn, { onError, context = '' } = {}) => {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      if (onError) {
        onError(error);
      } else {
        logError(error, context);
      }
      throw error;
    }
  };
};

/**
 * Safe JSON parse with error handling
 * @param {string} json - JSON string
 * @param {*} fallback - Fallback value if parse fails
 * @returns {*} - Parsed value or fallback
 */
export const safeJSONParse = (json, fallback = null) => {
  try {
    return JSON.parse(json);
  } catch (error) {
    logError(error, 'JSON parse');
    return fallback;
  }
};

/**
 * Error types for consistent error classification
 */
export const ErrorTypes = {
  NETWORK: 'NETWORK_ERROR',
  VALIDATION: 'VALIDATION_ERROR',
  AUTH: 'AUTH_ERROR',
  PERMISSION: 'PERMISSION_ERROR',
  NOT_FOUND: 'NOT_FOUND',
  SERVER: 'SERVER_ERROR',
  TIMEOUT: 'TIMEOUT_ERROR',
  UNKNOWN: 'UNKNOWN_ERROR'
};

/**
 * Classify error type
 * @param {Error} error - Error object
 * @returns {string} - Error type from ErrorTypes
 */
export const classifyError = (error) => {
  if (!error) return ErrorTypes.UNKNOWN;

  const status = error.status || error.response?.status;
  
  if (error.message?.includes('network') || error.code === 'ECONNREFUSED') {
    return ErrorTypes.NETWORK;
  }
  if (status === 401) return ErrorTypes.AUTH;
  if (status === 403) return ErrorTypes.PERMISSION;
  if (status === 404) return ErrorTypes.NOT_FOUND;
  if (status === 400) return ErrorTypes.VALIDATION;
  if (status >= 500) return ErrorTypes.SERVER;
  if (error.code === 'ECONNABORTED' || error.message?.includes('timeout')) {
    return ErrorTypes.TIMEOUT;
  }
  
  return ErrorTypes.UNKNOWN;
};

export default {
  getErrorMessage,
  logError,
  handleFetchError,
  createErrorHandler,
  retryOperation,
  withErrorHandling,
  safeJSONParse,
  ErrorTypes,
  classifyError
};
