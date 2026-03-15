/**
 * Memory Manager - Track and manage memory usage
 */

class MemoryManager {
  constructor() {
    this.timers = new Map();
    this.intervals = new Map();
    this.websockets = new Map();
    this.monitoring = false;
    this.thresholds = {
      warning: 200 * 1024 * 1024, // 200MB
      critical: 400 * 1024 * 1024  // 400MB
    };
  }

  /**
   * Start monitoring memory usage
   * @param {number} interval - Check interval in ms
   */
  startMonitoring(interval = 60000) {
    if (this.monitoring) return;

    this.monitoring = true;
    this.monitorInterval = setInterval(() => {
      const usage = process.memoryUsage();
      const heapUsed = usage.heapUsed;
      const rss = usage.rss;

      console.log(`[MemoryManager] Heap: ${(heapUsed / 1024 / 1024).toFixed(2)}MB, RSS: ${(rss / 1024 / 1024).toFixed(2)}MB`);

      if (heapUsed > this.thresholds.critical) {
        console.warn(`[MemoryManager] ⚠️ CRITICAL memory usage: ${(heapUsed / 1024 / 1024).toFixed(2)}MB`);
        this.forceCleanup();
      } else if (heapUsed > this.thresholds.warning) {
        console.warn(`[MemoryManager] ⚠️ High memory usage: ${(heapUsed / 1024 / 1024).toFixed(2)}MB`);
        this.cleanup();
      }
    }, interval);
  }

  /**
   * Stop monitoring
   */
  stopMonitoring() {
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
    this.monitoring = false;
  }

  /**
   * Register a timer
   * @param {string} id - Timer identifier
   * @param {any} timer - Timer handle
   */
  registerTimer(id, timer) {
    if (this.timers.has(id)) {
      console.warn(`[MemoryManager] Timer '${id}' already registered, clearing old one`);
      clearTimeout(this.timers.get(id));
    }
    this.timers.set(id, timer);
  }

  /**
   * Clear a timer
   * @param {string} id - Timer identifier
   */
  clearTimer(id) {
    if (this.timers.has(id)) {
      clearTimeout(this.timers.get(id));
      this.timers.delete(id);
    }
  }

  /**
   * Register an interval
   * @param {string} id - Interval identifier
   * @param {any} interval - Interval handle
   */
  registerInterval(id, interval) {
    if (this.intervals.has(id)) {
      console.warn(`[MemoryManager] Interval '${id}' already registered, clearing old one`);
      clearInterval(this.intervals.get(id));
    }
    this.intervals.set(id, interval);
  }

  /**
   * Clear an interval
   * @param {string} id - Interval identifier
   */
  clearInterval(id) {
    if (this.intervals.has(id)) {
      clearInterval(this.intervals.get(id));
      this.intervals.delete(id);
    }
  }

  /**
   * Register a WebSocket
   * @param {string} id - WebSocket identifier
   * @param {WebSocket} ws - WebSocket instance
   */
  registerWebSocket(id, ws) {
    if (this.websockets.has(id)) {
      console.warn(`[MemoryManager] WebSocket '${id}' already registered, closing old one`);
      const oldWs = this.websockets.get(id);
      try {
        oldWs.close();
      } catch (e) {
        console.error(`[MemoryManager] Error closing old WebSocket:`, e);
      }
    }
    this.websockets.set(id, ws);
  }

  /**
   * Close and unregister a WebSocket
   * @param {string} id - WebSocket identifier
   */
  closeWebSocket(id) {
    if (this.websockets.has(id)) {
      const ws = this.websockets.get(id);
      try {
        if (ws.readyState === 1) { // OPEN
          ws.close();
        }
      } catch (e) {
        console.error(`[MemoryManager] Error closing WebSocket '${id}':`, e);
      }
      this.websockets.delete(id);
    }
  }

  /**
   * Cleanup resources
   */
  cleanup() {
    console.log('[MemoryManager] Running cleanup...');

    // Close stale WebSockets
    this.websockets.forEach((ws, id) => {
      if (ws.readyState === 3) { // CLOSED
        this.websockets.delete(id);
      }
    });

    // Suggest garbage collection
    if (global.gc) {
      global.gc();
      console.log('[MemoryManager] Garbage collection triggered');
    }
  }

  /**
   * Force cleanup (more aggressive but SAFE — only cleans stale resources)
   * Previously this destroyed ALL timers/intervals/WebSockets, which broke
   * heartbeats, reconnect logic, exam watchdog, and other critical features.
   */
  forceCleanup() {
    console.log('[MemoryManager] Running FORCE cleanup...');

    // Only clear timers/intervals that are explicitly marked as non-critical
    // or are stale. Keep essential ones alive.
    // Clean up CLOSED WebSockets only (don't close OPEN ones — that breaks the agent)
    this.websockets.forEach((ws, id) => {
      if (ws.readyState === 3) { // CLOSED
        this.websockets.delete(id);
      }
    });

    // Force garbage collection multiple times
    if (global.gc) {
      for (let i = 0; i < 3; i++) {
        global.gc();
      }
      console.log('[MemoryManager] Multiple GC cycles triggered');
    }

    // Log current state for diagnostics
    const usage = process.memoryUsage();
    console.log(`[MemoryManager] After force cleanup — Heap: ${(usage.heapUsed / 1024 / 1024).toFixed(2)}MB, Active timers: ${this.timers.size}, intervals: ${this.intervals.size}, websockets: ${this.websockets.size}`);
  }

  /**
   * Destructive cleanup — ONLY call on process shutdown.
   * Clears ALL managed resources. Not safe during normal operation.
   */
  destroyAll() {
    console.log('[MemoryManager] Destroying ALL managed resources...');

    this.timers.forEach((timer, id) => {
      clearTimeout(timer);
    });
    this.timers.clear();

    this.intervals.forEach((interval, id) => {
      clearInterval(interval);
    });
    this.intervals.clear();

    this.websockets.forEach((ws, id) => {
      try { ws.close(); } catch (e) {}
    });
    this.websockets.clear();

    if (global.gc) {
      for (let i = 0; i < 3; i++) {
        global.gc();
      }
    }
  }

  /**
   * Get current memory usage
   * @returns {Object}
   */
  getMemoryUsage() {
    const usage = process.memoryUsage();
    return {
      heapUsed: usage.heapUsed,
      heapTotal: usage.heapTotal,
      rss: usage.rss,
      external: usage.external,
      heapUsedMB: (usage.heapUsed / 1024 / 1024).toFixed(2),
      rssMB: (usage.rss / 1024 / 1024).toFixed(2),
      timers: this.timers.size,
      intervals: this.intervals.size,
      websockets: this.websockets.size
    };
  }

  /**
   * Get stats
   * @returns {Object}
   */
  getStats() {
    return {
      monitoring: this.monitoring,
      timers: this.timers.size,
      intervals: this.intervals.size,
      websockets: this.websockets.size,
      memory: this.getMemoryUsage()
    };
  }

  /**
   * Cleanup all resources on shutdown
   */
  shutdown() {
    console.log('[MemoryManager] Shutting down...');
    this.stopMonitoring();
    this.destroyAll();
  }
}

// Singleton instance
const memoryManager = new MemoryManager();

// NOTE: Don't auto-start monitoring on require(). Let the main app call
// startMonitoring() after initialization to avoid premature forceCleanup
// during startup when heap is temporarily high.

module.exports = memoryManager;
