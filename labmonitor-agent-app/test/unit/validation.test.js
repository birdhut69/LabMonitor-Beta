/**
 * Tests for modules/validation.js
 */
const {
  sanitizeString,
  sanitizeObject,
  isValidSessionId,
  validateCommandResultPayload,
  normalizeUrl,
} = require('../../modules/validation');

describe('validation module', () => {
  // ---- sanitizeString ----
  describe('sanitizeString', () => {
    it('escapes HTML special characters', () => {
      expect(sanitizeString('<script>')).toBe('&lt;script&gt;');
      expect(sanitizeString('"hello"')).toBe('&quot;hello&quot;');
      expect(sanitizeString("it's")).toBe("it&#x27;s");
      expect(sanitizeString('a&b')).toBe('a&amp;b');
    });

    it('truncates to max length', () => {
      const long = 'a'.repeat(3000);
      expect(sanitizeString(long, 100).length).toBe(100);
    });

    it('returns non-string values unchanged', () => {
      expect(sanitizeString(42)).toBe(42);
      expect(sanitizeString(null)).toBe(null);
      expect(sanitizeString(undefined)).toBe(undefined);
    });

    it('uses default max of 2000', () => {
      const str = 'x'.repeat(2500);
      expect(sanitizeString(str).length).toBe(2000);
    });
  });

  // ---- sanitizeObject ----
  describe('sanitizeObject', () => {
    it('sanitizes string values in an object', () => {
      const result = sanitizeObject({ name: '<b>test</b>', count: 5 });
      expect(result.name).toBe('&lt;b&gt;test&lt;/b&gt;');
      expect(result.count).toBe(5);
    });

    it('handles nested objects', () => {
      const result = sanitizeObject({ a: { b: '<x>' } });
      expect(result.a.b).toBe('&lt;x&gt;');
    });

    it('handles arrays', () => {
      const result = sanitizeObject(['<a>', 'ok']);
      expect(result[0]).toBe('&lt;a&gt;');
      expect(result[1]).toBe('ok');
    });

    it('limits recursion depth to 6', () => {
      // Build deeply nested object (9 levels deep)
      let obj = { val: '<script>' };
      for (let i = 0; i < 8; i++) obj = { child: obj };
      const result = sanitizeObject(obj);
      // At depth <= 6, values are sanitized. At depth > 6, returned raw.
      let deep = result;
      for (let i = 0; i < 8; i++) deep = deep.child;
      // depth 8 is beyond limit, raw value returned un-sanitized
      expect(deep.val).toBe('<script>');
    });

    it('returns null/non-objects unchanged', () => {
      expect(sanitizeObject(null)).toBe(null);
      expect(sanitizeObject(42)).toBe(42);
    });
  });

  // ---- isValidSessionId ----
  describe('isValidSessionId', () => {
    it('accepts non-empty strings', () => {
      expect(isValidSessionId('abc')).toBe(true);
      expect(isValidSessionId('123')).toBe(true);
    });

    it('accepts numbers', () => {
      expect(isValidSessionId(42)).toBe(true);
    });

    it('rejects falsy values', () => {
      expect(isValidSessionId('')).toBe(false);
      expect(isValidSessionId(null)).toBe(false);
      expect(isValidSessionId(undefined)).toBe(false);
      expect(isValidSessionId(0)).toBe(false);
    });
  });

  // ---- validateCommandResultPayload ----
  describe('validateCommandResultPayload', () => {
    it('accepts valid payload', () => {
      const result = validateCommandResultPayload({ id: 'cmd1', status: 'ok' });
      expect(result).toEqual({ valid: true });
    });

    it('rejects non-objects', () => {
      expect(validateCommandResultPayload(null).valid).toBe(false);
      expect(validateCommandResultPayload('str').valid).toBe(false);
    });

    it('rejects missing id', () => {
      const result = validateCommandResultPayload({ status: 'ok' });
      expect(result).toEqual({ valid: false, reason: 'missing_id' });
    });

    it('rejects missing status', () => {
      const result = validateCommandResultPayload({ id: 'x' });
      expect(result).toEqual({ valid: false, reason: 'missing_status' });
    });

    it('rejects non-string status', () => {
      const result = validateCommandResultPayload({ id: 'x', status: 123 });
      expect(result).toEqual({ valid: false, reason: 'missing_status' });
    });
  });

  // ---- normalizeUrl ----
  describe('normalizeUrl', () => {
    it('adds http:// when scheme is missing', () => {
      expect(normalizeUrl('example.com')).toBe('http://example.com');
    });

    it('preserves https://', () => {
      expect(normalizeUrl('https://secure.com')).toBe('https://secure.com');
    });

    it('strips trailing slash', () => {
      expect(normalizeUrl('http://example.com/')).toBe('http://example.com');
    });

    it('trims whitespace', () => {
      expect(normalizeUrl('  http://example.com  ')).toBe('http://example.com');
    });

    it('returns empty string for falsy input', () => {
      expect(normalizeUrl('')).toBe('');
      expect(normalizeUrl(null)).toBe('');
      expect(normalizeUrl(undefined)).toBe('');
    });
  });
});
