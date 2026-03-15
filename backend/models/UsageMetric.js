const mongoose = require('mongoose');

/**
 * UsageMetric Schema
 * Tracks user actions, feature usage, errors, and system interactions
 */
const usageMetricSchema = new mongoose.Schema({
  // User Information
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  username: {
    type: String,
    required: true
  },

  // Event Information
  eventType: {
    type: String,
    required: true,
    enum: [
      // Authentication
      'login', 'logout', 'login_failed', 'mfa_enabled', 'mfa_disabled',
      // Device Operations
      'device_view', 'device_action', 'device_created', 'device_updated', 'device_deleted',
      // Broadcast
      'broadcast_start', 'broadcast_stop', 'broadcast_error', 'broadcast_join', 'broadcast_leave',
      // Screen Viewing
      'screen_view_start', 'screen_view_stop', 'screen_view_error',
      // Exam Mode
      'exam_mode_start', 'exam_mode_stop', 'exam_mode_error',
      // Commands
      'command_send', 'command_execute', 'command_error',
      // Screenshots
      'screenshot_capture', 'screenshot_view', 'screenshot_delete',
      // Admin Operations
      'lab_created', 'lab_updated', 'lab_deleted',
      'user_created', 'user_updated', 'user_deleted',
      // Settings
      'settings_update',
      // General
      'api_call', 'error'
    ],
    index: true
  },
  eventCategory: {
    type: String,
    required: true,
    enum: ['authentication', 'device', 'broadcast', 'screen_view', 'exam', 'command', 'admin', 'settings', 'error'],
    index: true
  },

  // Resource Information
  resourceType: {
    type: String,
    enum: ['device', 'broadcast', 'lab', 'user', 'command', 'screenshot', 'exam', 'settings']
  },
  resourceId: {
    type: String
  },

  // Session Information
  sessionId: {
    type: String,
    index: true
  },

  // Event Details
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: {}
  },
  success: {
    type: Boolean,
    default: true
  },

  // Request Information
  ipAddress: String,
  userAgent: String,

  // Timestamp (TTL index defined below — do not add field-level index: true)
  timestamp: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: false // Using custom timestamp field
});

// Compound Indexes for Common Queries
usageMetricSchema.index({ userId: 1, timestamp: -1 });
usageMetricSchema.index({ eventType: 1, timestamp: -1 });
usageMetricSchema.index({ sessionId: 1, timestamp: -1 });
usageMetricSchema.index({ eventCategory: 1, timestamp: -1 });

// TTL Index - Auto-delete records older than 1 year
usageMetricSchema.index({ timestamp: 1 }, { expireAfterSeconds: 31536000 });

/**
 * Static Methods for Analytics
 */

// Get top users by activity
usageMetricSchema.statics.getTopUsers = async function(limit = 10, startDate = null, endDate = null) {
  const matchStage = {};
  if (startDate || endDate) {
    matchStage.timestamp = {};
    if (startDate) matchStage.timestamp.$gte = new Date(startDate);
    if (endDate) matchStage.timestamp.$lte = new Date(endDate);
  }

  return this.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: '$userId',
        username: { $first: '$username' },
        totalActions: { $sum: 1 },
        successfulActions: {
          $sum: { $cond: ['$success', 1, 0] }
        },
        failedActions: {
          $sum: { $cond: ['$success', 0, 1] }
        },
        lastActivity: { $max: '$timestamp' },
        uniqueEventTypes: { $addToSet: '$eventType' }
      }
    },
    {
      $project: {
        userId: '$_id',
        username: 1,
        totalActions: 1,
        successfulActions: 1,
        failedActions: 1,
        successRate: {
          $multiply: [
            { $divide: ['$successfulActions', '$totalActions'] },
            100
          ]
        },
        lastActivity: 1,
        uniqueEventTypesCount: { $size: '$uniqueEventTypes' }
      }
    },
    { $sort: { totalActions: -1 } },
    { $limit: limit }
  ]);
};

// Get feature usage statistics
usageMetricSchema.statics.getFeatureUsage = async function(startDate = null, endDate = null) {
  const matchStage = {};
  if (startDate || endDate) {
    matchStage.timestamp = {};
    if (startDate) matchStage.timestamp.$gte = new Date(startDate);
    if (endDate) matchStage.timestamp.$lte = new Date(endDate);
  }

  const totalUsersResult = await this.distinct('userId', matchStage);
  const totalUsers = totalUsersResult.length;

  const featureStats = await this.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: '$eventType',
        count: { $sum: 1 },
        uniqueUsers: { $addToSet: '$userId' },
        successCount: {
          $sum: { $cond: ['$success', 1, 0] }
        },
        failureCount: {
          $sum: { $cond: ['$success', 0, 1] }
        },
        avgDuration: {
          $avg: {
            $cond: [
              { $ifNull: ['$metadata.duration', false] },
              '$metadata.duration',
              null
            ]
          }
        },
        avgResponseTime: {
          $avg: {
            $cond: [
              { $ifNull: ['$metadata.responseTime', false] },
              '$metadata.responseTime',
              null
            ]
          }
        }
      }
    },
    {
      $project: {
        eventType: '$_id',
        count: 1,
        uniqueUsers: { $size: '$uniqueUsers' },
        successCount: 1,
        failureCount: 1,
        successRate: {
          $multiply: [
            { $divide: ['$successCount', '$count'] },
            100
          ]
        },
        adoption: {
          $multiply: [
            { $divide: [{ $size: '$uniqueUsers' }, totalUsers] },
            100
          ]
        },
        avgDuration: { $round: ['$avgDuration', 2] },
        avgResponseTime: { $round: ['$avgResponseTime', 2] }
      }
    },
    { $sort: { count: -1 } }
  ]);

  return featureStats;
};

// Get user activity timeline
usageMetricSchema.statics.getUserActivityTimeline = async function(userId, limit = 100) {
  return this.find({ userId })
    .sort({ timestamp: -1 })
    .limit(limit)
    .select('-__v')
    .lean();
};

// Get error rate over time
usageMetricSchema.statics.getErrorRate = async function(groupBy = 'day', startDate = null, endDate = null) {
  const matchStage = {};
  if (startDate || endDate) {
    matchStage.timestamp = {};
    if (startDate) matchStage.timestamp.$gte = new Date(startDate);
    if (endDate) matchStage.timestamp.$lte = new Date(endDate);
  }

  let dateFormat;
  switch (groupBy) {
    case 'hour':
      dateFormat = '%Y-%m-%d-%H';
      break;
    case 'day':
      dateFormat = '%Y-%m-%d';
      break;
    case 'week':
      dateFormat = '%Y-%U';
      break;
    default:
      dateFormat = '%Y-%m-%d';
  }

  const errorRates = await this.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: {
          period: { $dateToString: { format: dateFormat, date: '$timestamp' } },
          success: '$success'
        },
        count: { $sum: 1 }
      }
    },
    {
      $group: {
        _id: '$_id.period',
        total: { $sum: '$count' },
        errors: {
          $sum: {
            $cond: [{ $eq: ['$_id.success', false] }, '$count', 0]
          }
        }
      }
    },
    {
      $project: {
        period: '$_id',
        total: 1,
        errors: 1,
        errorRate: {
          $multiply: [
            { $divide: ['$errors', '$total'] },
            100
          ]
        }
      }
    },
    { $sort: { period: 1 } }
  ]);

  return errorRates;
};

// Get daily active users
usageMetricSchema.statics.getDailyActiveUsers = async function(days = 30) {
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  return this.aggregate([
    {
      $match: {
        timestamp: { $gte: startDate }
      }
    },
    {
      $group: {
        _id: {
          $dateToString: { format: '%Y-%m-%d', date: '$timestamp' }
        },
        activeUsers: { $addToSet: '$userId' }
      }
    },
    {
      $project: {
        date: '$_id',
        count: { $size: '$activeUsers' }
      }
    },
    { $sort: { date: 1 } }
  ]);
};

// Get feature adoption metrics
usageMetricSchema.statics.getFeatureAdoption = async function(features = [], days = 30) {
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  const matchStage = {
    timestamp: { $gte: startDate }
  };
  if (features.length > 0) {
    matchStage.eventType = { $in: features };
  }

  const totalUsersResult = await this.distinct('userId', { timestamp: { $gte: startDate } });
  const totalUsers = totalUsersResult.length;

  const adoption = await this.aggregate([
    { $match: matchStage },
    {
      $group: {
        _id: '$eventType',
        uniqueUsers: { $addToSet: '$userId' },
        totalUsage: { $sum: 1 }
      }
    },
    {
      $project: {
        feature: '$_id',
        uniqueUsers: { $size: '$uniqueUsers' },
        totalUsage: 1,
        adoptionRate: {
          $multiply: [
            { $divide: [{ $size: '$uniqueUsers' }, totalUsers] },
            100
          ]
        }
      }
    },
    { $sort: { adoptionRate: -1 } }
  ]);

  return { totalUsers, adoption };
};

const UsageMetric = mongoose.model('UsageMetric', usageMetricSchema);

module.exports = UsageMetric;
