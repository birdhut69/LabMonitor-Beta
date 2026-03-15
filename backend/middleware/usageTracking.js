const UsageMetric = require('../models/UsageMetric');
const logger = require('../utils/logger');
const { v4: uuidv4 } = require('uuid');

/**
 * Usage Tracking Middleware
 * Automatically tracks API calls and user actions
 */

// Map routes to event types
function routeToEventType(method, path) {
  // Remove /api prefix if present
  const cleanPath = path.replace(/^\/api/, '');

  // Authentication
  if (cleanPath.includes('/login')) return 'login';
  if (cleanPath.includes('/logout')) return 'logout';
  if (cleanPath.includes('/mfa/enable')) return 'mfa_enabled';
  if (cleanPath.includes('/mfa/disable')) return 'mfa_disabled';

  // Devices
  if (cleanPath.match(/^\/devices\/[^/]+$/) && method === 'GET') return 'device_view';
  if (cleanPath.match(/^\/devices\/[^/]+\/action/) || cleanPath.includes('/command')) return 'device_action';
  if (cleanPath.includes('/devices') && method === 'POST') return 'device_created';
  if (cleanPath.match(/^\/devices\/[^/]+$/) && method === 'PUT') return 'device_updated';
  if (cleanPath.match(/^\/devices\/[^/]+$/) && method === 'DELETE') return 'device_deleted';

  // Screen Viewing
  if (cleanPath.includes('/screen-viewing/start')) return 'screen_view_start';
  if (cleanPath.includes('/screen-viewing/stop')) return 'screen_view_stop';

  // Exam Mode
  if (cleanPath.includes('/exam/start')) return 'exam_mode_start';
  if (cleanPath.includes('/exam/stop')) return 'exam_mode_stop';

  // Commands
  if (cleanPath.includes('/commands')) return 'command_send';

  // Screenshots
  if (cleanPath.includes('/screenshots') && method === 'POST') return 'screenshot_capture';
  if (cleanPath.includes('/screenshots') && method === 'GET') return 'screenshot_view';
  if (cleanPath.includes('/screenshots') && method === 'DELETE') return 'screenshot_delete';

  // Admin Operations
  if (cleanPath.includes('/labs') && method === 'POST') return 'lab_created';
  if (cleanPath.match(/^\/labs\/[^/]+$/) && method === 'PUT') return 'lab_updated';
  if (cleanPath.match(/^\/labs\/[^/]+$/) && method === 'DELETE') return 'lab_deleted';
  if (cleanPath.includes('/users') && method === 'POST') return 'user_created';
  if (cleanPath.match(/^\/users\/[^/]+$/) && method === 'PUT') return 'user_updated';
  if (cleanPath.match(/^\/users\/[^/]+$/) && method === 'DELETE') return 'user_deleted';

  // Settings
  if (cleanPath.includes('/settings')) return 'settings_update';

  // Default
  return 'api_call';
}

// Map event types to categories
function getEventCategory(eventType) {
  const categoryMap = {
    login: 'authentication',
    logout: 'authentication',
    login_failed: 'authentication',
    mfa_enabled: 'authentication',
    mfa_disabled: 'authentication',
    device_view: 'device',
    device_action: 'device',
    device_created: 'device',
    device_updated: 'device',
    device_deleted: 'device',
    broadcast_start: 'broadcast',
    broadcast_stop: 'broadcast',
    broadcast_error: 'broadcast',
    broadcast_join: 'broadcast',
    broadcast_leave: 'broadcast',
    screen_view_start: 'screen_view',
    screen_view_stop: 'screen_view',
    screen_view_error: 'screen_view',
    exam_mode_start: 'exam',
    exam_mode_stop: 'exam',
    exam_mode_error: 'exam',
    command_send: 'command',
    command_execute: 'command',
    command_error: 'command',
    screenshot_capture: 'admin',
    screenshot_view: 'admin',
    screenshot_delete: 'admin',
    lab_created: 'admin',
    lab_updated: 'admin',
    lab_deleted: 'admin',
    user_created: 'admin',
    user_updated: 'admin',
    user_deleted: 'admin',
    settings_update: 'settings',
    api_call: 'settings',
    error: 'error'
  };
  return categoryMap[eventType] || 'settings';
}

// Extract resource info from request
function extractResourceInfo(path, params, body) {
  const cleanPath = path.replace(/^\/api/, '');
  let resourceType = null;
  let resourceId = null;

  if (cleanPath.includes('/devices')) {
    resourceType = 'device';
    resourceId = params.id || params.deviceId || body.deviceId;
  } else if (cleanPath.includes('/broadcast')) {
    resourceType = 'broadcast';
    resourceId = params.id || params.broadcastId || body.broadcastId;
  } else if (cleanPath.includes('/labs')) {
    resourceType = 'lab';
    resourceId = params.id || params.labId || body.labId;
  } else if (cleanPath.includes('/users')) {
    resourceType = 'user';
    resourceId = params.id || params.userId || body.userId;
  } else if (cleanPath.includes('/commands')) {
    resourceType = 'command';
    resourceId = body.commandId || body._id;
  } else if (cleanPath.includes('/screenshots')) {
    resourceType = 'screenshot';
    resourceId = params.id || body.screenshotId;
  } else if (cleanPath.includes('/exam')) {
    resourceType = 'exam';
    resourceId = params.id || body.examId;
  } else if (cleanPath.includes('/settings')) {
    resourceType = 'settings';
  }

  return { resourceType, resourceId };
}

/**
 * Main tracking middleware
 */
async function trackUsage(req, res, next) {
  // Skip tracking for health checks and analytics endpoints to avoid recursion
  if (req.path.includes('/health') || req.path.includes('/ready') || req.path.includes('/analytics')) {
    return next();
  }

  // Only track authenticated requests
  if (!req.user || !req.user._id) {
    return next();
  }

  const startTime = Date.now();

  // Generate or reuse session ID
  if (!req.session) req.session = {};
  if (!req.session.usageSessionId) {
    req.session.usageSessionId = uuidv4();
  }

  // Override res.json and res.send to capture response
  const originalJson = res.json.bind(res);
  const originalSend = res.send.bind(res);

  let responseData = null;
  let responseIntercepted = false;

  async function trackResponse(data) {
    if (responseIntercepted) return;
    responseIntercepted = true;

    try {
      const responseTime = Date.now() - startTime;
      const eventType = routeToEventType(req.method, req.path);
      const eventCategory = getEventCategory(eventType);
      const { resourceType, resourceId } = extractResourceInfo(req.path, req.params, req.body);

      // Determine success based on status code
      const success = res.statusCode >= 200 && res.statusCode < 400;

      // Extract IP address
      const ipAddress = 
        req.headers['x-forwarded-for']?.split(',')[0] ||
        req.headers['x-real-ip'] ||
        req.connection.remoteAddress ||
        req.socket.remoteAddress;

      // Build metadata
      const metadata = {
        method: req.method,
        path: req.path,
        statusCode: res.statusCode,
        responseTime
      };

      // Add request-specific metadata
      if (req.body && Object.keys(req.body).length > 0) {
        // Don't log sensitive data like passwords
        const sanitizedBody = { ...req.body };
        delete sanitizedBody.password;
        delete sanitizedBody.token;
        metadata.requestBody = sanitizedBody;
      }

      // Create usage metric
      await UsageMetric.create({
        userId: req.user._id,
        username: req.user.username || req.user.email || 'unknown',
        eventType,
        eventCategory,
        resourceType,
        resourceId: resourceId?.toString(),
        sessionId: req.session.usageSessionId,
        metadata,
        success,
        ipAddress,
        userAgent: req.headers['user-agent'],
        timestamp: new Date()
      });
    } catch (error) {
      // Don't let tracking errors break the application
      logger.error('Usage tracking error:', error);
    }
  }

  res.json = function(data) {
    responseData = data;
    trackResponse(data).catch(err => logger.error('Async tracking error:', err));
    return originalJson(data);
  };

  res.send = function(data) {
    responseData = data;
    trackResponse(data).catch(err => logger.error('Async tracking error:', err));
    return originalSend(data);
  };

  next();
}

module.exports = trackUsage;
