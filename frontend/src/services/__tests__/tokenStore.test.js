import { describe, it, expect, beforeEach, vi } from 'vitest';

describe('tokenStore', () => {
  beforeEach(() => {
    // Reset modules so each test gets a fresh tokenStore instance
    vi.resetModules();
    localStorage.clear();
  });

  it('returns null when no token is set', async () => {
    const { default: tokenStore } = await import('../../services/tokenStore');
    expect(tokenStore.getToken()).toBeNull();
  });

  it('stores and retrieves a token', async () => {
    const { default: tokenStore } = await import('../../services/tokenStore');
    tokenStore.setToken('test-token-123');
    expect(tokenStore.getToken()).toBe('test-token-123');
  });

  it('clears the token', async () => {
    const { default: tokenStore } = await import('../../services/tokenStore');
    tokenStore.setToken('abc');
    expect(tokenStore.getToken()).toBe('abc');
    tokenStore.clearToken();
    expect(tokenStore.getToken()).toBeNull();
  });

  it('migrates legacy labmonitor_token from localStorage', async () => {
    localStorage.setItem('labmonitor_token', 'legacy-token');
    const { default: tokenStore } = await import('../../services/tokenStore');
    expect(tokenStore.getToken()).toBe('legacy-token');
    // Legacy key should be removed after migration
    expect(localStorage.getItem('labmonitor_token')).toBeNull();
  });

  it('migrates legacy token key from localStorage', async () => {
    localStorage.setItem('token', 'old-token');
    const { default: tokenStore } = await import('../../services/tokenStore');
    expect(tokenStore.getToken()).toBe('old-token');
    expect(localStorage.getItem('token')).toBeNull();
  });

  it('prefers labmonitor_token over token when both exist', async () => {
    localStorage.setItem('labmonitor_token', 'preferred');
    localStorage.setItem('token', 'fallback');
    const { default: tokenStore } = await import('../../services/tokenStore');
    expect(tokenStore.getToken()).toBe('preferred');
  });
});
