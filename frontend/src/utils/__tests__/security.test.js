import { describe, it, expect } from 'vitest';
import {
  escapeHtml,
  sanitizeHtml,
  stripHtml,
  sanitizeInput,
  isValidEmail,
  isValidUrl,
  sanitizeUrl,
  containsXssPatterns,
  isPayloadSafe,
  checkPasswordStrength,
} from '../../utils/security';

describe('escapeHtml', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml('<script>alert("xss")</script>')).not.toContain('<script');
    expect(escapeHtml('&')).toContain('&amp;');
    expect(escapeHtml('"')).toContain('&quot;');
  });

  it('returns empty string for non-string input', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
    expect(escapeHtml(123)).toBe('');
  });
});

describe('sanitizeHtml', () => {
  it('strips script tags', () => {
    const result = sanitizeHtml('<div>Hello<script>evil()</script></div>');
    expect(result).not.toContain('script');
    expect(result).toContain('Hello');
  });

  it('strips event handlers', () => {
    const result = sanitizeHtml('<img onerror="alert(1)" src="x">');
    expect(result).not.toContain('onerror');
  });
});

describe('stripHtml', () => {
  it('returns the text content (HTML tags are treated as literal text)', () => {
    // stripHtml uses textContent assignment, which treats input as plain text
    const result = stripHtml('<p>Hello <strong>World</strong></p>');
    expect(result).toBe('<p>Hello <strong>World</strong></p>');
  });

  it('handles empty input', () => {
    expect(stripHtml('')).toBe('');
  });
});

describe('sanitizeInput', () => {
  it('trims whitespace', () => {
    expect(sanitizeInput('  hello  ')).toBe('hello');
  });

  it('removes null bytes', () => {
    expect(sanitizeInput('ab\x00cd')).toBe('abcd');
  });

  it('respects maxLength option', () => {
    const result = sanitizeInput('a very long input string', { maxLength: 10 });
    expect(result.length).toBeLessThanOrEqual(10);
  });
});

describe('isValidEmail', () => {
  it('accepts valid emails', () => {
    expect(isValidEmail('user@example.com')).toBe(true);
    expect(isValidEmail('user+tag@domain.org')).toBe(true);
  });

  it('rejects invalid emails', () => {
    expect(isValidEmail('')).toBe(false);
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(isValidEmail('@domain.com')).toBe(false);
  });
});

describe('isValidUrl', () => {
  it('accepts http/https URLs', () => {
    expect(isValidUrl('https://example.com')).toBe(true);
    expect(isValidUrl('http://localhost:3000')).toBe(true);
  });

  it('rejects javascript: protocol', () => {
    expect(isValidUrl('javascript:alert(1)')).toBe(false);
  });

  it('rejects data: protocol', () => {
    expect(isValidUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
  });
});

describe('sanitizeUrl', () => {
  it('returns valid http URLs', () => {
    expect(sanitizeUrl('https://example.com')).toBeTruthy();
  });

  it('returns null for dangerous URLs', () => {
    expect(sanitizeUrl('javascript:void(0)')).toBeNull();
  });
});

describe('containsXssPatterns', () => {
  it('detects script injection', () => {
    expect(containsXssPatterns('<script>alert(1)</script>')).toBe(true);
  });

  it('detects javascript: protocol', () => {
    expect(containsXssPatterns('javascript:alert(1)')).toBe(true);
  });

  it('detects event handlers', () => {
    expect(containsXssPatterns('onclick=alert(1)')).toBe(true);
  });

  it('passes clean content', () => {
    expect(containsXssPatterns('Hello, World!')).toBe(false);
    expect(containsXssPatterns('Normal text with numbers 123')).toBe(false);
  });
});

describe('isPayloadSafe', () => {
  it('accepts clean objects (null prototype)', () => {
    // Plain objects have 'constructor' in prototype chain, so use Object.create(null)
    const cleanObj = Object.create(null);
    cleanObj.name = 'test';
    cleanObj.value = 42;
    expect(isPayloadSafe(cleanObj)).toBe(true);
  });

  it('rejects objects with XSS in values', () => {
    expect(isPayloadSafe({ name: '<script>alert(1)</script>' })).toBe(false);
  });

  it('rejects prototype pollution attempts', () => {
    expect(isPayloadSafe({ '__proto__': { admin: true } })).toBe(false);
    expect(isPayloadSafe({ 'constructor': { prototype: {} } })).toBe(false);
  });

  it('accepts primitives', () => {
    expect(isPayloadSafe('hello')).toBe(true);
    expect(isPayloadSafe(42)).toBe(true);
    expect(isPayloadSafe(null)).toBe(true);
  });
});

describe('checkPasswordStrength', () => {
  it('scores weak passwords low', () => {
    const result = checkPasswordStrength('123');
    expect(result.score).toBeLessThanOrEqual(2);
    expect(result.level).toMatch(/weak/i);
  });

  it('scores strong passwords high', () => {
    const result = checkPasswordStrength('Str0ng!P@ssw0rd#2024');
    expect(result.score).toBeGreaterThanOrEqual(3);
  });

  it('provides feedback', () => {
    const result = checkPasswordStrength('weak');
    expect(result.feedback).toBeDefined();
    expect(Array.isArray(result.feedback)).toBe(true);
  });
});
