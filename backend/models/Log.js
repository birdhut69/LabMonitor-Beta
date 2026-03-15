const mongoose = require('mongoose');

const logSchema = new mongoose.Schema({
  deviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Device', required: false },
  type: { type: String, required: true }, // e.g., 'status', 'command', 'alert', 'error', 'exam_mode', 'bulk_command'
  message: { type: String, required: true },
  details: { type: mongoose.Schema.Types.Mixed, default: {} },
  timestamp: { type: Date, default: Date.now },
  // Multi-tenancy support
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', index: true },
});

// ============================================================================
// INDEXES for Performance Optimization
// ============================================================================

// CRITICAL: Compound index for querying logs by device and type with population
logSchema.index({ deviceId: 1, type: 1, timestamp: -1 });

// Index for querying logs by type (e.g., all errors, exam_mode, bulk_command)
logSchema.index({ type: 1, timestamp: -1 });

// Index for recent logs across all devices (dashboard overview)
logSchema.index({ timestamp: -1 });

// Multi-tenancy indexes for organization-scoped queries
logSchema.index({ organizationId: 1, timestamp: -1 });
logSchema.index({ organizationId: 1, type: 1, timestamp: -1 });

// TTL index to automatically delete logs after 30 days
logSchema.index({ timestamp: 1 }, { expireAfterSeconds: 2592000 }); // 30 days

module.exports = mongoose.model('Log', logSchema); 