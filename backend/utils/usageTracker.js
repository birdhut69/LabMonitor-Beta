const UsageMetric = require('../models/UsageMetric');
const logger = require('../utils/logger');
const { v4: uuidv4 } = require('uuid');

/**
 * Usage Tracker Utility
 * Helper class for manual usage tracking with specific context
 */
class UsageTracker {
  /**
   * Track a generic event
   */
  static async trackEvent(userId, username, eventType, metadata = {}, options = {}) {
    try {
      const eventCategory = this.getEventCategory(eventType);

      await UsageMetric.create({
        userId,
        username,
        eventType,
        eventCategory,
        resourceType: options.resourceType || null,
        resourceId: options.resourceId?.toString() || null,
        sessionId: options.sessionId || uuidv4(),
        metadata,
        success: options.success !== undefined ? options.success : true,
        ipAddress: options.ipAddress || null,
        userAgent: options.userAgent || null,
        timestamp: new Date()
      });
    } catch (error) {
      logger.error(`Failed to track event ${eventType}:`, error);
    }
  }

  /**
   * Track broadcast start
   */
  static async trackBroadcastStart(userId, username, broadcastId, deviceIds = [], sessionId = null) {
    try {
      await this.trackEvent(userId, username, 'broadcast_start', {
        broadcastId: broadcastId.toString(),
        deviceCount: deviceIds.length,
        deviceIds: deviceIds.map(id => id.toString())
      }, {
        resourceType: 'broadcast',
        resourceId: broadcastId,
        sessionId: sessionId || uuidv4()
      });
    } catch (error) {
      logger.error('Failed to track broadcast start:', error);
    }
  }

  /**
   * Track broadcast stop
   */
  static async trackBroadcastStop(userId, username, broadcastId, duration = 0, sessionId = null) {
    try {
      await this.trackEvent(userId, username, 'broadcast_stop', {
        broadcastId: broadcastId.toString(),
        duration // in seconds
      }, {
        resourceType: 'broadcast',
        resourceId: broadcastId,
        sessionId
      });
    } catch (error) {
      logger.error('Failed to track broadcast stop:', error);
    }
  }

  /**
   * Track broadcast error
   */
  static async trackBroadcastError(userId, username, broadcastId, error, sessionId = null) {
    try {
      await this.trackEvent(userId, username, 'broadcast_error', {
        broadcastId: broadcastId?.toString(),
        error: error.message || error.toString()
      }, {
        resourceType: 'broadcast',
        resourceId: broadcastId,
        sessionId,
        success: false
      });
    } catch (err) {
      logger.error('Failed to track broadcast error:', err);
    }
  }

  /**
   * Track screen view start
   */
  static async trackScreenViewStart(userId, username, deviceId, sessionId = null) {
    try {
      await this.trackEvent(userId, username, 'screen_view_start', {
        deviceId: deviceId.toString()
      }, {
        resourceType: 'device',
        resourceId: deviceId,
        sessionId: sessionId || uuidv4()
      });
    } catch (error) {
      logger.error('Failed to track screen view start:', error);
    }
  }

  /**
   * Track screen view stop
   */
  static async trackScreenViewStop(userId, username, deviceId, duration = 0, sessionId = null) {
    try {
      await this.trackEvent(userId, username, 'screen_view_stop', {
        deviceId: deviceId.toString(),
        duration // in seconds
      }, {
        resourceType: 'device',
        resourceId: deviceId,
        sessionId
      });
    } catch (error) {
      logger.error('Failed to track screen view stop:', error);
    }
  }

  /**
   * Track exam mode start
   */
  static async trackExamModeStart(userId, username, deviceIds = [], sessionId = null) {
    try {
      await this.trackEvent(userId, username, 'exam_mode_start', {
        deviceCount: deviceIds.length,
        deviceIds: deviceIds.map(id => id.toString())
      }, {
        resourceType: 'exam',
        sessionId: sessionId || uuidv4()
      });
    } catch (error) {
      logger.error('Failed to track exam mode start:', error);
    }
  }

  /**
   * Track exam mode stop
   */
  static async trackExamModeStop(userId, username, duration = 0, sessionId = null) {
    try {
      await this.trackEvent(userId, username, 'exam_mode_stop', {
        duration // in seconds
      }, {
        resourceType: 'exam',
        sessionId
      });
    } catch (error) {
      logger.error('Failed to track exam mode stop:', error);
    }
  }

  /**
   * Track device action (shutdown, restart, lock, etc.)
   */
  static async trackDeviceAction(userId, username, action, deviceId, success = true, sessionId = null) {
    try {
      await this.trackEvent(userId, username, 'device_action', {
        action,
        deviceId: deviceId.toString()
      }, {
        resourceType: 'device',
        resourceId: deviceId,
        success,
        sessionId
      });
    } catch (error) {
      logger.error('Failed to track device action:', error);
    }
  }

  /**
   * Get event category from event type
   */
  static getEventCategory(eventType) {
    const categoryMap = {
      login: 'authentication',
      logout: 'authentication',
      login_failed: 'authentication',
      mfa_enabled: 'authentication',
      mfa_disabled: 'authentication',
      device_view: 'device',
      device_action: 'device',
      device_created: 'device',
      device_updated: 'device',
      device_deleted: 'device',
      broadcast_start: 'broadcast',
      broadcast_stop: 'broadcast',
      broadcast_error: 'broadcast',
      broadcast_join: 'broadcast',
      broadcast_leave: 'broadcast',
      screen_view_start: 'screen_view',
      screen_view_stop: 'screen_view',
      screen_view_error: 'screen_view',
      exam_mode_start: 'exam',
      exam_mode_stop: 'exam',
      exam_mode_error: 'exam',
      command_send: 'command',
      command_execute: 'command',
      command_error: 'command',
      screenshot_capture: 'admin',
      screenshot_view: 'admin',
      screenshot_delete: 'admin',
      lab_created: 'admin',
      lab_updated: 'admin',
      lab_deleted: 'admin',
      user_created: 'admin',
      user_updated: 'admin',
      user_deleted: 'admin',
      settings_update: 'settings',
      api_call: 'settings',
      error: 'error'
    };
    return categoryMap[eventType] || 'settings';
  }
}

module.exports = UsageTracker;
