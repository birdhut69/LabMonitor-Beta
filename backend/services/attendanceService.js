/**
 * Attendance Service
 * Automated attendance tracking based on device check-ins during scheduled classes
 */

const ClassSchedule = require('../models/ClassSchedule');
const AttendanceRecord = require('../models/AttendanceRecord');
const Device = require('../models/Device');
const Log = require('../models/Log');
const logger = require('../utils/logger');

class AttendanceService {
  constructor() {
    this.checkInterval = null;
    this.isRunning = false;
  }

  /**
   * Start the attendance monitoring service
   */
  start() {
    if (this.checkInterval) {
      logger.warn('AttendanceService already running');
      return;
    }

    logger.info('Starting AttendanceService');

    // Check every minute for active classes and process check-ins
    this.checkInterval = setInterval(() => {
      this.processAttendance().catch(err => {
        logger.error('AttendanceService error:', err);
      });
    }, 60 * 1000); // Every minute

    // Run immediately on start
    this.processAttendance().catch(err => {
      logger.error('Initial attendance check failed:', err);
    });
  }

  /**
   * Stop the attendance service
   */
  stop() {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
      logger.info('AttendanceService stopped');
    }
  }

  /**
   * Process attendance for all active classes
   */
  async processAttendance() {
    if (this.isRunning) return;
    this.isRunning = true;

    try {
      const now = new Date();
      const dayOfWeek = now.getDay();
      const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

      // Find all active classes happening right now
      const activeClasses = await ClassSchedule.find({
        status: 'active',
        'schedule.daysOfWeek': dayOfWeek,
        'schedule.effectiveFrom': { $lte: now },
        $or: [
          { 'schedule.effectiveUntil': null },
          { 'schedule.effectiveUntil': { $gte: now } }
        ]
      }).populate('labId');

      for (const classSchedule of activeClasses) {
        await this.processClassAttendance(classSchedule, now, currentTime);
      }
    } catch (error) {
      logger.error('Error processing attendance:', error);
    } finally {
      this.isRunning = false;
    }
  }

  /**
   * Process attendance for a single class
   */
  async processClassAttendance(classSchedule, now, currentTime) {
    const { schedule, attendanceSettings, labId, organizationId } = classSchedule;
    
    // Check if we're within the class time window (including early check-in)
    const earlyStart = this.subtractMinutes(schedule.startTime, attendanceSettings.earlyCheckInWindow);
    
    if (currentTime < earlyStart || currentTime > schedule.endTime) {
      return; // Not within class time window
    }

    // Get session date (normalized to start of day)
    const sessionDate = new Date(now);
    sessionDate.setHours(0, 0, 0, 0);

    // Get all online devices in this lab
    const onlineDevices = await Device.find({
      lab: labId._id,
      isOnline: true,
      organizationId
    }).select('_id deviceId name lastSeen');

    // Get or create attendance records for this session
    for (const device of onlineDevices) {
      await this.processDeviceAttendance(
        classSchedule,
        device,
        sessionDate,
        now,
        currentTime
      );
    }

    // Mark absent devices (only after late threshold)
    if (currentTime >= this.addMinutes(schedule.startTime, attendanceSettings.absentThresholdMinutes)) {
      await this.markAbsentDevices(classSchedule, sessionDate, onlineDevices);
    }
  }

  /**
   * Process attendance for a single device
   */
  async processDeviceAttendance(classSchedule, device, sessionDate, now, currentTime) {
    const { schedule, attendanceSettings, organizationId, _id: classScheduleId } = classSchedule;

    try {
      // Check if record already exists
      let record = await AttendanceRecord.findOne({
        classScheduleId,
        deviceId: device._id,
        sessionDate
      });

      if (record && record.status !== 'absent') {
        // Already checked in, update check-out time while still present
        record.checkOutTime = now;
        await record.save();
        return;
      }

      // Determine attendance status
      let status = 'present';
      if (currentTime > this.addMinutes(schedule.startTime, attendanceSettings.lateThresholdMinutes)) {
        status = 'late';
      }

      if (record) {
        // Update existing absent record to present/late
        record.status = status;
        record.checkInTime = now;
        record.expectedMinutes = schedule.durationMinutes;
        await record.save();
      } else {
        // Create new attendance record
        record = new AttendanceRecord({
          classScheduleId,
          sessionDate,
          deviceId: device._id,
          organizationId,
          status,
          checkInTime: now,
          expectedMinutes: schedule.durationMinutes,
          source: 'automatic'
        });
        await record.save();
      }

      logger.debug(`Attendance recorded: ${device.deviceId} - ${status} for class ${classSchedule.name}`);

    } catch (error) {
      if (error.code === 11000) {
        // Duplicate key - record already exists, ignore
        return;
      }
      logger.error(`Error recording attendance for device ${device._id}:`, error);
    }
  }

  /**
   * Mark devices as absent if not checked in after threshold
   */
  async markAbsentDevices(classSchedule, sessionDate, onlineDevices) {
    const onlineDeviceIds = onlineDevices.map(d => d._id);
    const enrolledDevices = classSchedule.enrolledDevices || [];

    // Find enrolled devices that haven't checked in
    for (const deviceId of enrolledDevices) {
      if (onlineDeviceIds.some(id => id.equals(deviceId))) {
        continue; // Device is online, will be processed above
      }

      // Check if record exists
      const exists = await AttendanceRecord.findOne({
        classScheduleId: classSchedule._id,
        deviceId,
        sessionDate
      });

      if (!exists) {
        // Create absent record
        try {
          await AttendanceRecord.create({
            classScheduleId: classSchedule._id,
            sessionDate,
            deviceId,
            organizationId: classSchedule.organizationId,
            status: 'absent',
            expectedMinutes: classSchedule.schedule.durationMinutes,
            source: 'automatic'
          });
        } catch (error) {
          if (error.code !== 11000) {
            logger.error('Error creating absent record:', error);
          }
        }
      }
    }
  }

  /**
   * Manual check-in for a device
   */
  async manualCheckIn(classScheduleId, deviceId, userId, notes = '') {
    const classSchedule = await ClassSchedule.findById(classScheduleId);
    if (!classSchedule) {
      throw new Error('Class schedule not found');
    }

    const now = new Date();
    const sessionDate = new Date(now);
    sessionDate.setHours(0, 0, 0, 0);

    const record = await AttendanceRecord.findOneAndUpdate(
      { classScheduleId, deviceId, sessionDate },
      {
        $set: {
          status: 'present',
          checkInTime: now,
          source: 'manual',
          modifiedBy: userId,
          notes,
          expectedMinutes: classSchedule.schedule.durationMinutes
        },
        $setOnInsert: {
          organizationId: classSchedule.organizationId
        }
      },
      { upsert: true, new: true }
    );

    await Log.create({
      type: 'attendance',
      message: `Manual check-in recorded for device`,
      deviceId,
      details: { classScheduleId, userId, notes },
      organizationId: classSchedule.organizationId
    });

    return record;
  }

  /**
   * Mark attendance as excused
   */
  async markExcused(classScheduleId, deviceId, sessionDate, userId, reason) {
    const record = await AttendanceRecord.findOneAndUpdate(
      { classScheduleId, deviceId, sessionDate },
      {
        $set: {
          status: 'excused',
          notes: reason,
          modifiedBy: userId,
          source: 'manual'
        }
      },
      { new: true }
    );

    return record;
  }

  /**
   * Get attendance summary for a class
   */
  async getClassAttendanceSummary(classScheduleId, startDate, endDate) {
    const summary = await AttendanceRecord.aggregate([
      {
        $match: {
          classScheduleId: new (require('mongoose').Types.ObjectId)(classScheduleId),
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

    const totalSessions = await AttendanceRecord.distinct('sessionDate', {
      classScheduleId,
      sessionDate: { $gte: startDate, $lte: endDate }
    });

    return {
      summary: summary.reduce((acc, s) => ({ ...acc, [s._id]: s.count }), {}),
      totalSessions: totalSessions.length
    };
  }

  /**
   * Generate weekly attendance report
   */
  async generateWeeklyReport(classScheduleId, weekStart) {
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekEnd.getDate() + 7);

    const records = await AttendanceRecord.find({
      classScheduleId,
      sessionDate: { $gte: weekStart, $lt: weekEnd }
    })
      .populate('deviceId', 'name deviceId')
      .sort({ sessionDate: 1 })
      .lean();

    const classSchedule = await ClassSchedule.findById(classScheduleId)
      .populate('instructor', 'username email')
      .populate('labId', 'name')
      .lean();

    // Group by date
    const byDate = {};
    for (const record of records) {
      const dateKey = record.sessionDate.toISOString().split('T')[0];
      if (!byDate[dateKey]) byDate[dateKey] = [];
      byDate[dateKey].push(record);
    }

    return {
      classSchedule,
      weekStart,
      weekEnd,
      records,
      byDate,
      statistics: this.calculateStatistics(records)
    };
  }

  /**
   * Calculate attendance statistics
   */
  calculateStatistics(records) {
    const total = records.length;
    if (total === 0) return { presentRate: 0, lateRate: 0, absentRate: 0 };

    const counts = records.reduce((acc, r) => {
      acc[r.status] = (acc[r.status] || 0) + 1;
      return acc;
    }, {});

    return {
      total,
      present: counts.present || 0,
      late: counts.late || 0,
      absent: counts.absent || 0,
      excused: counts.excused || 0,
      presentRate: Math.round(((counts.present || 0) / total) * 100),
      lateRate: Math.round(((counts.late || 0) / total) * 100),
      absentRate: Math.round(((counts.absent || 0) / total) * 100)
    };
  }

  // Helper methods
  addMinutes(timeStr, minutes) {
    const [h, m] = timeStr.split(':').map(Number);
    const totalMins = h * 60 + m + minutes;
    return `${String(Math.floor(totalMins / 60) % 24).padStart(2, '0')}:${String(totalMins % 60).padStart(2, '0')}`;
  }

  subtractMinutes(timeStr, minutes) {
    const [h, m] = timeStr.split(':').map(Number);
    let totalMins = h * 60 + m - minutes;
    if (totalMins < 0) totalMins += 24 * 60;
    return `${String(Math.floor(totalMins / 60) % 24).padStart(2, '0')}:${String(totalMins % 60).padStart(2, '0')}`;
  }
}

module.exports = new AttendanceService();
