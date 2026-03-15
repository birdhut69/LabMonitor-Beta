const mongoose = require('mongoose');

const activitySummarySchema = new mongoose.Schema({
  deviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Device', required: true },
  rangeStart: { type: Date, required: true },
  rangeEnd: { type: Date, required: true },
  summary: { type: mongoose.Schema.Types.Mixed, required: true },
  createdAt: { type: Date, default: Date.now }
});

activitySummarySchema.index({ deviceId: 1, rangeStart: 1, rangeEnd: 1 }, { unique: true });
activitySummarySchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 7 }); // keep summaries 7 days

module.exports = mongoose.model('ActivitySummary', activitySummarySchema);
