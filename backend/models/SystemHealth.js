/**
 * System Health Model
 * Stores hardware health metrics for inventory and at-risk machine detection
 */

const mongoose = require('mongoose');

const systemHealthSchema = new mongoose.Schema({
  // Device reference
  deviceId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Device',
    required: true,
    index: true
  },
  
  // Multi-tenancy
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true,
    index: true
  },
  
  // Collection timestamp (TTL index defined below — do not add field-level index: true)
  collectedAt: {
    type: Date,
    default: Date.now
  },
  
  // CPU Metrics
  cpu: {
    model: String,
    cores: Number,
    threads: Number,
    speed: Number, // MHz
    temperature: Number, // Celsius
    usage: Number, // Percentage
    loadAverage: [Number] // 1, 5, 15 min
  },
  
  // Memory Metrics
  memory: {
    total: Number, // bytes
    used: Number,
    free: Number,
    usagePercent: Number,
    swapTotal: Number,
    swapUsed: Number
  },
  
  // Disk Metrics
  disks: [{
    device: String,
    mountPoint: String,
    fileSystem: String,
    total: Number, // bytes
    used: Number,
    free: Number,
    usagePercent: Number,
    // SMART data
    smart: {
      healthy: Boolean,
      temperature: Number,
      powerOnHours: Number,
      reallocatedSectors: Number,
      pendingSectors: Number,
      uncorrectableSectors: Number
    }
  }],
  
  // Network Metrics
  network: {
    interfaces: [{
      name: String,
      mac: String,
      ip4: String,
      ip6: String,
      speed: Number, // Mbps
      isUp: Boolean
    }],
    bytesIn: Number,
    bytesOut: Number,
    packetsIn: Number,
    packetsOut: Number
  },
  
  // GPU Metrics (if available)
  gpu: [{
    vendor: String,
    model: String,
    vram: Number, // bytes
    temperature: Number,
    usage: Number,
    driver: String
  }],
  
  // Software Inventory
  software: {
    os: {
      platform: String,
      distro: String,
      release: String,
      kernel: String,
      arch: String
    },
    installedApps: [{
      name: String,
      version: String,
      publisher: String,
      installDate: Date
    }],
    // Critical software versions
    runtimes: {
      node: String,
      python: String,
      java: String,
      dotnet: String
    },
    // Security software
    antivirus: {
      name: String,
      version: String,
      definitionsDate: Date,
      enabled: Boolean
    },
    // Browser versions
    browsers: [{
      name: String,
      version: String
    }]
  },
  
  // Boot and Uptime
  system: {
    uptime: Number, // seconds
    bootTime: Date,
    lastReboot: Date,
    biosVersion: String,
    serialNumber: String,
    manufacturer: String,
    model: String
  },
  
  // Health Score (computed)
  healthScore: {
    type: Number,
    min: 0,
    max: 100,
    default: 100
  },
  
  // Risk Flags
  riskFlags: [{
    category: {
      type: String,
      enum: ['disk', 'memory', 'cpu', 'temperature', 'security', 'software', 'network']
    },
    severity: {
      type: String,
      enum: ['low', 'medium', 'high', 'critical']
    },
    message: String,
    detectedAt: Date
  }],
  
  // Overall risk level
  riskLevel: {
    type: String,
    enum: ['healthy', 'low', 'medium', 'high', 'critical'],
    default: 'healthy',
    index: true
  },
  
  // Agent version
  agentVersion: String
}, {
  timestamps: true
});

// Indexes
systemHealthSchema.index({ deviceId: 1, collectedAt: -1 });
systemHealthSchema.index({ organizationId: 1, riskLevel: 1 });
systemHealthSchema.index({ organizationId: 1, collectedAt: -1 });
systemHealthSchema.index({ 'riskFlags.severity': 1 });

// TTL - keep 30 days of health snapshots
systemHealthSchema.index({ collectedAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

// Calculate health score before save
systemHealthSchema.pre('save', function(next) {
  let score = 100;
  const flags = [];
  
  // CPU temperature check
  if (this.cpu?.temperature > 85) {
    score -= 20;
    flags.push({
      category: 'temperature',
      severity: this.cpu.temperature > 95 ? 'critical' : 'high',
      message: `CPU temperature critical: ${this.cpu.temperature}°C`,
      detectedAt: new Date()
    });
  } else if (this.cpu?.temperature > 75) {
    score -= 10;
    flags.push({
      category: 'temperature',
      severity: 'medium',
      message: `CPU temperature elevated: ${this.cpu.temperature}°C`,
      detectedAt: new Date()
    });
  }
  
  // Memory usage check
  if (this.memory?.usagePercent > 95) {
    score -= 15;
    flags.push({
      category: 'memory',
      severity: 'high',
      message: `Memory usage critical: ${this.memory.usagePercent}%`,
      detectedAt: new Date()
    });
  } else if (this.memory?.usagePercent > 85) {
    score -= 5;
    flags.push({
      category: 'memory',
      severity: 'medium',
      message: `Memory usage high: ${this.memory.usagePercent}%`,
      detectedAt: new Date()
    });
  }
  
  // Disk checks
  if (this.disks?.length) {
    for (const disk of this.disks) {
      if (disk.usagePercent > 95) {
        score -= 15;
        flags.push({
          category: 'disk',
          severity: 'high',
          message: `Disk ${disk.mountPoint} nearly full: ${disk.usagePercent}%`,
          detectedAt: new Date()
        });
      }
      if (disk.smart && !disk.smart.healthy) {
        score -= 25;
        flags.push({
          category: 'disk',
          severity: 'critical',
          message: `Disk ${disk.device} SMART failure detected`,
          detectedAt: new Date()
        });
      }
    }
  }
  
  // Set risk level based on score
  if (score >= 90) this.riskLevel = 'healthy';
  else if (score >= 75) this.riskLevel = 'low';
  else if (score >= 50) this.riskLevel = 'medium';
  else if (score >= 25) this.riskLevel = 'high';
  else this.riskLevel = 'critical';
  
  this.healthScore = Math.max(0, score);
  this.riskFlags = flags;
  
  next();
});

// Static: Get latest health for a device
systemHealthSchema.statics.getLatest = function(deviceId) {
  return this.findOne({ deviceId }).sort({ collectedAt: -1 }).lean();
};

// Static: Get at-risk machines
systemHealthSchema.statics.getAtRiskMachines = async function(organizationId) {
  // Get latest health record per device with risk
  return this.aggregate([
    {
      $match: {
        organizationId: new mongoose.Types.ObjectId(organizationId),
        riskLevel: { $in: ['medium', 'high', 'critical'] }
      }
    },
    { $sort: { collectedAt: -1 } },
    {
      $group: {
        _id: '$deviceId',
        latestHealth: { $first: '$$ROOT' }
      }
    },
    { $replaceRoot: { newRoot: '$latestHealth' } },
    { $sort: { healthScore: 1 } },
    {
      $lookup: {
        from: 'devices',
        localField: 'deviceId',
        foreignField: '_id',
        as: 'device'
      }
    },
    { $unwind: '$device' }
  ]);
};

module.exports = mongoose.model('SystemHealth', systemHealthSchema);
