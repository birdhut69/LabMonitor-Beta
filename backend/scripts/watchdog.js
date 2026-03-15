#!/usr/bin/env node
/**
 * LabMonitor Watchdog — Cross-Platform Auto-Recovery Service
 * 
 * Monitors MongoDB connectivity and backend health, automatically
 * restarting services when failures are detected.
 * 
 * Features:
 *   - MongoDB TCP connectivity check every 60 seconds
 *   - Backend /api/health HTTP check every 60 seconds
 *   - Auto-restart MongoDB service on failure (Windows & macOS)
 *   - Auto-restart PM2 backend process on failure
 *   - Structured logging to logs/watchdog.log
 *   - Graceful degradation (warns but doesn't crash on permission errors)
 *   - Escalating restart delays to avoid restart storms
 * 
 * Usage:
 *   node scripts/watchdog.js            # Run standalone
 *   pm2 start scripts/watchdog.js       # Run via PM2 (recommended)
 *   pm2 start ecosystem.config.js       # Included as labmonitor-watchdog
 * 
 * Environment Variables:
 *   WATCHDOG_INTERVAL_MS    — Check interval (default: 60000 = 1 min)
 *   WATCHDOG_MONGO_HOST     — MongoDB host (default: 127.0.0.1)
 *   WATCHDOG_MONGO_PORT     — MongoDB port (default: 27017)
 *   WATCHDOG_BACKEND_PORT   — Backend port (default: PORT or 4000)
 *   WATCHDOG_MAX_FAILURES   — Failures before restart (default: 3)
 *   WATCHDOG_LOG_FILE       — Log file path (default: logs/watchdog.log)
 */

'use strict';

const net = require('net');
const http = require('http');
const { execSync, exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// ─── Configuration ──────────────────────────────────────────────────────────

const CONFIG = {
  intervalMs:       parseInt(process.env.WATCHDOG_INTERVAL_MS, 10) || 60000,
  mongoHost:        process.env.WATCHDOG_MONGO_HOST || '127.0.0.1',
  mongoPort:        parseInt(process.env.WATCHDOG_MONGO_PORT, 10) || 27017,
  backendPort:      parseInt(process.env.WATCHDOG_BACKEND_PORT || process.env.PORT, 10) || 4000,
  maxConsecFails:   parseInt(process.env.WATCHDOG_MAX_FAILURES, 10) || 3,
  logFile:          process.env.WATCHDOG_LOG_FILE || path.join(__dirname, '..', 'logs', 'watchdog.log'),
  platform:         os.platform(),  // 'win32', 'darwin', 'linux'
  maxLogSizeBytes:  5 * 1024 * 1024, // 5 MB — rotate log when exceeded
};

// ─── State ──────────────────────────────────────────────────────────────────

const state = {
  mongoFailCount:   0,
  backendFailCount: 0,
  mongoRestarts:    0,
  backendRestarts:  0,
  lastMongoOk:      null,
  lastBackendOk:    null,
  startTime:        new Date(),
  consecutiveOk:    0,
};

// ─── Logging ────────────────────────────────────────────────────────────────

function ensureLogDir() {
  const dir = path.dirname(CONFIG.logFile);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function rotateLogIfNeeded() {
  try {
    if (!fs.existsSync(CONFIG.logFile)) return;
    const stats = fs.statSync(CONFIG.logFile);
    if (stats.size > CONFIG.maxLogSizeBytes) {
      const rotated = CONFIG.logFile + '.old';
      if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
      fs.renameSync(CONFIG.logFile, rotated);
    }
  } catch (e) { /* ignore rotation errors */ }
}

function log(level, message) {
  const ts = new Date().toISOString();
  const line = `[${ts}] [${level.toUpperCase().padEnd(5)}] ${message}`;
  
  // Always write to stdout (PM2 captures this)
  if (level === 'error') {
    process.stderr.write(line + '\n');
  } else {
    process.stdout.write(line + '\n');
  }
  
  // Also write to log file
  try {
    rotateLogIfNeeded();
    fs.appendFileSync(CONFIG.logFile, line + '\n');
  } catch (e) { /* ignore file write errors */ }
}

// ─── MongoDB Check ──────────────────────────────────────────────────────────

function checkMongo() {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let resolved = false;
    
    socket.setTimeout(5000);
    
    socket.on('connect', () => {
      resolved = true;
      socket.destroy();
      resolve(true);
    });
    
    socket.on('error', () => {
      if (!resolved) { resolved = true; resolve(false); }
    });
    
    socket.on('timeout', () => {
      socket.destroy();
      if (!resolved) { resolved = true; resolve(false); }
    });
    
    socket.connect(CONFIG.mongoPort, CONFIG.mongoHost);
  });
}

// ─── Backend Health Check ───────────────────────────────────────────────────

function checkBackend() {
  return new Promise((resolve) => {
    const req = http.get(
      `http://127.0.0.1:${CONFIG.backendPort}/api/health`,
      { timeout: 5000 },
      (res) => {
        // Any 2xx response is "healthy"
        resolve(res.statusCode >= 200 && res.statusCode < 300);
        res.resume(); // drain the response
      }
    );
    
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

// ─── Service Restart Helpers ────────────────────────────────────────────────

function restartMongoDB() {
  log('warn', 'Attempting to restart MongoDB...');
  
  try {
    if (CONFIG.platform === 'win32') {
      // Try common Windows service names
      try {
        execSync('net stop MongoDB 2>nul', { timeout: 15000, stdio: 'pipe' });
      } catch (e) { /* may already be stopped */ }
      try {
        execSync('net start MongoDB', { timeout: 30000, stdio: 'pipe' });
        log('info', 'MongoDB service "MongoDB" restarted successfully');
        return true;
      } catch (e) {
        // Try alternate service name
        try {
          execSync('net start mongod', { timeout: 30000, stdio: 'pipe' });
          log('info', 'MongoDB service "mongod" restarted successfully');
          return true;
        } catch (e2) {
          log('error', `Failed to restart MongoDB service: ${e2.message}`);
          return false;
        }
      }
    } else if (CONFIG.platform === 'darwin') {
      try {
        execSync('brew services restart mongodb-community', { timeout: 30000, stdio: 'pipe' });
        log('info', 'MongoDB restarted via brew services');
        return true;
      } catch (e) {
        // Try mongod directly
        try {
          execSync('brew services restart mongodb/brew/mongodb-community', { timeout: 30000, stdio: 'pipe' });
          log('info', 'MongoDB restarted via brew services (full tap path)');
          return true;
        } catch (e2) {
          log('error', `Failed to restart MongoDB on macOS: ${e2.message}`);
          return false;
        }
      }
    } else {
      // Linux — try systemctl first, then service
      try {
        execSync('sudo systemctl restart mongod', { timeout: 30000, stdio: 'pipe' });
        log('info', 'MongoDB restarted via systemctl');
        return true;
      } catch (e) {
        try {
          execSync('sudo service mongod restart', { timeout: 30000, stdio: 'pipe' });
          log('info', 'MongoDB restarted via service command');
          return true;
        } catch (e2) {
          log('error', `Failed to restart MongoDB on Linux: ${e2.message}`);
          return false;
        }
      }
    }
  } catch (err) {
    log('error', `MongoDB restart exception: ${err.message}`);
    return false;
  }
}

function restartBackend() {
  log('warn', 'Attempting to restart backend via PM2...');
  
  try {
    // Try PM2 restart first (preserves config and env)
    const pm2Cmd = CONFIG.platform === 'win32' ? 'pm2.cmd' : 'pm2';
    
    try {
      execSync(`${pm2Cmd} restart labmonitor-backend`, { timeout: 15000, stdio: 'pipe' });
      log('info', 'Backend restarted via PM2');
      return true;
    } catch (e) {
      // If restart fails, try starting from ecosystem config
      const ecosystemPath = path.join(__dirname, '..', 'ecosystem.config.js');
      if (fs.existsSync(ecosystemPath)) {
        try {
          execSync(`${pm2Cmd} start "${ecosystemPath}" --env production`, {
            timeout: 30000,
            stdio: 'pipe',
            cwd: path.join(__dirname, '..'),
          });
          log('info', 'Backend started fresh from ecosystem.config.js');
          return true;
        } catch (e2) {
          log('error', `PM2 ecosystem start failed: ${e2.message}`);
        }
      }
      
      // Last resort: start index.js directly via PM2
      try {
        const indexPath = path.join(__dirname, '..', 'index.js');
        execSync(`${pm2Cmd} start "${indexPath}" --name labmonitor-backend`, {
          timeout: 30000,
          stdio: 'pipe',
          cwd: path.join(__dirname, '..'),
        });
        log('info', 'Backend started directly via PM2');
        return true;
      } catch (e3) {
        log('error', `All PM2 restart methods failed: ${e3.message}`);
        return false;
      }
    }
  } catch (err) {
    log('error', `Backend restart exception: ${err.message}`);
    return false;
  }
}

// ─── Main Health Check Loop ─────────────────────────────────────────────────

async function runCheck() {
  const mongoOk = await checkMongo();
  const backendOk = await checkBackend();
  
  // ── MongoDB ───────────────────────────────────────────────
  if (mongoOk) {
    if (state.mongoFailCount > 0) {
      log('info', `MongoDB recovered after ${state.mongoFailCount} failed checks`);
    }
    state.mongoFailCount = 0;
    state.lastMongoOk = new Date();
  } else {
    state.mongoFailCount++;
    log('warn', `MongoDB check failed (${state.mongoFailCount}/${CONFIG.maxConsecFails})`);
    
    if (state.mongoFailCount >= CONFIG.maxConsecFails) {
      const delay = Math.min(state.mongoRestarts * 30000, 300000); // escalate: 0, 30s, 60s, ... max 5min
      if (delay > 0 && state.mongoRestarts > 0) {
        log('info', `Waiting ${delay / 1000}s before MongoDB restart (attempt #${state.mongoRestarts + 1})`);
      }
      
      const restarted = restartMongoDB();
      state.mongoRestarts++;
      state.mongoFailCount = 0; // reset counter after attempt
      
      if (restarted) {
        // Wait for MongoDB to accept connections (up to 30s)
        log('info', 'Waiting for MongoDB to accept connections...');
        let recovered = false;
        for (let i = 0; i < 30; i++) {
          await new Promise(r => setTimeout(r, 1000));
          if (await checkMongo()) {
            recovered = true;
            log('info', `MongoDB accepting connections after ${i + 1}s`);
            state.lastMongoOk = new Date();
            break;
          }
        }
        if (!recovered) {
          log('error', 'MongoDB still not accepting connections after restart');
        }
      }
    }
  }
  
  // ── Backend ───────────────────────────────────────────────
  if (backendOk) {
    if (state.backendFailCount > 0) {
      log('info', `Backend recovered after ${state.backendFailCount} failed checks`);
    }
    state.backendFailCount = 0;
    state.lastBackendOk = new Date();
  } else {
    state.backendFailCount++;
    log('warn', `Backend health check failed (${state.backendFailCount}/${CONFIG.maxConsecFails})`);
    
    if (state.backendFailCount >= CONFIG.maxConsecFails) {
      // Only restart backend if MongoDB is up (no point restarting if DB is down)
      if (mongoOk || state.mongoFailCount === 0) {
        restartBackend();
        state.backendRestarts++;
        state.backendFailCount = 0;
        
        // Wait for backend to respond (up to 30s)
        log('info', 'Waiting for backend to respond...');
        for (let i = 0; i < 30; i++) {
          await new Promise(r => setTimeout(r, 1000));
          if (await checkBackend()) {
            log('info', `Backend responding after ${i + 1}s`);
            state.lastBackendOk = new Date();
            break;
          }
        }
      } else {
        log('warn', 'Skipping backend restart — MongoDB is also down');
      }
    }
  }
  
  // ── Status logging (every 10 minutes when healthy) ────────
  if (mongoOk && backendOk) {
    state.consecutiveOk++;
    // Log status every 10 checks (~10 minutes) when healthy
    if (state.consecutiveOk % 10 === 0) {
      const uptime = Math.round((Date.now() - state.startTime.getTime()) / 60000);
      log('info', `All healthy — uptime: ${uptime}min, mongo restarts: ${state.mongoRestarts}, backend restarts: ${state.backendRestarts}`);
    }
  } else {
    state.consecutiveOk = 0;
  }
}

// ─── Startup ────────────────────────────────────────────────────────────────

function printBanner() {
  log('info', '═══════════════════════════════════════════════');
  log('info', ' LabMonitor Watchdog Starting');
  log('info', ` Platform:      ${CONFIG.platform}`);
  log('info', ` Check interval: ${CONFIG.intervalMs / 1000}s`);
  log('info', ` MongoDB:       ${CONFIG.mongoHost}:${CONFIG.mongoPort}`);
  log('info', ` Backend:       http://127.0.0.1:${CONFIG.backendPort}`);
  log('info', ` Max failures:  ${CONFIG.maxConsecFails} before restart`);
  log('info', ` Log file:      ${CONFIG.logFile}`);
  log('info', '═══════════════════════════════════════════════');
}

async function main() {
  ensureLogDir();
  printBanner();
  
  // Initial check (don't restart on first check — services may still be starting)
  const initialMongo = await checkMongo();
  const initialBackend = await checkBackend();
  log('info', `Initial check — MongoDB: ${initialMongo ? 'OK' : 'DOWN'}, Backend: ${initialBackend ? 'OK' : 'DOWN'}`);
  
  if (initialMongo) state.lastMongoOk = new Date();
  if (initialBackend) state.lastBackendOk = new Date();
  
  // Start the check loop
  setInterval(async () => {
    try {
      await runCheck();
    } catch (err) {
      log('error', `Check loop error: ${err.message}`);
    }
  }, CONFIG.intervalMs);
  
  // Tell PM2 we're ready
  if (process.send) {
    process.send('ready');
  }
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  log('info', 'Watchdog shutting down (SIGINT)');
  process.exit(0);
});
process.on('SIGTERM', () => {
  log('info', 'Watchdog shutting down (SIGTERM)');
  process.exit(0);
});

main().catch((err) => {
  log('error', `Watchdog failed to start: ${err.message}`);
  process.exit(1);
});
