/**
 * Request ID Middleware
 * Adds unique request IDs for distributed tracing
 */

const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');

/**
 * Attach unique request ID to each request
 */
function requestId(req, res, next) {
  // Check if request ID already exists (from load balancer)
  req.id = req.get('X-Request-ID') || 
           req.get('X-Correlation-ID') || 
           uuidv4();
  
  // Add to response headers for client tracking
  res.setHeader('X-Request-ID', req.id);
  
  // Store in async local storage for logger context (if available)
  if (logger.setContext) {
    logger.setContext({ requestId: req.id });
  }
  
  next();
}

/**
 * Log request details with request ID
 */
function logRequest(req, res, next) {
  const startTime = Date.now();
  
  // Log incoming request
  logger.info({
    requestId: req.id,
    method: req.method,
    url: req.originalUrl || req.url,
    userAgent: req.get('user-agent'),
    ip: req.ip || req.connection.remoteAddress,
    userId: req.user?.id,
    deviceId: req.device?.deviceId
  }, 'Incoming request');
  
  // Override res.json to log response
  const originalJson = res.json.bind(res);
  res.json = function(data) {
    const duration = Date.now() - startTime;
    
    logger.info({
      requestId: req.id,
      method: req.method,
      url: req.originalUrl || req.url,
      statusCode: res.statusCode,
      duration,
      userId: req.user?.id,
      deviceId: req.device?.deviceId
    }, 'Request completed');
    
    return originalJson(data);
  };
  
  // Log errors
  res.on('finish', () => {
    if (res.statusCode >= 400) {
      const duration = Date.now() - startTime;
      
      logger.warn({
        requestId: req.id,
        method: req.method,
        url: req.originalUrl || req.url,
        statusCode: res.statusCode,
        duration,
        userId: req.user?.id
      }, 'Request completed with error');
    }
  });
  
  next();
}

/**
 * Attach correlation ID from upstream services
 */
function correlationId(req, res, next) {
  req.correlationId = req.get('X-Correlation-ID') || req.id;
  res.setHeader('X-Correlation-ID', req.correlationId);
  next();
}

module.exports = {
  requestId,
  logRequest,
  correlationId
};
