const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const config = require('../config');
const Device = require('../models/Device');
const Log = require('../models/Log');
const Screenshot = require('../models/Screenshot');
const storage = require('../utils/storage');
const CommandService = require('../services/CommandService');
const { protect } = require('../middleware/auth');
const logger = require('../utils/logger');
const fs = require('fs');
const path = require('path');
const Broadcast = require('../models/Broadcast');
const UsageTracker = require('../utils/usageTracker');
const { getQueue } = require('../services/queueService');

// Safely load optional image-processing dependencies at module level
let sharp;
try { sharp = require('sharp'); } catch (_e) { sharp = null; }
let nodeFetch;
try { nodeFetch = require('node-fetch'); } catch (_e) { nodeFetch = null; }

// Recording safety limits
const MAX_RECORDING_FRAMES = parseInt(process.env.MAX_RECORDING_FRAMES || '500', 10); // ~8 min at 1fps

// All screen-viewing routes require authentication
router.use(protect);

// GET /api/screen-viewing/session/:deviceId - Get session token for device
router.get('/session/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    
    // Check if device exists and is online
    const device = await Device.findById(deviceId);
    if (!device) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Check if device is online (within last 2 minutes — generous window to
    // accommodate heartbeat timing and network delays)
    const now = Date.now();
    const lastSeen = new Date(device.lastSeen).getTime();
    const isOnline = device.isOnline || (now - lastSeen) < 120000; // 2 minutes

    if (!isOnline) {
      return res.status(400).json({ error: 'Device is offline' });
    }

    // Generate cryptographically random session token (not deterministic)
    const sessionToken = crypto.randomBytes(32).toString('hex');

    // Log the screen viewing session
    await Log.create({
      deviceId: deviceId,
      type: 'screen_viewing',
      message: 'Screen viewing session started',
      details: {
        action: 'start_viewing',
        sessionToken: sessionToken.substring(0, 16) + '...' // Log partial token for security
      }
    });

    // Set a short-lived HttpOnly cookie so browser clients can authenticate the WS
    // without embedding tokens in URLs. Cookie expires in 30s.
    res.cookie('ws_session', sessionToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'Strict',
      maxAge: 30 * 1000
    });

    res.json({
      success: true,
      sessionToken,
      deviceId,
      deviceName: device.name,
      websocketUrl: `ws://${req.get('host')}/ws?deviceId=${deviceId}`
    });

  } catch (error) {
    logger.error('Screen viewing session error:', error);
    res.status(500).json({ error: 'Failed to create viewing session' });
  }
});

// POST /api/screen-viewing/start/:deviceId - Start screen viewing
router.post('/start/:deviceId', async (req, res) => {
  const startTime = Date.now();
  
  try {
    const { deviceId } = req.params;
    const { interval = 1000 } = req.body; // Default 1 second for responsive viewing

    // Validate interval (between 500ms-10 seconds)
    if (interval < 500 || interval > 10000) {
      return res.status(400).json({ error: 'Interval must be between 500ms and 10 seconds' });
    }

    // Check if device exists
    const device = await Device.findById(deviceId);
    if (!device) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Privacy Shield: block screen viewing for devices in an active broadcast.
    // This protects student privacy — the teacher should not spy on individual
    // student screens while they are supposed to be watching the broadcast.
    const activeBroadcast = await Broadcast.findOne({
      status: 'active',
      deviceIds: device._id
    }).lean();
    if (activeBroadcast) {
      return res.status(403).json({
        error: 'Screen viewing is disabled while a broadcast is active — student privacy is protected',
        broadcastSessionId: activeBroadcast.sessionId
      });
    }

    // Send start viewing command to device via CommandService
    const cmd = await CommandService.sendCommand(deviceId, 'start_screen_viewing', { interval }, req.user?._id);

    await Log.create({
      deviceId: deviceId,
      type: 'command',
      message: `Start screen viewing (${interval}ms interval)`
    });

    // Track screen viewing start
    try {
      await UsageTracker.trackScreenViewStart(
        req.user?._id,
        req.user?.username,
        deviceId,
        req.session?.id
      );
    } catch (trackErr) {
      logger.warn('Failed to track screen view start:', { error: trackErr.message });
    }

    res.json({
      success: true,
      command: cmd,
      message: 'Screen viewing started'
    });

  } catch (error) {
    logger.error('Start screen viewing error:', error);
    res.status(500).json({ error: 'Failed to start screen viewing' });
  }
});

// POST /api/screen-viewing/presign-upload - Get a presigned PUT URL for agent to upload screenshot
router.post('/presign-upload/:deviceId', async (req, res) => {
  try {
    if (!storage.isS3Enabled()) return res.status(400).json({ error: 's3_not_enabled' });
    const { deviceId } = req.params;
    const { filename } = req.body;
    const device = await Device.findById(deviceId);
    if (!device) return res.status(404).json({ error: 'Device not found' });

    const { key, url, expiresIn } = await storage.getPresignedUpload(deviceId, filename || 'screenshot.jpg');

    // create metadata entry (uploadedAt will be set when ACK or after upload)
    const shot = await Screenshot.create({ deviceId: device._id, objectKey: key, filename: filename || null });

    // Enqueue thumbnail generation job (best-effort)
    try {
      const q = getQueue('thumbnail');
      await q.add({ screenshotId: shot._id, objectKey: key, deviceId: String(device._id), filename: filename || null }, { attempts: 3, backoff: { type: 'exponential', delay: 2000 } });
    } catch (e) {
      logger.warn('Failed to enqueue thumbnail job:', { error: e && e.message ? e.message : e });
    }

    res.json({ success: true, uploadUrl: url, key, expiresIn, screenshotId: shot._id });
  } catch (err) {
    logger.error('Presign upload error:', err);
    res.status(500).json({ error: 'failed_to_get_presigned_upload' });
  }
});

// GET /api/screen-viewing/presign-download/:objectKey - get presigned GET URL
router.get('/presign-download', async (req, res) => {
  try {
    if (!storage.isS3Enabled()) return res.status(400).json({ error: 's3_not_enabled' });
    const { key } = req.query;
    if (!key) return res.status(400).json({ error: 'missing_key' });
    const pres = await storage.getPresignedGet(key);
    res.json({ success: true, url: pres.url, expiresIn: pres.expiresIn });
  } catch (err) {
    logger.error('Presign download error:', err);
    res.status(500).json({ error: 'failed_to_get_presigned_download' });
  }
});

// POST /api/screen-viewing/ack - acknowledge viewing; delete binary from S3 but keep metadata
router.post('/ack', async (req, res) => {
  try {
    // Accept either S3-backed screenshots (screenshotId) or local files (screenshotId or filename)
    const { screenshotId, filename, viewer } = req.body;
    if (!screenshotId && !filename) return res.status(400).json({ error: 'missing_screenshot_id_or_filename' });

    // Prefer lookup by screenshotId
    let shot = null;
    if (screenshotId) {
      shot = await Screenshot.findById(screenshotId);
      if (!shot && !filename) return res.status(404).json({ error: 'screenshot_not_found' });
    }

    // If we don't have a DB entry but a filename was provided, try to find it
    if (!shot && filename) {
      shot = await Screenshot.findOne({ filename }).exec();
    }

    // If still not found and filename provided, we will attempt best-effort deletion of local file
    if (!shot && filename) {
      try {
        const filepath = path.join(__dirname, '..', 'screenshots', filename);
        if (!fs.existsSync(filepath)) return res.status(404).json({ error: 'screenshot_not_found' });
        fs.unlinkSync(filepath);
        return res.json({ success: true });
      } catch (e) {
        logger.error('Failed to delete local screenshot file', e);
        return res.status(500).json({ error: 'failed_to_delete_local_file' });
      }
    }

    if (!shot) return res.status(404).json({ error: 'screenshot_not_found' });

    // If this entry points to an objectKey (S3), delete via storage API
    if (shot.objectKey && storage.isS3Enabled()) {
      try {
        await storage.deleteObject(shot.objectKey);
        shot.deleted = true;
        shot.viewedAt = new Date();
        shot.viewer = viewer || 'unknown';
        await shot.save();
        return res.json({ success: true });
      } catch (e) {
        logger.error('Failed to delete screenshot object', e);
        // Mark viewedAt even on failure
        shot.viewedAt = new Date();
        shot.viewer = viewer || 'unknown';
        await shot.save();
        return res.status(500).json({ error: 'failed_to_delete_object' });
      }
    }

    // Otherwise assume local file (delete file and update metadata)
    try {
      if (shot.filename) {
        const filepath = path.join(__dirname, '..', 'screenshots', shot.filename);
        if (fs.existsSync(filepath)) fs.unlinkSync(filepath);
      }
      shot.deleted = true;
      shot.viewedAt = new Date();
      shot.viewer = viewer || 'unknown';
      await shot.save();
      return res.json({ success: true });
    } catch (e) {
      logger.error('Failed to delete local screenshot', e);
      shot.viewedAt = new Date();
      shot.viewer = viewer || 'unknown';
      await shot.save();
      return res.status(500).json({ error: 'failed_to_delete_local_file' });
    }
  } catch (err) {
    logger.error('ACK error:', err);
    res.status(500).json({ error: 'ack_failed' });
  }
});

// POST /api/screen-viewing/stop/:deviceId - Stop screen viewing
router.post('/stop/:deviceId', async (req, res) => {
  
  try {
    const { deviceId } = req.params;

    // Check if device exists
    const device = await Device.findById(deviceId);
    if (!device) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Send stop viewing command to device via CommandService
    const cmd = await CommandService.sendCommand(deviceId, 'stop_screen_viewing', {}, req.user?._id);

    await Log.create({
      deviceId: deviceId,
      type: 'command',
      message: 'Stop screen viewing'
    });

    // Force stop any active WebSocket sessions
    const screenshotWSS = req.app.locals.screenshotWSS;
    if (screenshotWSS) {
      screenshotWSS.stopViewing(deviceId);
    }

    // Track screen viewing stop (duration not available without session tracking)
    try {
      await UsageTracker.trackScreenViewStop(
        req.user?._id,
        req.user?.username,
        deviceId,
        0, // Duration would require session-based tracking
        req.session?.id
      );
    } catch (trackErr) {
      logger.warn('Failed to track screen view stop:', { error: trackErr.message });
    }

    res.json({
      success: true,
      command: cmd,
      message: 'Screen viewing stopped'
    });

  } catch (error) {
    logger.error('Stop screen viewing error:', error);
    res.status(500).json({ error: 'Failed to stop screen viewing' });
  }
});

// GET /api/screen-viewing/status/:deviceId - Get viewing status
router.get('/status/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    
    const screenshotWSS = req.app.locals.screenshotWSS;
    if (!screenshotWSS) {
      return res.json({
        isViewing: false,
        activeConnections: 0,
        lastUpdate: null
      });
    }

    const sessionInfo = screenshotWSS.getSessionInfo(deviceId);
    
    res.json({
      isViewing: !!sessionInfo,
      activeConnections: sessionInfo?.activeConnections || 0,
      lastUpdate: sessionInfo?.lastUpdate || null,
      hasScreenshot: sessionInfo?.hasScreenshot || false
    });

  } catch (error) {
    logger.error('Get viewing status error:', error);
    res.status(500).json({ error: 'Failed to get viewing status' });
  }
});

// GET /api/screen-viewing/screenshots/:deviceId - Get recent screenshots
router.get('/screenshots/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const { limit = 10, paginated } = req.query;

    // Backwards-compatible toggle: when ?paginated=1 or true, return DB-backed paginated results
    if (paginated === '1' || String(paginated) === 'true') {
      const page = Math.max(1, parseInt(req.query.page || '1', 10));
      const l = Math.max(1, Math.min(100, parseInt(req.query.limit || String(limit), 10)));
      const query = { deviceId, deleted: { $ne: true } };
      const total = await Screenshot.countDocuments(query);
      const shots = await Screenshot.find(query)
        .sort({ uploadedAt: -1 })
        .skip((page - 1) * l)
        .limit(l)
        .lean();

      const screenshots = await Promise.all(shots.map(async (s) => {
        const fullUrl = s.objectKey && storage.isS3Enabled() ? (await storage.getPresignedGet(s.objectKey)).url : (s.filename ? `/api/screen-viewing/screenshot/${s.filename}` : null);
        let thumbUrl = null;
        if (s.thumbnailKey && storage.isS3Enabled()) {
          try { thumbUrl = (await storage.getPresignedGet(s.thumbnailKey)).url; } catch (e) { thumbUrl = null; }
        }
        if (!thumbUrl) {
          if (s.objectKey && storage.isS3Enabled()) thumbUrl = `/api/screen-viewing/screenshot/${s.objectKey}?thumbnail=true`;
          else if (s.filename) thumbUrl = `/api/screen-viewing/screenshot/${s.filename}?thumbnail=true`;
        }

        return {
          id: s._id,
          deviceId: s.deviceId,
          objectKey: s.objectKey,
          filename: s.filename,
          size: s.size,
          thumbnailSize: s.thumbnailSize,
          uploadedAt: s.uploadedAt,
          fullUrl,
          thumbUrl,
          viewedAt: s.viewedAt,
          deleted: !!s.deleted
        };
      }));

      return res.json({ success: true, page, limit: l, total, screenshots });
    }

    // If S3 is enabled, list from S3; otherwise read from local filesystem
    if (storage.isS3Enabled()) {
      const items = await storage.listScreenshots(deviceId, parseInt(limit));
      // generate presigned get URLs for each
      const screenshots = await Promise.all(items.map(async (it) => {
        const pres = await storage.getPresignedGet(it.key);
        return {
          key: it.key,
          timestamp: it.lastModified ? it.lastModified.getTime() : null,
          size: it.size,
          url: pres.url
        };
      }));
      return res.json({ screenshots });
    }

    const screenshotDir = path.join(__dirname, '..', 'screenshots');
    
    try {
      await fs.promises.access(screenshotDir);
    } catch {
      return res.json({ screenshots: [] });
    }

    // Get screenshot files for this device (async to avoid blocking event loop)
    const allFiles = await fs.promises.readdir(screenshotDir);
    const files = allFiles
      .filter(file => file.startsWith(`screenshot_${deviceId}_`) && !file.includes('_thumb.'))
      .sort((a, b) => {
        const timeA = parseInt(a.split('_')[2].split('.')[0]);
        const timeB = parseInt(b.split('_')[2].split('.')[0]);
        return timeB - timeA; // Sort by newest first
      })
      .slice(0, parseInt(limit));

    const screenshots = await Promise.all(files.map(async (file) => {
      const filepath = path.join(screenshotDir, file);
      const stats = await fs.promises.stat(filepath);
      // Check if a pre-generated _thumb.jpg exists on disk
      const thumbFilename = `${file}_thumb.jpg`;
      const thumbPath = path.join(screenshotDir, thumbFilename);
      let hasThumb = false;
      try { await fs.promises.access(thumbPath); hasThumb = true; } catch {}
      return {
        filename: file,
        timestamp: stats.mtime.getTime(),
        size: stats.size,
        url: `/api/screen-viewing/screenshot/${file}`,
        thumbUrl: hasThumb
          ? `/api/screen-viewing/screenshot/${thumbFilename}`
          : `/api/screen-viewing/screenshot/${file}?thumbnail=true`
      };
    }));

    res.json({ screenshots });

  } catch (error) {
    logger.error('Get screenshots error:', error);
    res.status(500).json({ error: 'Failed to get screenshots' });
  }
});

// New: paginated screenshots endpoint returning thumbnail + full URLs
router.get('/screenshots-paginated/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const page = Math.max(1, parseInt(req.query.page || '1', 10));
    const limit = Math.max(1, Math.min(100, parseInt(req.query.limit || '20', 10)));

    const query = { deviceId, deleted: { $ne: true } };
    const total = await Screenshot.countDocuments(query);
    const shots = await Screenshot.find(query)
      .sort({ uploadedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    const screenshots = await Promise.all(shots.map(async (s) => {
      const fullUrl = s.objectKey && storage.isS3Enabled() ? (await storage.getPresignedGet(s.objectKey)).url : (s.filename ? `/api/screen-viewing/screenshot/${s.filename}` : null);
      let thumbUrl = null;
      if (s.thumbnailKey && storage.isS3Enabled()) {
        try { thumbUrl = (await storage.getPresignedGet(s.thumbnailKey)).url; } catch (e) { thumbUrl = null; }
      }
      if (!thumbUrl) {
        if (s.objectKey && storage.isS3Enabled()) thumbUrl = `/api/screen-viewing/screenshot/${s.objectKey}?thumbnail=true`;
        else if (s.filename) thumbUrl = `/api/screen-viewing/screenshot/${s.filename}?thumbnail=true`;
      }

      return {
        id: s._id,
        deviceId: s.deviceId,
        objectKey: s.objectKey,
        filename: s.filename,
        size: s.size,
        thumbnailSize: s.thumbnailSize,
        uploadedAt: s.uploadedAt,
        fullUrl,
        thumbUrl,
        viewedAt: s.viewedAt,
        deleted: !!s.deleted
      };
    }));

    res.json({ success: true, page, limit, total, screenshots });
  } catch (error) {
    logger.error('Get paginated screenshots error:', error);
    res.status(500).json({ error: 'Failed to get screenshots' });
  }
});

// ============================================================================
// FAST THUMBNAIL ENDPOINT
// ============================================================================
// In-memory thumbnail cache for blazing fast response (avoids DB + sharp on every hover)
const _thumbCache = new Map();
const THUMB_CACHE_TTL = 5_000; // 5s — short for responsive thumbnails with SSE push
const THUMB_MAX_CACHE = 300;

function _cleanThumbCache() {
  const now = Date.now();
  for (const [k, v] of _thumbCache.entries()) {
    if (now - v.ts > THUMB_CACHE_TTL) _thumbCache.delete(k);
  }
  if (_thumbCache.size > THUMB_MAX_CACHE) {
    const sorted = [..._thumbCache.entries()].sort((a, b) => a[1].ts - b[1].ts);
    sorted.slice(0, _thumbCache.size - THUMB_MAX_CACHE).forEach(([k]) => _thumbCache.delete(k));
  }
}
if (process.env.NODE_ENV !== 'test') {
  setInterval(_cleanThumbCache, 10_000);
} else {
  // In test environment we avoid starting background intervals which keep
  // the Jest process alive; the cache cleanup is unnecessary for tests.
}

// 1x1 transparent PNG placeholder — returned when no screenshot is available yet.
// This avoids browser console 'Failed to load resource' 404 noise and renders as
// a blank image in <img> tags until an actual screenshot is captured.
const _PLACEHOLDER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQIHWNgAAIABQABNjN9GQAAAAlwSFlzAAAWJQAAFiUBSVIk8AAAABl0RVh0U29mdHdhcmUAcGFpbnQubmV0IDQuMC4xMkMEa+wAAAANSURBVBhXY2BgYPgPAAEEAQBKSEaKAAAAAElFTkSuQmCC',
  'base64'
);

// GET /api/screen-viewing/thumbnail/:deviceId — serve latest thumbnail or full screenshot
// Query params:
//   ?fresh=1  — bypass in-memory cache (for live polling)
//   ?full=1   — serve full-resolution image instead of 320x180 thumbnail
router.get('/thumbnail/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const origin = req.get('Origin') || config.cors?.origin || '*';
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');

    const wantFull = req.query.full === '1';

    // Check in-memory cache first (skip when fresh=1 query param is set,
    // used by the HTTP polling fallback for live screen viewing)
    const skipCache = req.query.fresh === '1' || wantFull;
    const cached = _thumbCache.get(deviceId);
    if (!skipCache && cached && (Date.now() - cached.ts) < THUMB_CACHE_TTL) {
      res.set('Content-Type', 'image/jpeg');
      res.set('Cache-Control', 'public, max-age=10');
      res.set('X-Thumb-Cache', 'HIT');
      return res.send(cached.buf);
    }

    // Strategy 1: Look for a DB record with a thumbnailKey (from HTTP upload path)
    const dbShot = await Screenshot.findOne({ deviceId, deleted: { $ne: true }, thumbnailKey: { $exists: true, $ne: null } })
      .sort({ uploadedAt: -1 }).lean();

    if (dbShot) {
      // When full-size requested, serve the original image (objectKey or filename)
      const serveKey = wantFull ? (dbShot.objectKey || dbShot.filename) : dbShot.thumbnailKey;
      if (serveKey) {
        if (!storage.isS3Enabled()) {
          const filePath = path.join(__dirname, '..', 'screenshots', serveKey);
          try {
            const buf = await fs.promises.readFile(filePath);
            if (!wantFull) _thumbCache.set(deviceId, { buf, ts: Date.now() });
            res.set('Content-Type', 'image/jpeg');
            res.set('Cache-Control', wantFull ? 'no-cache' : 'public, max-age=10');
            res.set('X-Thumb-Cache', 'MISS');
            return res.send(buf);
          } catch { /* file not found, fall through */ }
        } else {
          // S3 — redirect to presigned URL
          try {
            const pres = await storage.getPresignedGet(serveKey);
            return res.redirect(pres.url);
          } catch (e) { /* fall through */ }
        }
      }
    }

    // Strategy 2: Find latest screenshot (from any source — websocket or HTTP) and generate on-the-fly
    const latestShot = await Screenshot.findOne({ deviceId, deleted: { $ne: true } })
      .sort({ uploadedAt: -1 }).lean();

    if (!latestShot) {
      // Strategy 3: Check filesystem directly (no DB entry) — async to avoid blocking event loop
      const screenshotDir = path.join(__dirname, '..', 'screenshots');
      try {
        const allFiles = await fs.promises.readdir(screenshotDir);
        const files = allFiles
          .filter(f => f.startsWith(`screenshot_${deviceId}_`) && !f.includes('_thumb.'))
          .sort().reverse();
        if (files.length > 0) {
          const filePath = path.join(screenshotDir, files[0]);
          try {
            if (wantFull) {
              // Serve full-resolution file directly
              return res.sendFile(filePath);
            }
            if (!sharp) {
              // sharp not available — serve full-size image instead of erroring
              return res.sendFile(filePath);
            }
            const buf = await sharp(filePath)
              .resize(320, 180, { fit: 'cover', position: 'center' })
              .jpeg({ quality: 70 })
              .toBuffer();
            _thumbCache.set(deviceId, { buf, ts: Date.now() });
            res.set('Content-Type', 'image/jpeg');
            res.set('Cache-Control', 'public, max-age=10');
            res.set('X-Thumb-Cache', 'MISS');
            return res.send(buf);
          } catch (e) { /* fall through */ }
        }
      } catch { /* screenshotDir doesn't exist */ }
      return res.set('Content-Type', 'image/png').set('Cache-Control', 'no-cache').set('X-Thumb-Cache', 'PLACEHOLDER').send(_PLACEHOLDER_PNG);
    }

    // We have a DB record — generate thumbnail or serve full screenshot
    let buf;
    if (storage.isS3Enabled() && latestShot.objectKey) {
      try {
        if (wantFull) {
          // Redirect to full-size S3 presigned URL
          const pres = await storage.getPresignedGet(latestShot.objectKey);
          return res.redirect(pres.url);
        }
        if (!nodeFetch || !sharp) return res.status(500).json({ error: 'Image processing not available (sharp or node-fetch not installed)' });
        const pres = await storage.getPresignedGet(latestShot.objectKey);
        const resp = await nodeFetch(pres.url);
        const raw = await resp.buffer();
        buf = await sharp(raw).resize(320, 180, { fit: 'cover', position: 'center' }).jpeg({ quality: 70 }).toBuffer();
      } catch (e) {
        return res.status(500).json({ error: 'Failed to generate thumbnail from S3' });
      }
    } else if (latestShot.filename) {
      const filePath = path.join(__dirname, '..', 'screenshots', latestShot.filename);
      try {
        await fs.promises.access(filePath);
      } catch {
        return res.set('Content-Type', 'image/png').set('Cache-Control', 'no-cache').set('X-Thumb-Cache', 'PLACEHOLDER').send(_PLACEHOLDER_PNG);
      }
      if (wantFull) {
        // Serve full-resolution file directly
        return res.sendFile(filePath);
      }
      try {
        if (!sharp) {
          // sharp not available — serve full-size image instead of erroring
          return res.sendFile(filePath);
        }
        buf = await sharp(filePath).resize(320, 180, { fit: 'cover', position: 'center' }).jpeg({ quality: 70 }).toBuffer();
      } catch (e) {
        return res.status(500).json({ error: 'Failed to generate thumbnail' });
      }
    } else {
      return res.set('Content-Type', 'image/png').set('Cache-Control', 'no-cache').set('X-Thumb-Cache', 'PLACEHOLDER').send(_PLACEHOLDER_PNG);
    }

    _thumbCache.set(deviceId, { buf, ts: Date.now() });
    res.set('Content-Type', 'image/jpeg');
    res.set('Cache-Control', 'public, max-age=10');
    res.set('X-Thumb-Cache', 'MISS');
    return res.send(buf);
  } catch (error) {
    logger.error('Thumbnail endpoint error:', error);
    res.status(500).json({ error: 'Failed to get thumbnail' });
  }
});

// GET /api/screen-viewing/screenshot/:filename - Get specific screenshot
router.get('/screenshot/:filename', async (req, res) => {
  try {
    // Allow cross-origin image embedding for thumbnails and screenshots.
    // Use the request Origin when available, otherwise fall back to configured origin.
    const origin = req.get('Origin') || config.cors?.origin || '*';
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    // Ensure browser will allow using the response as an <img> src from other origins
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');

    const { filename } = req.params;
    // filename already validated below
    const isThumbnail = req.query.thumbnail === 'true';
    
    // allow both local filename and S3 key patterns
    // Accept filenames like: screenshot_<24hex>_<timestamp>[_...].ext
    // Prevent path traversal by rejecting '..', absolute paths, and null bytes
    if (typeof filename !== 'string' || filename.includes('..') || filename.startsWith('/') || filename.includes('\x00')) {
      return res.status(400).json({ error: 'Invalid filename' });
    }

    // Simpler validation: must start with screenshot_ or screenshots/, must end with an image extension,
    // and must not contain path traversal or path separators.
    const extRegex = /\.(jpg|jpeg|png|webp)$/i;
    if (!filename.startsWith('screenshot_') && !filename.startsWith('screenshots/')) {
      return res.status(400).json({ error: 'Invalid filename' });
    }
    if (!extRegex.test(filename)) {
      return res.status(400).json({ error: 'Invalid filename extension' });
    }
    // Allow path separators only for S3 keys (screenshots/ prefix), reject for local files
    if (filename.includes('..')) {
      return res.status(400).json({ error: 'Invalid filename', filename: String(filename) });
    }
    if (!filename.startsWith('screenshots/') && (filename.includes('/') || filename.includes('\\'))) {
      return res.status(400).json({ error: 'Invalid filename' });
    }

    // If S3 is enabled and filename looks like an S3 key
    if (storage.isS3Enabled() && filename.startsWith('screenshots/')) {
      try {
        if (isThumbnail) {
          // For thumbnails, we need to download, resize, and send
          if (!nodeFetch || !sharp) return res.status(500).json({ error: 'Image processing not available (sharp or node-fetch not installed)' });
          const presignedUrl = await storage.getPresignedGet(filename);
          const response = await nodeFetch(presignedUrl.url);
          const buffer = await response.buffer();
          
          const thumbnail = await sharp(buffer)
            .resize(320, 180, { fit: 'cover', position: 'center' })
            .jpeg({ quality: 70 })
            .toBuffer();
          
          res.set('Content-Type', 'image/jpeg');
          res.set('Cache-Control', 'public, max-age=30');
          return res.send(thumbnail);
        } else {
          // Full screenshot - redirect to S3
          const pres = await storage.getPresignedGet(filename);
          // redirect responses should still include CORS headers so browsers accept
          res.set('Access-Control-Allow-Origin', origin);
          res.set('Cross-Origin-Resource-Policy', 'cross-origin');
          return res.redirect(pres.url);
        }
      } catch (e) {
        logger.error('Error generating presigned GET:', e);
        return res.status(404).json({ error: 'Screenshot not found' });
      }
    }

    // Local file handling
    const filepath = path.join(__dirname, '..', 'screenshots', filename);
    
    try {
      await fs.promises.access(filepath);
    } catch {
      return res.status(404).json({ error: 'Screenshot not found' });
    }

    if (isThumbnail) {
      // Generate thumbnail on-the-fly for local files
      if (!sharp) return res.sendFile(filepath);
      const thumbnail = await sharp(filepath)
        .resize(320, 180, { fit: 'cover', position: 'center' })
        .jpeg({ quality: 70 })
        .toBuffer();
      
      res.set('Content-Type', 'image/jpeg');
      res.set('Cache-Control', 'public, max-age=30');
      return res.send(thumbnail);
    }

    // For full-size local files, ensure CORS headers are present before sending
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    return res.sendFile(filepath);

  } catch (error) {
    logger.error('Get screenshot error:', error);
    res.status(500).json({ error: 'Failed to get screenshot' });
  }
});

// ============================================
// ENHANCED SCREEN VIEWING APIs
// ============================================

// Recording state management (in-memory metadata only — frames are written to disk to avoid 500MB+ RAM per recording)
const activeRecordings = new Map(); // deviceId -> { startTime, frameCount, settings: {}, frameDir: string }
const MAX_CONCURRENT_RECORDINGS = parseInt(process.env.MAX_CONCURRENT_RECORDINGS || '5', 10);

/**
 * Shared stop-recording logic used by both the API endpoint and auto-stop.
 * Returns { success, recordingId, duration, frameCount } on success,
 * or throws an error.
 */
async function stopRecordingForDevice(deviceId) {
  const recording = activeRecordings.get(deviceId);
  if (!recording) {
    return null; // no active recording
  }

  const duration = (new Date() - recording.startTime) / 1000; // seconds
  const frameCount = recording.frameCount;

  // Save recording metadata to database (frames are already on disk in recording.frameDir)
  const recordingDoc = await Screenshot.create({
    deviceId,
    type: 'recording',
    timestamp: recording.startTime,
    metadata: {
      duration,
      frameCount,
      quality: recording.settings.quality,
      deviceName: recording.deviceName,
      endTime: new Date(),
      frameDir: recording.frameDir // reference to disk frames
    }
  });

  // Clean up in-memory data (frames stay on disk for later retrieval)
  activeRecordings.delete(deviceId);

  await Log.create({
    deviceId,
    type: 'screen_viewing',
    message: `Screen recording stopped - ${duration.toFixed(1)}s, ${frameCount} frames`,
    details: { duration, frameCount, recordingId: recordingDoc._id }
  });

  return { success: true, recordingId: recordingDoc._id, duration, frameCount };
}

// POST /api/screen-viewing/recording/start/:deviceId - Start recording
router.post('/recording/start/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const { quality = 'medium', maxDuration = 3600 } = req.body; // maxDuration in seconds

    // Check if device exists
    const device = await Device.findById(deviceId);
    if (!device) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Check if already recording
    if (activeRecordings.has(deviceId)) {
      return res.status(400).json({ error: 'Recording already in progress for this device' });
    }

    // Enforce max concurrent recordings to prevent memory/disk exhaustion
    if (activeRecordings.size >= MAX_CONCURRENT_RECORDINGS) {
      return res.status(429).json({ error: `Maximum ${MAX_CONCURRENT_RECORDINGS} concurrent recordings reached` });
    }

    // Create a temp directory for recording frames (written to disk, not RAM)
    const frameDir = path.join(__dirname, '..', 'screenshots', `_recording_${deviceId}_${Date.now()}`);
    await fs.promises.mkdir(frameDir, { recursive: true });

    // Initialize recording state (no frames array — frames go to disk)
    activeRecordings.set(deviceId, {
      startTime: new Date(),
      frameCount: 0,
      frameDir,
      settings: { quality, maxDuration },
      deviceName: device.name
    });

    await Log.create({
      deviceId,
      type: 'screen_viewing',
      message: 'Screen recording started',
      details: { quality, maxDuration }
    });

    res.json({
      success: true,
      message: 'Recording started',
      recordingId: deviceId,
      startTime: activeRecordings.get(deviceId).startTime
    });

  } catch (error) {
    logger.error('Start recording error:', error);
    res.status(500).json({ error: 'Failed to start recording' });
  }
});

// POST /api/screen-viewing/recording/stop/:deviceId - Stop recording and save
router.post('/recording/stop/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;

    const result = await stopRecordingForDevice(deviceId);
    if (!result) {
      return res.status(404).json({ error: 'No active recording found for this device' });
    }

    res.json({
      success: true,
      message: 'Recording stopped and saved',
      recordingId: result.recordingId,
      duration: result.duration,
      frameCount: result.frameCount
    });

  } catch (error) {
    logger.error('Stop recording error:', error);
    res.status(500).json({ error: 'Failed to stop recording' });
  }
});

// POST /api/screen-viewing/recording/frame/:deviceId - Add frame to recording
router.post('/recording/frame/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const { frame, timestamp } = req.body; // frame is base64 screenshot data

    const recording = activeRecordings.get(deviceId);
    if (!recording) {
      return res.status(404).json({ error: 'No active recording found' });
    }

    // Enforce frame cap to prevent disk exhaustion
    if (recording.frameCount >= MAX_RECORDING_FRAMES) {
      try {
        await stopRecordingForDevice(deviceId);
      } catch (stopErr) {
        logger.error('Auto-stop recording (frame cap) error:', stopErr);
      }
      return res.json({
        success: true,
        message: 'Max frame limit reached - recording stopped',
        autoStopped: true
      });
    }

    // Write frame to disk instead of keeping in memory (prevents 500MB+ RAM per recording)
    const frameFilename = `frame_${String(recording.frameCount).padStart(5, '0')}.jpg`;
    const framePath = path.join(recording.frameDir, frameFilename);
    const frameBuffer = Buffer.from(frame, 'base64');
    await fs.promises.writeFile(framePath, frameBuffer);
    recording.frameCount++;

    // Check if max duration exceeded
    const duration = (new Date() - recording.startTime) / 1000;
    if (duration > recording.settings.maxDuration) {
      // Auto-stop recording using shared helper (not router self-call)
      try {
        await stopRecordingForDevice(deviceId);
      } catch (stopErr) {
        logger.error('Auto-stop recording error:', stopErr);
      }
      return res.json({
        success: true,
        message: 'Frame added, max duration reached - recording stopped',
        autoStopped: true
      });
    }

    res.json({
      success: true,
      frameCount: recording.frameCount,
      duration
    });

  } catch (error) {
    logger.error('Add recording frame error:', error);
    res.status(500).json({ error: 'Failed to add recording frame' });
  }
});

// GET /api/screen-viewing/recording/:deviceId/status - Get recording status
router.get('/recording/:deviceId/status', async (req, res) => {
  try {
    const { deviceId } = req.params;

    const recording = activeRecordings.get(deviceId);
    if (!recording) {
      return res.json({
        isRecording: false,
        deviceId
      });
    }

    const duration = (new Date() - recording.startTime) / 1000;

    res.json({
      isRecording: true,
      deviceId,
      startTime: recording.startTime,
      duration,
      frameCount: recording.frameCount,
      settings: recording.settings
    });

  } catch (error) {
    logger.error('Get recording status error:', error);
    res.status(500).json({ error: 'Failed to get recording status' });
  }
});

// GET /api/screen-viewing/recordings - Get all recordings
router.get('/recordings', async (req, res) => {
  try {
    const { deviceId, limit = 50 } = req.query;

    const query = { type: 'recording' };
    if (deviceId) query.deviceId = deviceId;

    const recordings = await Screenshot.find(query)
      .sort({ timestamp: -1 })
      .limit(parseInt(limit))
      .lean();

    res.json({ recordings });

  } catch (error) {
    logger.error('Get recordings error:', error);
    res.status(500).json({ error: 'Failed to get recordings' });
  }
});

// POST /api/screen-viewing/snapshot/:deviceId - Capture single snapshot
router.post('/snapshot/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const { quality = 'high', note = '' } = req.body;

    const device = await Device.findById(deviceId);
    if (!device) {
      return res.status(404).json({ error: 'Device not found' });
    }

    if (!device.isOnline) {
      return res.status(400).json({ error: 'Device is offline' });
    }

    // Send snapshot command to device via CommandService
    const cmd = await CommandService.sendCommand(deviceId, 'capture_snapshot', { quality, note }, req.user?._id);

    await Log.create({
      deviceId,
      type: 'screen_viewing',
      message: 'Snapshot captured',
      details: { quality, note, commandId: cmd._id }
    });

    res.json({
      success: true,
      message: 'Snapshot command sent',
      commandId: cmd._id
    });

  } catch (error) {
    logger.error('Capture snapshot error:', error);
    res.status(500).json({ error: 'Failed to capture snapshot' });
  }
});

// POST /api/screen-viewing/quality/:deviceId - Update viewing quality
router.post('/quality/:deviceId', async (req, res) => {
  try {
    const { deviceId } = req.params;
    const { quality = 'medium', fps = 15 } = req.body;

    // Validate quality and FPS
    const validQualities = ['low', 'medium', 'high', 'ultra'];
    if (!validQualities.includes(quality)) {
      return res.status(400).json({ error: 'Invalid quality. Use: low, medium, high, ultra' });
    }

    if (fps < 1 || fps > 30) {
      return res.status(400).json({ error: 'FPS must be between 1 and 30' });
    }

    // Send quality update command to device via CommandService
    const cmd = await CommandService.sendCommand(deviceId, 'update_screen_quality', { quality, fps }, req.user?._id);

    res.json({
      success: true,
      message: 'Quality settings updated',
      settings: { quality, fps }
    });

  } catch (error) {
    logger.error('Update quality error:', error);
    res.status(500).json({ error: 'Failed to update quality' });
  }
});

module.exports = router; 