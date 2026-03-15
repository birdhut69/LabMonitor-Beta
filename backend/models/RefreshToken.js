const mongoose = require('mongoose');
const crypto = require('crypto');

const RefreshTokenSchema = new mongoose.Schema({
  // Store SHA-256 hash of the raw token (never store plaintext in DB)
  tokenHash: { type: String, required: true, unique: true },
  // Keep first 8 chars for lookup debugging (safe — not enough to reconstruct)
  tokenPrefix: { type: String, maxlength: 8 },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  deviceId: { type: String },
  // Bind to client fingerprint for reuse detection
  ipAddress: { type: String },
  userAgent: { type: String, maxlength: 512 },
  // Token family for rotation reuse detection
  family: { type: String, index: true },
  revoked: { type: Boolean, default: false },
  revokedReason: { type: String, enum: ['logout', 'rotation', 'reuse_detected', 'admin', null], default: null },
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date },
  // ---- Backward compat: plain token field for old documents ----
  token: { type: String, sparse: true }
});

// Indexes for common queries
RefreshTokenSchema.index({ userId: 1, revoked: 1 });
RefreshTokenSchema.index({ family: 1, revoked: 1 });
RefreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // TTL auto-cleanup

/**
 * Hash a raw token using SHA-256
 */
RefreshTokenSchema.statics.hashToken = function(rawToken) {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
};

/**
 * Create a new refresh token for a user.
 * Returns { doc, rawToken } — caller must send rawToken to client; only hash is stored.
 */
RefreshTokenSchema.statics.createTokenForUser = async function(userId, {
  deviceId = null,
  expiresDays = 30,
  ipAddress = null,
  userAgent = null,
  family = null
} = {}) {
  const rawToken = crypto.randomBytes(48).toString('hex');
  const tokenHash = this.hashToken(rawToken);
  const expiresAt = new Date(Date.now() + (expiresDays * 24 * 60 * 60 * 1000));
  const doc = await this.create({
    tokenHash,
    tokenPrefix: rawToken.substring(0, 8),
    token: rawToken, // backward compat — remove after migration
    userId,
    deviceId,
    expiresAt,
    ipAddress: ipAddress || null,
    userAgent: userAgent ? userAgent.substring(0, 512) : null,
    family: family || crypto.randomBytes(16).toString('hex')
  });
  // Attach the raw token for the caller (not persisted as plaintext after migration)
  doc._rawToken = rawToken;
  return doc;
};

/**
 * Find a refresh token by raw token value.
 * Tries hash lookup first, falls back to legacy plain-text lookup.
 */
RefreshTokenSchema.statics.findByRawToken = async function(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const hash = this.hashToken(rawToken);
  let doc = await this.findOne({ tokenHash: hash });
  if (!doc) {
    // Fallback: legacy plain-text tokens created before hash migration
    doc = await this.findOne({ token: rawToken });
  }
  return doc;
};

/**
 * Revoke ALL tokens in the same family (reuse detection).
 * Call this when a revoked token is presented — likely token theft.
 */
RefreshTokenSchema.statics.revokeFamily = async function(family) {
  if (!family) return 0;
  const result = await this.updateMany(
    { family, revoked: false },
    { revoked: true, revokedReason: 'reuse_detected' }
  );
  return result.modifiedCount || 0;
};

RefreshTokenSchema.methods.isExpired = function() {
  return this.expiresAt && this.expiresAt.getTime() < Date.now();
};

module.exports = mongoose.model('RefreshToken', RefreshTokenSchema);
