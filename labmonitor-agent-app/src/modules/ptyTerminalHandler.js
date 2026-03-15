/**
 * PTY Terminal Handler Module
 * Provides secure PTY-based remote terminal access
 * Handles shell spawning, input/output, and session management
 */

const { EventEmitter } = require('events');
const os = require('os');
const path = require('path');

// Try to load node-pty (may not be available on all platforms)
let pty = null;
try {
  pty = require('node-pty');
} catch (e) {
  console.warn('[PTYHandler] node-pty not available, terminal functionality disabled');
}

class PTYTerminalHandler extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map();
    this.platform = os.platform();
    this.maxSessions = 5;
    this.sessionTimeout = 30 * 60 * 1000; // 30 minutes
    this.available = pty !== null;
    
    // Default shell by platform
    this.defaultShell = this.getDefaultShell();
    
    // Security settings
    this.allowedUsers = new Set(); // Empty = allow all admins
    // WARNING: This blacklist is advisory only. It catches copy-pasted commands but
    // cannot block character-by-character input, shell aliases, encoded commands, or
    // trivial variations (e.g. extra spaces, absolute paths). True protection requires
    // running the shell as a restricted user or in a chroot/sandbox.
    this.restrictedCommands = new Set([
      'rm -rf /',
      'rm -rf /*',
      'rm -rf ~',
      'mkfs',
      'dd if=/dev/zero',
      'dd if=/dev/random',
      ':(){:|:&};:',
      'chmod -R 777 /',
      'format c:',
      'del /f /s /q c:\\*',
      'shred',
      'wipefs',
      '> /dev/sda',
      'mv / /dev/null'
    ]);
    
    // Cleanup interval for stale sessions
    this.cleanupInterval = setInterval(() => this.cleanupStaleSessions(), 60000);
    
    // Track pending session deletion timeouts
    this._pendingDeletions = new Map();
  }

  /**
   * Check if PTY is available
   */
  isAvailable() {
    return this.available;
  }

  /**
   * Get default shell for the platform
   */
  getDefaultShell() {
    if (this.platform === 'win32') {
      return process.env.COMSPEC || 'cmd.exe';
    }
    return process.env.SHELL || '/bin/bash';
  }

  /**
   * Create a new terminal session
   */
  createSession(sessionId, options = {}) {
    if (!this.available) {
      throw new Error('PTY not available on this system');
    }

    if (this.sessions.size >= this.maxSessions) {
      throw new Error('Maximum concurrent sessions reached');
    }

    if (this.sessions.has(sessionId)) {
      throw new Error('Session already exists');
    }

    const {
      shell = this.defaultShell,
      cols = 80,
      rows = 24,
      cwd = os.homedir(),
      env = {},
      userId = null,
      adminId = null
    } = options;

    console.log(`[PTYHandler] Creating session ${sessionId}`);

    // Security check
    if (this.allowedUsers.size > 0 && adminId && !this.allowedUsers.has(adminId)) {
      throw new Error('User not authorized for terminal access');
    }

    // Merge environment
    const sessionEnv = {
      ...process.env,
      ...env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      LABMONITOR_SESSION: sessionId
    };

    // Spawn PTY
    const ptyProcess = pty.spawn(shell, [], {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: sessionEnv,
      handleFlowControl: true
    });

    const session = {
      id: sessionId,
      process: ptyProcess,
      pid: ptyProcess.pid,
      shell,
      cols,
      rows,
      createdAt: Date.now(),
      lastActivity: Date.now(),
      adminId,
      userId,
      outputBuffer: [],
      outputBufferBytes: 0,
      maxBufferBytes: 5 * 1024 * 1024, // 5MB
      maxBufferSize: 10000,
      closed: false
    };

    // Handle PTY output
    ptyProcess.onData((data) => {
      session.lastActivity = Date.now();
      
      const dataBytes = Buffer.byteLength(data, 'utf8');
      
      // Buffer output for replay
      session.outputBuffer.push({
        data,
        timestamp: Date.now()
      });
      session.outputBufferBytes += dataBytes;
      
      // Trim buffer if too large (by count or bytes)
      while (
        (session.outputBuffer.length > session.maxBufferSize || session.outputBufferBytes > session.maxBufferBytes) &&
        session.outputBuffer.length > 1
      ) {
        const removed = session.outputBuffer.shift();
        session.outputBufferBytes -= Buffer.byteLength(removed.data, 'utf8');
      }

      this.emit('output', {
        sessionId,
        data
      });
    });

    // Handle PTY exit
    ptyProcess.onExit(({ exitCode, signal }) => {
      console.log(`[PTYHandler] Session ${sessionId} exited (code: ${exitCode}, signal: ${signal})`);
      session.closed = true;
      session.exitCode = exitCode;
      session.signal = signal;
      
      this.emit('sessionEnded', {
        sessionId,
        exitCode,
        signal
      });

      // Clean up after a delay (track timeout for cleanup)
      const deleteTimeout = setTimeout(() => {
        this.sessions.delete(sessionId);
        this._pendingDeletions.delete(sessionId);
      }, 5000);
      this._pendingDeletions.set(sessionId, deleteTimeout);
    });

    this.sessions.set(sessionId, session);

    this.emit('sessionCreated', {
      sessionId,
      pid: ptyProcess.pid,
      shell
    });

    return {
      sessionId,
      pid: ptyProcess.pid,
      shell,
      cols,
      rows
    };
  }

  /**
   * Write input to a session
   */
  writeToSession(sessionId, data) {
    const session = this.sessions.get(sessionId);
    
    if (!session) {
      throw new Error('Session not found');
    }

    if (session.closed) {
      throw new Error('Session is closed');
    }

    // Security: Check for restricted commands
    if (this.isRestrictedCommand(data)) {
      console.warn(`[PTYHandler] Blocked restricted command in session ${sessionId}`);
      this.emit('securityViolation', {
        sessionId,
        type: 'restricted_command',
        data
      });
      return false;
    }

    session.lastActivity = Date.now();
    session.process.write(data);

    return true;
  }

  /**
   * Resize a session's terminal
   */
  resizeSession(sessionId, cols, rows) {
    const session = this.sessions.get(sessionId);
    
    if (!session) {
      throw new Error('Session not found');
    }

    if (session.closed) {
      throw new Error('Session is closed');
    }

    session.cols = cols;
    session.rows = rows;
    session.process.resize(cols, rows);

    this.emit('sessionResized', { sessionId, cols, rows });

    return true;
  }

  /**
   * Close a session
   */
  closeSession(sessionId, reason = 'User requested') {
    const session = this.sessions.get(sessionId);
    
    if (!session) {
      return false;
    }

    console.log(`[PTYHandler] Closing session ${sessionId}: ${reason}`);

    if (!session.closed) {
      try {
        session.process.kill();
      } catch (e) {
        console.error(`[PTYHandler] Error killing session ${sessionId}:`, e);
      }
    }

    session.closed = true;
    session.closedReason = reason;

    this.emit('sessionClosed', {
      sessionId,
      reason
    });

    // Don't delete immediately - let exit handler clean up
    return true;
  }

  /**
   * Get session info
   */
  getSession(sessionId) {
    const session = this.sessions.get(sessionId);
    
    if (!session) {
      return null;
    }

    return {
      id: session.id,
      pid: session.pid,
      shell: session.shell,
      cols: session.cols,
      rows: session.rows,
      createdAt: session.createdAt,
      lastActivity: session.lastActivity,
      adminId: session.adminId,
      closed: session.closed,
      exitCode: session.exitCode,
      duration: Date.now() - session.createdAt
    };
  }

  /**
   * Get all active sessions
   */
  getActiveSessions() {
    const sessions = [];
    
    for (const [id, session] of this.sessions) {
      if (!session.closed) {
        sessions.push(this.getSession(id));
      }
    }

    return sessions;
  }

  /**
   * Get session output buffer (for replay/reconnection)
   */
  getSessionBuffer(sessionId, since = 0) {
    const session = this.sessions.get(sessionId);
    
    if (!session) {
      return null;
    }

    if (since === 0) {
      return session.outputBuffer.map(b => b.data).join('');
    }

    return session.outputBuffer
      .filter(b => b.timestamp >= since)
      .map(b => b.data)
      .join('');
  }

  /**
   * Check if command is restricted
   */
  isRestrictedCommand(input) {
    const normalized = input.toLowerCase().trim();
    
    for (const restricted of this.restrictedCommands) {
      if (normalized.includes(restricted.toLowerCase())) {
        return true;
      }
    }

    return false;
  }

  /**
   * Add a restricted command pattern
   */
  addRestrictedCommand(command) {
    this.restrictedCommands.add(command);
  }

  /**
   * Remove a restricted command pattern
   */
  removeRestrictedCommand(command) {
    this.restrictedCommands.delete(command);
  }

  /**
   * Set allowed users (empty set = allow all)
   */
  setAllowedUsers(userIds) {
    this.allowedUsers = new Set(userIds);
  }

  /**
   * Clean up stale sessions
   */
  cleanupStaleSessions() {
    const now = Date.now();
    
    for (const [sessionId, session] of this.sessions) {
      // Check for timeout
      if (!session.closed && (now - session.lastActivity > this.sessionTimeout)) {
        console.log(`[PTYHandler] Session ${sessionId} timed out`);
        this.closeSession(sessionId, 'Inactivity timeout');
      }

      // Clean up old closed sessions
      if (session.closed && (now - session.lastActivity > 60000)) {
        this.sessions.delete(sessionId);
      }
    }
  }

  /**
   * Close all sessions
   */
  closeAllSessions(reason = 'System shutdown') {
    for (const [sessionId] of this.sessions) {
      this.closeSession(sessionId, reason);
    }
  }

  /**
   * Get session statistics
   */
  getStats() {
    let active = 0;
    let closed = 0;
    let totalDuration = 0;

    for (const session of this.sessions.values()) {
      if (session.closed) {
        closed++;
      } else {
        active++;
        totalDuration += Date.now() - session.createdAt;
      }
    }

    return {
      active,
      closed,
      total: this.sessions.size,
      maxSessions: this.maxSessions,
      averageActiveDuration: active > 0 ? totalDuration / active : 0,
      available: this.available
    };
  }

  /**
   * Cleanup on module unload
   */
  destroy() {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    // Clear all pending deletion timeouts
    for (const [, timeout] of this._pendingDeletions) {
      clearTimeout(timeout);
    }
    this._pendingDeletions.clear();
    this.closeAllSessions('Module destroyed');
  }
}

module.exports = new PTYTerminalHandler();
