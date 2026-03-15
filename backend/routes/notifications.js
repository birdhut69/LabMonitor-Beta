const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/jwtAuth');
const Notification = require('../models/Notification');
const logger = require('../utils/logger');

// GET /api/notifications — list notifications for the current user
router.get('/', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?._id;
    const role = req.user?.role;
    const { read, type, limit = 50, offset = 0 } = req.query;

    const query = {
      $or: [
        { userId },
        { targetRole: role },
        { targetRole: null, userId: null } // broadcast to all
      ],
      dismissed: false
    };

    if (read === 'true') query.read = true;
    if (read === 'false') query.read = false;
    if (type) query.type = type;

    const [notifications, total, unreadCount] = await Promise.all([
      Notification.find(query)
        .sort({ createdAt: -1 })
        .skip(Number(offset) || 0)
        .limit(Math.min(Number(limit) || 50, 100))
        .lean(),
      Notification.countDocuments(query),
      Notification.unreadCount(userId, role)
    ]);

    res.json({ notifications, total, unreadCount });
  } catch (err) {
    logger.error({ error: err }, 'Failed to fetch notifications');
    res.status(500).json({ error: 'Failed to fetch notifications' });
  }
});

// GET /api/notifications/unread-count — lightweight unread count
router.get('/unread-count', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?._id;
    const role = req.user?.role;
    const count = await Notification.unreadCount(userId, role);
    res.json({ unreadCount: count });
  } catch (err) {
    res.status(500).json({ error: 'Failed to get unread count' });
  }
});

// POST /api/notifications — create a notification (admin only)
router.post('/', requireAuth, async (req, res) => {
  try {
    if (!['admin', 'superadmin'].includes(req.user?.role)) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { title, message, type, targetRole, userId, actionUrl, metadata } = req.body;
    if (!title || !message) {
      return res.status(400).json({ error: 'title and message are required' });
    }

    const notification = await Notification.create({
      title,
      message,
      type: type || 'info',
      targetRole: targetRole || null,
      userId: userId || null,
      actionUrl,
      metadata
    });

    res.status(201).json({ notification });
  } catch (err) {
    logger.error({ error: err }, 'Failed to create notification');
    res.status(500).json({ error: 'Failed to create notification' });
  }
});

// PATCH /api/notifications/:id/read — mark a single notification as read
router.patch('/:id/read', requireAuth, async (req, res) => {
  try {
    const notification = await Notification.findByIdAndUpdate(
      req.params.id,
      { read: true },
      { new: true }
    );
    if (!notification) return res.status(404).json({ error: 'Notification not found' });
    res.json({ notification });
  } catch (err) {
    res.status(500).json({ error: 'Failed to mark notification as read' });
  }
});

// POST /api/notifications/mark-all-read — mark all notifications as read for user
router.post('/mark-all-read', requireAuth, async (req, res) => {
  try {
    const userId = req.user?.id || req.user?._id;
    const role = req.user?.role;

    const result = await Notification.updateMany(
      {
        read: false,
        $or: [
          { userId },
          { targetRole: role },
          { targetRole: null, userId: null }
        ]
      },
      { read: true }
    );

    res.json({ modifiedCount: result.modifiedCount });
  } catch (err) {
    res.status(500).json({ error: 'Failed to mark all as read' });
  }
});

// DELETE /api/notifications/:id — dismiss a notification
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const notification = await Notification.findByIdAndUpdate(
      req.params.id,
      { dismissed: true },
      { new: true }
    );
    if (!notification) return res.status(404).json({ error: 'Notification not found' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to dismiss notification' });
  }
});

module.exports = router;
