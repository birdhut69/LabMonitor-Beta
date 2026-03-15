/**
 * Icywall LockStep — Logging Module
 *
 * Centralized Winston-based logger with file rotation.
 * Also exposes a ring-buffer so the renderer can fetch recent log lines.
 */

const path = require('path');
const fs = require('fs');

// ---------------------------------------------------------------------------
// Determine log directory — writable in both dev and packaged modes
// ---------------------------------------------------------------------------
function getLogDir() {
  // In packaged app use userData; in dev use local logs/
  try {
    const { app } = require('electron');
    return path.join(app.getPath('userData'), 'logs');
  } catch {
    return path.join(__dirname, '..', '..', 'logs');
  }
}

const LOG_DIR = getLogDir();
try {
  if (!fs.existsSync(LOG_DIR)) {
    fs.mkdirSync(LOG_DIR, { recursive: true });
  }
} catch (mkdirErr) {
  console.error('Failed to create log directory:', mkdirErr.message);
}

// ---------------------------------------------------------------------------
// Ring buffer for renderer log tailing
// ---------------------------------------------------------------------------
const MAX_RING = 2000;
const _ringBuffer = [];
let _onEntry = null;

function setOnEntry(fn) { _onEntry = typeof fn === 'function' ? fn : null; }

function pushToRing(entry) {
  _ringBuffer.push(entry);
  if (_ringBuffer.length > MAX_RING) _ringBuffer.shift();
}

// ---------------------------------------------------------------------------
// Lightweight structured logger (no Winston dependency to keep bundle lean)
// ---------------------------------------------------------------------------
const LOG_LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
let _currentLevel = LOG_LEVELS.info;
let _logStream = null;
let _logFileDate = null;

// ---------------------------------------------------------------------------
// Secret redaction — strip tokens, passwords, keys from log output
// ---------------------------------------------------------------------------
const REDACT_PATTERNS = [
  // JWT tokens (header.payload.signature)
  { re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, sub: '***JWT_REDACTED***' },
  // MongoDB URIs with credentials
  { re: /mongodb(\+srv)?:\/\/[^:]+:[^@]+@/gi, sub: 'mongodb$1://***:***@' },
  // Bearer tokens (must come BEFORE key=value to avoid partial match)
  { re: /Bearer\s+[A-Za-z0-9_.-]+/gi, sub: 'Bearer ***REDACTED***' },
  // Key=Value secrets in env-like strings
  { re: /(JWT_SECRET|SESSION_SECRET|ENCRYPTION_KEY|REDIS_URL|password|secret|token|apikey|api_key|authorization)\s*[=:]\s*\S+/gi, sub: '$1=***REDACTED***' },
  // Hex secrets (32+ chars, likely crypto keys)
  { re: /\b[0-9a-f]{64,}\b/gi, sub: '***HEX_KEY_REDACTED***' },
];

function redactSecrets(str) {
  if (typeof str !== 'string') return str;
  let out = str;
  for (const { re, sub } of REDACT_PATTERNS) {
    // Reset lastIndex for global regexes
    re.lastIndex = 0;
    out = out.replace(re, sub);
  }
  return out;
}

function redactMeta(meta) {
  if (!meta || typeof meta !== 'object') return meta;
  if (Array.isArray(meta)) {
    return meta.map(item => {
      if (typeof item === 'string') return redactSecrets(item);
      if (typeof item === 'object' && item !== null) return redactMeta(item);
      return item;
    });
  }
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (typeof v === 'string') {
      out[k] = redactSecrets(v);
    } else if (typeof v === 'object' && v !== null) {
      out[k] = redactMeta(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function setLevel(level) {
  if (LOG_LEVELS[level] !== undefined) _currentLevel = LOG_LEVELS[level];
}

function _rotateIfNeeded() {
  const today = new Date().toISOString().slice(0, 10);
  if (_logFileDate === today && _logStream) return;
  if (_logStream) {
    try { _logStream.end(); } catch {}
  }
  _logFileDate = today;
  const filePath = path.join(LOG_DIR, `admin-master-${today}.log`);
  _logStream = fs.createWriteStream(filePath, { flags: 'a' });

  // Handle stream errors (e.g., Windows file locking by antivirus)
  _logStream.on('error', (err) => {
    console.error(`Log stream error: ${err.message}`);
    try { _logStream.end(); } catch {}
    _logStream = null;
    _logFileDate = null; // Force re-create on next write
  });

  // Clean up old log files (keep 7 days)
  try {
    const files = fs.readdirSync(LOG_DIR)
      .filter(f => f.startsWith('admin-master-') && f.endsWith('.log'))
      .sort();
    while (files.length > 7) {
      const old = files.shift();
      try { fs.unlinkSync(path.join(LOG_DIR, old)); } catch {}
    }
  } catch {}
}

function _write(level, component, message, meta) {
  if (LOG_LEVELS[level] > _currentLevel) return;

  const ts = new Date().toISOString();
  const safeMessage = redactSecrets(String(message));
  const safeMeta = meta ? redactMeta(meta) : undefined;
  const entry = { ts, level, component, message: safeMessage, ...(safeMeta ? { meta: safeMeta } : {}) };
  const line = JSON.stringify(entry);

  // Console
  const prefix = `[${ts}] [${level.toUpperCase()}] [${component}]`;
  if (level === 'error') {
    console.error(prefix, safeMessage, safeMeta || '');
  } else if (level === 'warn') {
    console.warn(prefix, safeMessage, safeMeta || '');
  } else {
    console.log(prefix, safeMessage, safeMeta || '');
  }

  // File
  _rotateIfNeeded();
  if (_logStream && !_logStream.destroyed) {
    try { _logStream.write(line + '\n'); } catch {}
  }

  // Ring buffer for renderer
  pushToRing(entry);

  // Notify listener (used by main.js to forward to renderer)
  if (_onEntry) _onEntry(entry);
}

// ---------------------------------------------------------------------------
// Logger factory — returns logger scoped to a component name
// ---------------------------------------------------------------------------
function createLogger(component) {
  return {
    error: (msg, meta) => _write('error', component, msg, meta),
    warn: (msg, meta) => _write('warn', component, msg, meta),
    info: (msg, meta) => _write('info', component, msg, meta),
    debug: (msg, meta) => _write('debug', component, msg, meta),
  };
}

// ---------------------------------------------------------------------------
// Child process log capture — pipes stdout/stderr into the ring & file
// ---------------------------------------------------------------------------
function captureChildLogs(childProcess, component) {
  const log = createLogger(component);
  if (childProcess.stdout) {
    childProcess.stdout.on('data', (data) => {
      const lines = data.toString().split('\n').filter(Boolean);
      for (const line of lines) log.info(line);
    });
  }
  if (childProcess.stderr) {
    childProcess.stderr.on('data', (data) => {
      const lines = data.toString().split('\n').filter(Boolean);
      for (const line of lines) log.warn(line);
    });
  }
}

// ---------------------------------------------------------------------------
// Get recent log entries for renderer
// ---------------------------------------------------------------------------
function getRecentLogs(count = 200, levelFilter = null) {
  let entries = _ringBuffer.slice(-count);
  if (levelFilter) {
    entries = entries.filter(e => e.level === levelFilter);
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Get log directory for diagnostics export
// ---------------------------------------------------------------------------
function getLogDirectory() {
  return LOG_DIR;
}

module.exports = {
  createLogger,
  captureChildLogs,
  getRecentLogs,
  getLogDirectory,
  setLevel,
  setOnEntry,
  redactSecrets,
  redactMeta,
};
