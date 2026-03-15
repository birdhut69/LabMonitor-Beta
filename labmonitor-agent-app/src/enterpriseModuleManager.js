/**
 * Enterprise Module Integration
 * Wires up all enterprise modules and manages their lifecycle
 * This is the central integration point for all advanced agent features
 */

const { EventEmitter } = require('events');
const os = require('os');

class EnterpriseModuleManager extends EventEmitter {
  constructor() {
    super();
    this.modules = new Map();
    this.isInitialized = false;
    this.isRunning = false;
    this.ws = null; // WebSocket connection
    this.config = null;
  }

  /**
   * Initialize all enterprise modules
   */
  async initialize(options = {}) {
    const { config, websocket, logger = console } = options;
    
    this.config = config;
    this.ws = websocket;
    this.logger = logger;

    this.logger.info('[EnterpriseModules] Initializing enterprise modules...');

    try {
      // Load modules dynamically (with graceful fallback if not available)
      await this.loadModule('selfHealingWatchdog', './modules/selfHealingWatchdog');
      await this.loadModule('peripheralMonitor', './modules/peripheralMonitor');
      await this.loadModule('healthReporter', './modules/healthReporter');
      await this.loadModule('fileDistributionHandler', './modules/fileDistributionHandler');
      await this.loadModule('ptyTerminalHandler', './modules/ptyTerminalHandler');

      // Wire up event handlers
      this.setupEventHandlers();

      // Wire up WebSocket command handlers
      this.setupCommandHandlers();

      this.isInitialized = true;
      this.logger.info(`[EnterpriseModules] Initialized ${this.modules.size} modules`);
      this.emit('initialized', { moduleCount: this.modules.size });

    } catch (error) {
      this.logger.error('[EnterpriseModules] Initialization failed:', error);
      throw error;
    }
  }

  /**
   * Load a module with error handling
   */
  async loadModule(name, modulePath) {
    try {
      const module = require(modulePath);
      this.modules.set(name, module);
      this.logger.debug(`[EnterpriseModules] Loaded module: ${name}`);
      return module;
    } catch (error) {
      this.logger.warn(`[EnterpriseModules] Could not load ${name}: ${error.message}`);
      return null;
    }
  }

  /**
   * Start all enterprise modules
   */
  async start() {
    if (this.isRunning) {
      this.logger.warn('[EnterpriseModules] Already running');
      return;
    }

    this.logger.info('[EnterpriseModules] Starting all modules...');
    this.isRunning = true;

    // Start Peripheral Monitor
    const peripheralMonitor = this.modules.get('peripheralMonitor');
    if (peripheralMonitor) {
      peripheralMonitor.start({
        policy: this.config?.peripheralPolicy,
        scanIntervalMs: 5000
      });
    }

    // Start Health Reporter
    const healthReporter = this.modules.get('healthReporter');
    if (healthReporter) {
      healthReporter.start({
        intervalMs: this.config?.healthReportIntervalMs || 60000,
        thresholds: this.config?.healthThresholds
      });
    }

    // Initialize PTY Terminal Handler
    const ptyHandler = this.modules.get('ptyTerminalHandler');
    if (ptyHandler && ptyHandler.isAvailable()) {
      ptyHandler.setSecurityOptions({
        restrictedCommands: this.config?.restrictedTerminalCommands || [],
        maxSessions: this.config?.maxTerminalSessions || 5
      });
    }

    this.emit('started');
    this.logger.info('[EnterpriseModules] All modules started');
  }

  /**
   * Stop all enterprise modules
   */
  async stop() {
    this.logger.info('[EnterpriseModules] Stopping all modules...');
    this.isRunning = false;

    for (const [name, module] of this.modules) {
      try {
        if (typeof module.stop === 'function') {
          await module.stop();
          this.logger.debug(`[EnterpriseModules] Stopped: ${name}`);
        }
      } catch (error) {
        this.logger.error(`[EnterpriseModules] Error stopping ${name}:`, error);
      }
    }

    this.emit('stopped');
  }

  /**
   * Set up event handlers between modules
   */
  setupEventHandlers() {
    const peripheralMonitor = this.modules.get('peripheralMonitor');
    const healthReporter = this.modules.get('healthReporter');
    const fileHandler = this.modules.get('fileDistributionHandler');
    const ptyHandler = this.modules.get('ptyTerminalHandler');

    // Peripheral Monitor Events
    if (peripheralMonitor) {
      peripheralMonitor.on('deviceConnected', (device) => {
        this.sendToServer('peripheral:connected', device);
        this.emit('peripheralConnected', device);
      });

      peripheralMonitor.on('deviceDisconnected', (device) => {
        this.sendToServer('peripheral:disconnected', device);
        this.emit('peripheralDisconnected', device);
      });

      peripheralMonitor.on('policyViolation', (violation) => {
        this.sendToServer('peripheral:violation', violation);
        this.emit('policyViolation', violation);
        this.logger.warn('[EnterpriseModules] Peripheral policy violation:', violation);
      });

      peripheralMonitor.on('auditLog', (log) => {
        this.sendToServer('peripheral:audit', log);
      });
    }

    // Health Reporter Events
    if (healthReporter) {
      healthReporter.on('healthReport', (report) => {
        this.sendToServer('health:report', report);
        this.emit('healthReport', report);
      });

      healthReporter.on('healthAlert', (alert) => {
        this.sendToServer('health:alert', alert);
        this.emit('healthAlert', alert);
        this.logger.warn('[EnterpriseModules] Health alert:', alert);
      });

      healthReporter.on('riskDetected', (risk) => {
        this.sendToServer('health:risk', risk);
        this.emit('riskDetected', risk);
      });
    }

    // File Distribution Events
    if (fileHandler) {
      fileHandler.on('progress', (progress) => {
        this.sendToServer('file:progress', progress);
        this.emit('fileProgress', progress);
      });

      fileHandler.on('completed', (result) => {
        this.sendToServer('file:completed', result);
        this.emit('fileCompleted', result);
      });

      fileHandler.on('error', (error) => {
        this.sendToServer('file:error', { error: error.message });
        this.emit('fileError', error);
      });
    }

    // PTY Terminal Events
    if (ptyHandler) {
      ptyHandler.on('sessionCreated', (session) => {
        this.sendToServer('terminal:sessionCreated', { sessionId: session.sessionId });
        this.emit('terminalSessionCreated', session);
      });

      ptyHandler.on('sessionClosed', (session) => {
        this.sendToServer('terminal:sessionClosed', { sessionId: session.sessionId });
        this.emit('terminalSessionClosed', session);
      });

      ptyHandler.on('output', ({ sessionId, data }) => {
        this.sendToServer('terminal:output', { sessionId, data });
      });
    }
  }

  /**
   * Set up WebSocket command handlers
   */
  setupCommandHandlers() {
    // Command handler map
    this.commandHandlers = {
      // Peripheral commands
      'peripheral:scan': () => this.handlePeripheralScan(),
      'peripheral:updatePolicy': (data) => this.handlePeripheralPolicyUpdate(data),
      'peripheral:block': (data) => this.handlePeripheralBlock(data),

      // Health commands
      'health:requestReport': () => this.handleHealthRequest(),
      'health:updateThresholds': (data) => this.handleHealthThresholds(data),

      // File distribution commands
      'file:distribute': (data) => this.handleFileDistribute(data),
      'file:cancel': (data) => this.handleFileCancel(data),
      'file:status': (data) => this.handleFileStatus(data),

      // Terminal commands
      'terminal:create': (data) => this.handleTerminalCreate(data),
      'terminal:input': (data) => this.handleTerminalInput(data),
      'terminal:resize': (data) => this.handleTerminalResize(data),
      'terminal:close': (data) => this.handleTerminalClose(data),

      // Module management
      'modules:status': () => this.handleModuleStatus(),
      'modules:restart': (data) => this.handleModuleRestart(data)
    };
  }

  /**
   * Handle incoming command from server
   */
  async handleCommand(type, data) {
    const handler = this.commandHandlers[type];
    
    if (!handler) {
      this.logger.debug(`[EnterpriseModules] Unknown command: ${type}`);
      return { success: false, error: 'Unknown command' };
    }

    try {
      const result = await handler(data);
      return { success: true, result };
    } catch (error) {
      this.logger.error(`[EnterpriseModules] Command ${type} failed:`, error);
      return { success: false, error: error.message };
    }
  }

  // ============ Command Handlers ============

  async handlePeripheralScan() {
    const monitor = this.modules.get('peripheralMonitor');
    if (!monitor) throw new Error('Peripheral monitor not available');
    return await monitor.scanDevices();
  }

  async handlePeripheralPolicyUpdate(data) {
    const monitor = this.modules.get('peripheralMonitor');
    if (!monitor) throw new Error('Peripheral monitor not available');
    monitor.setPolicy(data.policy);
    return { updated: true };
  }

  async handlePeripheralBlock(data) {
    const monitor = this.modules.get('peripheralMonitor');
    if (!monitor) throw new Error('Peripheral monitor not available');
    return await monitor.blockDevice(data.deviceId);
  }

  async handleHealthRequest() {
    const reporter = this.modules.get('healthReporter');
    if (!reporter) throw new Error('Health reporter not available');
    return await reporter.collectHealthData();
  }

  async handleHealthThresholds(data) {
    const reporter = this.modules.get('healthReporter');
    if (!reporter) throw new Error('Health reporter not available');
    reporter.setThresholds(data.thresholds);
    return { updated: true };
  }

  async handleFileDistribute(data) {
    const handler = this.modules.get('fileDistributionHandler');
    if (!handler) throw new Error('File handler not available');
    return await handler.handleDistribution(data);
  }

  async handleFileCancel(data) {
    const handler = this.modules.get('fileDistributionHandler');
    if (!handler) throw new Error('File handler not available');
    return await handler.cancelDistribution(data.distributionId);
  }

  async handleFileStatus(data) {
    const handler = this.modules.get('fileDistributionHandler');
    if (!handler) throw new Error('File handler not available');
    return handler.getStatus(data.distributionId);
  }

  async handleTerminalCreate(data) {
    const handler = this.modules.get('ptyTerminalHandler');
    if (!handler || !handler.isAvailable()) {
      throw new Error('Terminal not available');
    }
    
    const session = handler.createSession({
      cols: data.cols || 80,
      rows: data.rows || 24,
      shell: data.shell,
      cwd: data.cwd
    });

    return { sessionId: session.sessionId };
  }

  async handleTerminalInput(data) {
    const handler = this.modules.get('ptyTerminalHandler');
    if (!handler) throw new Error('Terminal not available');
    return handler.writeToSession(data.sessionId, data.data);
  }

  async handleTerminalResize(data) {
    const handler = this.modules.get('ptyTerminalHandler');
    if (!handler) throw new Error('Terminal not available');
    return handler.resizeSession(data.sessionId, data.cols, data.rows);
  }

  async handleTerminalClose(data) {
    const handler = this.modules.get('ptyTerminalHandler');
    if (!handler) throw new Error('Terminal not available');
    return handler.closeSession(data.sessionId);
  }

  async handleModuleStatus() {
    const status = {};
    for (const [name, module] of this.modules) {
      status[name] = {
        loaded: true,
        running: typeof module.isRunning !== 'undefined' ? module.isRunning : true,
        stats: typeof module.getStats === 'function' ? module.getStats() : null
      };
    }
    return status;
  }

  async handleModuleRestart(data) {
    const moduleName = data.module;
    const module = this.modules.get(moduleName);
    
    if (!module) throw new Error(`Module not found: ${moduleName}`);
    
    if (typeof module.stop === 'function') {
      await module.stop();
    }
    if (typeof module.start === 'function') {
      await module.start();
    }
    
    return { restarted: moduleName };
  }

  // ============ Helper Methods ============

  /**
   * Send data to server via WebSocket
   */
  sendToServer(type, data) {
    if (!this.ws || this.ws.readyState !== 1) { // 1 = OPEN
      return false;
    }

    try {
      this.ws.send(JSON.stringify({
        type,
        data,
        timestamp: Date.now(),
        deviceId: this.config?.deviceId
      }));
      return true;
    } catch (error) {
      this.logger.error('[EnterpriseModules] Failed to send:', error);
      return false;
    }
  }

  /**
   * Update WebSocket reference
   */
  setWebSocket(ws) {
    this.ws = ws;
  }

  /**
   * Update configuration
   */
  updateConfig(newConfig) {
    this.config = { ...this.config, ...newConfig };
    
    // Propagate config updates to modules
    const peripheralMonitor = this.modules.get('peripheralMonitor');
    if (peripheralMonitor && newConfig.peripheralPolicy) {
      peripheralMonitor.setPolicy(newConfig.peripheralPolicy);
    }

    const healthReporter = this.modules.get('healthReporter');
    if (healthReporter && newConfig.healthThresholds) {
      healthReporter.setThresholds(newConfig.healthThresholds);
    }

    this.emit('configUpdated', this.config);
  }

  /**
   * Get module by name
   */
  getModule(name) {
    return this.modules.get(name);
  }

  /**
   * Get status of all modules
   */
  getStatus() {
    return {
      isInitialized: this.isInitialized,
      isRunning: this.isRunning,
      moduleCount: this.modules.size,
      modules: Array.from(this.modules.keys()),
      wsConnected: this.ws && this.ws.readyState === 1
    };
  }
}

// Singleton export
const manager = new EnterpriseModuleManager();
module.exports = manager;

// Example integration with main.js:
/*
const enterpriseModules = require('./enterpriseModuleManager');

// In main.js initialization:
await enterpriseModules.initialize({
  config: agentConfig,
  websocket: wsConnection,
  logger: logger
});

await enterpriseModules.start();

// Handle commands from server:
ws.on('message', async (message) => {
  const { type, data } = JSON.parse(message);
  
  if (type.startsWith('peripheral:') || 
      type.startsWith('health:') || 
      type.startsWith('file:') || 
      type.startsWith('terminal:') ||
      type.startsWith('modules:')) {
    const result = await enterpriseModules.handleCommand(type, data);
    ws.send(JSON.stringify({ type: `${type}:response`, result }));
  }
});

// Update WebSocket on reconnect:
ws.on('open', () => {
  enterpriseModules.setWebSocket(ws);
});

// Cleanup on exit:
process.on('SIGTERM', async () => {
  await enterpriseModules.stop();
  process.exit(0);
});
*/
