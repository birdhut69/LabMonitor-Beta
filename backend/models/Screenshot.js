const mongoose = require('mongoose');

const ScreenshotSchema = new mongoose.Schema({
  deviceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Device', required: true },
  // objectKey is present when using S3/object storage. Make optional for local-file storage.
  objectKey: { type: String },
  thumbnailKey: { type: String },
  filename: { type: String },
  size: { type: Number },
  thumbnailSize: { type: Number },
  hash: { type: String }, // SHA256 hash for deduplication
  type: { type: String, default: 'manual' }, // manual | thumbnail | screen_viewing_fallback
  uploadedAt: { type: Date, default: Date.now },
  timestamp: { type: Date }, // original capture timestamp from agent
  viewedAt: { type: Date },
  viewer: { type: String },
  deleted: { type: Boolean, default: false },
  autoDeleted: { type: Boolean, default: false }
});

// ============================================================================
// INDEXES for Performance Optimization
// ============================================================================

// Compound index for querying screenshots by device
ScreenshotSchema.index({ deviceId: 1, uploadedAt: -1 });

// Index for hash-based deduplication (used by upload endpoint)
ScreenshotSchema.index({ deviceId: 1, hash: 1 });

// Index for deleted flag (cleanup queries)
ScreenshotSchema.index({ deleted: 1, uploadedAt: 1 });

// TTL index to automatically delete screenshots after 24 hours
// This helps with storage management for temporary screenshots
// NOTE: MongoDB TTL only removes DB documents. Actual file cleanup
// is handled by screenshotCleanup service which runs every hour.
ScreenshotSchema.index({ uploadedAt: 1 }, { expireAfterSeconds: 86400 }); // 24 hours

module.exports = mongoose.model('Screenshot', ScreenshotSchema);
