const mongoose = require('mongoose');
const ActivityEvent = require('../models/ActivityEvent');
const { normalizeAppName } = require('../utils/appNameResolver');
const ActivitySummary = require('../models/ActivitySummary');
const Device = require('../models/Device');
const logger = require('../utils/logger');

let timer = null;

async function computeSummaryForDevice(deviceId, start, end) {
  const match = { deviceId: new mongoose.Types.ObjectId(deviceId), timestamp: { $gte: start, $lte: end } };

  const agg = await ActivityEvent.aggregate([
    { $match: match },
    {
      $group: {
        _id: null,
        firstSeen: { $min: '$timestamp' },
        lastSeen: { $max: '$timestamp' },
        domainHashes: { $addToSet: '$details.domainHash' },
        apps_app: { $addToSet: '$details.app' },
        apps_name: { $addToSet: '$details.name' },
        apps_foreground: { $addToSet: '$details.foregroundApp' },
        apps_processName: { $addToSet: '$details.processName' },
        apps_application: { $addToSet: '$details.application' },
      }
    }
  ]).exec();

  const appsSet = new Set();
  const a = (agg && agg[0]) || {};
  const pushArr = (arr) => { if (Array.isArray(arr)) arr.forEach(v => { if (v) appsSet.add(String(v)); }); };
  pushArr(a.apps_app); pushArr(a.apps_name); pushArr(a.apps_foreground); pushArr(a.apps_processName); pushArr(a.apps_application);

  // Normalize application names before storing summary
  const rawApps = Array.from(appsSet);
  const applications = Array.from(new Set(rawApps.map(x => normalizeAppName(x)).filter(Boolean))).sort();

  const summary = {
    startTime: a.firstSeen || null,
    endTime: a.lastSeen || null,
    domainHashes: (a.domainHashes || []).filter(Boolean),
    applications
  };

  return summary;
}

async function runOnce() {
  try {
    const end = new Date();
    // Align start to previous hour
    const start = new Date(end);
    start.setMinutes(0, 0, 0);
    // compute for the previous hour window
    const prevEnd = new Date(start);
    const prevStart = new Date(start);
    prevStart.setHours(prevStart.getHours() - 1);

    // find devices with recent activity in that window
    const deviceIds = await ActivityEvent.distinct('deviceId', { timestamp: { $gte: prevStart, $lt: prevEnd } });
    if (!deviceIds || deviceIds.length === 0) return;

    logger.info({ count: deviceIds.length }, 'activitySummaryAggregator: computing summaries for devices');

    for (const dId of deviceIds) {
      try {
        const existing = await ActivitySummary.findOne({ deviceId: dId, rangeStart: prevStart, rangeEnd: prevEnd }).lean();
        if (existing) continue; // already computed
        const summary = await computeSummaryForDevice(dId, prevStart, prevEnd);
        await ActivitySummary.create({ deviceId: dId, rangeStart: prevStart, rangeEnd: prevEnd, summary });
      } catch (e) {
        logger.warn({ err: e, deviceId: dId }, 'activitySummaryAggregator: failed for device');
      }
    }
  } catch (err) {
    logger.error({ err }, 'activitySummaryAggregator failed');
  }
}

function start(intervalMs) {
  if (timer) return;
  const ms = intervalMs || (5 * 60 * 1000); // default every 5 minutes
  logger.info({ intervalMs: ms }, 'activitySummaryAggregator started');
  // run immediately then schedule
  runOnce().catch(e => logger.error({ e }, 'activitySummaryAggregator initial run failed'));
  timer = setInterval(() => runOnce().catch(e => logger.error({ e }, 'activitySummaryAggregator run failed')), ms);
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { start, stop };
