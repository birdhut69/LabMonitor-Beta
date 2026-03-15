/**
 * Peripheral Audit Log Model
 * Records every USB/peripheral device connection and disconnection
 * Enterprise feature: Complete audit trail for security compliance
 */

const mongoose = require('mongoose');

const peripheralAuditLogSchema = new mongoose.Schema({
  // Device that the peripheral was connected to
  deviceId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Device',
    required: true,
    index: true
  },
  
  // Multi-tenancy
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true,
    index: true
  },
  
  // Event type
  eventType: {
    type: String,
    enum: ['connected', 'disconnected', 'blocked', 'allowed', 'read-only', 'ejected'],
    required: true
  },
  
  // Peripheral information
  peripheral: {
    // USB Vendor ID
    vendorId: {
      type: String,
      uppercase: true
    },
    // USB Product ID
    productId: {
      type: String,
      uppercase: true
    },
    // Device class (mass-storage, hid, audio, etc.)
    deviceClass: {
      type: String,
      enum: ['mass-storage', 'hid', 'audio', 'video', 'printer', 'network', 'hub', 'other', 'unknown'],
      default: 'unknown'
    },
    // Human-readable name
    name: String,
    // Manufacturer
    manufacturer: String,
    // Serial number (if available)
    serialNumber: String,
    // Capacity for storage devices
    capacityBytes: Number,
    // File system type for storage devices
    fileSystem: String,
    // Mount point (if mounted)
    mountPoint: String
  },
  
  // Action taken by agent
  action: {
    type: String,
    enum: ['none', 'blocked', 'allowed', 'read-only', 'notified', 'auto-ejected'],
    default: 'none'
  },
  
  // Policy that triggered the action
  policyApplied: {
    type: String,
    enum: ['allow-all', 'block-all', 'whitelist', 'read-only', 'exam-mode', 'custom'],
    default: 'allow-all'
  },
  
  // Was this during exam mode?
  duringExamMode: {
    type: Boolean,
    default: false
  },
  
  // User logged in on the machine
  localUser: String,
  
  // Timestamp (TTL index defined below — do not add field-level index: true)
  timestamp: {
    type: Date,
    default: Date.now
  },
  
  // Additional metadata
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  
  // Agent version that reported this
  agentVersion: String,
  
  // Was the event flagged for review?
  flagged: {
    type: Boolean,
    default: false,
    index: true
  },
  flagReason: String,
  reviewedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  reviewedAt: Date
}, {
  timestamps: true
});

// Compound indexes for common queries
peripheralAuditLogSchema.index({ deviceId: 1, timestamp: -1 });
peripheralAuditLogSchema.index({ organizationId: 1, timestamp: -1 });
peripheralAuditLogSchema.index({ 'peripheral.deviceClass': 1, timestamp: -1 });
peripheralAuditLogSchema.index({ eventType: 1, timestamp: -1 });
peripheralAuditLogSchema.index({ duringExamMode: 1, timestamp: -1 });

// TTL index - auto-delete after 90 days (configurable)
const RETENTION_DAYS = parseInt(process.env.PERIPHERAL_LOG_RETENTION_DAYS, 10) || 90;
peripheralAuditLogSchema.index({ timestamp: 1 }, { expireAfterSeconds: RETENTION_DAYS * 24 * 60 * 60 });

// Static: Get recent events for a device
peripheralAuditLogSchema.statics.getRecentForDevice = function(deviceId, limit = 50) {
  return this.find({ deviceId })
    .sort({ timestamp: -1 })
    .limit(limit)
    .lean();
};

// Static: Get flagged events needing review
peripheralAuditLogSchema.statics.getFlaggedEvents = function(organizationId) {
  return this.find({
    organizationId,
    flagged: true,
    reviewedAt: null
  })
    .sort({ timestamp: -1 })
    .populate('deviceId', 'name deviceId')
    .lean();
};

// Static: Get storage device events during exam mode
peripheralAuditLogSchema.statics.getExamModeViolations = function(organizationId, startDate, endDate) {
  return this.find({
    organizationId,
    duringExamMode: true,
    'peripheral.deviceClass': 'mass-storage',
    eventType: { $in: ['connected', 'blocked'] },
    timestamp: { $gte: startDate, $lte: endDate }
  })
    .populate('deviceId', 'name deviceId lab')
    .sort({ timestamp: -1 })
    .lean();
};

// Static: Aggregate by device class
peripheralAuditLogSchema.statics.aggregateByClass = function(organizationId, days = 30) {
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);
  
  return this.aggregate([
    {
      $match: {
        organizationId: new mongoose.Types.ObjectId(organizationId),
        timestamp: { $gte: startDate }
      }
    },
    {
      $group: {
        _id: '$peripheral.deviceClass',
        count: { $sum: 1 },
        blocked: {
          $sum: { $cond: [{ $eq: ['$action', 'blocked'] }, 1, 0] }
        }
      }
    },
    { $sort: { count: -1 } }
  ]);
};

module.exports = mongoose.model('PeripheralAuditLog', peripheralAuditLogSchema);
