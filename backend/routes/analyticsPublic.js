const express = require('express');
const router = express.Router();
const Command = require('../models/Command');
const Log = require('../models/Log');
const Screenshot = require('../models/Screenshot');
const Device = require('../models/Device');
const User = require('../models/User');
const logger = require('../utils/logger');

function parseDays(q) {
  const days = parseInt(q, 10);
  return Number.isFinite(days) && days > 0 ? days : 30;
}

// Public overview - limited, non-identifying metrics suitable for UI dashboards
router.get('/overview', async (req, res) => {
  try {
    const days = parseDays(req.query.days || '30');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const [commandCount, screenshotCount, errorCount, totalDevices, onlineDevices, examModeDevices, activeUsers, totalUsers] = await Promise.all([
      Command.countDocuments({ createdAt: { $gte: since } }),
      Screenshot.countDocuments({ createdAt: { $gte: since } }),
      Log.countDocuments({ type: 'error', createdAt: { $gte: since } }),
      Device.countDocuments({}),
      Device.countDocuments({ isOnline: true }),
      Device.countDocuments({ examMode: true }),
      User.countDocuments({ lastLogin: { $gte: since } }),
      User.countDocuments({})
    ]);

    // Compute daily active users (DAU) from audit logs or commands
    let dau = [];
    try {
      const AuditLog = require('../models/AuditLog');
      const dauAgg = await AuditLog.aggregate([
        { $match: { timestamp: { $gte: since } } },
        { $project: { day: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } }, user: '$userId' } },
        { $group: { _id: '$day', users: { $addToSet: '$user' }, events: { $sum: 1 } } },
        { $project: { _id: 0, date: '$_id', users: { $size: '$users' }, events: 1 } },
        { $sort: { date: -1 } },
        { $limit: days }
      ]).exec();
      dau = dauAgg || [];
    } catch (e) {
      // AuditLog may not exist, generate placeholder
      for (let i = 0; i < Math.min(days, 7); i++) {
        const d = new Date(Date.now() - i * 86400000);
        dau.push({ date: d.toISOString().split('T')[0], users: 0, events: 0 });
      }
    }

    const totalEvents = commandCount + screenshotCount + errorCount;
    const successfulEvents = commandCount + screenshotCount;
    const overallSuccessRate = totalEvents > 0 ? Math.round((successfulEvents / totalEvents) * 1000) / 10 : 100;

    res.json({ success: true, data: {
      totalEvents,
      commands: commandCount,
      screenshots: screenshotCount,
      errors: errorCount,
      successfulEvents,
      overallSuccessRate,
      mau: activeUsers,
      totalUsers,
      dau,
      deviceStats: {
        total: totalDevices,
        online: onlineDevices,
        offline: totalDevices - onlineDevices,
        examMode: examModeDevices,
        attention: 0
      },
      since: since.toISOString()
    } });
  } catch (err) {
    logger.error('Public analytics overview error:', { error: err && err.message ? err.message : err });
    res.status(500).json({ success: false, error: 'Failed to compute overview' });
  }
});

// Public features - top commands (counts only)
router.get('/features', async (req, res) => {
  try {
    const days = parseDays(req.query.days || '30');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const agg = await Command.aggregate([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: '$command', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 50 }
    ]).exec();

    const features = agg.map(a => ({ name: a._id, count: a.count }));
    res.json({ success: true, data: { features } });
  } catch (err) {
    logger.error('Public analytics features error:', { error: err && err.message ? err.message : err });
    res.status(500).json({ success: false, error: 'Failed to compute features' });
  }
});

// Public errors - aggregated error counts by day and top messages
router.get('/errors', async (req, res) => {
  try {
    const days = parseDays(req.query.days || '30');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const agg = await Log.aggregate([
      { $match: { type: 'error', createdAt: { $gte: since } } },
      { $project: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } } } },
      { $group: { _id: '$day', count: { $sum: 1 } } },
      { $sort: { _id: 1 } }
    ]).exec();

    const errorRates = agg.map(a => ({ day: a._id, count: a.count }));

    const common = await Log.aggregate([
      { $match: { type: 'error', createdAt: { $gte: since } } },
      { $group: { _id: '$message', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 20 }
    ]).exec();

    const commonErrors = common.map(c => ({ message: c._id, count: c.count }));

    res.json({ success: true, data: { errorRates, commonErrors } });
  } catch (err) {
    logger.error('Public analytics errors error:', { error: err && err.message ? err.message : err });
    res.status(500).json({ success: false, error: 'Failed to compute errors' });
  }
});

// Public users - return empty list (user details require admin auth)
// This endpoint exists for compatibility with frontend but doesn't expose user data publicly
router.get('/users', async (req, res) => {
  try {
    // For public access, return minimal aggregated stats without identifying info
    const User = require('../models/User');
    const days = parseDays(req.query.days || '30');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    
    const activeCount = await User.countDocuments({ lastLogin: { $gte: since } });
    const totalCount = await User.countDocuments({});
    
    res.json({ 
      success: true, 
      data: { 
        users: [], // Don't expose user details publicly
        summary: {
          activeUsers: activeCount,
          totalUsers: totalCount
        }
      } 
    });
  } catch (err) {
    logger.error('Public analytics users error:', { error: err && err.message ? err.message : err });
    res.status(500).json({ success: false, error: 'Failed to fetch user stats' });
  }
});

module.exports = router;
