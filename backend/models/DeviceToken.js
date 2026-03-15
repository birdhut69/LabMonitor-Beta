const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

const deviceTokenSchema = new mongoose.Schema({
  // deviceId is optional for one-time enrollment tokens; when issued for a registered device it will be set
  deviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Device', required: false },
  token: { type: String, required: true, unique: true, default: () => uuidv4() },
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date },
  revoked: { type: Boolean, default: false },
  revokedAt: { type: Date },
  revokedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  
  // Enrollment token fields
  isEnrollmentToken: { type: Boolean, default: false },
  maxUses: { type: Number, default: 1 },
  usedCount: { type: Number, default: 0 },
  lastUsedAt: { type: Date },
  lastUsedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Device' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  notes: { type: String },
  
  // Optional metadata for one-time enrollment tokens
  role: { type: String, enum: ['device', 'admin'], required: false },
  lab: { type: String, required: false },
  
  // Multi-tenancy
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', index: true },
});

// Indexes
deviceTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 }); // TTL index
deviceTokenSchema.index({ isEnrollmentToken: 1, revoked: 1, expiresAt: 1 });
deviceTokenSchema.index({ deviceId: 1, revoked: 1 });

const DeviceToken = mongoose.model('DeviceToken', deviceTokenSchema);

// Ensure the unique index is created promptly to avoid race conditions in tests/startup
// (best-effort; non-blocking). Only attempt to create indexes once mongoose is connected
// to avoid the `createIndex before initial connection` error when bufferCommands=false.
if (mongoose.connection && mongoose.connection.readyState === 1) {
  DeviceToken.createIndexes().catch(() => {});
} else {
  mongoose.connection.once('connected', () => {
    DeviceToken.createIndexes().catch(() => {});
  });
}

module.exports = DeviceToken;
