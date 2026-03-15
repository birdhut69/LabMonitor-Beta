/**
 * Configuration Loader Module
 *
 * Loads and merges configuration from multiple sources:
 *   1. Built-in defaults
 *   2. labmonitor.config.js (repo-level developer config)
 *   3. System-level config (/etc/labmonitor/config.json or ProgramData)
 *
 * Also provides the runtime CONFIG object with tunable agent parameters.
 *
 * Usage:
 *   const { loadConfig, buildRuntimeConfig } = require('./modules/configLoader');
 *   const config = loadConfig(__dirname);
 *   const CONFIG = buildRuntimeConfig(store, config);
 */

'use strict';

const path = require('path');
const fs = require('fs');

const DEFAULTS = {
  URLS: {
    BACKEND_URL: 'http://localhost:4000',
    SFU_URL: 'http://localhost:4002',
  },
  AGENT: {
    REPORT_INTERVAL: 30000,
    COMMAND_POLL_INTERVAL: 5000,
    RETRY_ATTEMPTS: 3,
    RETRY_DELAY: 2000,
    LOG_LEVEL: 'INFO',
  },
};

/**
 * Deep merge two objects. Source values overwrite target values.
 * Arrays are replaced (not concatenated). Only plain objects are recursed into.
 */
function deepMerge(target, source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return source;
  const result = { ...target };
  for (const key of Object.keys(source)) {
    if (
      source[key] &&
      typeof source[key] === 'object' &&
      !Array.isArray(source[key]) &&
      result[key] &&
      typeof result[key] === 'object' &&
      !Array.isArray(result[key])
    ) {
      result[key] = deepMerge(result[key], source[key]);
    } else {
      result[key] = source[key];
    }
  }
  return result;
}

/**
 * Load configuration by merging defaults, repo config, and system config.
 * @param {string} baseDir - __dirname from main.js (used to locate labmonitor.config.js)
 * @returns {Object} Merged config object
 */
function loadConfig(baseDir) {
  let fileConfig = {};
  let systemConfig = {};

  // Load developer-supplied repo-level config
  const configPath = path.join(baseDir, '..', 'labmonitor.config.js');
  try {
    if (fs.existsSync(configPath)) {
      fileConfig = require(configPath);
      console.log(
        '✅ Loaded centralized config:',
        fileConfig && fileConfig.URLS && fileConfig.URLS.BACKEND_URL,
      );
    }
  } catch (e) {
    console.warn('⚠️ Failed to parse labmonitor.config.js:', e && e.message);
  }

  // Load system installer-provided config
  try {
    if (process.platform === 'win32') {
      const sysPath = path.join(
        process.env.ProgramData || 'C:\\ProgramData',
        'LabMonitor',
        'config.json',
      );
      if (fs.existsSync(sysPath))
        systemConfig = JSON.parse(fs.readFileSync(sysPath, 'utf8'));
    } else {
      const sysPath = '/etc/labmonitor/config.json';
      if (fs.existsSync(sysPath))
        systemConfig = JSON.parse(fs.readFileSync(sysPath, 'utf8'));
    }
  } catch (e) {
    console.warn('⚠️ Failed to read system config:', e && e.message);
  }

  // Deep merge: defaults <- fileConfig <- systemConfig
  // This preserves nested objects like URLS and AGENT instead of replacing them
  const merged = deepMerge(deepMerge(DEFAULTS, fileConfig || {}), systemConfig || {});

  // Expose convenient env fallbacks
  if (systemConfig.ADMIN_IP && !process.env.ADMIN_IP)
    process.env.ADMIN_IP = systemConfig.ADMIN_IP;
  if (systemConfig.LAB_NAME && !process.env.LAB_NAME)
    process.env.LAB_NAME = systemConfig.LAB_NAME;

  return merged;
}

/**
 * Build the runtime CONFIG object from store and loaded config.
 * This matches the CONFIG shape expected by handleCommand() and initializeApp().
 * @param {Object} store - electron-store instance
 * @param {Object} config - Merged config from loadConfig()
 * @returns {Object} Runtime CONFIG
 */
function buildRuntimeConfig(store, config) {
  return {
    // Use stored backendUrl or config
    backendUrl:
      store.get('backendUrl') ||
      (config && config.URLS && config.URLS.BACKEND_URL) ||
      'http://localhost:4000',
    sfuUrl:
      store.get('sfuUrl') ||
      (config && config.URLS && config.URLS.SFU_URL) ||
      'http://localhost:4002',
    reportInterval:
      (config && config.AGENT && config.AGENT.REPORT_INTERVAL) || 30000,
    commandPollInterval:
      (config && config.AGENT && config.AGENT.COMMAND_POLL_INTERVAL) || 5000,
    retryAttempts:
      (config && config.AGENT && config.AGENT.RETRY_ATTEMPTS) || 3,
    retryDelay: (config && config.AGENT && config.AGENT.RETRY_DELAY) || 2000,
    autoUpdate:
      store.get('autoUpdate') !== undefined ? store.get('autoUpdate') : true,
    requestTimeout: parseInt(
      process.env.AGENT_REQUEST_TIMEOUT || '15000',
      10,
    ),
  };
}

module.exports = {
  loadConfig,
  buildRuntimeConfig,
  DEFAULTS,
};
