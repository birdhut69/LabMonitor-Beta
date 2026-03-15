#!/usr/bin/env node
/**
 * LabMonitor Agent Watchdog 2.0
 * Enterprise-grade process supervisor with:
 * - CPU/Memory monitoring
 * - Crash reporting
 * - Graceful degradation
 * - Health metrics collection
 */
const { spawn } = require('child_process');
const treeKill = require('tree-kill');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Scrub sensitive data from strings before persisting crash logs
function scrubSensitiveData(str) {
  if (typeof str !== 'string') return str;
  return str
    .replace(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[JWT_REDACTED]')
    .replace(/(password|passwd|secret|token|api[_-]?key|encryption[_-]?key|jwt[_-]?secret|session[_-]?secret)[\s'":.=]+['"]?[^\s'",.}\]]{3,}/gi, '$1=[REDACTED]')
    .replace(/mongodb(\+srv)?:\/\/[^@]+@/gi, 'mongodb$1://[REDACTED]@')
    .replace(/redis:\/\/[^@]+@/gi, 'redis://[REDACTED]@');
}

function scrubObject(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const cleaned = JSON.parse(JSON.stringify(obj));
  const str = JSON.stringify(cleaned);
  return JSON.parse(scrubSensitiveData(str));
}

// CONFIG: adjust these for your packaged app
const APP_DIR = path.resolve(__dirname);
const ELECTRON_CMD = process.env.ELECTRON_PATH || process.execPath || 'node';
// If you package electron app as an exe, set ELECTRON_CMD to that exe path via env
const ELECTRON_ARGS = process.env.ELECTRON_ARGS ? process.env.ELECTRON_ARGS.split(' ') : [path.join(APP_DIR, 'main.js')];

// Prefer centralized state dir for watchdog/agent signals (created by installer)
// Cross-platform default: ~/.labmonitor on all OSes, overrideable via env
const STATE_DIR = process.env.LABMONITOR_STATE_DIR || path.join(os.homedir(), '.labmonitor');

// Ensure state dir exists
try {
  fs.mkdirSync(STATE_DIR, { recursive: true });
} catch (e) {}

// If state dir isn't writable, fallback to app dir
try {
  fs.accessSync(STATE_DIR, fs.constants.W_OK);
} catch (e) {
  // fallback
  console.warn(`Watchdog: state dir ${STATE_DIR} not writable, falling back to ${APP_DIR}`);
  process.env.LABMONITOR_STATE_DIR = APP_DIR;
}

// Resolve final paths in case of fallback
const FINAL_STATE_DIR = process.env.LABMONITOR_STATE_DIR || STATE_DIR;
const FINAL_HEARTBEAT = path.join(FINAL_STATE_DIR, 'watchdog-heartbeat');
const FINAL_SHUTDOWN = path.join(FINAL_STATE_DIR, 'agent-shutdown.signal');
const FINAL_CRASH_LOG = path.join(FINAL_STATE_DIR, 'crash-reports.json');
const FINAL_METRICS = path.join(FINAL_STATE_DIR, 'watchdog-metrics.json');

let child = null;
let restarts = [];
const MAX_RESTARTS = 6; // max restarts in sliding window
const RESTART_WINDOW_MS = 60 * 1000; // 1 minute
const BACKOFF_BASE_MS = 1000; // 1s
const BACKOFF_MAX_MS = 60 * 1000; // 60s

// Watchdog 2.0: Enhanced monitoring
const CPU_THRESHOLD_PERCENT = parseInt(process.env.WATCHDOG_CPU_THRESHOLD, 10) || 90;
const MEMORY_THRESHOLD_MB = parseInt(process.env.WATCHDOG_MEMORY_THRESHOLD, 10) || 500;
const HEALTH_CHECK_INTERVAL_MS = 4000;
const METRICS_SAVE_INTERVAL_MS = 60000; // Save metrics every minute

// Metrics collection
let metrics = {
  startTime: Date.now(),
  restartCount: 0,
  crashes: [],
  lastCpuUsage: 0,
  lastMemoryMB: 0,
  healthChecks: 0,
  healthChecksFailed: 0
};

function now() { return Date.now(); }

function shouldStopRestarting() {
  const cutoff = now() - RESTART_WINDOW_MS;
  restarts = restarts.filter(t => t > cutoff);
  return restarts.length >= MAX_RESTARTS;
}

function backoffDelay() {
  const count = Math.min(restarts.length, 6);
  return Math.min(BACKOFF_BASE_MS * Math.pow(2, count), BACKOFF_MAX_MS);
}

// Watchdog 2.0: Crash reporting
function reportCrash(code, signal, reason = 'unknown') {
  const crash = {
    timestamp: new Date().toISOString(),
    code,
    signal,
    reason,
    uptime: child?.spawnTime ? Date.now() - child.spawnTime : 0,
    restartCount: metrics.restartCount,
    system: {
      platform: os.platform(),
      arch: os.arch(),
      totalMem: Math.round(os.totalmem() / 1024 / 1024),
      freeMem: Math.round(os.freemem() / 1024 / 1024)
    }
  };

  metrics.crashes.push(crash);
  // Keep only last 50 crashes
  if (metrics.crashes.length > 50) {
    metrics.crashes = metrics.crashes.slice(-50);
  }

  // Persist crash report
  try {
    let crashLog = [];
    try {
      if (fs.existsSync(FINAL_CRASH_LOG)) {
        crashLog = JSON.parse(fs.readFileSync(FINAL_CRASH_LOG, 'utf8'));
      }
    } catch (e) {}
    crashLog.push(scrubObject(crash));
    if (crashLog.length > 100) crashLog = crashLog.slice(-100);
    fs.writeFileSync(FINAL_CRASH_LOG, JSON.stringify(crashLog, null, 2));
  } catch (e) {
    console.error('Watchdog: failed to save crash report:', e.message);
  }

  console.error(`Watchdog: Crash reported - code=${code}, signal=${signal}, reason=${reason}`);
}

// Watchdog 2.0: Save metrics periodically
function saveMetrics() {
  try {
    const data = {
      ...metrics,
      uptime: Date.now() - metrics.startTime,
      childPid: child?.pid || null,
      childRunning: !!(child && child.pid)
    };
    fs.writeFileSync(FINAL_METRICS, JSON.stringify(data, null, 2));
  } catch (e) {
    // Ignore metric save failures
  }
}

// Start metrics save interval
const metricsInterval = setInterval(saveMetrics, METRICS_SAVE_INTERVAL_MS);
metricsInterval.unref(); // Don't prevent process exit

function spawnChild() {
  if (fs.existsSync(FINAL_SHUTDOWN)) {
    console.log('Watchdog: detected intentional shutdown file, not spawning.');
    return;
  }
  if (shouldStopRestarting()) {
    // Instead of giving up permanently, wait for a cooldown then retry
    const cooldownMs = 2 * 60 * 1000; // 2 minutes
    console.error(`Watchdog: restart limit reached (${MAX_RESTARTS} in ${RESTART_WINDOW_MS/1000}s); cooling down for ${cooldownMs/1000}s then retrying.`);
    restarts = []; // Reset the window so we can retry after cooldown
    setTimeout(() => {
      console.log('Watchdog: cooldown complete, attempting to spawn child again.');
      spawnChild();
    }, cooldownMs);
    return;
  }

  console.log('Watchdog: spawning child:', ELECTRON_CMD, ELECTRON_ARGS.join(' '));

  // Attempt to spawn child as less-privileged 'labmonitor' user if available
  let spawnOpts = {
    // include IPC channel so child can send heartbeats via process.send()
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    detached: false,
    env: Object.assign({}, process.env)
  };

  try {
    // only available on unix-like systems
    if (process.getuid && process.getuid() === 0) {
      const { execSync } = require('child_process');
      try {
        const uid = parseInt(execSync('id -u labmonitor').toString().trim(), 10);
        const gid = parseInt(execSync('id -g labmonitor').toString().trim(), 10);
        if (!Number.isNaN(uid) && !Number.isNaN(gid)) {
          spawnOpts.uid = uid;
          spawnOpts.gid = gid;
          console.log(`Watchdog: spawning child as uid=${uid} gid=${gid}`);
        }
      } catch (e) {
        // labmonitor user may not exist; proceed without uid/gid
      }
    }
  } catch (e) {
    // ignore platform differences
  }

  child = spawn(ELECTRON_CMD, ELECTRON_ARGS, spawnOpts);
  child.spawnTime = Date.now(); // Track spawn time for crash reporting

  // IPC-based heartbeat (preferred) - update module-level lastIpcHeartbeat
  if (child && child.on) {
    child.on('message', (msg) => {
      try {
        if (!msg) return;
        if (typeof msg === 'object' && msg.type === 'heartbeat') {
          lastIpcHeartbeat = Date.now();
          // optional: write heartbeat file for compatibility
          try { fs.writeFileSync(FINAL_HEARTBEAT, String(Date.now())); } catch (e) {}
        } else if (msg === 'heartbeat') {
          lastIpcHeartbeat = Date.now();
          try { fs.writeFileSync(FINAL_HEARTBEAT, String(Date.now())); } catch (e) {}
        }
      } catch (e) {}
    });
  }

  restarts.push(now());
  metrics.restartCount++;

  child.on('exit', (code, signal) => {
    console.warn(`Watchdog: child exited code=${code} signal=${signal}`);
    
    // Report crash unless graceful exit
    if (code !== 0 || signal) {
      reportCrash(code, signal, 'child_exit');
    }
    
    // If child exited gracefully and shutdown file exists, do not respawn
    if (code === 0 && fs.existsSync(FINAL_SHUTDOWN)) {
      console.log('Watchdog: child exited gracefully and shutdown file present. Not respawning.');
      return;
    }
    const delay = backoffDelay();
    console.log(`Watchdog: respawning in ${delay}ms`);
    setTimeout(() => {
      try { if (child && child.pid) treeKill(child.pid, 'SIGKILL', () => {}); } catch (e) {}
      spawnChild();
    }, delay);
  });
}

let heartbeatInterval = null;
let lastIpcHeartbeat = Date.now(); // Moved to module scope for monitorHeartbeat access

function monitorHeartbeat() {
  if (heartbeatInterval) clearInterval(heartbeatInterval);
  
  heartbeatInterval = setInterval(() => {
    metrics.healthChecks++;
    
    try {
      // Watchdog 2.0: Check system resources
      checkSystemResources();
      
      // if child has IPC and recently sent a heartbeat, nothing to do
      if (child && typeof child.send === 'function') {
        // lastIpcHeartbeat tracks via IPC messages; if stale, kill child
        if (typeof lastIpcHeartbeat !== 'undefined' && (Date.now() - lastIpcHeartbeat) > 30000) {
          console.warn('Watchdog: IPC heartbeat stale -> killing child');
          metrics.healthChecksFailed++;
          reportCrash(null, 'SIGKILL', 'heartbeat_stale');
          if (child && child.pid) {
            try { treeKill(child.pid, 'SIGKILL', () => {}); } catch (e) { console.error(e); }
          }
          return;
        }
      }

      // Fallback: use heartbeat file mtime
      try {
        const st = fs.statSync(FINAL_HEARTBEAT);
        const mtime = st.mtimeMs;
        if (Date.now() - mtime > 30000) {
          console.warn('Watchdog: heartbeat file stale -> killing child');
          metrics.healthChecksFailed++;
          reportCrash(null, 'SIGKILL', 'heartbeat_file_stale');
          if (child && child.pid) {
            try { treeKill(child.pid, 'SIGKILL', () => {}); } catch (e) { console.error(e); }
          }
        }
      } catch (e) {
        // missing heartbeat file is ok; rely on IPC or exit handler
      }
    } catch (e) {
      console.error('Watchdog monitor error:', e && e.message ? e.message : e);
    }
  }, HEALTH_CHECK_INTERVAL_MS);
}

// Watchdog 2.0: System resource monitoring
// Persistent state for delta-based CPU measurement (os.loadavg returns [0,0,0] on Windows)
let _prevCpuIdle = 0;
let _prevCpuTick = 0;
let _cpuInitialized = false;

function checkSystemResources() {
  try {
    const cpus = os.cpus();
    
    // Delta-based CPU usage (works cross-platform including Windows)
    let totalIdle = 0;
    let totalTick = 0;
    for (const cpu of cpus) {
      for (const type in cpu.times) totalTick += cpu.times[type];
      totalIdle += cpu.times.idle;
    }
    let cpuPercent = 0;
    if (_cpuInitialized) {
      const deltaIdle = totalIdle - _prevCpuIdle;
      const deltaTick = totalTick - _prevCpuTick;
      if (deltaTick > 0) cpuPercent = ((deltaTick - deltaIdle) / deltaTick) * 100;
    }
    _prevCpuIdle = totalIdle;
    _prevCpuTick = totalTick;
    _cpuInitialized = true;
    
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMemMB = Math.round((totalMem - freeMem) / 1024 / 1024);
    
    metrics.lastCpuUsage = Math.round(cpuPercent);
    metrics.lastMemoryMB = usedMemMB;
    
    // Warn if thresholds exceeded
    if (cpuPercent > CPU_THRESHOLD_PERCENT) {
      console.warn(`Watchdog: High CPU usage detected: ${cpuPercent.toFixed(1)}%`);
    }
    
    // Check child process memory (cross-platform)
    if (child && child.pid) {
      try {
        let childMemMB = null;
        if (os.platform() === 'linux') {
          // Linux: read /proc/<pid>/status
          const statusPath = `/proc/${child.pid}/status`;
          if (fs.existsSync(statusPath)) {
            const status = fs.readFileSync(statusPath, 'utf8');
            const vmRss = status.match(/VmRSS:\s+(\d+)\s+kB/);
            if (vmRss) childMemMB = parseInt(vmRss[1], 10) / 1024;
          }
        } else if (os.platform() === 'darwin') {
          // macOS: use ps to get RSS in KB
          const { execSync } = require('child_process');
          const out = execSync(`ps -o rss= -p ${child.pid}`, { encoding: 'utf8', timeout: 3000 }).trim();
          if (out) childMemMB = parseInt(out, 10) / 1024;
        } else if (os.platform() === 'win32') {
          // Windows: use wmic to get WorkingSetSize in bytes
          const { execSync } = require('child_process');
          const out = execSync(`wmic process where processid=${child.pid} get WorkingSetSize /format:value`, { encoding: 'utf8', timeout: 3000 });
          const match = out.match(/WorkingSetSize=(\d+)/);
          if (match) childMemMB = parseInt(match[1], 10) / (1024 * 1024);
        }
        if (childMemMB !== null && childMemMB > MEMORY_THRESHOLD_MB) {
          console.warn(`Watchdog: Child memory usage high: ${childMemMB.toFixed(0)}MB > ${MEMORY_THRESHOLD_MB}MB threshold`);
        }
      } catch (e) {
        // Ignore - process memory reading not available on all platforms
      }
    }
  } catch (e) {
    // Ignore resource check errors
  }
}

// Launch
spawnChild();
monitorHeartbeat();

// =========================================================================
// DUAL-PROCESS WATCHDOG: The agent also monitors OUR PID. If the watchdog
// is killed, a peer watchdog (spawned below) will notice and re-spawn us.
// =========================================================================
let peerWatchdog = null;
function spawnPeerWatchdog() {
  // Avoid spawning duplicate peers — check if one is already running
  const peerPidFile = path.join(FINAL_STATE_DIR, 'peer-watchdog.pid');
  try {
    if (fs.existsSync(peerPidFile)) {
      const existingPid = parseInt(fs.readFileSync(peerPidFile, 'utf8').trim(), 10);
      if (existingPid && !isNaN(existingPid)) {
        try { process.kill(existingPid, 0); console.log('Watchdog: peer already running (PID:', existingPid, ')'); return; } catch (e) {}
      }
    }
  } catch (e) {}

  // Spawn a lightweight peer that monitors THIS watchdog's PID
  // If we die, the peer re-launches us
  try {
    const peerScript = `
const fs = require('fs'), { spawn } = require('child_process');
const parentPid = ${process.pid};
const watchdogCmd = ${JSON.stringify(process.execPath)};
const watchdogArgs = ${JSON.stringify(process.argv.slice(1))};
function isAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return false; } }
setInterval(() => {
  if (!isAlive(parentPid)) {
    console.log('[PeerWatchdog] Primary watchdog died, re-spawning...');
    const cp = spawn(watchdogCmd, watchdogArgs, { detached: true, stdio: 'ignore' });
    cp.unref();
    process.exit(0);
  }
}, 5000);
// Self-destruct after 24h to avoid orphaned peers
setTimeout(() => process.exit(0), 24 * 60 * 60 * 1000);
`;
    const peerPath = path.join(FINAL_STATE_DIR, 'peer-watchdog.js');
    fs.writeFileSync(peerPath, peerScript);
    peerWatchdog = spawn(process.execPath, [peerPath], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, LABMONITOR_IS_PEER_WATCHDOG: '1' }
    });
    peerWatchdog.unref();
    // Save peer PID so we can detect duplicates on next launch
    try { fs.writeFileSync(peerPidFile, String(peerWatchdog.pid)); } catch (e) {}
    console.log('Watchdog: peer watchdog spawned (PID:', peerWatchdog.pid, ')');
  } catch (e) {
    console.error('Watchdog: failed to spawn peer watchdog:', e.message);
  }
}
// Only spawn peer if not already a peer ourselves
if (!process.env.LABMONITOR_IS_PEER_WATCHDOG) {
  spawnPeerWatchdog();
}

function cleanupAndExit(signal) {
  console.log(`Watchdog: ${signal} -> cleaning up`);
  if (heartbeatInterval) clearInterval(heartbeatInterval);
  if (metricsInterval) clearInterval(metricsInterval);
  // Kill peer watchdog so it doesn't respawn us
  if (peerWatchdog && peerWatchdog.pid) {
    try { process.kill(peerWatchdog.pid, 'SIGTERM'); } catch (e) {}
  }
  saveMetrics(); // Final save
  process.exit(0);
}
process.on('SIGINT', () => cleanupAndExit('SIGINT'));
process.on('SIGTERM', () => cleanupAndExit('SIGTERM'));

process.on('exit', () => {
  try {
    if (child && child.pid) {
      try { treeKill(child.pid, 'SIGKILL', () => {}); } catch (e) {}
    }
  } catch (e) {}
});

// simple health endpoint for local debugging (optional)
let _healthServer = null;
try {
  const http = require('http');
  _healthServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('watchdog ok\n');
  });
  _healthServer.listen(0, '127.0.0.1', () => {});
  _healthServer.unref(); // Don't prevent process exit
} catch (e) {}
