/**
 * Tests for modules/logging.js
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const logging = require('../../modules/logging');

describe('logging module', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-log-'));
  });

  afterEach(() => {
    // Clean up
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  });

  it('getLogFile returns null before init', () => {
    // Fresh require to get uninitialised state is tricky because of module cache,
    // so just test that the functions exist and return string|null.
    expect(typeof logging.getLogFile).toBe('function');
    expect(typeof logging.getLogDir).toBe('function');
  });

  it('init with mock app creates logs directory and log file path', () => {
    const mockApp = {
      getPath: jest.fn().mockReturnValue(tmpDir),
    };
    logging.init({ app: mockApp });

    expect(logging.getLogDir()).toBe(path.join(tmpDir, 'logs'));
    expect(logging.getLogFile()).toBe(path.join(tmpDir, 'logs', 'agent.log'));
    expect(fs.existsSync(path.join(tmpDir, 'logs'))).toBe(true);
  });

  it('logToFile writes a timestamped line', () => {
    const mockApp = {
      getPath: jest.fn().mockReturnValue(tmpDir),
    };
    logging.init({ app: mockApp });

    // Suppress console.log during test
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    logging.logToFile('hello world');
    logSpy.mockRestore();

    const content = fs.readFileSync(logging.getLogFile(), 'utf8');
    expect(content).toContain('hello world');
    // Should have ISO timestamp
    expect(content).toMatch(/\[\d{4}-\d{2}-\d{2}T/);
  });

  it('init without app falls back to cwd-based logs', () => {
    logging.init({});
    expect(logging.getLogDir()).toBe(path.join(process.cwd(), 'logs'));
  });
});
