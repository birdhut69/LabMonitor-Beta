/**
 * Lazy Module Loader - Load heavy modules only when needed
 * This reduces initial memory footprint and startup time
 */

class LazyLoader {
  constructor() {
    this.modules = new Map();
    this.loading = new Map();
  }

  /**
   * Register a module for lazy loading
   * @param {string} name - Module identifier
   * @param {Function} loader - Function that returns the module (e.g., () => require('module'))
   */
  register(name, loader) {
    if (!this.modules.has(name)) {
      this.modules.set(name, { loader, instance: null, loaded: false });
    }
  }

  /**
   * Load a module (with caching)
   * @param {string} name - Module identifier
   * @returns {Promise<any>} - The loaded module
   */
  async load(name) {
    if (!this.modules.has(name)) {
      throw new Error(`Module '${name}' not registered for lazy loading`);
    }

    const module = this.modules.get(name);

    // Return cached instance if already loaded
    if (module.loaded && module.instance) {
      return module.instance;
    }

    // Prevent duplicate loading
    if (this.loading.has(name)) {
      return this.loading.get(name);
    }

    // Load the module
    const loadPromise = (async () => {
      try {
        console.log(`[LazyLoader] Loading module: ${name}`);
        const startTime = Date.now();
        
        module.instance = await module.loader();
        module.loaded = true;
        
        const loadTime = Date.now() - startTime;
        console.log(`[LazyLoader] Module '${name}' loaded in ${loadTime}ms`);
        
        return module.instance;
      } catch (error) {
        console.error(`[LazyLoader] Failed to load module '${name}':`, error);
        throw error;
      } finally {
        this.loading.delete(name);
      }
    })();

    this.loading.set(name, loadPromise);
    return loadPromise;
  }

  /**
   * Check if a module is loaded
   * @param {string} name - Module identifier
   * @returns {boolean}
   */
  isLoaded(name) {
    return this.modules.has(name) && this.modules.get(name).loaded;
  }

  /**
   * Unload a module to free memory
   * @param {string} name - Module identifier
   */
  unload(name) {
    if (this.modules.has(name)) {
      const module = this.modules.get(name);
      module.instance = null;
      module.loaded = false;
      
      // Force garbage collection if available
      if (global.gc) {
        global.gc();
      }
      
      console.log(`[LazyLoader] Module '${name}' unloaded`);
    }
  }

  /**
   * Get stats about loaded modules
   * @returns {Object}
   */
  getStats() {
    const stats = {
      registered: this.modules.size,
      loaded: 0,
      loading: this.loading.size,
      unloaded: 0
    };

    this.modules.forEach((module) => {
      if (module.loaded) stats.loaded++;
      else stats.unloaded++;
    });

    return stats;
  }
}

// Singleton instance
const lazyLoader = new LazyLoader();

// Register common heavy modules
lazyLoader.register('systeminformation', () => require('systeminformation'));
lazyLoader.register('robotjs', () => {
  try {
    return require('robotjs');
  } catch (e) {
    console.warn('robotjs not available:', e.message);
    return null;
  }
});
lazyLoader.register('screenshot-desktop', () => require('screenshot-desktop'));
lazyLoader.register('mediasoup-client', () => {
  try {
    return require('mediasoup-client');
  } catch (e) {
    console.warn('mediasoup-client not available:', e.message);
    return null;
  }
});

module.exports = lazyLoader;
