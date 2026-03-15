const mongoose = require('mongoose');

const activityEventSchema = new mongoose.Schema({
  deviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Device', required: true },
  type: { type: String, required: true }, // e.g., foreground, process_start, process_stop, network
  details: { type: mongoose.Schema.Types.Mixed },
  // Hashed domain value (HMAC-SHA256) when the event relates to network domains
  domainHash: { type: String, index: true, required: false },
  timestamp: { type: Date, default: Date.now }
});

activityEventSchema.index({ deviceId: 1, timestamp: -1 });
// Note: domainHash already has field-level index: true

module.exports = mongoose.model('ActivityEvent', activityEventSchema);
