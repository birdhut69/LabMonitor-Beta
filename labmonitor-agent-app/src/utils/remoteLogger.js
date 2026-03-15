/**
 * Remote Logger Utility
 * Sends error and warning logs to the backend for remote debugging
 * Replaces silent catch(e){} blocks with proper error tracking
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Local file logging fallback
const LOG_DIR = path.join(os.tmpdir(), 'labmonitor-agent', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'agent-errors.log');
const MAX_LOG_SIZE = 5 * 1024 * 1024; // 5MB max log file size

// In-memory buffer for logs when offline
const logBuffer = [];
const MAX_BUFFER_SIZE = 1000;

// Backend URL (set externally)
let backendUrl = null;
let deviceId = null;
let deviceToken = null;
let socketService = null;

/**
 * Configure the remote logger
 */
function configure(config) {
  if (config.backendUrl) backendUrl = config.backendUrl;
  if (config.deviceId) deviceId = config.deviceId;
  if (config.deviceToken) deviceToken = config.deviceToken;
  if (config.socketService) socketService = config.socketService;
}

/**
 * Ensure log directory exists
 */
function ensureLogDir() {
  try {
    if (!fs.existsSync(LOG_DIR)) {
      fs.mkdirSync(LOG_DIR, { recursive: true });
    }
  } catch (e) {
    // Silent fail - can't even create log directory
  }
}

/**
 * Rotate log file if too large
 */
function rotateLogIfNeeded() {
  try {
    if (fs.existsSync(LOG_FILE)) {
      const stats = fs.statSync(LOG_FILE);
      if (stats.size > MAX_LOG_SIZE) {
        const backupPath = `${LOG_FILE}.${Date.now()}.bak`;
        fs.renameSync(LOG_FILE, backupPath);
        // Keep only the most recent backup
        const backups = fs.readdirSync(LOG_DIR).filter(f => f.endsWith('.bak'));
        if (backups.length > 3) {
          const sortedBackups = backups.sort();
          for (let i = 0; i < backups.length - 3; i++) {
            try {
              fs.unlinkSync(path.join(LOG_DIR, sortedBackups[i]));
            } catch (e) {
              // Ignore cleanup errors
            }
          }
        }
      }
    }
  } catch (e) {
    // Ignore rotation errors
  }
}

/**
 * Write to local log file
 */
function writeToLocalLog(level, message, context) {
  ensureLogDir();
  rotateLogIfNeeded();
  
  const logEntry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    context,
    deviceId,
    pid: process.pid
  };
  
  try {
    fs.appendFileSync(LOG_FILE, JSON.stringify(logEntry) + '\n', 'utf8');
  } catch (e) {
    // Last resort - console output
    console.error('[RemoteLogger] Failed to write local log:', e.message);
  }
}

/**
 * Send log to backend via WebSocket if available
 */
async function sendViaWebSocket(level, message, context) {
  if (!socketService) return false;
  
  try {
    const method = level === 'error' ? 'sendErrorLog' :
                   level === 'warn' ? 'sendWarningLog' :
                   'sendInfoLog';
    
    if (typeof socketService[method] === 'function') {
      await socketService[method](message, context);
      return true;
    }
  } catch (e) {
    // WebSocket send failed, will fallback to HTTP
  }
  
  return false;
}

/**
 * Send log to backend via HTTP (fallback)
 */
async function sendViaHttp(level, message, context) {
  if (!backendUrl || !deviceId) return false;
  
  const logData = JSON.stringify({
    type: 'agent_log',
    level,
    message,
    context,
    deviceId,
    timestamp: new Date().toISOString()
  });
  
  return new Promise((resolve) => {
    try {
      const url = new URL(`${backendUrl}/api/logs/agent`);
      const client = url.protocol === 'https:' ? https : http;
      
      const options = {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(logData),
          'X-Device-Token': deviceToken || ''
        },
        timeout: 5000
      };
      
      const req = client.request(options, (res) => {
        // Consume response to prevent memory leaks
        res.on('data', () => {});
        res.on('end', () => resolve(res.statusCode < 400));
      });
      
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      
      req.write(logData);
      req.end();
    } catch (e) {
      resolve(false);
    }
  });
}

/**
 * Log an error with context
 * @param {string} message - Error message
 * @param {Error|Object} errorOrContext - Error object or context
 * @param {Object} additionalContext - Additional context data
 */
async function logError(message, errorOrContext = {}, additionalContext = {}) {
  const context = {
    ...additionalContext,
    ...(errorOrContext instanceof Error ? {
      errorMessage: errorOrContext.message,
      stack: errorOrContext.stack,
      name: errorOrContext.name
    } : errorOrContext),
    platform: os.platform(),
    hostname: os.hostname()
  };
  
  // Always write to local log
  writeToLocalLog('error', message, context);
  
  // Try WebSocket first, then HTTP
  const sentViaWs = await sendViaWebSocket('error', message, context);
  if (!sentViaWs) {
    const sentViaHttp = await sendViaHttp('error', message, context);
    if (!sentViaHttp) {
      // Buffer for later if both fail
      if (logBuffer.length < MAX_BUFFER_SIZE) {
        logBuffer.push({ level: 'error', message, context, timestamp: Date.now() });
      }
    }
  }
}

/**
 * Log a warning with context
 */
async function logWarning(message, context = {}) {
  const fullContext = {
    ...context,
    platform: os.platform(),
    hostname: os.hostname()
  };
  
  writeToLocalLog('warn', message, fullContext);
  
  const sentViaWs = await sendViaWebSocket('warn', message, fullContext);
  if (!sentViaWs) {
    await sendViaHttp('warn', message, fullContext);
  }
}

/**
 * Log info with context
 */
async function logInfo(message, context = {}) {
  const fullContext = {
    ...context,
    platform: os.platform(),
    hostname: os.hostname()
  };
  
  writeToLocalLog('info', message, fullContext);
  await sendViaWebSocket('info', message, fullContext);
}

/**
 * Flush buffered logs when connection is restored
 */
async function flushBuffer() {
  const logsToSend = logBuffer.splice(0, 100); // Send in batches of 100
  
  for (const log of logsToSend) {
    const sent = await sendViaWebSocket(log.level, log.message, log.context);
    if (!sent) {
      await sendViaHttp(log.level, log.message, log.context);
    }
  }
  
  return logsToSend.length;
}

/**
 * Create a safe wrapper for catch blocks
 * Usage: catch(safeErrorHandler('context description'))
 */
function safeErrorHandler(contextDescription) {
  return (error) => {
    logError(`Error in ${contextDescription}`, error);
  };
}

/**
 * Wrap an async function with automatic error logging
 */
function withErrorLogging(fn, contextDescription) {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      await logError(`Error in ${contextDescription}`, error, { args: args.map(a => typeof a) });
      throw error;
    }
  };
}

/**
 * Get path to local log file
 */
function getLogFilePath() {
  return LOG_FILE;
}

/**
 * Get buffered log count
 */
function getBufferedLogCount() {
  return logBuffer.length;
}

module.exports = {
  configure,
  logError,
  logWarning,
  logInfo,
  flushBuffer,
  safeErrorHandler,
  withErrorLogging,
  getLogFilePath,
  getBufferedLogCount
};
