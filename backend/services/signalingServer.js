const WebSocket = require('ws');
const url = require('url');
const redisPubSub = require('../utils/redisPubSub');
const { validateWsToken } = require('../utils/auth');
const EventEmitter = require('events');
const logger = require('../utils/logger');

class SignalingServer extends EventEmitter {
  constructor(server, opts = {}) {
    super();
    this.server = server;
    this.wss = new WebSocket.Server({ noServer: true });
    // local connections mapping (ephemeral per-process only)
    this.connections = new Map(); // connectionId -> { ws, roomId, deviceId, role }

    this.setup();
    // Listen for inter-node signaling messages
    redisPubSub.emitter.on('signaling', ({ roomId, payload }) => {
      this.handleRemoteSignaling(roomId, payload);
    });
  }

  setup() {
    this.wss.on('connection', async (ws, req) => {
      // Parse query params
      const parsed = url.parse(req.url, true).query || {};
      const roomId = parsed.roomId || parsed.broadcastId;
      const role = parsed.type || parsed.role; // 'teacher'|'student'
      const deviceId = parsed.deviceId || null;

      if (!roomId || !role || !deviceId) {
        ws.close(1008, 'Missing required parameters');
        return;
      }

      // Validate token for student or when provided
      const tokenOk = await validateWsToken(req);
      if (!tokenOk) {
        ws.close(1008, 'Invalid token');
        return;
      }

      const connectionId = `${deviceId}_${Date.now()}_${Math.floor(Math.random()*10000)}`;
      this.connections.set(connectionId, { ws, roomId, deviceId, role });

      ws.send(JSON.stringify({ type: 'connected', connectionId, roomId, role }));

      ws.on('message', (message) => {
        try {
          const data = JSON.parse(message);
          // Validate shape minimally
          if (!data || !data.type) return;

          // Publish to Redis so other nodes can route to their local peers
          const channel = `signaling:${roomId}`;
          const payload = { from: connectionId, deviceId, role, message: data };
          redisPubSub.publishChannel(channel, payload);

          // Also handle locally (so sender instance can route to other local peers)
          this.handleLocalSignaling(connectionId, payload);
        } catch (err) {
          logger.error('Signaling message parse error', err);
        }
      });

      ws.on('close', () => {
        this.connections.delete(connectionId);
      });

      ws.on('error', () => {
        this.connections.delete(connectionId);
      });
    });
  }

  handleLocalSignaling(fromConnectionId, payload) {
    // Route to local connections in the same room (except the sender)
    for (const [connId, info] of this.connections.entries()) {
      if (connId === fromConnectionId) continue;
      if (info.roomId !== payload.message.roomId && info.roomId !== payload.message.sessionId && info.roomId !== payload.roomId) continue;
      try {
        if (info.ws && info.ws.readyState === WebSocket.OPEN) {
          info.ws.send(JSON.stringify({ type: 'signaling', from: payload.from, message: payload.message }));
        }
      } catch (e) {
        logger.error('Error sending local signaling message', e);
      }
    }
  }

  handleRemoteSignaling(roomId, payload) {
    // When receiving from Redis, forward to all local peers in that room
    for (const [connId, info] of this.connections.entries()) {
      if (info.roomId !== roomId) continue;
      try {
        if (info.ws && info.ws.readyState === WebSocket.OPEN) {
          info.ws.send(JSON.stringify({ type: 'signaling', from: payload.from, message: payload.message }));
        }
      } catch (e) {
        logger.error('Error forwarding remote signaling message', e);
      }
    }
  }

  // Helper to allow server upgrade routing to mount this wss
  handleUpgrade(req, socket, head) {
    this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit('connection', ws, req));
  }
}

module.exports = SignalingServer;
