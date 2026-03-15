/**
 * File Distribution Model
 * Tracks file push/distribution operations to labs and devices.
 *
 * Field names align with the routes in routes/fileDistribution.js:
 *   title, file.storedPath, file.sizeBytes, targetConfig, destinationConfig,
 *   schedulingConfig, deviceStatuses, progress.total/.completed/.failed/.pending
 */

const mongoose = require('mongoose');

const deviceStatusSchema = new mongoose.Schema({
  deviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Device' },
  status: {
    type: String,
    enum: ['pending', 'in_progress', 'completed', 'failed', 'skipped'],
    default: 'pending'
  },
  startedAt: Date,
  completedAt: Date,
  bytesReceived: Number,
  error: String,
  retryCount: { type: Number, default: 0 }
}, { _id: false });

const fileDistributionSchema = new mongoose.Schema({
  // ── Core fields ──────────────────────────────────────────────────────────
  title: { type: String, required: true, trim: true, maxlength: 200 },
  description: { type: String, trim: true },

  // Optional multi-tenancy (null when not in enterprise/org mode)
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    index: true,
    default: null
  },

  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },

  // ── File information ─────────────────────────────────────────────────────
  file: {
    originalName: { type: String, required: true },
    storedPath:   { type: String, required: true },
    mimeType:     { type: String },
    sizeBytes:    { type: Number, required: true },
    checksum:     { type: String, required: true },
    checksumAlgorithm: { type: String, default: 'sha256' }
  },

  // ── Target configuration ────────────────────────────────────────────────
  targetConfig: {
    type: {
      type: String,
      enum: ['all', 'labs', 'devices'],
      required: true
    },
    labIds:    [{ type: String }],          // lab name strings — Device.lab is String
    deviceIds: [{ type: mongoose.Schema.Types.Mixed }]  // could be ObjectId or string
  },

  // ── Destination on target machines ──────────────────────────────────────
  destinationConfig: {
    destinationPath:     { type: String, default: '{DOWNLOADS}' },
    overwriteExisting:   { type: Boolean, default: false },
    createDirectory:     { type: Boolean, default: true },
    executeAfterTransfer:{ type: Boolean, default: false },
    executeArgs:         [{ type: String }]
  },

  // ── Scheduling ──────────────────────────────────────────────────────────
  schedulingConfig: {
    type: {
      type: String,
      enum: ['immediate', 'scheduled'],
      default: 'immediate'
    },
    scheduledTime: Date
  },

  // ── Status ──────────────────────────────────────────────────────────────
  status: {
    type: String,
    enum: ['pending', 'in_progress', 'completed', 'completed_with_errors', 'failed', 'cancelled'],
    default: 'pending',
    index: true
  },

  // ── Progress counters ───────────────────────────────────────────────────
  progress: {
    total:     { type: Number, default: 0 },
    completed: { type: Number, default: 0 },
    failed:    { type: Number, default: 0 },
    pending:   { type: Number, default: 0 }
  },

  // ── Per-device status array ─────────────────────────────────────────────
  deviceStatuses: [deviceStatusSchema],

  // ── Timestamps ──────────────────────────────────────────────────────────
  startedAt:   Date,
  completedAt: Date
}, {
  timestamps: true    // adds createdAt, updatedAt automatically
});

// ── Indexes ──────────────────────────────────────────────────────────────────
fileDistributionSchema.index({ organizationId: 1, createdAt: -1 });
fileDistributionSchema.index({ createdBy: 1 });
fileDistributionSchema.index({ 'schedulingConfig.scheduledTime': 1, status: 1 });

// ── Instance methods ─────────────────────────────────────────────────────────

/**
 * Initialize deviceStatuses array from a list of device _id values.
 * Does NOT save — caller must save after calling this.
 */
fileDistributionSchema.methods.initializeDevices = function (deviceIds) {
  this.progress.total   = deviceIds.length;
  this.progress.pending = deviceIds.length;
  this.progress.completed = 0;
  this.progress.failed    = 0;

  this.deviceStatuses = deviceIds.map(id => ({
    deviceId: id,
    status: 'pending',
    retryCount: 0
  }));
};

/**
 * Update a single device's status and adjust progress counters.
 * Saves the document. Auto-detects overall completion.
 */
fileDistributionSchema.methods.updateDeviceStatus = async function (deviceId, newStatus, error) {
  const entry = this.deviceStatuses.find(
    d => d.deviceId && d.deviceId.toString() === deviceId.toString()
  );
  if (!entry) return;

  const oldStatus = entry.status;
  entry.status = newStatus;

  if (newStatus === 'in_progress') {
    entry.startedAt = new Date();
  } else if (newStatus === 'completed' || newStatus === 'failed') {
    entry.completedAt = new Date();
    if (error) entry.error = error;
  } else if (newStatus === 'pending') {
    // Reset timestamps when reverting to pending (stale reset / retry)
    entry.startedAt = undefined;
    entry.completedAt = undefined;
    entry.error = null;
  }

  // Adjust counters — decrement source status, increment target status
  if (oldStatus === 'pending')      this.progress.pending   = Math.max(0, this.progress.pending - 1);
  if (oldStatus === 'failed')       this.progress.failed    = Math.max(0, this.progress.failed - 1);
  if (oldStatus === 'completed')    this.progress.completed = Math.max(0, this.progress.completed - 1);
  if (newStatus === 'pending')      this.progress.pending   += 1;
  if (newStatus === 'completed')    this.progress.completed += 1;
  if (newStatus === 'failed')       this.progress.failed    += 1;

  // Auto-detect overall completion
  const doneCount = this.progress.completed + this.progress.failed;
  if (this.progress.total > 0 && doneCount >= this.progress.total) {
    this.status = this.progress.failed > 0 ? 'completed_with_errors' : 'completed';
    this.completedAt = new Date();
  }

  return this.save();
};

module.exports = mongoose.model('FileDistribution', fileDistributionSchema);
