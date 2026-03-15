const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Command = require('../models/Command');
const Log = require('../models/Log');
const Screenshot = require('../models/Screenshot');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const logger = require('../utils/logger');

function parseDays(q) {
  const days = parseInt(q, 10);
  return Number.isFinite(days) && days > 0 ? days : 30;
}

// GET /api/analytics/overview?days=30
router.get('/overview', async (req, res) => {
  try {
    const days = parseDays(req.query.days || '30');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    const [commandCount, screenshotCount, errorCount, activeUsers] = await Promise.all([
      Command.countDocuments({ createdAt: { $gte: since } }),
      Screenshot.countDocuments({ createdAt: { $gte: since } }),
      Log.countDocuments({ type: 'error', createdAt: { $gte: since } }),
      User.countDocuments({ lastLogin: { $gte: since } })
    ]);

    const data = {
      totalEvents: commandCount + screenshotCount + errorCount,
      commands: commandCount,
      screenshots: screenshotCount,
      errors: errorCount,
      activeUsers,
      since: since.toISOString()
    };

    res.json({ success: true, data });
  } catch (err) {
    logger.error('Analytics overview error:', { error: err && err.message ? err.message : err });
    res.status(500).json({ success: false, error: 'Failed to compute overview' });
  }
});

// GET /api/analytics/features?days=30
router.get('/features', async (req, res) => {
  try {
    const days = parseDays(req.query.days || '30');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    // Aggregate commands by name
    const agg = await Command.aggregate([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: '$command', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 50 }
    ]).exec();

    const features = agg.map(a => ({ name: a._id, count: a.count }));
    res.json({ success: true, data: { features } });
  } catch (err) {
    logger.error('Analytics features error:', { error: err && err.message ? err.message : err });
    res.status(500).json({ success: false, error: 'Failed to compute features' });
  }
});

// GET /api/analytics/users?limit=50&days=30
router.get('/users', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '50', 10) || 50, 500);
    const days = parseDays(req.query.days || '30');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    // Aggregate AuditLog for user activity in the time window
    const agg = await AuditLog.aggregate([
      { $match: { 'actor.type': 'user', timestamp: { $gte: since } } },
      { $group: {
        _id: '$actor.id',
        username: { $first: '$actor.username' },
        totalActions: { $sum: 1 },
        successfulActions: { $sum: { $cond: [
          { $or: [
            { $and: [ { $ifNull: [ '$action.statusCode', false ] }, { $gte: [ '$action.statusCode', 200 ] }, { $lt: [ '$action.statusCode', 400 ] } ] },
            { $eq: [ '$action.status', 'success' ] },
            { $eq: [ '$action.status', 'completed' ] }
          ] }, 1, 0
        ] } },
        eventTypes: { $addToSet: '$event' },
        lastActivity: { $max: '$timestamp' }
      }},
      { $sort: { totalActions: -1 } },
      { $limit: limit }
    ]).exec();

    // Normalize results and fill missing user metadata from User collection if available
    const userIds = agg.map(a => a._id).filter(Boolean);
    const usersMap = {};
    if (userIds.length) {
      const userDocs = await User.find({ _id: { $in: userIds } }).select('username email role lastLogin createdAt').lean();
      userDocs.forEach(u => { usersMap[String(u._id)] = u; });
    }

    const users = agg.map(row => {
      const id = String(row._id || '');
      const u = usersMap[id] || {};
      const total = row.totalActions || 0;
      const success = row.successfulActions || 0;
      const fail = Math.max(0, total - success);
      return {
        userId: id,
        username: row.username || u.username || (u.email ? u.email.split('@')[0] : id),
        email: u.email || null,
        role: u.role || 'user',
        totalActions: total,
        successfulActions: success,
        failedActions: fail,
        successRate: total > 0 ? Number(((success / total) * 100).toFixed(1)) : 0,
        eventTypes: row.eventTypes ? row.eventTypes.length : 0,
        uniqueEventTypesCount: row.eventTypes ? row.eventTypes.length : 0,
        lastActivity: row.lastActivity
      };
    });

    // If no audit activity found, fall back to listing recent users
    if ((!users || users.length === 0)) {
      const fallback = await User.find({})
        .select('username email role lastLogin createdAt')
        .sort({ lastLogin: -1 })
        .limit(limit)
        .lean();

      const mappedFallback = fallback.map(u => ({
        userId: String(u._id),
        username: u.username || (u.email ? u.email.split('@')[0] : String(u._id)),
        email: u.email || null,
        role: u.role || 'user',
        totalActions: 0,
        successfulActions: 0,
        failedActions: 0,
        successRate: 0,
        eventTypes: 0,
        uniqueEventTypesCount: 0,
        lastActivity: u.lastLogin || u.createdAt || null
      }));

      return res.json({ success: true, data: { users: mappedFallback } });
    }

    res.json({ success: true, data: { users } });
  } catch (err) {
    logger.error('Analytics users error:', { error: err && err.message ? err.message : err });
    res.status(500).json({ success: false, error: 'Failed to fetch users' });
  }
});

// GET /api/analytics/errors?groupBy=day&days=30
router.get('/errors', async (req, res) => {
  try {
    const days = parseDays(req.query.days || '30');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    // Group errors by day
    const agg = await Log.aggregate([
      { $match: { type: 'error', createdAt: { $gte: since } } },
      { $project: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } } } },
      { $group: { _id: '$day', count: { $sum: 1 } } },
      { $sort: { _id: 1 } }
    ]).exec();

    const errorRates = agg.map(a => ({ day: a._id, count: a.count }));

    // Top common error messages
    const common = await Log.aggregate([
      { $match: { type: 'error', createdAt: { $gte: since } } },
      { $group: { _id: '$message', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 20 }
    ]).exec();

    const commonErrors = common.map(c => ({ message: c._id, count: c.count }));

    res.json({ success: true, data: { errorRates, commonErrors } });
  } catch (err) {
    logger.error('Analytics errors error:', { error: err && err.message ? err.message : err });
    res.status(500).json({ success: false, error: 'Failed to compute errors' });
  }
});

// Timeline endpoint - fetch recent audit entries for a user
router.get('/timeline/:userId', async (req, res) => {
  try {
    const userId = req.params.userId;
    const limit = Math.min(parseInt(req.query.limit || '50', 10) || 50, 500);
    const timeline = await AuditLog.find({ 'actor.id': userId })
      .sort({ timestamp: -1 })
      .limit(limit)
      .lean();

    const mapped = timeline.map(t => ({
      eventType: t.event || t.action?.method || 'action',
      timestamp: t.timestamp,
      success: (t.action && typeof t.action.statusCode !== 'undefined') ? (t.action.statusCode >= 200 && t.action.statusCode < 400) : (t.action && (t.action.status === 'success' || t.action.status === 'completed')),
      metadata: {
        actor: t.actor,
        target: t.target,
        action: t.action,
        metadata: t.metadata
      }
    }));

    res.json({ success: true, data: { timeline: mapped } });
  } catch (err) {
    logger.error('Analytics timeline error:', { error: err && err.message ? err.message : err });
    res.status(500).json({ success: false, error: 'Failed to fetch timeline' });
  }
});

module.exports = router;
