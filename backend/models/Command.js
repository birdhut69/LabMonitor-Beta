const mongoose = require('mongoose');

const commandSchema = new mongoose.Schema({
  deviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Device', required: true },
  command: { type: String, required: true }, // e.g., 'lock', 'shutdown', 'show_message'
  params: { type: Object },
  status: { type: String, enum: ['pending', 'completed', 'failed'], default: 'pending' },
  createdAt: { type: Date, default: Date.now },
  completedAt: { type: Date },
  attempts: { type: Number, default: 0 },
  nextRetryAt: { type: Date, default: null }
});

// ============================================================================
// INDEXES for Performance Optimization
// ============================================================================

// CRITICAL: Compound index for command polling queries (device + status + time)
commandSchema.index({ deviceId: 1, status: 1, createdAt: -1 });

// Index for pending commands (command polling worker)
commandSchema.index({ status: 1, nextRetryAt: 1 });

// Index for cleanup of old commands
commandSchema.index({ createdAt: 1 });

// Additional index for bulk command tracking
commandSchema.index({ command: 1, status: 1, createdAt: -1 });

// TTL index to automatically delete completed/failed commands after 7 days
commandSchema.index({ completedAt: 1 }, { 
  expireAfterSeconds: 604800, // 7 days
  partialFilterExpression: { status: { $in: ['completed', 'failed'] } }
});

// Publish new commands to Redis so WebSocket servers (or other workers) can route them to devices
// Note: Command publishing is centralized in CommandService. The model post-save hook
// acts as a best-effort fallback for code paths that create commands directly.
try {
  const { publishToDevice } = require('../utils/redisPubSub');
  const metrics = require('../utils/metrics');
  const config = require('../config');
  const { signPayload } = require('../utils/signing');

  commandSchema.post('save', function (doc) {
    // Only publish when newly created and pending, and not explicitly created/published by the service
    if (!doc || doc.status !== 'pending' || doc._publishedByService || doc._skipModelPublish) return;

    const payload = {
      type: 'command',
      id: doc._id,
      command: doc.command,
      params: doc.params,
      createdAt: doc.createdAt
    };

    // On creation, initialize retries and publish immediately (best-effort)
    setImmediate(async () => {
      try {
        // ensure attempts and nextRetryAt initialized
        if (typeof doc.attempts === 'undefined') doc.attempts = 0;
        doc.nextRetryAt = null;
        await doc.save().catch(() => {});

        // If server is configured with an agent signing key, sign the payload to keep behavior consistent
        try {
          const signingKey = config.agent && config.agent.signingKey;
          if (signingKey) {
            const sig = signPayload(payload, signingKey);
            if (sig && sig.signature) {
              payload._signature = sig.signature;
              payload._signedAt = sig.ts;
              payload._sigAlgo = 'HMAC-SHA256';
            }
          }
        } catch (sErr) {
          // continue even if signing fails
          console.warn('Command model publish: signing failed', sErr && sErr.message ? sErr.message : sErr);
        }

        // increment published metric then publish to device channel
        try { metrics.commandsPublished.inc(); } catch (e) { /* noop if metrics unavailable */ }
        publishToDevice(String(doc.deviceId), payload);
      } catch (err) {
        console.error('Failed to publish command to device channel:', err);
      }
    });
  });
} catch (err) {
  console.warn('Redis pubsub not available for Command model publish:', err.message || err);
}

module.exports = mongoose.model('Command', commandSchema);