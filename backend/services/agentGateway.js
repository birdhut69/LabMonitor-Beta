const os = require('os');
const { createClient } = require('redis');
const Queue = require('bull');
const ScreenshotWebSocketServer = require('../websocket-server');
const logger = require('../utils/logger');

class AgentGateway extends ScreenshotWebSocketServer {
  constructor(server) {
    super(server);
    this.serverId = process.env.INSTANCE_ID || os.hostname();

    // Setup telemetry queue (Bull) if Redis URL present
    const redisUrl = process.env.REDIS_URL || process.env.REDIS || null;
    if (redisUrl && process.env.REDIS_ENABLED && String(process.env.REDIS_ENABLED).toLowerCase() === 'true') {
      try {
        this.telemetryQueue = new Queue('telemetry-queue', { redis: { url: redisUrl } });
        logger.info('Telemetry queue initialized');
      } catch (e) {
        logger.warn('Failed to initialize telemetry queue', e && e.message ? e.message : e);
      }
    }

    // Setup Redis pub/sub for command routing if enabled
    if (redisUrl && process.env.REDIS_ENABLED && String(process.env.REDIS_ENABLED).toLowerCase() === 'true') {
      this.redisSub = createClient({ url: redisUrl });
      this.redisPub = createClient({ url: redisUrl });
      this.redisSub.on('error', (err) => logger.warn('agentGateway redisSub error', err && err.message ? err.message : err));
      this.redisPub.on('error', (err) => logger.warn('agentGateway redisPub error', err && err.message ? err.message : err));

      (async () => {
        try {
          await this.redisSub.connect();
          await this.redisPub.connect();
          // Subscribe to pattern commands:*
          await this.redisSub.pSubscribe('commands:*', (message, channel) => {
            try {
              const payload = JSON.parse(message);
              // channel like commands:<agentId> or commands:broadcast
              const [, target] = channel.split(':');
              this.routeCommand(target, payload);
            } catch (e) {
              logger.warn('Invalid command message on redis', e && e.message ? e.message : e);
            }
          });
          logger.info('agentGateway subscribed to commands:*');
        } catch (e) {
          logger.warn('Failed to connect redis clients in agentGateway', e && e.message ? e.message : e);
        }
      })().catch(e => logger.warn('agentGateway redis IIFE error', e && e.message ? e.message : e));
    }

    // Hook into WebSocket connections to register agent presence
    this.wss.on('connection', (ws, req) => {
      try {
        const url = new URL(req.url, 'http://localhost');
        const deviceId = url.searchParams.get('deviceId');
        if (!deviceId) return;
        this.registerAgent(deviceId);

        ws.on('close', () => {
          // small delay to allow reconnections to take place
          setTimeout(() => this.unregisterAgentIfGone(deviceId), 1000);
        });
      } catch (e) {}
    });
  }

  async registerAgent(deviceId) {
    try {
      if (!this.redisPub) return;
      const key = `agent:status:${deviceId}`;
      await this.redisPub.hSet(key, { serverId: this.serverId, lastSeen: Date.now().toString() });
      // set a TTL so stale entries expire
      await this.redisPub.expire(key, 60 * 5);
    } catch (e) {
      logger.warn('Failed to register agent in redis', e && e.message ? e.message : e);
    }
  }

  async unregisterAgentIfGone(deviceId) {
    try {
      if (!this.redisPub) return;
      // If we don't have any local sessions for this device, remove key
      if (!this.activeSessions.has(deviceId)) {
        const key = `agent:status:${deviceId}`;
        await this.redisPub.del(key);
      }
    } catch (e) {
      logger.warn('Failed to unregister agent in redis', e && e.message ? e.message : e);
    }
  }

  async routeCommand(target, payload) {
    try {
      if (!target) return;
      if (target === 'broadcast') {
        // forward to all local clients
        for (const [deviceId, session] of this.activeSessions.entries()) {
          for (const ws of session.connections.values()) {
            try { ws.send(JSON.stringify({ protocolVersion: '1.0', type: payload.type || 'command', payload: payload.payload || {} })); } catch (e) {}
          }
        }
        return;
      }

      const session = this.activeSessions.get(target);
      if (!session) return; // not connected here
      for (const ws of session.connections.values()) {
        try { ws.send(JSON.stringify({ protocolVersion: '1.0', type: payload.type || 'command', payload: payload.payload || {} })); } catch (e) {}
      }
    } catch (e) {
      logger.warn('Error routing command to local clients', e && e.message ? e.message : e);
    }
  }

  // override message handler to enforce protocol and queue telemetry
  async handleMessage(deviceId, data, ws) {
    // Accept legacy messages (without protocol wrapper) and forward to parent
    if (!data || typeof data !== 'object') return;

    // If message is legacy (has `type` at top level and no protocolVersion), delegate
    if (data.type && !data.protocolVersion) {
      return super.handleMessage(deviceId, data, ws);
    }

    // Protocol validation for new messages
    if (!data.protocolVersion || !data.type || typeof data.payload === 'undefined') {
      logger.warn({ deviceId }, 'Malformed protocol message received; ignoring');
      return;
    }

    // Handle telemetry messages by queueing
    if (data.type === 'telemetry_update') {
      try {
        if (this.telemetryQueue) {
          await this.telemetryQueue.add({ deviceId, payload: data.payload }, { removeOnComplete: true, removeOnFail: 1000 });
        } else {
          // Fallback: call parent handling for compatibility
          if (data.payload && data.payload.type === 'activity') {
            super.handleMessage(deviceId, { type: 'activity', ...data.payload }, ws);
          }
        }
      } catch (e) {
        logger.warn('Failed to enqueue telemetry', e && e.message ? e.message : e);
      }
      return;
    }

    // For other protocol types, map to legacy types if needed
    // e.g., command_result, screenshot, etc.
    const legacy = { 'command_result': 'command_result', 'screenshot': 'screenshot', 'auth_request': 'auth_request' };
    if (legacy[data.type]) {
      return super.handleMessage(deviceId, { type: legacy[data.type], ...data.payload }, ws);
    }

    // Unrecognized types: ignore
    logger.warn({ deviceId, type: data.type }, 'Unrecognized protocol message type');
  }
}

module.exports = {
  init(server) {
    return new AgentGateway(server);
  }
};
