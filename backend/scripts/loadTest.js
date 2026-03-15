#!/usr/bin/env node
/**
 * Lab Monitor Load Testing Script
 * Simulates multiple devices connecting and sending data
 * 
 * Usage:
 *   node scripts/loadTest.js                    # Default: 50 devices
 *   node scripts/loadTest.js --devices 100      # Custom device count
 *   node scripts/loadTest.js --duration 60      # Run for 60 seconds
 */

const http = require('http');
const WebSocket = require('ws');

// Configuration
const CONFIG = {
  backendUrl: process.env.BACKEND_URL || 'http://localhost:4000',
  wsUrl: process.env.WS_URL || 'ws://localhost:4000',
  devices: parseInt(process.env.DEVICES || '50'),
  duration: parseInt(process.env.DURATION || '30'), // seconds
  heartbeatInterval: 15000, // 15 seconds
  rampUpTime: 5000, // 5 seconds to connect all devices
};

// Parse command line args
process.argv.forEach((arg, i) => {
  if (arg === '--devices' && process.argv[i + 1]) {
    CONFIG.devices = parseInt(process.argv[i + 1]);
  }
  if (arg === '--duration' && process.argv[i + 1]) {
    CONFIG.duration = parseInt(process.argv[i + 1]);
  }
  if (arg === '--url' && process.argv[i + 1]) {
    CONFIG.backendUrl = process.argv[i + 1];
  }
});

// Metrics
const metrics = {
  devicesConnected: 0,
  heartbeatsSent: 0,
  heartbeatsSucceeded: 0,
  heartbeatsFailed: 0,
  apiCallsSucceeded: 0,
  apiCallsFailed: 0,
  avgResponseTime: 0,
  responseTimes: [],
  errors: [],
  startTime: null,
  endTime: null,
};

// Simulated device class
class SimulatedDevice {
  constructor(id) {
    this.id = id;
    this.name = `load-test-device-${id}`;
    this.ip = `10.0.${Math.floor(id / 255)}.${id % 255}`;
    this.token = null;
    this.ws = null;
    this.active = true;
    this.heartbeatTimer = null;
  }

  async register() {
    return new Promise((resolve, reject) => {
      const data = JSON.stringify({
        name: this.name,
        ip: this.ip,
        systemInfo: {
          platform: 'linux',
          hostname: this.name,
          arch: 'x64',
          release: '5.4.0',
          cpus: 4,
          totalMemory: 8589934592,
        }
      });

      const url = new URL(CONFIG.backendUrl);
      const options = {
        hostname: url.hostname,
        port: url.port || 80,
        path: '/api/devices/register',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': data.length,
        },
        timeout: 10000,
      };

      const startTime = Date.now();
      const req = http.request(options, (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          metrics.responseTimes.push(Date.now() - startTime);
          try {
            const result = JSON.parse(body);
            if (result.deviceToken || result.token || result.deviceId) {
              // Prefer explicit `deviceToken` returned by the backend. Fall back
              // to `result.token` or a deviceId-based placeholder if necessary.
              this.token = result.deviceToken || result.token || `device:${result.deviceId}`;
              this.deviceId = result.deviceId || result._id;
              metrics.apiCallsSucceeded++;
              resolve(result);
            } else {
              metrics.apiCallsFailed++;
              reject(new Error(result.error || 'Registration failed'));
            }
          } catch (e) {
            metrics.apiCallsFailed++;
            reject(e);
          }
        });
      });

      req.on('error', (e) => {
        metrics.apiCallsFailed++;
        reject(e);
      });

      req.on('timeout', () => {
        req.destroy();
        metrics.apiCallsFailed++;
        reject(new Error('Request timeout'));
      });

      req.write(data);
      req.end();
    });
  }

  async sendHeartbeat() {
    if (!this.active || !this.deviceId) return;

    return new Promise((resolve, reject) => {
      const data = JSON.stringify({
        cpu: Math.random() * 50 + 10,
        memory: Math.random() * 60 + 20,
        diskUsage: Math.random() * 40 + 30,
        activeWindow: 'Load Test',
        currentUser: 'loadtest',
      });

      const url = new URL(CONFIG.backendUrl);
      const options = {
        hostname: url.hostname,
        port: url.port || 80,
        path: `/api/devices/${this.deviceId}/heartbeat`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': data.length,
          'X-Device-Token': this.token,
        },
        timeout: 5000,
      };

      const startTime = Date.now();
      const req = http.request(options, (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => {
          metrics.responseTimes.push(Date.now() - startTime);
          metrics.heartbeatsSent++;
          if (res.statusCode === 200) {
            metrics.heartbeatsSucceeded++;
            resolve();
          } else {
            metrics.heartbeatsFailed++;
            reject(new Error(`Status ${res.statusCode}`));
          }
        });
      });

      req.on('error', (e) => {
        metrics.heartbeatsFailed++;
        reject(e);
      });

      req.on('timeout', () => {
        req.destroy();
        metrics.heartbeatsFailed++;
        reject(new Error('Heartbeat timeout'));
      });

      req.write(data);
      req.end();
    });
  }

  startHeartbeat() {
    this.heartbeatTimer = setInterval(async () => {
      try {
        await this.sendHeartbeat();
      } catch (e) {
        // Silently ignore heartbeat errors
      }
    }, CONFIG.heartbeatInterval + Math.random() * 2000); // Add jitter
  }

  stop() {
    this.active = false;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
    }
    if (this.ws) {
      this.ws.close();
    }
  }
}

// Main load test runner
async function runLoadTest() {
  console.log('\n🔥 Lab Monitor Load Test');
  console.log('='.repeat(50));
  console.log(`📊 Configuration:`);
  console.log(`   Backend URL: ${CONFIG.backendUrl}`);
  console.log(`   Devices: ${CONFIG.devices}`);
  console.log(`   Duration: ${CONFIG.duration}s`);
  console.log(`   Heartbeat Interval: ${CONFIG.heartbeatInterval}ms`);
  console.log('='.repeat(50));

  const devices = [];
  metrics.startTime = Date.now();

  // Phase 1: Connect devices
  console.log('\n📡 Phase 1: Registering devices...');
  const rampUpDelay = CONFIG.rampUpTime / CONFIG.devices;

  for (let i = 0; i < CONFIG.devices; i++) {
    const device = new SimulatedDevice(i + 1);
    devices.push(device);

    try {
      await device.register();
      metrics.devicesConnected++;
      process.stdout.write(`\r   Connected: ${metrics.devicesConnected}/${CONFIG.devices}`);
    } catch (e) {
      metrics.errors.push(`Device ${i + 1}: ${e.message}`);
    }

    // Stagger connections
    await new Promise(r => setTimeout(r, rampUpDelay));
  }

  console.log(`\n   ✅ ${metrics.devicesConnected} devices registered`);

  // Phase 2: Start heartbeats
  console.log('\n💓 Phase 2: Starting heartbeats...');
  devices.forEach(d => d.startHeartbeat());

  // Phase 3: Run for duration
  console.log(`\n⏱️  Phase 3: Running for ${CONFIG.duration} seconds...`);
  
  const progressInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - metrics.startTime) / 1000);
    const remaining = CONFIG.duration - elapsed;
    const avgResp = metrics.responseTimes.length > 0 
      ? Math.round(metrics.responseTimes.reduce((a, b) => a + b, 0) / metrics.responseTimes.length)
      : 0;
    
    process.stdout.write(`\r   Elapsed: ${elapsed}s | Heartbeats: ${metrics.heartbeatsSucceeded}/${metrics.heartbeatsSent} | Avg Response: ${avgResp}ms | Remaining: ${remaining}s   `);
  }, 1000);

  await new Promise(r => setTimeout(r, CONFIG.duration * 1000));
  clearInterval(progressInterval);

  // Phase 4: Cleanup
  console.log('\n\n🧹 Phase 4: Cleaning up...');
  devices.forEach(d => d.stop());

  metrics.endTime = Date.now();

  // Print results
  printResults();
}

function printResults() {
  const totalTime = (metrics.endTime - metrics.startTime) / 1000;
  const avgResponseTime = metrics.responseTimes.length > 0
    ? Math.round(metrics.responseTimes.reduce((a, b) => a + b, 0) / metrics.responseTimes.length)
    : 0;
  const maxResponseTime = Math.max(...metrics.responseTimes, 0);
  const minResponseTime = Math.min(...metrics.responseTimes.filter(t => t > 0), 0);
  
  const successRate = metrics.heartbeatsSent > 0
    ? ((metrics.heartbeatsSucceeded / metrics.heartbeatsSent) * 100).toFixed(2)
    : 0;

  console.log('\n' + '='.repeat(50));
  console.log('📊 LOAD TEST RESULTS');
  console.log('='.repeat(50));
  console.log(`\n⏱️  Duration: ${totalTime.toFixed(1)}s`);
  console.log(`\n📱 Devices:`);
  console.log(`   Connected: ${metrics.devicesConnected}/${CONFIG.devices}`);
  console.log(`\n💓 Heartbeats:`);
  console.log(`   Total Sent: ${metrics.heartbeatsSent}`);
  console.log(`   Succeeded: ${metrics.heartbeatsSucceeded}`);
  console.log(`   Failed: ${metrics.heartbeatsFailed}`);
  console.log(`   Success Rate: ${successRate}%`);
  console.log(`\n⚡ Response Times:`);
  console.log(`   Average: ${avgResponseTime}ms`);
  console.log(`   Min: ${minResponseTime}ms`);
  console.log(`   Max: ${maxResponseTime}ms`);
  console.log(`\n🔌 API Calls:`);
  console.log(`   Succeeded: ${metrics.apiCallsSucceeded}`);
  console.log(`   Failed: ${metrics.apiCallsFailed}`);

  if (metrics.errors.length > 0) {
    console.log(`\n⚠️  Errors (first 5):`);
    metrics.errors.slice(0, 5).forEach(e => console.log(`   - ${e}`));
  }

  console.log('\n' + '='.repeat(50));
  
  // Overall assessment
  const passed = parseFloat(successRate) >= 95 && avgResponseTime < 500;
  if (passed) {
    console.log('✅ LOAD TEST PASSED');
    console.log('   Your system can handle the load smoothly!');
  } else {
    console.log('⚠️  LOAD TEST NEEDS ATTENTION');
    if (parseFloat(successRate) < 95) {
      console.log(`   - Success rate ${successRate}% is below 95% threshold`);
    }
    if (avgResponseTime >= 500) {
      console.log(`   - Average response time ${avgResponseTime}ms exceeds 500ms threshold`);
    }
    console.log('\n💡 Recommendations:');
    console.log('   1. Increase Node.js memory: NODE_OPTIONS="--max-old-space-size=2048"');
    console.log('   2. Run database index script: node scripts/createIndexes.js');
    console.log('   3. Use PM2 cluster mode: pm2 start ecosystem.config.js');
    console.log('   4. Consider adding Redis for caching');
  }
  console.log('='.repeat(50) + '\n');

  process.exit(passed ? 0 : 1);
}

// Handle errors
process.on('unhandledRejection', (err) => {
  console.error('\n❌ Unhandled error:', err.message);
  process.exit(1);
});

// Run the test
runLoadTest().catch(err => {
  console.error('\n❌ Load test failed:', err.message);
  process.exit(1);
});
