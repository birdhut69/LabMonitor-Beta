/**
 * Performance Optimization Utilities
 * Handles caching, debouncing, batching, and memory management for 100+ devices
 */

// In-memory cache with TTL
class MemoryCache {
  constructor(maxSize = 1000, defaultTTL = 60000) {
    this.cache = new Map();
    this.maxSize = maxSize;
    this.defaultTTL = defaultTTL;
    this.hits = 0;
    this.misses = 0;
    
    // Cleanup expired entries every 30 seconds (skip during tests to avoid open handles)
    if (process.env.NODE_ENV !== 'test') {
      this.cleanupInterval = setInterval(() => this.cleanup(), 30000);
    }
  }
  
  get(key) {
    const entry = this.cache.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      this.misses++;
      return null;
    }
    this.hits++;
    // Move to end of Map (most recently used) for O(1) LRU eviction
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.value;
  }
  
  set(key, value, ttl = this.defaultTTL) {
    // LRU eviction if at capacity — O(1) using Map insertion order
    if (this.cache.size >= this.maxSize && !this.cache.has(key)) {
      this.evictOldest();
    }
    // Delete first so re-insertion moves key to end (most recent)
    this.cache.delete(key);
    this.cache.set(key, {
      value,
      expiresAt: Date.now() + ttl
    });
  }
  
  delete(key) {
    this.cache.delete(key);
  }
  
  clear() {
    this.cache.clear();
  }
  
  evictOldest() {
    // O(1) eviction: Map iterates in insertion order.
    // Since get() re-inserts on access, the first key is the LRU entry.
    const firstKey = this.cache.keys().next().value;
    if (firstKey !== undefined) {
      this.cache.delete(firstKey);
    }
  }
  
  cleanup() {
    const now = Date.now();
    for (const [key, entry] of this.cache) {
      if (now > entry.expiresAt) {
        this.cache.delete(key);
      }
    }
  }
  
  getStats() {
    return {
      size: this.cache.size,
      maxSize: this.maxSize,
      hits: this.hits,
      misses: this.misses,
      hitRate: this.hits / (this.hits + this.misses) || 0
    };
  }
  
  destroy() {
    if (this.cleanupInterval) clearInterval(this.cleanupInterval);
    this.cache.clear();
  }
}

// Request deduplication - prevents duplicate API calls
class RequestDeduplicator {
  constructor() {
    this.pending = new Map();
  }
  
  async dedupe(key, promiseFn) {
    if (this.pending.has(key)) {
      return this.pending.get(key);
    }
    
    const promise = promiseFn().finally(() => {
      this.pending.delete(key);
    });
    
    this.pending.set(key, promise);
    return promise;
  }
}

// Batch processor for bulk operations
class BatchProcessor {
  constructor(processFn, { maxBatchSize = 50, maxWait = 100 } = {}) {
    this.processFn = processFn;
    this.maxBatchSize = maxBatchSize;
    this.maxWait = maxWait;
    this.queue = [];
    this.timer = null;
    this.processing = false;
  }
  
  add(item) {
    return new Promise((resolve, reject) => {
      this.queue.push({ item, resolve, reject });
      
      if (this.queue.length >= this.maxBatchSize) {
        this.flush();
      } else if (!this.timer) {
        this.timer = setTimeout(() => this.flush(), this.maxWait);
      }
    });
  }
  
  async flush() {
    if (this.processing || this.queue.length === 0) return;
    
    this.processing = true;
    clearTimeout(this.timer);
    this.timer = null;
    
    const batch = this.queue.splice(0, this.maxBatchSize);
    const items = batch.map(b => b.item);
    
    try {
      const results = await this.processFn(items);
      batch.forEach((b, i) => b.resolve(results[i]));
    } catch (error) {
      batch.forEach(b => b.reject(error));
    }
    
    this.processing = false;
    
    // Process next batch if queue not empty
    if (this.queue.length > 0) {
      setImmediate(() => this.flush());
    }
  }
}

// Throttled function execution
function throttle(fn, limit) {
  let inThrottle = false;
  let lastArgs = null;
  
  return function(...args) {
    if (inThrottle) {
      lastArgs = args;
      return;
    }
    
    fn.apply(this, args);
    inThrottle = true;
    
    setTimeout(() => {
      inThrottle = false;
      if (lastArgs) {
        fn.apply(this, lastArgs);
        lastArgs = null;
      }
    }, limit);
  };
}

// Debounced function execution
function debounce(fn, delay) {
  let timer = null;
  return function(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), delay);
  };
}

// Connection pool for WebSocket connections
class WebSocketPool {
  constructor(maxConnections = 100) {
    this.maxConnections = maxConnections;
    this.connections = new Map();
    this.queue = [];
  }
  
  canAccept() {
    return this.connections.size < this.maxConnections;
  }
  
  add(id, ws) {
    if (!this.canAccept()) {
      // Close oldest connection to make room
      const oldest = this.connections.keys().next().value;
      if (oldest) {
        const oldWs = this.connections.get(oldest);
        oldWs.close(1000, 'Connection pool full');
        this.connections.delete(oldest);
      }
    }
    this.connections.set(id, ws);
  }
  
  remove(id) {
    this.connections.delete(id);
  }
  
  get(id) {
    return this.connections.get(id);
  }
  
  getAll() {
    return Array.from(this.connections.values());
  }
  
  size() {
    return this.connections.size;
  }
  
  broadcast(message, filter = null) {
    const msg = typeof message === 'string' ? message : JSON.stringify(message);
    let sent = 0;
    
    for (const [id, ws] of this.connections) {
      if (filter && !filter(id, ws)) continue;
      if (ws.readyState === 1) { // WebSocket.OPEN
        ws.send(msg);
        sent++;
      }
    }
    return sent;
  }
}

// Memory usage monitor
function getMemoryUsage() {
  const usage = process.memoryUsage();
  return {
    heapUsed: Math.round(usage.heapUsed / 1024 / 1024),
    heapTotal: Math.round(usage.heapTotal / 1024 / 1024),
    rss: Math.round(usage.rss / 1024 / 1024),
    external: Math.round(usage.external / 1024 / 1024),
    percentUsed: Math.round((usage.heapUsed / usage.heapTotal) * 100)
  };
}

// Query optimizer for MongoDB
const queryOptimizer = {
  // Build optimized query with proper indexing hints
  buildDeviceQuery(filters) {
    const query = {};
    const hints = {};
    
    if (filters.isOnline !== undefined) {
      query.isOnline = filters.isOnline;
      hints.index = { isOnline: 1, lastSeen: -1 };
    }
    
    if (filters.lab) {
      query.lab = filters.lab;
      hints.index = { lab: 1, isOnline: 1 };
    }
    
    if (filters.examMode !== undefined) {
      query.examMode = filters.examMode;
    }
    
    // For compound queries, use the compound index
    if (filters.isOnline !== undefined && filters.lab) {
      hints.index = { isOnline: 1, examMode: 1, lab: 1 };
    }
    
    return { query, hints };
  },
  
  // Paginate with cursor for large datasets (more efficient than skip)
  async paginateWithCursor(Model, query, { limit = 50, lastId = null, sortField = '_id', sortDir = -1 }) {
    const cursorQuery = { ...query };
    
    if (lastId) {
      cursorQuery._id = sortDir === -1 ? { $lt: lastId } : { $gt: lastId };
    }
    
    const results = await Model.find(cursorQuery)
      .sort({ [sortField]: sortDir })
      .limit(limit + 1)
      .lean();
    
    const hasMore = results.length > limit;
    const items = hasMore ? results.slice(0, -1) : results;
    const nextCursor = hasMore ? items[items.length - 1]._id : null;
    
    return { items, hasMore, nextCursor };
  }
};

// Global instances
const deviceCache = new MemoryCache(500, 30000); // 30s TTL for devices
const sessionCache = new MemoryCache(200, 60000); // 60s TTL for sessions
const requestDeduplicator = new RequestDeduplicator();

module.exports = {
  MemoryCache,
  RequestDeduplicator,
  BatchProcessor,
  WebSocketPool,
  throttle,
  debounce,
  getMemoryUsage,
  queryOptimizer,
  deviceCache,
  sessionCache,
  requestDeduplicator
};
