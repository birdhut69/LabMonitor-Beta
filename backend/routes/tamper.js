/**
 * Device Tamper Detection & Security Alerts
 * Handles agent integrity failures and broadcasts critical alerts
 */

const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Device = require('../models/Device');
const DeviceToken = require('../models/DeviceToken');
const AuditLog = require('../models/AuditLog');
const { successResponse, errorResponse, asyncHandler, ErrorCodes } = require('../utils/apiResponse');
const logger = require('../utils/logger');
const { protect, requireRole } = require('../middleware/auth');

// Store reference to WebSocket server for broadcasting
let wssBroadcast = null;

/**
 * Set WebSocket server reference for admin broadcasts
 */
const setWebSocketServer = (wss) => {
  wssBroadcast = wss;
};

/**
 * Broadcast critical alert to all connected admin clients
 */
const broadcastCriticalAlert = (alert) => {
  if (!wssBroadcast) {
    logger.warn('No WebSocket server available for alert broadcast');
    return 0;
  }
  
  let sentCount = 0;
  const message = JSON.stringify({
    type: 'CRITICAL_ALERT',
    alert: {
      ...alert,
      severity: 'CRITICAL',
      timestamp: new Date().toISOString(),
    },
  });
  
  // Broadcast to all connected clients
  if (wssBroadcast.clients) {
    wssBroadcast.clients.forEach((client) => {
      if (client.readyState === 1) { // WebSocket.OPEN
        try {
          client.send(message);
          sentCount++;
        } catch (e) {
          // Ignore send errors
        }
      }
    });
  }
  
  logger.info(`Critical alert broadcast to ${sentCount} admin clients`, { alertType: alert.type });
  return sentCount;
};

/**
 * Validate device token from request
 */
const validateDeviceToken = async (req) => {
  const token = req.headers['x-device-token'] || req.body.deviceToken;
  if (!token) return null;
  
  const tokenDoc = await DeviceToken.findOne({
    token,
    revoked: { $ne: true },
    isEnrollmentToken: { $ne: true },
  });
  
  if (!tokenDoc || !tokenDoc.deviceId) return null;
  if (tokenDoc.expiresAt && new Date() > tokenDoc.expiresAt) return null;
  
  const device = await Device.findById(tokenDoc.deviceId);
  return device;
};

// ============================================================================
// TAMPER DETECTION ENDPOINT
// ============================================================================

/**
 * POST /api/devices/:id/tamper
 * Report tamper/integrity failure from agent
 * 
 * Body: {
 *   type: 'signature_mismatch' | 'file_modified' | 'process_injection' | 'memory_corruption' | 'config_tampered',
 *   details: { ... },
 *   severity: 'warning' | 'critical',
 *   agentVersion: string,
 *   timestamp: ISO date
 * }
 */
router.post('/:id/tamper', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { type, details, severity = 'critical', agentVersion, timestamp } = req.body;
  
  // Validate device ID
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return errorResponse(res, ErrorCodes.INVALID_INPUT, 'Invalid device ID', 400);
  }
  
  // Validate required fields
  if (!type) {
    return errorResponse(res, ErrorCodes.MISSING_REQUIRED_FIELD, 'Tamper type is required', 400);
  }
  
  // Validate device token
  const device = await validateDeviceToken(req);
  
  // Also allow if device ID matches and device exists
  const targetDevice = await Device.findById(id);
  if (!targetDevice) {
    return errorResponse(res, ErrorCodes.DEVICE_NOT_FOUND, 'Device not found', 404);
  }
  
  // Verify device token matches target device (if token provided)
  if (device && device._id.toString() !== id) {
    logger.warn('Tamper report device mismatch', { 
      tokenDeviceId: device._id, 
      targetDeviceId: id,
      ip: req.ip 
    });
    // Still allow report but log the mismatch
  }
  
  // Create detailed audit log entry
  const auditEntry = {
    event: `security.tamper_${type}`,
    actor: {
      type: 'device',
      id: targetDevice._id.toString(),
      deviceId: targetDevice._id.toString(),
      ipAddress: req.ip,
      userAgent: req.get('User-Agent'),
    },
    target: {
      type: 'device',
      id: targetDevice._id.toString(),
      name: targetDevice.name,
      details: {
        lab: targetDevice.lab,
        role: targetDevice.role,
      },
    },
    action: {
      method: 'POST',
      endpoint: `/api/devices/${id}/tamper`,
      status: 'tamper_detected',
    },
    metadata: {
      tamperType: type,
      severity,
      details: details || {},
      agentVersion,
      reportedAt: timestamp || new Date().toISOString(),
      deviceInfo: {
        ip: targetDevice.ip,
        isOnline: targetDevice.isOnline,
        lastSeen: targetDevice.lastSeen,
        examMode: targetDevice.examMode,
      },
    },
  };
  
  await AuditLog.log(auditEntry);
  
  // Log critical security event
  logger.error('TAMPER DETECTED', {
    deviceId: targetDevice._id,
    deviceName: targetDevice.name,
    tamperType: type,
    severity,
    details,
    ip: req.ip,
  });
  
  // Update device status to reflect security concern
  targetDevice.securityStatus = 'compromised';
  targetDevice.lastSecurityEvent = new Date();
  targetDevice.lastSecurityEventType = type;
  await targetDevice.save();
  
  // Broadcast critical alert to all admin dashboards
  const alertNotified = broadcastCriticalAlert({
    type: 'TAMPER_DETECTED',
    deviceId: targetDevice._id.toString(),
    deviceName: targetDevice.name,
    lab: targetDevice.lab,
    tamperType: type,
    severity,
    details: {
      ...details,
      ip: targetDevice.ip,
      agentVersion,
    },
    message: `Security Alert: Tamper detected on device "${targetDevice.name}" (${type})`,
    actionRequired: severity === 'critical',
    recommendations: [
      'Investigate the device immediately',
      'Check physical security',
      'Review audit logs for suspicious activity',
      'Consider re-imaging the device',
    ],
  });
  
  return successResponse(res, {
    acknowledged: true,
    alertsSent: alertNotified,
    deviceStatus: 'flagged',
    recommendedAction: severity === 'critical' ? 'immediate_investigation' : 'review',
  }, 'Tamper report received and logged');
}));

/**
 * POST /api/devices/:id/integrity-check
 * Agent reports successful integrity check (heartbeat-style)
 */
router.post('/:id/integrity-check', asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { checksum, version, timestamp } = req.body;
  
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return errorResponse(res, ErrorCodes.INVALID_INPUT, 'Invalid device ID', 400);
  }
  
  const device = await Device.findById(id);
  if (!device) {
    return errorResponse(res, ErrorCodes.DEVICE_NOT_FOUND, 'Device not found', 404);
  }
  
  // Update device integrity status
  device.lastIntegrityCheck = new Date();
  device.integrityChecksum = checksum;
  device.agentVersion = version || device.agentVersion;
  
  // Clear security flag if device was previously compromised and passes check
  if (device.securityStatus === 'compromised') {
    device.securityStatus = 'verified';
    logger.info('Device passed integrity check after compromise flag', { deviceId: id });
  }
  
  await device.save();
  
  return successResponse(res, {
    verified: true,
    nextCheckIn: 3600, // seconds until next expected check
  });
}));

/**
 * GET /api/security/alerts
 * Get recent security alerts (Admin only)
 */
router.get('/alerts', protect, requireRole('admin', 'superadmin'), asyncHandler(async (req, res) => {
  const { limit = 50, severity, startDate, endDate } = req.query;
  
  const query = {
    event: { $regex: /^security\./ },
  };
  
  if (severity) {
    query['metadata.severity'] = severity;
  }
  
  if (startDate || endDate) {
    query.timestamp = {};
    if (startDate) query.timestamp.$gte = new Date(startDate);
    if (endDate) query.timestamp.$lte = new Date(endDate);
  }
  
  const alerts = await AuditLog.find(query)
    .sort({ timestamp: -1 })
    .limit(parseInt(limit))
    .lean();
  
  return successResponse(res, {
    alerts: alerts.map(a => ({
      id: a._id,
      event: a.event,
      deviceId: a.actor?.deviceId,
      deviceName: a.target?.name,
      severity: a.metadata?.severity || 'unknown',
      tamperType: a.metadata?.tamperType,
      details: a.metadata?.details,
      timestamp: a.timestamp,
    })),
    total: alerts.length,
  });
}));

/**
 * GET /api/security/compromised-devices
 * Get list of devices with security concerns
 */
router.get('/compromised-devices', protect, requireRole('admin', 'superadmin'), asyncHandler(async (req, res) => {
  const devices = await Device.find({
    securityStatus: 'compromised',
  }).select('name ip lab lastSecurityEvent lastSecurityEventType lastSeen isOnline').lean();
  
  return successResponse(res, {
    devices,
    count: devices.length,
  });
}));

/**
 * POST /api/devices/:id/clear-security-flag
 * Clear security flag after investigation (Admin only)
 */
router.post('/:id/clear-security-flag', protect, requireRole('admin', 'superadmin'), asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { notes } = req.body;
  
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return errorResponse(res, ErrorCodes.INVALID_INPUT, 'Invalid device ID', 400);
  }
  
  const device = await Device.findById(id);
  if (!device) {
    return errorResponse(res, ErrorCodes.DEVICE_NOT_FOUND, 'Device not found', 404);
  }
  
  const previousStatus = device.securityStatus;
  device.securityStatus = 'cleared';
  device.securityClearedAt = new Date();
  device.securityClearedNotes = notes;
  await device.save();
  
  // Audit log
  await AuditLog.log({
    event: 'security.flag_cleared',
    actor: {
      type: 'user',
      id: req.user?._id?.toString() || 'admin',
      username: req.user?.username || 'admin',
      ipAddress: req.ip,
    },
    target: {
      type: 'device',
      id: device._id.toString(),
      name: device.name,
    },
    metadata: {
      previousStatus,
      notes,
    },
  });
  
  return successResponse(res, {
    deviceId: device._id,
    securityStatus: device.securityStatus,
  }, 'Security flag cleared');
}));

module.exports = router;
module.exports.setWebSocketServer = setWebSocketServer;
module.exports.broadcastCriticalAlert = broadcastCriticalAlert;
