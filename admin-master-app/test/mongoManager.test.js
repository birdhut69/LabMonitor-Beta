/**
 * MongoManager unit tests
 *
 * Tests the portable MongoDB management logic:
 * - findMongod() locates mongod binaries
 * - isPortListening() detects TCP socket availability
 * - MongoManager start/stop/restart lifecycle
 * - System MongoDB detection (skips starting bundled)
 * - Auto-restart with backoff
 */

'use strict';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------
const mockSpawn = jest.fn();
const mockExecSync = jest.fn();
let mockFsExistsSync;
let mockFsMkdirSync;

jest.mock('child_process', () => ({
  spawn: (...args) => mockSpawn(...args),
  execSync: (...args) => mockExecSync(...args),
}));

// Save original fs methods
const origFs = jest.requireActual('fs');
jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return {
    ...actual,
    existsSync: jest.fn((...args) => {
      if (mockFsExistsSync) return mockFsExistsSync(...args);
      return actual.existsSync(...args);
    }),
    mkdirSync: jest.fn((...args) => {
      if (mockFsMkdirSync) return mockFsMkdirSync(...args);
      return actual.mkdirSync(...args);
    }),
  };
});

const net = require('net');
const EventEmitter = require('events');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function createMockProcess() {
  const proc = new EventEmitter();
  proc.pid = 12345;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdout.on = jest.fn();
  proc.stderr.on = jest.fn();
  proc.kill = jest.fn();
  return proc;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe('MongoManager', () => {
  let MongoManager;
  const fs = require('fs');

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    mockFsExistsSync = null;
    mockFsMkdirSync = jest.fn();

    // Clear module cache before each test for clean state
    jest.resetModules();

    // Re-mock child_process and fs for the fresh module load
    jest.doMock('child_process', () => ({
      spawn: (...args) => mockSpawn(...args),
      execSync: (...args) => mockExecSync(...args),
    }));
    jest.doMock('fs', () => {
      const actual = jest.requireActual('fs');
      return {
        ...actual,
        existsSync: jest.fn((...args) => {
          if (mockFsExistsSync) return mockFsExistsSync(...args);
          return false; // Default: nothing exists
        }),
        mkdirSync: jest.fn(),
      };
    });

    MongoManager = require('../src/main/mongoManager');
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // -----------------------------------------------------------------------
  // Static helpers
  // -----------------------------------------------------------------------
  describe('isPortListening', () => {
    it('returns true when a server is listening on the port', async () => {
      jest.useRealTimers();
      const server = net.createServer();
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      const port = server.address().port;

      const listening = await MongoManager.isPortListening(port);
      expect(listening).toBe(true);

      await new Promise(r => server.close(r));
    });

    it('returns false when nothing is listening', async () => {
      jest.useRealTimers();
      // Use a random high port that's likely unused
      const result = await MongoManager.isPortListening(59999, '127.0.0.1', 500);
      expect(result).toBe(false);
    });
  });

  describe('findMongod', () => {
    it('returns null path when no mongod found', () => {
      mockFsExistsSync = () => false;
      // Need to re-require after setting the mock
      jest.resetModules();
      jest.doMock('fs', () => {
        const actual = jest.requireActual('fs');
        return { ...actual, existsSync: jest.fn(() => false), mkdirSync: jest.fn() };
      });
      jest.doMock('child_process', () => ({
        spawn: (...args) => mockSpawn(...args),
        execSync: () => { throw new Error('not found'); },
      }));
      const MM = require('../src/main/mongoManager');
      const result = MM.findMongod();
      expect(result.path).toBeNull();
      expect(result.source).toBeNull();
    });

    it('finds bundled mongod in resources/portable/', () => {
      jest.resetModules();
      jest.doMock('fs', () => {
        const actual = jest.requireActual('fs');
        return {
          ...actual,
          existsSync: jest.fn((p) => {
            if (typeof p === 'string' && p.includes('portable') && p.endsWith('mongod.exe')) return true;
            return false;
          }),
          mkdirSync: jest.fn(),
        };
      });
      jest.doMock('child_process', () => ({
        spawn: (...args) => mockSpawn(...args),
        execSync: (...args) => mockExecSync(...args),
      }));
      const MM = require('../src/main/mongoManager');
      const result = MM.findMongod();
      expect(result.source).toBe('bundled');
      expect(result.path).toContain('mongod.exe');
    });
  });

  // -----------------------------------------------------------------------
  // Constructor
  // -----------------------------------------------------------------------
  describe('constructor', () => {
    it('sets default port to 27017', () => {
      const mgr = new MongoManager();
      expect(mgr.port).toBe(27017);
    });

    it('accepts custom port', () => {
      const mgr = new MongoManager({ port: 27018 });
      expect(mgr.port).toBe(27018);
    });

    it('sets initial state to stopped', () => {
      const mgr = new MongoManager();
      expect(mgr.state).toBe('stopped');
    });

    it('sets dataDir based on appDataPath', () => {
      const mgr = new MongoManager({ appDataPath: '/tmp/test-app' });
      expect(mgr.dataDir).toContain('mongodb-data');
    });
  });

  // -----------------------------------------------------------------------
  // getStatus
  // -----------------------------------------------------------------------
  describe('getStatus', () => {
    it('returns comprehensive status object', () => {
      const mgr = new MongoManager({ port: 27017, appDataPath: '/tmp' });
      const status = mgr.getStatus();
      expect(status).toEqual(expect.objectContaining({
        state: 'stopped',
        port: 27017,
        pid: null,
        usingSystem: false,
        restartCount: 0,
      }));
      expect(status).toHaveProperty('bundledAvailable');
      expect(status).toHaveProperty('mongodSource');
      expect(status).toHaveProperty('dataDir');
    });
  });

  // -----------------------------------------------------------------------
  // start() — system MongoDB detected
  // -----------------------------------------------------------------------
  describe('start() with system MongoDB', () => {
    it('returns system source when port is already listening', async () => {
      jest.useRealTimers();
      const server = net.createServer();
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      const port = server.address().port;

      const mgr = new MongoManager({ port });
      const result = await mgr.start();

      expect(result.ok).toBe(true);
      expect(result.source).toBe('system');
      expect(mgr.state).toBe('system');
      expect(mgr.usingSystem).toBe(true);

      await new Promise(r => server.close(r));
    });

    it('does not spawn a process when system is detected', async () => {
      jest.useRealTimers();
      const server = net.createServer();
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      const port = server.address().port;

      const mgr = new MongoManager({ port });
      await mgr.start();

      expect(mockSpawn).not.toHaveBeenCalled();

      await new Promise(r => server.close(r));
    });

    it('returns early if already in system state', async () => {
      jest.useRealTimers();
      const mgr = new MongoManager({ port: 59998 });
      mgr.state = 'system';
      mgr.usingSystem = true;

      const result = await mgr.start();
      expect(result.ok).toBe(true);
      expect(result.source).toBe('system');
    });

    it('returns early if already in running state', async () => {
      jest.useRealTimers();
      const mgr = new MongoManager({ port: 59998 });
      mgr.state = 'running';
      mgr.usingSystem = false;

      const result = await mgr.start();
      expect(result.ok).toBe(true);
      expect(result.source).toBe('bundled');
    });
  });

  // -----------------------------------------------------------------------
  // start() — no MongoDB available
  // -----------------------------------------------------------------------
  describe('start() with no MongoDB', () => {
    it('returns error if no bundled mongod and port not listening', async () => {
      jest.useRealTimers();
      const mgr = new MongoManager({ port: 59999 });
      mgr._mongodInfo = { path: null, source: null };

      const result = await mgr.start();
      expect(result.ok).toBe(false);
      expect(result.error).toContain('not installed');
      expect(mgr.state).toBe('error');
    });
  });

  // -----------------------------------------------------------------------
  // stop()
  // -----------------------------------------------------------------------
  describe('stop()', () => {
    it('sets state to stopped when using system MongoDB', async () => {
      jest.useRealTimers();
      const mgr = new MongoManager();
      mgr.state = 'system';
      mgr.usingSystem = true;

      await mgr.stop();
      expect(mgr.state).toBe('stopped');
    });

    it('does not kill process when using system MongoDB', async () => {
      jest.useRealTimers();
      const mgr = new MongoManager();
      mgr.state = 'system';
      mgr.usingSystem = true;
      const proc = createMockProcess();
      mgr.process = proc;
      mgr.pid = proc.pid;

      await mgr.stop();
      // Should not try to kill the system MongoDB
      expect(proc.kill).not.toHaveBeenCalled();
    });

    it('kills the process when stopping bundled mongod', async () => {
      jest.useRealTimers();
      const mgr = new MongoManager();
      mgr.state = 'running';
      mgr.usingSystem = false;
      const proc = createMockProcess();
      mgr.process = proc;
      mgr.pid = proc.pid;

      const stopPromise = mgr.stop();
      // Simulate process exit
      setImmediate(() => proc.emit('exit', 0, null));
      await stopPromise;

      expect(mgr.state).toBe('stopped');
      expect(mgr.process).toBeNull();
    });

    it('clears backoff timer on stop', async () => {
      jest.useRealTimers();
      const mgr = new MongoManager();
      mgr._backoffTimer = setTimeout(() => {}, 999999);

      await mgr.stop();
      expect(mgr.state).toBe('stopped');
    });
  });

  // -----------------------------------------------------------------------
  // restart()
  // -----------------------------------------------------------------------
  describe('restart()', () => {
    it('stops and starts', async () => {
      jest.useRealTimers();

      const server = net.createServer();
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      const port = server.address().port;

      const mgr = new MongoManager({ port });
      mgr.state = 'system';
      mgr.usingSystem = true;

      const result = await mgr.restart();
      expect(result.ok).toBe(true);
      expect(mgr.restartCount).toBe(0); // Reset after restart

      await new Promise(r => server.close(r));
    });
  });

  // -----------------------------------------------------------------------
  // Events
  // -----------------------------------------------------------------------
  describe('events', () => {
    it('emits stateChange event', async () => {
      jest.useRealTimers();
      const mgr = new MongoManager({ port: 59997 });
      mgr._mongodInfo = { path: null, source: null };

      const states = [];
      mgr.on('stateChange', (e) => states.push(e.state));

      await mgr.start();
      expect(states).toContain('error');
    });

    it('does not emit when state is unchanged', () => {
      const mgr = new MongoManager();
      const callback = jest.fn();
      mgr.on('stateChange', callback);

      mgr._setState('stopped');
      expect(callback).not.toHaveBeenCalled(); // Already stopped
    });
  });

  // -----------------------------------------------------------------------
  // Constants
  // -----------------------------------------------------------------------
  describe('DEFAULTS', () => {
    it('exports DEFAULTS', () => {
      expect(MongoManager.DEFAULTS.PORT).toBe(27017);
      expect(MongoManager.DEFAULTS.MAX_RESTART_ATTEMPTS).toBe(5);
    });
  });
});
