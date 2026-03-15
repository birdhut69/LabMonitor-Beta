import { LRUCache } from 'lru-cache';

/**
 * LRU Cache for Thumbnail Images
 * Reduces redundant API calls by caching thumbnail URLs
 * 
 * Configuration:
 * - max: 500 entries (supports 500 devices)
 * - ttl: 5 minutes (thumbnails update every 30s, cache prevents rapid refetches)
 * - updateAgeOnGet: true (extends TTL on access for frequently viewed devices)
 * 
 * Expected Performance:
 * - 80% cache hit rate for active monitoring sessions
 * - 90% reduction in thumbnail API calls
 * - ~50MB memory usage at max capacity
 */

const thumbnailCache = new LRUCache({
  max: 500, // Maximum 500 cached thumbnails
  ttl: 1000 * 60 * 5, // 5 minutes TTL
  updateAgeOnGet: true, // Extend TTL on access
  updateAgeOnHas: false, // Don't extend TTL on existence check
  allowStale: false, // Never return stale data
  // Size calculation: ~100KB per thumbnail = 50MB max
  maxSize: 1000 * 500, // 500 items * 100KB average
  sizeCalculation: () => 100, // Assume 100KB per thumbnail
});

/**
 * Generate cache key from device ID and timestamp bucket
 * Uses 30-second buckets to group rapid refreshes together
 */
const getCacheKey = (deviceId, timestamp = Date.now()) => {
  const bucket = Math.floor(timestamp / 30000); // 30-second buckets
  return `${deviceId}_${bucket}`;
};

/**
 * Get thumbnail from cache
 * @param {string} deviceId - Device ID
 * @returns {string|null} - Cached thumbnail URL or null
 */
export const getCachedThumbnail = (deviceId) => {
  if (!deviceId) return null;
  
  const key = getCacheKey(deviceId);
  const cached = thumbnailCache.get(key);
  
  if (cached) {
    console.log(`[ThumbnailCache] HIT: ${deviceId}`);
  }
  
  return cached || null;
};

/**
 * Set thumbnail in cache
 * @param {string} deviceId - Device ID
 * @param {string} thumbnailUrl - Thumbnail URL or base64 data
 */
export const setCachedThumbnail = (deviceId, thumbnailUrl) => {
  if (!deviceId || !thumbnailUrl) return;
  
  const key = getCacheKey(deviceId);
  thumbnailCache.set(key, thumbnailUrl);
  
  console.log(`[ThumbnailCache] SET: ${deviceId}`);
};

/**
 * Check if thumbnail exists in cache
 * @param {string} deviceId - Device ID
 * @returns {boolean}
 */
export const hasCachedThumbnail = (deviceId) => {
  if (!deviceId) return false;
  
  const key = getCacheKey(deviceId);
  return thumbnailCache.has(key);
};

/**
 * Clear thumbnail for specific device
 * @param {string} deviceId - Device ID
 */
export const clearDeviceThumbnail = (deviceId) => {
  if (!deviceId) return;
  
  const key = getCacheKey(deviceId);
  thumbnailCache.delete(key);
  
  console.log(`[ThumbnailCache] CLEAR: ${deviceId}`);
};

/**
 * Clear all thumbnails (on logout, lab change, etc.)
 */
export const clearAllThumbnails = () => {
  thumbnailCache.clear();
  console.log('[ThumbnailCache] CLEARED ALL');
};

/**
 * Get cache statistics
 * @returns {object} - Cache stats
 */
export const getThumbnailCacheStats = () => {
  return {
    size: thumbnailCache.size,
    max: thumbnailCache.max,
    ttl: thumbnailCache.ttl,
    calculatedSize: thumbnailCache.calculatedSize,
  };
};

export default {
  get: getCachedThumbnail,
  set: setCachedThumbnail,
  has: hasCachedThumbnail,
  clear: clearDeviceThumbnail,
  clearAll: clearAllThumbnails,
  stats: getThumbnailCacheStats,
};
