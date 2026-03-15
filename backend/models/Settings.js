const mongoose = require('mongoose');

const settingsSchema = new mongoose.Schema({
  // System Settings
  system: {
    autoRefresh: { type: Boolean, default: true },
    refreshInterval: { type: Number, default: 5, min: 1, max: 60 },
    maxDevices: { type: Number, default: 100, min: 1, max: 1000 },
    logRetentionDays: { type: Number, default: 30, min: 1, max: 365 },
    backupEnabled: { type: Boolean, default: true },
    backupInterval: { type: Number, default: 24, min: 1, max: 168 } // hours
  },

  // Security Settings
  security: {
    requireAuth: { type: Boolean, default: true },
    sessionTimeout: { type: Number, default: 30, min: 5, max: 1440 }, // minutes
    maxLoginAttempts: { type: Number, default: 3, min: 1, max: 10 },
    passwordPolicy: { type: String, enum: ['weak', 'medium', 'strong'], default: 'strong' },
    twoFactorAuth: { type: Boolean, default: false },
    ipWhitelist: [{ type: String }],
    examModeDefaults: {
      blockInternet: { type: Boolean, default: true },
      blockUSB: { type: Boolean, default: true },
      blockPrinting: { type: Boolean, default: true },
      disableTaskManager: { type: Boolean, default: true },
      disableAltTab: { type: Boolean, default: true },
      preventScreenshots: { type: Boolean, default: true },
      disableRightClick: { type: Boolean, default: true },
      preventLogout: { type: Boolean, default: true }
    }
  },

  // Notification Settings
  notifications: {
    emailNotifications: { type: Boolean, default: false },
    emailAddress: { type: String, default: '' },
    deviceOffline: { type: Boolean, default: true },
    highCPU: { type: Boolean, default: true },
    highMemory: { type: Boolean, default: true },
    examModeToggle: { type: Boolean, default: true },
    bulkCommands: { type: Boolean, default: true },
    errorAlerts: { type: Boolean, default: true },
    cpuThreshold: { type: Number, default: 80, min: 50, max: 100 },
    memoryThreshold: { type: Number, default: 80, min: 50, max: 100 }
  },

  // Network Settings
  network: {
    port: { type: Number, default: 4000, min: 1024, max: 65535 },
    host: { type: String, default: '0.0.0.0' },
    corsEnabled: { type: Boolean, default: true },
    rateLimit: { type: Number, default: 100, min: 10, max: 1000 },
    timeout: { type: Number, default: 30, min: 5, max: 300 },
    sslEnabled: { type: Boolean, default: false },
    sslCertPath: { type: String, default: '' },
    sslKeyPath: { type: String, default: '' }
  },

  // Agent Settings
  agent: {
    defaultBackendUrl: { type: String, default: 'http://127.0.0.1:4000/api' },
    reportInterval: { type: Number, default: 30, min: 5, max: 300 },
    commandPollInterval: { type: Number, default: 5, min: 1, max: 60 },
    retryAttempts: { type: Number, default: 3, min: 1, max: 10 },
    retryDelay: { type: Number, default: 2, min: 1, max: 30 },
    logLevel: { type: String, enum: ['DEBUG', 'INFO', 'WARNING', 'ERROR'], default: 'INFO' },
    autoStart: { type: Boolean, default: true },
    updateCheck: { type: Boolean, default: true }
  },

  // UI Settings
  ui: {
    theme: { type: String, enum: ['light', 'dark', 'auto'], default: 'auto' },
    language: { type: String, default: 'en' },
    timezone: { type: String, default: 'UTC' },
    dateFormat: { type: String, default: 'MM/DD/YYYY' },
    timeFormat: { type: String, enum: ['12h', '24h'], default: '12h' },
    showNotifications: { type: Boolean, default: true },
    compactMode: { type: Boolean, default: false },
    animations: { type: Boolean, default: true }
  },

  // AI & Question Generation Settings
  ai: {
    enabled: { type: Boolean, default: false },
    provider: { type: String, enum: ['gemini', 'openai', 'none'], default: 'gemini' },
    geminiApiKey: { type: String, default: '' },
    geminiModel: { type: String, default: 'gemini-2.0-flash' },
    defaultQuestionCount: { type: Number, default: 5, min: 1, max: 50 },
    defaultDifficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
    temperature: { type: Number, default: 0.7, min: 0, max: 1 },
  },

  // Metadata
  lastUpdated: { type: Date, default: Date.now },
  version: { type: String, default: '2.1.0' }
}, {
  timestamps: true
});

// Create default settings if none exist
settingsSchema.statics.getSettings = async function() {
  let settings = await this.findOne();
  if (!settings) {
    settings = new this();
    await settings.save();
  }
  return settings;
};

// Update settings
settingsSchema.statics.updateSettings = async function(updates) {
  const settings = await this.getSettings();
  Object.assign(settings, updates);
  settings.lastUpdated = new Date();
  return await settings.save();
};

// Reset to defaults
settingsSchema.statics.resetToDefaults = async function() {
  // Delete existing settings and create new ones
  await this.deleteMany({});
  const settings = new this();
  settings.lastUpdated = new Date();
  return await settings.save();
};

module.exports = mongoose.model('Settings', settingsSchema); 