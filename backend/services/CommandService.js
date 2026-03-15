/**
 * Command Service
 * Business logic for device command operations
 * Handles command creation, execution tracking, and retry logic
 */

const Command = require('../models/Command');
const Device = require('../models/Device');
const Log = require('../models/Log');
const logger = require('../utils/logger');
const { publishToDevice } = require('../utils/redisPubSub');
const config = require('../config');
const { signPayload } = require('../utils/signing');
const metrics = require('../utils/metrics');
const auditLogService = require('./auditLogService');

class CommandService {
  /**
   * Create and send command to device
   * @param {String} deviceId - Device ID
   * @param {String} command - Command type
   * @param {Object} params - Command parameters
   * @param {String} userId - User who issued the command
   * @returns {Promise<Object>} - Created command
   */
  /**
   * Supported command types
   */
  static get SUPPORTED_COMMANDS() {
    return [
      // Device control
      'lock',
      'lock_screen',
      'shutdown',
      'shutdown_system',
      'cancel_shutdown',
      'show_message',
      // Process / website management
      'kill_process',
      'block_process',
      'block_processes',
      'block_websites',
      'unblock_websites',
      'revoke_blocklist',
      // Screen viewing
      'start_screen_viewing',
      'stop_screen_viewing',
      'take_screenshot',
      'capture_snapshot',
      'update_screen_quality',
      // MCQ tests
      'start_mcq_test',
      'stop_mcq_test',
      'kill_all_mcq',
      // Exam mode
      'emergency_override',
      'extend_exam_time',
      // Rollcall / misc
      'request_roll_number',
      'do_echo',            // e2e/device self-test
      'open_url',
      'reboot',
      // Broadcast
      'START_BROADCAST',
      'STOP_BROADCAST',
      // Practical sessions
      'apply_blocked_apps',
      'apply_allowed_apps',
      'practical_distribute_file',
      'distribute_file',
      'request_submission',
      // Exam mode start/stop
      'start_exam_mode',
      'stop_exam_mode',
      'emergency_reset',
      // Application enumeration
      'get_installed_apps',
      // Messaging
      'send_message',
      // Agent UI control
      'show_agent_ui',
    ];
  }

  async sendCommand(deviceId, command, params = {}, userId = null, deviceObj = null) {
    try {
      // Validate device exists — skip DB lookup if caller already has the device
      const device = deviceObj || await Device.findById(deviceId).select('_id isOnline name').lean();
      if (!device) {
        throw new Error('Device not found');
      }


      // Validate command type (case-insensitive)
      const supportedLower = CommandService.SUPPORTED_COMMANDS.map(c => c.toLowerCase());
      if (!supportedLower.includes(command.toLowerCase())) {
        throw new Error(`Unsupported command: ${command}`);
      }

      // Check if device is online
      if (!device.isOnline) {
        logger.warn({ deviceId, command }, 'Command sent to offline device');
      }

      // Create command (use instance so we can mark it as publishedByService
      // to prevent the model post-save hook from re-publishing)
      const cmdInstance = new Command({
        deviceId,
        command,
        params,
        status: 'pending',
        attempts: 0,
        createdAt: new Date()
      });
      // Transient flag consumed by model post-save hook to avoid duplicate publish
      cmdInstance._publishedByService = true;
      const cmd = await cmdInstance.save();

      logger.info({ commandId: cmd._id, deviceId, command }, 'Command created');

      // Log command creation
      await Log.create({
        deviceId,
        type: 'command',
        message: `Command '${command}' sent`,
        details: { commandId: cmd._id, params, userId }
      });

      // Audit log for administrative actions
      try {
        if (userId) await auditLogService.log({ userId }, `device.command.${command}`, { id: cmd._id, type: 'command' }, { params });
      } catch (e) { /* best-effort */ }

      // Publish to device via Redis/WebSocket
      try {
        const payload = {
          type: 'command',
          id: cmd._id,
          command: cmd.command,
          params: cmd.params,
          createdAt: cmd.createdAt
        };

        // If an agent signing key is configured, attach HMAC signature and timestamp
        try {
          const signingKey = config.agent && config.agent.signingKey;
          if (signingKey) {
            const sig = signPayload(payload, signingKey);
            if (sig && sig.signature) {
              payload._signature = sig.signature;
              payload._signedAt = sig.ts;
              payload._sigAlgo = 'HMAC-SHA256';
            }
          }
        } catch (sErr) {
          logger.warn({ error: sErr }, 'Failed to sign command payload');
        }

        publishToDevice(String(deviceId), payload).catch(pubErr => {
          logger.error({ error: pubErr, commandId: cmd._id }, 'Async publishToDevice failed');
        });
        
        if (metrics && metrics.commandsPublished) {
          metrics.commandsPublished.inc();
        }
      } catch (pubError) {
        logger.error({ error: pubError, commandId: cmd._id }, 'Failed to publish command');
        // Don't throw - command is still in DB and will be polled
      }

      return cmd;
    } catch (error) {
      logger.error({ error, deviceId, command }, 'Failed to send command');
      throw new Error(`Failed to send command: ${error.message}`);
    }
  }

  /**
   * Get pending commands for a device (capped at 50 to prevent unbounded query results)
   * @param {String} deviceId - Device ID
   * @returns {Promise<Array>} - Pending commands
   */
  async getPendingCommands(deviceId) {
    try {
      const PENDING_COMMAND_LIMIT = parseInt(process.env.PENDING_COMMAND_LIMIT || '50', 10);
      const commands = await Command.find({
        deviceId,
        status: 'pending'
      })
        .sort({ createdAt: 1 })
        .limit(PENDING_COMMAND_LIMIT)
        .lean();

      return commands;
    } catch (error) {
      logger.error({ error, deviceId }, 'Failed to get pending commands');
      throw new Error(`Failed to get pending commands: ${error.message}`);
    }
  }

  /**
   * Mark command as completed
   * @param {String} commandId - Command ID
   * @param {Object} result - Command execution result
   * @returns {Promise<Object>} - Updated command
   */
  async markCompleted(commandId, result = {}) {
    try {
      // Use findByIdAndUpdate for single round-trip instead of findById + save
      const command = await Command.findByIdAndUpdate(
        commandId,
        {
          $set: {
            status: 'completed',
            completedAt: new Date(),
            'params.result': result
          }
        },
        { new: true, lean: true }
      );
      
      if (!command) {
        throw new Error('Command not found');
      }

      logger.info({ commandId, deviceId: command.deviceId }, 'Command completed');

      // Log completion (fire-and-forget for performance)
      Log.create({
        deviceId: command.deviceId,
        type: 'command',
        message: `Command '${command.command}' completed`,
        details: { commandId, result }
      }).catch(e => logger.warn({ error: e }, 'Failed to log command completion'));

      if (metrics && metrics.commandsCompleted) {
        metrics.commandsCompleted.inc();
      }

      return command;
    } catch (error) {
      logger.error({ error, commandId }, 'Failed to mark command completed');
      throw new Error(`Failed to mark command completed: ${error.message}`);
    }
  }

  /**
   * Mark command as failed
   * @param {String} commandId - Command ID
   * @param {String} errorMessage - Error message
   * @returns {Promise<Object>} - Updated command
   */
  async markFailed(commandId, errorMessage) {
    try {
      // Use findByIdAndUpdate for single round-trip instead of findById + save
      const command = await Command.findByIdAndUpdate(
        commandId,
        {
          $set: {
            status: 'failed',
            completedAt: new Date(),
            'params.error': errorMessage
          }
        },
        { new: true, lean: true }
      );
      
      if (!command) {
        throw new Error('Command not found');
      }

      logger.error({ commandId, deviceId: command.deviceId, errorMessage }, 'Command failed');

      // Log failure (fire-and-forget for performance)
      Log.create({
        deviceId: command.deviceId,
        type: 'error',
        message: `Command '${command.command}' failed`,
        details: { commandId, error: errorMessage }
      }).catch(e => logger.warn({ error: e }, 'Failed to log command failure'));

      if (metrics && metrics.commandsFailed) {
        metrics.commandsFailed.inc();
      }

      return command;
    } catch (error) {
      logger.error({ error, commandId }, 'Failed to mark command failed');
      throw new Error(`Failed to mark command failed: ${error.message}`);
    }
  }

  /**
   * Increment command retry attempt
   * @param {String} commandId - Command ID
   * @param {Number} delayMs - Delay before next retry
   * @returns {Promise<Object>} - Updated command
   */
  async incrementAttempt(commandId, delayMs = 5000) {
    try {
      const command = await Command.findById(commandId);
      
      if (!command) {
        throw new Error('Command not found');
      }

      command.attempts = (command.attempts || 0) + 1;
      command.nextRetryAt = new Date(Date.now() + delayMs);
      
      await command.save();

      logger.info({ commandId, attempts: command.attempts }, 'Command retry attempt incremented');

      return command;
    } catch (error) {
      logger.error({ error, commandId }, 'Failed to increment command attempt');
      throw new Error(`Failed to increment command attempt: ${error.message}`);
    }
  }

  /**
   * Get command by ID
   * @param {String} commandId - Command ID
   * @returns {Promise<Object>} - Command
   */
  async getCommandById(commandId) {
    try {
      const command = await Command.findById(commandId).lean();
      
      if (!command) {
        throw new Error('Command not found');
      }

      return command;
    } catch (error) {
      logger.error({ error, commandId }, 'Failed to get command');
      throw new Error(`Failed to get command: ${error.message}`);
    }
  }

  /**
   * Get all commands for a device
   * @param {String} deviceId - Device ID
   * @param {Object} options - Query options
   * @returns {Promise<Array>} - Commands
   */
  async getDeviceCommands(deviceId, options = {}) {
    try {
      const query = { deviceId };
      
      if (options.status) {
        query.status = options.status;
      }

      const limit = options.limit || 50;
      const skip = options.skip || 0;

      const commands = await Command.find(query)
        .sort({ createdAt: -1 })
        .limit(limit)
        .skip(skip)
        .lean();

      return commands;
    } catch (error) {
      logger.error({ error, deviceId }, 'Failed to get device commands');
      throw new Error(`Failed to get device commands: ${error.message}`);
    }
  }

  /**
   * Cancel pending command
   * @param {String} commandId - Command ID
   * @returns {Promise<Object>} - Updated command
   */
  async cancelCommand(commandId) {
    try {
      const command = await Command.findById(commandId);
      
      if (!command) {
        throw new Error('Command not found');
      }

      if (command.status !== 'pending') {
        throw new Error(`Cannot cancel ${command.status} command`);
      }

      command.status = 'failed';
      command.completedAt = new Date();
      if (!command.params) command.params = {};
      command.params.error = 'Cancelled by user';
      
      await command.save();

      logger.info({ commandId, deviceId: command.deviceId }, 'Command cancelled');

      return command;
    } catch (error) {
      logger.error({ error, commandId }, 'Failed to cancel command');
      throw new Error(`Failed to cancel command: ${error.message}`);
    }
  }

  /**
   * Get commands ready for retry
   * @param {Number} maxAttempts - Maximum retry attempts
   * @returns {Promise<Array>} - Commands to retry
   */
  async getRetryableCommands(maxAttempts = 3) {
    try {
      const now = new Date();
      
      const commands = await Command.find({
        status: 'pending',
        attempts: { $lt: maxAttempts },
        $or: [
          { nextRetryAt: { $lte: now } },
          { nextRetryAt: null }
        ]
      })
        .limit(100)
        .lean();

      return commands;
    } catch (error) {
      logger.error({ error }, 'Failed to get retryable commands');
      throw new Error(`Failed to get retryable commands: ${error.message}`);
    }
  }

  /**
   * Cleanup old completed/failed commands
   * @param {Number} daysOld - Days threshold
   * @returns {Promise<Number>} - Number of deleted commands
   */
  async cleanupOldCommands(daysOld = 7) {
    try {
      const threshold = new Date(Date.now() - (daysOld * 24 * 60 * 60 * 1000));
      
      const result = await Command.deleteMany({
        status: { $in: ['completed', 'failed'] },
        completedAt: { $lt: threshold }
      });

      logger.info({ count: result.deletedCount, daysOld }, 'Old commands cleaned up');

      return result.deletedCount;
    } catch (error) {
      logger.error({ error }, 'Failed to cleanup old commands');
      throw new Error(`Failed to cleanup old commands: ${error.message}`);
    }
  }

  /**
   * Get command statistics
   * @param {String} deviceId - Optional device ID filter
   * @returns {Promise<Object>} - Statistics
   */
  async getStatistics(deviceId = null) {
    try {
      const query = deviceId ? { deviceId } : {};
      
      const [total, pending, completed, failed] = await Promise.all([
        Command.countDocuments(query),
        Command.countDocuments({ ...query, status: 'pending' }),
        Command.countDocuments({ ...query, status: 'completed' }),
        Command.countDocuments({ ...query, status: 'failed' })
      ]);

      return {
        total,
        pending,
        completed,
        failed,
        successRate: total > 0 ? ((completed / total) * 100).toFixed(2) : 0
      };
    } catch (error) {
      logger.error({ error, deviceId }, 'Failed to get command statistics');
      throw new Error(`Failed to get command statistics: ${error.message}`);
    }
  }
}

module.exports = new CommandService();
