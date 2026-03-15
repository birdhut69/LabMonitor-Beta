/**
 * Logging Module
 *
 * Sets up file-based logging with automatic directory creation.
 * Exposes a `logToFile` function that writes timestamped messages to
 * both a log file and stdout.
 *
 * Usage:
 *   const logging = require('./modules/logging');
 *   logging.init({ app });   // initialise paths
 *   logging.logToFile('hello world');
 */

'use strict';

const fs = require('fs');
const path = require('path');

let _logDir = null;
let _logFile = null;
const MAX_LOG_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_ROTATED_FILES = 2;

/**
 * Rotate log file if it exceeds MAX_LOG_SIZE.
 * Keeps at most MAX_ROTATED_FILES old files (agent.log.1, agent.log.2, ...).
 */
function rotateIfNeeded() {
  if (!_logFile) return;
  try {
    const stats = fs.statSync(_logFile);
    if (stats.size < MAX_LOG_SIZE) return;

    // Shift existing rotated files
    for (let i = MAX_ROTATED_FILES; i >= 1; i--) {
      const src = i === 1 ? _logFile : `${_logFile}.${i - 1}`;
      const dst = `${_logFile}.${i}`;
      try {
        if (fs.existsSync(src)) {
          if (i === MAX_ROTATED_FILES) {
            // Delete the oldest rotated file to make room
            try { fs.unlinkSync(dst); } catch (_) {}
          }
          fs.renameSync(src, dst);
        }
      } catch (_) {}
    }
    // _logFile has been renamed to _logFile.1; next appendFile creates a fresh one
  } catch (e) {
    // statSync may fail if file doesn't exist yet — that's fine
  }
}

/**
 * Initialise logging paths.
 * @param {Object} ctx - AgentContext (needs ctx.app for getPath)
 */
function init(ctx) {
  try {
    const app = ctx && ctx.app;
    if (app && typeof app.getPath === 'function') {
      _logDir = path.join(app.getPath('userData'), 'logs');
    } else {
      // Fallback for environments without Electron app
      _logDir = path.join(process.cwd(), 'logs');
    }

    if (!fs.existsSync(_logDir)) {
      fs.mkdirSync(_logDir, { recursive: true });
    }
    _logFile = path.join(_logDir, 'agent.log');
  } catch (err) {
    console.error('Failed to initialise logging:', err);
    // Keep _logFile null; logToFile will use console only
  }
}

/**
 * Write a timestamped log message to the log file and stdout.
 * @param {string} message
 */
function logToFile(message) {
  if (!_logFile) {
    console.log('Log file not initialized yet:', message);
    return;
  }
  const timestamp = new Date().toISOString();
  const logMessage = `[${timestamp}] ${message}\n`;
  console.log(message);
  try {
    rotateIfNeeded();
    fs.appendFileSync(_logFile, logMessage);
  } catch (err) {
    console.error('Failed to write log:', err);
  }
}

/**
 * Get current log file path (for diagnostics).
 * @returns {string|null}
 */
function getLogFile() {
  return _logFile;
}

/**
 * Get current log directory (for diagnostics).
 * @returns {string|null}
 */
function getLogDir() {
  return _logDir;
}

module.exports = {
  init,
  logToFile,
  getLogFile,
  getLogDir,
};
