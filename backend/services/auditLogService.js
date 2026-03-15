const AuditLog = require('../models/AuditLog');
const logger = require('../utils/logger');

async function log(actor, actionType, target, details = {}) {
  try {
    // Normalize actor
    const actorRole = actor && (actor.role || actor.roles);
    const actorType = (actor && actor.type) ? actor.type
      : (actor && (actor.deviceId || actor.isDevice)) ? 'device'
      : (actorRole ? 'user' : 'system');

    const actorId = actor && (actor._id || actor.id || actor.userId || actor.deviceId);
    const actorName = actor && (actor.username || actor.name || actor.email);

    const actorPayload = {
      type: actorType,
      id: actorId ? String(actorId) : undefined,
      username: actorName,
      email: actor && actor.email ? actor.email : undefined,
      role: Array.isArray(actorRole) ? actorRole.join(',') : actorRole,
      deviceId: actor && actor.deviceId ? String(actor.deviceId) : undefined,
      ipAddress: actor && actor.ip ? actor.ip : undefined
    };

    // Normalize target
    const targetPayload = (() => {
      if (!target) return undefined;
      if (typeof target === 'string') return { type: 'resource', id: target };
      return {
        type: target.type || undefined,
        id: target.id || target._id || undefined,
        name: target.name || undefined,
        details: target.details || undefined
      };
    })();

    const doc = {
      event: actionType || 'unknown',
      actor: actorPayload,
      target: targetPayload,
      metadata: details || {},
      timestamp: new Date()
    };

    await AuditLog.log(doc);
  } catch (err) {
    logger.error({ err, actionType }, 'Failed to write audit log');
  }
}

module.exports = { log };
