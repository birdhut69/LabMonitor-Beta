/**
 * Enterprise Device Enrollment API
 * Implements secure enrollment with time-limited tokens
 */

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const mongoose = require('mongoose');
const Device = require('../models/Device');
const DeviceToken = require('../models/DeviceToken');
const AuditLog = require('../models/AuditLog');
const Organization = require('../models/Organization');
const { authenticate, requireRole } = require('../middleware/auth');
const { successResponse, errorResponse, asyncHandler, ErrorCodes } = require('../utils/apiResponse');
const logger = require('../utils/logger');

/**
 * Enrollment Token Model (stored in DeviceToken with special flags)
 * One-time tokens for device enrollment
 */

// ============================================================================
// ADMIN ENDPOINTS - Token Generation
// ============================================================================

/**
 * POST /api/enroll/token
 * Generate a time-limited enrollment token (Admin only)
 */
router.post('/token', authenticate, requireRole(['admin', 'superadmin']), asyncHandler(async (req, res) => {
  const { expiresInMinutes = 60, lab, role = 'device', maxUses = 1, notes } = req.body;
  
  // Validate expiry (max 24 hours)
  const expiryMinutes = Math.min(Math.max(parseInt(expiresInMinutes) || 60, 5), 1440);
  
  // Generate secure enrollment token
  const enrollmentToken = crypto.randomBytes(32).toString('hex');
  
  // Create enrollment token record
  const tokenDoc = new DeviceToken({
    token: `enroll_${enrollmentToken}`,
    deviceId: null, // Not yet assigned to a device
    role: role || 'device',
    lab: lab || null,
    expiresAt: new Date(Date.now() + expiryMinutes * 60 * 1000),
    maxUses: maxUses,
    usedCount: 0,
    isEnrollmentToken: true,
    notes: notes || null,
    createdBy: req.user._id,
    organizationId: req.user.organizationId || null,
  });
  
  await tokenDoc.save();
  
  // Audit log
  await AuditLog.log({
    event: 'enrollment.token_created',
    actor: {
      type: 'user',
      id: req.user._id.toString(),
      username: req.user.username,
      email: req.user.email,
      role: req.user.role,
      ipAddress: req.ip,
    },
    target: {
      type: 'enrollment_token',
      id: tokenDoc._id.toString(),
    },
    metadata: {
      expiresInMinutes: expiryMinutes,
      maxUses,
      lab,
      role,
    },
  });
  
  logger.info('Enrollment token created', {
    tokenId: tokenDoc._id,
    createdBy: req.user.username,
    expiresAt: tokenDoc.expiresAt,
  });
  
  return successResponse(res, {
    enrollmentToken: tokenDoc.token,
    expiresAt: tokenDoc.expiresAt,
    maxUses: maxUses,
    lab: lab,
    role: role,
  }, 'Enrollment token created successfully', 201);
}));

/**
 * GET /api/enroll/tokens
 * List active enrollment tokens (Admin only)
 */
router.get('/tokens', authenticate, requireRole(['admin', 'superadmin']), asyncHandler(async (req, res) => {
  const query = {
    isEnrollmentToken: true,
    revoked: { $ne: true },
    expiresAt: { $gt: new Date() },
  };
  
  // Scope to organization if present
  if (req.user.organizationId) {
    query.organizationId = req.user.organizationId;
  }
  
  const tokens = await DeviceToken.find(query)
    .select('-token') // Don't expose full token in list
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  
  return successResponse(res, {
    tokens: tokens.map(t => ({
      id: t._id,
      tokenPrefix: t.token?.substring(0, 12) + '...',
      expiresAt: t.expiresAt,
      maxUses: t.maxUses || 1,
      usedCount: t.usedCount || 0,
      lab: t.lab,
      role: t.role,
      notes: t.notes,
      createdAt: t.createdAt,
    })),
  });
}));

/**
 * DELETE /api/enroll/token/:id
 * Revoke an enrollment token (Admin only)
 */
router.delete('/token/:id', authenticate, requireRole(['admin', 'superadmin']), asyncHandler(async (req, res) => {
  const { id } = req.params;
  
  if (!mongoose.Types.ObjectId.isValid(id)) {
    return errorResponse(res, ErrorCodes.INVALID_INPUT, 'Invalid token ID', 400);
  }
  
  const query = { _id: id, isEnrollmentToken: true };
  if (req.user.organizationId) {
    query.organizationId = req.user.organizationId;
  }
  
  const token = await DeviceToken.findOne(query);
  if (!token) {
    return errorResponse(res, ErrorCodes.NOT_FOUND, 'Enrollment token not found', 404);
  }
  
  token.revoked = true;
  token.revokedAt = new Date();
  token.revokedBy = req.user._id;
  await token.save();
  
  // Audit log
  await AuditLog.log({
    event: 'enrollment.token_revoked',
    actor: {
      type: 'user',
      id: req.user._id.toString(),
      username: req.user.username,
      ipAddress: req.ip,
    },
    target: {
      type: 'enrollment_token',
      id: token._id.toString(),
    },
  });
  
  return successResponse(res, null, 'Enrollment token revoked successfully');
}));

// ============================================================================
// DEVICE ENDPOINTS - Enrollment
// ============================================================================

/**
 * POST /api/enroll
 * Enroll a new device using an enrollment token
 * Body: { enrollmentToken, name, ip?, osInfo?, agentVersion? }
 */
router.post('/', asyncHandler(async (req, res) => {
  const { enrollmentToken, name, ip, osInfo, agentVersion, publicKey } = req.body;
  
  // Validate required fields
  if (!enrollmentToken) {
    return errorResponse(res, ErrorCodes.MISSING_REQUIRED_FIELD, 'Enrollment token is required', 400);
  }
  if (!name) {
    return errorResponse(res, ErrorCodes.MISSING_REQUIRED_FIELD, 'Device name is required', 400);
  }
  
  // Find and validate enrollment token
  const tokenDoc = await DeviceToken.findOne({
    token: enrollmentToken,
    revoked: { $ne: true },
  });
  
  if (!tokenDoc) {
    logger.warn('Enrollment attempt with invalid token', { enrollmentToken: enrollmentToken.substring(0, 12), ip: req.ip });
    return errorResponse(res, ErrorCodes.ENROLLMENT_TOKEN_INVALID, 'Invalid enrollment token', 401);
  }
  
  // Check if token is expired
  if (tokenDoc.expiresAt && new Date() > tokenDoc.expiresAt) {
    logger.warn('Enrollment attempt with expired token', { tokenId: tokenDoc._id, ip: req.ip });
    return errorResponse(res, ErrorCodes.ENROLLMENT_TOKEN_EXPIRED, 'Enrollment token has expired', 401);
  }
  
  // Check if token has remaining uses
  const maxUses = tokenDoc.maxUses || 1;
  const usedCount = tokenDoc.usedCount || 0;
  if (usedCount >= maxUses) {
    return errorResponse(res, ErrorCodes.ENROLLMENT_TOKEN_INVALID, 'Enrollment token has been fully used', 401);
  }
  
  // Check if device already exists (by name/hostname)
  let device = await Device.findOne({ name });
  
  if (device) {
    // Device exists - update and re-issue token if allowed
    logger.info('Re-enrolling existing device', { deviceId: device._id, name });
    
    device.ip = ip || device.ip;
    device.lastSeen = new Date();
    device.isOnline = true;
    if (publicKey) device.publicKey = publicKey;
    if (osInfo) device.osInfo = osInfo;
    if (agentVersion) device.agentVersion = agentVersion;
    if (tokenDoc.organizationId) device.organizationId = tokenDoc.organizationId;
    
    await device.save();
  } else {
    // Create new device
    device = new Device({
      name,
      ip: ip || '0.0.0.0',
      role: tokenDoc.role || 'device',
      lab: tokenDoc.lab || null,
      organizationId: tokenDoc.organizationId || null,
      isOnline: true,
      lastSeen: new Date(),
      firstSeen: new Date(),
      publicKey: publicKey || null,
      osInfo: osInfo || null,
      agentVersion: agentVersion || null,
    });
    
    await device.save();
    logger.info('New device enrolled', { deviceId: device._id, name, lab: tokenDoc.lab });
  }
  
  // Generate permanent device token
  const permanentToken = crypto.randomBytes(48).toString('hex');
  const deviceTokenDoc = new DeviceToken({
    deviceId: device._id,
    token: permanentToken,
    expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000), // 1 year
    isEnrollmentToken: false,
    organizationId: tokenDoc.organizationId || null,
  });
  
  await deviceTokenDoc.save();
  
  // Update enrollment token usage
  tokenDoc.usedCount = (tokenDoc.usedCount || 0) + 1;
  tokenDoc.lastUsedAt = new Date();
  tokenDoc.lastUsedBy = device._id;
  
  // Revoke single-use tokens after use
  if (tokenDoc.usedCount >= maxUses) {
    tokenDoc.revoked = true;
    tokenDoc.revokedAt = new Date();
  }
  
  await tokenDoc.save();
  
  // Audit log
  await AuditLog.log({
    event: 'device.enrolled',
    actor: {
      type: 'device',
      id: device._id.toString(),
      deviceId: device._id.toString(),
      ipAddress: req.ip,
    },
    target: {
      type: 'device',
      id: device._id.toString(),
      name: device.name,
    },
    metadata: {
      enrollmentTokenId: tokenDoc._id.toString(),
      lab: device.lab,
      role: device.role,
      osInfo,
      agentVersion,
    },
  });
  
  return successResponse(res, {
    deviceId: device._id.toString(),
    deviceToken: permanentToken,
    expiresAt: deviceTokenDoc.expiresAt,
    config: {
      lab: device.lab,
      role: device.role,
      organizationId: device.organizationId || null,
    },
  }, 'Device enrolled successfully', 201);
}));

/**
 * POST /api/enroll/validate
 * Validate an enrollment token without using it
 */
router.post('/validate', asyncHandler(async (req, res) => {
  const { enrollmentToken } = req.body;
  
  if (!enrollmentToken) {
    return errorResponse(res, ErrorCodes.MISSING_REQUIRED_FIELD, 'Enrollment token is required', 400);
  }
  
  const tokenDoc = await DeviceToken.findOne({
    token: enrollmentToken,
    revoked: { $ne: true },
  });
  
  if (!tokenDoc) {
    return errorResponse(res, ErrorCodes.ENROLLMENT_TOKEN_INVALID, 'Invalid enrollment token', 401);
  }
  
  if (tokenDoc.expiresAt && new Date() > tokenDoc.expiresAt) {
    return errorResponse(res, ErrorCodes.ENROLLMENT_TOKEN_EXPIRED, 'Enrollment token has expired', 401);
  }
  
  const maxUses = tokenDoc.maxUses || 1;
  const usedCount = tokenDoc.usedCount || 0;
  if (usedCount >= maxUses) {
    return errorResponse(res, ErrorCodes.ENROLLMENT_TOKEN_INVALID, 'Enrollment token has been fully used', 401);
  }
  
  return successResponse(res, {
    valid: true,
    expiresAt: tokenDoc.expiresAt,
    remainingUses: maxUses - usedCount,
    lab: tokenDoc.lab,
    role: tokenDoc.role,
  }, 'Token is valid');
}));

/**
 * POST /api/enroll/heartbeat
 * Device heartbeat with token validation
 */
router.post('/heartbeat', asyncHandler(async (req, res) => {
  const deviceToken = req.headers['x-device-token'] || req.body.deviceToken;
  
  if (!deviceToken) {
    return errorResponse(res, ErrorCodes.UNAUTHORIZED, 'Device token required', 401);
  }
  
  // Validate device token
  const tokenDoc = await DeviceToken.findOne({
    token: deviceToken,
    revoked: { $ne: true },
    isEnrollmentToken: { $ne: true },
  });
  
  if (!tokenDoc || !tokenDoc.deviceId) {
    return errorResponse(res, ErrorCodes.INVALID_TOKEN, 'Invalid device token', 401);
  }
  
  // Check expiration
  if (tokenDoc.expiresAt && new Date() > tokenDoc.expiresAt) {
    return errorResponse(res, ErrorCodes.TOKEN_EXPIRED, 'Device token has expired', 401);
  }
  
  // Update device status
  const device = await Device.findById(tokenDoc.deviceId);
  if (!device) {
    return errorResponse(res, ErrorCodes.DEVICE_NOT_FOUND, 'Device not found', 404);
  }
  
  // Update heartbeat data
  const { cpu, memory, diskUsage, uptime, osInfo, agentVersion } = req.body;
  
  device.isOnline = true;
  device.lastSeen = new Date();
  if (typeof cpu === 'number') device.cpu = cpu;
  if (typeof memory === 'number') device.memory = memory;
  if (typeof diskUsage === 'number') device.diskUsage = diskUsage;
  if (typeof uptime === 'number') device.uptime = uptime;
  if (osInfo) device.osInfo = osInfo;
  if (agentVersion) device.agentVersion = agentVersion;
  
  await device.save();
  
  // Return any pending commands
  const Command = require('../models/Command');
  const pendingCommands = await Command.find({
    deviceId: device._id,
    status: 'pending',
  }).sort({ createdAt: 1 }).limit(10).lean();
  
  return successResponse(res, {
    deviceId: device._id.toString(),
    commands: pendingCommands.map(c => ({
      id: c._id.toString(),
      type: c.type,
      command: c.command,
      params: c.params,
      createdAt: c.createdAt,
    })),
    serverTime: new Date(),
  });
}));

module.exports = router;
