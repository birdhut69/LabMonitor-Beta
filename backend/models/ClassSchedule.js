/**
 * Class Schedule Model
 * Enterprise feature: Automated attendance tracking based on scheduled class times
 */

const mongoose = require('mongoose');

const classScheduleSchema = new mongoose.Schema({
  // Basic class info
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 200
  },
  code: {
    type: String,
    trim: true,
    uppercase: true,
    maxlength: 20
  },
  subject: {
    type: String,
    trim: true
  },
  instructor: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  instructorName: {
    type: String,
    trim: true
  },
  
  // Multi-tenancy
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true,
    index: true
  },
  
  // Lab assignment
  labId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Lab',
    required: true
  },
  
  // Scheduling - recurring pattern
  schedule: {
    // Days of week (0 = Sunday, 6 = Saturday)
    daysOfWeek: [{
      type: Number,
      min: 0,
      max: 6
    }],
    // Time in 24h format
    startTime: {
      type: String,
      required: true,
      match: /^([01]?[0-9]|2[0-3]):[0-5][0-9]$/
    },
    endTime: {
      type: String,
      required: true,
      match: /^([01]?[0-9]|2[0-3]):[0-5][0-9]$/
    },
    // Duration in minutes (computed or overridden)
    durationMinutes: {
      type: Number,
      min: 15,
      max: 480
    },
    // Timezone
    timezone: {
      type: String,
      default: 'UTC'
    },
    // Effective date range
    effectiveFrom: {
      type: Date,
      required: true
    },
    effectiveUntil: {
      type: Date
    },
    // Recurrence pattern
    recurrence: {
      type: String,
      enum: ['weekly', 'biweekly', 'monthly', 'once'],
      default: 'weekly'
    }
  },
  
  // Attendance settings
  attendanceSettings: {
    // Grace period before class starts (minutes)
    earlyCheckInWindow: {
      type: Number,
      default: 15,
      min: 0,
      max: 60
    },
    // Grace period after class starts (minutes) 
    lateThresholdMinutes: {
      type: Number,
      default: 10,
      min: 0,
      max: 60
    },
    // Auto-mark absent after this many minutes
    absentThresholdMinutes: {
      type: Number,
      default: 30,
      min: 10,
      max: 120
    },
    // Require student to stay entire duration
    requireFullDuration: {
      type: Boolean,
      default: false
    },
    // Minimum attendance percentage to pass
    minimumAttendancePercent: {
      type: Number,
      default: 75,
      min: 0,
      max: 100
    }
  },
  
  // Enrolled students/devices
  enrolledDevices: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Device'
  }],
  
  // Student roster (optional - for named attendance)
  studentRoster: [{
    studentId: String,
    name: String,
    email: String,
    assignedDeviceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Device'
    }
  }],
  
  // Class status
  status: {
    type: String,
    enum: ['active', 'paused', 'completed', 'cancelled'],
    default: 'active'
  },
  
  // Metadata
  createdBy: {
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

// Indexes for efficient queries
classScheduleSchema.index({ organizationId: 1, status: 1 });
classScheduleSchema.index({ organizationId: 1, labId: 1 });
classScheduleSchema.index({ instructor: 1 });
classScheduleSchema.index({ 'schedule.daysOfWeek': 1, status: 1 });
classScheduleSchema.index({ 'schedule.effectiveFrom': 1, 'schedule.effectiveUntil': 1 });

// Virtual to check if class is currently active
classScheduleSchema.virtual('isCurrentlyActive').get(function() {
  const now = new Date();
  const currentDay = now.getDay();
  const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  
  if (!this.schedule.daysOfWeek.includes(currentDay)) return false;
  if (this.schedule.effectiveUntil && now > this.schedule.effectiveUntil) return false;
  if (now < this.schedule.effectiveFrom) return false;
  
  return currentTime >= this.schedule.startTime && currentTime <= this.schedule.endTime;
});

// Static method to find active classes for a lab right now
classScheduleSchema.statics.findActiveClassesForLab = async function(labId, date = new Date()) {
  const dayOfWeek = date.getDay();
  const timeStr = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  
  return this.find({
    labId,
    status: 'active',
    'schedule.daysOfWeek': dayOfWeek,
    'schedule.effectiveFrom': { $lte: date },
    $or: [
      { 'schedule.effectiveUntil': null },
      { 'schedule.effectiveUntil': { $gte: date } }
    ],
    'schedule.startTime': { $lte: timeStr },
    'schedule.endTime': { $gte: timeStr }
  }).populate('instructor', 'username email')
    .populate('labId', 'name');
};

// Pre-save to compute duration
classScheduleSchema.pre('save', function(next) {
  if (this.schedule.startTime && this.schedule.endTime) {
    const [startH, startM] = this.schedule.startTime.split(':').map(Number);
    const [endH, endM] = this.schedule.endTime.split(':').map(Number);
    const startMins = startH * 60 + startM;
    const endMins = endH * 60 + endM;
    this.schedule.durationMinutes = endMins - startMins;
  }
  this.updatedAt = new Date();
  next();
});

module.exports = mongoose.model('ClassSchedule', classScheduleSchema);
