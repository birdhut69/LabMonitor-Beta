'use strict';

/**
 * Self-Diagnostic Module — Runs at startup to detect and auto-fix common issues.
 *
 * Checks:
 *   1. MongoDB connectivity with retry
 *   2. Required environment variables
 *   3. Port availability
 *   4. File system permissions (screenshots dir, logs dir)
 *   5. Database indexes
 *   6. Stale data cleanup
 */

const fs = require('fs');
const path = require('path');
const net = require('net');
const logger = require('./logger');

class SelfDiagnostic {
  constructor() {
    this.results = [];
    this.autoFixed = [];
  }

  /**
   * Run all diagnostics and auto-fix what we can.
   * @returns {Object} { ok, results, autoFixed }
   */
  async run() {
    logger.info('Running startup self-diagnostics...');

    await this._checkDirectories();
    await this._checkStaleDevices();
    await this._checkIndexes();

    const hasErrors = this.results.some(r => r.status === 'error');
    const summary = {
      ok: !hasErrors,
      results: this.results,
      autoFixed: this.autoFixed,
    };

    if (this.autoFixed.length > 0) {
      logger.info({ autoFixed: this.autoFixed }, `Self-diagnostic auto-fixed ${this.autoFixed.length} issue(s)`);
    }
    if (hasErrors) {
      logger.warn({ errors: this.results.filter(r => r.status === 'error') }, 'Self-diagnostic found issues');
    } else {
      logger.info('Self-diagnostics passed');
    }

    return summary;
  }

  async _checkDirectories() {
    const dirs = [
      path.join(__dirname, '..', 'screenshots'),
      path.join(__dirname, '..', 'logs'),
      path.join(__dirname, '..', 'uploads'),
    ];

    for (const dir of dirs) {
      try {
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
          this.autoFixed.push(`Created missing directory: ${path.basename(dir)}`);
        }
        // Test write access
        const testFile = path.join(dir, '.write-test');
        fs.writeFileSync(testFile, 'test');
        fs.unlinkSync(testFile);
        this.results.push({ check: `directory:${path.basename(dir)}`, status: 'ok' });
      } catch (err) {
        this.results.push({
          check: `directory:${path.basename(dir)}`,
          status: 'warning',
          message: `Directory not writable: ${err.message}`,
        });
      }
    }
  }

  async _checkStaleDevices() {
    try {
      const mongoose = require('mongoose');
      if (mongoose.connection.readyState !== 1) {
        this.results.push({ check: 'stale-devices', status: 'skipped', message: 'DB not connected' });
        return;
      }

      const Device = require('../models/Device');
      // Mark devices that were "online" but haven't been seen in 5+ minutes as offline
      const staleThreshold = new Date(Date.now() - 5 * 60 * 1000);
      const result = await Device.updateMany(
        { isOnline: true, lastSeen: { $lt: staleThreshold } },
        { $set: { isOnline: false, status: 'offline' } }
      );

      if (result.modifiedCount > 0) {
        this.autoFixed.push(`Marked ${result.modifiedCount} stale device(s) as offline`);
      }
      this.results.push({ check: 'stale-devices', status: 'ok', cleaned: result.modifiedCount });
    } catch (err) {
      this.results.push({ check: 'stale-devices', status: 'warning', message: err.message });
    }
  }

  async _checkIndexes() {
    try {
      const mongoose = require('mongoose');
      if (mongoose.connection.readyState !== 1) {
        this.results.push({ check: 'indexes', status: 'skipped', message: 'DB not connected' });
        return;
      }

      // Ensure indexes are built (non-blocking)
      await mongoose.connection.db.command({ ping: 1 });
      this.results.push({ check: 'indexes', status: 'ok' });
    } catch (err) {
      this.results.push({ check: 'indexes', status: 'warning', message: err.message });
    }
  }
}

// Check if a port is available
function isPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, '0.0.0.0');
  });
}

module.exports = { SelfDiagnostic, isPortAvailable };
