/**
 * Tests for frontend utility: timeFormat
 * Validates friendlyTimeAgo helper.
 */

import { describe, it, expect } from 'vitest';
import { friendlyTimeAgo } from '../src/utils/timeFormat';

describe('timeFormat — friendlyTimeAgo', () => {
  it('returns "never" for null/undefined', () => {
    expect(friendlyTimeAgo(null)).toBe('never');
    expect(friendlyTimeAgo(undefined)).toBe('never');
  });

  it('returns "just now" for very recent', () => {
    const now = new Date().toISOString();
    const result = friendlyTimeAgo(now);
    expect(result).toBe('just now');
  });

  it('returns seconds ago for <60s', () => {
    const thirtySecAgo = new Date(Date.now() - 30 * 1000).toISOString();
    expect(friendlyTimeAgo(thirtySecAgo)).toBe('30 seconds ago');
  });

  it('returns minutes ago for <60min', () => {
    const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    expect(friendlyTimeAgo(fiveMinAgo)).toBe('5 minutes ago');
  });

  it('returns hours ago for <24h', () => {
    const twoHrsAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    expect(friendlyTimeAgo(twoHrsAgo)).toBe('2 hours ago');
  });

  it('returns locale string for old dates', () => {
    const oldDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const result = friendlyTimeAgo(oldDate);
    // Should be a locale date string, not a relative time
    expect(result).not.toContain('ago');
  });
  
  it('handles Date objects', () => {
    const now = new Date();
    const result = friendlyTimeAgo(now);
    expect(result).toBe('just now');
  });
});
