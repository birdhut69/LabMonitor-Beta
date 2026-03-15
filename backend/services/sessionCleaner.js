const Session = require('../models/Session');
const Device = require('../models/Device');
const CommandService = require('./CommandService');
const Log = require('../models/Log');
const logger = require('../utils/logger');
const mongoose = require('mongoose');

// Scan interval (ms) - default to 60s in production; shorter in dev
const DEFAULT_INTERVAL_MS = Number(process.env.SESSION_CLEANER_INTERVAL_MS) || 60000;

async function revokeSession(session) {
  try {
    if (!session || !session._id) return;
    if (!session.active) return;

    // mark inactive
    session.active = false;
    await session.save({ maxTimeMS: 10000 });

    // determine targets — skip if no deviceIds AND no lab
    let targets = [];
    if (Array.isArray(session.deviceIds) && session.deviceIds.length > 0) {
      targets = await Device.find({ _id: { $in: session.deviceIds } }).maxTimeMS(10000).exec();
    } else if (session.lab) {
      targets = await Device.find({ lab: session.lab }).maxTimeMS(10000).exec();
    }

    if (targets.length === 0) return;

    // Use bulkWrite for efficient batch update instead of per-device saves
    const bulkOps = targets.map(device => ({
      updateOne: {
        filter: { _id: device._id },
        update: {
          $set: {
            'examSettings.blockedApplications': [],
            'examSettings.blocklistExpiresAt': null,
            'examSettings.enforceBlocklist': false,
          },
        },
      },
    }));

    try {
      await Device.bulkWrite(bulkOps, { ordered: false, maxTimeMS: 10000 });
    } catch (bulkErr) {
      logger.error({ err: bulkErr }, 'sessionCleaner: bulkWrite failed for device updates');
    }

    // Send revoke commands concurrently (with concurrency limit)
    const CONCURRENCY = 10;
    for (let i = 0; i < targets.length; i += CONCURRENCY) {
      const batch = targets.slice(i, i + CONCURRENCY);
      await Promise.allSettled(batch.map(async (device) => {
        try {
          await CommandService.sendCommand(device._id, 'revoke_blocklist', { issuedBy: null }, null);
          try { await Log.create({ deviceId: device._id, type: 'command', message: `Session ${session._id} auto-revoked` }); } catch (e) { logger.debug('Failed to log auto-revoke', e); }
        } catch (err) {
          logger.error({ device: device._id, err }, 'sessionCleaner: revoke command failed');
        }
      }));
    }
  } catch (e) {
    logger.error({ err: e }, 'sessionCleaner: revokeSession failed');
  }
}

async function sweepExpired() {
  try {
    const now = new Date();
    // Find sessions that are active and expired (expiresAt <= now)
    const expired = await Session.find({ active: true, expiresAt: { $lte: now } }).limit(200).maxTimeMS(15000).exec();
    if (!expired || expired.length === 0) return;
    logger.info({ count: expired.length }, 'sessionCleaner: revoking expired sessions');
    for (const s of expired) {
      await revokeSession(s);
    }
  } catch (e) {
    logger.error({ err: e }, 'sessionCleaner: sweepExpired failed');
  }
}

let timer = null;

function start(intervalMs = DEFAULT_INTERVAL_MS) {
  if (timer) return; // already started

  // Do not start the cleaner during tests (tests manage DB lifecycle)
  if (process.env.NODE_ENV === 'test') {
    logger.info('NODE_ENV=test -> skipping sessionCleaner start');
    return;
  }

  // If mongoose is not connected yet, wait for connection before starting
  if (mongoose && mongoose.connection && mongoose.connection.readyState !== 1) {
    logger.info('mongoose not connected -> waiting to start sessionCleaner');
    mongoose.connection.once('connected', () => start(intervalMs));
    return;
  }

  // Run immediately, then at interval
  sweepExpired().catch(e => logger.error({ err: e }, 'sessionCleaner: initial sweep failed'));

  // Drop the old TTL index on sessions.expiresAt if it exists (it auto-deleted sessions,
  // which prevented teachers from viewing submissions after expiry).
  // Run async in background — don't block startup.
  (async () => {
    try {
      const collection = mongoose.connection.db.collection('sessions');
      const indexes = await collection.indexes();
      const ttlIdx = indexes.find(idx => idx.key && idx.key.expiresAt === 1 && idx.expireAfterSeconds !== undefined);
      if (ttlIdx) {
        logger.info({ indexName: ttlIdx.name }, 'sessionCleaner: dropping old TTL index on sessions.expiresAt');
        await collection.dropIndex(ttlIdx.name);
        logger.info('sessionCleaner: old TTL index dropped — sessions will now persist after expiry');
      }
    } catch (idxErr) {
      logger.debug({ err: idxErr }, 'sessionCleaner: could not check/drop TTL index (may not exist)');
    }
  })();

  timer = setInterval(() => sweepExpired().catch(e => logger.error({ err: e }, 'sessionCleaner: periodic sweep failed')), intervalMs);
  logger.info({ intervalMs }, 'sessionCleaner started');
}

function stop() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  logger.info('sessionCleaner stopped');
}

module.exports = { start, stop, sweepExpired };
