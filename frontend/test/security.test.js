/**
 * Tests for frontend utility: security
 * Validates escapeHtml, sanitizeHtml, sanitizeInput, isValidEmail, isValidUrl.
 */

import { describe, it, expect } from 'vitest';
import { escapeHtml, sanitizeHtml, sanitizeInput, isValidEmail, isValidUrl } from '../src/utils/security';

describe('security utilities', () => {

  // =======================
  // escapeHtml
  // =======================
  describe('escapeHtml', () => {
    it('escapes & characters', () => {
      expect(escapeHtml('a&b')).toBe('a&amp;b');
    });

    it('escapes < and > characters', () => {
      expect(escapeHtml('<script>')).toBe('&lt;script&gt;');
    });

    it('escapes quotes', () => {
      expect(escapeHtml('"hello"')).toBe('&quot;hello&quot;');
      expect(escapeHtml("'hello'")).toBe('&#x27;hello&#x27;');
    });

    it('escapes backticks and equals', () => {
      expect(escapeHtml('`=`')).toBe('&#x60;&#x3D;&#x60;');
    });

    it('returns empty string for non-string input', () => {
      expect(escapeHtml(null)).toBe('');
      expect(escapeHtml(undefined)).toBe('');
      expect(escapeHtml(123)).toBe('');
    });

    it('handles empty string', () => {
      expect(escapeHtml('')).toBe('');
    });

    it('leaves safe text unchanged', () => {
      expect(escapeHtml('Hello World')).toBe('Hello World');
    });
  });

  // =======================
  // sanitizeHtml
  // =======================
  describe('sanitizeHtml', () => {
    it('removes script tags', () => {
      const result = sanitizeHtml('<p>Hello</p><script>alert("xss")</script>');
      expect(result).not.toContain('<script');
      expect(result).toContain('<p>Hello</p>');
    });

    it('removes onclick handlers', () => {
      const result = sanitizeHtml('<div onclick="alert(1)">text</div>');
      expect(result).not.toContain('onclick');
    });

    it('removes javascript: URLs', () => {
      const result = sanitizeHtml('<a href="javascript:alert(1)">link</a>');
      expect(result).not.toContain('javascript:');
    });

    it('removes iframe tags', () => {
      const result = sanitizeHtml('<iframe src="evil.com"></iframe>');
      expect(result).not.toContain('<iframe');
    });

    it('returns empty for non-string', () => {
      expect(sanitizeHtml(null)).toBe('');
      expect(sanitizeHtml(42)).toBe('');
    });
  });

  // =======================
  // sanitizeInput
  // =======================
  describe('sanitizeInput', () => {
    it('trims whitespace', () => {
      expect(sanitizeInput('  hello  ')).toBe('hello');
    });

    it('removes null bytes', () => {
      expect(sanitizeInput('he\x00llo')).toBe('hello');
    });

    it('returns empty for non-string', () => {
      expect(sanitizeInput(null)).toBe('');
      expect(sanitizeInput(undefined)).toBe('');
    });

    it('enforces maxLength', () => {
      expect(sanitizeInput('abcdefgh', { maxLength: 3 })).toBe('abc');
    });

    it('removes $ in strict mode', () => {
      expect(sanitizeInput('$gt: 5', { strict: true })).toBe('gt: 5');
    });

    it('preserves normal input', () => {
      expect(sanitizeInput('John Doe')).toBe('John Doe');
    });
  });

  // =======================
  // isValidEmail
  // =======================
  describe('isValidEmail', () => {
    it('accepts valid email', () => {
      expect(isValidEmail('user@example.com')).toBe(true);
    });

    it('rejects missing @', () => {
      expect(isValidEmail('userexample.com')).toBe(false);
    });

    it('rejects missing domain', () => {
      expect(isValidEmail('user@')).toBe(false);
    });

    it('rejects too long email', () => {
      const longEmail = 'a'.repeat(251) + '@b.c';
      expect(isValidEmail(longEmail)).toBe(false);
    });

    it('returns false for non-string', () => {
      expect(isValidEmail(null)).toBe(false);
      expect(isValidEmail(123)).toBe(false);
    });
  });

  // =======================
  // isValidUrl
  // =======================
  describe('isValidUrl', () => {
    it('accepts http URLs', () => {
      expect(isValidUrl('http://example.com')).toBe(true);
    });

    it('accepts https URLs', () => {
      expect(isValidUrl('https://example.com')).toBe(true);
    });

    it('rejects ftp URLs by default', () => {
      expect(isValidUrl('ftp://example.com')).toBe(false);
    });

    it('rejects non-string input', () => {
      expect(isValidUrl(null)).toBe(false);
    });

    it('rejects invalid URLs', () => {
      expect(isValidUrl('not a url')).toBe(false);
    });

    it('accepts custom protocols when specified', () => {
      expect(isValidUrl('ftp://example.com', { allowedProtocols: ['ftp:'] })).toBe(true);
    });
  });
});
