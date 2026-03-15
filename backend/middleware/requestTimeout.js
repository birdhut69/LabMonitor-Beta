'use strict';

/**
 * Request Timeout Middleware — prevents hanging requests from consuming resources.
 *
 * If a request handler does not send a response within the timeout, this
 * middleware sends a 503 and lets the request complete in the background.
 */

const logger = require('../utils/logger');

/**
 * @param {number} timeoutMs - Max time before a 503 is sent (default: 30000)
 */
function requestTimeout(timeoutMs = 30000) {
  return (req, res, next) => {
    // Skip for WebSocket upgrade requests and SSE (long-lived)
    if (req.headers.upgrade || req.headers.accept === 'text/event-stream') {
      return next();
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      logger.warn({
        method: req.method,
        path: req.originalUrl || req.url,
        ip: req.ip,
      }, `Request timed out after ${timeoutMs}ms`);

      if (!res.headersSent) {
        res.status(503).json({
          error: 'Service temporarily unavailable',
          message: 'Request timed out. Please try again.',
          retryAfter: 5,
        });
      }
    }, timeoutMs);

    // Clean up timer when response finishes
    const cleanup = () => clearTimeout(timer);
    res.on('finish', cleanup);
    res.on('close', cleanup);

    // Patch res.json and res.send to skip if already timed out
    const originalJson = res.json.bind(res);
    const originalSend = res.send.bind(res);
    res.json = function(body) {
      if (timedOut && res.headersSent) return res;
      return originalJson(body);
    };
    res.send = function(body) {
      if (timedOut && res.headersSent) return res;
      return originalSend(body);
    };

    next();
  };
}

module.exports = requestTimeout;
