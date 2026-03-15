/**
 * Production error sanitisation middleware.
 *
 * Intercepts all JSON responses with status >= 500 and strips any fields that
 * could leak internal details (stack traces, DB connection strings, file paths).
 *
 * Mount EARLY — before routes — so all res.json() calls go through the wrapper:
 *
 *   app.use(require('./utils/safeError').scrubErrorResponses);
 */

const isProd = () => process.env.NODE_ENV === 'production';

// Fields that may leak internal details in 5xx error payloads
const SENSITIVE_KEYS = new Set(['stack', 'details', 'message', 'trace']);

/**
 * Middleware: wraps res.json to strip sensitive fields from 5xx responses in production.
 */
function scrubErrorResponses(req, res, next) {
  if (!isProd()) return next(); // no-op in development

  const originalJson = res.json.bind(res);

  res.json = function (body) {
    if (res.statusCode >= 500 && body && typeof body === 'object') {
      const scrubbed = { ...body };
      for (const key of SENSITIVE_KEYS) {
        if (key in scrubbed) delete scrubbed[key];
      }
      // Ensure there is always a generic error field
      if (!scrubbed.error) scrubbed.error = 'Internal server error';
      scrubbed.success = false;
      // Attach request ID for support tracing
      if (req.id) scrubbed.requestId = req.id;
      return originalJson(scrubbed);
    }
    return originalJson(body);
  };

  next();
}

module.exports = { scrubErrorResponses };
