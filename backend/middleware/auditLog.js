/**
 * Audit Logging Middleware
 * Automatically logs all significant actions
 */

const AuditLog = require('../models/AuditLog');
const logger = require('../utils/logger');

/**
 * Extract actor information from request
 */
function extractActor(req) {
  const actor = {
    ipAddress: req.ip || req.connection.remoteAddress,
    userAgent: req.get('user-agent')
  };
  
  // Check for authenticated user
  if (req.user) {
    actor.type = 'user';
    actor.id = req.user.id || req.user._id?.toString();
    actor.username = req.user.username;
    actor.email = req.user.email;
    actor.role = req.user.role;
  }
  // Check for device authentication
  else if (req.device) {
    actor.type = 'device';
    actor.id = req.device._id?.toString();
    actor.deviceId = req.device.deviceId;
  }
  // System action
  else {
    actor.type = 'system';
    actor.id = 'system';
  }
  
  return actor;
}

/**
 * Create audit log entry
 */
async function createAuditLog(event, req, additionalData = {}) {
  try {
    const auditData = {
      event,
      actor: extractActor(req),
      action: {
        method: req.method,
        endpoint: req.originalUrl || req.url,
        status: additionalData.status || 'success',
        statusCode: additionalData.statusCode
      },
      metadata: {
        requestId: req.id, // From request ID middleware
        sessionId: req.sessionID,
        organizationId: req.user?.organizationId || req.device?.organizationId,
        ...additionalData.metadata
      },
      timestamp: new Date()
    };
    
    // Add target if provided
    if (additionalData.target) {
      auditData.target = additionalData.target;
    }
    
    // Add error message if failure
    if (additionalData.error) {
      auditData.action.errorMessage = additionalData.error.message || additionalData.error;
    }
    
    await AuditLog.log(auditData);
  } catch (error) {
    logger.error({ error, event }, 'Failed to create audit log');
  }
}

/**
 * Middleware to audit authentication events
 */
function auditAuth(event) {
  return async (req, res, next) => {
    const originalJson = res.json.bind(res);
    
    res.json = function(data) {
      const statusCode = res.statusCode;
      
      // Only audit after response is sent
      setImmediate(async () => {
        await createAuditLog(event, req, {
          status: statusCode >= 400 ? 'failure' : 'success',
          statusCode,
          target: {
            type: 'user',
            id: req.user?.id || req.body?.username || req.body?.email,
            details: {
              username: req.body?.username,
              email: req.body?.email
            }
          }
        });
      });
      
      return originalJson(data);
    };
    
    next();
  };
}

/**
 * Middleware to audit user management actions
 */
function auditUserAction(event) {
  return async (req, res, next) => {
    const originalJson = res.json.bind(res);
    
    res.json = function(data) {
      const statusCode = res.statusCode;
      
      setImmediate(async () => {
        await createAuditLog(event, req, {
          status: statusCode >= 400 ? 'failure' : 'success',
          statusCode,
          target: {
            type: 'user',
            id: req.params.userId || req.params.id || data.user?._id,
            name: data.user?.username || req.body?.username,
            details: req.body
          },
          metadata: {
            changes: req.body,
            reason: req.body?.reason
          }
        });
      });
      
      return originalJson(data);
    };
    
    next();
  };
}

/**
 * Middleware to audit device actions
 */
function auditDeviceAction(event) {
  return async (req, res, next) => {
    const originalJson = res.json.bind(res);
    
    res.json = function(data) {
      const statusCode = res.statusCode;
      
      setImmediate(async () => {
        await createAuditLog(event, req, {
          status: statusCode >= 400 ? 'failure' : 'success',
          statusCode,
          target: {
            type: 'device',
            id: req.params.deviceId || req.device?._id || data.device?._id,
            name: data.device?.hostname || req.body?.hostname,
            details: {
              deviceId: data.device?.deviceId || req.params.deviceId
            }
          }
        });
      });
      
      return originalJson(data);
    };
    
    next();
  };
}

/**
 * Middleware to audit command execution
 */
function auditCommand(event = 'command.sent') {
  return async (req, res, next) => {
    const originalJson = res.json.bind(res);
    
    res.json = function(data) {
      const statusCode = res.statusCode;
      
      setImmediate(async () => {
        await createAuditLog(event, req, {
          status: statusCode >= 400 ? 'failure' : 'success',
          statusCode,
          target: {
            type: 'command',
            id: data.command?._id || data.commandId,
            details: {
              commandType: req.body?.commandType || req.body?.type,
              targetDevices: req.body?.deviceIds || req.body?.devices,
              payload: req.body?.payload
            }
          }
        });
      });
      
      return originalJson(data);
    };
    
    next();
  };
}

/**
 * Middleware to audit exam mode actions
 */
function auditExam(event) {
  return async (req, res, next) => {
    const originalJson = res.json.bind(res);
    
    res.json = function(data) {
      const statusCode = res.statusCode;
      
      setImmediate(async () => {
        await createAuditLog(event, req, {
          status: statusCode >= 400 ? 'failure' : 'success',
          statusCode,
          target: {
            type: 'exam',
            id: req.params.examId || data.exam?._id,
            details: {
              deviceIds: req.body?.deviceIds,
              duration: req.body?.duration,
              settings: req.body?.settings
            }
          }
        });
      });
      
      return originalJson(data);
    };
    
    next();
  };
}

/**
 * Middleware to audit data export/sensitive access
 */
function auditDataAccess(resourceType) {
  return async (req, res, next) => {
    await createAuditLog('data.view_sensitive', req, {
      status: 'success',
      target: {
        type: resourceType,
        id: req.params.id || req.query.id,
        details: {
          query: req.query,
          export: req.query.export === 'true'
        }
      }
    });
    
    next();
  };
}

/**
 * Middleware to audit security events
 * Returns an express middleware function so callers can use it like other audit helpers.
 */
function auditSecurityEvent(event, defaultStatusCode = 401) {
  return (req, res, next) => {
    // Defer logging until response is sent
    setImmediate(async () => {
      try {
        await createAuditLog(event, req, {
          status: 'failure',
          statusCode: res.statusCode >= 400 ? res.statusCode : defaultStatusCode,
          metadata: {
            reason: null,
            tags: ['security']
          }
        });
      } catch (e) {
        // swallow errors to avoid breaking request flow
      }
    });

    next();
  };
}

/**
 * Log audit event manually (for use in controllers/services)
 */
async function logAudit(event, data) {
  try {
    await AuditLog.log({
      event,
      timestamp: new Date(),
      ...data
    });
  } catch (error) {
    logger.error({ error, event }, 'Failed to log audit event');
  }
}

module.exports = {
  createAuditLog,
  auditAuth,
  auditUserAction,
  auditDeviceAction,
  auditCommand,
  auditExam,
  auditDataAccess,
  auditSecurityEvent,
  logAudit
};
