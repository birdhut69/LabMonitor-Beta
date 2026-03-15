/**
 * Optimized Main.js Bootstrap
 * This file initializes optimizations before loading the main application
 */

// Load optimization utilities
const performanceMonitor = require('./utils/performanceMonitor');
const memoryManager = require('./utils/memoryManager');
const lazyLoader = require('./utils/lazyLoader');
const optimizationConfig = require('./config/optimization');

// Start performance tracking
performanceMonitor.start('bootstrap');

console.log('🚀 Starting LabMonitor Agent with optimizations...');

// Configure V8 for better performance if running with --expose-gc
if (global.gc) {
  console.log('✅ Garbage collection available');
} else {
  console.log('ℹ️ Run with --expose-gc for manual GC control');
}

// Apply optimization configurations
if (optimizationConfig.performance.memoryMonitoring) {
  memoryManager.startMonitoring(optimizationConfig.performance.memoryCheckInterval);
  console.log('✅ Memory monitoring enabled');
}

// Set up auto-cleanup (only when heap is critically high to avoid GC pause stutters)
if (optimizationConfig.performance.autoCleanup) {
  setInterval(() => {
    const usage = memoryManager.getMemoryUsage();
    if (parseInt(usage.heapUsedMB) > 400) {
      console.log('🧹 Running automatic cleanup (heap > 400MB)...');
      memoryManager.cleanup();
    }
  }, optimizationConfig.performance.cleanupInterval || 60000);
  console.log('✅ Auto-cleanup enabled (threshold: 400MB)');
}

// Override require for lazy loading heavy modules
const originalRequire = require;
const heavyModules = ['systeminformation', 'robotjs', 'screenshot-desktop', 'mediasoup-client'];

global.require = function(module) {
  if (optimizationConfig.performance.lazyLoading && heavyModules.includes(module)) {
    console.log(`⚡ Lazy loading: ${module}`);
    return lazyLoader.load(module);
  }
  return originalRequire.apply(this, arguments);
};

performanceMonitor.end('bootstrap');

// Load main application
console.log('📦 Loading main application...');
performanceMonitor.start('main-load');

const main = require('./main');

performanceMonitor.end('main-load');

// Export cleanup function
process.on('exit', () => {
  console.log('👋 Shutting down...');
  memoryManager.shutdown();
  performanceMonitor.printSummary();
});

process.on('SIGINT', () => {
  console.log('👋 Received SIGINT, shutting down...');
  memoryManager.shutdown();
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log('👋 Received SIGTERM, shutting down...');
  memoryManager.shutdown();
  process.exit(0);
});

module.exports = main;
