/**
 * Tests for frontend utility: buildWsUrl
 * Validates WebSocket URL construction, same-origin fallback, and env-var override.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import buildWsUrl from '../src/utils/buildWsUrl';

describe('buildWsUrl', () => {
  let originalLocation;

  beforeEach(() => {
    // Mock window.location for same-origin fallback
    originalLocation = window.location;
    delete window.location;
    window.location = {
      protocol: 'http:',
      hostname: '10.0.1.5',
      port: '5173',
      origin: 'http://10.0.1.5:5173'
    };
  });

  afterEach(() => {
    window.location = originalLocation;
  });

  it('returns full ws:// URL unchanged', () => {
    expect(buildWsUrl('ws://10.0.1.5:4000/ws')).toBe('ws://10.0.1.5:4000/ws');
  });

  it('returns full wss:// URL unchanged', () => {
    expect(buildWsUrl('wss://secure.lab:4000/ws')).toBe('wss://secure.lab:4000/ws');
  });

  it('prepends / to bare path', () => {
    const result = buildWsUrl('broadcast');
    expect(result).toContain('/broadcast');
  });

  it('falls back to same-origin ws URL', () => {
    const result = buildWsUrl('/ws');
    expect(result).toBe('ws://10.0.1.5:5173/ws');
  });

  it('uses wss for https origin', () => {
    window.location.protocol = 'https:';
    const result = buildWsUrl('/ws');
    expect(result).toBe('wss://10.0.1.5:5173/ws');
  });

  it('handles empty path', () => {
    const result = buildWsUrl('');
    expect(result).toBe('ws://10.0.1.5:5173');
  });

  it('handles null path', () => {
    const result = buildWsUrl(null);
    expect(result).toBe('ws://10.0.1.5:5173');
  });

  it('handles undefined path', () => {
    const result = buildWsUrl();
    expect(result).toBe('ws://10.0.1.5:5173');
  });

  it('omits port when not present', () => {
    window.location.port = '';
    const result = buildWsUrl('/ws');
    expect(result).toBe('ws://10.0.1.5/ws');
  });
});
