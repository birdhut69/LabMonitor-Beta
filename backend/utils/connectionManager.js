/**
 * Connection Manager for WebSocket Scalability
 * Handles connection pooling, limits, and health monitoring for 150+ devices
 * Cross-platform compatible (Windows, macOS, Linux)
 */

const EventEmitter = require('events');
const os = require('os');

// Cross-platform safe logging
const isWindows = os.platform() === 'win32';
const safeLog = {
  info: (msg, ...args) => {
    const safeMsg = isWindows ? String(msg).replace(/[\u{1F300}-\u{1F9FF}]/gu, '[*]') : msg;
    console.log(safeMsg, ...args);
  },
  warn: (msg, ...args) => {
    const safeMsg = isWindows ? String(msg).replace(/[\u{1F300}-\u{1F9FF}]/gu, '[!]') : msg;
    console.warn(safeMsg, ...args);
  },
  error: (msg, ...args) => {
    const safeMsg = isWindows ? String(msg).replace(/[\u{1F300}-\u{1F9FF}]/gu, '[X]') : msg;
    console.error(safeMsg, ...args);
  }
};

class ConnectionManager extends EventEmitter {
  constructor(options = {}) {
    super();
    
    // Configuration with sensible defaults for 150+ devices
    this.config = {
      maxConnectionsPerRoom: options.maxConnectionsPerRoom || 200,
      maxTotalConnections: options.maxTotalConnections || 1000,
      connectionTimeout: options.connectionTimeout || 30000, // 30s
      heartbeatInterval: options.heartbeatInterval || 10000, // 10s
      staleConnectionTimeout: options.staleConnectionTimeout || 300000, // 5 min (was 60s — too aggressive for active broadcasts)
      bufferHighWaterMark: options.bufferHighWaterMark || 1024 * 1024, // 1MB
      bufferCriticalMark: options.bufferCriticalMark || 5 * 1024 * 1024, // 5MB
    };

    // Connection storage
    this.connections = new Map(); // connectionId -> ConnectionInfo
    this.rooms = new Map(); // roomId -> Set<connectionId>
    this.deviceConnections = new Map(); // deviceId -> connectionId (prevent duplicates)

    // Metrics
    this.metrics = {
      totalConnections: 0,
      activeRooms: 0,
      peakConnections: 0,
      droppedFrames: 0,
      slowClients: 0,
      connectionAttempts: 0,
      connectionRejections: 0,
      messagesRelayed: 0,
      bytesRelayed: 0,
      lastUpdated: Date.now()
    };

    // Start health check interval
    this.healthCheckInterval = setInterval(() => {
      this.performHealthCheck();
    }, this.config.heartbeatInterval);

    // Prevent interval from keeping process alive on shutdown
    if (this.healthCheckInterval.unref) {
      this.healthCheckInterval.unref();
    }

    safeLog.info('✅ ConnectionManager initialized', this.config);
  }

  /**
   * Check if a new connection can be added to a room
   */
  canJoinRoom(roomId) {
    const room = this.rooms.get(roomId);
    const roomSize = room ? room.size : 0;
    const totalConnections = this.connections.size;

    if (roomSize >= this.config.maxConnectionsPerRoom) {
      safeLog.warn(`⚠️ Room ${roomId} is full (${roomSize}/${this.config.maxConnectionsPerRoom})`);
      return { allowed: false, reason: 'room_full', roomSize };
    }

    if (totalConnections >= this.config.maxTotalConnections) {
      safeLog.warn(`⚠️ Server at capacity (${totalConnections}/${this.config.maxTotalConnections})`);
      return { allowed: false, reason: 'server_full', totalConnections };
    }

    return { allowed: true, roomSize, totalConnections };
  }

  /**
   * Add a new connection
   */
  addConnection(connectionId, ws, options = {}) {
    const { roomId, deviceId, type } = options;

    // Check capacity
    const canJoin = this.canJoinRoom(roomId);
    if (!canJoin.allowed) {
      this.metrics.connectionRejections++;
      return { success: false, ...canJoin };
    }

    // Check for duplicate device connection (same device reconnecting)
    if (deviceId && this.deviceConnections.has(deviceId)) {
      const existingConnId = this.deviceConnections.get(deviceId);
      if (this.connections.has(existingConnId)) {
        safeLog.info(`🔄 Replacing existing connection for device ${deviceId}`);
        this.removeConnection(existingConnId);
      }
    }

    // Create connection info
    const connectionInfo = {
      id: connectionId,
      ws,
      roomId,
      deviceId,
      type: type || 'unknown',
      connectedAt: Date.now(),
      lastActivity: Date.now(),
      messagesReceived: 0,
      messagesSent: 0,
      bytesSent: 0,
      droppedFrames: 0,
      isHealthy: true
    };

    // Store connection
    this.connections.set(connectionId, connectionInfo);
    this.metrics.connectionAttempts++;
    this.metrics.totalConnections = this.connections.size;

    // Track by device
    if (deviceId) {
      this.deviceConnections.set(deviceId, connectionId);
    }

    // Add to room
    if (roomId) {
      if (!this.rooms.has(roomId)) {
        this.rooms.set(roomId, new Set());
      }
      this.rooms.get(roomId).add(connectionId);
      this.metrics.activeRooms = this.rooms.size;
    }

    // Update peak
    if (this.connections.size > this.metrics.peakConnections) {
      this.metrics.peakConnections = this.connections.size;
    }

    // Emit event
    this.emit('connection:added', { connectionId, roomId, deviceId, type });

    return { success: true, connectionId, roomSize: this.rooms.get(roomId)?.size || 0 };
  }

  /**
   * Remove a connection
   */
  removeConnection(connectionId) {
    const connection = this.connections.get(connectionId);
    if (!connection) return false;

    const { roomId, deviceId } = connection;

    // Remove from room
    if (roomId && this.rooms.has(roomId)) {
      this.rooms.get(roomId).delete(connectionId);
      if (this.rooms.get(roomId).size === 0) {
        this.rooms.delete(roomId);
      }
    }

    // Remove device tracking
    if (deviceId) {
      this.deviceConnections.delete(deviceId);
    }

    // Remove connection
    this.connections.delete(connectionId);
    this.metrics.totalConnections = this.connections.size;
    this.metrics.activeRooms = this.rooms.size;

    // Emit event
    this.emit('connection:removed', { connectionId, roomId, deviceId });

    return true;
  }

  /**
   * Get connection info
   */
  getConnection(connectionId) {
    return this.connections.get(connectionId);
  }

  /**
   * Get all connections in a room
   */
  getRoomConnections(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return [];

    return Array.from(room).map(id => this.connections.get(id)).filter(Boolean);
  }

  /**
   * Update connection activity timestamp
   */
  updateActivity(connectionId) {
    const connection = this.connections.get(connectionId);
    if (connection) {
      connection.lastActivity = Date.now();
      connection.messagesReceived++;
    }
  }

  /**
   * Track message sent to a connection
   */
  trackMessageSent(connectionId, bytes) {
    const connection = this.connections.get(connectionId);
    if (connection) {
      connection.messagesSent++;
      connection.bytesSent += bytes;
      this.metrics.messagesRelayed++;
      this.metrics.bytesRelayed += bytes;
    }
  }

  /**
   * Track dropped frame for a connection
   */
  trackDroppedFrame(connectionId) {
    const connection = this.connections.get(connectionId);
    if (connection) {
      connection.droppedFrames++;
      this.metrics.droppedFrames++;
    }
  }

  /**
   * Check if a connection is healthy (not backpressured)
   */
  isConnectionHealthy(connectionId) {
    const connection = this.connections.get(connectionId);
    if (!connection || !connection.ws) {
      // If connection not found in manager, still allow sending
      // (connection may be managed elsewhere)
      return true;
    }

    const buffered = connection.ws.bufferedAmount || 0;
    
    // Only mark as unhealthy if buffer is critically high
    if (buffered > this.config.bufferCriticalMark) {
      connection.isHealthy = false;
      this.metrics.slowClients++;
      safeLog.warn(`⚠️ Connection ${connectionId} buffer critical: ${Math.round(buffered/1024)}KB`);
      return false;
    }

    connection.isHealthy = true;
    return true;
  }

  /**
   * Perform periodic health check on all connections
   */
  performHealthCheck() {
    const now = Date.now();
    const staleConnections = [];

    for (const [connectionId, conn] of this.connections) {
      // Check for stale connections
      if (now - conn.lastActivity > this.config.staleConnectionTimeout) {
        staleConnections.push(connectionId);
        continue;
      }

      // Check WebSocket state
      if (conn.ws && conn.ws.readyState !== 1) { // 1 = OPEN
        staleConnections.push(connectionId);
        continue;
      }

      // Update health status
      this.isConnectionHealthy(connectionId);
    }

    // Clean up stale connections
    staleConnections.forEach(connId => {
      safeLog.info(`🧹 Removing stale connection: ${connId}`);
      const conn = this.connections.get(connId);
      if (conn && conn.ws) {
        try { conn.ws.close(1000, 'Stale connection'); } catch (e) {}
      }
      this.removeConnection(connId);
    });

    // Update metrics timestamp
    this.metrics.lastUpdated = now;

    // Emit health check event
    if (staleConnections.length > 0) {
      this.emit('health:stale-removed', { count: staleConnections.length });
    }
  }

  /**
   * Get current metrics
   */
  getMetrics() {
    const roomStats = {};
    for (const [roomId, connections] of this.rooms) {
      roomStats[roomId] = connections.size;
    }

    return {
      ...this.metrics,
      connectionsByRoom: roomStats,
      memoryUsage: process.memoryUsage(),
      uptime: process.uptime()
    };
  }

  /**
   * Get room statistics
   */
  getRoomStats(roomId) {
    const connections = this.getRoomConnections(roomId);
    
    const teachers = connections.filter(c => c.type === 'teacher');
    const students = connections.filter(c => c.type === 'student');
    const healthyCount = connections.filter(c => c.isHealthy).length;

    return {
      roomId,
      totalConnections: connections.length,
      teachers: teachers.length,
      students: students.length,
      healthyConnections: healthyCount,
      unhealthyConnections: connections.length - healthyCount
    };
  }

  /**
   * Cleanup and destroy
   */
  destroy() {
    if (this.healthCheckInterval) {
      clearInterval(this.healthCheckInterval);
    }
    this.connections.clear();
    this.rooms.clear();
    this.deviceConnections.clear();
    this.removeAllListeners();
    safeLog.info('🧹 ConnectionManager destroyed');
  }
}

// Singleton instance
const connectionManager = new ConnectionManager();

module.exports = connectionManager;
module.exports.ConnectionManager = ConnectionManager;
module.exports.safeLog = safeLog;
