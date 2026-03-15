'use strict';

const logger = require('./logger');

/**
 * HeartbeatBatcher - Collects individual device heartbeat DB writes and
 * flushes them as a single bulkWrite() operation.
 *
 * Without batching, 100 devices sending heartbeats every 10-30s create
 * 3-10 individual findByIdAndUpdate calls/sec. Each requires a round-trip
 * to MongoDB. With bulkWrite, these become 1-2 bulk operations per flush
 * cycle, reducing DB round-trips by ~80-90%.
 *
 * The batcher ensures the LATEST data wins — if a device sends two
 * heartbeats before a flush, only the most recent update is written.
 */
class HeartbeatBatcher {
  /**
   * @param {Object} options
   * @param {number} options.flushIntervalMs - Flush interval (default: 2000ms)
   * @param {number} options.maxBatchSize - Force flush if pending exceeds this (default: 150)
   */
  constructor(options = {}) {
    this.flushIntervalMs = options.flushIntervalMs || 2000;
    this.maxBatchSize = options.maxBatchSize || 150;
    this.pending = new Map(); // deviceId -> { update, callback }
    this.Model = null; // Set lazily
    this.flushTimer = null;
    this.stats = { totalQueued: 0, totalFlushed: 0, totalBatches: 0, errors: 0 };
    this._flushing = false;
    this._startFlushTimer();
  }

  /**
   * Set the Mongoose model for bulkWrite.
   * @param {import('mongoose').Model} model
   */
  setModel(model) {
    this.Model = model;
  }

  /**
   * Queue a heartbeat update for batched writing.
   * Returns the device from the PREVIOUS state (or null). The actual DB write
   * happens asynchronously on next flush. Callers should respond to agents
   * immediately without waiting.
   *
   * @param {string} deviceId - The _id of the device (string or ObjectId)
   * @param {Object} updateData - Fields to $set on the device document
   * @param {Function} [onFlush] - Optional callback(err, result) after bulk write
   */
  queue(deviceId, updateData, onFlush) {
    const key = String(deviceId);
    
    // If already pending, merge (latest wins for each field)
    const existing = this.pending.get(key);
    if (existing) {
      existing.update = { ...existing.update, ...updateData };
      if (onFlush) existing.callback = onFlush;
    } else {
      this.pending.set(key, { update: updateData, callback: onFlush || null });
    }

    this.stats.totalQueued++;

    // Force flush if batch is too large
    if (this.pending.size >= this.maxBatchSize && !this._flushing) {
      this._flush();
    }
  }

  /**
   * Flush all pending heartbeat updates via bulkWrite.
   */
  async _flush() {
    if (this.pending.size === 0 || this._flushing) return;
    if (this._circuitOpen) return; // Circuit breaker: skip flush during backoff
    if (!this.Model) {
      logger.warn('HeartbeatBatcher: Model not set, discarding entries');
      this.pending.clear();
      return;
    }

    this._flushing = true;
    const batch = new Map(this.pending);
    this.pending.clear();

    const operations = [];
    const callbacks = [];

    for (const [deviceId, { update, callback }] of batch) {
      try {
        const mongoose = require('mongoose');
        const filter = mongoose.Types.ObjectId.isValid(deviceId)
          ? { _id: new mongoose.Types.ObjectId(deviceId) }
          : { _id: deviceId };
        
        operations.push({
          updateOne: {
            filter,
            update: { $set: update },
            upsert: false
          }
        });
        if (callback) callbacks.push(callback);
      } catch (e) {
        logger.error({ error: e, deviceId }, 'HeartbeatBatcher: error building operation');
      }
    }

    if (operations.length === 0) {
      this._flushing = false;
      return;
    }

    try {
      const result = await this.Model.bulkWrite(operations, { ordered: false });
      this.stats.totalFlushed += operations.length;
      this.stats.totalBatches++;
      this._consecutiveFailures = 0; // Reset circuit breaker on success
      logger.debug({ count: operations.length, modified: result.modifiedCount }, 'HeartbeatBatcher: flushed');
      
      // Notify callbacks
      for (const cb of callbacks) {
        try { cb(null, result); } catch (e) {}
      }
    } catch (err) {
      this.stats.errors++;
      // Circuit breaker: skip flushes temporarily after consecutive failures
      if (!this._consecutiveFailures) this._consecutiveFailures = 0;
      this._consecutiveFailures++;
      if (this._consecutiveFailures >= 5) {
        const backoffMs = Math.min(30000, 1000 * Math.pow(2, this._consecutiveFailures - 5));
        logger.warn({ backoffMs, failures: this._consecutiveFailures }, 'HeartbeatBatcher: circuit open, backing off');
        this._circuitOpen = true;
        setTimeout(() => { this._circuitOpen = false; }, backoffMs);
      }
      logger.error({ error: err, count: operations.length }, 'HeartbeatBatcher: bulkWrite failed');
      for (const cb of callbacks) {
        try { cb(err, null); } catch (e) {}
      }
    } finally {
      this._flushing = false;
    }
  }

  _startFlushTimer() {
    if (this.flushTimer) return;
    // Skip in test env to avoid open handles
    if (process.env.NODE_ENV === 'test') return;
    this.flushTimer = setInterval(() => this._flush(), this.flushIntervalMs);
    if (this.flushTimer.unref) this.flushTimer.unref();
  }

  getStats() {
    return { ...this.stats, pending: this.pending.size };
  }

  async shutdown() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this._flush();
  }
}

// Singleton instances
const heartbeatBatcher = new HeartbeatBatcher();
const statusBatcher = new HeartbeatBatcher({ flushIntervalMs: 2000, maxBatchSize: 120 });

module.exports = { HeartbeatBatcher, heartbeatBatcher, statusBatcher };
