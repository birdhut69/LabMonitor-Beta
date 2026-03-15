/**
 * Class Schedule Routes
 * API endpoints for managing class schedules and timetables
 */

const express = require('express');
const router = express.Router();
const { protect, restrictTo } = require('../middleware/auth');
const ClassSchedule = require('../models/ClassSchedule');
const logger = require('../utils/logger');

// All routes require authentication
router.use(protect);

// GET /api/class-schedule - List all schedules for the organization
router.get('/', async (req, res) => {
  try {
    const query = {};
    
    // Organization scoping
    if (req.user.organizationId && req.user.role !== 'superadmin') {
      query.organizationId = req.user.organizationId;
    }
    
    // Optional filters
    if (req.query.labId) query.labId = req.query.labId;
    if (req.query.status) query.status = req.query.status;
    if (req.query.dayOfWeek) query['schedule.dayOfWeek'] = parseInt(req.query.dayOfWeek);
    
    const schedules = await ClassSchedule.find(query)
      .sort({ 'schedule.dayOfWeek': 1, 'schedule.startTime': 1 })
      .populate('labId', 'name')
      .populate('createdBy', 'username')
      .lean();
    
    res.json({ success: true, data: schedules });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch class schedules');
    res.status(500).json({ success: false, error: 'Failed to fetch schedules' });
  }
});

// GET /api/class-schedule/:id - Get single schedule
router.get('/:id', async (req, res) => {
  try {
    const schedule = await ClassSchedule.findById(req.params.id)
      .populate('labId', 'name')
      .populate('createdBy', 'username');
    
    if (!schedule) {
      return res.status(404).json({ success: false, error: 'Schedule not found' });
    }
    
    // Check organization access
    if (req.user.organizationId && 
        req.user.role !== 'superadmin' &&
        schedule.organizationId?.toString() !== req.user.organizationId?.toString()) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    
    res.json({ success: true, data: schedule });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch schedule');
    res.status(500).json({ success: false, error: 'Failed to fetch schedule' });
  }
});

// POST /api/class-schedule - Create new schedule
router.post('/', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const { labId, className, instructorName, schedule, attendanceSettings } = req.body;
    
    if (!labId || !className || !schedule) {
      return res.status(400).json({ 
        success: false, 
        error: 'labId, className, and schedule are required' 
      });
    }
    
    const newSchedule = new ClassSchedule({
      labId,
      className,
      instructorName,
      schedule,
      attendanceSettings,
      organizationId: req.user.organizationId,
      createdBy: req.user._id,
      status: 'active'
    });
    
    await newSchedule.save();
    logger.info({ scheduleId: newSchedule._id, className }, 'Class schedule created');
    
    res.status(201).json({ success: true, data: newSchedule });
  } catch (error) {
    logger.error({ error }, 'Failed to create schedule');
    res.status(500).json({ success: false, error: 'Failed to create schedule' });
  }
});

// PUT /api/class-schedule/:id - Update schedule
router.put('/:id', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const schedule = await ClassSchedule.findById(req.params.id);
    
    if (!schedule) {
      return res.status(404).json({ success: false, error: 'Schedule not found' });
    }
    
    // Check organization access
    if (req.user.organizationId && 
        req.user.role !== 'superadmin' &&
        schedule.organizationId?.toString() !== req.user.organizationId?.toString()) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    
    const updates = req.body;
    Object.assign(schedule, updates);
    await schedule.save();
    
    logger.info({ scheduleId: schedule._id }, 'Class schedule updated');
    res.json({ success: true, data: schedule });
  } catch (error) {
    logger.error({ error }, 'Failed to update schedule');
    res.status(500).json({ success: false, error: 'Failed to update schedule' });
  }
});

// DELETE /api/class-schedule/:id - Delete schedule
router.delete('/:id', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const schedule = await ClassSchedule.findById(req.params.id);
    
    if (!schedule) {
      return res.status(404).json({ success: false, error: 'Schedule not found' });
    }
    
    // Check organization access
    if (req.user.organizationId && 
        req.user.role !== 'superadmin' &&
        schedule.organizationId?.toString() !== req.user.organizationId?.toString()) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    
    await schedule.deleteOne();
    logger.info({ scheduleId: req.params.id }, 'Class schedule deleted');
    
    res.json({ success: true, message: 'Schedule deleted' });
  } catch (error) {
    logger.error({ error }, 'Failed to delete schedule');
    res.status(500).json({ success: false, error: 'Failed to delete schedule' });
  }
});

// POST /api/class-schedule/:id/activate - Activate schedule
router.post('/:id/activate', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const schedule = await ClassSchedule.findByIdAndUpdate(
      req.params.id,
      { status: 'active' },
      { new: true }
    );
    
    if (!schedule) {
      return res.status(404).json({ success: false, error: 'Schedule not found' });
    }
    
    res.json({ success: true, data: schedule });
  } catch (error) {
    logger.error({ error }, 'Failed to activate schedule');
    res.status(500).json({ success: false, error: 'Failed to activate schedule' });
  }
});

// POST /api/class-schedule/:id/deactivate - Deactivate schedule
router.post('/:id/deactivate', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const schedule = await ClassSchedule.findByIdAndUpdate(
      req.params.id,
      { status: 'inactive' },
      { new: true }
    );
    
    if (!schedule) {
      return res.status(404).json({ success: false, error: 'Schedule not found' });
    }
    
    res.json({ success: true, data: schedule });
  } catch (error) {
    logger.error({ error }, 'Failed to deactivate schedule');
    res.status(500).json({ success: false, error: 'Failed to deactivate schedule' });
  }
});

module.exports = router;
