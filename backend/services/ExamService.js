/**
 * Exam Mode Service
 * Business logic for exam mode operations
 * Handles exam mode activation, restrictions, and monitoring
 */

const Device = require('../models/Device');
const Command = require('../models/Command');
const Log = require('../models/Log');
const logger = require('../utils/logger');
const CommandService = require('./CommandService');

class ExamService {
  /**
   * Enable exam mode for device
   * @param {String} deviceId - Device ID
   * @param {Object} examConfig - Exam configuration
   * @param {String} userId - User enabling exam mode
   * @returns {Promise<Object>} - Updated device
   */
  async enableExamMode(deviceId, examConfig = {}, userId = null) {
    try {
      const device = await Device.findById(deviceId);
      
      if (!device) {
        throw new Error('Device not found');
      }

      if (device.examMode) {
        throw new Error('Exam mode already enabled on this device');
      }

      // Update device with exam settings
      device.examMode = true;
      device.examName = examConfig.examName || 'Exam';
      device.examStartTime = new Date();
      
      // Apply exam settings
      device.examSettings = {
        blockInternet: examConfig.blockInternet !== false,
        blockUSB: examConfig.blockUSB !== false,
        blockPrinting: examConfig.blockPrinting !== false,
        lockScreens: examConfig.lockScreens !== false,
        blockApplications: examConfig.blockApplications || [],
        allowApplications: examConfig.allowApplications || [],
        examDuration: examConfig.examDuration || 0,
        preventLogout: examConfig.preventLogout !== false,
        disableTaskManager: examConfig.disableTaskManager !== false,
        disableAltTab: examConfig.disableAltTab !== false,
        monitorScreens: examConfig.monitorScreens !== false,
        timerExpired: false // Reset on new exam start
      };

      await device.save();

      logger.info({ deviceId, examName: device.examName, userId }, 'Exam mode enabled');

      // Send command to device to apply restrictions (skip if offline - will be delivered when device reconnects)
      try {
        await CommandService.sendCommand(
          deviceId,
          'start_exam_mode',
          {
            examName: device.examName,
            ...device.examSettings
          },
          userId
        );
      } catch (cmdErr) {
        logger.warn({ deviceId, error: cmdErr.message }, 'Failed to send exam mode command (device may be offline)');
      }

      // Log exam mode activation
      await Log.create({
        deviceId,
        type: 'exam_mode',
        message: `Exam mode enabled: ${device.examName}`,
        details: { examSettings: device.examSettings, userId }
      });

      return device;
    } catch (error) {
      logger.error({ error, deviceId }, 'Failed to enable exam mode');
      throw new Error(`Failed to enable exam mode: ${error.message}`);
    }
  }

  /**
   * Disable exam mode for device
   * @param {String} deviceId - Device ID
   * @param {String} userId - User disabling exam mode
   * @returns {Promise<Object>} - Updated device
   */
  async disableExamMode(deviceId, userId = null) {
    try {
      // Atomic state transition: only update if still in exam mode
      // This prevents duplicate commands when multiple processes/invocations
      // try to disable the same device simultaneously.
      const device = await Device.findOneAndUpdate(
        { _id: deviceId, examMode: true },
        {
          $set: {
            examMode: false,
            examName: null,
            examStartTime: null,
            examSettings: {}
          }
        },
        { new: false } // return the PRE-update document to read old exam info
      );
      
      if (!device) {
        // Either device not found or already not in exam mode
        const exists = await Device.findById(deviceId);
        if (!exists) throw new Error('Device not found');
        // Already not in exam mode - silently succeed
        return exists;
      }

      const examName = device.examName;
      const duration = device.examStartTime 
        ? Math.floor((Date.now() - device.examStartTime.getTime()) / 1000 / 60) 
        : 0;

      logger.info({ deviceId, examName, duration, userId }, 'Exam mode disabled');

      // Send command to device to remove restrictions (skip if offline)
      try {
        await CommandService.sendCommand(
          deviceId,
          'stop_exam_mode',
          {},
          userId
        );
      } catch (cmdErr) {
        logger.warn({ deviceId, error: cmdErr.message }, 'Failed to send stop exam mode command (device may be offline)');
      }

      // Log exam mode deactivation
      await Log.create({
        deviceId,
        type: 'exam_mode',
        message: `Exam mode disabled: ${examName} (Duration: ${duration} minutes)`,
        details: { duration, userId }
      });

      // Return the updated device document
      const updatedDevice = await Device.findById(deviceId);
      return updatedDevice || device;
    } catch (error) {
      logger.error({ error, deviceId }, 'Failed to disable exam mode');
      throw new Error(`Failed to disable exam mode: ${error.message}`);
    }
  }

  /**
   * Enable exam mode for multiple devices
   * Uses Promise.allSettled with concurrency control for 100+ device scalability.
   * @param {Array} deviceIds - Array of device IDs
   * @param {Object} examConfig - Exam configuration
   * @param {String} userId - User enabling exam mode
   * @returns {Promise<Object>} - Results
   */
  async enableExamModeForMultiple(deviceIds, examConfig = {}, userId = null) {
    try {
      const results = {
        success: [],
        failed: []
      };

      // Process in concurrent batches of 20 for scalability (not sequential)
      const BATCH_SIZE = 20;
      for (let i = 0; i < deviceIds.length; i += BATCH_SIZE) {
        const batch = deviceIds.slice(i, i + BATCH_SIZE);
        const batchResults = await Promise.allSettled(
          batch.map(deviceId => this.enableExamMode(deviceId, examConfig, userId))
        );
        
        batchResults.forEach((result, idx) => {
          const deviceId = batch[idx];
          if (result.status === 'fulfilled') {
            const device = result.value;
            results.success.push({
              deviceId,
              deviceName: device.name,
              examName: device.examName
            });
          } else {
            results.failed.push({
              deviceId,
              error: result.reason?.message || String(result.reason)
            });
            logger.error({ error: result.reason, deviceId }, 'Failed to enable exam mode for device');
          }
        });
      }

      logger.info({ 
        total: deviceIds.length, 
        success: results.success.length, 
        failed: results.failed.length 
      }, 'Bulk exam mode enable completed');

      return results;
    } catch (error) {
      logger.error({ error }, 'Failed to enable exam mode for multiple devices');
      throw new Error(`Failed to enable exam mode for multiple devices: ${error.message}`);
    }
  }

  /**
   * Disable exam mode for multiple devices
   * Uses Promise.allSettled with concurrency control for 100+ device scalability.
   * @param {Array} deviceIds - Array of device IDs
   * @param {String} userId - User disabling exam mode
   * @returns {Promise<Object>} - Results
   */
  async disableExamModeForMultiple(deviceIds, userId = null) {
    try {
      const results = {
        success: [],
        failed: []
      };

      // Process in concurrent batches of 20 for scalability (not sequential)
      const BATCH_SIZE = 20;
      for (let i = 0; i < deviceIds.length; i += BATCH_SIZE) {
        const batch = deviceIds.slice(i, i + BATCH_SIZE);
        const batchResults = await Promise.allSettled(
          batch.map(deviceId => this.disableExamMode(deviceId, userId))
        );
        
        batchResults.forEach((result, idx) => {
          const deviceId = batch[idx];
          if (result.status === 'fulfilled') {
            const device = result.value;
            results.success.push({
              deviceId,
              deviceName: device.name
            });
          } else {
            results.failed.push({
              deviceId,
              error: result.reason?.message || String(result.reason)
            });
            logger.error({ error: result.reason, deviceId }, 'Failed to disable exam mode for device');
          }
        });
      }

      logger.info({ 
        total: deviceIds.length, 
        success: results.success.length, 
        failed: results.failed.length 
      }, 'Bulk exam mode disable completed');

      return results;
    } catch (error) {
      logger.error({ error }, 'Failed to disable exam mode for multiple devices');
      throw new Error(`Failed to disable exam mode for multiple devices: ${error.message}`);
    }
  }

  /**
   * Get all devices in exam mode
   * @param {ObjectId} organizationId - Optional organization ID for multi-tenancy scoping
   * @returns {Promise<Array>} - Devices in exam mode
   */
  async getDevicesInExamMode(organizationId = null) {
    try {
      const query = { examMode: true };
      
      // Apply organization scoping for multi-tenancy
      if (organizationId) {
        query.organizationId = organizationId;
      }
      
      const devices = await Device.find(query)
        .select('name ip examName examStartTime examSettings isOnline organizationId')
        .lean();

      // Calculate duration for each
      const devicesWithDuration = devices.map(device => ({
        ...device,
        examDuration: device.examStartTime 
          ? Math.floor((Date.now() - new Date(device.examStartTime).getTime()) / 1000 / 60)
          : 0
      }));

      return devicesWithDuration;
    } catch (error) {
      logger.error({ error }, 'Failed to get devices in exam mode');
      throw new Error(`Failed to get devices in exam mode: ${error.message}`);
    }
  }

  /**
   * Auto-disable exam mode on devices whose configured duration has elapsed.
   * Sends stop_exam_mode command to each expired device.
   * @returns {Promise<Number>} - Number of devices disabled
   */
  async autoDisableExpiredExams() {
    // Guard against overlapping invocations (PM2 cluster or slow execution)
    if (this._autoDisableRunning) {
      logger.debug('autoDisableExpiredExams already running, skipping this cycle');
      return 0;
    }
    this._autoDisableRunning = true;
    try {
      const devices = await Device.find({ 
        examMode: true,
        'examSettings.examDuration': { $gt: 0 }
      });

      let disabledCount = 0;

      for (const device of devices) {
        try {
          if (!device.examStartTime) {
            logger.warn({ deviceId: device._id }, 'Exam device missing examStartTime, skipping expiry check');
            continue;
          }
          const durationMinutes = Math.floor(
            (Date.now() - device.examStartTime.getTime()) / 1000 / 60
          );

          if (durationMinutes >= device.examSettings.examDuration) {
            // Auto-stop exam mode
            await this.disableExamMode(device._id, 'system-auto');
            disabledCount++;

            logger.info({ 
              deviceId: device._id, 
              examName: device.examName, 
              duration: durationMinutes,
              configuredDuration: device.examSettings.examDuration
            }, 'Exam timer expired — exam mode auto-stopped');
          }
        } catch (deviceErr) {
          logger.warn({ deviceId: device._id, error: deviceErr.message }, 'Failed to auto-disable expired exam for device, continuing with next');
        }
      }

      return disabledCount;
    } catch (error) {
      logger.error({ error }, 'Failed to check expired exams');
      throw new Error(`Failed to check expired exams: ${error.message}`);
    } finally {
      this._autoDisableRunning = false;
    }
  }

  /**
   * Get exam mode statistics
   * @returns {Promise<Object>} - Statistics
   */
  async getStatistics() {
    try {
      const [total, active, avgDuration] = await Promise.all([
        Device.countDocuments({}),
        Device.countDocuments({ examMode: true }),
        Device.aggregate([
          { $match: { examMode: true, examStartTime: { $ne: null } } },
          {
            $project: {
              duration: {
                $divide: [
                  { $subtract: [new Date(), '$examStartTime'] },
                  1000 * 60 // Convert to minutes
                ]
              }
            }
          },
          {
            $group: {
              _id: null,
              avgDuration: { $avg: '$duration' }
            }
          }
        ])
      ]);

      return {
        totalDevices: total,
        activeExams: active,
        averageDuration: avgDuration[0]?.avgDuration || 0,
        percentage: total > 0 ? ((active / total) * 100).toFixed(2) : 0
      };
    } catch (error) {
      logger.error({ error }, 'Failed to get exam mode statistics');
      throw new Error(`Failed to get exam mode statistics: ${error.message}`);
    }
  }

  /**
   * Validate exam configuration
   * @param {Object} examConfig - Exam configuration
   * @returns {Object} - Validation result with errors and warnings
   */
  validateExamConfig(examConfig) {
    const errors = [];
    const warnings = [];

    if (examConfig.examName && typeof examConfig.examName !== 'string') {
      errors.push('examName must be a string');
    }

    if (examConfig.examName && typeof examConfig.examName === 'string' && examConfig.examName.trim().length === 0) {
      errors.push('examName cannot be empty');
    }

    if (examConfig.examDuration !== undefined && 
        (typeof examConfig.examDuration !== 'number' || examConfig.examDuration < 0)) {
      errors.push('examDuration must be a positive number');
    }

    if (examConfig.examDuration === 0) {
      warnings.push('examDuration is 0 — exam will run indefinitely until manually stopped');
    }

    if (examConfig.blockApplications && !Array.isArray(examConfig.blockApplications)) {
      errors.push('blockApplications must be an array');
    }

    if (examConfig.allowApplications && !Array.isArray(examConfig.allowApplications)) {
      errors.push('allowApplications must be an array');
    }

    if (examConfig.blockApplications && examConfig.allowApplications &&
        Array.isArray(examConfig.blockApplications) && Array.isArray(examConfig.allowApplications) &&
        examConfig.blockApplications.length > 0 && examConfig.allowApplications.length > 0) {
      warnings.push('Both blockApplications and allowApplications are set — blockApplications takes precedence');
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings
    };
  }
}

module.exports = new ExamService();
