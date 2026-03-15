#!/usr/bin/env node

/**
 * Feature Testing Script
 * Tests all LabMonitor Agent features to ensure they're working properly
 */

const axios = require('axios');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// Colors for console output
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m'
};

function log(message, color = 'reset') {
  console.log(`${colors[color]}${message}${colors.reset}`);
}

class FeatureTester {
  constructor() {
    this.results = {
      passed: 0,
      failed: 0,
      skipped: 0,
      tests: []
    };
    this.backendUrl = process.env.BACKEND_URL || 'http://localhost:4000';
  }

  /**
   * Run a test
   * @param {string} name - Test name
   * @param {Function} fn - Test function (async)
   */
  async test(name, fn) {
    log(`\n🧪 Testing: ${name}`, 'cyan');
    const startTime = Date.now();
    
    try {
      await fn();
      const duration = Date.now() - startTime;
      log(`✅ PASSED (${duration}ms)`, 'green');
      this.results.passed++;
      this.results.tests.push({ name, status: 'passed', duration });
    } catch (error) {
      const duration = Date.now() - startTime;
      log(`❌ FAILED: ${error.message}`, 'red');
      this.results.failed++;
      this.results.tests.push({ name, status: 'failed', duration, error: error.message });
    }
  }

  /**
   * Skip a test
   * @param {string} name - Test name
   * @param {string} reason - Reason for skipping
   */
  skip(name, reason) {
    log(`\n⏭️  Skipping: ${name} (${reason})`, 'yellow');
    this.results.skipped++;
    this.results.tests.push({ name, status: 'skipped', reason });
  }

  /**
   * Print test summary
   */
  printSummary() {
    log('\n' + '='.repeat(60), 'blue');
    log('TEST SUMMARY', 'blue');
    log('='.repeat(60), 'blue');
    
    log(`\nTotal Tests: ${this.results.passed + this.results.failed + this.results.skipped}`);
    log(`✅ Passed: ${this.results.passed}`, 'green');
    log(`❌ Failed: ${this.results.failed}`, 'red');
    log(`⏭️  Skipped: ${this.results.skipped}`, 'yellow');
    
    if (this.results.failed > 0) {
      log('\nFailed Tests:', 'red');
      this.results.tests
        .filter(t => t.status === 'failed')
        .forEach(t => log(`  - ${t.name}: ${t.error}`, 'red'));
    }
    
    log('\n' + '='.repeat(60), 'blue');
    
    const successRate = ((this.results.passed / (this.results.passed + this.results.failed)) * 100).toFixed(2);
    log(`Success Rate: ${successRate}%`, successRate > 90 ? 'green' : 'yellow');
  }

  /**
   * Test backend connectivity
   */
  async testBackendConnectivity() {
    await this.test('Backend Connectivity', async () => {
      const response = await axios.get(`${this.backendUrl}/api/devices/health`);
      if (response.status !== 200) {
        throw new Error(`Expected 200, got ${response.status}`);
      }
    });
  }

  /**
   * Test lazy loading
   */
  async testLazyLoading() {
    await this.test('Lazy Loading System', async () => {
      const lazyLoader = require('./utils/lazyLoader');
      const stats = lazyLoader.getStats();
      
      if (stats.registered < 3) {
        throw new Error('Not enough modules registered for lazy loading');
      }
      
      log(`  📊 Registered modules: ${stats.registered}`, 'cyan');
      log(`  ✅ Loaded modules: ${stats.loaded}`, 'cyan');
    });
  }

  /**
   * Test memory management
   */
  async testMemoryManagement() {
    await this.test('Memory Management', async () => {
      const memoryManager = require('./utils/memoryManager');
      const usage = memoryManager.getMemoryUsage();
      
      log(`  💾 Heap Used: ${usage.heapUsedMB}MB`, 'cyan');
      log(`  💾 RSS: ${usage.rssMB}MB`, 'cyan');
      
      if (parseInt(usage.heapUsedMB) > 500) {
        throw new Error('Memory usage too high: ' + usage.heapUsedMB + 'MB');
      }
      
      // Test cleanup
      memoryManager.cleanup();
    });
  }

  /**
   * Test performance monitoring
   */
  async testPerformanceMonitoring() {
    await this.test('Performance Monitoring', async () => {
      const performanceMonitor = require('./utils/performanceMonitor');
      
      // Test tracking
      performanceMonitor.start('test-operation');
      await new Promise(resolve => setTimeout(resolve, 100));
      performanceMonitor.end('test-operation');
      
      const metrics = performanceMonitor.getMetrics();
      if (!metrics['test-operation']) {
        throw new Error('Performance tracking failed');
      }
      
      log(`  ⏱️  Operation took: ${metrics['test-operation'].duration}ms`, 'cyan');
    });
  }

  /**
   * Test configuration loading
   */
  async testConfiguration() {
    await this.test('Configuration Loading', async () => {
      const config = require('./config/optimization');
      
      if (!config.performance || !config.monitoring || !config.connection) {
        throw new Error('Configuration incomplete');
      }
      
      log(`  ⚙️  Lazy Loading: ${config.performance.lazyLoading}`, 'cyan');
      log(`  ⚙️  Memory Monitoring: ${config.performance.memoryMonitoring}`, 'cyan');
      log(`  ⚙️  Report Interval: ${config.monitoring.reportInterval}ms`, 'cyan');
    });
  }

  /**
   * Test file structure
   */
  async testFileStructure() {
    await this.test('File Structure', async () => {
      const requiredFiles = [
        'main.js',
        'preload.js',
        'package.json',
        'utils/lazyLoader.js',
        'utils/memoryManager.js',
        'utils/performanceMonitor.js',
        'config/optimization.js'
      ];
      
      const missingFiles = [];
      requiredFiles.forEach(file => {
        const filePath = path.join(__dirname, file);
        if (!fs.existsSync(filePath)) {
          missingFiles.push(file);
        }
      });
      
      if (missingFiles.length > 0) {
        throw new Error(`Missing files: ${missingFiles.join(', ')}`);
      }
      
      log(`  ✅ All required files present`, 'cyan');
    });
  }

  /**
   * Test dependencies
   */
  async testDependencies() {
    await this.test('Dependencies', async () => {
      const requiredDeps = [
        'electron',
        'axios',
        'electron-store',
        'ws',
        'uuid'
      ];
      
      const missingDeps = [];
      requiredDeps.forEach(dep => {
        try {
          require(dep);
        } catch (e) {
          missingDeps.push(dep);
        }
      });
      
      if (missingDeps.length > 0) {
        throw new Error(`Missing dependencies: ${missingDeps.join(', ')}`);
      }
      
      log(`  ✅ All core dependencies available`, 'cyan');
    });
  }

  /**
   * Test package.json optimizations
   */
  async testPackageOptimizations() {
    await this.test('Package Optimizations', async () => {
      const pkg = require('./package.json');
      
      if (!pkg.build) {
        throw new Error('Build configuration missing');
      }
      
      if (!pkg.build.asar) {
        throw new Error('ASAR compression not enabled');
      }
      
      if (!pkg.build.files || pkg.build.files.length === 0) {
        throw new Error('File filters not configured');
      }
      
      log(`  ✅ ASAR: ${pkg.build.asar}`, 'cyan');
      log(`  ✅ Compression: ${pkg.build.compression || 'normal'}`, 'cyan');
      log(`  ✅ File filters: ${pkg.build.files.length}`, 'cyan');
    });
  }

  /**
   * Run all tests
   */
  async runAll() {
    log('\n' + '='.repeat(60), 'blue');
    log('🚀 LABMONITOR AGENT FEATURE TESTS', 'blue');
    log('='.repeat(60), 'blue');
    
    // Core tests
    await this.testFileStructure();
    await this.testDependencies();
    await this.testConfiguration();
    await this.testPackageOptimizations();
    
    // Optimization tests
    await this.testLazyLoading();
    await this.testMemoryManagement();
    await this.testPerformanceMonitoring();
    
    // Network tests (may fail if backend not running)
    try {
      await this.testBackendConnectivity();
    } catch (e) {
      this.skip('Backend Connectivity', 'Backend not running');
    }
    
    // Print summary
    this.printSummary();
    
    // Exit with error code if tests failed
    process.exit(this.results.failed > 0 ? 1 : 0);
  }
}

// Run tests
const tester = new FeatureTester();
tester.runAll().catch(error => {
  log(`\n❌ Test runner failed: ${error.message}`, 'red');
  process.exit(1);
});
