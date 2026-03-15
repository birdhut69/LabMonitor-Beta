'use strict';

const logger = require('./logger');

/**
 * SSEThrottle - Throttles SSE broadcasts per device to prevent flooding
 * dashboard clients when many devices send rapid updates.
 *
 * At 50 devices with ~10s heartbeat intervals, without throttling each
 * status/heartbeat update triggers an SSE push to ALL subscribers.
 * With both heartbeat AND status endpoints firing, a single device can
 * generate 2+ SSE pushes per cycle.
 *
 * This throttle ensures max 1 SSE push per device per minIntervalMs.
 * If an update arrives during the cooldown, it's queued and sent when
 * the cooldown expires (so the latest data is always delivered).
 */
class SSEThrottle {
  /**
   * @param {Object} options
   * @param {number} options.minIntervalMs - Minimum ms between SSE pushes per device (default: 1000)
   * @param {number} options.maxPending - Max pending deferred updates before eviction (default: 500)
   */
  constructor(options = {}) {
    this.minIntervalMs = options.minIntervalMs || 1000;
    this.lastPush = new Map();     // deviceId -> timestamp of last push
    this.pendingUpdates = new Map(); // deviceId -> { data, timer }
    this.maxPending = options.maxPending || 500;
    this.stats = { pushed: 0, throttled: 0, deferred: 0 };
  }

  /**
   * Push an SSE device-update event, throttled per device.
   * @param {string} deviceId - Device identifier
   * @param {string} sseData - Pre-serialized JSON string for the SSE data field
   * @param {Set} subscribers - Set of SSE response streams
   * @returns {boolean} true if pushed immediately, false if throttled/deferred
   */
  throttledPush(deviceId, sseData, subscribers) {
    if (!subscribers || subscribers.size === 0) return false;

    const now = Date.now();
    const deviceKey = String(deviceId);
    const lastTime = this.lastPush.get(deviceKey) || 0;

    if (now - lastTime >= this.minIntervalMs) {
      // Push immediately
      this._broadcast(sseData, subscribers);
      this.lastPush.set(deviceKey, now);
      this.stats.pushed++;

      // Clear any pending deferred update for this device
      const pending = this.pendingUpdates.get(deviceKey);
      if (pending && pending.timer) {
        clearTimeout(pending.timer);
        this.pendingUpdates.delete(deviceKey);
      }
      return true;
    }

    // Throttled: schedule a deferred push with the LATEST data
    this.stats.throttled++;
    const existing = this.pendingUpdates.get(deviceKey);
    if (existing && existing.timer) {
      clearTimeout(existing.timer);
    }

    const delay = this.minIntervalMs - (now - lastTime);
    const timer = setTimeout(() => {
      const p = this.pendingUpdates.get(deviceKey);
      if (p) {
        this._broadcast(p.data, subscribers);
        this.lastPush.set(deviceKey, Date.now());
        this.pendingUpdates.delete(deviceKey);
        this.stats.deferred++;
      }
    }, delay);
    if (timer.unref) timer.unref();

    this.pendingUpdates.set(deviceKey, { data: sseData, timer });

    // Evict oldest if too many pending (prevents memory leak)
    if (this.pendingUpdates.size > this.maxPending) {
      const firstKey = this.pendingUpdates.keys().next().value;
      const first = this.pendingUpdates.get(firstKey);
      if (first && first.timer) clearTimeout(first.timer);
      this.pendingUpdates.delete(firstKey);
    }

    return false;
  }

  /**
   * Write SSE event to all subscriber streams.
   */
  _broadcast(sseData, subscribers) {
    const msg = `event: device-update\ndata: ${sseData}\n\n`;
    for (const resStream of subscribers) {
      try {
        resStream.write(msg);
      } catch (e) {
        // Broken stream — will be cleaned up on close
      }
    }
  }

  /**
   * Remove stale entries from lastPush map (call periodically).
   */
  cleanup() {
    const cutoff = Date.now() - (this.minIntervalMs * 120);
    for (const [key, time] of this.lastPush) {
      if (time < cutoff) this.lastPush.delete(key);
    }
  }

  getStats() {
    return {
      ...this.stats,
      trackedDevices: this.lastPush.size,
      pendingUpdates: this.pendingUpdates.size
    };
  }
}

// Singleton instance
const sseThrottle = new SSEThrottle();

// Periodic cleanup every 5 minutes
const _cleanupTimer = setInterval(() => sseThrottle.cleanup(), 5 * 60 * 1000);
if (_cleanupTimer.unref) _cleanupTimer.unref();

module.exports = { SSEThrottle, sseThrottle };
