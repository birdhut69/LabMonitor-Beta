/**
 * LabMonitor Admin Master — Logger Unit Tests
 */

const { createLogger, getRecentLogs, setLevel, redactSecrets, redactMeta } = require('../src/main/logger');

describe('Logger', () => {
  test('createLogger returns object with log methods', () => {
    const log = createLogger('Test');
    expect(typeof log.info).toBe('function');
    expect(typeof log.warn).toBe('function');
    expect(typeof log.error).toBe('function');
    expect(typeof log.debug).toBe('function');
  });

  test('log entries appear in ring buffer', () => {
    const log = createLogger('TestBuffer');
    log.info('Test message 123');

    const recent = getRecentLogs(10);
    const found = recent.find(e => e.message === 'Test message 123' && e.component === 'TestBuffer');
    expect(found).toBeDefined();
    expect(found.level).toBe('info');
  });

  test('getRecentLogs respects count limit', () => {
    const log = createLogger('CountTest');
    for (let i = 0; i < 50; i++) {
      log.info(`Count line ${i}`);
    }

    const recent = getRecentLogs(5);
    expect(recent.length).toBeLessThanOrEqual(5);
  });

  test('getRecentLogs filters by level', () => {
    const log = createLogger('LevelTest');
    log.info('info msg');
    log.error('error msg');
    log.warn('warn msg');

    const errors = getRecentLogs(100, 'error');
    for (const entry of errors) {
      expect(entry.level).toBe('error');
    }
  });

  test('setLevel does not throw', () => {
    expect(() => setLevel('debug')).not.toThrow();
    expect(() => setLevel('error')).not.toThrow();
    expect(() => setLevel('invalid')).not.toThrow();
  });
});

// ===========================================================================
// Secret Redaction Tests
// ===========================================================================
describe('Secret Redaction', () => {
  test('redactSecrets redacts JWT tokens', () => {
    const input = 'found eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl in request';
    const result = redactSecrets(input);
    expect(result).not.toContain('eyJhbGci');
    expect(result).toContain('***JWT_REDACTED***');
  });

  test('redactSecrets redacts MongoDB URIs with credentials', () => {
    const input = 'connecting to mongodb://admin:secretPass123@localhost:27017/labmonitor';
    const result = redactSecrets(input);
    expect(result).not.toContain('secretPass123');
    expect(result).toContain('mongodb://***:***@');
  });

  test('redactSecrets preserves MongoDB URIs without credentials', () => {
    const input = 'connecting to mongodb://localhost:27017/labmonitor';
    const result = redactSecrets(input);
    expect(result).toContain('mongodb://localhost:27017/labmonitor');
  });

  test('redactSecrets redacts env var secrets (key=value)', () => {
    const input = 'JWT_SECRET=my_super_secret_key_1234';
    const result = redactSecrets(input);
    expect(result).not.toContain('my_super_secret_key_1234');
    expect(result).toContain('***REDACTED***');
  });

  test('redactSecrets redacts Bearer tokens', () => {
    const input = 'header value Bearer abc123def456ghi789 sent';
    const result = redactSecrets(input);
    expect(result).not.toContain('abc123def456');
    expect(result).toContain('***REDACTED***');
  });

  test('redactSecrets redacts long hex keys', () => {
    const hex = 'a'.repeat(64);
    const input = `key=${hex}`;
    const result = redactSecrets(input);
    expect(result).not.toContain(hex);
    expect(result).toContain('***HEX_KEY_REDACTED***');
  });

  test('redactSecrets handles non-string input gracefully', () => {
    expect(redactSecrets(123)).toBe(123);
    expect(redactSecrets(null)).toBe(null);
    expect(redactSecrets(undefined)).toBe(undefined);
  });

  test('redactMeta redacts secrets in nested objects', () => {
    const meta = {
      config: {
        mongoUri: 'mongodb://user:pass@host:27017/db',
        port: 4000,
      },
      token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0MTIzNDU2In0.abcdefghijk',
    };
    const result = redactMeta(meta);
    expect(result.config.mongoUri).toContain('***:***@');
    expect(result.config.mongoUri).not.toContain('pass');
    expect(result.token).toContain('***JWT_REDACTED***');
    expect(result.config.port).toBe(4000); // non-sensitive preserved
  });

  test('redactMeta handles null/undefined', () => {
    expect(redactMeta(null)).toBe(null);
    expect(redactMeta(undefined)).toBe(undefined);
  });

  test('redactMeta handles arrays', () => {
    const input = ['JWT_SECRET=abc123', 42, 'normal string'];
    const result = redactMeta(input);
    expect(Array.isArray(result)).toBe(true);
    expect(result[0]).toContain('***REDACTED***');
    expect(result[1]).toBe(42);
    expect(result[2]).toBe('normal string');
  });

  test('logged messages have secrets redacted in ring buffer', () => {
    setLevel('info'); // reset — earlier test may have set level to 'error'
    const log = createLogger('RedactRingBuf');
    log.info('JWT_SECRET=super_secret_value_here');

    const recent = getRecentLogs(2000);
    const entry = recent.find(e => e.component === 'RedactRingBuf');
    expect(entry).toBeDefined();
    expect(entry.message).not.toContain('super_secret_value_here');
    expect(entry.message).toContain('***REDACTED***');
  });
});
