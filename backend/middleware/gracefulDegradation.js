'use strict';

/**
 * Graceful Degradation Middleware — returns cached/stale data when services are down.
 *
 * When MongoDB is temporarily disconnected, this middleware intercepts read
 * requests and returns the last known good response instead of a 500 error.
 * Write requests are queued briefly or rejected gracefully.
 */

const mongoose = require('mongoose');
const logger = require('../utils/logger');

// In-memory response cache for degradation mode
const responseCache = new Map();
const CACHE_MAX_SIZE = 100;
const CACHE_MAX_AGE_MS = 300000; // 5 minutes max staleness

/**
 * Cache a successful response for potential degraded-mode serving.
 * Call this from route handlers that should be resilient.
 */
function cacheResponse(key, data) {
  if (responseCache.size >= CACHE_MAX_SIZE) {
    // Evict oldest entry
    const oldest = responseCache.keys().next().value;
    responseCache.delete(oldest);
  }
  responseCache.set(key, { data, ts: Date.now() });
}

/**
 * Get cached response if available and not too stale.
 */
function getCachedResponse(key) {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_MAX_AGE_MS) {
    responseCache.delete(key);
    return null;
  }
  return entry.data;
}

/**
 * Middleware that serves cached data when DB is disconnected.
 * Only applies to GET requests on specified paths.
 */
function gracefulDegradation(degradablePaths = ['/api/devices', '/api/labs', '/api/health']) {
  return (req, res, next) => {
    // Only degrade GET requests
    if (req.method !== 'GET') return next();

    // Check if path should be degraded
    const shouldDegrade = degradablePaths.some(p => req.path.startsWith(p));
    if (!shouldDegrade) return next();

    // If DB is connected, proceed normally but cache the response
    if (mongoose.connection.readyState === 1) {
      // Monkey-patch res.json to cache the response
      const originalJson = res.json.bind(res);
      res.json = function(body) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          cacheResponse(req.path, body);
        }
        return originalJson(body);
      };
      return next();
    }

    // DB is disconnected — try to serve cached data
    const cached = getCachedResponse(req.path);
    if (cached) {
      logger.warn({ path: req.path }, 'Serving cached response (DB disconnected)');
      return res.status(200).json({
        ...cached,
        _degraded: true,
        _cachedAt: new Date(responseCache.get(req.path)?.ts).toISOString(),
        _message: 'Data may be stale — database temporarily unavailable',
      });
    }

    // No cached data available — return graceful error
    return res.status(503).json({
      error: 'Service temporarily unavailable',
      message: 'Database is reconnecting. Please try again in a few seconds.',
      retryAfter: 5,
    });
  };
}

module.exports = { gracefulDegradation, cacheResponse, getCachedResponse };
