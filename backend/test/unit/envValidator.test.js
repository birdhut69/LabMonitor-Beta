/**
 * Tests for utils/envValidator.js
 *
 * We test the pure helper functions (getConfig, getRequiredConfig,
 * getConfigNumber, getConfigBoolean) and the validateVariable logic
 * without triggering process.exit.
 */
const {
  getConfig,
  getRequiredConfig,
  getConfigNumber,
  getConfigBoolean,
  ENV_SCHEMA,
  validateEnvironment,
} = require('../../utils/envValidator');

describe('envValidator helpers', () => {
  describe('getConfig', () => {
    it('returns env value when set', () => {
      process.env.TEST_VAR_GC = 'hello';
      expect(getConfig('TEST_VAR_GC', 'default')).toBe('hello');
      delete process.env.TEST_VAR_GC;
    });

    it('returns default when env not set', () => {
      delete process.env.TEST_NO_EXIST;
      expect(getConfig('TEST_NO_EXIST', 'fallback')).toBe('fallback');
    });
  });

  describe('getRequiredConfig', () => {
    it('returns value when set', () => {
      process.env.TEST_REQ = 'abc';
      expect(getRequiredConfig('TEST_REQ')).toBe('abc');
      delete process.env.TEST_REQ;
    });

    it('throws when not set', () => {
      delete process.env.TEST_MISSING;
      expect(() => getRequiredConfig('TEST_MISSING')).toThrow('Required configuration');
    });
  });

  describe('getConfigNumber', () => {
    it('parses numeric env value', () => {
      process.env.TEST_NUM = '42';
      expect(getConfigNumber('TEST_NUM', 0)).toBe(42);
      delete process.env.TEST_NUM;
    });

    it('returns default for non-numeric value', () => {
      process.env.TEST_NAN = 'notANumber';
      expect(getConfigNumber('TEST_NAN', 99)).toBe(99);
      delete process.env.TEST_NAN;
    });

    it('returns default when not set', () => {
      delete process.env.TEST_NUM_MISS;
      expect(getConfigNumber('TEST_NUM_MISS', 10)).toBe(10);
    });
  });

  describe('getConfigBoolean', () => {
    it('returns true for "true"', () => {
      process.env.TEST_BOOL = 'true';
      expect(getConfigBoolean('TEST_BOOL', false)).toBe(true);
      delete process.env.TEST_BOOL;
    });

    it('returns true for "1"', () => {
      process.env.TEST_BOOL = '1';
      expect(getConfigBoolean('TEST_BOOL', false)).toBe(true);
      delete process.env.TEST_BOOL;
    });

    it('returns false for other values', () => {
      process.env.TEST_BOOL = 'no';
      expect(getConfigBoolean('TEST_BOOL', true)).toBe(false);
      delete process.env.TEST_BOOL;
    });

    it('returns default when not set', () => {
      delete process.env.TEST_BOOL_MISS;
      expect(getConfigBoolean('TEST_BOOL_MISS', true)).toBe(true);
    });
  });
});

describe('ENV_SCHEMA', () => {
  it('defines JWT_SECRET as required with minLength 32', () => {
    expect(ENV_SCHEMA.JWT_SECRET).toBeDefined();
    expect(ENV_SCHEMA.JWT_SECRET.required).toBe(true);
    expect(ENV_SCHEMA.JWT_SECRET.minLength).toBe(32);
  });

  it('defines MONGODB_URI as required with pattern', () => {
    expect(ENV_SCHEMA.MONGODB_URI).toBeDefined();
    expect(ENV_SCHEMA.MONGODB_URI.required).toBe(true);
    expect(ENV_SCHEMA.MONGODB_URI.pattern).toBeInstanceOf(RegExp);
  });
});

describe('validateEnvironment', () => {
  it('returns isValid true when skipped via option', () => {
    const result = validateEnvironment({ skipValidation: true });
    expect(result.isValid).toBe(true);
  });

  it('returns isValid true when SKIP_ENV_VALIDATION is set', () => {
    process.env.SKIP_ENV_VALIDATION = 'true';
    const result = validateEnvironment();
    expect(result.isValid).toBe(true);
    delete process.env.SKIP_ENV_VALIDATION;
  });

  it('detects missing required variables', () => {
    // Save and clear required vars
    const saved = {};
    ['JWT_SECRET', 'SESSION_SECRET', 'MONGODB_URI', 'NODE_ENV'].forEach((k) => {
      saved[k] = process.env[k];
      delete process.env[k];
    });
    // Suppress console output
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = validateEnvironment({ exitOnError: false });
    expect(result.isValid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);

    spy.mockRestore();
    // Restore
    Object.entries(saved).forEach(([k, v]) => {
      if (v !== undefined) process.env[k] = v;
    });
  });
});
