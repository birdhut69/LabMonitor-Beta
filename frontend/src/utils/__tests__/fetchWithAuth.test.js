import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock tokenStore before importing the module under test
vi.mock('../../services/tokenStore', () => ({
  default: { getToken: vi.fn(() => null), setToken: vi.fn(), clearToken: vi.fn() },
}));
vi.mock('../security', () => ({
  getCsrfHeaders: vi.fn(async () => ({ 'x-csrf-token': 'csrf123' })),
}));

import { fetchWithAuth, getAuthHeaders } from '../fetchWithAuth';
import tokenStore from '../../services/tokenStore';
import { getCsrfHeaders } from '../security';

describe('getAuthHeaders', () => {
  beforeEach(() => {
    tokenStore.getToken.mockReturnValue(null);
  });

  it('returns Content-Type header by default', () => {
    const headers = getAuthHeaders();
    expect(headers['Content-Type']).toBe('application/json');
  });

  it('omits Content-Type when contentType=false', () => {
    const headers = getAuthHeaders(false);
    expect(headers['Content-Type']).toBeUndefined();
  });

  it('adds Authorization header when token exists', () => {
    tokenStore.getToken.mockReturnValue('my-jwt');
    const headers = getAuthHeaders();
    expect(headers['Authorization']).toBe('Bearer my-jwt');
  });

  it('omits Authorization header when no token', () => {
    tokenStore.getToken.mockReturnValue(null);
    const headers = getAuthHeaders();
    expect(headers['Authorization']).toBeUndefined();
  });
});

describe('fetchWithAuth', () => {
  let fetchSpy;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    tokenStore.getToken.mockReturnValue('token123');
    getCsrfHeaders.mockResolvedValue({ 'x-csrf-token': 'csrf123' });
    // Set window.location.origin for same-origin checks
    Object.defineProperty(window, 'location', {
      value: { origin: 'http://localhost:5173' },
      writable: true,
    });
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('sends GET request with auth header for relative URL', async () => {
    await fetchWithAuth('/api/devices');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchSpy.mock.calls[0];
    expect(url).toBe('/api/devices');
    expect(opts.method).toBe('GET');
    expect(opts.headers['Authorization']).toBe('Bearer token123');
    expect(opts.credentials).toBe('include');
  });

  it('sets Content-Type to application/json by default', async () => {
    await fetchWithAuth('/api/test');
    const opts = fetchSpy.mock.calls[0][1];
    expect(opts.headers['Content-Type']).toBe('application/json');
  });

  it('omits Content-Type for FormData bodies', async () => {
    const form = new FormData();
    form.append('file', 'data');
    await fetchWithAuth('/api/upload', { method: 'POST', body: form });
    const opts = fetchSpy.mock.calls[0][1];
    expect(opts.headers['Content-Type']).toBeUndefined();
  });

  it('attaches CSRF headers for POST requests', async () => {
    await fetchWithAuth('/api/action', { method: 'POST' });
    expect(getCsrfHeaders).toHaveBeenCalled();
    const opts = fetchSpy.mock.calls[0][1];
    expect(opts.headers['x-csrf-token']).toBe('csrf123');
  });

  it('attaches CSRF headers for DELETE requests', async () => {
    await fetchWithAuth('/api/item/1', { method: 'DELETE' });
    expect(getCsrfHeaders).toHaveBeenCalled();
  });

  it('does NOT attach CSRF headers for GET requests', async () => {
    await fetchWithAuth('/api/data');
    expect(getCsrfHeaders).not.toHaveBeenCalled();
  });

  it('does not attach Authorization for cross-origin URL', async () => {
    tokenStore.getToken.mockReturnValue('secret-token');
    await fetchWithAuth('https://external.api.com/data');
    const opts = fetchSpy.mock.calls[0][1];
    expect(opts.headers['Authorization']).toBeUndefined();
  });

  it('attaches Authorization for same-origin absolute URL', async () => {
    tokenStore.getToken.mockReturnValue('my-token');
    await fetchWithAuth('http://localhost:5173/api/data');
    const opts = fetchSpy.mock.calls[0][1];
    expect(opts.headers['Authorization']).toBe('Bearer my-token');
  });

  it('continues without CSRF if getCsrfHeaders fails', async () => {
    getCsrfHeaders.mockRejectedValue(new Error('CSRF fetch failed'));
    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await fetchWithAuth('/api/action', { method: 'POST' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    consoleSpy.mockRestore();
  });

  it('passes through custom headers', async () => {
    await fetchWithAuth('/api/test', {
      headers: { 'X-Custom': 'value' },
    });
    const opts = fetchSpy.mock.calls[0][1];
    expect(opts.headers['X-Custom']).toBe('value');
  });

  it('defaults method to GET', async () => {
    await fetchWithAuth('/api/test');
    const opts = fetchSpy.mock.calls[0][1];
    expect(opts.method).toBe('GET');
  });
});
