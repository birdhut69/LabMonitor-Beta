/**
 * Data Retention Policy Model
 * Organization-specific compliance rules for data archival and deletion
 */

const mongoose = require('mongoose');

const dataRetentionPolicySchema = new mongoose.Schema({
  // Organization reference
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true,
    unique: true
  },
  
  // Policy name
  name: {
    type: String,
    default: 'Default Retention Policy'
  },
  
  // Description
  description: String,
  
  // Retention rules per data type
  rules: {
    // Screenshots retention
    screenshots: {
      enabled: {
        type: Boolean,
        default: true
      },
      retentionDays: {
        type: Number,
        default: 7,
        min: 1,
        max: 365
      },
      action: {
        type: String,
        enum: ['delete', 'archive', 'compress'],
        default: 'delete'
      },
      archiveLocation: String
    },
    
    // Device logs
    deviceLogs: {
      enabled: {
        type: Boolean,
        default: true
      },
      retentionDays: {
        type: Number,
        default: 30,
        min: 1,
        max: 730
      },
      action: {
        type: String,
        enum: ['delete', 'archive'],
        default: 'delete'
      }
    },
    
    // Audit logs (longer retention for compliance)
    auditLogs: {
      enabled: {
        type: Boolean,
        default: true
      },
      retentionDays: {
        type: Number,
        default: 365,
        min: 30,
        max: 2555 // 7 years
      },
      action: {
        type: String,
        enum: ['delete', 'archive'],
        default: 'archive'
      }
    },
    
    // Attendance records
    attendanceRecords: {
      enabled: {
        type: Boolean,
        default: true
      },
      retentionDays: {
        type: Number,
        default: 365,
        min: 90,
        max: 2555
      },
      action: {
        type: String,
        enum: ['delete', 'archive'],
        default: 'archive'
      }
    },
    
    // MCQ test sessions
    testSessions: {
      enabled: {
        type: Boolean,
        default: true
      },
      retentionDays: {
        type: Number,
        default: 180,
        min: 30,
        max: 1095
      },
      action: {
        type: String,
        enum: ['delete', 'archive'],
        default: 'archive'
      }
    },
    
    // Peripheral audit logs
    peripheralLogs: {
      enabled: {
        type: Boolean,
        default: true
      },
      retentionDays: {
        type: Number,
        default: 90,
        min: 7,
        max: 365
      },
      action: {
        type: String,
        enum: ['delete', 'archive'],
        default: 'delete'
      }
    },
    
    // System health snapshots
    healthSnapshots: {
      enabled: {
        type: Boolean,
        default: true
      },
      retentionDays: {
        type: Number,
        default: 30,
        min: 7,
        max: 180
      },
      action: {
        type: String,
        enum: ['delete', 'aggregate'],
        default: 'delete'
      },
      // Keep daily/weekly aggregates even after deleting raw data
      keepAggregates: {
        type: Boolean,
        default: true
      }
    },
    
    // Command logs
    commandLogs: {
      enabled: {
        type: Boolean,
        default: true
      },
      retentionDays: {
        type: Number,
        default: 90,
        min: 7,
        max: 365
      },
      action: {
        type: String,
        enum: ['delete', 'archive'],
        default: 'delete'
      }
    },
    
    // Activity events
    activityEvents: {
      enabled: {
        type: Boolean,
        default: true
      },
      retentionDays: {
        type: Number,
        default: 60,
        min: 7,
        max: 365
      },
      action: {
        type: String,
        enum: ['delete', 'archive'],
        default: 'delete'
      }
    }
  },
  
  // Schedule
  schedule: {
    // Run purge at this time (24h format)
    runAtTime: {
      type: String,
      default: '03:00',
      match: /^([01]?[0-9]|2[0-3]):[0-5][0-9]$/
    },
    // Timezone for schedule
    timezone: {
      type: String,
      default: 'UTC'
    },
    // Run on these days (0 = Sunday)
    runOnDays: {
      type: [Number],
      default: [0] // Weekly on Sunday
    },
    // Pause purge operations
    paused: {
      type: Boolean,
      default: false
    }
  },
  
  // Archive settings
  archiveSettings: {
    // Where to store archived data
    storageType: {
      type: String,
      enum: ['local', 's3', 'azure-blob', 'gcs'],
      default: 'local'
    },
    storagePath: String,
    // Compress archived data
    compress: {
      type: Boolean,
      default: true
    },
    // Encrypt archived data
    encrypt: {
      type: Boolean,
      default: false
    },
    encryptionKeyId: String
  },
  
  // Notifications
  notifications: {
    // Notify on purge completion
    onCompletion: {
      type: Boolean,
      default: true
    },
    // Notify on errors
    onError: {
      type: Boolean,
      default: true
    },
    // Email recipients
    recipients: [String],
    // Include detailed report
    includeDetailedReport: {
      type: Boolean,
      default: false
    }
  },
  
  // Last execution info
  lastExecution: {
    startedAt: Date,
    completedAt: Date,
    status: {
      type: String,
      enum: ['success', 'partial', 'failed', 'running']
    },
    recordsProcessed: Number,
    recordsDeleted: Number,
    recordsArchived: Number,
    bytesFreed: Number,
    errors: [String],
    duration: Number // milliseconds
  },
  
  // Compliance tags
  complianceFrameworks: [{
    type: String,
    enum: ['GDPR', 'HIPAA', 'FERPA', 'SOC2', 'ISO27001', 'custom']
  }],
  
  // Status
  status: {
    type: String,
    enum: ['active', 'draft', 'disabled'],
    default: 'draft'
  },
  
  // Metadata
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: true
});

// Index
dataRetentionPolicySchema.index({ organizationId: 1 });
dataRetentionPolicySchema.index({ status: 1 });

// Pre-save hook
dataRetentionPolicySchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Static: Get active policies that need to run
dataRetentionPolicySchema.statics.getPoliciesToRun = async function() {
  const now = new Date();
  const currentDay = now.getDay();
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  
  return this.find({
    status: 'active',
    'schedule.paused': false,
    'schedule.runOnDays': currentDay,
    'schedule.runAtTime': { $lte: currentTime },
    $or: [
      { 'lastExecution.completedAt': null },
      { 'lastExecution.completedAt': { $lt: new Date(now.getTime() - 23 * 60 * 60 * 1000) } } // Not run in last 23 hours
    ]
  }).populate('organizationId', 'name');
};

module.exports = mongoose.model('DataRetentionPolicy', dataRetentionPolicySchema);
