const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const archiver = require('archiver');
const { protect, optionalAuth } = require('../middleware/auth');
const Device = require('../models/Device');
const Session = require('../models/Session');
const CommandService = require('../services/CommandService');
const Log = require('../models/Log');
const logger = require('../utils/logger');

// Batch size for concurrent device operations (same as ExamService pattern)
const DEVICE_BATCH_SIZE = 20;

// --- Multer setup for practical file uploads ---
const PRACTICALS_DIR = path.join(__dirname, '..', 'uploads', 'practicals');
const SUBMISSIONS_DIR = path.join(__dirname, '..', 'uploads', 'submissions');
fs.mkdirSync(PRACTICALS_DIR, { recursive: true });
fs.mkdirSync(SUBMISSIONS_DIR, { recursive: true });

// SECURITY: Block dangerous executable file types from upload
const BLOCKED_EXTENSIONS = new Set(['.exe', '.bat', '.cmd', '.com', '.msi', '.scr', '.pif', '.hta', '.cpl', '.inf', '.reg', '.ws', '.wsf', '.wsh', '.vbs', '.vbe', '.js', '.jse', '.ps1', '.psm1', '.psd1']);
function safeFileFilter(_req, file, cb) {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (BLOCKED_EXTENSIONS.has(ext)) {
    return cb(new Error(`File type ${ext} is not allowed`), false);
  }
  cb(null, true);
}

const practicalStorage = multer.diskStorage({
  destination: (req, _file, cb) => {
    // Sanitize id to prevent path traversal
    const safeId = (req.params.id || 'new').replace(/[/\\\0..]/g, '_');
    const dir = path.join(PRACTICALS_DIR, safeId);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    // Sanitize originalname: strip path separators and null bytes to prevent path traversal
    const safeName = (file.originalname || 'upload').replace(/[/\\\0]/g, '_');
    cb(null, `${unique}-${safeName}`);
  }
});
const uploadPractical = multer({
  storage: practicalStorage,
  limits: { fileSize: 200 * 1024 * 1024 }, // 200 MB
  fileFilter: safeFileFilter
});

const submissionStorage = multer.diskStorage({
  destination: (req, _file, cb) => {
    // Sanitize id to prevent path traversal
    const safeId = (req.params.id || 'unknown').replace(/[/\\\0.]/g, '_');
    const dir = path.join(SUBMISSIONS_DIR, safeId);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    // Sanitize deviceId and originalname to prevent path traversal
    const device = (req.query.deviceId || 'unknown').replace(/[/\\\0.]/g, '_');
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    const safeName = (file.originalname || 'upload').replace(/[/\\\0]/g, '_');
    cb(null, `${device}-${unique}-${safeName}`);
  }
});
const uploadSubmission = multer({
  storage: submissionStorage,
  limits: { fileSize: 500 * 1024 * 1024 }, // 500 MB for student work zips
  fileFilter: safeFileFilter
});

// Parse `expiresAt` which may be provided as ISO string, numeric epoch (ms or s),
// or as a minutes offset (small number). Returns a Date or null. Throws nothing;
// returns { date, error } where error is string when invalid.
function parseExpiry(input) {
  if (input === null || input === undefined || input === '') return { date: null };
  // If already a Date
  if (input instanceof Date) {
    if (isNaN(input.valueOf())) return { date: null, error: 'Invalid Date' };
    return { date: input };
  }
  // If number-like
  const num = Number(input);
  if (!Number.isNaN(num)) {
    // Heuristics: if greater than year 3000 ms epoch -> treat as ms epoch
    if (num > 1e12) {
      const d = new Date(num);
      return isNaN(d.valueOf()) ? { date: null, error: 'Invalid Date' } : { date: d };
    }
    // if plausible seconds epoch
    if (num > 1e9 && num <= 1e12) {
      const d = new Date(num * 1000);
      return isNaN(d.valueOf()) ? { date: null, error: 'Invalid Date' } : { date: d };
    }
    // otherwise treat small number as minutes offset from now
    const d = new Date(Date.now() + Math.floor(num) * 60000);
    return { date: d };
  }
  // String parse as ISO
  const parsed = Date.parse(String(input));
  if (!Number.isNaN(parsed)) return { date: new Date(parsed) };
  return { date: null, error: 'Invalid Date' };
}

// GET /api/sessions - list sessions (public read, optional auth for context)
// Query params: ?active=true|false (optional filter), ?limit=N (default 50)
router.get('/', optionalAuth, async (req, res) => {
  try {
    // Auto-mark expired sessions as inactive (best-effort cleanup on read)
    try {
      const now = new Date();
      await Session.updateMany(
        { active: true, expiresAt: { $ne: null, $lt: now } },
        { $set: { active: false } }
      );
    } catch (cleanupErr) {
      // non-fatal — listing still works
      logger.warn({ err: cleanupErr }, 'Failed to auto-expire sessions');
    }

    const query = {};
    if (req.query.active === 'true') query.active = true;
    else if (req.query.active === 'false') query.active = false;
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);

    const sessions = await Session.find(query).sort({ createdAt: -1 }).limit(limit).lean();
    res.json(sessions);
  } catch (e) {
    logger.error('List sessions error:', e);
    res.status(500).json({ error: 'Failed to list sessions' });
  }
});

// POST /api/sessions - create a session and apply blocklist
// body: { name, lab, deviceIds, blockedApplications, allowedApplications, mode, expiresAt }
// optionally attach a file via multipart form-data field "practicalFile"
// Use optionalAuth so dev instances can create sessions without full auth; in production require auth
router.post('/', optionalAuth, uploadPractical.single('practicalFile'), async (req, res) => {
  try {
    // When multipart form-data is used, body fields may arrive as strings or JSON-encoded strings
    let { name, lab, deviceIds, blockedApplications, allowedApplications, mode, expiresAt } = req.body;
    // Parse JSON-encoded array fields that come as strings from FormData
    if (typeof deviceIds === 'string') try { deviceIds = JSON.parse(deviceIds); } catch { deviceIds = []; }
    if (typeof blockedApplications === 'string') try { blockedApplications = JSON.parse(blockedApplications); } catch { blockedApplications = []; }
    if (typeof allowedApplications === 'string') try { allowedApplications = JSON.parse(allowedApplications); } catch { allowedApplications = []; }
    // Require auth only when explicitly enabled via env var. Defaults to allowing requests
    // in local/dev environments to simplify testing. Set SESSIONS_REQUIRE_AUTH=true in
    // production to enforce authentication.
    if (process.env.SESSIONS_REQUIRE_AUTH === 'true' && !req.user) return res.status(401).json({ error: 'Authentication required' });

    // Whitelist mode: allowedApplications must be non-empty
    // Blocklist mode: blockedApplications must be non-empty
    const isWhitelist = mode === 'whitelist';
    const appList = isWhitelist ? allowedApplications : blockedApplications;
    if (!Array.isArray(appList) || appList.length === 0) {
        return res.status(400).json({ error: `${isWhitelist ? 'allowedApplications' : 'blockedApplications'} must be a non-empty array` });
    }

      const parsed = parseExpiry(expiresAt);
      if (parsed.error) {
        logger.warn('sessions: received invalid expiresAt, ignoring and creating session without expiry', expiresAt);
      }
      const expiryDate = parsed.date || null;

      const session = await Session.create({
        name,
        lab,
        deviceIds: deviceIds || [],
        blockedApplications: blockedApplications || [],
        allowedApplications: allowedApplications || [],
        mode: mode || 'blocklist',
        expiresAt: expiryDate,
        createdBy: req.user?._id || null,
        practicalFile: req.file ? {
          filename: req.file.filename,
          originalName: req.file.originalname,
          filepath: req.file.path,
          mimetype: req.file.mimetype,
          size: req.file.size
        } : undefined
      });

      // If the file was saved to a temp "new" dir, move it to the session-id dir
      if (req.file) {
        const correctDir = path.join(PRACTICALS_DIR, String(session._id));
        fs.mkdirSync(correctDir, { recursive: true });
        const newPath = path.join(correctDir, req.file.filename);
        fs.renameSync(req.file.path, newPath);
        session.practicalFile.filepath = newPath;
        await session.save();
      }

    // Determine targets
    let targets = [];
    if (Array.isArray(deviceIds) && deviceIds.length > 0) targets = await Device.find({ _id: { $in: deviceIds } });
    else if (lab) targets = await Device.find({ lab });

    // Process devices concurrently in batches for performance with 100+ devices
    const applyToDevice = async (device) => {
      device.examSettings = device.examSettings || {};
      if (isWhitelist) {
        device.examSettings.allowedApplications = allowedApplications;
        device.examSettings.blockedApplications = [];
        device.examSettings.mode = 'whitelist';
      } else {
        device.examSettings.blockedApplications = blockedApplications;
        device.examSettings.allowedApplications = [];
        device.examSettings.mode = 'blocklist';
      }
      device.examSettings.blocklistExpiresAt = expiryDate;
      device.examSettings.enforceBlocklist = true;
      await device.save();
      const cmdParams = {
        blockedApplications: isWhitelist ? [] : blockedApplications,
        allowedApplications: isWhitelist ? allowedApplications : [],
        mode: mode || 'blocklist',
        expiresAt: expiryDate ? expiryDate.toISOString() : null,
        issuedBy: req.user?._id,
        sessionId: session._id
      };
      const cmdType = isWhitelist ? 'apply_allowed_apps' : 'apply_blocked_apps';
      await CommandService.sendCommand(device._id, cmdType, cmdParams, req.user?._id);

      // If a practical file was uploaded, tell the device to download it
      if (session.practicalFile && session.practicalFile.filename) {
        await CommandService.sendCommand(device._id, 'practical_distribute_file', {
          sessionId: String(session._id),
          fileUrl: `/api/sessions/${session._id}/file`,
          filename: session.practicalFile.originalName,
          mimetype: session.practicalFile.mimetype,
          size: session.practicalFile.size
        }, req.user?._id);
      }

      try { await Log.create({ deviceId: device._id, type: 'command', message: `Session ${session._id} applied by ${req.user?._id}`, details: { blockedApplications: blockedApplications || [], allowedApplications: allowedApplications || [], mode, expiresAt: expiryDate } }); } catch (e) {}
    };

    for (let i = 0; i < targets.length; i += DEVICE_BATCH_SIZE) {
      const batch = targets.slice(i, i + DEVICE_BATCH_SIZE);
      const results = await Promise.allSettled(batch.map(d => applyToDevice(d)));
      for (const r of results) {
        if (r.status === 'rejected') logger.error('Apply to device failed:', r.reason);
      }
    }

    res.json({ success: true, session });
  } catch (e) {
    logger.error('Create session error:', e);
    res.status(500).json({ error: 'Failed to create session' });
  }
});

// PUT /api/sessions/:id - update session (apps, mode, expiresAt)
// optionalAuth allows dev updates without auth; set SESSIONS_REQUIRE_AUTH=true to require auth
router.put('/:id', optionalAuth, async (req, res) => {
  try {
    if (process.env.SESSIONS_REQUIRE_AUTH === 'true' && !req.user) return res.status(401).json({ error: 'Authentication required' });
    const { id } = req.params;
    const { blockedApplications, allowedApplications, mode, expiresAt, name } = req.body;
    const session = await Session.findById(id);
    if (!session) return res.status(404).json({ error: 'Session not found' });

    if (Array.isArray(blockedApplications)) session.blockedApplications = blockedApplications;
    if (Array.isArray(allowedApplications)) session.allowedApplications = allowedApplications;
    if (mode === 'whitelist' || mode === 'blocklist') session.mode = mode;
    if (typeof name === 'string') session.name = name;
    const parsed = parseExpiry(expiresAt);
    if (parsed.error) {
      logger.warn('sessions: received invalid expiresAt on update, clearing expiry', expiresAt);
    }
    const expiryDate = parsed.date || null;
    session.expiresAt = expiryDate;
    await session.save();

    const isWhitelist = session.mode === 'whitelist';

    // propagate updates to devices in the session
    let targets = [];
    if (session.deviceIds && session.deviceIds.length > 0) targets = await Device.find({ _id: { $in: session.deviceIds } });
    else if (session.lab) targets = await Device.find({ lab: session.lab });

    const propagateToDevice = async (device) => {
      device.examSettings = device.examSettings || {};
      if (isWhitelist) {
        device.examSettings.allowedApplications = session.allowedApplications;
        device.examSettings.blockedApplications = [];
        device.examSettings.mode = 'whitelist';
      } else {
        device.examSettings.blockedApplications = session.blockedApplications;
        device.examSettings.allowedApplications = [];
        device.examSettings.mode = 'blocklist';
      }
      device.examSettings.blocklistExpiresAt = session.expiresAt;
      device.examSettings.enforceBlocklist = true;
      await device.save();
      const cmdParams = {
        blockedApplications: isWhitelist ? [] : session.blockedApplications,
        allowedApplications: isWhitelist ? session.allowedApplications : [],
        mode: session.mode,
        expiresAt: session.expiresAt ? session.expiresAt.toISOString() : null,
        issuedBy: req.user?._id,
        sessionId: session._id
      };
      const cmdType = isWhitelist ? 'apply_allowed_apps' : 'apply_blocked_apps';
      await CommandService.sendCommand(device._id, cmdType, cmdParams, req.user?._id);
    };

    for (let i = 0; i < targets.length; i += DEVICE_BATCH_SIZE) {
      const batch = targets.slice(i, i + DEVICE_BATCH_SIZE);
      const results = await Promise.allSettled(batch.map(d => propagateToDevice(d)));
      for (const r of results) {
        if (r.status === 'rejected') logger.error('Propagate update failed:', r.reason);
      }
    }

    res.json({ success: true, session });
  } catch (e) {
    logger.error('Update session error:', e);
    res.status(500).json({ error: 'Failed to update session' });
  }
});

// POST /api/sessions/:id/revoke - revoke session
// optionalAuth allows dev revoke without auth; set SESSIONS_REQUIRE_AUTH=true to require auth
router.post('/:id/revoke', optionalAuth, async (req, res) => {
  try {
    if (process.env.SESSIONS_REQUIRE_AUTH === 'true' && !req.user) return res.status(401).json({ error: 'Authentication required' });
    const { id } = req.params;
    const session = await Session.findById(id);
    if (!session) return res.status(404).json({ error: 'Session not found' });

    session.active = false;
    await session.save();

    // determine devices and clear examSettings
    let targets = [];
    if (session.deviceIds && session.deviceIds.length > 0) targets = await Device.find({ _id: { $in: session.deviceIds } });
    else if (session.lab) targets = await Device.find({ lab: session.lab });

    const revokeOnDevice = async (device) => {
      device.examSettings = device.examSettings || {};
      device.examSettings.blockedApplications = [];
      device.examSettings.allowedApplications = [];
      device.examSettings.mode = 'blocklist';
      device.examSettings.blocklistExpiresAt = null;
      device.examSettings.enforceBlocklist = false;
      await device.save();

      await CommandService.sendCommand(device._id, 'revoke_blocklist', { issuedBy: req.user?._id, sessionId: String(session._id) }, req.user?._id);
      try { await Log.create({ deviceId: device._id, type: 'command', message: `Session ${session._id} revoked by ${req.user?._id}` }); } catch (e) {}
    };

    for (let i = 0; i < targets.length; i += DEVICE_BATCH_SIZE) {
      const batch = targets.slice(i, i + DEVICE_BATCH_SIZE);
      const results = await Promise.allSettled(batch.map(d => revokeOnDevice(d)));
      for (const r of results) {
        if (r.status === 'rejected') logger.error('Revoke on device failed:', r.reason);
      }
    }

    res.json({ success: true, session });
  } catch (e) {
    logger.error('Revoke session error:', e);
    res.status(500).json({ error: 'Failed to revoke session' });
  }
});

// POST /api/sessions/:id/collect - request submissions from all devices in the session
router.post('/:id/collect', optionalAuth, async (req, res) => {
  try {
    if (process.env.SESSIONS_REQUIRE_AUTH === 'true' && !req.user) return res.status(401).json({ error: 'Authentication required' });
    const { id } = req.params;
    const session = await Session.findById(id);
    if (!session) return res.status(404).json({ error: 'Session not found' });

    let targets = [];
    if (session.deviceIds && session.deviceIds.length > 0) targets = await Device.find({ _id: { $in: session.deviceIds } });
    else if (session.lab) targets = await Device.find({ lab: session.lab });

    let sent = 0;
    const collectFromDevice = async (device) => {
      await CommandService.sendCommand(device._id, 'request_submission', {
        sessionId: String(session._id),
        issuedBy: req.user?._id
      }, req.user?._id);
    };

    for (let i = 0; i < targets.length; i += DEVICE_BATCH_SIZE) {
      const batch = targets.slice(i, i + DEVICE_BATCH_SIZE);
      const results = await Promise.allSettled(batch.map(d => collectFromDevice(d)));
      for (const r of results) {
        if (r.status === 'fulfilled') sent++;
        else logger.error('Collect submission command failed:', r.reason);
      }
    }

    res.json({ success: true, devicesNotified: sent, totalDevices: targets.length });
  } catch (e) {
    logger.error('Collect submissions error:', e);
    res.status(500).json({ error: 'Failed to collect submissions' });
  }
});

// DELETE /api/sessions/:id - remove session record entirely (admin/dev)
router.delete('/:id', optionalAuth, async (req, res) => {
  try {
    if (process.env.SESSIONS_REQUIRE_AUTH === 'true' && !req.user) return res.status(401).json({ error: 'Authentication required' });
    const { id } = req.params;
    const session = await Session.findById(id);
    if (!session) return res.status(404).json({ error: 'Session not found' });

    // Revoke on devices first to ensure exam settings cleared
    let targets = [];
    if (session.deviceIds && session.deviceIds.length > 0) targets = await Device.find({ _id: { $in: session.deviceIds } });
    else if (session.lab) targets = await Device.find({ lab: session.lab });

    const clearDevice = async (device) => {
      device.examSettings = device.examSettings || {};
      device.examSettings.blockedApplications = [];
      device.examSettings.allowedApplications = [];
      device.examSettings.mode = 'blocklist';
      device.examSettings.blocklistExpiresAt = null;
      device.examSettings.enforceBlocklist = false;
      await device.save();
      await CommandService.sendCommand(device._id, 'revoke_blocklist', { issuedBy: req.user?._id, sessionId: String(session._id) }, req.user?._id).catch(() => {});
    };

    for (let i = 0; i < targets.length; i += DEVICE_BATCH_SIZE) {
      const batch = targets.slice(i, i + DEVICE_BATCH_SIZE);
      const results = await Promise.allSettled(batch.map(d => clearDevice(d)));
      for (const r of results) {
        if (r.status === 'rejected') {
          const err = r.reason;
          logger.error('Failed clearing device during session delete:', err && err.message ? err.message : err);
        }
      }
    }

    await Session.deleteOne({ _id: id });
    res.json({ success: true });
  } catch (e) {
    logger.error('Delete session error:', e);
    res.status(500).json({ error: 'Failed to delete session' });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Practical file download & student submission endpoints
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/sessions/:id/file - download the practical file (used by agent)
router.get('/:id/file', optionalAuth, async (req, res) => {
  try {
    const session = await Session.findById(req.params.id).lean();
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (!session.practicalFile || !session.practicalFile.filepath) return res.status(404).json({ error: 'No file attached to session' });
    if (!fs.existsSync(session.practicalFile.filepath)) return res.status(404).json({ error: 'File not found on disk' });
    res.download(session.practicalFile.filepath, session.practicalFile.originalName);
  } catch (e) {
    logger.error('Download practical file error:', e);
    res.status(500).json({ error: 'Failed to download file' });
  }
});

// POST /api/sessions/:id/submit - student submits work (multipart, field "submissionFile")
// query: ?deviceId=xxx&studentName=xxx&deviceName=xxx
router.post('/:id/submit', optionalAuth, uploadSubmission.single('submissionFile'), async (req, res) => {
  try {
    const session = await Session.findById(req.params.id);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const { deviceId, studentName, deviceName } = req.query;

    session.submissions.push({
      deviceId: deviceId || null,
      deviceName: deviceName || '',
      studentName: studentName || 'Unknown',
      filename: req.file.filename,
      originalName: req.file.originalname,
      filepath: req.file.path,
      size: req.file.size,
      submittedAt: new Date()
    });
    await session.save();

    res.json({ success: true, message: 'Submission received' });
  } catch (e) {
    logger.error('Submit work error:', e);
    res.status(500).json({ error: 'Failed to submit work' });
  }
});

// GET /api/sessions/:id/submissions - list submissions for a session
router.get('/:id/submissions', optionalAuth, async (req, res) => {
  try {
    const session = await Session.findById(req.params.id).lean();
    if (!session) return res.status(404).json({ error: 'Session not found' });

    const submissions = (session.submissions || []).map(s => ({
      _id: s._id,
      deviceId: s.deviceId,
      deviceName: s.deviceName,
      studentName: s.studentName,
      originalName: s.originalName,
      size: s.size,
      submittedAt: s.submittedAt
    }));
    res.json({ success: true, submissions });
  } catch (e) {
    logger.error('List submissions error:', e);
    res.status(500).json({ error: 'Failed to list submissions' });
  }
});

// GET /api/sessions/:id/submissions/download-all - stream all submissions as a single .zip
// NOTE: This must be defined BEFORE /:subId/download to avoid Express matching "download-all" as a :subId
router.get('/:id/submissions/download-all', optionalAuth, async (req, res) => {
  try {
    const session = await Session.findById(req.params.id).lean();
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (!session.submissions || session.submissions.length === 0) return res.status(404).json({ error: 'No submissions to download' });

    const zipName = `${(session.name || 'session').replace(/[^a-zA-Z0-9_-]/g, '_')}_submissions.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);

    const archive = archiver('zip', { zlib: { level: 5 } });
    archive.on('error', err => {
      logger.error({ err }, 'Archive error during submission download');
      archive.destroy();
      if (!res.headersSent) res.status(500).json({ error: 'Failed to create zip' });
    });
    archive.pipe(res);

    for (const sub of session.submissions) {
      if (sub.filepath && fs.existsSync(sub.filepath)) {
        const entryName = `${sub.studentName || 'unknown'}_${sub.deviceName || sub.deviceId || 'device'}/${sub.originalName || sub.filename}`;
        archive.file(sub.filepath, { name: entryName });
      }
    }

    await archive.finalize();
  } catch (e) {
    logger.error('Download all submissions error:', e);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to create zip' });
  }
});

// GET /api/sessions/:id/submissions/:subId/download - download a single submission
router.get('/:id/submissions/:subId/download', optionalAuth, async (req, res) => {
  try {
    const session = await Session.findById(req.params.id).lean();
    if (!session) return res.status(404).json({ error: 'Session not found' });
    const sub = (session.submissions || []).find(s => String(s._id) === req.params.subId);
    if (!sub || !sub.filepath) return res.status(404).json({ error: 'Submission not found' });
    if (!fs.existsSync(sub.filepath)) return res.status(404).json({ error: 'File not found on disk' });
    res.download(sub.filepath, sub.originalName || sub.filename);
  } catch (e) {
    logger.error('Download submission error:', e);
    res.status(500).json({ error: 'Failed to download submission' });
  }
});

module.exports = router;
