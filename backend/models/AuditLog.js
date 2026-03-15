const mongoose = require('mongoose');

const auditLogSchema = new mongoose.Schema({
  event: { type: String, required: true, index: true },
  actor: {
    type: { type: String, enum: ['user', 'device', 'system'], required: true },
    id: String,
    username: String,
    email: String,
    role: String,
    deviceId: String,
    ipAddress: String,
    userAgent: String
  },
  target: {
    type: { type: String },
    id: String,
    name: String,
    details: mongoose.Schema.Types.Mixed
  },
  action: {
    method: String,
    endpoint: String,
    status: mongoose.Schema.Types.Mixed,
    statusCode: Number,
    errorMessage: String
  },
  metadata: mongoose.Schema.Types.Mixed,
  timestamp: { type: Date, default: Date.now, index: true }
}, { collection: 'auditlogs', timestamps: false });

// Static: create a new audit log entry
auditLogSchema.statics.log = async function(entry) {
  try {
    if (!entry || !entry.event) return null;
    const doc = new this(entry);
    await doc.save();
    return doc;
  } catch (err) {
    try { console.error('AuditLog.log error', err && err.message ? err.message : err); } catch (e) {}
    return null;
  }
};

auditLogSchema.statics.getByActor = function(actorId, options = {}) {
  const { limit = 100, skip = 0, startDate, endDate } = options;
  const query = { 'actor.id': actorId };
  if (startDate || endDate) {
    query.timestamp = {};
    if (startDate) query.timestamp.$gte = new Date(startDate);
    if (endDate) query.timestamp.$lte = new Date(endDate);
  }
  return this.find(query).sort({ timestamp: -1 }).limit(limit).skip(skip).lean();
};

auditLogSchema.statics.getByTarget = function(targetId, options = {}) {
  const { limit = 100, skip = 0, startDate, endDate } = options;
  const query = { 'target.id': targetId };
  if (startDate || endDate) {
    query.timestamp = {};
    if (startDate) query.timestamp.$gte = new Date(startDate);
    if (endDate) query.timestamp.$lte = new Date(endDate);
  }
  return this.find(query).sort({ timestamp: -1 }).limit(limit).skip(skip).lean();
};

auditLogSchema.statics.getByEvent = function(event, options = {}) {
  const { limit = 100, skip = 0, startDate, endDate } = options;
  const query = { event };
  if (startDate || endDate) {
    query.timestamp = {};
    if (startDate) query.timestamp.$gte = new Date(startDate);
    if (endDate) query.timestamp.$lte = new Date(endDate);
  }
  return this.find(query).sort({ timestamp: -1 }).limit(limit).skip(skip).lean();
};

auditLogSchema.statics.getSecurityEvents = function(options = {}) {
  const { limit = 100, skip = 0, startDate, endDate } = options;
  const eventOr = [
    { event: { $regex: '^security\\.' } },
    { event: { $regex: '^auth\\.' } },
    { event: { $regex: '^agent\\.' } },
    { event: 'security.unauthorized_access' },
    { event: 'auth.failed_login' }
  ];
  const query = { $or: eventOr };
  if (startDate || endDate) {
    query.timestamp = {};
    if (startDate) query.timestamp.$gte = new Date(startDate);
    if (endDate) query.timestamp.$lte = new Date(endDate);
  }
  return this.find(query).sort({ timestamp: -1 }).limit(limit).skip(skip).lean();
};

auditLogSchema.statics.getStatistics = async function(options = {}) {
  const { startDate, endDate, organizationId } = options;
  const matchStage = {};
  if (startDate || endDate) {
    matchStage.timestamp = {};
    if (startDate) matchStage.timestamp.$gte = new Date(startDate);
    if (endDate) matchStage.timestamp.$lte = new Date(endDate);
  }
  if (organizationId) matchStage['metadata.organizationId'] = new mongoose.Types.ObjectId(organizationId);
  const totalEvents = await this.countDocuments(matchStage);
  const byEventAgg = await this.aggregate([
    { $match: matchStage },
    { $group: { _id: '$event', count: { $sum: 1 } } },
    { $sort: { count: -1 } }
  ]);
  const byEvent = {};
  byEventAgg.forEach(row => { byEvent[row._id] = row.count; });
  const byActorAgg = await this.aggregate([
    { $match: matchStage },
    { $group: { _id: '$actor.id', count: { $sum: 1 } } },
    { $sort: { count: -1 } }
  ]);
  const byActor = {};
  byActorAgg.forEach(row => { if (row._id) byActor[row._id] = row.count; });
  return { totalEvents, byEvent, byActor };
};

const AuditLog = mongoose.model('AuditLog', auditLogSchema);

module.exports = AuditLog;

