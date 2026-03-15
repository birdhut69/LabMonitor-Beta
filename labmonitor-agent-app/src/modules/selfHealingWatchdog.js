/**
 * Self-Healing Watchdog v2.0
 * Advanced watchdog service that monitors and restores the LabMonitor agent
 * Implements anti-tamper detection, auto-recovery, and stealth mode
 */

const { EventEmitter } = require('events');
const { spawn, exec, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

class SelfHealingWatchdog extends EventEmitter {
  constructor() {
    super();
    this.platform = os.platform();
    this.isRunning = false;
    this.agentProcess = null;
    this.agentPid = null;
    this.checkInterval = null;
    this.heartbeatInterval = null;
    
    // Configuration
    this.config = {
      checkIntervalMs: 5000,        // Check every 5 seconds
      heartbeatIntervalMs: 30000,   // Heartbeat every 30 seconds
      maxRestartAttempts: 10,       // Max restart attempts before cooldown
      maxLifetimeRestarts: 50,      // Total lifetime restart cap (permanent stop)
      cooldownPeriodMs: 300000,     // 5 minute cooldown after max attempts
      stealthMode: true,            // Hide watchdog process
      antiTamperEnabled: true,      // Enable anti-tamper detection
      selfProtectionEnabled: true,  // Enable self-protection
      registryProtection: true,     // Protect registry entries (Windows)
      serviceProtection: true,      // Protect service entries
    };

    // State
    this.state = {
      restartCount: 0,
      totalLifetimeRestarts: 0,
      lastRestartTime: null,
      cooldownUntil: null,
      tamperDetections: [],
      agentHealthy: false,
      lastHeartbeat: null
    };

    // Protected paths
    this.protectedPaths = [];
    this.protectedHashes = new Map();
    
    // Guard against concurrent restarts
    this._restarting = false;
    this._restartTimeout = null;
    this._initialized = false;
    
    // Registry keys to protect (Windows)
    this.protectedRegistryKeys = [
      'HKLM\\SOFTWARE\\LabMonitor',
      'HKLM\\SYSTEM\\CurrentControlSet\\Services\\LabMonitorAgent',
      'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run\\LabMonitor'
    ];
  }

  /**
   * Initialize the watchdog
   */
  async initialize(agentPath, options = {}) {
    // Idempotent: clean up previous initialization
    if (this._initialized) {
      this.stop();
    }
    this._initialized = true;
    this.config = { ...this.config, ...options };
    this.agentPath = agentPath;
    
    console.log('[Watchdog] Initializing self-healing watchdog v2.0...');
    
    // Calculate file hashes for protected paths
    await this.calculateProtectedHashes();
    
    // Set up stealth if enabled
    if (this.config.stealthMode) {
      this.enableStealthMode();
    }
    
    // Set up anti-tamper detection
    if (this.config.antiTamperEnabled) {
      this.setupAntiTamper();
    }
    
    this.emit('initialized');
    return this;
  }

  /**
   * Start the watchdog
   */
  async start() {
    if (this.isRunning) {
      console.log('[Watchdog] Already running');
      return;
    }

    console.log('[Watchdog] Starting watchdog...');
    this.isRunning = true;

    // Start the agent
    await this.startAgent();

    // Start monitoring
    this.checkInterval = setInterval(() => this.performHealthCheck(), this.config.checkIntervalMs);
    
    // Start heartbeat
    this.heartbeatInterval = setInterval(() => this.sendHeartbeat(), this.config.heartbeatIntervalMs);

    this.emit('started');
  }

  /**
   * Stop the watchdog
   */
  stop() {
    console.log('[Watchdog] Stopping watchdog...');
    this.isRunning = false;

    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }

    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }

    // Cancel any pending restart timeout
    if (this._restartTimeout) {
      clearTimeout(this._restartTimeout);
      this._restartTimeout = null;
    }
    this._restarting = false;

    // Clean up anti-tamper resources
    if (this._antiTamperInterval) {
      clearInterval(this._antiTamperInterval);
      this._antiTamperInterval = null;
    }
    if (this._fileWatchers) {
      for (const w of this._fileWatchers) { try { w.close(); } catch (e) {} }
      this._fileWatchers = [];
    }

    this.emit('stopped');
  }

  /**
   * Start the agent process
   */
  async startAgent() {
    if (this.state.cooldownUntil && Date.now() < this.state.cooldownUntil) {
      console.log('[Watchdog] In cooldown period, waiting...');
      return false;
    }

    console.log('[Watchdog] Starting agent process...');

    try {
      const agentArgs = process.argv.slice(2);
      
      this.agentProcess = spawn(process.execPath, [this.agentPath, ...agentArgs], {
        stdio: 'inherit',
        detached: false,
        env: {
          ...process.env,
          WATCHDOG_MANAGED: 'true',
          WATCHDOG_PID: process.pid.toString()
        }
      });

      this.agentPid = this.agentProcess.pid;
      this.state.agentHealthy = true;
      this.state.lastRestartTime = Date.now();

      this.agentProcess.on('exit', (code, signal) => {
        console.log(`[Watchdog] Agent exited (code: ${code}, signal: ${signal})`);
        this.state.agentHealthy = false;
        this.handleAgentExit(code, signal);
      });

      this.agentProcess.on('error', (error) => {
        console.error('[Watchdog] Agent error:', error);
        this.state.agentHealthy = false;
      });

      this.emit('agentStarted', { pid: this.agentPid });
      return true;
    } catch (error) {
      console.error('[Watchdog] Failed to start agent:', error);
      return false;
    }
  }

  /**
   * Handle agent exit
   */
  async handleAgentExit(code, signal) {
    // Check if intentional shutdown
    if (code === 0 || signal === 'SIGTERM') {
      console.log('[Watchdog] Agent shutdown was intentional');
      return;
    }

    // Increment restart count
    this.state.restartCount++;
    this.state.totalLifetimeRestarts++;

    // Check lifetime cap first — permanent stop if agent is fundamentally broken
    if (this.state.totalLifetimeRestarts >= this.config.maxLifetimeRestarts) {
      console.log(`[Watchdog] FATAL: Lifetime restart cap (${this.config.maxLifetimeRestarts}) reached. Stopping permanently.`);
      this.emit('fatalFailure', { totalRestarts: this.state.totalLifetimeRestarts });
      this.stop();
      return;
    }

    // Check if we've hit max restarts per cycle
    if (this.state.restartCount >= this.config.maxRestartAttempts) {
      console.log(`[Watchdog] Max restart attempts (${this.config.maxRestartAttempts}) reached, entering cooldown`);
      this.state.cooldownUntil = Date.now() + this.config.cooldownPeriodMs;
      this.state.restartCount = 0;
      
      this.emit('cooldownStarted', { until: this.state.cooldownUntil });
      return;
    }

    // Attempt restart with exponential backoff
    const backoffMs = Math.min(1000 * Math.pow(2, this.state.restartCount - 1), 30000);
    console.log(`[Watchdog] Scheduling restart in ${backoffMs}ms (attempt ${this.state.restartCount}/${this.config.maxRestartAttempts})`);

    // Guard: only one restart can be pending at a time
    if (this._restarting) {
      console.log('[Watchdog] Restart already pending, skipping duplicate');
      return;
    }
    this._restarting = true;

    this._restartTimeout = setTimeout(() => {
      this._restarting = false;
      this._restartTimeout = null;
      if (this.isRunning) {
        this.startAgent();
      }
    }, backoffMs);

    this.emit('agentRestarting', { attempt: this.state.restartCount, backoffMs });
  }

  /**
   * Perform health check
   */
  async performHealthCheck() {
    // Check if agent process is running
    if (!this.agentPid || !this.isProcessRunning(this.agentPid)) {
      console.log('[Watchdog] Agent not running, initiating recovery');
      this.state.agentHealthy = false;
      
      if (this.agentProcess) {
        this.agentProcess = null;
      }
      
      // Don't call handleAgentExit if a restart is already pending
      if (!this._restarting) {
        await this.handleAgentExit(-1, null);
      }
      return;
    }

    // Perform anti-tamper checks
    if (this.config.antiTamperEnabled) {
      await this.checkForTampering();
    }

    // Gradually decay restart counter if agent has been stable for 5+ minutes.
    // Decrement at most once per minute (health check runs every 5s).
    if (this.state.lastRestartTime && 
        Date.now() - this.state.lastRestartTime > 300000 && 
        this.state.restartCount > 0) {
      const now = Date.now();
      if (!this._lastDecayTime || now - this._lastDecayTime >= 60000) {
        this.state.restartCount = Math.max(0, this.state.restartCount - 1);
        this._lastDecayTime = now;
      }
    }
  }

  /**
   * Check if a process is running
   */
  isProcessRunning(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Check for tampering
   */
  async checkForTampering() {
    const detections = [];

    // Check protected file hashes
    for (const [filePath, expectedHash] of this.protectedHashes) {
      try {
        const currentHash = await this.calculateFileHash(filePath);
        if (currentHash !== expectedHash) {
          detections.push({
            type: 'file_modified',
            path: filePath,
            expected: expectedHash,
            actual: currentHash,
            timestamp: Date.now()
          });
        }
      } catch (e) {
        if (e.code === 'ENOENT') {
          detections.push({
            type: 'file_deleted',
            path: filePath,
            timestamp: Date.now()
          });
        }
      }
    }

    // Platform-specific checks
    if (this.platform === 'win32') {
      const registryTampered = await this.checkRegistryProtection();
      if (registryTampered) {
        detections.push(...registryTampered);
      }

      const serviceTampered = await this.checkServiceProtection();
      if (serviceTampered) {
        detections.push(...serviceTampered);
      }
    } else {
      const cronTampered = await this.checkCronProtection();
      if (cronTampered) {
        detections.push(...cronTampered);
      }
    }

    // Handle detections
    if (detections.length > 0) {
      this.state.tamperDetections.push(...detections);
      
      // Keep only recent detections
      if (this.state.tamperDetections.length > 100) {
        this.state.tamperDetections = this.state.tamperDetections.slice(-50);
      }

      this.emit('tamperDetected', { detections });

      // Attempt to restore
      await this.restoreFromTamper(detections);
    }
  }

  /**
   * Restore from tampering
   */
  async restoreFromTamper(detections) {
    console.log('[Watchdog] Attempting to restore from tampering...');

    for (const detection of detections) {
      try {
        switch (detection.type) {
          case 'file_deleted':
          case 'file_modified':
            // Would need backup/original files to restore
            console.log(`[Watchdog] File tampering detected: ${detection.path}`);
            break;

          case 'registry_modified':
            if (this.platform === 'win32') {
              await this.restoreRegistryKey(detection.key, detection.expectedValue);
            }
            break;

          case 'service_disabled':
            if (this.platform === 'win32') {
              await this.restoreService(detection.serviceName);
            }
            break;
        }
      } catch (error) {
        console.error(`[Watchdog] Failed to restore: ${detection.type}`, error);
      }
    }

    this.emit('tamperRestored', { detections });
  }

  /**
   * Check registry protection (Windows)
   */
  async checkRegistryProtection() {
    if (this.platform !== 'win32' || !this.config.registryProtection) {
      return [];
    }

    const detections = [];

    for (const regKey of this.protectedRegistryKeys) {
      try {
        const result = execSync(`reg query "${regKey}" 2>nul`, { encoding: 'utf8' });
        // Registry key exists, could do more detailed checks here
      } catch (e) {
        detections.push({
          type: 'registry_deleted',
          key: regKey,
          timestamp: Date.now()
        });
      }
    }

    return detections;
  }

  /**
   * Check service protection (Windows)
   */
  async checkServiceProtection() {
    if (this.platform !== 'win32' || !this.config.serviceProtection) {
      return [];
    }

    const detections = [];

    try {
      const result = execSync('sc query LabMonitorAgent 2>nul', { encoding: 'utf8' });
      
      if (result.includes('STOPPED')) {
        detections.push({
          type: 'service_stopped',
          serviceName: 'LabMonitorAgent',
          timestamp: Date.now()
        });
      } else if (result.includes('DISABLED')) {
        detections.push({
          type: 'service_disabled',
          serviceName: 'LabMonitorAgent',
          timestamp: Date.now()
        });
      }
    } catch (e) {
      // Service might not exist yet
    }

    return detections;
  }

  /**
   * Check cron protection (Linux/macOS)
   */
  async checkCronProtection() {
    if (this.platform === 'win32') {
      return [];
    }

    // Check for LabMonitor entries in crontab
    // Implementation would depend on how agent is installed

    return [];
  }

  /**
   * Restore Windows service
   */
  async restoreService(serviceName) {
    try {
      execSync(`sc config ${serviceName} start= auto`, { encoding: 'utf8' });
      execSync(`sc start ${serviceName}`, { encoding: 'utf8' });
      console.log(`[Watchdog] Restored service: ${serviceName}`);
    } catch (e) {
      console.error(`[Watchdog] Failed to restore service ${serviceName}:`, e);
    }
  }

  /**
   * Restore registry key
   */
  async restoreRegistryKey(key, value) {
    // Would need stored backup values to restore
    console.log(`[Watchdog] Would restore registry key: ${key}`);
  }

  /**
   * Calculate file hash
   */
  calculateFileHash(filePath) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      
      stream.on('data', (data) => hash.update(data));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });
  }

  /**
   * Calculate hashes for protected paths
   */
  async calculateProtectedHashes() {
    // Add agent path
    if (this.agentPath) {
      this.protectedPaths.push(this.agentPath);
    }

    // Add other critical files
    const agentDir = path.dirname(this.agentPath || '');
    const criticalFiles = [
      path.join(agentDir, 'package.json'),
      path.join(agentDir, 'main.js'),
      path.join(agentDir, 'preload.js')
    ];

    for (const file of criticalFiles) {
      if (fs.existsSync(file)) {
        this.protectedPaths.push(file);
      }
    }

    // Calculate initial hashes
    for (const filePath of this.protectedPaths) {
      try {
        const hash = await this.calculateFileHash(filePath);
        this.protectedHashes.set(filePath, hash);
      } catch (e) {
        console.warn(`[Watchdog] Could not hash protected file: ${filePath}`);
      }
    }
  }

  /**
   * Enable stealth mode
   */
  enableStealthMode() {
    if (this.platform === 'win32') {
      // Windows: Hide from task manager (limited without driver)
      try {
        // Set process priority to below normal to reduce visibility
        process.priority = -1;
      } catch (e) {
        // Ignore
      }
    }

    // Rename process title
    try {
      process.title = 'system-monitor-svc';
    } catch (e) {
      // Ignore
    }
  }

  /**
   * Set up anti-tamper detection
   */
  setupAntiTamper() {
    // Clean up any previous anti-tamper resources to avoid accumulation
    if (this._antiTamperInterval) { clearInterval(this._antiTamperInterval); this._antiTamperInterval = null; }
    if (this._fileWatchers) {
      for (const w of this._fileWatchers) { try { w.close(); } catch (e) {} }
    }
    this._fileWatchers = [];

    // Monitor for debugger attachment
    if (this.config.selfProtectionEnabled) {
      this._antiTamperInterval = setInterval(() => {
        // Check for common debuggers
        try {
          if (process._debugProcess || process._debuggee) {
            this.emit('tamperDetected', [{
              type: 'debugger_attached',
              timestamp: Date.now()
            }]);
          }
        } catch (e) {
          // Ignore
        }
      }, 10000);
    }

    // File watcher for protected paths (if fs.watch is available)
    for (const filePath of this.protectedPaths) {
      try {
        const watcher = fs.watch(filePath, (eventType) => {
          if (eventType === 'change' || eventType === 'rename') {
            console.log(`[Watchdog] Protected file changed: ${filePath}`);
            this.checkForTampering();
          }
        });
        this._fileWatchers.push(watcher);
      } catch (e) {
        // File might not exist
      }
    }
  }

  /**
   * Send heartbeat
   */
  sendHeartbeat() {
    this.state.lastHeartbeat = Date.now();
    
    this.emit('heartbeat', {
      agentHealthy: this.state.agentHealthy,
      agentPid: this.agentPid,
      restartCount: this.state.restartCount,
      tamperDetections: this.state.tamperDetections.length,
      uptime: process.uptime()
    });
  }

  /**
   * Get watchdog status
   */
  getStatus() {
    return {
      running: this.isRunning,
      agentPid: this.agentPid,
      agentHealthy: this.state.agentHealthy,
      restartCount: this.state.restartCount,
      lastRestartTime: this.state.lastRestartTime,
      cooldownUntil: this.state.cooldownUntil,
      inCooldown: this.state.cooldownUntil ? Date.now() < this.state.cooldownUntil : false,
      tamperDetections: this.state.tamperDetections.length,
      lastHeartbeat: this.state.lastHeartbeat,
      uptime: process.uptime(),
      config: this.config
    };
  }

  /**
   * Force restart agent
   */
  async forceRestart() {
    console.log('[Watchdog] Force restarting agent...');
    
    if (this.agentProcess) {
      try {
        this.agentProcess.kill('SIGKILL');
      } catch (e) {
        // Ignore
      }
      this.agentProcess = null;
    }

    // Reset state
    this.state.restartCount = 0;
    this.state.cooldownUntil = null;

    await this.startAgent();
  }

  /**
   * Update configuration
   */
  updateConfig(newConfig) {
    this.config = { ...this.config, ...newConfig };
    this.emit('configUpdated', this.config);
  }
}

module.exports = new SelfHealingWatchdog();
