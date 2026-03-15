const express = require('express');
const router = express.Router();
const Device = require('../models/Device');
const ExamService = require('../services/ExamService');
const UsageTracker = require('../utils/usageTracker');
const { protect, restrictTo, requireMinRole } = require('../middleware/auth');
const logger = require('../utils/logger');
const mongoose = require('mongoose');

// All routes require authentication
router.use(protect);

function dbNotReady(res) {
  if (mongoose.connection.readyState !== 1) {
    res.status(503).json({ success: false, error: 'Database not ready' });
    return true;
  }
  return false;
}

// POST /api/exam/toggle - Toggle exam mode ON/OFF for all devices (teacher+)
router.post('/toggle', requireMinRole('teacher'), async (req, res) => {
  if (dbNotReady(res)) return;
  const { enabled, examName = 'Exam Mode', instructor = 'Lab Assistant', course = 'General', settings = {} } = req.body;
  
  try {
    // Build query with organization scoping for multi-tenancy
    const query = {};
    if (req.user && req.user.organizationId && req.user.role !== 'superadmin') {
      query.organizationId = req.user.organizationId;
    }
    
    // Get all devices (scoped to organization)
    const devices = await Device.find(query);
    
    if (devices.length === 0) {
      return res.status(400).json({ success: false, data: null, error: 'No devices found' });
    }

    const deviceIds = devices.map(d => d._id.toString());
    const userId = req.user?._id;
    let results;
    
    if (enabled) {
      // TURN ON EXAM MODE - Use ExamService
      const examConfig = {
        examName,
        ...settings
      };
      
      results = await ExamService.enableExamModeForMultiple(deviceIds, examConfig, userId);

      // Track exam mode start
      try {
        await UsageTracker.trackExamModeStart(
          userId,
          req.user?.username || instructor,
          deviceIds,
          req.session?.id
        );
      } catch (trackErr) {
        logger.warn('Failed to track exam mode start:', trackErr);
      }
    } else {
      // TURN OFF EXAM MODE - Use ExamService
      results = await ExamService.disableExamModeForMultiple(deviceIds, userId);

      // Track exam mode stop
      try {
        await UsageTracker.trackExamModeStop(
          userId,
          req.user?.username || instructor,
          0, // Duration not tracked in bulk toggle
          req.session?.id
        );
      } catch (trackErr) {
        logger.warn('Failed to track exam mode stop:', trackErr);
      }
    }

    const successCount = results.success.length;
    const action = enabled ? 'enabled' : 'disabled';

    res.json({
      success: true,
      data: {
        results,
        message: `Exam Mode ${action} on ${successCount}/${devices.length} devices`,
        examModeEnabled: enabled
      },
      error: null
    });
  } catch (error) {
    logger.error('Toggle exam mode error:', error);
    res.status(500).json({ success: false, data: null, error: 'Failed to toggle exam mode' });
  }
});

// GET /api/exam/status - Get current exam mode status
router.get('/status', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    
    // Build query with organization scoping for multi-tenancy
    const query = {};
    if (req.user && req.user.organizationId && req.user.role !== 'superadmin') {
      query.organizationId = req.user.organizationId;
    }
    
    // Get devices in exam mode (with organization scoping)
    const devicesInExam = await ExamService.getDevicesInExamMode(query.organizationId);
    const totalDevices = await Device.countDocuments(query);
    
    const status = {
      examModeEnabled: devicesInExam.length > 0,
      totalDevices,
      examModeDevices: devicesInExam.length,
      examName: devicesInExam.length > 0 ? devicesInExam[0].examName : null,
      examStartTime: devicesInExam.length > 0 ? devicesInExam[0].examStartTime : null,
      devices: devicesInExam
    };

    res.json({ success: true, data: { status }, error: null });
  } catch (error) {
    logger.error('Get exam status error:', error);
    res.status(500).json({ success: false, data: null, error: 'Failed to get exam status' });
  }
});

// GET /api/exam/statistics - Get exam statistics
router.get('/statistics', async (req, res) => {
  try {
    if (dbNotReady(res)) return;
    const stats = await ExamService.getStatistics();

    res.json({ 
      success: true, 
      data: {
        stats: {
          totalDevices: stats.totalDevices,
          examModeDevices: stats.activeExams,
          normalModeDevices: stats.totalDevices - stats.activeExams,
          examModePercentage: stats.percentage,
          averageDuration: Math.round(stats.averageDuration)
        }
      },
      error: null
    });
  } catch (error) {
    logger.error('Get exam statistics error:', error);
    res.status(500).json({ success: false, data: null, error: 'Failed to get exam statistics' });
  }
});

module.exports = router; 