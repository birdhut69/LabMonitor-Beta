/**
 * Performance Monitoring Routes
 * 
 * Provides endpoints for monitoring system performance with 100+ devices
 * SECURITY: All routes require admin authentication
 */

const express = require('express');
const router = express.Router();
const os = require('os');
const { globalBatcher, statusBatcher, screenshotBatcher } = require('../utils/messageBatcher');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const logger = require('../utils/logger');

// SECURITY: Protect all performance routes — require admin authentication
router.use(requireAuth, requireAdmin);

// Get the WebSocket server instance if available
let wss = null;
const setWebSocketServer = (wsServer) => {
  wss = wsServer;
};

/**
 * GET /api/performance - Get comprehensive performance metrics
 */
router.get('/', async (req, res) => {
  try {
    const metrics = {
      timestamp: new Date().toISOString(),
      
      // System metrics
      system: {
        cpuUsage: os.loadavg()[0], // 1-minute load average
        totalMemory: Math.round(os.totalmem() / 1024 / 1024), // MB
        freeMemory: Math.round(os.freemem() / 1024 / 1024), // MB
        memoryUsagePercent: Math.round((1 - os.freemem() / os.totalmem()) * 100),
        uptime: Math.round(process.uptime()), // seconds
        nodeMemory: {
          heapUsed: Math.round(process.memoryUsage().heapUsed / 1024 / 1024), // MB
          heapTotal: Math.round(process.memoryUsage().heapTotal / 1024 / 1024), // MB
          external: Math.round(process.memoryUsage().external / 1024 / 1024), // MB
        }
      },
      
      // WebSocket metrics
      websocket: wss ? {
        totalConnections: wss.getTotalConnections ? wss.getTotalConnections() : 0,
        activeSessions: wss.activeSessions ? wss.activeSessions.size : 0,
        maxConnections: wss.MAX_TOTAL_CONNECTIONS || 500,
        maxConnectionsPerDevice: wss.MAX_CONNECTIONS_PER_DEVICE || 5,
        heartbeatInterval: wss.HEARTBEAT_INTERVAL || 30000,
      } : { message: 'WebSocket server not initialized' },
      
      // Message batching statistics
      batching: {
        global: globalBatcher.getStats(),
        status: statusBatcher.getStats(),
        screenshot: screenshotBatcher.getStats(),
      },
      
      // Performance recommendations
      recommendations: []
    };
    
    // Add recommendations based on metrics
    if (metrics.system.memoryUsagePercent > 80) {
      metrics.recommendations.push('Memory usage is high (>80%). Consider scaling or optimizing memory usage.');
    }
    
    if (metrics.system.cpuUsage > os.cpus().length * 0.8) {
      metrics.recommendations.push('CPU load is high. Consider adding more workers or optimizing CPU-intensive operations.');
    }
    
    if (metrics.websocket.totalConnections > metrics.websocket.maxConnections * 0.9) {
      metrics.recommendations.push('Approaching WebSocket connection limit. Consider increasing MAX_TOTAL_CONNECTIONS or scaling horizontally.');
    }
    
    const screenshotReduction = metrics.batching.screenshot.reductionPercentage;
    if (screenshotReduction < 30 && metrics.batching.screenshot.totalMessages > 100) {
      metrics.recommendations.push('Screenshot batching efficiency is low. Messages may be too spread out in time.');
    }
    
    res.json(metrics);
  } catch (error) {
    logger.error('Error getting performance metrics:', { error: error.message });
    res.status(500).json({ error: 'Failed to get performance metrics' });
  }
});

/**
 * GET /api/performance/connections - Get detailed WebSocket connection info
 */
router.get('/connections', async (req, res) => {
  try {
    if (!wss || !wss.activeSessions) {
      return res.json({ message: 'WebSocket server not available', connections: [] });
    }
    
    const connections = [];
    for (const [deviceId, session] of wss.activeSessions.entries()) {
      connections.push({
        deviceId,
        connectionCount: session.connections.size,
        lastUpdate: session.lastUpdate,
        frameCount: session.frameCount || 0,
        bytesTransferred: session.bytesTransferred || 0,
      });
    }
    
    // Sort by connection count descending
    connections.sort((a, b) => b.connectionCount - a.connectionCount);
    
    res.json({
      totalDevices: connections.length,
      totalConnections: connections.reduce((sum, c) => sum + c.connectionCount, 0),
      connections: req.query.limit 
        ? connections.slice(0, parseInt(req.query.limit)) 
        : connections
    });
  } catch (error) {
    logger.error('Error getting connection info:', { error: error.message });
    res.status(500).json({ error: 'Failed to get connection info' });
  }
});

/**
 * GET /api/performance/memory - Get detailed memory usage
 */
router.get('/memory', (req, res) => {
  const memoryUsage = process.memoryUsage();
  
  res.json({
    heap: {
      used: Math.round(memoryUsage.heapUsed / 1024 / 1024),
      total: Math.round(memoryUsage.heapTotal / 1024 / 1024),
      percentage: Math.round((memoryUsage.heapUsed / memoryUsage.heapTotal) * 100),
    },
    rss: Math.round(memoryUsage.rss / 1024 / 1024),
    external: Math.round(memoryUsage.external / 1024 / 1024),
    arrayBuffers: Math.round((memoryUsage.arrayBuffers || 0) / 1024 / 1024),
    system: {
      total: Math.round(os.totalmem() / 1024 / 1024),
      free: Math.round(os.freemem() / 1024 / 1024),
      used: Math.round((os.totalmem() - os.freemem()) / 1024 / 1024),
      percentage: Math.round((1 - os.freemem() / os.totalmem()) * 100),
    }
  });
});

/**
 * POST /api/performance/gc - Force garbage collection (if enabled)
 */
router.post('/gc', (req, res) => {
  if (global.gc) {
    const before = process.memoryUsage().heapUsed;
    global.gc();
    const after = process.memoryUsage().heapUsed;
    
    res.json({
      success: true,
      freedMB: Math.round((before - after) / 1024 / 1024),
      before: Math.round(before / 1024 / 1024),
      after: Math.round(after / 1024 / 1024),
    });
  } else {
    res.json({
      success: false,
      message: 'Garbage collection not exposed. Start Node with --expose-gc flag.',
    });
  }
});

/**
 * POST /api/performance/reset-batching-stats - Reset batching statistics
 */
router.post('/reset-batching-stats', (req, res) => {
  globalBatcher.resetStats();
  statusBatcher.resetStats();
  screenshotBatcher.resetStats();
  
  res.json({ success: true, message: 'Batching statistics reset' });
});

module.exports = router;
module.exports.setWebSocketServer = setWebSocketServer;
