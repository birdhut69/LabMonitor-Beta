/**
 * Web Terminal Service
 * Secure PTY-based terminal for remote device access
 * Uses WebSocket for real-time communication with xterm.js frontend
 */

const WebSocket = require('ws');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');
const Log = require('../models/Log');

class WebTerminalService {
  constructor() {
    this.sessions = new Map(); // sessionId -> session data
    this.deviceSessions = new Map(); // deviceId -> Set of sessionIds
    this.maxSessionDuration = parseInt(process.env.TERMINAL_MAX_DURATION) || 30 * 60 * 1000; // 30 min default
    this.maxSessionsPerDevice = 2;
    this.idleTimeout = 5 * 60 * 1000; // 5 minutes idle timeout
  }

  /**
   * Initialize WebSocket server for terminal connections
   * @param {WebSocket.Server} wss - WebSocket server instance
   */
  initialize(wss) {
    this.wss = wss;
    logger.info('WebTerminalService initialized');
  }

  /**
   * Create a new terminal session
   * @param {Object} options - Session options
   * @returns {Object} Session info
   */
  async createSession(options) {
    const {
      userId,
      username,
      deviceId,
      deviceName,
      organizationId,
      shell = 'default',
      cols = 80,
      rows = 24
    } = options;

    // Check max sessions per device
    const existingSessions = this.deviceSessions.get(deviceId) || new Set();
    if (existingSessions.size >= this.maxSessionsPerDevice) {
      throw new Error(`Maximum sessions (${this.maxSessionsPerDevice}) reached for this device`);
    }

    const sessionId = uuidv4();
    const session = {
      id: sessionId,
      userId,
      username,
      deviceId,
      deviceName,
      organizationId,
      shell,
      cols,
      rows,
      status: 'pending', // pending, connected, active, closed
      createdAt: new Date(),
      lastActivity: new Date(),
      adminWs: null, // WebSocket from admin dashboard
      agentWs: null, // Reference to agent connection
      buffer: [], // Buffer for commands while connecting
      inputBuffer: '', // Current input buffer for logging
      auditLog: [],
      idleTimer: null,
      durationTimer: null
    };

    this.sessions.set(sessionId, session);

    // Track sessions per device
    if (!this.deviceSessions.has(deviceId)) {
      this.deviceSessions.set(deviceId, new Set());
    }
    this.deviceSessions.get(deviceId).add(sessionId);

    // Set max duration timer
    session.durationTimer = setTimeout(() => {
      this.closeSession(sessionId, 'Session duration limit reached');
    }, this.maxSessionDuration);

    // Log session creation
    await Log.create({
      type: 'terminal_session',
      level: 'info',
      message: `Terminal session created for ${deviceName}`,
      deviceId,
      details: { sessionId, userId, username },
      organizationId
    });

    logger.info(`Terminal session created: ${sessionId} for device ${deviceId} by ${username}`);

    return {
      sessionId,
      deviceId,
      deviceName,
      expiresAt: new Date(Date.now() + this.maxSessionDuration)
    };
  }

  /**
   * Handle admin dashboard WebSocket connection
   * @param {WebSocket} ws - Admin WebSocket connection
   * @param {string} sessionId - Session ID
   */
  handleAdminConnection(ws, sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) {
      ws.send(JSON.stringify({ type: 'error', message: 'Session not found' }));
      ws.close();
      return;
    }

    if (session.adminWs) {
      ws.send(JSON.stringify({ type: 'error', message: 'Session already has an admin connection' }));
      ws.close();
      return;
    }

    session.adminWs = ws;
    session.status = 'connected';
    this.resetIdleTimer(session);

    // Notify admin of connection status
    ws.send(JSON.stringify({
      type: 'connected',
      sessionId,
      deviceId: session.deviceId,
      deviceName: session.deviceName
    }));

    // Handle messages from admin
    ws.on('message', (data) => {
      try {
        const message = JSON.parse(data.toString());
        this.handleAdminMessage(session, message);
      } catch (error) {
        logger.error('Error handling admin terminal message:', error);
      }
    });

    ws.on('close', () => {
      this.closeSession(sessionId, 'Admin disconnected');
    });

    ws.on('error', (error) => {
      logger.error(`Admin terminal WebSocket error: ${error.message}`);
      this.closeSession(sessionId, 'Connection error');
    });

    // Request agent to start PTY
    this.requestAgentTerminal(session);
  }

  /**
   * Handle messages from admin
   */
  handleAdminMessage(session, message) {
    this.resetIdleTimer(session);
    session.lastActivity = new Date();

    switch (message.type) {
      case 'input':
        // Forward input to agent
        this.sendToAgent(session, {
          type: 'terminal_input',
          sessionId: session.id,
          data: message.data
        });

        // Track input for audit (don't log passwords)
        if (!message.data.includes('\x1b')) { // Skip control sequences
          session.inputBuffer += message.data;
          if (message.data.includes('\r') || message.data.includes('\n')) {
            // Log command on enter
            const command = session.inputBuffer.trim();
            if (command && !this.isPasswordPrompt(session.lastOutput)) {
              session.auditLog.push({
                type: 'command',
                data: command,
                timestamp: new Date()
              });
            }
            session.inputBuffer = '';
          }
        }
        break;

      case 'resize':
        session.cols = message.cols;
        session.rows = message.rows;
        this.sendToAgent(session, {
          type: 'terminal_resize',
          sessionId: session.id,
          cols: message.cols,
          rows: message.rows
        });
        break;

      case 'ping':
        session.adminWs?.send(JSON.stringify({ type: 'pong' }));
        break;

      default:
        logger.warn(`Unknown admin terminal message type: ${message.type}`);
    }
  }

  /**
   * Handle output from agent
   */
  handleAgentOutput(sessionId, data) {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.lastOutput = data;
    session.lastActivity = new Date();
    this.resetIdleTimer(session);

    // Forward to admin
    if (session.adminWs?.readyState === WebSocket.OPEN) {
      session.adminWs.send(JSON.stringify({
        type: 'output',
        data
      }));
    }

    // Log output for audit (truncated)
    session.auditLog.push({
      type: 'output',
      data: data.substring(0, 500),
      timestamp: new Date()
    });
  }

  /**
   * Handle agent terminal ready
   */
  handleAgentReady(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.status = 'active';

    // Flush buffered commands
    for (const cmd of session.buffer) {
      this.sendToAgent(session, cmd);
    }
    session.buffer = [];

    // Notify admin
    if (session.adminWs?.readyState === WebSocket.OPEN) {
      session.adminWs.send(JSON.stringify({
        type: 'ready',
        message: 'Terminal ready'
      }));
    }

    logger.info(`Terminal session ${sessionId} is now active`);
  }

  /**
   * Handle agent terminal error
   */
  handleAgentError(sessionId, error) {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    logger.error(`Terminal session ${sessionId} error: ${error}`);

    if (session.adminWs?.readyState === WebSocket.OPEN) {
      session.adminWs.send(JSON.stringify({
        type: 'error',
        message: error
      }));
    }

    this.closeSession(sessionId, `Agent error: ${error}`);
  }

  /**
   * Request agent to start terminal
   */
  requestAgentTerminal(session) {
    const wsServer = require('../websocket-server');
    
    wsServer.sendToDevice(session.deviceId, {
      type: 'terminal_start',
      sessionId: session.id,
      shell: session.shell,
      cols: session.cols,
      rows: session.rows
    }).then(sent => {
      if (!sent) {
        this.closeSession(session.id, 'Failed to connect to device');
      }
    }).catch(err => {
      this.closeSession(session.id, `Connection error: ${err.message}`);
    });
  }

  /**
   * Send message to agent
   */
  sendToAgent(session, message) {
    if (session.status !== 'active') {
      session.buffer.push(message);
      return;
    }

    const wsServer = require('../websocket-server');
    wsServer.sendToDevice(session.deviceId, message).catch(err => {
      logger.error(`Failed to send to agent: ${err.message}`);
    });
  }

  /**
   * Close terminal session
   */
  async closeSession(sessionId, reason = 'Session closed') {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    logger.info(`Closing terminal session ${sessionId}: ${reason}`);

    // Clear timers
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (session.durationTimer) clearTimeout(session.durationTimer);

    // Notify agent to close PTY
    try {
      const wsServer = require('../websocket-server');
      await wsServer.sendToDevice(session.deviceId, {
        type: 'terminal_close',
        sessionId
      });
    } catch (error) {
      // Ignore errors when closing
    }

    // Notify admin
    if (session.adminWs?.readyState === WebSocket.OPEN) {
      session.adminWs.send(JSON.stringify({
        type: 'closed',
        reason
      }));
      session.adminWs.close();
    }

    // Save audit log
    await this.saveAuditLog(session, reason);

    // Clean up
    this.sessions.delete(sessionId);
    const deviceSessions = this.deviceSessions.get(session.deviceId);
    if (deviceSessions) {
      deviceSessions.delete(sessionId);
      if (deviceSessions.size === 0) {
        this.deviceSessions.delete(session.deviceId);
      }
    }
  }

  /**
   * Save session audit log
   */
  async saveAuditLog(session, closeReason) {
    try {
      const duration = Date.now() - session.createdAt.getTime();

      await Log.create({
        type: 'terminal_session',
        level: 'info',
        message: `Terminal session ended: ${closeReason}`,
        deviceId: session.deviceId,
        details: {
          sessionId: session.id,
          userId: session.userId,
          username: session.username,
          duration,
          durationMinutes: Math.round(duration / 60000),
          commandCount: session.auditLog.filter(l => l.type === 'command').length,
          auditLog: session.auditLog.slice(-100) // Keep last 100 entries
        },
        organizationId: session.organizationId
      });
    } catch (error) {
      logger.error('Failed to save terminal audit log:', error);
    }
  }

  /**
   * Reset idle timer
   */
  resetIdleTimer(session) {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer);
    }
    session.idleTimer = setTimeout(() => {
      this.closeSession(session.id, 'Session idle timeout');
    }, this.idleTimeout);
  }

  /**
   * Check if last output was a password prompt
   */
  isPasswordPrompt(output) {
    if (!output) return false;
    const lower = output.toLowerCase();
    return lower.includes('password:') ||
           lower.includes('password for') ||
           lower.includes('enter password') ||
           lower.includes('sudo');
  }

  /**
   * Get session info
   */
  getSession(sessionId) {
    return this.sessions.get(sessionId);
  }

  /**
   * Get active sessions for a device
   */
  getDeviceSessions(deviceId) {
    const sessionIds = this.deviceSessions.get(deviceId) || new Set();
    return Array.from(sessionIds).map(id => {
      const session = this.sessions.get(id);
      return session ? {
        id: session.id,
        username: session.username,
        status: session.status,
        createdAt: session.createdAt,
        lastActivity: session.lastActivity
      } : null;
    }).filter(Boolean);
  }

  /**
   * Get all active sessions for organization
   */
  getOrganizationSessions(organizationId) {
    const sessions = [];
    for (const [_, session] of this.sessions) {
      if (session.organizationId?.toString() === organizationId.toString()) {
        sessions.push({
          id: session.id,
          deviceId: session.deviceId,
          deviceName: session.deviceName,
          username: session.username,
          status: session.status,
          createdAt: session.createdAt,
          lastActivity: session.lastActivity
        });
      }
    }
    return sessions;
  }

  /**
   * Force close all sessions for a device
   */
  async closeAllDeviceSessions(deviceId, reason = 'Device disconnected') {
    const sessionIds = this.deviceSessions.get(deviceId);
    if (!sessionIds) return;

    for (const sessionId of sessionIds) {
      await this.closeSession(sessionId, reason);
    }
  }
}

module.exports = new WebTerminalService();
