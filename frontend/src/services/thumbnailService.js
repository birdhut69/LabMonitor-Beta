const API_BASE_URL = import.meta.env.VITE_API_URL || '';
import { fetchWithAuth } from '../utils/fetchWithAuth';

/**
 * Optimized thumbnail service
 * Uses the fast /api/screen-viewing/thumbnail/:deviceId endpoint that returns
 * a JPEG image directly. The backend handles caching, sharp resizing, and DB lookups.
 *
 * Client-side we maintain:
 *  - An object-URL cache so we don't create duplicate blob URLs
 *  - Rate limiting to avoid hammering the server on rapid hover events
 *  - Periodic cleanup to revoke stale blob URLs and free memory
 */
class ThumbnailService {
  constructor() {
    // deviceId -> { objectUrl, timestamp }
    this.cache = new Map();
    this.CACHE_DURATION = 5_000; // 5 seconds — short for responsive thumbnails via SSE push

    // Rate limiting
    this.rateLimitMap = new Map();
    this.RATE_LIMIT_INTERVAL = 1_000; // 1 second between requests per device

    // Pending requests (deduplication)
    this.pending = new Map(); // deviceId -> Promise

    // Track page load time
    this.pageLoadTime = Date.now();
  }

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  _isCacheValid(deviceId) {
    const cached = this.cache.get(deviceId);
    if (!cached) return false;
    if (cached.timestamp < this.pageLoadTime) return false;
    return (Date.now() - cached.timestamp) < this.CACHE_DURATION;
  }

  _canMakeRequest(deviceId) {
    const last = this.rateLimitMap.get(deviceId);
    if (!last) return true;
    return (Date.now() - last) > this.RATE_LIMIT_INTERVAL;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Get thumbnail URL (object URL) for a device.
   * Returns a blob: URL that can be used as <img src>.
   * @param {string} deviceId
   * @param {boolean} forceRefresh
   * @returns {Promise<string|null>}
   */
  async getThumbnail(deviceId, forceRefresh = false) {
    try {
      // Return cached object URL immediately
      if (!forceRefresh && this._isCacheValid(deviceId)) {
        return this.cache.get(deviceId).objectUrl;
      }

      // If rate-limited, return stale cache if any
      if (!forceRefresh && !this._canMakeRequest(deviceId)) {
        const cached = this.cache.get(deviceId);
        return cached?.objectUrl || null;
      }

      // Deduplicate concurrent requests for the same device
      if (this.pending.has(deviceId)) {
        return this.pending.get(deviceId);
      }

      const promise = this._fetchThumbnail(deviceId).catch((err) => {
        console.debug(`[ThumbnailService] fetch failed for ${deviceId}:`, err);
        return null;
      });
      this.pending.set(deviceId, promise);
      try {
        const url = await promise;
        return url;
      } finally {
        this.pending.delete(deviceId);
      }
    } catch (err) {
      console.warn(`[ThumbnailService] Error for ${deviceId}:`, err);
      return null;
    }
  }

  /**
   * Build the raw image URL (no fetch, no blob). Useful for <img> tags that
   * can handle auth via cookies and want the browser to manage caching.
   * @param {string} deviceId
   * @returns {string}
   */
  getThumbnailUrl(deviceId, cacheBust = false) {
    // Ensure we always return an absolute or properly-formed URL.
    const base = API_BASE_URL ? API_BASE_URL.replace(/\/$/, '') : '';
    const path = `/api/screen-viewing/thumbnail/${deviceId}`;
    let url = base ? `${base}${path}` : path;
    if (cacheBust) {
      url += (url.includes('?') ? '&' : '?') + 't=' + Date.now();
    }
    return url;
  }

  /**
   * Force refresh a device's thumbnail.
   */
  forceRefresh(deviceId) {
    const cached = this.cache.get(deviceId);
    if (cached?.objectUrl) {
      try { URL.revokeObjectURL(cached.objectUrl); } catch (_) { /* ignore */ }
    }
    this.cache.delete(deviceId);
    this.rateLimitMap.delete(deviceId);
  }

  /**
   * Clear all caches (page refresh, logout, etc.)
   */
  clearAllCaches() {
    for (const [, cached] of this.cache.entries()) {
      if (cached?.objectUrl) {
        try { URL.revokeObjectURL(cached.objectUrl); } catch (_) { /* ignore */ }
      }
    }
    this.cache.clear();
    this.rateLimitMap.clear();
    this.pending.clear();
    this.pageLoadTime = Date.now();
  }

  /**
   * Get thumbnails for multiple devices efficiently.
   * @param {string[]} deviceIds
   * @returns {Promise<Map<string, string>>}
   */
  async getBatchThumbnails(deviceIds) {
    const results = new Map();
    const BATCH_SIZE = 8;
    for (let i = 0; i < deviceIds.length; i += BATCH_SIZE) {
      const batch = deviceIds.slice(i, i + BATCH_SIZE);
      const promises = batch.map(async (id) => {
        const url = await this.getThumbnail(id);
        if (url) results.set(id, url);
      });
      await Promise.all(promises);
    }
    return results;
  }

  // -------------------------------------------------------------------------
  // Internal fetch
  // -------------------------------------------------------------------------

  async _fetchThumbnail(deviceId) {
    this.rateLimitMap.set(deviceId, Date.now());

    const resp = await fetchWithAuth(
      `${API_BASE_URL}/api/screen-viewing/thumbnail/${deviceId}`
    );

    if (!resp.ok) {
      // 404 = no screenshots yet — not an error
      if (resp.status === 404) return null;
      return null;
    }

    const blob = await resp.blob();
    if (!blob || blob.size === 0) return null;

    // Revoke previous object URL for this device
    const prev = this.cache.get(deviceId);
    if (prev?.objectUrl) {
      try { URL.revokeObjectURL(prev.objectUrl); } catch (err) { console.debug('[ThumbnailService] revoke previous object URL failed', err); }
    }

    const objectUrl = URL.createObjectURL(blob);
    this.cache.set(deviceId, { objectUrl, timestamp: Date.now() });

    // Periodic cleanup
    if (this.cache.size > 200) {
      this._cleanupCache();
    }

    return objectUrl;
  }

  _cleanupCache() {
    const now = Date.now();
    for (const [deviceId, cached] of this.cache.entries()) {
      if ((now - cached.timestamp) > this.CACHE_DURATION * 2) {
        if (cached?.objectUrl) {
            try { URL.revokeObjectURL(cached.objectUrl); } catch (err) { console.debug('[ThumbnailService] revoke cached object URL failed', err); }
          }
        this.cache.delete(deviceId);
      }
    }
  }
}

export default new ThumbnailService();
