'use strict';

/**
 * Circuit Breaker — Prevents cascading failures by tracking error rates
 * and temporarily disabling operations that are failing repeatedly.
 *
 * States:
 *   CLOSED   → Normal operation (requests pass through)
 *   OPEN     → Failing (requests rejected immediately)
 *   HALF_OPEN → Testing recovery (limited requests allowed)
 *
 * Usage:
 *   const breaker = new CircuitBreaker('mongodb', { failureThreshold: 5 });
 *   const result = await breaker.execute(() => db.find(...));
 */

const EventEmitter = require('events');

const STATE = { CLOSED: 'closed', OPEN: 'open', HALF_OPEN: 'half_open' };

class CircuitBreaker extends EventEmitter {
  /**
   * @param {string} name - Identifier for this breaker (for logging)
   * @param {Object} options
   * @param {number} options.failureThreshold - Failures before opening (default: 5)
   * @param {number} options.resetTimeoutMs - Time in OPEN before trying HALF_OPEN (default: 30000)
   * @param {number} options.halfOpenMax - Max concurrent requests in HALF_OPEN (default: 1)
   * @param {number} options.monitorWindowMs - Rolling window for failure count (default: 60000)
   */
  constructor(name, options = {}) {
    super();
    this.name = name;
    this.failureThreshold = options.failureThreshold || 5;
    this.resetTimeoutMs = options.resetTimeoutMs || 30000;
    this.halfOpenMax = options.halfOpenMax || 1;
    this.monitorWindowMs = options.monitorWindowMs || 60000;

    this.state = STATE.CLOSED;
    this.failures = [];       // timestamps of recent failures
    this.successes = 0;
    this.halfOpenAttempts = 0;
    this._resetTimer = null;
    this.stats = { totalCalls: 0, totalFailures: 0, totalRejected: 0, totalSuccess: 0, lastFailure: null, lastSuccess: null };
  }

  /**
   * Execute a function through the circuit breaker.
   * @param {Function} fn - Async function to execute
   * @param {*} fallback - Value to return when circuit is open (optional)
   * @returns {Promise<*>}
   */
  async execute(fn, fallback = undefined) {
    this.stats.totalCalls++;

    if (this.state === STATE.OPEN) {
      this.stats.totalRejected++;
      if (fallback !== undefined) return fallback;
      const err = new Error(`Circuit breaker [${this.name}] is OPEN — request rejected`);
      err.code = 'CIRCUIT_OPEN';
      throw err;
    }

    if (this.state === STATE.HALF_OPEN && this.halfOpenAttempts >= this.halfOpenMax) {
      this.stats.totalRejected++;
      if (fallback !== undefined) return fallback;
      const err = new Error(`Circuit breaker [${this.name}] is HALF_OPEN — max attempts reached`);
      err.code = 'CIRCUIT_HALF_OPEN';
      throw err;
    }

    if (this.state === STATE.HALF_OPEN) {
      this.halfOpenAttempts++;
    }

    try {
      const result = await fn();
      this._onSuccess();
      return result;
    } catch (err) {
      this._onFailure(err);
      throw err;
    }
  }

  _onSuccess() {
    this.stats.totalSuccess++;
    this.stats.lastSuccess = Date.now();
    this.successes++;

    if (this.state === STATE.HALF_OPEN) {
      // Recovery confirmed — close the circuit
      this._setState(STATE.CLOSED);
      this.failures = [];
      this.successes = 0;
      this.halfOpenAttempts = 0;
    }
  }

  _onFailure(err) {
    const now = Date.now();
    this.stats.totalFailures++;
    this.stats.lastFailure = now;
    this.failures.push(now);

    // Prune old failures outside monitoring window
    const cutoff = now - this.monitorWindowMs;
    this.failures = this.failures.filter(t => t > cutoff);

    if (this.state === STATE.HALF_OPEN) {
      // Failed during recovery test — reopen
      this._setState(STATE.OPEN);
      this._scheduleReset();
      return;
    }

    if (this.state === STATE.CLOSED && this.failures.length >= this.failureThreshold) {
      this._setState(STATE.OPEN);
      this._scheduleReset();
    }
  }

  _scheduleReset() {
    if (this._resetTimer) clearTimeout(this._resetTimer);
    this._resetTimer = setTimeout(() => {
      this._setState(STATE.HALF_OPEN);
      this.halfOpenAttempts = 0;
    }, this.resetTimeoutMs);
    if (this._resetTimer.unref) this._resetTimer.unref();
  }

  _setState(newState) {
    const old = this.state;
    this.state = newState;
    if (old !== newState) {
      this.emit('stateChange', { name: this.name, from: old, to: newState });
    }
  }

  /** Check if requests can pass through */
  isAvailable() {
    return this.state !== STATE.OPEN;
  }

  getStats() {
    return { name: this.name, state: this.state, ...this.stats, recentFailures: this.failures.length };
  }

  destroy() {
    if (this._resetTimer) clearTimeout(this._resetTimer);
    this.removeAllListeners();
  }
}

// Shared instances for common services
const breakers = {};

function getBreaker(name, options) {
  if (!breakers[name]) {
    breakers[name] = new CircuitBreaker(name, options);
  }
  return breakers[name];
}

function getAllStats() {
  const stats = {};
  for (const [name, breaker] of Object.entries(breakers)) {
    stats[name] = breaker.getStats();
  }
  return stats;
}

module.exports = { CircuitBreaker, getBreaker, getAllStats, STATE };
