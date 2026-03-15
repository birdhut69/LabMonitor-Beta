'use strict';

const logger = require('./logger');

/**
 * LogBatcher - Batches Log.create() calls and flushes via insertMany().
 *
 * The status endpoint (POST /:id/status) creates a Log entry on every
 * device status update. At 50 devices with ~10-30s status intervals,
 * that's 2-5 individual Log.create()/sec — each requiring a separate
 * MongoDB write acknowledgement.
 *
 * This batcher collects log entries and flushes them as a single
 * insertMany() every flushIntervalMs, reducing write overhead by ~80%.
 */
class LogBatcher {
  /**
   * @param {Object} options
   * @param {number} options.flushIntervalMs - Flush interval (default: 3000ms)
   * @param {number} options.maxBatchSize - Max entries before force flush (default: 200)
   */
  constructor(options = {}) {
    this.flushIntervalMs = options.flushIntervalMs || 3000;
    this.maxBatchSize = options.maxBatchSize || 200;
    this.pending = [];
    this.Model = null; // Set lazily to avoid circular dependency
    this.flushTimer = null;
    this.stats = { totalQueued: 0, totalFlushed: 0, totalBatches: 0, errors: 0 };
    this._startFlushTimer();
  }

  /**
   * Set the Mongoose model to use for insertMany.
   * Called once at startup to avoid circular require issues.
   * @param {import('mongoose').Model} model
   */
  setModel(model) {
    this.Model = model;
  }

  /**
   * Queue a log entry for batched insertion.
   * @param {Object} entry - Plain object matching the Log schema
   */
  queue(entry) {
    this.pending.push(entry);
    this.stats.totalQueued++;

    // Force flush if batch is large
    if (this.pending.length >= this.maxBatchSize) {
      this._flush();
    }
  }

  /**
   * Flush all pending log entries via insertMany.
   */
  async _flush() {
    if (this.pending.length === 0) return;
    if (!this.Model) {
      logger.warn('LogBatcher: Model not set, discarding entries');
      this.pending.length = 0;
      return;
    }

    const batch = this.pending.splice(0);

    try {
      await this.Model.insertMany(batch, { ordered: false });
      this.stats.totalFlushed += batch.length;
      this.stats.totalBatches++;
      logger.debug({ count: batch.length }, 'LogBatcher: flushed log entries');
    } catch (err) {
      this.stats.errors++;
      // Log but don't crash — status logs are non-critical
      logger.error({ error: err, count: batch.length }, 'LogBatcher: insertMany failed');
    }
  }

  _startFlushTimer() {
    if (this.flushTimer) return;
    this.flushTimer = setInterval(() => this._flush(), this.flushIntervalMs);
    if (this.flushTimer.unref) this.flushTimer.unref();
  }

  getStats() {
    return { ...this.stats, pending: this.pending.length };
  }

  /**
   * Flush remaining entries and stop the timer (for graceful shutdown).
   */
  async shutdown() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this._flush();
  }
}

// Singleton instance for status logs
const logBatcher = new LogBatcher();

module.exports = { LogBatcher, logBatcher };
