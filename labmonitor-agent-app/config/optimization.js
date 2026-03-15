/**
 * Optimization Configuration
 * Controls performance and resource usage settings
 */

module.exports = {
  // Performance settings
  performance: {
    // Enable/disable lazy loading
    lazyLoading: true,
    
    // Enable/disable memory monitoring
    memoryMonitoring: true,
    
    // Memory check interval (ms)
    memoryCheckInterval: 60000,
    
    // Memory thresholds (bytes)
    memoryThresholds: {
      warning: 200 * 1024 * 1024,  // 200MB
      critical: 400 * 1024 * 1024   // 400MB
    },
    
    // Enable performance tracking
    performanceTracking: true,
    
    // Auto-cleanup idle resources
    autoCleanup: true,
    
    // Cleanup interval (ms)
    cleanupInterval: 300000 // 5 minutes
  },

  // Monitoring settings
  monitoring: {
    // Report interval (ms)
    reportInterval: 30000, // 30 seconds
    
    // Command polling interval (ms)
    commandPollInterval: 5000, // 5 seconds
    
    // Throttle system info updates
    throttleSystemInfo: true,
    
    // System info update interval (ms)
    systemInfoInterval: 10000, // 10 seconds
    
    // Batch updates
    batchUpdates: true,
    
    // Max batch size
    maxBatchSize: 10
  },

  // Connection settings
  connection: {
    // WebSocket reconnect settings
    reconnect: {
      maxAttempts: Infinity, // Never stop trying to reconnect
      initialDelay: 1000,
      maxDelay: 30000,
      backoffMultiplier: 1.8
    },
    
    // Connection timeout (ms)
    timeout: 10000,
    
    // Keep-alive interval (ms)
    keepAliveInterval: 25000,
    
    // Ping timeout (ms)
    pingTimeout: 5000
  },

  // Screenshot settings
  screenshot: {
    // Default quality (0-100)
    quality: 80,
    
    // Max width
    maxWidth: 1920,
    
    // Max height
    maxHeight: 1080,
    
    // Compression
    compress: true,
    
    // Format (jpg, png)
    format: 'jpg',
    
    // Throttle captures
    throttle: true,
    
    // Min interval between captures (ms)
    minInterval: 500
  },

  // Broadcast settings
  broadcast: {
    // Default video quality
    videoQuality: 'medium',
    
    // FPS
    fps: 15,
    
    // Max bitrate (kbps)
    maxBitrate: 2000,
    
    // Min bitrate (kbps)
    minBitrate: 500,
    
    // Audio enabled
    audio: false,
    
    // Hardware acceleration
    hardwareAcceleration: true
  },

  // Bundle optimization
  bundle: {
    // Exclude dev dependencies
    excludeDevDeps: true,
    
    // Use asar archive
    useAsar: true,
    
    // Compress asar
    asarCompress: true,
    
    // Tree-shaking
    treeShaking: true,
    
    // Minify
    minify: true
  },

  // Feature flags
  features: {
    // Enable auto-update
    autoUpdate: true,
    
    // Enable crash reporting
    crashReporting: false,
    
    // Enable analytics
    analytics: false,
    
    // Enable debug mode
    debug: false,
    
    // Enable verbose logging
    verboseLogging: false
  },

  // Startup optimization
  startup: {
    // Show splash screen
    showSplash: true,
    
    // Splash timeout (ms)
    splashTimeout: 3000,
    
    // Defer non-critical init
    deferInit: true,
    
    // Background service checks
    backgroundChecks: true,
    
    // Progressive loading
    progressiveLoading: true
  }
};
