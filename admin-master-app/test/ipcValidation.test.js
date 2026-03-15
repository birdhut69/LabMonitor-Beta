/**
 * LabMonitor Admin Master — IPC Validation Unit Tests
 *
 * Tests all validators in ipcValidation.js for both accept and reject paths.
 */

const {
  ValidationError,
  validateServiceName,
  validatePort,
  validateMongoUri,
  validateString,
  validateBoolean,
  validateExternalUrl,
  validateSetupConfig,
  validateLogOpts,
  VALID_SERVICE_NAMES,
  MIN_PORT,
  MAX_PORT,
} = require('../src/main/ipcValidation');

describe('IPC Validation', () => {
  // ─── ValidationError ─────────────────────────────────────────
  describe('ValidationError', () => {
    test('includes channel in message', () => {
      const err = new ValidationError('test:channel', 'bad input');
      expect(err.message).toContain('test:channel');
      expect(err.message).toContain('bad input');
      expect(err.channel).toBe('test:channel');
      expect(err.name).toBe('ValidationError');
    });

    test('is instanceof Error', () => {
      const err = new ValidationError('ch', 'msg');
      expect(err).toBeInstanceOf(Error);
    });
  });

  // ─── validateServiceName ──────────────────────────────────────
  describe('validateServiceName', () => {
    test('accepts valid service names', () => {
      VALID_SERVICE_NAMES.forEach(name => {
        expect(validateServiceName('test', name)).toBe(name);
      });
    });

    test('rejects invalid service name', () => {
      expect(() => validateServiceName('test', 'InvalidService')).toThrow(ValidationError);
      expect(() => validateServiceName('test', 'backend')).toThrow(ValidationError); // case-sensitive
      expect(() => validateServiceName('test', '')).toThrow(ValidationError);
    });

    test('rejects non-string input', () => {
      expect(() => validateServiceName('test', 123)).toThrow(ValidationError);
      expect(() => validateServiceName('test', null)).toThrow(ValidationError);
      expect(() => validateServiceName('test', undefined)).toThrow(ValidationError);
      expect(() => validateServiceName('test', {})).toThrow(ValidationError);
    });

    test('rejects prototype pollution attempts', () => {
      expect(() => validateServiceName('test', '__proto__')).toThrow(ValidationError);
      expect(() => validateServiceName('test', 'constructor')).toThrow(ValidationError);
    });
  });

  // ─── validatePort ─────────────────────────────────────────────
  describe('validatePort', () => {
    test('accepts valid ports', () => {
      expect(validatePort('test', 4000)).toBe(4000);
      expect(validatePort('test', MIN_PORT)).toBe(MIN_PORT);
      expect(validatePort('test', MAX_PORT)).toBe(MAX_PORT);
    });

    test('accepts string numbers', () => {
      expect(validatePort('test', '4000')).toBe(4000);
    });

    test('rejects privileged ports', () => {
      expect(() => validatePort('test', 80)).toThrow(ValidationError);
      expect(() => validatePort('test', 443)).toThrow(ValidationError);
      expect(() => validatePort('test', 0)).toThrow(ValidationError);
    });

    test('rejects out-of-range ports', () => {
      expect(() => validatePort('test', 70000)).toThrow(ValidationError);
      expect(() => validatePort('test', -1)).toThrow(ValidationError);
    });

    test('rejects non-integer ports', () => {
      expect(() => validatePort('test', 3.5)).toThrow(ValidationError);
      expect(() => validatePort('test', NaN)).toThrow(ValidationError);
      expect(() => validatePort('test', 'abc')).toThrow(ValidationError);
    });
  });

  // ─── validateMongoUri ─────────────────────────────────────────
  describe('validateMongoUri', () => {
    test('accepts valid mongodb URIs', () => {
      expect(validateMongoUri('test', 'mongodb://localhost:27017/labmonitor')).toContain('mongodb://');
      expect(validateMongoUri('test', 'mongodb+srv://host/db')).toContain('mongodb+srv://');
    });

    test('rejects non-mongodb URIs', () => {
      expect(() => validateMongoUri('test', 'http://localhost:27017')).toThrow(ValidationError);
      expect(() => validateMongoUri('test', 'postgres://localhost/db')).toThrow(ValidationError);
    });

    test('rejects empty or non-string', () => {
      expect(() => validateMongoUri('test', '')).toThrow(ValidationError);
      expect(() => validateMongoUri('test', 123)).toThrow(ValidationError);
      expect(() => validateMongoUri('test', null)).toThrow(ValidationError);
    });

    test('rejects excessively long URIs', () => {
      const longUri = 'mongodb://localhost/' + 'a'.repeat(2000);
      expect(() => validateMongoUri('test', longUri)).toThrow(ValidationError);
    });
  });

  // ─── validateString ───────────────────────────────────────────
  describe('validateString', () => {
    test('accepts normal strings', () => {
      expect(validateString('test', 'hello', 'field')).toBe('hello');
      expect(validateString('test', '', 'field')).toBe('');
    });

    test('rejects strings with null bytes', () => {
      expect(() => validateString('test', 'hello\0world', 'field')).toThrow(ValidationError);
    });

    test('rejects overly long strings', () => {
      expect(() => validateString('test', 'x'.repeat(2000), 'field', 100)).toThrow(ValidationError);
    });

    test('rejects non-strings', () => {
      expect(() => validateString('test', 123, 'field')).toThrow(ValidationError);
      expect(() => validateString('test', {}, 'field')).toThrow(ValidationError);
    });
  });

  // ─── validateBoolean ──────────────────────────────────────────
  describe('validateBoolean', () => {
    test('accepts true and false', () => {
      expect(validateBoolean('test', true, 'flag')).toBe(true);
      expect(validateBoolean('test', false, 'flag')).toBe(false);
    });

    test('rejects truthy/falsy non-booleans', () => {
      expect(() => validateBoolean('test', 1, 'flag')).toThrow(ValidationError);
      expect(() => validateBoolean('test', 0, 'flag')).toThrow(ValidationError);
      expect(() => validateBoolean('test', 'true', 'flag')).toThrow(ValidationError);
      expect(() => validateBoolean('test', null, 'flag')).toThrow(ValidationError);
    });
  });

  // ─── validateExternalUrl ──────────────────────────────────────
  describe('validateExternalUrl', () => {
    test('accepts http/https URLs', () => {
      expect(validateExternalUrl('test', 'https://example.com')).toBe('https://example.com');
      expect(validateExternalUrl('test', 'http://localhost:8080')).toBe('http://localhost:8080');
    });

    test('rejects javascript: protocol', () => {
      expect(() => validateExternalUrl('test', 'javascript:alert(1)')).toThrow(ValidationError);
    });

    test('rejects file: protocol', () => {
      expect(() => validateExternalUrl('test', 'file:///etc/passwd')).toThrow(ValidationError);
    });

    test('rejects data: protocol', () => {
      expect(() => validateExternalUrl('test', 'data:text/html,<h1>XSS</h1>')).toThrow(ValidationError);
    });

    test('rejects ftp: protocol', () => {
      expect(() => validateExternalUrl('test', 'ftp://attacker.com/malware')).toThrow(ValidationError);
    });

    test('rejects non-strings', () => {
      expect(() => validateExternalUrl('test', 123)).toThrow(ValidationError);
      expect(() => validateExternalUrl('test', null)).toThrow(ValidationError);
    });

    test('rejects empty strings', () => {
      expect(() => validateExternalUrl('test', '')).toThrow(ValidationError);
    });

    test('rejects overly long URLs', () => {
      expect(() => validateExternalUrl('test', 'https://x.com/' + 'a'.repeat(3000))).toThrow(ValidationError);
    });

    test('rejects malformed URLs', () => {
      expect(() => validateExternalUrl('test', 'not-a-url')).toThrow(ValidationError);
    });
  });

  // ─── validateSetupConfig ──────────────────────────────────────
  describe('validateSetupConfig', () => {
    test('accepts valid config', () => {
      const result = validateSetupConfig('test', {
        labName: 'Test Lab',
        backendPort: 4000,
        sfuPort: 4002,
        mongoUri: 'mongodb://localhost:27017/labmonitor',
      });
      expect(result.labName).toBe('Test Lab');
      expect(result.backendPort).toBe(4000);
      expect(result.sfuPort).toBe(4002);
      expect(result.mongoUri).toContain('mongodb://');
    });

    test('accepts partial config', () => {
      const result = validateSetupConfig('test', { labName: 'Lab' });
      expect(result.labName).toBe('Lab');
      expect(result.backendPort).toBeUndefined();
    });

    test('accepts empty object', () => {
      const result = validateSetupConfig('test', {});
      expect(result).toEqual({});
    });

    test('rejects non-object', () => {
      expect(() => validateSetupConfig('test', 'string')).toThrow(ValidationError);
      expect(() => validateSetupConfig('test', null)).toThrow(ValidationError);
      expect(() => validateSetupConfig('test', 42)).toThrow(ValidationError);
    });

    test('rejects arrays', () => {
      expect(() => validateSetupConfig('test', [1, 2, 3])).toThrow(ValidationError);
    });

    test('rejects config with invalid port', () => {
      expect(() => validateSetupConfig('test', { backendPort: 80 })).toThrow(ValidationError);
    });

    test('rejects config with invalid mongoUri', () => {
      expect(() => validateSetupConfig('test', { mongoUri: 'http://bad' })).toThrow(ValidationError);
    });

    test('rejects overly long lab name', () => {
      expect(() => validateSetupConfig('test', { labName: 'x'.repeat(200) })).toThrow(ValidationError);
    });
  });

  // ─── validateLogOpts ──────────────────────────────────────────
  describe('validateLogOpts', () => {
    test('returns defaults for null/undefined', () => {
      expect(validateLogOpts('test', null)).toEqual({ count: 200, level: null });
      expect(validateLogOpts('test', undefined)).toEqual({ count: 200, level: null });
    });

    test('clamps count to max 5000', () => {
      const result = validateLogOpts('test', { count: 99999 });
      expect(result.count).toBe(5000);
    });

    test('clamps count to min 1', () => {
      const result = validateLogOpts('test', { count: -5 });
      expect(result.count).toBe(1);
    });

    test('accepts valid level filter', () => {
      expect(validateLogOpts('test', { level: 'error' }).level).toBe('error');
      expect(validateLogOpts('test', { level: 'warn' }).level).toBe('warn');
      expect(validateLogOpts('test', { level: 'info' }).level).toBe('info');
      expect(validateLogOpts('test', { level: 'debug' }).level).toBe('debug');
    });

    test('ignores invalid level strings', () => {
      expect(validateLogOpts('test', { level: 'CRITICAL' }).level).toBeNull();
      expect(validateLogOpts('test', { level: 'trace' }).level).toBeNull();
    });

    test('ignores non-string level', () => {
      expect(validateLogOpts('test', { level: 42 }).level).toBeNull();
      expect(validateLogOpts('test', { level: true }).level).toBeNull();
    });
  });
});
