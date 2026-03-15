const WebSocket = require('ws');
const http = require('http');
const zlib = require('zlib');
const os = require('os');
const { initRedis, publishChannel, emitter } = require('./utils/redisPubSub');
const connectionManager = require('./utils/connectionManager');
const frameOptimizer = require('./utils/frameOptimizer');
const metricsThrottler = require('./services/metricsThrottler');

// Cross-platform compatibility utilities
const isWindows = os.platform() === 'win32';
const isMac = os.platform() === 'darwin';
const isLinux = os.platform() === 'linux';

// Safe console logging that handles emoji properly on Windows
const safeLog = {
  info: (msg, ...args) => {
    const safeMsg = isWindows ? msg.replace(/[\u{1F300}-\u{1F9FF}]/gu, '[*]') : msg;
    console.log(safeMsg, ...args);
  },
  warn: (msg, ...args) => {
    const safeMsg = isWindows ? msg.replace(/[\u{1F300}-\u{1F9FF}]/gu, '[!]') : msg;
    console.warn(safeMsg, ...args);
  },
  error: (msg, ...args) => {
    const safeMsg = isWindows ? msg.replace(/[\u{1F300}-\u{1F9FF}]/gu, '[X]') : msg;
    console.error(safeMsg, ...args);
  }
};

class BroadcastWebSocketServer {
  constructor(server) {
    this.server = server;
    this.wss = new WebSocket.Server({ noServer: true, maxPayload: 16 * 1024 * 1024, perMessageDeflate: false }); // 16MB max, no compression for low latency
    this.activeBroadcasts = new Map(); // broadcastId -> { teacher, students, config }
    this.connections = new Map(); // connectionId -> { ws, type, deviceId, broadcastId }
    this.isShuttingDown = false;
    
    // Platform info for debugging
    this.platformInfo = {
      platform: os.platform(),
      arch: os.arch(),
      nodeVersion: process.version,
      isWindows,
      isMac,
      isLinux
    };
    
    // Scalability settings - OPTIMIZED FOR LOW LATENCY + HIGH QUALITY (200 devices)
    this.scalabilityConfig = {
      maxStudentsPerBroadcast: parseInt(process.env.MAX_STUDENTS_PER_BROADCAST) || 200,
      enableCompression: process.env.ENABLE_FRAME_COMPRESSION === 'true', // OFF by default for quality
      enableAdaptiveQuality: process.env.ENABLE_ADAPTIVE_QUALITY !== 'false',
      logFrameStats: process.env.LOG_FRAME_STATS === 'true',
      // Backpressure: 8MB buffer threshold before skipping (generous for LAN with 200 devices)
      backpressureThreshold: parseInt(process.env.BROADCAST_BACKPRESSURE_BYTES) || 8 * 1024 * 1024,
      // Binary frame: send in parallel batches for lower latency with 200 students
      parallelBatchSize: parseInt(process.env.BROADCAST_BATCH_SIZE) || 100
    };
    
    this.setupWebSocket();
    this.setupProcessHandlers();
    
    // Heartbeat interval to detect stale/dead connections (30s)
    this.heartbeatInterval = setInterval(() => {
      this.pruneDeadConnections();
    }, 30000);
    // Do not keep event loop alive if nothing else is pending (helps Jest exit)
    if (this.heartbeatInterval.unref) this.heartbeatInterval.unref();
    // Ensure cleanup when the parent HTTP server shuts down (tests call server.close)
    if (this.server && this.server.on) {
      this.server.on('close', () => this.stop('server-close'));
    }
    
    // Initialize Redis pub/sub for cross-node broadcasts (best-effort)
    initRedis().catch(err => safeLog.warn('Redis init warning (broadcast):', err && err.message ? err.message : err));

    // Listen for connection manager events
    connectionManager.on('connection:removed', ({ roomId }) => {
      if (roomId) {
        const broadcast = this.activeBroadcasts.get(roomId);
        if (broadcast) {
          frameOptimizer.updateRoomStudentCount(roomId, (broadcast.students && broadcast.students.length) || 0);
        }
      }
    });

    // Listen for quality change events
    frameOptimizer.on('quality:changed', ({ roomId, newQuality, studentCount }) => {
      safeLog.info(`📊 Broadcast ${roomId} quality adjusted to ${Math.round(newQuality * 100)}% for ${studentCount} students`);
      // Notify teacher of quality change
      this.notifyTeacherQualityChange(roomId, newQuality, studentCount);
    });

    // subscribe to broadcast messages from other nodes
    emitter.on('broadcast', ({ broadcastId, payload }) => {
      try {
        const broadcast = this.activeBroadcasts.get(broadcastId);
        if (!broadcast) return;
        // Forward payload to all relevant local clients (teacher and students)
        const message = JSON.stringify(payload);
        // Send to teacher if present
        if (broadcast.teacher) {
          const tConn = this.connections.get(broadcast.teacher);
          if (tConn && tConn.ws && tConn.ws.readyState === WebSocket.OPEN) {
            tConn.ws.send(message);
          }
        }
        // Send to students
        broadcast.students.forEach(studentId => {
          const sConn = this.connections.get(studentId);
          if (sConn && sConn.ws && sConn.ws.readyState === WebSocket.OPEN) {
            sConn.ws.send(message);
          }
        });
      } catch (e) {
        safeLog.error('Error handling incoming broadcast from redis:', e);
      }
    });

    safeLog.info(`🔌 Broadcast WebSocket Server started on ${os.platform()} (${os.arch()})`);
  }

  // Setup process handlers for graceful shutdown on all platforms
  setupProcessHandlers() {
    const gracefulShutdown = async (signal) => {
      if (this.isShuttingDown) return;
      this.isShuttingDown = true;
      
      safeLog.info(`\n🛑 Received ${signal}, shutting down gracefully...`);
      
      try {
        // Close all WebSocket connections
        for (const [connectionId, conn] of this.connections) {
          if (conn && conn.ws && conn.ws.readyState === WebSocket.OPEN) {
            try {
              conn.ws.send(JSON.stringify({ type: 'server-shutdown' }));
              conn.ws.close(1001, 'Server shutting down');
            } catch (e) { /* ignore */ }
          }
        }
        
        // Clear all intervals
        for (const [broadcastId, broadcast] of this.activeBroadcasts) {
          if (broadcast.statsInterval) {
            clearInterval(broadcast.statsInterval);
          }
        }
        
        // Clear heartbeat interval
        if (this.heartbeatInterval) {
          clearInterval(this.heartbeatInterval);
          this.heartbeatInterval = null;
        }
        
        // Close WebSocket server
        if (this.wss) {
          this.wss.close();
        }
        
        // Cleanup managers
        connectionManager.destroy();
        frameOptimizer.destroy();
        
        safeLog.info('✅ Graceful shutdown complete');
      } catch (err) {
        safeLog.error('Error during shutdown:', err);
      }
      
      // Only exit if running as standalone process; when loaded as part of the main backend,
      // let the main process handle shutdown instead of killing everything.
      if (require.main === module) {
        setTimeout(() => process.exit(0), isWindows ? 1000 : 100);
      }
    };

    // Only register signal handlers when running as a standalone process
    // to avoid overriding the main backend's graceful shutdown.
    if (require.main === module) {
      process.on('SIGINT', () => gracefulShutdown('SIGINT'));
      process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
    
      // Windows-specific: handle Ctrl+C and window close
      if (isWindows) {
        process.on('SIGHUP', () => gracefulShutdown('SIGHUP'));
        // Windows doesn't have SIGQUIT, but we handle it for completeness
        process.on('message', (msg) => {
          if (msg === 'shutdown') {
            gracefulShutdown('message:shutdown');
          }
        });
      }
    
      // Handle uncaught exceptions and unhandled rejections
      process.on('uncaughtException', (err) => {
        safeLog.error('❌ Uncaught exception:', err);
        gracefulShutdown('uncaughtException');
      });
    
      process.on('unhandledRejection', (reason, promise) => {
        safeLog.error('❌ Unhandled rejection at:', promise, 'reason:', reason);
      });
    } // end require.main === module
  } // end setupProcessHandlers

  /**
   * Gracefully stop the broadcast server (used by tests and server.close handler)
   */
  stop(reason = 'manual-stop') {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;

    safeLog.info(`🛑 Stopping BroadcastWebSocketServer (${reason})`);

    try {
      // Clear broadcast-level intervals
      for (const [, broadcast] of this.activeBroadcasts) {
        if (broadcast.statsInterval) {
          clearInterval(broadcast.statsInterval);
        }
      }
      // Clear heartbeat
      if (this.heartbeatInterval) {
        clearInterval(this.heartbeatInterval);
        this.heartbeatInterval = null;
      }
      // Close live sockets
      for (const [, conn] of this.connections) {
        try {
          if (conn.ws && conn.ws.readyState === WebSocket.OPEN) {
            conn.ws.close(1000, 'Server stopping');
          }
        } catch (e) { /* ignore */ }
      }
      // Close WSS
      try { this.wss.close(); } catch (e) { /* ignore */ }
    } catch (err) {
      safeLog.error('Error during broadcast stop:', err);
    }
  }

  setupWebSocket() {
    this.wss.on('connection', async (ws, req) => {
      safeLog.info('📡 New broadcast WebSocket connection');

      // Enable TCP_NODELAY for lower latency on broadcast frames
      try {
        if (ws._socket) {
          ws._socket.setNoDelay(true);
          ws._socket.setKeepAlive(true, 10000);
        }
      } catch (_) {}

      // Security: validate token via DB-backed validator
      try {
        const { validateWsToken } = require('./utils/auth');
        const ok = await validateWsToken(req);
        if (!ok) {
          const url = new URL(req.url, 'http://localhost');
          const deviceId = url.searchParams.get('deviceId');
          const type = url.searchParams.get('type') || url.searchParams.get('role');
          safeLog.info(`❌ Broadcast WS connection rejected: invalid token (deviceId=${deviceId}, type=${type}, hasHeader=${!!req.headers['x-device-token']}, hasQueryToken=${!!url.searchParams.get('token')})`);
          try { ws.close(1008, 'Invalid token'); } catch (_) {}
          return;
        }
      } catch (e) {
        safeLog.error('❌ Error loading/validating auth token:', e);
        try { ws.close(1011, 'Server error'); } catch (_) {}
        return;
      }
      
      // Cross-platform URL parsing
      let url;
      try {
        url = new URL(req.url, 'http://localhost');
      } catch (urlError) {
        safeLog.error('❌ Error parsing URL:', urlError);
        ws.close(1008, 'Invalid URL');
        return;
      }
      
      const broadcastId = url.searchParams.get('broadcastId');
      // Accept either 'type' or legacy 'role'
      const type = url.searchParams.get('type') || url.searchParams.get('role'); // 'teacher' or 'student'
      const deviceId = url.searchParams.get('deviceId');
      const deviceName = url.searchParams.get('deviceName') || null;
      
      safeLog.info('🔎 Parsed broadcast params -> broadcastId:', broadcastId, 'type/role:', type, 'deviceId:', deviceId);
      if (!broadcastId || !type || !deviceId) {
        safeLog.info('❌ Missing required parameters (broadcastId/type/deviceId):', { broadcastId, type, deviceId });
        ws.close(1008, 'Missing parameters');
        return;
      }

      // Validate type parameter (only allow 'teacher' or 'student')
      if (!['teacher', 'student'].includes(type)) {
        safeLog.info(`❌ Invalid broadcast type: ${type}`);
        ws.close(1008, 'Invalid type');
        return;
      }

      // Authorization: verify teacher role from the validated token
      // req._wsUser is set by validateWsToken when using JWT auth
      if (type === 'teacher') {
        const userRole = req._wsUser && req._wsUser.role;
        if (userRole && !['admin', 'superadmin', 'teacher'].includes(userRole)) {
          safeLog.info(`❌ Broadcast teacher role rejected: user role is '${userRole}', requires admin/teacher`);
          ws.close(4003, 'Insufficient permissions to broadcast as teacher');
          return;
        }
      }

      // Check connection capacity using ConnectionManager
      const canJoin = connectionManager.canJoinRoom(broadcastId);
      if (!canJoin.allowed) {
        safeLog.info(`❌ Connection rejected: ${canJoin.reason} (room: ${broadcastId})`);
        ws.close(4000, canJoin.reason === 'room_full' ? 'Broadcast full' : 'Server at capacity');
        return;
      }

      // Generate unique connection ID (cross-platform safe)
      const connectionId = `${deviceId}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      
      // Add to ConnectionManager for tracking
      const addResult = connectionManager.addConnection(connectionId, ws, {
        roomId: broadcastId,
        deviceId,
        type
      });
      
      if (!addResult.success) {
        ws.close(4000, 'Connection rejected');
        return;
      }
      
      this.connections.set(connectionId, { ws, type, deviceId, deviceName, broadcastId });
      
      // Heartbeat tracking — mark alive on pong and update connectionManager activity
      ws.isAlive = true;
      ws.on('pong', () => {
        ws.isAlive = true;
        connectionManager.updateActivity(connectionId);
      });
      
      // Join broadcast
      if (!this.activeBroadcasts.has(broadcastId)) {
        this.activeBroadcasts.set(broadcastId, { teacher: null, students: [], config: null });
        // Initialize frame optimizer for this room
        frameOptimizer.initRoom(broadcastId, 0);
      }
      
      const broadcast = this.activeBroadcasts.get(broadcastId);
      if (type === 'teacher') {
        broadcast.teacher = connectionId;
        safeLog.info(`👨‍🏫 Teacher joined broadcast ${broadcastId}`);
        
        // Start periodic stats reporting to teacher
        broadcast.statsInterval = setInterval(() => {
          this.sendStatsToTeacher(broadcastId);
        }, 3000); // Every 3 seconds
      } else {
        broadcast.students.push(connectionId);
        // Update frame optimizer with new student count
        frameOptimizer.updateRoomStudentCount(broadcastId, broadcast.students.length);
        safeLog.info(`👨‍🎓 Student joined broadcast ${broadcastId} (${broadcast.students.length} students)`);
        
        // Notify teacher about new student
        if (broadcast.teacher) {
          const teacherConn = this.connections.get(broadcast.teacher);
          if (teacherConn && teacherConn.ws.readyState === WebSocket.OPEN) {
            const settings = frameOptimizer.getRoomSettings(broadcastId);
            try {
              teacherConn.ws.send(JSON.stringify({
                type: 'student_joined',
                deviceId,
                totalStudents: broadcast.students.length,
                recommendedQuality: settings ? settings.quality : 0.7,
                recommendedFps: settings ? settings.fps : 5,
                timestamp: Date.now()
              }));
            } catch (e) { /* ignore send error */ }
          }
        }
      }

      // Send broadcast info with quality recommendations
      const qualitySettings = frameOptimizer.getRoomSettings(broadcastId);
      try {
        ws.send(JSON.stringify({
          type: 'broadcast_joined',
          broadcastId,
          connectionId,
          role: type,
          broadcastInfo: {
            hasTeacher: !!broadcast.teacher,
            studentCount: broadcast.students.length,
            config: broadcast.config,
            recommendedQuality: qualitySettings ? qualitySettings.quality : 0.7,
            recommendedFps: qualitySettings ? qualitySettings.fps : 5
          }
        }));
      } catch (e) { /* ignore send error */ }

      // Handle messages (text JSON control messages or binary frames for screen data)
      ws.on('message', (message, isBinary) => {
        try {
          // IMPORTANT: Use only isBinary flag to distinguish binary vs text frames.
          // In Node.js ws library, ALL messages (text AND binary) arrive as Buffer,
          // so Buffer.isBuffer(message) is always true and must NOT be used here.
          if (isBinary) {
            // Binary frame from teacher (assume JPEG/PNG frame) - forward to students
            this.handleBinaryFrame(connectionId, message);
            return;
          }

          // Text message (JSON) - cross-platform buffer handling
          // Enforce message size limit to prevent DoS via oversized payloads
          const MAX_TEXT_MSG_SIZE = 5 * 1024 * 1024; // 5MB
          if (message.length > MAX_TEXT_MSG_SIZE) {
            safeLog.warn(`Message from ${connectionId} exceeds size limit (${message.length} bytes)`);
            return;
          }
          const messageStr = Buffer.isBuffer(message) ? message.toString('utf8') : message.toString();
          const data = JSON.parse(messageStr);
          
          // Log screen-data frames periodically for debugging
          if (data.type === 'screen-data') {
            const broadcast = this.activeBroadcasts.get(broadcastId);
            const studentCount = broadcast ? broadcast.students.length : 0;
            if (!this._frameLogCount) this._frameLogCount = 0;
            this._frameLogCount++;
            if (this._frameLogCount === 1 || this._frameLogCount % 100 === 0) {
              safeLog.info(`📺 Received screen-data frame #${this._frameLogCount} from teacher, will forward to ${studentCount} students`);
            }
          }
          
          // Support subscribe/unsubscribe messages for topic-based streams
          if (data && data.action === 'subscribe' && data.topic) {
            try { metricsThrottler.subscribe(ws, data.topic); } catch (e) {}
            return;
          }
          if (data && data.action === 'unsubscribe' && data.topic) {
            try { metricsThrottler.unsubscribe(ws, data.topic); } catch (e) {}
            return;
          }

          this.handleBroadcastMessage(connectionId, data);
        } catch (error) {
          safeLog.error('❌ Error handling broadcast message:', error);
        }
      });

      // Handle disconnect
      ws.on('close', () => {
        this.handleDisconnect(connectionId);
      });

      // Handle errors
      ws.on('error', (error) => {
        safeLog.error('❌ Broadcast WebSocket error:', error);
        this.handleDisconnect(connectionId);
      });
    });
  }

  handleBroadcastMessage(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;

    // Update activity timestamp so connectionManager doesn't mark as stale
    connectionManager.updateActivity(connectionId);

    const { broadcastId, type } = connection;
    const broadcast = this.activeBroadcasts.get(broadcastId);
    if (!broadcast) return;

    switch (data.type) {
      case 'broadcast-start':
        this.handleBroadcastStart(connectionId, data);
        break;
      case 'broadcast-stop':
        this.handleBroadcastStop(connectionId, data);
        break;
      case 'broadcast-config':
        this.handleBroadcastConfig(connectionId, data);
        break;
      case 'broadcast-message':
        // Forward broadcast message to all viewers in the room
        this.forwardBroadcastMessageToViewers(connectionId, data);
        break;
      case 'broadcast-chat':
        // Bidirectional chat — forward to ALL participants (teacher + students)
        safeLog.info(`💬 Received broadcast-chat from connectionId=${connectionId}, type=${type}, message="${(data.message || '').substring(0, 50)}"`);
        this.forwardBroadcastChat(connectionId, data);
        break;
      case 'hand-raise':
        // Student raising hand — notify teacher
        this.handleHandRaise(connectionId, data);
        break;
      case 'hand-lower':
        // Student lowering hand — notify teacher
        this.handleHandLower(connectionId, data);
        break;
      case 'hand-lower-all':
        // Teacher lowering all hands
        this.handleHandLowerAll(connectionId, data);
        break;
      case 'screen-data':
        this.handleScreenData(connectionId, data);
        break;
      case 'audio-data':
        this.handleAudioData(connectionId, data);
        break;
      // WebRTC signaling messages
      case 'offer':
        this.handleWebRTCSignaling(connectionId, data);
        break;
      case 'answer':
        this.handleWebRTCSignaling(connectionId, data);
        break;
      case 'ice-candidate':
        this.handleWebRTCSignaling(connectionId, data);
        break;
      case 'join_as_teacher':
        // Teacher already joined during WS connection setup; this is a
        // confirmation message sent by the frontend after ws.onopen.
        // Update teacherName if provided and acknowledge.
        if (type === 'teacher') {
          if (data.teacherName) {
            connection.teacherName = data.teacherName;
          }
          safeLog.info(`👨‍🏫 Teacher confirmed join for broadcast ${broadcastId}`);
          if (connection.ws.readyState === WebSocket.OPEN) {
            connection.ws.send(JSON.stringify({ type: 'join_confirmed', role: 'teacher', broadcastId, timestamp: Date.now() }));
          }
        }
        break;
      case 'ping':
        // Respond with pong to keep connection alive
        if (connection && connection.ws && connection.ws.readyState === WebSocket.OPEN) {
          connection.ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
        }
        break;
      default:
        safeLog.info(`❌ Unknown broadcast message type: ${data.type}`);
    }
  }

  handleBroadcastStart(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    const broadcast = this.activeBroadcasts.get(connection.broadcastId);
    if (!broadcast) return;
    
    if (connection.type === 'teacher') {
      // Store broadcast configuration
      broadcast.config = data.config;
      
      // Notify all students that broadcast is starting
      broadcast.students.forEach(studentId => {
        const studentConn = this.connections.get(studentId);
        if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
          try {
            studentConn.ws.send(JSON.stringify({
              type: 'broadcast-start',
              broadcastId: connection.broadcastId,
              config: data.config
            }));
          } catch (e) { /* ignore send error */ }
        }
      });
      safeLog.info(`📺 Broadcast started: ${connection.broadcastId}`);
      // Publish broadcast-start event to other nodes so they can forward to local students
      try {
        publishChannel(`broadcast:${connection.broadcastId}`, { type: 'broadcast-start', broadcastId: connection.broadcastId, config: data.config });
      } catch (e) { safeLog.warn('Failed to publish broadcast-start to redis:', e); }
    }
  }

  handleBroadcastStop(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    const broadcast = this.activeBroadcasts.get(connection.broadcastId);
    if (!broadcast) return;
    
    if (connection.type === 'teacher') {
      // Notify all students that broadcast is stopping, then close their connections
      broadcast.students.forEach(studentId => {
        const studentConn = this.connections.get(studentId);
        if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
          try {
            studentConn.ws.send(JSON.stringify({
              type: 'broadcast-stop',
              broadcastId: connection.broadcastId
            }));
          } catch (e) { /* ignore send error */ }
          // Close student connection after a short delay to ensure message is sent
          setTimeout(() => {
            try {
              if (studentConn.ws.readyState === WebSocket.OPEN) {
                studentConn.ws.close(1000, 'Broadcast stopped');
              }
            } catch (e) { safeLog.warn('Error closing student connection:', e); }
          }, 500);
        }
      });
      safeLog.info(`📺 Broadcast stopped: ${connection.broadcastId}`);
      try {
        publishChannel(`broadcast:${connection.broadcastId}`, { type: 'broadcast-stop', broadcastId: connection.broadcastId });
      } catch (e) { safeLog.warn('Failed to publish broadcast-stop to redis:', e); }
    }
  }

  handleBroadcastConfig(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    const broadcast = this.activeBroadcasts.get(connection.broadcastId);
    if (!broadcast) return;
    
    if (connection.type === 'teacher') {
      // Update broadcast configuration
      broadcast.config = { ...broadcast.config, ...data.config };
      
      // Notify all students of config change
      broadcast.students.forEach(studentId => {
        const studentConn = this.connections.get(studentId);
        if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
          try {
            studentConn.ws.send(JSON.stringify({
              type: 'broadcast-config',
              broadcastId: connection.broadcastId,
              config: broadcast.config
            }));
          } catch (e) { /* ignore send error */ }
        }
      });
      try {
        publishChannel(`broadcast:${connection.broadcastId}`, { type: 'broadcast-config', broadcastId: connection.broadcastId, config: broadcast.config });
      } catch (e) { safeLog.warn('Failed to publish broadcast-config to redis:', e); }
    }
  }

  handleWebRTCSignaling(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) {
      safeLog.error('❌ Connection not found for WebRTC signaling:', connectionId);
      return;
    }

    const broadcast = this.activeBroadcasts.get(connection.broadcastId);
    if (!broadcast) {
      safeLog.error('❌ Broadcast not found for WebRTC signaling:', connection.broadcastId);
      return;
    }

    safeLog.info(`📡 Forwarding WebRTC ${data.type} from ${connection.type}:${connectionId} to target:${data.target || 'all'}`);

    if (connection.type === 'teacher') {
      // Teacher sending offer/ICE to student(s)
      if (data.target) {
        // Targeted message to specific student
        const targetStudent = broadcast.students.find(sid => {
          const conn = this.connections.get(sid);
          return conn && (sid === data.target || conn.deviceId === data.target);
        });
        
        if (targetStudent) {
          const studentConn = this.connections.get(targetStudent);
          if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
            studentConn.ws.send(JSON.stringify({
              ...data,
              from: connectionId,
              broadcastId: connection.broadcastId
            }));
            safeLog.info(`  ✅ Forwarded to student ${targetStudent}`);
          }
        } else {
          safeLog.warn(`  ⚠️ Target student not found: ${data.target}`);
        }
      } else {
        // Broadcast to all students
        broadcast.students.forEach(studentId => {
          const studentConn = this.connections.get(studentId);
          if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
            studentConn.ws.send(JSON.stringify({
              ...data,
              from: connectionId,
              broadcastId: connection.broadcastId
            }));
          }
        });
        safeLog.info(`  ✅ Forwarded to ${broadcast.students.length} students`);
      }
    } else {
      // Student sending answer/ICE to teacher
      if (broadcast.teacher) {
        const teacherConn = this.connections.get(broadcast.teacher);
        if (teacherConn && teacherConn.ws.readyState === WebSocket.OPEN) {
          teacherConn.ws.send(JSON.stringify({
            ...data,
            from: connectionId,
            broadcastId: connection.broadcastId
          }));
          safeLog.info(`  ✅ Forwarded to teacher ${broadcast.teacher}`);
        }
      } else {
        safeLog.warn('  ⚠️ No teacher connected to forward message');
      }
    }
  }

  // NOTE: The old duplicate handleBroadcastMessage (simple teacher/student routing)
  // was removed. The correct implementation with the full switch statement (handling
  // broadcast-chat, hand-raise, hand-lower, etc.) is above at the first definition.

  /**
   * Forward a 'broadcast-message' payload to all viewers in the same broadcast room.
   * This is the non-recursive replacement for the old handleBroadcastMessage 'broadcast-message' case.
   */
  forwardBroadcastMessageToViewers(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;

    const broadcast = this.activeBroadcasts.get(connection.broadcastId);
    if (!broadcast) return;

    const payload = JSON.stringify({
      type: 'broadcast-message',
      broadcastId: connection.broadcastId,
      senderId: connectionId,
      senderType: connection.type,
      message: data.message || data,
      timestamp: Date.now()
    });

    // Send to all students (and teacher if sender is a student)
    for (const studentId of broadcast.students) {
      if (studentId === connectionId) continue; // don't echo back
      const studentConn = this.connections.get(studentId);
      if (studentConn && studentConn.ws.readyState === 1) { // WebSocket.OPEN
        try { studentConn.ws.send(payload); } catch (e) { /* ignore */ }
      }
    }

    // Also forward to teacher if the sender isn't the teacher
    if (broadcast.teacher && broadcast.teacher !== connectionId) {
      const teacherConn = this.connections.get(broadcast.teacher);
      if (teacherConn && teacherConn.ws.readyState === 1) {
        try { teacherConn.ws.send(payload); } catch (e) { /* ignore */ }
      }
    }
  }

  /**
   * Bidirectional chat: broadcast-chat messages are forwarded to ALL participants
   * (teacher + all students) except the sender.
   *
   * Security:
   * - Rate limited: max 10 messages per 10 seconds per connection
   * - Message length capped at 500 characters
   * - Sender name sanitized (HTML stripped, max 50 chars)
   */
  forwardBroadcastChat(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    const broadcast = this.activeBroadcasts.get(connection.broadcastId);
    if (!broadcast) return;

    // --- Rate limiting (10 messages / 10 seconds per connection) ---
    const now = Date.now();
    if (!connection._chatRateBucket) {
      connection._chatRateBucket = { count: 0, resetAt: now + 10000 };
    }
    const bucket = connection._chatRateBucket;
    if (now > bucket.resetAt) {
      bucket.count = 0;
      bucket.resetAt = now + 10000;
    }
    bucket.count++;
    if (bucket.count > 10) {
      // Silently drop — don't forward spam
      safeLog.warn(`🚫 Chat rate limit exceeded for ${connectionId}`);
      return;
    }

    // --- Input sanitization ---
    const rawMessage = typeof data.message === 'string' ? data.message : '';
    const sanitizedMessage = rawMessage
      .replace(/<[^>]*>/g, '')   // strip HTML tags
      .replace(/[^\S\n]+/g, ' ') // collapse whitespace
      .trim()
      .slice(0, 500);           // max 500 chars
    if (!sanitizedMessage) return;

    const rawName = data.senderName || (connection.type === 'teacher' ? 'Teacher' : (connection.deviceName || connection.deviceId || 'Student'));
    const sanitizedName = String(rawName).replace(/<[^>]*>/g, '').trim().slice(0, 50) || 'Anonymous';

    const payload = JSON.stringify({
      type: 'broadcast-chat',
      broadcastId: connection.broadcastId,
      senderId: connectionId,
      senderType: connection.type,
      senderName: sanitizedName,
      message: sanitizedMessage,
      timestamp: Date.now()
    });

    safeLog.info(`💬 Chat from ${connection.type} (${connection.deviceId}): "${(data.message || '').substring(0, 50)}" → forwarding to ${broadcast.students.length} students + teacher:${!!broadcast.teacher}`);

    let sentCount = 0;
    for (const studentId of broadcast.students) {
      if (studentId === connectionId) continue;
      const studentConn = this.connections.get(studentId);
      if (studentConn && studentConn.ws.readyState === 1) {
        try { studentConn.ws.send(payload); sentCount++; } catch (e) { /* ignore */ }
      }
    }
    if (broadcast.teacher && broadcast.teacher !== connectionId) {
      const teacherConn = this.connections.get(broadcast.teacher);
      if (teacherConn && teacherConn.ws.readyState === 1) {
        try { teacherConn.ws.send(payload); sentCount++; safeLog.info(`💬 Chat delivered to teacher WS`); } catch (e) { safeLog.error(`💬 Chat delivery to teacher failed:`, e); }
      } else {
        safeLog.warn(`💬 Teacher WS not available (teacher=${broadcast.teacher}, exists=${!!teacherConn}, readyState=${teacherConn ? teacherConn.ws.readyState : 'N/A'})`);
      }
    }
    safeLog.info(`💬 Chat forwarded to ${sentCount} recipients`);
  }

  /**
   * Student raises hand — notify teacher and all students.
   */
  handleHandRaise(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    const broadcast = this.activeBroadcasts.get(connection.broadcastId);
    if (!broadcast) return;

    if (!broadcast.raisedHands) broadcast.raisedHands = new Set();
    broadcast.raisedHands.add(connectionId);

    const payload = JSON.stringify({
      type: 'hand-raise',
      broadcastId: connection.broadcastId,
      studentId: connectionId,
      studentName: data.studentName || connection.deviceName || connection.deviceId || 'Student',
      deviceId: connection.deviceId || connectionId,
      timestamp: Date.now()
    });

    if (broadcast.teacher) {
      const teacherConn = this.connections.get(broadcast.teacher);
      if (teacherConn && teacherConn.ws.readyState === 1) {
        try { teacherConn.ws.send(payload); } catch (e) { /* ignore */ }
      }
    }
    for (const studentId of broadcast.students) {
      if (studentId === connectionId) continue;
      const studentConn = this.connections.get(studentId);
      if (studentConn && studentConn.ws.readyState === 1) {
        try { studentConn.ws.send(payload); } catch (e) { /* ignore */ }
      }
    }
  }

  /**
   * Student lowers hand — notify teacher and all students.
   */
  handleHandLower(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    const broadcast = this.activeBroadcasts.get(connection.broadcastId);
    if (!broadcast) return;

    if (broadcast.raisedHands) broadcast.raisedHands.delete(connectionId);

    const payload = JSON.stringify({
      type: 'hand-lower',
      broadcastId: connection.broadcastId,
      studentId: connectionId,
      studentName: data.studentName || connection.deviceName || connection.deviceId || 'Student',
      deviceId: connection.deviceId || connectionId,
      timestamp: Date.now()
    });

    if (broadcast.teacher) {
      const teacherConn = this.connections.get(broadcast.teacher);
      if (teacherConn && teacherConn.ws.readyState === 1) {
        try { teacherConn.ws.send(payload); } catch (e) { /* ignore */ }
      }
    }
    for (const studentId of broadcast.students) {
      if (studentId === connectionId) continue;
      const studentConn = this.connections.get(studentId);
      if (studentConn && studentConn.ws.readyState === 1) {
        try { studentConn.ws.send(payload); } catch (e) { /* ignore */ }
      }
    }
  }

  /**
   * Teacher lowers all raised hands.
   */
  handleHandLowerAll(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection || connection.type !== 'teacher') return;
    const broadcast = this.activeBroadcasts.get(connection.broadcastId);
    if (!broadcast) return;

    if (broadcast.raisedHands) broadcast.raisedHands.clear();

    const payload = JSON.stringify({
      type: 'hand-lower-all',
      broadcastId: connection.broadcastId,
      timestamp: Date.now()
    });

    for (const studentId of broadcast.students) {
      const studentConn = this.connections.get(studentId);
      if (studentConn && studentConn.ws.readyState === 1) {
        try { studentConn.ws.send(payload); } catch (e) { /* ignore */ }
      }
    }
  }

  handleScreenData(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    
    const broadcast = this.activeBroadcasts.get(connection.broadcastId);
    if (!broadcast) return;
    
    if (connection.type === 'teacher') {
      const broadcastId = connection.broadcastId;
      
      // Check frame rate limiting (but be more permissive for smooth streaming)
      if (!frameOptimizer.shouldSendFrame(broadcastId)) {
        return; // Skip this frame - too fast
      }
      
      // OPTIMIZED: Pre-serialize message once and reuse for all students
      const message = JSON.stringify({
        type: 'screen-data',
        broadcastId,
        data: data.data,
        timestamp: Date.now(),
        frameNumber: data.frameNumber || 0
      });
      
      const messageBytes = Buffer.byteLength(message);
      let sentCount = 0;
      let skippedCount = 0;
      
      // Fast parallel send to all students
      const studentIds = broadcast.students;
      for (let i = 0; i < studentIds.length; i++) {
        const studentId = studentIds[i];
        const studentConn = this.connections.get(studentId);
        if (!studentConn || studentConn.ws.readyState !== WebSocket.OPEN) continue;
        
        // Check connection health with backpressure
        const ws = studentConn.ws;
        const bufferedAmount = ws.bufferedAmount || 0;
        
        // Skip if too much data queued (backpressure)
        // Use configurable threshold (default 3MB) for 50+ device resilience
        if (bufferedAmount > this.scalabilityConfig.backpressureThreshold) {
          skippedCount++;
          continue;
        }
        
        try {
          ws.send(message);
          sentCount++;
        } catch (e) {
          // Silent skip on send failure
        }
      }
      
      // Log stats periodically (every 500 frames instead of 100)
      const settings = frameOptimizer.getRoomSettings(broadcastId);
      if (this.scalabilityConfig.logFrameStats && settings && settings.frameNumber % 500 === 0) {
        safeLog.info(`📊 Frame ${settings.frameNumber}: sent to ${sentCount}/${studentIds.length}, skipped ${skippedCount}, size ${Math.round(messageBytes/1024)}KB`);
      }
    }
  }

  // Forward binary frames (ArrayBuffer/Buffer) from teacher to students - OPTIMIZED for smooth streaming
  handleBinaryFrame(connectionId, buffer) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;

    // Update teacher activity so connection isn't pruned as stale
    connectionManager.updateActivity(connectionId);

    const { broadcastId, type } = connection;
    const broadcast = this.activeBroadcasts.get(broadcastId);
    if (!broadcast) return;

    // Only allow teacher to send binary frames
    if (type !== 'teacher') return;
    
    // Frame rate limiting (permissive for smooth 40fps with small groups)
    if (!frameOptimizer.shouldSendFrame(broadcastId)) {
      return; // Skip this frame - too fast
    }
    
    // OPTIMIZATION: JPEG frames are already compressed — gzip adds latency with negligible savings.
    // Compression is removed entirely; the teacher-side adaptive quality handles size control.
    const frameBuffer = buffer;
    
    let sentCount = 0;
    const studentIds = broadcast.students;

    // Fast send to all students — ws.send() is non-blocking (queues internally)
    for (let i = 0; i < studentIds.length; i++) {
      const studentId = studentIds[i];
      const studentConn = this.connections.get(studentId);
      if (!studentConn || studentConn.ws.readyState !== WebSocket.OPEN) continue;
      
      const ws = studentConn.ws;
      const bufferedAmount = ws.bufferedAmount || 0;
      
      // Skip if too much data queued (backpressure)
      // Use configurable threshold for 50+ device reliability
      if (bufferedAmount > this.scalabilityConfig.backpressureThreshold) {
        continue;
      }

      try {
        ws.send(frameBuffer);
        sentCount++;
        // Update student activity on successful frame delivery
        connectionManager.updateActivity(studentId);
      } catch (e) {
        // Silent skip on send failure
      }
    }
    
    // Log stats periodically (every 500 frames)
    const settings = frameOptimizer.getRoomSettings(broadcastId);
    if (this.scalabilityConfig.logFrameStats && settings && settings.frameNumber % 500 === 0) {
      safeLog.info(`📊 Binary frame ${settings.frameNumber}: sent to ${sentCount}/${studentIds.length}, size ${Math.round(frameBuffer.length/1024)}KB`);
    }
  }

  handleAudioData(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    const broadcast = this.activeBroadcasts.get(connection.broadcastId);
    if (!broadcast) return;
    
    if (connection.type === 'teacher') {
      // Teacher sending audio data to all students
      const payload = JSON.stringify({
        type: 'audio-data',
        broadcastId: connection.broadcastId,
        data: data.data,
        timestamp: Date.now()
      });
      broadcast.students.forEach(studentId => {
        const studentConn = this.connections.get(studentId);
        if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
          try { studentConn.ws.send(payload); } catch (e) { /* ignore */ }
        }
      });
    }
  }

  handleDisconnect(connectionId) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;

    const { broadcastId, type, deviceId } = connection;
    const broadcast = this.activeBroadcasts.get(broadcastId);
    
    // Remove from ConnectionManager
    connectionManager.removeConnection(connectionId);
    
    if (broadcast) {
      if (type === 'teacher') {
        broadcast.teacher = null;
        safeLog.info(`👨‍🏫 Teacher left broadcast ${broadcastId}`);
        
        // Clear stats interval
        if (broadcast.statsInterval) {
          clearInterval(broadcast.statsInterval);
          broadcast.statsInterval = null;
        }
        
        // Notify students that teacher left, then close their connections
        broadcast.students.forEach(studentId => {
          const studentConn = this.connections.get(studentId);
          if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
            try {
              studentConn.ws.send(JSON.stringify({
                type: 'teacher-left',
                broadcastId
              }));
            } catch (e) { /* ignore send error */ }
            // Close student connection after a short delay to ensure message is sent
            setTimeout(() => {
              try {
                if (studentConn.ws.readyState === WebSocket.OPEN) {
                  studentConn.ws.close(1000, 'Teacher left');
                }
              } catch (e) { safeLog.warn('Error closing student connection:', e); }
            }, 500);
          }
        });
      } else {
        broadcast.students = broadcast.students.filter(id => id !== connectionId);
        // Update frame optimizer with new student count
        frameOptimizer.updateRoomStudentCount(broadcastId, broadcast.students.length);
        safeLog.info(`👨‍🎓 Student left broadcast ${broadcastId} (${broadcast.students.length} students remaining)`);
        
        // Notify teacher about student leaving with updated quality recommendations
        if (broadcast.teacher) {
          const teacherConn = this.connections.get(broadcast.teacher);
          if (teacherConn && teacherConn.ws.readyState === WebSocket.OPEN) {
            const settings = frameOptimizer.getRoomSettings(broadcastId);
            try {
              teacherConn.ws.send(JSON.stringify({
                type: 'student_left',
                deviceId: deviceId,
                totalStudents: broadcast.students.length,
                recommendedQuality: settings ? settings.quality : 0.7,
                recommendedFps: settings ? settings.fps : 5,
                timestamp: Date.now()
              }));
            } catch (e) { /* ignore send error */ }
          }
        }
      }
      
      // Clean up empty broadcasts
      if (!broadcast.teacher && broadcast.students.length === 0) {
        // Cleanup frame optimizer state
        frameOptimizer.cleanupRoom(broadcastId);
        this.activeBroadcasts.delete(broadcastId);
        safeLog.info(`🧹 Cleaned up empty broadcast ${broadcastId}`);
      }
    }
    
    this.connections.delete(connectionId);
    // Cleanup any metrics subscriptions associated with this ws
    try { metricsThrottler.unsubscribeAll(connection.ws); } catch (e) {}
  }

  /**
   * Heartbeat — ping all connections and terminate those that did not respond since last check.
   * Uses graduated miss counting: 3 consecutive misses = dead (more tolerant for 50+
   * device scenarios where network jitter can cause temporary pong delays).
   */
  pruneDeadConnections() {
    let pruned = 0;
    for (const [connectionId, conn] of this.connections) {
      if (!conn || !conn.ws) {
        this.connections.delete(connectionId);
        continue;
      }
      if (conn.ws.readyState !== WebSocket.OPEN) {
        this.handleDisconnect(connectionId);
        pruned++;
        continue;
      }

      // Initialize miss counter on first check
      if (conn.ws._missedPongs === undefined) conn.ws._missedPongs = 0;

      if (conn.ws.isAlive === false) {
        conn.ws._missedPongs++;
        if (conn.ws._missedPongs >= 3) {
          // 3 consecutive missed pongs — connection is truly dead
          safeLog.info(`💀 Terminating stale broadcast connection (${conn.ws._missedPongs} missed pongs): ${connectionId}`);
          conn.ws.terminate();
          this.handleDisconnect(connectionId);
          pruned++;
          continue;
        }
        // Give another chance — send another ping
      } else {
        // Pong received — reset miss counter
        conn.ws._missedPongs = 0;
      }
      // Mark as not-alive and send ping; pong handler will set isAlive=true
      conn.ws.isAlive = false;
      try { conn.ws.ping(); } catch (_) {}
    }
    if (pruned > 0) {
      safeLog.info(`🧹 Pruned ${pruned} dead broadcast connections, ${this.connections.size} remaining`);
    }
  }

  // Forward signaling messages from WebRTC signaling server to broadcast connections
  forwardSignalingMessage(broadcastId, message, targetType, targetDeviceId = null) {
    const broadcast = this.activeBroadcasts.get(broadcastId);
    if (!broadcast) {
      safeLog.info(`⚠️ Cannot forward signaling message: broadcast ${broadcastId} not found`);
      return;
    }

    safeLog.info(`📡 Forwarding signaling ${message.type} to broadcast WS connections (${targetType}${targetDeviceId ? ':' + targetDeviceId : ''})`);

    if (targetType === 'teacher' && broadcast.teacher) {
      const teacherConn = this.connections.get(broadcast.teacher);
      if (teacherConn && teacherConn.ws.readyState === WebSocket.OPEN) {
        try {
          teacherConn.ws.send(JSON.stringify(message));
          safeLog.info(`  ✅ Forwarded to teacher on broadcast WS`);
        } catch (e) { safeLog.warn('Failed to forward signaling to teacher:', e); }
      }
    } else if (targetType === 'student') {
      if (targetDeviceId) {
        // Find specific student by deviceId
        const targetStudent = broadcast.students.find(sid => {
          const conn = this.connections.get(sid);
          return conn && conn.deviceId === targetDeviceId;
        });
        
        if (targetStudent) {
          const studentConn = this.connections.get(targetStudent);
          if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
            try {
              studentConn.ws.send(JSON.stringify(message));
              safeLog.info(`  ✅ Forwarded to student ${targetDeviceId} on broadcast WS`);
            } catch (e) { safeLog.warn('Failed to forward signaling to student:', e); }
          }
        } else {
          safeLog.info(`  ⚠️ Student ${targetDeviceId} not found on broadcast WS`);
        }
      } else {
        // Broadcast to all students
        let count = 0;
        broadcast.students.forEach(studentId => {
          const studentConn = this.connections.get(studentId);
          if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
            try { studentConn.ws.send(JSON.stringify(message)); count++; } catch (e) { /* ignore */ }
          }
        });
        safeLog.info(`  ✅ Forwarded to ${count} students on broadcast WS`);
      }
    }
  }

  // Public methods
  getBroadcastInfo(broadcastId) {
    const broadcast = this.activeBroadcasts.get(broadcastId);
    if (!broadcast) return null;
    
    return {
      broadcastId,
      hasTeacher: !!broadcast.teacher,
      studentCount: broadcast.students.length,
      config: broadcast.config,
      connections: {
        teacher: broadcast.teacher,
        students: broadcast.students
      }
    };
  }

  getActiveBroadcasts() {
    const broadcasts = [];
    for (const [broadcastId, broadcast] of this.activeBroadcasts) {
      broadcasts.push({
        broadcastId,
        hasTeacher: !!broadcast.teacher,
        studentCount: broadcast.students.length,
        config: broadcast.config
      });
    }
    return broadcasts;
  }

  forceStopBroadcast(broadcastId) {
    const broadcast = this.activeBroadcasts.get(broadcastId);
    if (!broadcast) return;

    // Notify all connections in the broadcast, then clean them up
    const allConnections = [broadcast.teacher, ...broadcast.students].filter(Boolean);
    allConnections.forEach(connectionId => {
      const conn = this.connections.get(connectionId);
      if (conn && conn.ws) {
        if (conn.ws.readyState === WebSocket.OPEN) {
          try {
            conn.ws.send(JSON.stringify({
              type: 'broadcast-force-stop',
              broadcastId
            }));
          } catch (e) { /* ignore send errors */ }
          // Close connection after short delay to ensure message is sent
          setTimeout(() => {
            try { if (conn.ws.readyState === WebSocket.OPEN) conn.ws.close(1000, 'Force stopped'); } catch (e) { /* ignore */ }
          }, 300);
        }
        // Remove from connectionManager
        connectionManager.removeConnection(connectionId);
      }
      // Remove from local connections map
      this.connections.delete(connectionId);
    });

    // Clear stats interval
    if (broadcast.statsInterval) {
      clearInterval(broadcast.statsInterval);
      broadcast.statsInterval = null;
    }

    // Cleanup frame optimizer state
    frameOptimizer.cleanupRoom(broadcastId);

    // Clean up broadcast
    this.activeBroadcasts.delete(broadcastId);
    safeLog.info(`🛑 Force stopped broadcast ${broadcastId} (cleaned up ${allConnections.length} connections)`);
  }

  sendToBroadcast(broadcastId, message) {
    const broadcast = this.activeBroadcasts.get(broadcastId);
    if (!broadcast) return false;

    const payload = JSON.stringify(message);
    // Send to all students
    broadcast.students.forEach(studentId => {
      const studentConn = this.connections.get(studentId);
      if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
        try { studentConn.ws.send(payload); } catch (e) { /* ignore */ }
      }
    });

    return true;
  }

  sendStatsToTeacher(broadcastId) {
    const broadcast = this.activeBroadcasts.get(broadcastId);
    if (!broadcast || !broadcast.teacher) return;

    const teacherConn = this.connections.get(broadcast.teacher);
    if (!teacherConn || teacherConn.ws.readyState !== WebSocket.OPEN) return;

    // Count active connections
    let activeStudents = 0;
    let healthyStudents = 0;
    broadcast.students.forEach(studentId => {
      const conn = this.connections.get(studentId);
      if (conn && conn.ws.readyState === WebSocket.OPEN) {
        activeStudents++;
        if (connectionManager.isConnectionHealthy(studentId)) {
          healthyStudents++;
        }
      }
    });

    const settings = frameOptimizer.getRoomSettings(broadcastId);
    const optimizerMetrics = frameOptimizer.getMetrics();

    try {
      teacherConn.ws.send(JSON.stringify({
        type: 'stats_update',
        stats: {
          webrtcViewers: activeStudents,
          healthyViewers: healthyStudents,
          slowViewers: activeStudents - healthyStudents,
          screenshotViewers: 0,
          totalStudents: broadcast.students.length,
          currentQuality: settings ? settings.quality : 0.7,
          currentFps: settings ? settings.fps : 5,
          framesProcessed: optimizerMetrics.framesProcessed,
          framesSkipped: optimizerMetrics.framesSkipped,
          compressionRatio: Math.round(optimizerMetrics.compressionRatio * 100),
          timestamp: Date.now()
        }
      }));
    } catch (e) { /* ignore send error */ }
  }

  // Notify teacher of quality changes
  notifyTeacherQualityChange(broadcastId, newQuality, studentCount) {
    const broadcast = this.activeBroadcasts.get(broadcastId);
    if (!broadcast || !broadcast.teacher) return;

    const teacherConn = this.connections.get(broadcast.teacher);
    if (!teacherConn || teacherConn.ws.readyState !== WebSocket.OPEN) return;

    const settings = frameOptimizer.getRoomSettings(broadcastId);
    
    try {
      teacherConn.ws.send(JSON.stringify({
        type: 'quality_changed',
        broadcastId,
        newQuality,
        newFps: settings ? settings.fps : 5,
        studentCount,
        reason: studentCount > 100 ? 'high_load' : 'adaptive',
        timestamp: Date.now()
      }));
    } catch (e) { /* ignore send error */ }
  }

  // Get comprehensive broadcast stats for monitoring
  getBroadcastStats() {
    const connectionMetrics = connectionManager.getMetrics();
    const optimizerMetrics = frameOptimizer.getMetrics();
    
    const broadcasts = [];
    for (const [broadcastId, broadcast] of this.activeBroadcasts) {
      const roomStats = connectionManager.getRoomStats(broadcastId);
      const roomSettings = frameOptimizer.getRoomSettings(broadcastId);
      
      broadcasts.push({
        broadcastId,
        hasTeacher: !!broadcast.teacher,
        studentCount: broadcast.students.length,
        ...roomStats,
        quality: roomSettings ? roomSettings.quality : null,
        fps: roomSettings ? roomSettings.fps : null
      });
    }

    return {
      server: {
        totalConnections: connectionMetrics.totalConnections,
        peakConnections: connectionMetrics.peakConnections,
        activeRooms: connectionMetrics.activeRooms,
        slowClients: connectionMetrics.slowClients,
        droppedFrames: connectionMetrics.droppedFrames
      },
      optimizer: {
        framesProcessed: optimizerMetrics.framesProcessed,
        framesSkipped: optimizerMetrics.framesSkipped,
        compressionRatio: optimizerMetrics.compressionRatio,
        avgProcessingTime: optimizerMetrics.avgProcessingTime,
        bytesRelayed: connectionMetrics.bytesRelayed
      },
      broadcasts,
      uptime: process.uptime(),
      memory: process.memoryUsage(),
      platform: this.platformInfo
    };
  }

  // Get platform information for debugging and diagnostics
  getPlatformInfo() {
    return {
      ...this.platformInfo,
      hostname: os.hostname(),
      cpus: os.cpus().length,
      totalMemory: os.totalmem(),
      freeMemory: os.freemem(),
      uptime: os.uptime(),
      nodeUptime: process.uptime()
    };
  }

  // Check if server is healthy
  isHealthy() {
    return !this.isShuttingDown && this.wss !== null;
  }

  // Get active broadcast count
  getActiveBroadcastCount() {
    return this.activeBroadcasts.size;
  }

  // Get total connection count
  getTotalConnectionCount() {
    return this.connections.size;
  }
}

module.exports = BroadcastWebSocketServer;

// Export utilities for external use
module.exports.safeLog = safeLog;
module.exports.platformInfo = { isWindows, isMac, isLinux };
