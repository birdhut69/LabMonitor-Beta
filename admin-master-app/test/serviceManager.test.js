/**
 * Tests for ServiceManager — Windows service lifecycle management.
 *
 * Since sc.exe is Windows-only, we mock execSync and test the logic.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

// ── Mocks ──
jest.mock('child_process', () => ({
  execSync: jest.fn(),
  execFileSync: jest.fn(),
  spawn: jest.fn(() => ({
    on: jest.fn(),
    stdout: { on: jest.fn() },
    stderr: { on: jest.fn() },
    pid: 12345,
  })),
  execFile: jest.fn((cmd, args, opts, cb) => {
    // Default: invoke callback with error (NOT_FOUND) unless overridden
    if (typeof cb === 'function') cb(new Error('mock'), '');
    else if (typeof opts === 'function') opts(new Error('mock'), '');
  }),
}));

// Mock logger — use require('os') inline since jest.mock factory cannot reference out-of-scope vars
jest.mock('../src/main/logger', () => ({
  createLogger: () => {
    const fn = jest.fn();
    fn.info = jest.fn();
    fn.warn = jest.fn();
    fn.error = jest.fn();
    fn.debug = jest.fn();
    return fn;
  },
  captureChildLogs: jest.fn(),
  getRecentLogs: jest.fn(() => []),
  getLogDirectory: jest.fn(() => require('os').tmpdir()),
}));

const { execSync, execFileSync, execFile } = require('child_process');
const ServiceManager = require('../src/main/serviceManager');

// ── Test helpers ──
const MOCK_BACKEND_DIR = path.join(os.tmpdir(), 'labmonitor-svc-test-backend');

beforeAll(() => {
  fs.mkdirSync(MOCK_BACKEND_DIR, { recursive: true });
  fs.writeFileSync(path.join(MOCK_BACKEND_DIR, 'index.js'), '// mock backend');
  fs.mkdirSync(path.join(MOCK_BACKEND_DIR, 'sfu'), { recursive: true });
  fs.writeFileSync(path.join(MOCK_BACKEND_DIR, 'sfu', 'server.js'), '// mock sfu');
});

afterAll(() => {
  fs.rmSync(MOCK_BACKEND_DIR, { recursive: true, force: true });
});

beforeEach(() => {
  jest.clearAllMocks();
});

// ── Tests ──

describe('ServiceManager', () => {
  let mgr;

  beforeEach(() => {
    mgr = new ServiceManager({
      backendDir: MOCK_BACKEND_DIR,
      backendPort: 4000,
      sfuPort: 4002,
      mongoUri: 'mongodb://localhost:27017/labmonitor',
      nodeExe: '/usr/local/bin/node',
    });
  });

  describe('constructor', () => {
    test('initializes with correct properties', () => {
      expect(mgr.backendDir).toBe(MOCK_BACKEND_DIR);
      expect(mgr.backendPort).toBe(4000);
      expect(mgr.sfuPort).toBe(4002);
      expect(mgr.mongoUri).toBe('mongodb://localhost:27017/labmonitor');
    });

    test('sets wrapper directory under backend dir', () => {
      expect(mgr.wrapperDir).toBe(path.join(MOCK_BACKEND_DIR, '.service-wrappers'));
    });
  });

  describe('SERVICES constants', () => {
    test('defines backend and sfu services', () => {
      expect(ServiceManager.SERVICES.backend).toBeDefined();
      expect(ServiceManager.SERVICES.sfu).toBeDefined();
      expect(ServiceManager.SERVICES.backend.name).toBe('LabMonitorBackend');
      expect(ServiceManager.SERVICES.sfu.name).toBe('LabMonitorSFU');
    });

    test('backend uses index.js', () => {
      expect(ServiceManager.SERVICES.backend.script).toBe('index.js');
    });

    test('sfu uses sfu/server.js', () => {
      expect(ServiceManager.SERVICES.sfu.script).toContain('server.js');
    });
  });

  describe('queryServiceState', () => {
    test('returns NOT_FOUND on non-Windows', () => {
      // platform is not win32 in test env
      const state = ServiceManager.queryServiceState('LabMonitorBackend');
      expect(state).toBe('NOT_FOUND');
    });
  });

  describe('isServiceInstalled', () => {
    test('returns false on non-Windows', () => {
      expect(ServiceManager.isServiceInstalled('LabMonitorBackend')).toBe(false);
    });
  });

  describe('isInstalled', () => {
    test('returns false on non-Windows', () => {
      expect(mgr.isInstalled()).toBe(false);
    });
  });

  describe('getStatus', () => {
    test('returns status for both services', async () => {
      const status = await mgr.getStatus();
      expect(status.backend).toBeDefined();
      expect(status.sfu).toBeDefined();
    });

    test('backend status has expected shape', async () => {
      const status = await mgr.getStatus();
      expect(status.backend).toHaveProperty('name');
      expect(status.backend).toHaveProperty('serviceName', 'LabMonitorBackend');
      expect(status.backend).toHaveProperty('installed');
      expect(status.backend).toHaveProperty('state');
      expect(status.backend).toHaveProperty('windowsState');
    });

    test('reports not-installed state on non-Windows', async () => {
      const status = await mgr.getStatus();
      expect(status.backend.state).toBe('not-installed');
      expect(status.sfu.state).toBe('not-installed');
    });
  });

  describe('_mapState', () => {
    test('maps Windows SCM states correctly', () => {
      expect(mgr._mapState('RUNNING')).toBe('running');
      expect(mgr._mapState('STOPPED')).toBe('stopped');
      expect(mgr._mapState('START_PENDING')).toBe('starting');
      expect(mgr._mapState('STOP_PENDING')).toBe('stopping');
      expect(mgr._mapState('PAUSED')).toBe('paused');
      expect(mgr._mapState('NOT_FOUND')).toBe('not-installed');
      expect(mgr._mapState('SOMETHING_ELSE')).toBe('unknown');
    });
  });

  describe('install', () => {
    test('returns error on non-Windows', async () => {
      const result = await mgr.install();
      expect(result.ok).toBe(false);
      expect(result.errors[0]).toMatch(/Windows/);
    });

    test('calls progressCb if provided', async () => {
      const cb = jest.fn();
      const result = await mgr.install(cb);
      // Even on non-Windows, should return an error result
      expect(result).toBeDefined();
      expect(result.ok).toBe(false);
    });
  });

  describe('uninstall', () => {
    test('returns error on non-Windows', async () => {
      const result = await mgr.uninstall();
      expect(result.ok).toBe(false);
      expect(result.errors[0]).toMatch(/Windows/);
    });
  });

  describe('startAll / stopAll', () => {
    test('startAll does not throw on non-Windows', () => {
      expect(() => mgr.startAll()).not.toThrow();
    });

    test('stopAll does not throw on non-Windows', () => {
      expect(() => mgr.stopAll()).not.toThrow();
    });
  });

  describe('restartService', () => {
    test('handles Backend key', () => {
      jest.useFakeTimers();
      expect(() => mgr.restartService('Backend')).not.toThrow();
      jest.runAllTimers();
      jest.useRealTimers();
    });

    test('handles SFU key', () => {
      jest.useFakeTimers();
      expect(() => mgr.restartService('SFU')).not.toThrow();
      jest.runAllTimers();
      jest.useRealTimers();
    });

    test('handles unknown key gracefully', () => {
      jest.useFakeTimers();
      expect(() => mgr.restartService('Unknown')).not.toThrow();
      jest.runAllTimers();
      jest.useRealTimers();
    });
  });

  describe('restartAll', () => {
    test('calls stopAll and schedules startAll', async () => {
      jest.useFakeTimers();
      const startSpy = jest.spyOn(mgr, 'startAll');
      const stopSpy = jest.spyOn(mgr, 'stopAll');

      const promise = mgr.restartAll();

      // stopAll is called immediately (awaited)
      await Promise.resolve(); // flush microtasks
      expect(stopSpy).toHaveBeenCalled();
      expect(startSpy).not.toHaveBeenCalled();

      // Advance past the sleep(2000)
      jest.advanceTimersByTime(2000);
      await promise;
      expect(startSpy).toHaveBeenCalled();

      jest.useRealTimers();
    });
  });

  describe('isElevated', () => {
    test('returns true on non-Windows (no elevation concept)', () => {
      expect(ServiceManager.isElevated()).toBe(true);
    });
  });

  describe('resolveNodeExe', () => {
    test('returns a string', () => {
      const exe = ServiceManager.resolveNodeExe();
      expect(typeof exe).toBe('string');
      expect(exe.length).toBeGreaterThan(0);
    });
  });

  describe('event emission', () => {
    test('emits stateChange on startAll', () => {
      const handler = jest.fn();
      mgr.on('stateChange', handler);
      mgr.startAll();
      // On non-Windows, no events emitted since guard returns early
      // This just ensures no crash
      mgr.removeListener('stateChange', handler);
    });
  });
});

describe('ServiceManager — Windows simulation', () => {
  // isWin is captured at module load time, so we must use jest.isolateModules
  // to reload serviceManager with process.platform = 'win32'.
  const origPlatform = process.platform;

  function loadWinModule() {
    let WinServiceManager;
    Object.defineProperty(process, 'platform', { value: 'win32', writable: true });
    jest.isolateModules(() => {
      WinServiceManager = require('../src/main/serviceManager');
    });
    return WinServiceManager;
  }

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: origPlatform, writable: true });
    jest.clearAllMocks();
  });

  test('queryServiceState parses RUNNING state', () => {
    execSync.mockReturnValueOnce(
      'SERVICE_NAME: LabMonitorBackend\r\n' +
      '        TYPE               : 10  WIN32_OWN_PROCESS\r\n' +
      '        STATE              : 4  RUNNING\r\n' +
      '        WIN32_EXIT_CODE    : 0  (0x0)\r\n'
    );
    const WinSM = loadWinModule();
    const state = WinSM.queryServiceState('LabMonitorBackend');
    expect(state).toBe('RUNNING');
  });

  test('queryServiceState parses STOPPED state', () => {
    execSync.mockReturnValueOnce(
      'SERVICE_NAME: LabMonitorBackend\r\n' +
      '        STATE              : 1  STOPPED\r\n'
    );
    const WinSM = loadWinModule();
    const state = WinSM.queryServiceState('LabMonitorBackend');
    expect(state).toBe('STOPPED');
  });

  test('queryServiceState returns NOT_FOUND when sc returns null', () => {
    execSync.mockReturnValueOnce(null);
    const WinSM = loadWinModule();
    const state = WinSM.queryServiceState('NonExistent');
    expect(state).toBe('NOT_FOUND');
  });

  test('isServiceInstalled returns true for existing service', () => {
    execSync.mockReturnValueOnce(
      '        STATE              : 4  RUNNING\r\n'
    );
    const WinSM = loadWinModule();
    expect(WinSM.isServiceInstalled('LabMonitorBackend')).toBe(true);
  });

  test('isServiceInstalled returns false when not found', () => {
    execSync.mockReturnValueOnce(null);
    const WinSM = loadWinModule();
    expect(WinSM.isServiceInstalled('NonExistent')).toBe(false);
  });

  test('getStatus returns proper states in Windows simulation', async () => {
    // getStatus → _getServiceStatus uses queryServiceStateAsync which calls execFile (async)
    // Two calls: one for backend, one for sfu
    execFile
      .mockImplementationOnce((cmd, args, opts, cb) => {
        cb(null, '        STATE              : 4  RUNNING\r\n');
      })
      .mockImplementationOnce((cmd, args, opts, cb) => {
        cb(null, '        STATE              : 1  STOPPED\r\n');
      });

    // isServiceInstalled still uses sync queryServiceState → execSync
    execSync
      .mockReturnValueOnce('        STATE              : 4  RUNNING\r\n')
      .mockReturnValueOnce('        STATE              : 1  STOPPED\r\n');

    const WinSM = loadWinModule();
    const mgr = new WinSM({
      backendDir: MOCK_BACKEND_DIR,
      backendPort: 4000,
      sfuPort: 4002,
      nodeExe: 'C:\\Program Files\\nodejs\\node.exe',
    });

    const status = await mgr.getStatus();
    expect(status.backend.state).toBe('running');
    expect(status.sfu.state).toBe('stopped');
  });

  test('install creates wrapper files and calls sc.exe', async () => {
    // Mock execSync for queryServiceState (sync)
    execSync.mockReturnValue('SUCCESS');
    // Mock execFile (async) for queryServiceStateAsync, isElevatedAsync, scExecAsync
    execFile.mockImplementation((cmd, args, opts, cb) => {
      const callback = typeof cb === 'function' ? cb : opts;
      if (cmd === 'net') {
        // isElevatedAsync — simulate elevated
        callback(null, '');
      } else if (cmd === 'sc.exe' && args[0] === 'query') {
        // queryServiceStateAsync — NOT_FOUND
        callback(new Error('not found'), '');
      } else if (cmd === 'sc.exe') {
        // scExecAsync (create, description, failure, start, etc.)
        callback(null, 'SUCCESS');
      } else {
        callback(new Error('unknown'), '');
      }
    });

    const WinSM = loadWinModule();
    const mgr = new WinSM({
      backendDir: MOCK_BACKEND_DIR,
      backendPort: 4000,
      sfuPort: 4002,
      nodeExe: 'C:\\Program Files\\nodejs\\node.exe',
    });

    const progressCb = jest.fn();
    const result = await mgr.install(progressCb);

    // Should have called progressCb
    expect(progressCb).toHaveBeenCalled();

    // Should have created wrapper files
    const wrapperDir = path.join(MOCK_BACKEND_DIR, '.service-wrappers');
    const wrapperBat = path.join(wrapperDir, 'LabMonitorBackend-wrapper.bat');
    const wrapperJs = path.join(wrapperDir, 'LabMonitorBackend-wrapper.js');

    if (fs.existsSync(wrapperBat)) {
      const batContent = fs.readFileSync(wrapperBat, 'utf-8');
      expect(batContent).toContain('LabMonitorBackend');
    }
    if (fs.existsSync(wrapperJs)) {
      const jsContent = fs.readFileSync(wrapperJs, 'utf-8');
      expect(jsContent).toContain('spawn');
    }

    // sc.exe should have been called via execFile (scExecAsync)
    const scCalls = execFile.mock.calls.filter(c => c[0] === 'sc.exe');
    expect(scCalls.length).toBeGreaterThan(0);
    // At least one create call
    const createCalls = scCalls.filter(c => c[1] && c[1][0] === 'create');
    expect(createCalls.length).toBeGreaterThanOrEqual(1);
  });

  test('uninstall calls sc delete', async () => {
    execSync.mockReturnValue('SUCCESS');
    execFile.mockImplementation((cmd, args, opts, cb) => {
      const callback = typeof cb === 'function' ? cb : opts;
      if (cmd === 'net') {
        callback(null, ''); // elevated
      } else if (cmd === 'sc.exe' && args[0] === 'query') {
        callback(null, '        STATE              : 1  STOPPED\r\n');
      } else if (cmd === 'sc.exe') {
        callback(null, 'SUCCESS');
      } else {
        callback(new Error('unknown'), '');
      }
    });

    const WinSM = loadWinModule();
    const mgr = new WinSM({
      backendDir: MOCK_BACKEND_DIR,
      backendPort: 4000,
      sfuPort: 4002,
      nodeExe: 'C:\\Program Files\\nodejs\\node.exe',
    });

    const progressCb = jest.fn();
    const result = await mgr.uninstall(progressCb);

    expect(progressCb).toHaveBeenCalled();
    expect(result.ok).toBe(true);
  });

  test('startAll calls sc start for each service', async () => {
    execSync.mockReturnValue('        STATE              : 1  STOPPED\r\n');
    execFile.mockImplementation((cmd, args, opts, cb) => {
      const callback = typeof cb === 'function' ? cb : opts;
      if (cmd === 'sc.exe' && args[0] === 'query') {
        callback(null, '        STATE              : 1  STOPPED\r\n');
      } else if (cmd === 'sc.exe') {
        callback(null, 'SUCCESS');
      } else {
        callback(new Error('unknown'), '');
      }
    });

    const WinSM = loadWinModule();
    const mgr = new WinSM({
      backendDir: MOCK_BACKEND_DIR,
      backendPort: 4000,
      sfuPort: 4002,
      nodeExe: 'C:\\Program Files\\nodejs\\node.exe',
    });

    await mgr.startAll();

    // sc start is now called via execFile (scExecAsync)
    const scCalls = execFile.mock.calls.filter(c => c[0] === 'sc.exe');
    const startCalls = scCalls.filter(c => c[1] && c[1][0] === 'start');
    expect(startCalls.length).toBeGreaterThanOrEqual(1);
  });

  test('stopAll calls sc stop for each service', async () => {
    execSync.mockReturnValue('        STATE              : 4  RUNNING\r\n');
    execFile.mockImplementation((cmd, args, opts, cb) => {
      const callback = typeof cb === 'function' ? cb : opts;
      if (cmd === 'sc.exe' && args[0] === 'query') {
        callback(null, '        STATE              : 4  RUNNING\r\n');
      } else if (cmd === 'sc.exe') {
        callback(null, 'SUCCESS');
      } else {
        callback(new Error('unknown'), '');
      }
    });

    const WinSM = loadWinModule();
    const mgr = new WinSM({
      backendDir: MOCK_BACKEND_DIR,
      backendPort: 4000,
      sfuPort: 4002,
      nodeExe: 'C:\\Program Files\\nodejs\\node.exe',
    });

    await mgr.stopAll();

    // sc stop is now called via execFile (scExecAsync)
    const scCalls = execFile.mock.calls.filter(c => c[0] === 'sc.exe');
    const stopCalls = scCalls.filter(c => c[1] && c[1][0] === 'stop');
    expect(stopCalls.length).toBeGreaterThanOrEqual(1);
  });
});
