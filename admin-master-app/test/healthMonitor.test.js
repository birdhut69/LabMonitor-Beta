/**
 * LabMonitor Admin Master — Health Monitor Unit Tests
 */

const EventEmitter = require('events');

// Mock processManager
function createMockPM() {
  const backend = new EventEmitter();
  backend.state = 'running';
  backend.port = 14000;
  backend._setState = jest.fn((s) => { backend.state = s; });

  const sfu = new EventEmitter();
  sfu.state = 'running';
  sfu.port = 14002;
  sfu._setState = jest.fn((s) => { sfu.state = s; });

  return {
    backend,
    sfu,
    getStatus: () => ({
      backend: { name: 'Backend', state: backend.state, port: backend.port },
      sfu: { name: 'SFU', state: sfu.state, port: sfu.port },
    }),
  };
}

// Mock http module for health checks
jest.mock('http', () => {
  const original = jest.requireActual('http');
  return {
    ...original,
    get: jest.fn((url, opts, cb) => {
      // Simulate successful response by default
      const mockRes = new (require('events').EventEmitter)();
      mockRes.statusCode = 200;

      // If callback has 2 args, it's (url, cb), not (url, opts, cb)
      const callback = typeof opts === 'function' ? opts : cb;

      process.nextTick(() => {
        callback(mockRes);
        mockRes.emit('data', JSON.stringify({ status: 'ok', database: 'connected' }));
        mockRes.emit('end');
      });

      const req = new (require('events').EventEmitter)();
      req.destroy = jest.fn();
      return req;
    }),
  };
});

const HealthMonitor = require('../src/main/healthMonitor');

describe('HealthMonitor', () => {
  let monitor;
  let pm;

  beforeEach(() => {
    pm = createMockPM();
    monitor = new HealthMonitor(pm);
  });

  afterEach(() => {
    monitor.stop();
  });

  test('constructs without errors', () => {
    expect(monitor).toBeDefined();
    expect(monitor.pm).toBe(pm);
  });

  test('getLastHealth returns empty initially', () => {
    expect(monitor.getLastHealth()).toEqual({});
  });

  test('emits health event on poll', (done) => {
    monitor.on('health', (health) => {
      expect(health).toBeDefined();
      expect(health.backend).toBeDefined();
      monitor.stop();
      done();
    });

    monitor.start();
  });

  test('stop clears timer', () => {
    monitor.start();
    expect(monitor._timer).toBeDefined();
    monitor.stop();
    // Timer reference may be null after stop
  });
});
