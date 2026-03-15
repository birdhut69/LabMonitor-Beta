/**
 * Lab Floor Plan Model
 * Stores floor plan layouts with device positions for visual lab management
 */

const mongoose = require('mongoose');

const labFloorPlanSchema = new mongoose.Schema({
  // Lab reference
  labId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Lab',
    required: true,
    unique: true
  },
  
  // Multi-tenancy
  organizationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Organization',
    required: true,
    index: true
  },
  
  // Floor plan dimensions
  dimensions: {
    width: {
      type: Number,
      required: true,
      min: 100,
      max: 5000,
      default: 800
    },
    height: {
      type: Number,
      required: true,
      min: 100,
      max: 5000,
      default: 600
    },
    // Grid size for snapping
    gridSize: {
      type: Number,
      default: 20,
      min: 5,
      max: 100
    }
  },
  
  // Background image (optional)
  background: {
    imageUrl: String,
    opacity: {
      type: Number,
      default: 0.3,
      min: 0,
      max: 1
    },
    // Stored as base64 if uploaded
    imageData: String
  },
  
  // Device placements
  devicePlacements: [{
    deviceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Device',
      required: true
    },
    // Position on canvas
    x: {
      type: Number,
      required: true
    },
    y: {
      type: Number,
      required: true
    },
    // Rotation in degrees
    rotation: {
      type: Number,
      default: 0,
      min: 0,
      max: 360
    },
    // Scale
    scale: {
      type: Number,
      default: 1,
      min: 0.5,
      max: 2
    },
    // Custom label (overrides device name)
    label: String,
    // Icon type
    iconType: {
      type: String,
      enum: ['desktop', 'laptop', 'server', 'printer', 'projector', 'custom'],
      default: 'desktop'
    },
    // Custom icon URL
    customIconUrl: String,
    // Visibility
    visible: {
      type: Boolean,
      default: true
    }
  }],
  
  // Static elements (furniture, walls, etc.)
  elements: [{
    type: {
      type: String,
      enum: ['desk', 'chair', 'wall', 'door', 'window', 'whiteboard', 'projector-screen', 'text', 'rectangle', 'circle', 'line', 'custom'],
      required: true
    },
    x: Number,
    y: Number,
    width: Number,
    height: Number,
    rotation: {
      type: Number,
      default: 0
    },
    // For lines
    x2: Number,
    y2: Number,
    // Styling
    fill: String,
    stroke: String,
    strokeWidth: {
      type: Number,
      default: 1
    },
    opacity: {
      type: Number,
      default: 1
    },
    // For text elements
    text: String,
    fontSize: Number,
    // Custom image
    imageUrl: String,
    // Z-index for layering
    zIndex: {
      type: Number,
      default: 0
    },
    // Locked elements can't be moved
    locked: {
      type: Boolean,
      default: false
    }
  }],
  
  // Zones (groupings of devices)
  zones: [{
    name: {
      type: String,
      required: true
    },
    color: {
      type: String,
      default: '#3B82F6'
    },
    // Polygon points
    points: [{
      x: Number,
      y: Number
    }],
    // Or rectangle bounds
    bounds: {
      x: Number,
      y: Number,
      width: Number,
      height: Number
    },
    opacity: {
      type: Number,
      default: 0.2
    }
  }],
  
  // View settings
  viewSettings: {
    showGrid: {
      type: Boolean,
      default: true
    },
    showLabels: {
      type: Boolean,
      default: true
    },
    showStatus: {
      type: Boolean,
      default: true
    },
    showZones: {
      type: Boolean,
      default: true
    },
    defaultZoom: {
      type: Number,
      default: 1,
      min: 0.1,
      max: 3
    }
  },
  
  // Metadata
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  lastModifiedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  },
  
  // Version for optimistic locking
  version: {
    type: Number,
    default: 1
  }
}, {
  timestamps: true
});

// Indexes
labFloorPlanSchema.index({ labId: 1 });
labFloorPlanSchema.index({ organizationId: 1 });

// Pre-save hook to increment version
labFloorPlanSchema.pre('save', function(next) {
  if (this.isModified() && !this.isNew) {
    this.version += 1;
  }
  this.updatedAt = new Date();
  next();
});

// Method to get device positions with live status
labFloorPlanSchema.methods.getDevicePositionsWithStatus = async function() {
  const Device = mongoose.model('Device');
  const deviceIds = this.devicePlacements.map(p => p.deviceId);
  
  const devices = await Device.find({ _id: { $in: deviceIds } })
    .select('name deviceId isOnline status examMode attentionRequired cpu memory')
    .lean();
  
  const deviceMap = new Map(devices.map(d => [d._id.toString(), d]));
  
  return this.devicePlacements.map(p => ({
    ...p.toObject(),
    device: deviceMap.get(p.deviceId.toString()) || null
  }));
};

// Static: Get or create floor plan for lab
labFloorPlanSchema.statics.getOrCreate = async function(labId, organizationId) {
  let floorPlan = await this.findOne({ labId });
  
  if (!floorPlan) {
    floorPlan = new this({
      labId,
      organizationId,
      dimensions: { width: 800, height: 600, gridSize: 20 },
      devicePlacements: [],
      elements: [],
      zones: []
    });
    await floorPlan.save();
  }
  
  return floorPlan;
};

module.exports = mongoose.model('LabFloorPlan', labFloorPlanSchema);
