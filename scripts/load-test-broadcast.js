#!/usr/bin/env node

/**
 * Enhanced Load Testing Tool for Lockstep Broadcasting
 * Simulates 100+ concurrent agents viewing a broadcast
 * Tests SFU performance, connection stability, and resource usage
 */

const io = require('socket.io-client');
const { Device } = require('mediasoup-client');

// Configuration
const SFU_URL = process.env.SFU_URL || 'http://localhost:4002';
const NUM_VIEWERS = parseInt(process.env.NUM_VIEWERS || '100', 10);
const RAMP_UP_SECONDS = parseInt(process.env.RAMP_UP_SECONDS || '30', 10);
const TEST_DURATION_SECONDS = parseInt(process.env.TEST_DURATION_SECONDS || '300', 10);
const ROOM_ID = process.env.ROOM_ID || 'load-test-room';

// Tracking
const viewers = [];
const metrics = {
  connected: 0,
  consuming: 0,
  failed: 0,
  disconnected: 0,
  bytesReceived: 0,
  startTime: null,
  firstFrameTimes: [],
  errors: []
};

// Colors for console output
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m'
};

function log(message, color = 'reset') {
  const timestamp = new Date().toISOString().split('T')[1].slice(0, 8);
  console.log(`${colors[color]}[${timestamp}] ${message}${colors.reset}`);
}

function logError(message, error) {
  log(`❌ ${message}: ${error.message || error}`, 'red');
  metrics.errors.push({ message, error: error.message || String(error), time: Date.now() });
}

/**
 * Create a simulated viewer that connects to the SFU
 */
async function createViewer(viewerId) {
  const viewer = {
    id: viewerId,
    socket: null,
    device: null,
    transport: null,
    consumer: null,
    connectTime: null,
    firstFrameTime: null,
    status: 'initializing'
  };

  try {
    // Connect to SFU via Socket.IO
    viewer.socket = io(SFU_URL, {
      transports: ['websocket'],
      reconnection: false // Disable auto-reconnect for clean metrics
    });

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Connection timeout')), 10000);

      viewer.socket.on('connect', () => {
        clearTimeout(timeout);
        viewer.connectTime = Date.now();
        viewer.status = 'connected';
        metrics.connected++;
        resolve();
      });

      viewer.socket.on('connect_error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    // Join room as consumer (student)
    viewer.socket.emit('join', {
      roomId: ROOM_ID,
      role: 'consumer'
    });

    // Load mediasoup Device
    const rtpCapabilities = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('RTP capabilities timeout')), 5000);

      viewer.socket.emit('getRouterRtpCapabilities', {}, (response) => {
        clearTimeout(timeout);
        if (response.error) {
          reject(new Error(response.error));
        } else {
          resolve(response.rtpCapabilities);
        }
      });
    });

    viewer.device = new Device();
    await viewer.device.load({ routerRtpCapabilities: rtpCapabilities });

    // Create receive transport
    const transportInfo = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Transport creation timeout')), 5000);

      viewer.socket.emit('createTransport', {
        sctpCapabilities: viewer.device.sctpCapabilities
      }, (response) => {
        clearTimeout(timeout);
        if (response.error) {
          reject(new Error(response.error));
        } else {
          resolve(response);
        }
      });
    });

    viewer.transport = viewer.device.createRecvTransport(transportInfo);

    // Connect transport
    viewer.transport.on('connect', ({ dtlsParameters }, callback, errback) => {
      viewer.socket.emit('connectTransport', {
        transportId: viewer.transport.id,
        dtlsParameters
      }, (response) => {
        if (response.error) {
          errback(new Error(response.error));
        } else {
          callback();
        }
      });
    });

    // Handle connection state changes
    viewer.transport.on('connectionstatechange', (state) => {
      if (state === 'failed' || state === 'closed') {
        viewer.status = 'disconnected';
        metrics.disconnected++;
      }
    });

    // Wait for producer announcement
    viewer.socket.on('newProducer', async ({ producerId }) => {
      try {
        // Consume the producer
        const consumeResponse = await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Consume timeout')), 5000);

          viewer.socket.emit('consume', {
            producerId,
            transportId: viewer.transport.id,
            rtpCapabilities: viewer.device.rtpCapabilities
          }, (response) => {
            clearTimeout(timeout);
            if (response.error) {
              reject(new Error(response.error));
            } else {
              resolve(response);
            }
          });
        });

        viewer.consumer = await viewer.transport.consume({
          id: consumeResponse.id,
          producerId: consumeResponse.producerId,
          kind: consumeResponse.kind,
          rtpParameters: consumeResponse.rtpParameters
        });

        // Track first frame
        const track = viewer.consumer.track;
        if (track) {
          // For video tracks, detect first frame via stats
          if (track.kind === 'video') {
            const checkStats = setInterval(async () => {
              if (!viewer.consumer) {
                clearInterval(checkStats);
                return;
              }

              const stats = await viewer.consumer.getStats();
              for (const stat of stats.values()) {
                if (stat.type === 'inbound-rtp' && stat.bytesReceived > 0) {
                  if (!viewer.firstFrameTime) {
                    viewer.firstFrameTime = Date.now();
                    const firstFrameLatency = viewer.firstFrameTime - viewer.connectTime;
                    metrics.firstFrameTimes.push(firstFrameLatency);
                    
                    if (metrics.firstFrameTimes.length === 1 || 
                        metrics.firstFrameTimes.length === 10 ||
                        metrics.firstFrameTimes.length === 50 ||
                        metrics.firstFrameTimes.length === 100) {
                      log(`Viewer ${viewerId} first frame: ${firstFrameLatency}ms`, 'cyan');
                    }
                  }
                  
                  metrics.bytesReceived += stat.bytesReceived;
                  clearInterval(checkStats);
                  break;
                }
              }
            }, 100);

            // Timeout after 10 seconds
            setTimeout(() => clearInterval(checkStats), 10000);
          }
        }

        viewer.status = 'consuming';
        metrics.consuming++;

      } catch (err) {
        logError(`Viewer ${viewerId} consume failed`, err);
        viewer.status = 'failed';
        metrics.failed++;
      }
    });

    viewer.status = 'waiting-for-producer';
    return viewer;

  } catch (err) {
    logError(`Viewer ${viewerId} initialization failed`, err);
    viewer.status = 'failed';
    metrics.failed++;
    
    // Cleanup
    if (viewer.socket) {
      viewer.socket.close();
    }
    
    return viewer;
  }
}

/**
 * Cleanup all viewers
 */
function cleanupViewers() {
  log('🧹 Cleaning up viewers...', 'yellow');
  
  viewers.forEach(viewer => {
    try {
      if (viewer.consumer) {
        viewer.consumer.close();
      }
      if (viewer.transport) {
        viewer.transport.close();
      }
      if (viewer.socket) {
        viewer.socket.close();
      }
    } catch (err) {
      // Ignore cleanup errors
    }
  });
  
  viewers.length = 0;
}

/**
 * Display real-time progress
 */
function displayProgress() {
  const elapsed = Math.floor((Date.now() - metrics.startTime) / 1000);
  const connected = metrics.connected;
  const consuming = metrics.consuming;
  const failed = metrics.failed;
  const disconnected = metrics.disconnected;
  
  // Calculate average first frame time
  let avgFirstFrame = 0;
  if (metrics.firstFrameTimes.length > 0) {
    avgFirstFrame = Math.round(
      metrics.firstFrameTimes.reduce((a, b) => a + b, 0) / metrics.firstFrameTimes.length
    );
  }
  
  // Clear and redraw
  process.stdout.write('\x1b[2J\x1b[H');
  
  console.log(`${colors.bright}═══════════════════════════════════════════════════════════${colors.reset}`);
  console.log(`${colors.bright}           Lockstep Load Test - 100 Device Scale${colors.reset}`);
  console.log(`${colors.bright}═══════════════════════════════════════════════════════════${colors.reset}`);
  console.log();
  console.log(`${colors.cyan}Test Configuration:${colors.reset}`);
  console.log(`  Target viewers: ${NUM_VIEWERS}`);
  console.log(`  Ramp-up time:   ${RAMP_UP_SECONDS}s`);
  console.log(`  Test duration:  ${TEST_DURATION_SECONDS}s`);
  console.log(`  SFU URL:        ${SFU_URL}`);
  console.log(`  Room ID:        ${ROOM_ID}`);
  console.log();
  console.log(`${colors.yellow}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${colors.reset}`);
  console.log(`${colors.bright}Progress (${elapsed}s elapsed)${colors.reset}`);
  console.log(`${colors.yellow}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${colors.reset}`);
  console.log();
  console.log(`${colors.green}✅ Connected:     ${connected}${colors.reset}`);
  console.log(`${colors.blue}🎥 Consuming:     ${consuming}${colors.reset}`);
  console.log(`${colors.red}❌ Failed:        ${failed}${colors.reset}`);
  console.log(`${colors.yellow}⚠️  Disconnected:  ${disconnected}${colors.reset}`);
  console.log();
  
  if (metrics.firstFrameTimes.length > 0) {
    console.log(`${colors.magenta}Performance Metrics:${colors.reset}`);
    console.log(`  First frame (avg): ${avgFirstFrame}ms`);
    console.log(`  First frame (min): ${Math.min(...metrics.firstFrameTimes)}ms`);
    console.log(`  First frame (max): ${Math.max(...metrics.firstFrameTimes)}ms`);
    console.log();
  }
  
  if (metrics.errors.length > 0) {
    console.log(`${colors.red}Recent Errors:${colors.reset}`);
    metrics.errors.slice(-5).forEach(err => {
      console.log(`  • ${err.message}`);
    });
    console.log();
  }
  
  // Progress bar
  const progress = Math.min(100, Math.floor((connected / NUM_VIEWERS) * 100));
  const barLength = 50;
  const filledLength = Math.floor(barLength * progress / 100);
  const bar = '█'.repeat(filledLength) + '░'.repeat(barLength - filledLength);
  console.log(`${colors.cyan}Progress: [${bar}] ${progress}%${colors.reset}`);
}

/**
 * Generate final report
 */
function generateReport() {
  console.log();
  console.log(`${colors.bright}═══════════════════════════════════════════════════════════${colors.reset}`);
  console.log(`${colors.bright}                    Final Test Report${colors.reset}`);
  console.log(`${colors.bright}═══════════════════════════════════════════════════════════${colors.reset}`);
  console.log();
  
  const duration = Math.floor((Date.now() - metrics.startTime) / 1000);
  const successRate = Math.floor((metrics.consuming / NUM_VIEWERS) * 100);
  
  console.log(`${colors.cyan}Test Summary:${colors.reset}`);
  console.log(`  Total viewers:    ${NUM_VIEWERS}`);
  console.log(`  Successfully consuming: ${metrics.consuming} (${successRate}%)`);
  console.log(`  Failed:           ${metrics.failed}`);
  console.log(`  Disconnected:     ${metrics.disconnected}`);
  console.log(`  Test duration:    ${duration}s`);
  console.log();
  
  if (metrics.firstFrameTimes.length > 0) {
    const avg = Math.round(metrics.firstFrameTimes.reduce((a, b) => a + b, 0) / metrics.firstFrameTimes.length);
    const min = Math.min(...metrics.firstFrameTimes);
    const max = Math.max(...metrics.firstFrameTimes);
    
    console.log(`${colors.magenta}Performance Metrics:${colors.reset}`);
    console.log(`  First frame latency (avg): ${avg}ms`);
    console.log(`  First frame latency (min): ${min}ms`);
    console.log(`  First frame latency (max): ${max}ms`);
    console.log();
    
    // Performance assessment
    if (avg < 2000 && successRate >= 95) {
      console.log(`${colors.green}✅ EXCELLENT: System performing optimally for 100 devices${colors.reset}`);
    } else if (avg < 3000 && successRate >= 90) {
      console.log(`${colors.yellow}⚠️  GOOD: System handling load adequately but has room for improvement${colors.reset}`);
    } else {
      console.log(`${colors.red}❌ POOR: System struggling with 100 device load - optimization needed${colors.reset}`);
      console.log(`${colors.red}   Recommendations:${colors.reset}`);
      console.log(`   • Increase MEDIASOUP_WORKERS`);
      console.log(`   • Reduce video quality to 480p@15fps`);
      console.log(`   • Check network bandwidth (requires 250-500 Mbps)`);
      console.log(`   • Consider horizontal scaling (multi-SFU setup)`);
    }
  }
  
  console.log();
  
  if (metrics.errors.length > 0) {
    console.log(`${colors.red}Errors encountered: ${metrics.errors.length}${colors.reset}`);
    console.log(`${colors.red}Common error types:${colors.reset}`);
    
    const errorCounts = {};
    metrics.errors.forEach(err => {
      errorCounts[err.message] = (errorCounts[err.message] || 0) + 1;
    });
    
    Object.entries(errorCounts).slice(0, 5).forEach(([msg, count]) => {
      console.log(`  • ${msg}: ${count} occurrences`);
    });
    console.log();
  }
  
  console.log(`${colors.bright}═══════════════════════════════════════════════════════════${colors.reset}`);
}

/**
 * Main test execution
 */
async function runLoadTest() {
  log('🚀 Starting Lockstep broadcasting load test', 'bright');
  log(`📊 Target: ${NUM_VIEWERS} concurrent viewers`, 'cyan');
  log(`⏱️  Ramp-up: ${RAMP_UP_SECONDS}s | Duration: ${TEST_DURATION_SECONDS}s`, 'cyan');
  console.log();
  
  metrics.startTime = Date.now();
  
  // Start progress display
  const progressInterval = setInterval(displayProgress, 1000);
  
  try {
    // Ramp up viewers gradually
    const delayBetweenViewers = (RAMP_UP_SECONDS * 1000) / NUM_VIEWERS;
    
    for (let i = 0; i < NUM_VIEWERS; i++) {
      const viewer = await createViewer(i + 1);
      viewers.push(viewer);
      
      if (delayBetweenViewers > 0) {
        await new Promise(resolve => setTimeout(resolve, delayBetweenViewers));
      }
    }
    
    // Wait for test duration
    log(`⏳ All viewers created. Running test for ${TEST_DURATION_SECONDS}s...`, 'yellow');
    await new Promise(resolve => setTimeout(resolve, TEST_DURATION_SECONDS * 1000));
    
  } catch (err) {
    logError('Load test failed', err);
  } finally {
    clearInterval(progressInterval);
    cleanupViewers();
    generateReport();
  }
}

// Handle Ctrl+C gracefully
process.on('SIGINT', () => {
  console.log();
  log('⚠️  Test interrupted by user', 'yellow');
  cleanupViewers();
  generateReport();
  process.exit(0);
});

// Check if mediasoup-client is available
try {
  require.resolve('mediasoup-client');
} catch (err) {
  console.error(`${colors.red}❌ Error: mediasoup-client not installed${colors.reset}`);
  console.error(`${colors.yellow}Install with: npm install mediasoup-client${colors.reset}`);
  process.exit(1);
}

// Run the test
runLoadTest().catch(err => {
  logError('Fatal error', err);
  process.exit(1);
});
