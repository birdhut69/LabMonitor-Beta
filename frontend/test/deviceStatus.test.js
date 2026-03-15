/**
 * Tests for frontend utility: deviceStatus
 * Validates stale device detection and online status calculation.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isDeviceStale, getRealOnlineStatus, friendlyTimeAgo, STALE_THRESHOLD_MS } from '../src/utils/deviceStatus';

describe('deviceStatus utilities', () => {

  describe('STALE_THRESHOLD_MS', () => {
    it('is 5 minutes', () => {
      expect(STALE_THRESHOLD_MS).toBe(5 * 60 * 1000);
    });
  });

  describe('isDeviceStale', () => {
    it('returns true when lastSeen is null', () => {
      expect(isDeviceStale({ lastSeen: null })).toBe(true);
    });

    it('returns true when lastSeen is undefined', () => {
      expect(isDeviceStale({})).toBe(true);
    });

    it('returns false when lastSeen is recent', () => {
      const device = { lastSeen: new Date().toISOString() };
      expect(isDeviceStale(device)).toBe(false);
    });

    it('returns true when lastSeen is older than threshold', () => {
      const old = new Date(Date.now() - STALE_THRESHOLD_MS - 1000).toISOString();
      expect(isDeviceStale({ lastSeen: old })).toBe(true);
    });

    it('returns false when lastSeen is exactly at threshold', () => {
      // At threshold boundary, not strictly stale
      const atThreshold = new Date(Date.now() - STALE_THRESHOLD_MS + 100).toISOString();
      expect(isDeviceStale({ lastSeen: atThreshold })).toBe(false);
    });
  });

  describe('getRealOnlineStatus', () => {
    it('returns false when device is offline', () => {
      expect(getRealOnlineStatus({ isOnline: false, lastSeen: new Date().toISOString() })).toBe(false);
    });

    it('returns true when device is online and recent', () => {
      expect(getRealOnlineStatus({ isOnline: true, lastSeen: new Date().toISOString() })).toBe(true);
    });

    it('returns false when device is online but stale', () => {
      const old = new Date(Date.now() - STALE_THRESHOLD_MS - 1000).toISOString();
      expect(getRealOnlineStatus({ isOnline: true, lastSeen: old })).toBe(false);
    });
  });

  describe('friendlyTimeAgo', () => {
    it('returns "Never" for null', () => {
      expect(friendlyTimeAgo(null)).toBe('Never');
    });

    it('returns "Never" for undefined', () => {
      expect(friendlyTimeAgo(undefined)).toBe('Never');
    });

    it('returns "Just now" for recent timestamps', () => {
      const now = new Date().toISOString();
      expect(friendlyTimeAgo(now)).toBe('Just now');
    });

    it('returns minutes ago for 3 minutes old', () => {
      const threeMinAgo = new Date(Date.now() - 3 * 60 * 1000).toISOString();
      expect(friendlyTimeAgo(threeMinAgo)).toBe('3m ago');
    });

    it('returns hours ago for 2 hours old', () => {
      const twoHrsAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      expect(friendlyTimeAgo(twoHrsAgo)).toBe('2h ago');
    });

    it('returns days ago for 3 days old', () => {
      const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
      expect(friendlyTimeAgo(threeDaysAgo)).toBe('3d ago');
    });
  });
});
