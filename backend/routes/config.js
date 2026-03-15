/**
 * Configuration Routes
 * Provides runtime configuration for agents and clients
 */

const express = require('express');
const router = express.Router();
const os = require('os');
const Settings = require('../models/Settings');
const Lab = require('../models/Lab');
const config = require('../config');
const { deviceAuth, optionalAuth } = require('../middleware/auth');
const logger = require('../utils/logger');

// Middleware to check database connection (optional - fails gracefully)
function checkDbConnection(res) {
  const mongoose = require('mongoose');
  if (mongoose.connection.readyState !== 1) {
    return false;
  }
  return true;
}

/**
 * GET /api/config/lab
 * Returns lab configuration for agents
 * Requires device token (x-device-token header) or admin JWT auth
 */
router.get('/lab', async (req, res, next) => {
  // Try device auth first, then optional JWT auth
  deviceAuth(req, res, (err) => {
    if (!err) return next(); // device auth succeeded
    // Fallback to optional JWT auth
    optionalAuth(req, res, (err2) => {
      if (err2) return res.status(401).json({ success: false, error: 'Authentication required (device token or admin JWT)' });
      if (!req.user) return res.status(401).json({ success: false, error: 'Authentication required (device token or admin JWT)' });
      return next();
    });
  });
}, async (req, res) => {
  try {
    // Build configuration from environment and database
    const labConfig = {
      // Server URLs
      backendUrl: config.URLS?.BACKEND_URL || process.env.BACKEND_URL || `http://localhost:${config.server.port}`,
      frontendUrl: config.URLS?.FRONTEND_URL || process.env.FRONTEND_URL || 'http://localhost:5173',
      sfuUrl: config.URLS?.SFU_URL || process.env.SFU_URL || null,
      wsUrl: config.websocket?.wsUrl || `ws://localhost:${config.server.port}/ws`,
      
      // Admin IP for network discovery
      adminIp: process.env.ADMIN_IP || null,
      
      // Lab information
      labName: process.env.LAB_NAME || 'Default Lab',
      organization: process.env.ORGANIZATION_NAME || null,
      
      // Feature flags
      features: {
        broadcast: true,
        screenViewing: true,
        examMode: true,
        mcqTests: true,
        fileTransfer: config.features?.FILE_TRANSFER_ENABLED !== false,
        remoteControl: config.features?.REMOTE_CONTROL_ENABLED !== false,
      },
      
      // Timing configurations
      heartbeatInterval: parseInt(process.env.AGENT_HEARTBEAT_INTERVAL || '10000', 10),
      reconnectDelay: parseInt(process.env.AGENT_RECONNECT_DELAY || '5000', 10),
      commandPollInterval: parseInt(process.env.AGENT_COMMAND_POLL_INTERVAL || '5000', 10),
      
      // Security settings (non-sensitive)
      requireEnrollmentToken: process.env.REQUIRE_ENROLLMENT_TOKEN === 'true',
      requireAdminEnroll: process.env.REQUIRE_ADMIN_ENROLL === 'true',
      
      // Version info
      apiVersion: '1.0.0',
      serverTime: new Date().toISOString()
    };

    // CROSS-SUBNET: include ALL server IPs so agents on different subnets
    // can discover an alternative reachable address
    const port = config.server.port || 4000;
    const serverIps = [];
    const alternateBackendUrls = [];
    const alternateWsUrls = [];
    try {
      const interfaces = os.networkInterfaces();
      for (const [, addrs] of Object.entries(interfaces)) {
        for (const addr of addrs) {
          if (addr.family === 'IPv4' && !addr.internal) {
            serverIps.push(addr.address);
            alternateBackendUrls.push(`http://${addr.address}:${port}`);
            alternateWsUrls.push(`ws://${addr.address}:${port}/ws`);
          }
        }
      }
    } catch (_e) { /* ignore */ }
    labConfig.serverIps = serverIps;
    labConfig.alternateBackendUrls = alternateBackendUrls;
    labConfig.alternateWsUrls = alternateWsUrls;
    
    // Try to get additional settings from database if available
    if (checkDbConnection(res)) {
      try {
        const settings = await Settings.getSettings();
        if (settings) {
          labConfig.screenshotQuality = settings.screenshotQuality || 60;
          labConfig.screenshotInterval = settings.screenshotInterval || 30000;
          labConfig.thumbnailSize = settings.thumbnailSize || 320;
        }
      } catch (e) {
        // Database settings unavailable, use defaults
        labConfig.screenshotQuality = 60;
        labConfig.screenshotInterval = 30000;
        labConfig.thumbnailSize = 320;
      }
      
      // Try to get available labs
      try {
        const labs = await Lab.find().select('name description').lean();
        labConfig.availableLabs = labs.map(l => l.name);
      } catch (e) {
        labConfig.availableLabs = [];
      }
    }
    
    res.json({
      success: true,
      config: labConfig
    });
  } catch (error) {
    logger.error('Get lab config error:', error);
    res.status(500).json({ 
      success: false,
      error: 'Failed to get lab configuration',
      config: {
        // Return minimal fallback config even on error
        backendUrl: `http://localhost:${config.server.port}`,
        heartbeatInterval: 10000,
        apiVersion: '1.0.0',
        serverTime: new Date().toISOString()
      }
    });
  }
});

/**
 * GET /api/config/agent
 * Returns agent-specific configuration
 * Requires device token (x-device-token header) or admin JWT auth
 */
router.get('/agent', async (req, res, next) => {
  // Try device auth first, then optional JWT auth
  deviceAuth(req, res, (err) => {
    if (!err) return next(); // device auth succeeded
    // Fallback to optional JWT auth
    optionalAuth(req, res, (err2) => {
      if (err2) return res.status(401).json({ success: false, error: 'Authentication required (device token or admin JWT)' });
      if (!req.user) return res.status(401).json({ success: false, error: 'Authentication required (device token or admin JWT)' });
      return next();
    });
  });
}, async (req, res) => {
  try {
    const agentConfig = {
      // Connection settings
      heartbeatInterval: parseInt(process.env.AGENT_HEARTBEAT_INTERVAL || '10000', 10),
      commandPollInterval: parseInt(process.env.AGENT_COMMAND_POLL_INTERVAL || '5000', 10),
      reconnectDelay: parseInt(process.env.AGENT_RECONNECT_DELAY || '5000', 10),
      maxReconnectAttempts: parseInt(process.env.AGENT_MAX_RECONNECT || '10', 10),
      
      // Screenshot settings
      screenshotQuality: 60,
      screenshotMaxWidth: 1920,
      thumbnailSize: 320,
      
      // Security settings
      enableTamperDetection: process.env.ENABLE_TAMPER_DETECTION !== 'false',
      verifyCommandSignatures: process.env.VERIFY_COMMAND_SIGNATURES === 'true',
      
      // Feature toggles
      enableBroadcast: true,
      enableScreenCapture: true,
      enableRemoteControl: config.features?.REMOTE_CONTROL_ENABLED !== false,
        // Packet capture policy: whether agents should include raw domains when sending network events
        packetCaptureAllowed: process.env.ALLOW_PACKET_CAPTURE === 'true' || (config.AGENT && config.AGENT.ALLOW_PACKET_CAPTURE === true),
        packetCaptureSendRawDomains: process.env.PACKET_CAPTURE_SEND_RAW_DOMAINS === 'true' || (config.AGENT && config.AGENT.SEND_RAW_DOMAINS === true),
      
      // URLs
      wsUrl: config.websocket?.wsUrl || `ws://localhost:${config.server.port}/ws`,
      sfuUrl: config.URLS?.SFU_URL || process.env.SFU_URL || null,
      
      // Version
      minAgentVersion: process.env.MIN_AGENT_VERSION || '1.0.0',
      serverVersion: process.env.npm_package_version || '1.0.0'
    };
    
    // Fetch settings from database if available
    if (checkDbConnection(res)) {
      try {
        const settings = await Settings.getSettings();
        if (settings) {
          agentConfig.screenshotQuality = settings.screenshotQuality || agentConfig.screenshotQuality;
          agentConfig.screenshotInterval = settings.screenshotInterval || 30000;
          agentConfig.thumbnailSize = settings.thumbnailSize || agentConfig.thumbnailSize;
        }
      } catch (e) {
        // Use defaults if DB unavailable
      }
    }
    
    res.json({
      success: true,
      config: agentConfig
    });
  } catch (error) {
    logger.error('Get agent config error:', error);
    res.status(500).json({ 
      success: false,
      error: 'Failed to get agent configuration'
    });
  }
});

/**
 * GET /api/config/public
 * Returns public configuration (no authentication required)
 * Safe to expose to unauthenticated clients
 */
router.get('/public', (req, res) => {
  res.json({
    success: true,
    config: {
      appName: 'LabMonitor',
      version: process.env.npm_package_version || '1.0.0',
      environment: process.env.NODE_ENV || 'development',
      serverTime: new Date().toISOString(),
      features: {
        mfa: true,
        broadcast: true,
        examMode: true
      }
    }
  });
});

module.exports = router;
