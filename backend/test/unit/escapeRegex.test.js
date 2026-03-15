/**
 * Tests for utils/escapeRegex.js
 */
const { escapeRegex, safeRegex, mongoRegex } = require('../../utils/escapeRegex');

describe('escapeRegex', () => {
  it('escapes all special regex characters', () => {
    const specials = '.*+?^${}()|[]\\';
    const result = escapeRegex(specials);
    expect(result).toBe('\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\');
  });

  it('leaves normal strings unchanged', () => {
    expect(escapeRegex('hello world')).toBe('hello world');
    expect(escapeRegex('abc123')).toBe('abc123');
  });

  it('returns empty string for non-string input', () => {
    expect(escapeRegex(123)).toBe('');
    expect(escapeRegex(null)).toBe('');
    expect(escapeRegex(undefined)).toBe('');
    expect(escapeRegex({})).toBe('');
  });

  it('handles empty string', () => {
    expect(escapeRegex('')).toBe('');
  });

  it('handles mixed normal and special characters', () => {
    expect(escapeRegex('user.name+tag')).toBe('user\\.name\\+tag');
  });
});

describe('safeRegex', () => {
  it('creates a case-insensitive regex by default', () => {
    const regex = safeRegex('hello');
    expect(regex).toBeInstanceOf(RegExp);
    expect(regex.flags).toBe('i');
    expect(regex.test('HELLO')).toBe(true);
  });

  it('escapes special characters in pattern', () => {
    const regex = safeRegex('file.txt');
    expect(regex.test('file.txt')).toBe(true);
    expect(regex.test('fileXtxt')).toBe(false); // dot is escaped
  });

  it('accepts custom flags', () => {
    const regex = safeRegex('hello', 'g');
    expect(regex.flags).toBe('g');
  });
});

describe('mongoRegex', () => {
  it('returns a $regex object with default options', () => {
    const result = mongoRegex('hello');
    expect(result).toEqual({ $regex: 'hello', $options: 'i' });
  });

  it('supports startsWith option', () => {
    const result = mongoRegex('hello', { startsWith: true });
    expect(result.$regex).toBe('^hello');
  });

  it('supports endsWith option', () => {
    const result = mongoRegex('hello', { endsWith: true });
    expect(result.$regex).toBe('hello$');
  });

  it('supports exact match option', () => {
    const result = mongoRegex('hello', { exact: true });
    expect(result.$regex).toBe('^hello$');
  });

  it('supports both startsWith and endsWith (same as exact)', () => {
    const result = mongoRegex('hello', { startsWith: true, endsWith: true });
    expect(result.$regex).toBe('^hello$');
  });

  it('escapes special characters', () => {
    const result = mongoRegex('user.name+tag');
    expect(result.$regex).toBe('user\\.name\\+tag');
  });

  it('accepts custom flags', () => {
    const result = mongoRegex('test', { flags: 'gi' });
    expect(result.$options).toBe('gi');
  });
});
