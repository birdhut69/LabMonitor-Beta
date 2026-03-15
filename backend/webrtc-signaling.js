const WebSocket = require('ws');
const http = require('http');
const connectionManager = require('./utils/connectionManager');
const frameOptimizer = require('./utils/frameOptimizer');

class WebRTCSignalingServer {
  constructor(server) {
    this.server = server;
    this.wss = new WebSocket.Server({ noServer: true });
    this.rooms = new Map(); // roomId -> { teacher, students: [] }
    this.connections = new Map(); // connectionId -> { ws, roomId, type, deviceId }
    // timers to auto-clean broadcasts when teacher disconnects unexpectedly
    if (!global._broadcastDisconnectTimers) global._broadcastDisconnectTimers = new Map();
    
    this.setupWebSocket();
    console.log('🔌 WebRTC Signaling Server started');
  }

  setupWebSocket() {
  this.wss.on('connection', async (ws, req) => {
      console.log('📡 New WebRTC signaling connection');

      // Parse URL params first to determine connection type
      let roomId, type, deviceId;
      try {
        console.log('🔎 Raw request URL:', req.url);
        const url = new URL(req.url, 'http://localhost');
        // Accept both 'roomId' and 'broadcastId' for compatibility with agent
        roomId = url.searchParams.get('roomId') || url.searchParams.get('broadcastId');
        // Accept either 'type' or legacy 'role'
        type = url.searchParams.get('type') || url.searchParams.get('role'); // 'teacher' or 'student'
        deviceId = url.searchParams.get('deviceId');

        console.log('🔎 Parsed params -> roomId:', roomId, 'type/role:', type, 'deviceId:', deviceId);

        if (!roomId || !type || !deviceId) {
          console.log('❌ Missing required parameters (roomId/type/deviceId):', { roomId, type, deviceId });
          ws.close(1008, 'Missing parameters');
          return;
        }
      } catch (err) {
        console.error('❌ Error parsing request URL for signaling connection:', err);
        ws.close(1008, 'Invalid request URL');
        return;
      }

      // Security: validate token for students, teachers are trusted (already authenticated via session)
      if (type === 'student') {
        try {
          const { validateWsToken } = require('./utils/auth');
          const ok = await validateWsToken(req);
          if (!ok) {
            console.log('❌ WebRTC signaling connection rejected: invalid token');
            try { ws.close(1008, 'Invalid token'); } catch (_) {}
            return;
          }
        } catch (e) {
          console.error('❌ Error loading/validating ws token:', e);
          try { ws.close(1011, 'Server error'); } catch (_) {}
          return;
        }
      } else {
        console.log('👨‍🏫 Teacher connection - skipping token validation');
      }

      // Store parsed values for later use
      req._parsedRoomId = roomId;
      req._parsedType = type;
      req._parsedDeviceId = deviceId;

  const connectionId = `${req._parsedDeviceId}_${Date.now()}`;
  this.connections.set(connectionId, { ws, roomId: req._parsedRoomId, type: req._parsedType, deviceId: req._parsedDeviceId });
      
      // Join room
      const parsedRoomId = req._parsedRoomId;
      if (!this.rooms.has(parsedRoomId)) {
        this.rooms.set(parsedRoomId, { teacher: null, students: [] });
      }
      
      const room = this.rooms.get(parsedRoomId);
      if (req._parsedType === 'teacher') {
        room.teacher = connectionId;
        console.log(`👨‍🏫 Teacher joined room ${parsedRoomId} (conn ${connectionId})`);
        // If we had a pending cleanup for this room (teacher reconnected), cancel it
        try {
          const t = global._broadcastDisconnectTimers && global._broadcastDisconnectTimers.get(parsedRoomId);
          if (t) { clearTimeout(t); global._broadcastDisconnectTimers.delete(parsedRoomId); }
        } catch (e) {}
      } else {
        room.students.push(connectionId);
        console.log(`👨‍🎓 Student joined room ${parsedRoomId} (conn ${connectionId}) - total ${room.students.length}`);
      }

      // Send room info
      ws.send(JSON.stringify({
        type: 'room_joined',
        roomId: req._parsedRoomId,
        connectionId,
        role: req._parsedType,
        roomInfo: {
          hasTeacher: !!room.teacher,
          studentCount: room.students.length
        }
      }));

      // If a student joined, notify the teacher (so teacher can create per-student peer connections)
      if (req._parsedType === 'student' && room.teacher) {
        const teacherConn = this.connections.get(room.teacher);
        if (teacherConn && teacherConn.ws.readyState === WebSocket.OPEN) {
          const payload = { type: 'student_joined', from: connectionId, deviceId: req._parsedDeviceId, roomId: req._parsedRoomId };
          console.log('➡️ Notifying teacher of student_joined:', payload);
          teacherConn.ws.send(JSON.stringify(payload));
        }
      }

      // Handle messages
      ws.on('message', (message) => {
        try {
          const data = JSON.parse(message);
          this.handleSignalingMessage(connectionId, data);
        } catch (error) {
          console.error('❌ Error parsing signaling message:', error);
        }
      });

      // Handle disconnect
      ws.on('close', () => {
        this.handleDisconnect(connectionId);
      });

      // Handle errors
      ws.on('error', (error) => {
        console.error('❌ WebRTC signaling error:', error);
        this.handleDisconnect(connectionId);
      });
    });
  }

  handleSignalingMessage(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;

    const { roomId, type } = connection;
    const room = this.rooms.get(roomId);
    if (!room) return;

    switch (data.type) {
      case 'offer':
        this.handleOffer(connectionId, data);
        break;
      case 'answer':
        this.handleAnswer(connectionId, data);
        break;
      case 'ice-candidate':
        this.handleIceCandidate(connectionId, data);
        break;
      case 'broadcast-start':
        this.handleBroadcastStart(connectionId, data);
        break;
      case 'broadcast-stop':
        this.handleBroadcastStop(connectionId, data);
        break;
      case 'screen-data':
        this.handleScreenData(connectionId, data);
        break;
      case 'ping':
        // Respond with pong to keep connection alive
        if (connection && connection.ws && connection.ws.readyState === 1) {
          connection.ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
        }
        break;
      case 'join_as_teacher':
        // Teacher has joined and sent join message - acknowledge it
        console.log(`👨‍🏫 Teacher join_as_teacher received for session ${data.sessionId}`);
        if (connection && connection.ws && connection.ws.readyState === 1) {
          connection.ws.send(JSON.stringify({ 
            type: 'joined', 
            role: 'teacher',
            sessionId: data.sessionId,
            connectionId: connectionId
          }));
        }
        break;
      default:
        console.log(`❌ Unknown signaling message type: ${data.type} from ${connectionId}`);
    }
  }

  // Helper: resolve a target which may be either a connectionId or a deviceId
  resolveTargetConnection(target, roomId) {
    // Direct connectionId match
    if (this.connections.has(target)) return target;

    // Otherwise try to find a connection whose deviceId equals the provided target
    for (const [connId, conn] of this.connections.entries()) {
      if (conn.deviceId === target && conn.roomId === roomId) {
        return connId;
      }
    }

    return null;
  }

  handleOffer(connectionId, data) {
    const connection = this.connections.get(connectionId);
    const room = this.rooms.get(connection.roomId);
    
    if (connection.type === 'teacher') {
      // Teacher sending offer. If a specific target is provided, send only to that student.
      if (data.target) {
        let targetConnId = this.resolveTargetConnection(data.target, connection.roomId);
        if (!targetConnId) {
          console.log(`🔍 Could not find connection by id ${data.target}; trying deviceId fallback`);
          targetConnId = this.resolveTargetConnection(data.target, connection.roomId);
        }
        const targetConn = this.connections.get(targetConnId);
        if (targetConn && targetConn.ws.readyState === WebSocket.OPEN) {
          console.log(`➡️ Forwarding offer from teacher ${connectionId} to student ${targetConnId} (requested ${data.target})`);
          targetConn.ws.send(JSON.stringify({ type: 'offer', offer: data.offer, from: connectionId }));
        } else {
          console.log(`⚠️ Cannot send to ${data.target}: peer not found or connection closed`);
        }
        
        // ALSO forward to broadcast WebSocket if student is connected there
        // Use deviceId from targetConn, not connectionId
        const targetDeviceId = targetConn ? targetConn.deviceId : null;
        this.forwardToBroadcastWebSocket(connection.roomId, {
          type: 'offer',
          offer: data.offer,
          from: connectionId,
          target: data.target,
          sessionId: data.sessionId || connection.roomId
        }, 'student', targetDeviceId);
      } else {
        // Broadcast to all students
        room.students.forEach(studentId => {
          const studentConn = this.connections.get(studentId);
          console.log(`➡️ Broadcasting offer from teacher ${connectionId} to student ${studentId}`);
          if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
            studentConn.ws.send(JSON.stringify({ type: 'offer', offer: data.offer, from: connectionId }));
          } else {
            console.log(`⚠️ Cannot send to ${studentId}: peer not found or connection closed`);
          }
        });
        
        // ALSO broadcast to all students on broadcast WebSocket
        this.forwardToBroadcastWebSocket(connection.roomId, {
          type: 'offer',
          offer: data.offer,
          from: connectionId,
          sessionId: data.sessionId || connection.roomId
        }, 'student');
      }
    } else {
      // Student sending offer back to teacher
      if (room.teacher) {
        const teacherConn = this.connections.get(room.teacher);
        if (teacherConn && teacherConn.ws.readyState === WebSocket.OPEN) {
          console.log(`➡️ Forwarding offer from student ${connectionId} to teacher ${room.teacher}`);
          teacherConn.ws.send(JSON.stringify({ type: 'offer', offer: data.offer, from: connectionId }));
        }
        
        // ALSO forward to broadcast WebSocket if teacher is connected there
        this.forwardToBroadcastWebSocket(connection.roomId, {
          type: 'offer',
          offer: data.offer,
          from: connectionId,
          sessionId: data.sessionId || connection.roomId
        }, 'teacher');
      }
    }
  }

  // Helper to forward signaling messages to broadcast WebSocket connections
  forwardToBroadcastWebSocket(broadcastId, message, targetType, targetDeviceId = null) {
    try {
      // Get broadcast WebSocket server instance
      const broadcastServer = global.broadcastWebSocketServer;
      if (!broadcastServer) {
        console.log('⚠️ Broadcast WebSocket server not available for forwarding');
        return;
      }

      broadcastServer.forwardSignalingMessage(broadcastId, message, targetType, targetDeviceId);
    } catch (error) {
      console.error('❌ Error forwarding to broadcast WebSocket:', error);
    }
  }

  handleAnswer(connectionId, data) {
    const connection = this.connections.get(connectionId);
    const room = this.rooms.get(connection.roomId);
    
    if (connection.type === 'student') {
      // Student sending answer to teacher
      if (room.teacher) {
        const teacherConn = this.connections.get(room.teacher);
        if (teacherConn && teacherConn.ws.readyState === WebSocket.OPEN) {
          console.log(`➡️ Forwarding answer from student ${connectionId} to teacher ${room.teacher}`);
          teacherConn.ws.send(JSON.stringify({
            type: 'answer',
            answer: data.answer,
            from: connectionId
          }));
        } else {
          console.log(`⚠️ Cannot forward answer to teacher ${room.teacher}: teacher not connected`);
        }
        
        // ALSO forward to broadcast WebSocket if teacher is connected there
        this.forwardToBroadcastWebSocket(connection.roomId, {
          type: 'answer',
          answer: data.answer,
          from: connectionId,
          sessionId: data.sessionId || connection.roomId
        }, 'teacher');
      }
    } else {
      // Teacher sending answer to specific student
      let targetConnId = this.resolveTargetConnection(data.target, connection.roomId);
      const targetConn = this.connections.get(targetConnId);
      if (targetConn && targetConn.ws.readyState === WebSocket.OPEN) {
        console.log(`➡️ Forwarding answer from teacher ${connectionId} to student ${targetConnId} (requested ${data.target})`);
        targetConn.ws.send(JSON.stringify({
          type: 'answer',
          answer: data.answer,
          from: connectionId
        }));
      } else {
        console.log(`⚠️ Cannot send answer to ${data.target}: peer not found or connection closed`);
      }
      
      // ALSO forward to broadcast WebSocket if student is connected there
      // Use deviceId from targetConn, not connectionId
      const targetDeviceId = targetConn ? targetConn.deviceId : null;
      this.forwardToBroadcastWebSocket(connection.roomId, {
        type: 'answer',
        answer: data.answer,
        from: connectionId,
        target: data.target,
        sessionId: data.sessionId || connection.roomId
      }, 'student', targetDeviceId);
    }
  }

  handleIceCandidate(connectionId, data) {
    const connection = this.connections.get(connectionId);
    const room = this.rooms.get(connection.roomId);
    
    if (connection.type === 'teacher') {
      // Teacher sending ICE candidate. If target provided, send to that student only.
      if (data.target) {
        let targetConnId = this.resolveTargetConnection(data.target, connection.roomId);
        const targetConn = this.connections.get(targetConnId);
        if (targetConn && targetConn.ws.readyState === WebSocket.OPEN) {
          console.log(`➡️ Forwarding ICE candidate from teacher ${connectionId} to student ${targetConnId} (requested ${data.target})`);
          targetConn.ws.send(JSON.stringify({ type: 'ice-candidate', candidate: data.candidate, from: connectionId }));
        } else {
          console.log(`⚠️ Cannot send ICE to ${data.target}: peer not found or connection closed`);
        }
        
        // ALSO forward to broadcast WebSocket if student is connected there
        // Use deviceId from targetConn, not connectionId
        const targetDeviceId = targetConn ? targetConn.deviceId : null;
        this.forwardToBroadcastWebSocket(connection.roomId, {
          type: 'ice-candidate',
          candidate: data.candidate,
          from: connectionId,
          target: data.target,
          sessionId: data.sessionId || connection.roomId
        }, 'student', targetDeviceId);
      } else {
        room.students.forEach(studentId => {
          const studentConn = this.connections.get(studentId);
          console.log(`➡️ Broadcasting ICE candidate from teacher ${connectionId} to student ${studentId}`);
          if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
            studentConn.ws.send(JSON.stringify({ type: 'ice-candidate', candidate: data.candidate, from: connectionId }));
          } else {
            console.log(`⚠️ Cannot send ICE to ${studentId}: peer not found or connection closed`);
          }
        });
        
        // ALSO broadcast to all students on broadcast WebSocket
        this.forwardToBroadcastWebSocket(connection.roomId, {
          type: 'ice-candidate',
          candidate: data.candidate,
          from: connectionId,
          sessionId: data.sessionId || connection.roomId
        }, 'student');
      }
    } else {
      // Student sending ICE candidate to teacher
      if (room.teacher) {
        const teacherConn = this.connections.get(room.teacher);
        if (teacherConn && teacherConn.ws.readyState === WebSocket.OPEN) {
          console.log(`➡️ Forwarding ICE candidate from student ${connectionId} to teacher ${room.teacher}`);
          teacherConn.ws.send(JSON.stringify({ type: 'ice-candidate', candidate: data.candidate, from: connectionId }));
        } else {
          console.log(`⚠️ Cannot forward ICE to teacher ${room.teacher}: teacher not connected`);
        }
        
        // ALSO forward to broadcast WebSocket if teacher is connected there
        this.forwardToBroadcastWebSocket(connection.roomId, {
          type: 'ice-candidate',
          candidate: data.candidate,
          from: connectionId,
          sessionId: data.sessionId || connection.roomId
        }, 'teacher');
      }
    }
  }

  handleBroadcastStart(connectionId, data) {
    const connection = this.connections.get(connectionId);
    const room = this.rooms.get(connection.roomId);
    
    if (connection && connection.type === 'teacher') {
      // Notify all students that broadcast is starting
      room.students.forEach(studentId => {
        const studentConn = this.connections.get(studentId);
        if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
          studentConn.ws.send(JSON.stringify({
            type: 'broadcast-start',
            roomId: connection.roomId,
            config: data.config
          }));
        }
      });
      console.log(`📺 Broadcast started in room ${connection.roomId}`);
      // Also expose a room-level state for external controllers
      try { this.rooms.get(connection.roomId).broadcastActive = true; } catch (e) {}
    }
  }

  handleBroadcastStop(connectionId, data) {
    const connection = this.connections.get(connectionId);
    const room = this.rooms.get(connection.roomId);
    
    if (connection && connection.type === 'teacher') {
      // Notify all students that broadcast is stopping
      room.students.forEach(studentId => {
        const studentConn = this.connections.get(studentId);
        if (studentConn && studentConn.ws.readyState === WebSocket.OPEN) {
          studentConn.ws.send(JSON.stringify({
            type: 'broadcast-stop',
            roomId: connection.roomId
          }));
        }
      });
      console.log(`📺 Broadcast stopped in room ${connection.roomId}`);
      try { this.rooms.get(connection.roomId).broadcastActive = false; } catch (e) {}
    }
  }

  // Handle screen data frames from teacher - relay to all students
  handleScreenData(connectionId, data) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;
    
    const room = this.rooms.get(connection.roomId);
    if (!room) return;
    
    // Only teachers can send screen data
    if (connection.type !== 'teacher') {
      console.warn(`⚠️ Non-teacher ${connectionId} tried to send screen-data`);
      return;
    }
    
    const roomId = connection.roomId;
    
    // Check frame rate limiting
    if (!frameOptimizer.shouldSendFrame(roomId)) {
      return; // Skip this frame - too fast
    }
    
    // Relay to all connected students with backpressure handling
    const message = JSON.stringify({
      type: 'screen-data',
      data: data.data,
      timestamp: data.timestamp || Date.now(),
      frameNumber: data.frameNumber
    });
    
    const messageBytes = Buffer.byteLength(message);
    let sentCount = 0;
    let skippedCount = 0;
    
    room.students.forEach(studentId => {
      const studentConn = this.connections.get(studentId);
      if (!studentConn || studentConn.ws.readyState !== WebSocket.OPEN) return;
      
      // Check connection health using ConnectionManager
      if (!connectionManager.isConnectionHealthy(studentId)) {
        frameOptimizer.trackSkippedFrame(roomId, studentId);
        skippedCount++;
        return;
      }
      
      try {
        studentConn.ws.send(message);
        connectionManager.trackMessageSent(studentId, messageBytes);
        sentCount++;
      } catch (err) {
        console.warn(`⚠️ Failed to send frame to student ${studentId}:`, err.message);
      }
    });
    
    // Log frame relay periodically (every 100 frames to avoid spam)
    if (data.frameNumber && data.frameNumber % 100 === 0) {
      console.log(`📺 Frame ${data.frameNumber} relayed to ${sentCount} students (${skippedCount} skipped) in room ${roomId}`);
    }
  }

  handleDisconnect(connectionId) {
    const connection = this.connections.get(connectionId);
    if (!connection) return;

    const { roomId, type } = connection;
    const room = this.rooms.get(roomId);
    
    if (room) {
      if (type === 'teacher') {
        room.teacher = null;
        console.log(`👨‍🏫 Teacher left room ${roomId}`);
        // If a broadcast was active, schedule cleanup after TTL to allow reconnection
        try {
          if (room.broadcastActive) {
              // Do not schedule long-running auto-end timers during tests
              if (process.env.NODE_ENV === 'test') {
                // Mark broadcast inactive immediately in test environment to avoid timers
                try { room.broadcastActive = false; } catch (e) {}
              } else {
                const timeout = setTimeout(async () => {
              try {
                const Broadcast = require('./models/Broadcast');
                const b = await Broadcast.findOne({ roomId, state: { $in: ['connecting', 'live'] } }).sort({ createdAt: -1 });
                if (b) {
                  b.state = 'ended';
                  b.endedAt = new Date();
                  await b.save();
                  console.log(`🧹 Auto-ended broadcast ${b.broadcastId} for room ${roomId} after teacher disconnect`);
                }
                // Release in-memory lock if controller provided it
                try { const bc = require('./controllers/broadcastController'); bc._locks.delete(roomId); } catch (e) {}
                room.broadcastActive = false;
              } catch (e) { console.error('Error during broadcast auto-end', e); }
                }, 30 * 1000);
                global._broadcastDisconnectTimers.set(roomId, timeout);
              }
          }
        } catch (e) {}
      } else {
        room.students = room.students.filter(id => id !== connectionId);
        console.log(`👨‍🎓 Student left room ${roomId} (${room.students.length} students remaining)`);
        // Notify teacher that a student left so teacher UI can update viewer counts
        try {
          if (room.teacher) {
            const teacherConn = this.connections.get(room.teacher);
            if (teacherConn && teacherConn.ws.readyState === WebSocket.OPEN) {
              teacherConn.ws.send(JSON.stringify({ type: 'student_left', from: connectionId, deviceId: connection.deviceId, roomId }));
            }
          }
        } catch (e) { console.warn('Error notifying teacher of student_left', e); }
      }
      
      // Clean up empty rooms
      if (!room.teacher && room.students.length === 0) {
        this.rooms.delete(roomId);
        console.log(`🧹 Cleaned up empty room ${roomId}`);
      }
    }
    
    this.connections.delete(connectionId);
  }

  // Public methods
  getRoomInfo(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    
    return {
      roomId,
      hasTeacher: !!room.teacher,
      studentCount: room.students.length,
      connections: {
        teacher: room.teacher,
        students: room.students
      }
    };
  }

  getActiveRooms() {
    const rooms = [];
    for (const [roomId, room] of this.rooms) {
      rooms.push({
        roomId,
        hasTeacher: !!room.teacher,
        studentCount: room.students.length
      });
    }
    return rooms;
  }

  forceStopRoom(roomId) {
    const room = this.rooms.get(roomId);
    if (!room) return;

    // Notify all connections in the room
    const allConnections = [room.teacher, ...room.students].filter(Boolean);
    allConnections.forEach(connectionId => {
      const conn = this.connections.get(connectionId);
      if (conn && conn.ws.readyState === WebSocket.OPEN) {
        conn.ws.send(JSON.stringify({
          type: 'room-force-stop',
          roomId
        }));
      }
    });

    // Clean up room
    this.rooms.delete(roomId);
    console.log(`🛑 Force stopped room ${roomId}`);
  }
}

module.exports = WebRTCSignalingServer;