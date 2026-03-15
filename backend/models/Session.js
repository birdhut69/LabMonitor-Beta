const mongoose = require('mongoose');

const SubmissionSchema = new mongoose.Schema({
  deviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Device' },
  deviceName: { type: String },
  studentName: { type: String },
  filename: { type: String },
  originalName: { type: String },
  filepath: { type: String },
  size: { type: Number },
  submittedAt: { type: Date, default: Date.now }
}, { _id: true });

const SessionSchema = new mongoose.Schema({
  name: { type: String },
  lab: { type: String },
  deviceIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Device' }],
  blockedApplications: [{ type: String }],
  allowedApplications: [{ type: String }],
  mode: { type: String, enum: ['whitelist', 'blocklist'], default: 'blocklist' },
  expiresAt: { type: Date },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  active: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now },
  // File distribution — teacher uploads a starter file/archive for the practical
  practicalFile: {
    filename: { type: String },
    originalName: { type: String },
    filepath: { type: String },
    mimetype: { type: String },
    size: { type: Number }
  },
  // Student submissions
  submissions: [SubmissionSchema]
});

// Index on expiresAt for efficient querying by the sessionCleaner service.
// NOTE: We do NOT use a TTL index here. Sessions must persist after expiry so teachers
// can still view and download student submissions. The sessionCleaner service handles
// revoking expired sessions (setting active=false) and sending revoke commands to devices.
SessionSchema.index({ expiresAt: 1 });
SessionSchema.index({ active: 1, expiresAt: 1 });

module.exports = mongoose.model('Session', SessionSchema);
