/**
 * Notification Model
 * Stores user-facing notifications (alerts, system events, command results, etc.)
 */
const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema({
  // Who receives this notification
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  // Or broadcast to all users of a role
  targetRole: { type: String, enum: ['admin', 'teacher', 'assistant', 'superadmin', null], default: null },
  // Organization scoping (multi-tenancy)
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', default: null },

  // Notification content
  title: { type: String, required: true, maxlength: 200 },
  message: { type: String, required: true, maxlength: 2000 },
  type: {
    type: String,
    enum: ['info', 'warning', 'error', 'success', 'system', 'command', 'security', 'device'],
    default: 'info'
  },
  // Optional link for actionable notifications
  actionUrl: { type: String, default: null },
  // Related entity
  relatedEntity: {
    type: { type: String, enum: ['device', 'user', 'command', 'broadcast', 'session', null], default: null },
    id: { type: mongoose.Schema.Types.ObjectId, default: null }
  },

  // State
  read: { type: Boolean, default: false, index: true },
  dismissed: { type: Boolean, default: false },
  
  // Metadata
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} }
}, {
  timestamps: true
});

// Compound indexes for efficient queries
notificationSchema.index({ userId: 1, read: 1, createdAt: -1 });
notificationSchema.index({ targetRole: 1, createdAt: -1 });
// Auto-delete after 30 days
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

// Static helper to create and return a notification
notificationSchema.statics.notify = async function(data) {
  return this.create(data);
};

// Static helper to get unread count for a user
notificationSchema.statics.unreadCount = async function(userId, role) {
  const query = {
    read: false,
    dismissed: false,
    $or: [
      { userId },
      { targetRole: role },
      { targetRole: null, userId: null } // broadcast to all
    ]
  };
  return this.countDocuments(query);
};

module.exports = mongoose.model('Notification', notificationSchema);
