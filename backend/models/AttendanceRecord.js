/**
 * Attendance Record Model
 * Stores individual attendance records for automated tracking
 */

const mongoose = require('mongoose');

const attendanceRecordSchema = new mongoose.Schema({
  // Class reference
  classScheduleId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'ClassSchedule',
    required: true,
    index: true
  },
  
  // Session date (normalized to start of day for grouping)
  sessionDate: {
    type: Date,
    required: true,
    index: true
  },
  
  // Device/Student info
  deviceId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Device',
    required: true
  },
  
  // Optional student info (if roster-based)
  studentInfo: {
    studentId: String,
    name: String,
    email: String
  },
  
  // Attendance status
  status: {
    type: String,
    enum: ['present', 'late', 'absent', 'excused', 'early-leave'],
    default: 'absent'
  },
  
  // Timing details
  checkInTime: {
    type: Date
  },
  checkOutTime: {
    type: Date
  },
  
  // Computed attendance duration (minutes)
  attendedMinutes: {
    type: Number,
    default: 0
  },
  
  // Expected class duration
  expectedMinutes: {
    type: Number
  },
  
  // Attendance percentage for this session
  attendancePercent: {
    type: Number,
    min: 0,
    max: 100,
    default: 0
  },
  
  // Device IP at check-in (for verification)
  checkInIp: String,
  
  // Auto-generated vs manual
  source: {
    type: String,
    enum: ['automatic', 'manual', 'import'],
    default: 'automatic'
  },
  
  // Notes (for excused absences, etc.)
  notes: {
    type: String,
    maxlength: 500
  },
  
  // Multi-tenancy
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true,
    index: true
  },
  
  // Metadata
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  },
  modifiedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  }
}, {
  timestamps: true
});

// Compound indexes for efficient queries
attendanceRecordSchema.index({ classScheduleId: 1, sessionDate: 1 });
attendanceRecordSchema.index({ classScheduleId: 1, deviceId: 1, sessionDate: 1 }, { unique: true });
attendanceRecordSchema.index({ organizationId: 1, sessionDate: -1 });
attendanceRecordSchema.index({ deviceId: 1, sessionDate: -1 });
attendanceRecordSchema.index({ status: 1, sessionDate: -1 });

// Calculate attendance percentage before save
attendanceRecordSchema.pre('save', function(next) {
  if (this.checkInTime && this.checkOutTime) {
    this.attendedMinutes = Math.round((this.checkOutTime - this.checkInTime) / 60000);
  }
  
  if (this.expectedMinutes && this.attendedMinutes) {
    this.attendancePercent = Math.min(100, Math.round((this.attendedMinutes / this.expectedMinutes) * 100));
  }
  
  this.updatedAt = new Date();
  next();
});

// Static: Get attendance summary for a class
attendanceRecordSchema.statics.getClassSummary = async function(classScheduleId, startDate, endDate) {
  return this.aggregate([
    {
      $match: {
        classScheduleId: new mongoose.Types.ObjectId(classScheduleId),
        sessionDate: { $gte: startDate, $lte: endDate }
      }
    },
    {
      $group: {
        _id: '$status',
        count: { $sum: 1 }
      }
    }
  ]);
};

// Static: Get student attendance rate
attendanceRecordSchema.statics.getDeviceAttendanceRate = async function(deviceId, classScheduleId) {
  const records = await this.find({
    deviceId,
    classScheduleId
  });
  
  if (records.length === 0) return { rate: 0, total: 0, present: 0 };
  
  const present = records.filter(r => ['present', 'late'].includes(r.status)).length;
  return {
    rate: Math.round((present / records.length) * 100),
    total: records.length,
    present
  };
};

// Static: Generate weekly report data
attendanceRecordSchema.statics.generateWeeklyReport = async function(classScheduleId, weekStart) {
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 7);
  
  return this.find({
    classScheduleId,
    sessionDate: { $gte: weekStart, $lt: weekEnd }
  })
    .populate('deviceId', 'name deviceId')
    .sort({ sessionDate: 1, 'studentInfo.name': 1 })
    .lean();
};

module.exports = mongoose.model('AttendanceRecord', attendanceRecordSchema);
