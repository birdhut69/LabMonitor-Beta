const mongoose = require('mongoose');

/**
 * CommandLog Model - Audit trail for all device commands
 * Tracks who executed what command, when, and what the result was
 */
const commandLogSchema = new mongoose.Schema({
  // Command Details
  commandId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Command',
    required: true,
    index: true
  },
  deviceId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Device',
    required: true,
    index: true
  },
  commandType: {
    type: String,
    required: true,
    enum: [
      'lock_screen',
      'shutdown_system',
      'cancel_shutdown',
      'restart_system',
      'show_message',
      'block_websites',
      'unblock_websites',
      'block_processes',
      'unblock_processes',
      'start_broadcast',
      'stop_broadcast',
      'screenshot',
      'exam_mode',
      'other'
    ],
    index: true
  },
  commandParams: {
    type: Object,
    default: {}
  },

  // Execution Details
  initiatedBy: {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    username: String,
    role: String,
    ipAddress: String
  },
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true,
    index: true
  },

  // Timing
  initiatedAt: {
    type: Date,
    default: Date.now,
    index: true
  },
  receivedAt: Date,
  completedAt: Date,
  cancelledAt: Date,

  // Status & Result
  status: {
    type: String,
    enum: ['initiated', 'sent', 'received', 'executing', 'completed', 'failed', 'cancelled', 'timeout'],
    default: 'initiated',
    index: true
  },
  result: {
    success: Boolean,
    message: String,
    errorCode: String,
    errorDetails: Object
  },

  // Additional Context
  deviceInfo: {
    name: String,
    platform: String,
    version: String,
    lab: String
  },
  metadata: {
    reason: String, // Why was this command sent
    bulkOperation: Boolean, // Part of bulk operation
    bulkOperationId: mongoose.Schema.Types.ObjectId,
    scheduledCommand: Boolean,
    automaticCommand: Boolean
  },

  // Compliance & Audit
  auditTrail: [{
    timestamp: Date,
    action: String,
    details: String,
    performedBy: String
  }]
}, {
  timestamps: true
});

// Indexes for common queries
commandLogSchema.index({ initiatedAt: -1 });
commandLogSchema.index({ organizationId: 1, initiatedAt: -1 });
commandLogSchema.index({ deviceId: 1, initiatedAt: -1 });
commandLogSchema.index({ 'initiatedBy.userId': 1, initiatedAt: -1 });
commandLogSchema.index({ commandType: 1, status: 1, initiatedAt: -1 });

// Static methods
commandLogSchema.statics.logCommand = async function(commandData) {
  try {
    const log = await this.create(commandData);
    return log;
  } catch (error) {
    console.error('Failed to create command log:', error);
    throw error;
  }
};

commandLogSchema.statics.getRecentLogs = async function(filter = {}, limit = 100) {
  return this.find(filter)
    .sort({ initiatedAt: -1 })
    .limit(limit)
    .populate('deviceId', 'name platform lab')
    .populate('initiatedBy.userId', 'username email role')
    .lean();
};

commandLogSchema.statics.getCommandStats = async function(organizationId, startDate, endDate) {
  const matchStage = {
    organizationId: new mongoose.Types.ObjectId(organizationId),
    initiatedAt: {
      $gte: startDate || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      $lte: endDate || new Date()
    }
  };

  return this.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: {
          commandType: '$commandType',
          status: '$status'
        },
        count: { $sum: 1 },
        avgExecutionTime: {
          $avg: {
            $subtract: ['$completedAt', '$initiatedAt']
          }
        }
      }
    },
    {
      $group: {
        _id: '$_id.commandType',
        total: { $sum: '$count' },
        byStatus: {
          $push: {
            status: '$_id.status',
            count: '$count',
            avgExecutionTime: '$avgExecutionTime'
          }
        }
      }
    },
    { $sort: { total: -1 } }
  ]);
};

// Instance methods
commandLogSchema.methods.updateStatus = async function(status, result = {}) {
  this.status = status;
  
  if (result) {
    this.result = { ...this.result, ...result };
  }

  if (status === 'received') {
    this.receivedAt = new Date();
  } else if (status === 'completed') {
    this.completedAt = new Date();
  } else if (status === 'cancelled') {
    this.cancelledAt = new Date();
  }

  this.auditTrail.push({
    timestamp: new Date(),
    action: `Status changed to ${status}`,
    details: result.message || '',
    performedBy: 'system'
  });

  await this.save();
  return this;
};

module.exports = mongoose.model('CommandLog', commandLogSchema);
