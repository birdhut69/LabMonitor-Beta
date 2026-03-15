const Device = require('../models/Device');
const Log = require('../models/Log');
const logger = require('../utils/logger');

/**
 * Device Service - Enhanced device management with analytics and health monitoring
 */
class DeviceService {
  /**
   * Calculate device health score (0-100)
   * Based on: CPU usage, memory usage, disk usage, uptime, last seen
   */
  static calculateHealthScore(device) {
    if (!device) return 0;

    let score = 100;
    const now = Date.now();
    const lastSeenTime = new Date(device.lastSeen).getTime();
    const timeSinceLastSeen = (now - lastSeenTime) / 1000; // seconds

    // Deduct points for offline status
    if (!device.isOnline) {
      score -= 50;
    }

    // Deduct points for stale connection (hasn't been seen in a while)
    if (timeSinceLastSeen > 300) { // 5 minutes
      score -= 20;
    } else if (timeSinceLastSeen > 60) { // 1 minute
      score -= 10;
    }

    // Deduct points for high CPU usage
    if (device.cpu) {
      if (device.cpu > 90) score -= 15;
      else if (device.cpu > 80) score -= 10;
      else if (device.cpu > 70) score -= 5;
    }

    // Deduct points for high memory usage
    if (device.memory) {
      if (device.memory > 90) score -= 15;
      else if (device.memory > 80) score -= 10;
      else if (device.memory > 70) score -= 5;
    }

    // Deduct points for high disk usage
    if (device.diskUsage) {
      if (device.diskUsage > 95) score -= 10;
      else if (device.diskUsage > 90) score -= 7;
      else if (device.diskUsage > 80) score -= 3;
    }

    // Ensure score is between 0 and 100
    return Math.max(0, Math.min(100, Math.round(score)));
  }

  /**
   * Get health status label based on score
   */
  static getHealthStatus(score) {
    if (score >= 90) return 'excellent';
    if (score >= 75) return 'good';
    if (score >= 50) return 'fair';
    if (score >= 25) return 'poor';
    return 'critical';
  }

  /**
   * Get device with calculated health score
   */
  static async getDeviceWithHealth(deviceId) {
    const device = await Device.findById(deviceId);
    if (!device) return null;

    const healthScore = this.calculateHealthScore(device);
    const healthStatus = this.getHealthStatus(healthScore);

    return {
      ...device.toObject(),
      healthScore,
      healthStatus
    };
  }

  /**
   * Get performance history for a device
   * Returns last N data points from logs
   */
  static async getPerformanceHistory(deviceId, hours = 24, limit = 100) {
    try {
      const startTime = new Date(Date.now() - hours * 60 * 60 * 1000);

      // Get device status logs with performance metrics
      const logs = await Log.find({
        deviceId,
        type: 'status',
        timestamp: { $gte: startTime }
      })
        .sort({ timestamp: 1 })
        .limit(limit)
        .select('timestamp details')
        .lean();

      // Also get current device state for latest data
      const device = await Device.findById(deviceId).lean();

      // Transform logs into performance data points
      const dataPoints = logs
        .filter(log => log.details && (log.details.cpu !== undefined || log.details.memory !== undefined))
        .map(log => ({
          timestamp: log.timestamp,
          cpu: log.details.cpu || 0,
          memory: log.details.memory || 0,
          diskUsage: log.details.diskUsage || 0,
          networkSent: log.details.networkStats?.bytesSent || 0,
          networkReceived: log.details.networkStats?.bytesReceived || 0
        }));

      // Add current device state as the latest data point
      if (device && device.isOnline) {
        dataPoints.push({
          timestamp: device.lastSeen,
          cpu: device.cpu || 0,
          memory: device.memory || 0,
          diskUsage: device.diskUsage || 0,
          networkSent: device.networkStats?.bytesSent || 0,
          networkReceived: device.networkStats?.bytesReceived || 0
        });
      }

      return {
        deviceId,
        period: { hours, startTime, endTime: new Date() },
        dataPoints,
        summary: this.calculatePerformanceSummary(dataPoints)
      };
    } catch (error) {
      logger.error('Error getting performance history:', error);
      throw error;
    }
  }

  /**
   * Calculate performance summary statistics
   */
  static calculatePerformanceSummary(dataPoints) {
    if (!dataPoints || dataPoints.length === 0) {
      return {
        cpu: { avg: 0, min: 0, max: 0 },
        memory: { avg: 0, min: 0, max: 0 },
        diskUsage: { avg: 0, min: 0, max: 0 }
      };
    }

    const cpuValues = dataPoints.map(d => d.cpu).filter(v => v !== undefined);
    const memoryValues = dataPoints.map(d => d.memory).filter(v => v !== undefined);
    const diskValues = dataPoints.map(d => d.diskUsage).filter(v => v !== undefined);

    const avg = (arr) => arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
    const min = (arr) => arr.length > 0 ? Math.min(...arr) : 0;
    const max = (arr) => arr.length > 0 ? Math.max(...arr) : 0;

    return {
      cpu: {
        avg: Math.round(avg(cpuValues)),
        min: Math.round(min(cpuValues)),
        max: Math.round(max(cpuValues))
      },
      memory: {
        avg: Math.round(avg(memoryValues)),
        min: Math.round(min(memoryValues)),
        max: Math.round(max(memoryValues))
      },
      diskUsage: {
        avg: Math.round(avg(diskValues)),
        min: Math.round(min(diskValues)),
        max: Math.round(max(diskValues))
      }
    };
  }

  /**
   * Detect performance anomalies and generate alerts
   */
  static async detectAnomalies(deviceId) {
    try {
      const device = await Device.findById(deviceId);
      if (!device) return { alerts: [] };

      const alerts = [];

      // High CPU alert
      if (device.cpu > 90) {
        alerts.push({
          type: 'critical',
          category: 'cpu',
          message: `Critical CPU usage: ${device.cpu}%`,
          severity: 'high',
          timestamp: new Date()
        });
      } else if (device.cpu > 80) {
        alerts.push({
          type: 'warning',
          category: 'cpu',
          message: `High CPU usage: ${device.cpu}%`,
          severity: 'medium',
          timestamp: new Date()
        });
      }

      // High memory alert
      if (device.memory > 90) {
        alerts.push({
          type: 'critical',
          category: 'memory',
          message: `Critical memory usage: ${device.memory}%`,
          severity: 'high',
          timestamp: new Date()
        });
      } else if (device.memory > 80) {
        alerts.push({
          type: 'warning',
          category: 'memory',
          message: `High memory usage: ${device.memory}%`,
          severity: 'medium',
          timestamp: new Date()
        });
      }

      // High disk usage alert
      if (device.diskUsage > 95) {
        alerts.push({
          type: 'critical',
          category: 'disk',
          message: `Critical disk usage: ${device.diskUsage}%`,
          severity: 'high',
          timestamp: new Date()
        });
      } else if (device.diskUsage > 90) {
        alerts.push({
          type: 'warning',
          category: 'disk',
          message: `High disk usage: ${device.diskUsage}%`,
          severity: 'medium',
          timestamp: new Date()
        });
      }

      // Device offline alert
      if (!device.isOnline) {
        const now = Date.now();
        const lastSeenTime = new Date(device.lastSeen).getTime();
        const minutesOffline = Math.round((now - lastSeenTime) / 60000);

        alerts.push({
          type: 'critical',
          category: 'connectivity',
          message: `Device offline for ${minutesOffline} minutes`,
          severity: 'high',
          timestamp: new Date()
        });
      }

      // Exam mode alert (if device is locked in exam mode)
      if (device.examMode) {
        alerts.push({
          type: 'info',
          category: 'exam',
          message: `Device in exam mode: ${device.examName || 'Unnamed'}`,
          severity: 'low',
          timestamp: new Date()
        });
      }

      return { deviceId, alerts, healthScore: this.calculateHealthScore(device) };
    } catch (error) {
      logger.error('Error detecting anomalies:', error);
      throw error;
    }
  }

  /**
   * Compare multiple devices
   */
  static async compareDevices(deviceIds) {
    try {
      const devices = await Device.find({ _id: { $in: deviceIds } }).lean();

      const comparison = devices.map(device => {
        const healthScore = this.calculateHealthScore(device);
        return {
          id: device._id,
          name: device.name,
          ip: device.ip,
          isOnline: device.isOnline,
          cpu: device.cpu || 0,
          memory: device.memory || 0,
          diskUsage: device.diskUsage || 0,
          uptime: device.uptime || 0,
          processCount: device.processes?.length || 0,
          healthScore,
          healthStatus: this.getHealthStatus(healthScore),
          lastSeen: device.lastSeen
        };
      });

      // Calculate averages for comparison (guard against division by zero)
      const len = comparison.length || 1;
      const averages = {
        cpu: Math.round(comparison.reduce((sum, d) => sum + d.cpu, 0) / len),
        memory: Math.round(comparison.reduce((sum, d) => sum + d.memory, 0) / len),
        diskUsage: Math.round(comparison.reduce((sum, d) => sum + d.diskUsage, 0) / len),
        healthScore: Math.round(comparison.reduce((sum, d) => sum + d.healthScore, 0) / len)
      };

      return { devices: comparison, averages };
    } catch (error) {
      logger.error('Error comparing devices:', error);
      throw error;
    }
  }

  /**
   * Get device statistics for dashboard
   */
  static async getDashboardStats() {
    try {
      const [total, online, offline, critical] = await Promise.all([
        Device.countDocuments(),
        Device.countDocuments({ isOnline: true }),
        Device.countDocuments({ isOnline: false }),
        Device.countDocuments({
          $or: [
            { cpu: { $gte: 90 } },
            { memory: { $gte: 90 } },
            { diskUsage: { $gte: 95 } }
          ]
        })
      ]);

      // Get devices for health calculation
      const devices = await Device.find().lean();
      const healthScores = devices.map(d => this.calculateHealthScore(d));
      const avgHealthScore = healthScores.length > 0
        ? Math.round(healthScores.reduce((a, b) => a + b, 0) / healthScores.length)
        : 0;

      return {
        total,
        online,
        offline,
        critical,
        avgHealthScore,
        onlinePercentage: total > 0 ? Math.round((online / total) * 100) : 0
      };
    } catch (error) {
      logger.error('Error getting dashboard stats:', error);
      throw error;
    }
  }

  /**
   * Get top processes across all devices
   */
  static async getTopProcesses(limit = 10) {
    try {
      const devices = await Device.find({ isOnline: true }).lean();
      
      // Aggregate all processes
      const processMap = new Map();
      
      devices.forEach(device => {
        if (device.processes && Array.isArray(device.processes)) {
          device.processes.forEach(proc => {
            if (proc.name) {
              const existing = processMap.get(proc.name) || { name: proc.name, count: 0, totalCpu: 0, totalMemory: 0 };
              existing.count += 1;
              existing.totalCpu += proc.cpu || 0;
              existing.totalMemory += proc.memory || 0;
              processMap.set(proc.name, existing);
            }
          });
        }
      });

      // Convert to array and calculate averages
      const processes = Array.from(processMap.values()).map(proc => ({
        name: proc.name,
        deviceCount: proc.count,
        avgCpu: Math.round(proc.totalCpu / proc.count),
        avgMemory: Math.round(proc.totalMemory / proc.count)
      }));

      // Sort by average CPU usage
      processes.sort((a, b) => b.avgCpu - a.avgCpu);

      return processes.slice(0, limit);
    } catch (error) {
      logger.error('Error getting top processes:', error);
      throw error;
    }
  }

  /**
   * Predict future resource usage (simple linear trend)
   */
  static async predictResourceUsage(deviceId, hours = 4) {
    try {
      const history = await this.getPerformanceHistory(deviceId, 24);
      
      if (history.dataPoints.length < 2) {
        return { prediction: null, message: 'Insufficient data for prediction' };
      }

      const dataPoints = history.dataPoints;
      const n = dataPoints.length;

      // Simple linear regression for CPU
      const cpuTrend = this.calculateLinearTrend(
        dataPoints.map((d, i) => i),
        dataPoints.map(d => d.cpu)
      );

      const memoryTrend = this.calculateLinearTrend(
        dataPoints.map((d, i) => i),
        dataPoints.map(d => d.memory)
      );

      // Project forward
      const futureSteps = Math.ceil((hours * 60) / 5); // Assuming 5-minute intervals
      const predictedCpu = cpuTrend.slope * (n + futureSteps) + cpuTrend.intercept;
      const predictedMemory = memoryTrend.slope * (n + futureSteps) + memoryTrend.intercept;

      return {
        deviceId,
        currentValues: {
          cpu: dataPoints[n - 1].cpu,
          memory: dataPoints[n - 1].memory
        },
        predictedValues: {
          cpu: Math.max(0, Math.min(100, Math.round(predictedCpu))),
          memory: Math.max(0, Math.min(100, Math.round(predictedMemory)))
        },
        trends: {
          cpu: cpuTrend.slope > 0.1 ? 'increasing' : cpuTrend.slope < -0.1 ? 'decreasing' : 'stable',
          memory: memoryTrend.slope > 0.1 ? 'increasing' : memoryTrend.slope < -0.1 ? 'decreasing' : 'stable'
        },
        hoursAhead: hours
      };
    } catch (error) {
      logger.error('Error predicting resource usage:', error);
      throw error;
    }
  }

  /**
   * Calculate linear trend (slope and intercept)
   */
  static calculateLinearTrend(xValues, yValues) {
    const n = xValues.length;
    if (n === 0) return { slope: 0, intercept: 0 };

    const sumX = xValues.reduce((a, b) => a + b, 0);
    const sumY = yValues.reduce((a, b) => a + b, 0);
    const sumXY = xValues.reduce((sum, x, i) => sum + x * yValues[i], 0);
    const sumX2 = xValues.reduce((sum, x) => sum + x * x, 0);

    const denominator = n * sumX2 - sumX * sumX;
    const slope = denominator !== 0 ? (n * sumXY - sumX * sumY) / denominator : 0;
    const intercept = (sumY - slope * sumX) / (n || 1);

    return { slope, intercept };
  }
}

module.exports = DeviceService;
