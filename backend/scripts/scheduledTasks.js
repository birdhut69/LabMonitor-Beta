/**
 * Scheduled Tasks
 * Automated cron jobs for maintenance tasks
 */

const cron = require('node-cron');
const logger = require('../utils/logger');
const { createBackup, cleanupOldBackups } = require('./backup');

/**
 * Schedule database backups
 * Runs daily at 2:00 AM
 */
function scheduleBackups() {
  const enabled = process.env.BACKUP_ENABLED !== 'false';
  
  if (!enabled) {
    logger.info('Database backups are disabled');
    return;
  }
  
  // Schedule: every day at 2:00 AM
  const schedule = process.env.BACKUP_SCHEDULE || '0 2 * * *';
  
  cron.schedule(schedule, async () => {
    logger.info('Starting scheduled database backup');
    
    try {
      const result = await createBackup();
      logger.info({ backup: result }, 'Scheduled backup completed successfully');
    } catch (error) {
      logger.error({ error }, 'Scheduled backup failed');
    }
  });
  
  logger.info({ schedule }, 'Database backup scheduled');
}

/**
 * Schedule backup cleanup
 * Runs weekly on Sunday at 3:00 AM
 */
function scheduleBackupCleanup() {
  const enabled = process.env.BACKUP_ENABLED !== 'false';
  
  if (!enabled) {
    return;
  }
  
  // Schedule: every Sunday at 3:00 AM
  const schedule = process.env.BACKUP_CLEANUP_SCHEDULE || '0 3 * * 0';
  
  cron.schedule(schedule, async () => {
    logger.info('Starting scheduled backup cleanup');
    
    try {
      const result = await cleanupOldBackups();
      logger.info({ deletedCount: result.deletedCount }, 'Scheduled backup cleanup completed');
    } catch (error) {
      logger.error({ error }, 'Scheduled backup cleanup failed');
    }
  });
  
  logger.info({ schedule }, 'Backup cleanup scheduled');
}

/**
 * Schedule screenshot cleanup
 * Runs daily at 1:00 AM
 */
function scheduleScreenshotCleanup() {
  const fs = require('fs').promises;
  const path = require('path');
  
  // Schedule: every day at 1:00 AM
  const schedule = process.env.SCREENSHOT_CLEANUP_SCHEDULE || '0 1 * * *';
  
  cron.schedule(schedule, async () => {
    logger.info('Starting scheduled screenshot cleanup');
    
    try {
      const screenshotDir = process.env.SCREENSHOTS_DIR || './uploads/screenshots';
      const retentionMs = parseInt(process.env.SCREENSHOT_RETENTION_MS) || 7 * 24 * 60 * 60 * 1000; // 7 days
      const cutoffTime = Date.now() - retentionMs;
      
      const files = await fs.readdir(screenshotDir);
      let deletedCount = 0;
      
      for (const file of files) {
        const filePath = path.join(screenshotDir, file);
        const stats = await fs.stat(filePath);
        
        if (stats.mtimeMs < cutoffTime) {
          await fs.unlink(filePath);
          deletedCount++;
        }
      }
      
      logger.info({ deletedCount }, 'Scheduled screenshot cleanup completed');
    } catch (error) {
      logger.error({ error }, 'Scheduled screenshot cleanup failed');
    }
  });
  
  logger.info({ schedule }, 'Screenshot cleanup scheduled');
}

/**
 * Schedule device status check
 * Runs every 5 minutes to mark offline devices
 */
function scheduleDeviceStatusCheck() {
  const Device = require('../models/Device');
  
  // Schedule: every 5 minutes
  const schedule = '*/5 * * * *';
  
  cron.schedule(schedule, async () => {
    try {
      const offlineThreshold = parseInt(process.env.AGENT_OFFLINE_THRESHOLD) || 30000; // 30 seconds
      const cutoffTime = new Date(Date.now() - offlineThreshold);
      
      const result = await Device.updateMany(
        {
          status: 'online',
          lastSeen: { $lt: cutoffTime }
        },
        {
          $set: { status: 'offline' }
        }
      );
      
      if (result.modifiedCount > 0) {
        logger.info({ count: result.modifiedCount }, 'Marked devices as offline');
      }
    } catch (error) {
      logger.error({ error }, 'Device status check failed');
    }
  });
  
  logger.info({ schedule }, 'Device status check scheduled');
}

/**
 * Schedule command retry
 * Runs every minute to retry failed commands
 */
function scheduleCommandRetry() {
  const Command = require('../models/Command');
  
  // Schedule: every minute
  const schedule = '* * * * *';
  
  cron.schedule(schedule, async () => {
    try {
      const maxRetries = parseInt(process.env.COMMAND_MAX_RETRIES) || 3;
      
      // Find pending commands that need retry
      const commands = await Command.find({
        status: 'pending',
        retryCount: { $lt: maxRetries },
        nextRetryAt: { $lte: new Date() }
      }).limit(100);
      
      if (commands.length > 0) {
        logger.info({ count: commands.length }, 'Retrying failed commands');
        
        for (const command of commands) {
          command.retryCount += 1;
          command.nextRetryAt = new Date(Date.now() + Math.pow(2, command.retryCount) * 60000); // Exponential backoff
          await command.save();
        }
      }
    } catch (error) {
      logger.error({ error }, 'Command retry check failed');
    }
  });
  
  logger.info({ schedule }, 'Command retry scheduled');
}

/**
 * Schedule audit log cleanup
 * Runs monthly on 1st at 4:00 AM
 */
function scheduleAuditLogCleanup() {
  // Note: AuditLog model has TTL index for automatic cleanup
  // This is an additional manual cleanup if needed
  
  const AuditLog = require('../models/AuditLog');
  
  // Schedule: 1st of every month at 4:00 AM
  const schedule = '0 4 1 * *';
  
  cron.schedule(schedule, async () => {
    logger.info('Starting scheduled audit log cleanup');
    
    try {
      const retentionDays = parseInt(process.env.AUDIT_LOG_RETENTION_DAYS) || 365;
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - retentionDays);
      
      const result = await AuditLog.deleteMany({
        timestamp: { $lt: cutoffDate }
      });
      
      logger.info({ deletedCount: result.deletedCount }, 'Scheduled audit log cleanup completed');
    } catch (error) {
      logger.error({ error }, 'Scheduled audit log cleanup failed');
    }
  });
  
  logger.info({ schedule }, 'Audit log cleanup scheduled');
}

/**
 * Initialize all scheduled tasks
 */
function initScheduledTasks() {
  logger.info('Initializing scheduled tasks...');
  
  scheduleBackups();
  scheduleBackupCleanup();
  scheduleScreenshotCleanup();
  scheduleDeviceStatusCheck();
  scheduleCommandRetry();
  scheduleAuditLogCleanup();
  
  logger.info('All scheduled tasks initialized');
}

module.exports = {
  initScheduledTasks,
  scheduleBackups,
  scheduleBackupCleanup,
  scheduleScreenshotCleanup,
  scheduleDeviceStatusCheck,
  scheduleCommandRetry,
  scheduleAuditLogCleanup
};
