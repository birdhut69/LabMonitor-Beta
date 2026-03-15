import { describe, it, expect } from 'vitest';
import { friendlyTimeAgo } from '../timeFormat';

describe('friendlyTimeAgo', () => {
  it('returns "never" for falsy input', () => {
    expect(friendlyTimeAgo(null)).toBe('never');
    expect(friendlyTimeAgo(undefined)).toBe('never');
    expect(friendlyTimeAgo('')).toBe('never');
  });

  it('returns "just now" for < 10 seconds ago', () => {
    const recent = new Date(Date.now() - 5000).toISOString();
    expect(friendlyTimeAgo(recent)).toBe('just now');
  });

  it('returns seconds ago for 10-59 seconds', () => {
    const date = new Date(Date.now() - 30000).toISOString();
    expect(friendlyTimeAgo(date)).toMatch(/\d+ seconds ago/);
  });

  it('returns minutes ago for 1-59 minutes', () => {
    const date = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    expect(friendlyTimeAgo(date)).toMatch(/\d+ minutes ago/);
  });

  it('returns hours ago for 1-23 hours', () => {
    const date = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
    expect(friendlyTimeAgo(date)).toMatch(/\d+ hours ago/);
  });

  it('returns locale date string for older than 24 hours', () => {
    const date = new Date(Date.now() - 2 * 86400 * 1000).toISOString();
    const result = friendlyTimeAgo(date);
    // Should NOT match the "ago" pattern
    expect(result).not.toMatch(/ago/);
    // Should be a formatted date string
    expect(result.length).toBeGreaterThan(5);
  });

  it('accepts Date objects', () => {
    expect(friendlyTimeAgo(new Date())).toBe('just now');
  });
});
