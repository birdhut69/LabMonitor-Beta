/**
 * Performance Monitor - Track app performance metrics
 */

class PerformanceMonitor {
  constructor() {
    this.metrics = {
      startup: { start: Date.now(), end: null, duration: null },
      initialization: { start: null, end: null, duration: null },
      registration: { start: null, end: null, duration: null },
      firstHeartbeat: { start: null, end: null, duration: null },
      operations: new Map()
    };
    this.isMonitoring = false;
  }

  /**
   * Mark the start of an operation
   * @param {string} operation - Operation name
   */
  start(operation) {
    if (!this.metrics[operation]) {
      this.metrics[operation] = { start: null, end: null, duration: null, count: 0 };
    }
    this.metrics[operation].start = Date.now();
    this.metrics[operation].count = (this.metrics[operation].count || 0) + 1;
  }

  /**
   * Mark the end of an operation
   * @param {string} operation - Operation name
   */
  end(operation) {
    if (this.metrics[operation] && this.metrics[operation].start) {
      this.metrics[operation].end = Date.now();
      this.metrics[operation].duration = this.metrics[operation].end - this.metrics[operation].start;
      console.log(`[Performance] ${operation}: ${this.metrics[operation].duration}ms`);
    }
  }

  /**
   * Mark startup complete
   */
  markStartupComplete() {
    this.metrics.startup.end = Date.now();
    this.metrics.startup.duration = this.metrics.startup.end - this.metrics.startup.start;
    console.log(`[Performance] 🚀 Startup completed in ${this.metrics.startup.duration}ms`);
  }

  /**
   * Track an async operation
   * @param {string} name - Operation name
   * @param {Function} fn - Async function to track
   * @returns {Promise<any>}
   */
  async trackAsync(name, fn) {
    const startTime = Date.now();
    try {
      const result = await fn();
      const duration = Date.now() - startTime;
      
      if (!this.metrics.operations.has(name)) {
        this.metrics.operations.set(name, {
          count: 0,
          totalTime: 0,
          avgTime: 0,
          minTime: Infinity,
          maxTime: 0
        });
      }

      const op = this.metrics.operations.get(name);
      op.count++;
      op.totalTime += duration;
      op.avgTime = op.totalTime / op.count;
      op.minTime = Math.min(op.minTime, duration);
      op.maxTime = Math.max(op.maxTime, duration);

      console.log(`[Performance] ${name}: ${duration}ms (avg: ${op.avgTime.toFixed(2)}ms)`);

      return result;
    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(`[Performance] ${name} FAILED after ${duration}ms:`, error.message);
      throw error;
    }
  }

  /**
   * Track a sync operation
   * @param {string} name - Operation name
   * @param {Function} fn - Sync function to track
   * @returns {any}
   */
  trackSync(name, fn) {
    const startTime = Date.now();
    try {
      const result = fn();
      const duration = Date.now() - startTime;
      
      if (!this.metrics.operations.has(name)) {
        this.metrics.operations.set(name, {
          count: 0,
          totalTime: 0,
          avgTime: 0,
          minTime: Infinity,
          maxTime: 0
        });
      }

      const op = this.metrics.operations.get(name);
      op.count++;
      op.totalTime += duration;
      op.avgTime = op.totalTime / op.count;
      op.minTime = Math.min(op.minTime, duration);
      op.maxTime = Math.max(op.maxTime, duration);

      if (duration > 100) { // Log only slow operations
        console.log(`[Performance] ${name}: ${duration}ms (avg: ${op.avgTime.toFixed(2)}ms)`);
      }

      return result;
    } catch (error) {
      const duration = Date.now() - startTime;
      console.error(`[Performance] ${name} FAILED after ${duration}ms:`, error.message);
      throw error;
    }
  }

  /**
   * Get performance report
   * @returns {Object}
   */
  getReport() {
    const report = {
      startup: this.metrics.startup,
      initialization: this.metrics.initialization,
      registration: this.metrics.registration,
      firstHeartbeat: this.metrics.firstHeartbeat,
      operations: {}
    };

    this.metrics.operations.forEach((op, name) => {
      report.operations[name] = {
        count: op.count,
        avgTime: op.avgTime.toFixed(2) + 'ms',
        minTime: op.minTime + 'ms',
        maxTime: op.maxTime + 'ms',
        totalTime: op.totalTime + 'ms'
      };
    });

    return report;
  }

  /**
   * Print performance summary
   */
  printSummary() {
    console.log('\n========== PERFORMANCE SUMMARY ==========');
    console.log(`Startup: ${this.metrics.startup.duration}ms`);
    
    if (this.metrics.initialization.duration) {
      console.log(`Initialization: ${this.metrics.initialization.duration}ms`);
    }
    
    if (this.metrics.registration.duration) {
      console.log(`Registration: ${this.metrics.registration.duration}ms`);
    }

    if (this.metrics.operations.size > 0) {
      console.log('\nOperation Statistics:');
      this.metrics.operations.forEach((op, name) => {
        console.log(`  ${name}:`);
        console.log(`    Count: ${op.count}`);
        console.log(`    Avg: ${op.avgTime.toFixed(2)}ms`);
        console.log(`    Min: ${op.minTime}ms`);
        console.log(`    Max: ${op.maxTime}ms`);
      });
    }

    console.log('=========================================\n');
  }

  /**
   * Reset all metrics
   */
  reset() {
    this.metrics = {
      startup: { start: Date.now(), end: null, duration: null },
      initialization: { start: null, end: null, duration: null },
      registration: { start: null, end: null, duration: null },
      firstHeartbeat: { start: null, end: null, duration: null },
      operations: new Map()
    };
  }

  /**
   * Get current metrics
   * @returns {Object}
   */
  getMetrics() {
    return this.metrics;
  }
}

// Singleton instance
const performanceMonitor = new PerformanceMonitor();

module.exports = performanceMonitor;
