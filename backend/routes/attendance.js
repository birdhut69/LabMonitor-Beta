/**
 * Attendance API Routes
 * Endpoints for class scheduling and attendance management
 */

const express = require('express');
const router = express.Router();
const { body, param, query, validationResult } = require('express-validator');
const { authenticate, requireRole } = require('../middleware/auth');
const { requireOrganization } = require('../middleware/organization');
const ClassSchedule = require('../models/ClassSchedule');
const AttendanceRecord = require('../models/AttendanceRecord');
const attendanceService = require('../services/attendanceService');
const logger = require('../utils/logger');

// All routes require authentication and organization context
router.use(authenticate);
router.use(requireOrganization);

// ========== CLASS SCHEDULE ROUTES ==========

/**
 * GET /api/attendance/schedules
 * List all class schedules for the organization
 */
router.get('/schedules', async (req, res) => {
  try {
    const { labId, status, instructor } = req.query;
    const query = { organizationId: req.organization._id };

    if (labId) query.labId = labId;
    if (status) query.status = status;
    if (instructor) query.instructor = instructor;

    const schedules = await ClassSchedule.find(query)
      .populate('labId', 'name')
      .populate('instructor', 'username email')
      .sort({ 'schedule.startTime': 1 })
      .lean();

    res.json({
      success: true,
      data: schedules
    });
  } catch (error) {
    logger.error('Error fetching schedules:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch schedules' });
  }
});

/**
 * POST /api/attendance/schedules
 * Create a new class schedule
 */
router.post('/schedules', [
  requireRole('admin', 'teacher'),
  body('name').notEmpty().trim(),
  body('labId').isMongoId(),
  body('schedule.startTime').matches(/^([01]\d|2[0-3]):([0-5]\d)$/),
  body('schedule.endTime').matches(/^([01]\d|2[0-3]):([0-5]\d)$/),
  body('schedule.daysOfWeek').isArray({ min: 1 }),
  body('schedule.effectiveFrom').isISO8601()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const scheduleData = {
      ...req.body,
      organizationId: req.organization._id,
      instructor: req.user._id
    };

    // Calculate duration
    const [startH, startM] = scheduleData.schedule.startTime.split(':').map(Number);
    const [endH, endM] = scheduleData.schedule.endTime.split(':').map(Number);
    scheduleData.schedule.durationMinutes = (endH * 60 + endM) - (startH * 60 + startM);

    const schedule = new ClassSchedule(scheduleData);
    await schedule.save();

    res.status(201).json({
      success: true,
      data: schedule
    });
  } catch (error) {
    logger.error('Error creating schedule:', error);
    res.status(500).json({ success: false, error: 'Failed to create schedule' });
  }
});

/**
 * GET /api/attendance/schedules/:id
 * Get a specific class schedule
 */
router.get('/schedules/:id', [
  param('id').isMongoId()
], async (req, res) => {
  try {
    const schedule = await ClassSchedule.findOne({
      _id: req.params.id,
      organizationId: req.organization._id
    })
      .populate('labId', 'name description')
      .populate('instructor', 'username email')
      .populate('enrolledDevices', 'name deviceId');

    if (!schedule) {
      return res.status(404).json({ success: false, error: 'Schedule not found' });
    }

    res.json({
      success: true,
      data: schedule
    });
  } catch (error) {
    logger.error('Error fetching schedule:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch schedule' });
  }
});

/**
 * PUT /api/attendance/schedules/:id
 * Update a class schedule
 */
router.put('/schedules/:id', [
  requireRole('admin', 'teacher'),
  param('id').isMongoId()
], async (req, res) => {
  try {
    const schedule = await ClassSchedule.findOne({
      _id: req.params.id,
      organizationId: req.organization._id
    });

    if (!schedule) {
      return res.status(404).json({ success: false, error: 'Schedule not found' });
    }

    // Only admin or the instructor can edit
    if (req.user.role !== 'admin' && !schedule.instructor.equals(req.user._id)) {
      return res.status(403).json({ success: false, error: 'Not authorized' });
    }

    const allowedFields = [
      'name', 'description', 'schedule', 'attendanceSettings',
      'enrolledDevices', 'status'
    ];

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        schedule[field] = req.body[field];
      }
    }

    await schedule.save();

    res.json({
      success: true,
      data: schedule
    });
  } catch (error) {
    logger.error('Error updating schedule:', error);
    res.status(500).json({ success: false, error: 'Failed to update schedule' });
  }
});

/**
 * DELETE /api/attendance/schedules/:id
 * Delete a class schedule
 */
router.delete('/schedules/:id', [
  requireRole('admin'),
  param('id').isMongoId()
], async (req, res) => {
  try {
    const result = await ClassSchedule.deleteOne({
      _id: req.params.id,
      organizationId: req.organization._id
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, error: 'Schedule not found' });
    }

    res.json({
      success: true,
      message: 'Schedule deleted'
    });
  } catch (error) {
    logger.error('Error deleting schedule:', error);
    res.status(500).json({ success: false, error: 'Failed to delete schedule' });
  }
});

/**
 * GET /api/attendance/schedules/active/now
 * Get currently active classes
 */
router.get('/active/now', async (req, res) => {
  try {
    const { labId } = req.query;
    const activeClasses = await ClassSchedule.findActiveClassesForLab(
      labId,
      new Date(),
      req.organization._id
    );

    res.json({
      success: true,
      data: activeClasses
    });
  } catch (error) {
    logger.error('Error fetching active classes:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch active classes' });
  }
});

// ========== ATTENDANCE RECORD ROUTES ==========

/**
 * GET /api/attendance/records
 * List attendance records with filters
 */
router.get('/records', [
  query('classScheduleId').optional().isMongoId(),
  query('deviceId').optional().isMongoId(),
  query('startDate').optional().isISO8601(),
  query('endDate').optional().isISO8601(),
  query('status').optional().isIn(['present', 'late', 'absent', 'excused', 'early-leave'])
], async (req, res) => {
  try {
    const { classScheduleId, deviceId, startDate, endDate, status, page = 1, limit = 50 } = req.query;
    const query = { organizationId: req.organization._id };

    if (classScheduleId) query.classScheduleId = classScheduleId;
    if (deviceId) query.deviceId = deviceId;
    if (status) query.status = status;

    if (startDate || endDate) {
      query.sessionDate = {};
      if (startDate) query.sessionDate.$gte = new Date(startDate);
      if (endDate) query.sessionDate.$lte = new Date(endDate);
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const [records, total] = await Promise.all([
      AttendanceRecord.find(query)
        .populate('classScheduleId', 'name')
        .populate('deviceId', 'name deviceId')
        .sort({ sessionDate: -1, checkInTime: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .lean(),
      AttendanceRecord.countDocuments(query)
    ]);

    res.json({
      success: true,
      data: records,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit))
      }
    });
  } catch (error) {
    logger.error('Error fetching attendance records:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch records' });
  }
});

/**
 * POST /api/attendance/check-in
 * Manual check-in for a device
 */
router.post('/check-in', [
  requireRole('admin', 'teacher'),
  body('classScheduleId').isMongoId(),
  body('deviceId').isMongoId(),
  body('notes').optional().trim()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const { classScheduleId, deviceId, notes } = req.body;
    const record = await attendanceService.manualCheckIn(
      classScheduleId,
      deviceId,
      req.user._id,
      notes
    );

    res.json({
      success: true,
      data: record
    });
  } catch (error) {
    logger.error('Error recording check-in:', error);
    res.status(500).json({ success: false, error: 'Failed to record check-in' });
  }
});

/**
 * Mark attendance as excused
 */
router.post('/mark-excused', [
  requireRole('admin', 'teacher'),
  body('classScheduleId').isMongoId(),
  body('deviceId').isMongoId(),
  body('sessionDate').isISO8601(),
  body('reason').notEmpty().trim()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const { classScheduleId, deviceId, sessionDate, reason } = req.body;
    const record = await attendanceService.markExcused(
      classScheduleId,
      deviceId,
      new Date(sessionDate),
      req.user._id,
      reason
    );

    if (!record) {
      return res.status(404).json({ success: false, error: 'Record not found' });
    }

    res.json({
      success: true,
      data: record
    });
  } catch (error) {
    logger.error('Error marking excused:', error);
    res.status(500).json({ success: false, error: 'Failed to mark attendance as excused' });
  }
});

/**
 * Get attendance summary for a class
 */
router.get('/summary/:classScheduleId', [
  param('classScheduleId').isMongoId(),
  query('startDate').optional().isISO8601(),
  query('endDate').optional().isISO8601()
], async (req, res) => {
  try {
    const startDate = req.query.startDate ? new Date(req.query.startDate) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const endDate = req.query.endDate ? new Date(req.query.endDate) : new Date();

    const summary = await attendanceService.getClassAttendanceSummary(
      req.params.classScheduleId,
      startDate,
      endDate
    );

    res.json({
      success: true,
      data: summary
    });
  } catch (error) {
    logger.error('Error fetching summary:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch summary' });
  }
});

/**
 * GET /api/attendance/report/weekly/:classScheduleId
 * Get weekly attendance report
 */
router.get('/report/weekly/:classScheduleId', [
  param('classScheduleId').isMongoId(),
  query('weekStart').isISO8601()
], async (req, res) => {
  try {
    const weekStart = new Date(req.query.weekStart);
    const report = await attendanceService.generateWeeklyReport(
      req.params.classScheduleId,
      weekStart
    );

    res.json({
      success: true,
      data: report
    });
  } catch (error) {
    logger.error('Error generating report:', error);
    res.status(500).json({ success: false, error: 'Failed to generate report' });
  }
});

/**
 * GET /api/attendance/device/:deviceId
 * Get attendance history for a specific device
 */
router.get('/device/:deviceId', [
  param('deviceId').isMongoId(),
  query('limit').optional().isInt({ min: 1, max: 100 })
], async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 30;

    const records = await AttendanceRecord.find({
      deviceId: req.params.deviceId,
      organizationId: req.organization._id
    })
      .populate('classScheduleId', 'name')
      .sort({ sessionDate: -1 })
      .limit(limit)
      .lean();

    // Calculate statistics
    const stats = attendanceService.calculateStatistics(records);

    res.json({
      success: true,
      data: {
        records,
        statistics: stats
      }
    });
  } catch (error) {
    logger.error('Error fetching device attendance:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch attendance' });
  }
});

module.exports = router;
