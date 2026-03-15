/**
 * Performance Configuration for Lab Monitor
 * Automatically adjusts settings based on connected device count
 */

const os = require('os');

// Lab size configurations
const LAB_PROFILES = {
  small: {
    name: 'Small Lab (1-30 devices)',
    maxDevices: 30,
    heartbeatInterval: 15000,       // 15 seconds
    screenshotQuality: 60,
    screenshotMaxWidth: 1280,
    screenshotCooldown: 10000,      // 10 seconds between screenshots
    commandPollInterval: 5000,
    maxConcurrentBroadcast: 30,
    cacheExpiry: 60000,
    dbPoolSize: 20,
    wsMaxPayload: 5 * 1024 * 1024,  // 5MB
  },
  
  medium: {
    name: 'Medium Lab (31-60 devices)',
    maxDevices: 60,
    heartbeatInterval: 20000,       // 20 seconds
    screenshotQuality: 50,
    screenshotMaxWidth: 1024,
    screenshotCooldown: 15000,
    commandPollInterval: 5000,
    maxConcurrentBroadcast: 60,
    cacheExpiry: 30000,
    dbPoolSize: 30,
    wsMaxPayload: 4 * 1024 * 1024,  // 4MB
  },
  
  large: {
    name: 'Large Lab (61-100 devices)',
    maxDevices: 100,
    heartbeatInterval: 30000,       // 30 seconds
    screenshotQuality: 40,
    screenshotMaxWidth: 800,
    screenshotCooldown: 20000,
    commandPollInterval: 8000,
    maxConcurrentBroadcast: 100,
    cacheExpiry: 20000,
    dbPoolSize: 40,
    wsMaxPayload: 3 * 1024 * 1024,  // 3MB
  },
  
  xlarge: {
    name: 'Extra Large Lab (100+ devices)',
    maxDevices: 500,
    heartbeatInterval: 45000,       // 45 seconds
    screenshotQuality: 30,
    screenshotMaxWidth: 640,
    screenshotCooldown: 30000,
    commandPollInterval: 10000,
    maxConcurrentBroadcast: 200,
    cacheExpiry: 15000,
    dbPoolSize: 50,
    wsMaxPayload: 2 * 1024 * 1024,  // 2MB
  }
};

class PerformanceManager {
  constructor() {
    this.deviceCount = 0;
    this.activeConnections = 0;
    this.currentProfile = 'medium';
    this.customSettings = {};
    this.lastCheck = Date.now();
    this.statsHistory = [];
    
    // Check system resources every 30 seconds (skip during tests)
    if (process.env.NODE_ENV !== 'test') {
      this._systemInterval = setInterval(() => this.checkSystemResources(), 30000);
    }
  }

  /**
   * Update device count and recalculate profile
   */
  setDeviceCount(count) {
    this.deviceCount = count;
    this.recalculateProfile();
  }

  /**
   * Update active connection count
   */
  setActiveConnections(count) {
    this.activeConnections = count;
  }

  /**
   * Recalculate which profile to use based on device count
   */
  recalculateProfile() {
    if (this.deviceCount <= 30) {
      this.currentProfile = 'small';
    } else if (this.deviceCount <= 60) {
      this.currentProfile = 'medium';
    } else if (this.deviceCount <= 100) {
      this.currentProfile = 'large';
    } else {
      this.currentProfile = 'xlarge';
    }
  }

  /**
   * Get current performance settings
   */
  getSettings() {
    const baseSettings = LAB_PROFILES[this.currentProfile];
    const systemAdjustments = this.getSystemAdjustments();
    
    return {
      ...baseSettings,
      ...systemAdjustments,
      ...this.customSettings,
      profile: this.currentProfile,
      deviceCount: this.deviceCount,
      activeConnections: this.activeConnections
    };
  }

  /**
   * Get system-based adjustments
   */
  getSystemAdjustments() {
    const totalMemory = os.totalmem();
    const freeMemory = os.freemem();
    const memoryUsage = (totalMemory - freeMemory) / totalMemory;
    const cpuCount = os.cpus().length;
    const loadAvg = os.loadavg()[0] / cpuCount; // 1-minute load average normalized

    // Read base values directly from the profile to avoid infinite recursion
    // (getSettings() calls getSystemAdjustments(), so we must not call getSettings() here)
    const baseSettings = LAB_PROFILES[this.currentProfile];
    const adjustments = {};

    // If memory usage is high, reduce quality
    if (memoryUsage > 0.85) {
      adjustments.screenshotQuality = Math.max(20, baseSettings.screenshotQuality - 20);
      adjustments.heartbeatInterval = Math.min(60000, baseSettings.heartbeatInterval + 15000);
      adjustments.memoryWarning = true;
    } else if (memoryUsage > 0.7) {
      adjustments.screenshotQuality = Math.max(30, baseSettings.screenshotQuality - 10);
      adjustments.memoryWarning = false;
    }

    // If CPU load is high, reduce intervals
    if (loadAvg > 0.8) {
      adjustments.heartbeatInterval = Math.min(60000, baseSettings.heartbeatInterval + 10000);
      adjustments.cpuWarning = true;
    }

    return adjustments;
  }

  /**
   * Check system resources and log stats
   */
  checkSystemResources() {
    const totalMemory = os.totalmem();
    const freeMemory = os.freemem();
    const memoryUsage = ((totalMemory - freeMemory) / totalMemory * 100).toFixed(1);
    const cpuCount = os.cpus().length;
    const loadAvg = os.loadavg();

    const stats = {
      timestamp: new Date().toISOString(),
      memory: {
        total: Math.round(totalMemory / 1024 / 1024),
        free: Math.round(freeMemory / 1024 / 1024),
        usedPercent: memoryUsage
      },
      cpu: {
        cores: cpuCount,
        load1m: loadAvg[0].toFixed(2),
        load5m: loadAvg[1].toFixed(2),
        load15m: loadAvg[2].toFixed(2)
      },
      app: {
        devices: this.deviceCount,
        connections: this.activeConnections,
        profile: this.currentProfile
      }
    };

    // Keep last 60 stats (30 minutes)
    this.statsHistory.push(stats);
    if (this.statsHistory.length > 60) {
      this.statsHistory.shift();
    }

    this.lastCheck = Date.now();
    return stats;
  }

  /**
   * Get performance report
   */
  getReport() {
    const settings = this.getSettings();
    const currentStats = this.checkSystemResources();

    return {
      currentProfile: this.currentProfile,
      profileName: LAB_PROFILES[this.currentProfile].name,
      settings,
      system: currentStats,
      recommendations: this.getRecommendations()
    };
  }

  /**
   * Get recommendations based on current state
   */
  getRecommendations() {
    const recommendations = [];
    const stats = this.checkSystemResources();

    if (parseFloat(stats.memory.usedPercent) > 80) {
      recommendations.push({
        type: 'warning',
        message: 'High memory usage detected. Consider reducing screenshot quality or increasing heartbeat interval.'
      });
    }

    if (parseFloat(stats.cpu.load1m) > stats.cpu.cores * 0.8) {
      recommendations.push({
        type: 'warning',
        message: 'High CPU load detected. Consider reducing concurrent operations.'
      });
    }

    if (this.deviceCount > 100 && this.currentProfile !== 'xlarge') {
      recommendations.push({
        type: 'info',
        message: 'Consider upgrading to a more powerful server for optimal performance with 100+ devices.'
      });
    }

    if (recommendations.length === 0) {
      recommendations.push({
        type: 'success',
        message: 'System is running optimally.'
      });
    }

    return recommendations;
  }

  /**
   * Override specific settings
   */
  setCustomSetting(key, value) {
    this.customSettings[key] = value;
  }
}

// Export singleton instance
const performanceManager = new PerformanceManager();

module.exports = {
  performanceManager,
  LAB_PROFILES,
  getSettings: () => performanceManager.getSettings(),
  getReport: () => performanceManager.getReport()
};
