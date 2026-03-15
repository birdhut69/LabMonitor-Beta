/**
 * System Health Service
 * Collects and analyzes hardware health metrics from agents
 * Identifies at-risk machines proactively
 */

const SystemHealth = require('../models/SystemHealth');
const Device = require('../models/Device');
const Log = require('../models/Log');
const logger = require('../utils/logger');

class SystemHealthService {
  constructor() {
    this.alertThresholds = {
      cpu: {
        temperature: { warning: 75, critical: 85 },
        usage: { warning: 85, critical: 95 }
      },
      memory: {
        usagePercent: { warning: 85, critical: 95 }
      },
      disk: {
        usagePercent: { warning: 80, critical: 90 },
        smartStatus: ['FAILING', 'UNKNOWN']
      },
      gpu: {
        temperature: { warning: 80, critical: 90 }
      }
    };
  }

  /**
   * Process health report from agent
   * @param {string} deviceId - Device identifier
   * @param {object} healthData - Health metrics from agent
   */
  async processHealthReport(deviceId, healthData) {
    const device = await Device.findOne({ deviceId }).select('_id organizationId lab name');
    if (!device) {
      logger.warn(`Health report from unknown device: ${deviceId}`);
      return null;
    }

    // Build health record
    const healthRecord = {
      deviceId: device._id,
      organizationId: device.organizationId,
      reportedAt: new Date(),
      cpu: this.processCpuData(healthData.cpu),
      memory: this.processMemoryData(healthData.memory),
      disk: this.processDiskData(healthData.disk),
      gpu: healthData.gpu || null,
      network: healthData.network || null,
      operatingSystem: healthData.os || null,
      software: healthData.software || [],
      processes: healthData.processes || [],
      riskFlags: []
    };

    // Analyze for risk flags
    healthRecord.riskFlags = this.analyzeRisks(healthRecord);

    // Create or update health record
    const record = await SystemHealth.findOneAndUpdate(
      { deviceId: device._id },
      { $set: healthRecord },
      { upsert: true, new: true }
    );

    // Generate alerts for critical issues
    await this.generateAlerts(device, record);

    return record;
  }

  /**
   * Process CPU data
   */
  processCpuData(cpuData) {
    if (!cpuData) return null;
    return {
      model: cpuData.model,
      cores: cpuData.cores,
      threads: cpuData.threads,
      speedMhz: cpuData.speedMhz,
      temperature: cpuData.temperature,
      usagePercent: cpuData.usagePercent,
      loadAverage: cpuData.loadAverage
    };
  }

  /**
   * Process memory data
   */
  processMemoryData(memData) {
    if (!memData) return null;
    return {
      totalGB: memData.totalGB,
      usedGB: memData.usedGB,
      availableGB: memData.availableGB,
      usagePercent: memData.usagePercent,
      swapTotalGB: memData.swapTotalGB,
      swapUsedGB: memData.swapUsedGB
    };
  }

  /**
   * Process disk data
   */
  processDiskData(diskData) {
    if (!diskData || !Array.isArray(diskData)) return [];
    return diskData.map(disk => ({
      drive: disk.drive,
      type: disk.type,
      totalGB: disk.totalGB,
      usedGB: disk.usedGB,
      freeGB: disk.freeGB,
      usagePercent: disk.usagePercent,
      smart: disk.smart || {}
    }));
  }

  /**
   * Analyze health data for risk flags
   */
  analyzeRisks(healthRecord) {
    const risks = [];

    // CPU risks
    if (healthRecord.cpu) {
      if (healthRecord.cpu.temperature >= this.alertThresholds.cpu.temperature.critical) {
        risks.push({
          category: 'hardware',
          severity: 'critical',
          flag: 'CPU_OVERHEATING',
          message: `CPU temperature critical: ${healthRecord.cpu.temperature}°C`,
          threshold: this.alertThresholds.cpu.temperature.critical,
          currentValue: healthRecord.cpu.temperature
        });
      } else if (healthRecord.cpu.temperature >= this.alertThresholds.cpu.temperature.warning) {
        risks.push({
          category: 'hardware',
          severity: 'warning',
          flag: 'CPU_HIGH_TEMP',
          message: `CPU temperature high: ${healthRecord.cpu.temperature}°C`,
          threshold: this.alertThresholds.cpu.temperature.warning,
          currentValue: healthRecord.cpu.temperature
        });
      }

      if (healthRecord.cpu.usagePercent >= this.alertThresholds.cpu.usage.critical) {
        risks.push({
          category: 'performance',
          severity: 'critical',
          flag: 'CPU_OVERLOADED',
          message: `CPU usage critical: ${healthRecord.cpu.usagePercent}%`,
          threshold: this.alertThresholds.cpu.usage.critical,
          currentValue: healthRecord.cpu.usagePercent
        });
      }
    }

    // Memory risks
    if (healthRecord.memory) {
      if (healthRecord.memory.usagePercent >= this.alertThresholds.memory.usagePercent.critical) {
        risks.push({
          category: 'performance',
          severity: 'critical',
          flag: 'MEMORY_EXHAUSTED',
          message: `Memory usage critical: ${healthRecord.memory.usagePercent}%`,
          threshold: this.alertThresholds.memory.usagePercent.critical,
          currentValue: healthRecord.memory.usagePercent
        });
      } else if (healthRecord.memory.usagePercent >= this.alertThresholds.memory.usagePercent.warning) {
        risks.push({
          category: 'performance',
          severity: 'warning',
          flag: 'MEMORY_HIGH',
          message: `Memory usage high: ${healthRecord.memory.usagePercent}%`,
          threshold: this.alertThresholds.memory.usagePercent.warning,
          currentValue: healthRecord.memory.usagePercent
        });
      }
    }

    // Disk risks
    if (healthRecord.disk && healthRecord.disk.length > 0) {
      for (const disk of healthRecord.disk) {
        if (disk.usagePercent >= this.alertThresholds.disk.usagePercent.critical) {
          risks.push({
            category: 'storage',
            severity: 'critical',
            flag: 'DISK_FULL',
            message: `Disk ${disk.drive} almost full: ${disk.usagePercent}%`,
            threshold: this.alertThresholds.disk.usagePercent.critical,
            currentValue: disk.usagePercent
          });
        }

        // SMART status check
        if (disk.smart && this.alertThresholds.disk.smartStatus.includes(disk.smart.status)) {
          risks.push({
            category: 'hardware',
            severity: 'critical',
            flag: 'DISK_FAILING',
            message: `Disk ${disk.drive} SMART status: ${disk.smart.status}`,
            threshold: 'PASSED',
            currentValue: disk.smart.status
          });
        }
      }
    }

    // GPU risks
    if (healthRecord.gpu && healthRecord.gpu.temperature) {
      if (healthRecord.gpu.temperature >= this.alertThresholds.gpu.temperature.critical) {
        risks.push({
          category: 'hardware',
          severity: 'critical',
          flag: 'GPU_OVERHEATING',
          message: `GPU temperature critical: ${healthRecord.gpu.temperature}°C`,
          threshold: this.alertThresholds.gpu.temperature.critical,
          currentValue: healthRecord.gpu.temperature
        });
      }
    }

    return risks;
  }

  /**
   * Generate alerts for critical issues
   */
  async generateAlerts(device, healthRecord) {
    const criticalRisks = healthRecord.riskFlags.filter(r => r.severity === 'critical');

    for (const risk of criticalRisks) {
      await Log.create({
        type: 'health_alert',
        level: 'error',
        message: `[HEALTH ALERT] ${device.name}: ${risk.message}`,
        deviceId: device._id,
        organizationId: device.organizationId,
        details: {
          flag: risk.flag,
          category: risk.category,
          threshold: risk.threshold,
          currentValue: risk.currentValue
        }
      });

      logger.error(`Health alert for ${device.name}: ${risk.message}`);
    }
  }

  /**
   * Get machines at risk across organization
   */
  async getAtRiskMachines(organizationId, options = {}) {
    const { minSeverity = 'warning', limit = 50 } = options;
    
    const severityLevels = ['info', 'warning', 'critical'];
    const minSeverityIndex = severityLevels.indexOf(minSeverity);
    const severityFilter = severityLevels.slice(minSeverityIndex);

    return await SystemHealth.aggregate([
      {
        $match: {
          organizationId: require('mongoose').Types.ObjectId(organizationId),
          'riskFlags.severity': { $in: severityFilter }
        }
      },
      {
        $lookup: {
          from: 'devices',
          localField: 'deviceId',
          foreignField: '_id',
          as: 'device'
        }
      },
      { $unwind: '$device' },
      {
        $project: {
          deviceId: '$device.deviceId',
          deviceName: '$device.name',
          labId: '$device.lab',
          healthScore: 1,
          riskFlags: 1,
          reportedAt: 1,
          criticalCount: {
            $size: {
              $filter: {
                input: '$riskFlags',
                cond: { $eq: ['$$this.severity', 'critical'] }
              }
            }
          },
          warningCount: {
            $size: {
              $filter: {
                input: '$riskFlags',
                cond: { $eq: ['$$this.severity', 'warning'] }
              }
            }
          }
        }
      },
      { $sort: { criticalCount: -1, warningCount: -1 } },
      { $limit: limit }
    ]);
  }

  /**
   * Get health dashboard summary
   */
  async getDashboardSummary(organizationId) {
    const results = await SystemHealth.aggregate([
      {
        $match: {
          organizationId: require('mongoose').Types.ObjectId(organizationId)
        }
      },
      {
        $facet: {
          scoreDistribution: [
            {
              $bucket: {
                groupBy: '$healthScore',
                boundaries: [0, 40, 70, 85, 101],
                default: 'unknown',
                output: { count: { $sum: 1 } }
              }
            }
          ],
          riskSummary: [
            { $unwind: '$riskFlags' },
            {
              $group: {
                _id: { severity: '$riskFlags.severity', flag: '$riskFlags.flag' },
                count: { $sum: 1 }
              }
            }
          ],
          avgMetrics: [
            {
              $group: {
                _id: null,
                avgCpuTemp: { $avg: '$cpu.temperature' },
                avgCpuUsage: { $avg: '$cpu.usagePercent' },
                avgMemoryUsage: { $avg: '$memory.usagePercent' },
                avgHealthScore: { $avg: '$healthScore' },
                totalMachines: { $sum: 1 }
              }
            }
          ]
        }
      }
    ]);

    const [result] = results;
    return {
      scoreDistribution: result.scoreDistribution,
      riskSummary: this.groupRiskSummary(result.riskSummary),
      averages: result.avgMetrics[0] || {},
      generatedAt: new Date()
    };
  }

  /**
   * Group risk summary by severity
   */
  groupRiskSummary(riskData) {
    const grouped = { critical: [], warning: [], info: [] };
    for (const item of riskData) {
      const severity = item._id.severity;
      if (grouped[severity]) {
        grouped[severity].push({
          flag: item._id.flag,
          count: item.count
        });
      }
    }
    return grouped;
  }

  /**
   * Get health history for a device
   */
  async getDeviceHealthHistory(deviceId, days = 7) {
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    // Note: For full history, you'd need a separate HealthHistory collection
    // This returns current snapshot + aggregated history from logs
    const current = await SystemHealth.findOne({ deviceId })
      .populate('deviceId', 'name deviceId')
      .lean();

    const alertHistory = await Log.find({
      deviceId,
      type: 'health_alert',
      createdAt: { $gte: startDate }
    })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    return {
      current,
      alertHistory,
      period: { start: startDate, end: new Date() }
    };
  }

  /**
   * Cleanup old health records (keep only latest per device)
   * Called by data retention worker
   */
  async cleanupOldRecords(organizationId, retentionDays = 30) {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - retentionDays);

    // SystemHealth model keeps only latest per device (upsert pattern)
    // But we can cleanup stale records from devices that no longer exist
    const result = await SystemHealth.deleteMany({
      organizationId,
      reportedAt: { $lt: cutoffDate }
    });

    logger.info(`Cleaned up ${result.deletedCount} stale health records`);
    return result.deletedCount;
  }
}

module.exports = new SystemHealthService();
