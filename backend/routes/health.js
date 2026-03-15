const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const os = require('os');
const logger = require('../utils/logger');
const redisPubSub = require('../utils/redisPubSub');
const connectionManager = require('../utils/connectionManager');
const frameOptimizer = require('../utils/frameOptimizer');
const { requireAuth, requireAdmin } = require('../middleware/auth');

/**
 * Get all non-internal IPv4 addresses of this server.
 * Used by agents for cross-subnet discovery.
 */
function _getServerIps() {
  try {
    const interfaces = os.networkInterfaces();
    const ips = [];
    for (const addrs of Object.values(interfaces)) {
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal) {
          ips.push(addr.address);
        }
      }
    }
    return ips;
  } catch (_) { return []; }
}

/**
 * @route GET /health
 * @desc Basic health check - always returns 200 OK
 * @access Public
 */
router.get('/health', (req, res) => {
  const serverIps = _getServerIps();

  // Report which optional services are configured so admin dashboard can warn
  const configStatus = {
    email: !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASSWORD && process.env.SMTP_HOST !== 'localhost'),
    redis: !!(process.env.REDIS_URL),
    sentry: !!(process.env.SENTRY_DSN),
    stripe: !!(process.env.STRIPE_SECRET_KEY),
    s3: !!(process.env.AWS_BUCKET_NAME || process.env.S3_BUCKET_NAME),
  };

  // Live service statuses
  const mongoState = mongoose.connection.readyState;
  const mongoConnected = mongoState === 1;
  let redisStatus = 'not_configured';
  if (process.env.REDIS_URL) {
    try { redisStatus = redisPubSub.isReady?.() || redisPubSub.isConnected?.() ? 'connected' : 'disconnected'; } catch (_) { redisStatus = 'disconnected'; }
  }

  const mem = process.memoryUsage();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();

  res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    service: 'lockstep-api',
    serverIps: serverIps,
    configStatus,
    services: {
      mongodb: { status: mongoConnected ? 'connected' : 'disconnected' },
      redis: { status: redisStatus },
      sfu: { status: process.env.SFU_PORT || process.env.MEDIASOUP_LISTEN_PORT ? 'configured' : 'not_configured', port: parseInt(process.env.SFU_PORT || '4002', 10) },
      email: { status: configStatus.email ? 'configured' : 'not_configured' },
    },
    system: {
      diskFreeGB: null, // Platform-specific; admin-master-app monitors disk via its own healthMonitor
      memoryUsedPercent: Math.round(((totalMem - freeMem) / totalMem) * 100),
      cpuLoadAvg: os.loadavg()[0],
      heapUsedMB: Math.round(mem.heapUsed / 1024 / 1024),
    },
  });
});

/**
 * @route GET /health/ready
 * @desc Readiness probe — returns 200 only when all critical services are connected
 * @access Public
 */
router.get('/health/ready', (req, res) => {
  const mongoState = mongoose.connection.readyState;
  const mongoHealthy = mongoState === 1;
  let redisHealthy = false;
  try { redisHealthy = !!(redisPubSub.isReady?.() || redisPubSub.isConnected?.()); } catch (_) {}

  const mem = os.totalmem();
  const free = os.freemem();
  const checks = {
    mongodb: mongoHealthy ? 'healthy' : 'unhealthy',
    redis: redisHealthy ? 'healthy' : 'unavailable',
    memory: {
      used: Math.round((mem - free) / 1024 / 1024),
      total: Math.round(mem / 1024 / 1024),
      percentage: Math.round(((mem - free) / mem) * 100),
    },
  };

  const ready = mongoHealthy;
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'not_ready',
    service: 'lockstep-api',
    uptime: process.uptime(),
    checks,
  });
});

/**
 * @route GET /health/live
 * @desc Liveness probe — returns 200 if the process is alive
 * @access Public
 */
router.get('/health/live', (req, res) => {
  res.status(200).json({
    status: 'alive',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

/**
 * @route GET /health/broadcast-stats
 * @desc Broadcast WebSocket statistics for scalability monitoring
 * @access Admin only (authenticated)
 */
router.get('/health/broadcast-stats', requireAuth, requireAdmin, (req, res) => {
  try {
    const connectionMetrics = connectionManager.getMetrics();
    const optimizerMetrics = frameOptimizer.getMetrics();
    
    // Get broadcast server stats if available
    let broadcastStats = null;
    if (global.broadcastWebSocketServer && global.broadcastWebSocketServer.getBroadcastStats) {
      broadcastStats = global.broadcastWebSocketServer.getBroadcastStats();
    }

    res.json({
      timestamp: new Date().toISOString(),
      status: 'ok',
      
      // Connection Manager Stats
      connections: {
        total: connectionMetrics.totalConnections,
        peak: connectionMetrics.peakConnections,
        activeRooms: connectionMetrics.activeRooms,
        connectionAttempts: connectionMetrics.connectionAttempts,
        connectionRejections: connectionMetrics.connectionRejections,
        droppedFrames: connectionMetrics.droppedFrames,
        slowClients: connectionMetrics.slowClients,
        messagesRelayed: connectionMetrics.messagesRelayed,
        bytesRelayed: connectionMetrics.bytesRelayed,
        bytesMB: Math.round(connectionMetrics.bytesRelayed / 1024 / 1024 * 100) / 100,
        byRoom: connectionMetrics.connectionsByRoom
      },
      
      // Frame Optimizer Stats
      optimizer: {
        framesProcessed: optimizerMetrics.framesProcessed,
        framesSkipped: optimizerMetrics.framesSkipped,
        skipRatio: optimizerMetrics.framesProcessed > 0 
          ? Math.round(optimizerMetrics.framesSkipped / (optimizerMetrics.framesProcessed + optimizerMetrics.framesSkipped) * 100) 
          : 0,
        compressionEnabled: optimizerMetrics.compressionEnabled,
        compressionRatio: Math.round(optimizerMetrics.compressionRatio * 100),
        avgProcessingTimeMs: Math.round(optimizerMetrics.avgProcessingTime * 100) / 100,
        bytesOriginal: optimizerMetrics.bytesOriginal,
        bytesCompressed: optimizerMetrics.bytesCompressed,
        bytesSavedMB: Math.round((optimizerMetrics.bytesOriginal - optimizerMetrics.bytesCompressed) / 1024 / 1024 * 100) / 100,
        rooms: optimizerMetrics.rooms
      },
      
      // Full broadcast stats if available
      broadcasts: broadcastStats,
      
      // System resources
      system: {
        uptime: process.uptime(),
        memory: {
          heapUsedMB: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
          heapTotalMB: Math.round(process.memoryUsage().heapTotal / 1024 / 1024),
          rssMB: Math.round(process.memoryUsage().rss / 1024 / 1024)
        }
      },
      
      // Scalability recommendations
      recommendations: generateScalabilityRecommendations(connectionMetrics, optimizerMetrics)
    });
  } catch (error) {
    logger.error({ error }, 'Error getting broadcast stats');
    res.status(500).json({
      status: 'error',
      message: error.message
    });
  }
});

/**
 * Generate scalability recommendations based on current metrics
 */
function generateScalabilityRecommendations(connectionMetrics, optimizerMetrics) {
  const recommendations = [];
  
  // Check if approaching connection limits
  if (connectionMetrics.totalConnections > 150) {
    recommendations.push({
      type: 'warning',
      message: 'High connection count. Consider enabling Redis for horizontal scaling.',
      metric: 'connections',
      value: connectionMetrics.totalConnections
    });
  }
  
  // Check for slow clients
  if (connectionMetrics.slowClients > connectionMetrics.totalConnections * 0.1) {
    recommendations.push({
      type: 'warning',
      message: 'Many slow clients detected. Consider reducing frame quality or rate.',
      metric: 'slowClients',
      value: connectionMetrics.slowClients
    });
  }
  
  // Check frame skip ratio
  const skipRatio = optimizerMetrics.framesProcessed > 0 
    ? optimizerMetrics.framesSkipped / (optimizerMetrics.framesProcessed + optimizerMetrics.framesSkipped) 
    : 0;
  if (skipRatio > 0.2) {
    recommendations.push({
      type: 'info',
      message: 'High frame skip ratio. Adaptive quality is working to reduce load.',
      metric: 'skipRatio',
      value: Math.round(skipRatio * 100) + '%'
    });
  }
  
  // Check memory usage
  const memUsed = process.memoryUsage().heapUsed / 1024 / 1024;
  if (memUsed > 500) {
    recommendations.push({
      type: 'warning',
      message: 'High memory usage. Consider increasing heap size or adding more instances.',
      metric: 'memoryMB',
      value: Math.round(memUsed)
    });
  }
  
  // Check dropped frames
  if (connectionMetrics.droppedFrames > 1000) {
    recommendations.push({
      type: 'info',
      message: 'Frames being dropped to maintain performance. This is expected under load.',
      metric: 'droppedFrames',
      value: connectionMetrics.droppedFrames
    });
  }
  
  if (recommendations.length === 0) {
    recommendations.push({
      type: 'ok',
      message: 'System is running within normal parameters.'
    });
  }
  
  return recommendations;
}

module.exports = router;
