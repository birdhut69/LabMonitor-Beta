/**
 * Centralized fetch wrapper with auth + CSRF headers.
 *
 * Replaces the per-page `getAuthHeaders()` pattern so every API call
 * automatically includes:
 *   - Authorization: Bearer <token>
 *   - x-csrf-token / x-session-id  (for POST/PUT/PATCH/DELETE)
 *   - credentials: 'include'       (for HttpOnly refresh-token cookie)
 *
 * Usage:
 *   import { fetchWithAuth, getAuthHeaders } from '../utils/fetchWithAuth';
 *
 *   // Simple GET
 *   const res = await fetchWithAuth('/api/devices');
 *
 *   // POST with body
 *   const res = await fetchWithAuth('/api/devices/bulk-command', {
 *     method: 'POST',
 *     body: JSON.stringify({ deviceIds, command }),
 *   });
 */

import tokenStore from '../services/tokenStore';
import { getCsrfHeaders, invalidateCsrfToken } from './security';

// ── Centralized token refresh ────────────────────────────────────────────────
// All callers (fetchWithAuth, SSE reconnect, AuthContext) should call
// refreshTokenOnce() so only ONE network request is made when the access token
// expires.  Concurrent callers share the same in-flight promise.
let _refreshPromise = null;

/**
 * Attempt to refresh the access token exactly once.  If a refresh is already
 * in progress, the existing promise is returned so callers coalesce.
 * The cached promise persists for 2 seconds after resolution to prevent
 * rapid-fire refreshes that cause token-reuse detection on the server.
 * Resolves to `true` when a fresh token was obtained, `false` otherwise.
 */
export async function refreshTokenOnce() {
  if (_refreshPromise) return _refreshPromise;
  const resultPromise = (async () => {
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
      });
      if (res.ok) {
        const data = await res.json();
        if (data.token) {
          tokenStore.setToken(data.token);
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  })();
  _refreshPromise = resultPromise;
  // Keep the promise cached for 2s after resolution so near-simultaneous callers
  // share the same result instead of firing duplicate refresh requests.
  resultPromise.finally(() => {
    setTimeout(() => {
      if (_refreshPromise === resultPromise) _refreshPromise = null;
    }, 2000);
  });
  return _refreshPromise;
}

/**
 * Build auth + content-type headers.
 * @param {boolean} contentType - whether to include Content-Type: application/json
 * @returns {Object} headers object
 */
export function getAuthHeaders(contentType = true) {
  const token = tokenStore.getToken();
  const headers = {};
  if (contentType) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

/**
 * Fetch wrapper that injects auth + CSRF headers automatically.
 * Auth header is only added for same-origin requests to prevent token leakage.
 * Automatically retries on 401 by attempting token refresh.
 *
 * @param {string} url         - API URL (e.g. '/api/devices')
 * @param {RequestInit} opts   - standard fetch options
 * @param {boolean} _isRetry   - internal: whether this is a retry after token refresh
 * @returns {Promise<Response>}
 */
export async function fetchWithAuth(url, opts = {}, _isRetry = false) {
  const method = (opts.method || 'GET').toUpperCase();

  // Build headers: start with content-type only for non-FormData bodies
  // When body is FormData, let the browser set the correct multipart Content-Type with boundary
  const isFormData = opts.body instanceof FormData;
  const headers = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(opts.headers || {}),
  };

  // Only attach Authorization header for same-origin / relative-URL requests
  // to prevent leaking JWT tokens to third-party domains
  const isSameOrigin = !url.startsWith('http') || url.startsWith(window.location.origin);
  if (isSameOrigin) {
    const token = tokenStore.getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
  }

  // Attach CSRF headers for state-changing requests
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    try {
      const csrfHeaders = await getCsrfHeaders();
      Object.assign(headers, csrfHeaders);
    } catch (e) {
      // CSRF fetch failed – continue without (server will reject if strict)
      console.warn('fetchWithAuth: CSRF header fetch failed', e);
    }
  }

  let response;
  try {
    response = await fetch(url, {
      ...opts,
      method,
      headers,
      credentials: 'include',
    });
  } catch (networkErr) {
    // Network error (offline, DNS failure, etc.) — retry once after a short delay
    if (!_isRetry) {
      await new Promise(r => setTimeout(r, 1500));
      try {
        response = await fetch(url, { ...opts, method, headers, credentials: 'include' });
      } catch {
        throw networkErr; // Re-throw original error after retry fails
      }
    } else {
      throw networkErr;
    }
  }

  // Auto-recover from 401 by attempting token refresh (once)
  if (response.status === 401 && !_isRetry && isSameOrigin) {
    const refreshed = await refreshTokenOnce();
    if (refreshed) {
      return fetchWithAuth(url, opts, true);
    }
    // Refresh failed — redirect to login
    tokenStore.clearToken();
    if (window.location.pathname !== '/login') {
      window.location.href = '/login';
    }
  }

  // Auto-refresh CSRF token on 403 (stale token) and retry once
  if (response.status === 403 && !_isRetry && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    invalidateCsrfToken();
    return fetchWithAuth(url, opts, true);
  }

  return response;
}

export default fetchWithAuth;
