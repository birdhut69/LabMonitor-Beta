const mongoose = require('mongoose');

const broadcastSchema = new mongoose.Schema({
  sessionId: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  teacherId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  teacherName: {
    type: String,
    required: true
  },
  status: {
    type: String,
    enum: ['active', 'stopped'],
    default: 'active',
    index: true
  },
  deviceIds: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Device'
  }],
  startTime: {
    type: Date,
    default: Date.now,
    index: true
  },
  endTime: {
    type: Date
  },
  connectedDevices: [{
    deviceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Device'
    },
    connectedAt: {
      type: Date,
      default: Date.now
    },
    disconnectedAt: {
      type: Date
    }
  }],
  autoConnect: {
    type: Boolean,
    default: true
  },
  exitPin: {
    type: String,
    default: undefined
  },
  sfuUrl: {
    type: String,
    default: undefined
  },
  metadata: {
    totalViewers: { type: Number, default: 0 },
    duration: { type: Number, default: 0 }, // seconds
    peakViewers: { type: Number, default: 0 }
  }
}, {
  timestamps: true
});

// Compound index for efficient queries
broadcastSchema.index({ status: 1, startTime: -1 });

// Method to mark broadcast as stopped
broadcastSchema.methods.stop = async function() {
  this.status = 'stopped';
  this.endTime = new Date();
  this.metadata.duration = Math.floor((this.endTime - this.startTime) / 1000);
  return await this.save();
};

// Method to add connected device
broadcastSchema.methods.addConnectedDevice = async function(deviceId) {
  const existing = this.connectedDevices.find(
    d => d.deviceId.toString() === deviceId.toString()
  );
  
  if (!existing) {
    this.connectedDevices.push({ deviceId, connectedAt: new Date() });
    this.metadata.totalViewers = this.connectedDevices.length;
    
    // Update peak viewers
    const currentViewers = this.connectedDevices.filter(d => !d.disconnectedAt).length;
    if (currentViewers > this.metadata.peakViewers) {
      this.metadata.peakViewers = currentViewers;
    }
    
    await this.save();
  }
};

// Method to remove connected device
broadcastSchema.methods.removeConnectedDevice = async function(deviceId) {
  const device = this.connectedDevices.find(
    d => d.deviceId.toString() === deviceId.toString() && !d.disconnectedAt
  );
  
  if (device) {
    device.disconnectedAt = new Date();
    await this.save();
  }
};

module.exports = mongoose.model('Broadcast', broadcastSchema);
