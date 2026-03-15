/**
 * Frame Optimizer for WebSocket Broadcast Scalability
 * Handles frame rate limiting, quality adaptation, and compression for 150+ devices
 * Cross-platform compatible (Windows, macOS, Linux)
 */

const zlib = require('zlib');
const EventEmitter = require('events');
const os = require('os');

// Cross-platform safe logging
const isWindows = os.platform() === 'win32';
const safeLog = {
  info: (msg, ...args) => {
    const safeMsg = isWindows ? String(msg).replace(/[\u{1F300}-\u{1F9FF}]/gu, '[*]') : msg;
    console.log(safeMsg, ...args);
  },
  warn: (msg, ...args) => {
    const safeMsg = isWindows ? String(msg).replace(/[\u{1F300}-\u{1F9FF}]/gu, '[!]') : msg;
    console.warn(safeMsg, ...args);
  },
  error: (msg, ...args) => {
    const safeMsg = isWindows ? String(msg).replace(/[\u{1F300}-\u{1F9FF}]/gu, '[X]') : msg;
    console.error(safeMsg, ...args);
  }
};

class FrameOptimizer extends EventEmitter {
  constructor(options = {}) {
    super();
    
    // Configuration optimized for SMOOTH HIGH QUALITY streaming with MINIMAL LAG
    this.config = {
      // Frame rate limits - very permissive for ultra-low latency
      minFrameInterval: options.minFrameInterval || 10, // ~100 FPS max - never bottleneck the teacher stream
      adaptiveFrameRate: options.adaptiveFrameRate !== false,
      
      // Quality thresholds - OPTIMIZED for high quality viewing at scale
      // Note: SFU/WebRTC is the primary broadcast path. These WS fallback thresholds
      // target near-SFU quality for small labs and degrade gracefully for larger ones.
      qualityThresholds: options.qualityThresholds || [
        { maxStudents: 15, quality: 0.95, fps: 60 },  // Ultra-smooth for small labs
        { maxStudents: 30, quality: 0.92, fps: 40 },  // Match SFU quality for medium labs
        { maxStudents: 60, quality: 0.88, fps: 30 },  // High quality
        { maxStudents: 100, quality: 0.82, fps: 30 }, // Good quality at scale
        { maxStudents: 150, quality: 0.78, fps: 25 }, // Balanced
        { maxStudents: 200, quality: 0.72, fps: 20 }, // Acceptable
        { maxStudents: Infinity, quality: 0.65, fps: 15 }
      ],
      
      // Compression settings - DISABLED by default for quality (enable only if bandwidth constrained)
      enableCompression: options.enableCompression === true, // Default OFF for quality
      compressionLevel: options.compressionLevel || 1, // Fastest compression if enabled
      compressionThreshold: options.compressionThreshold || 100 * 1024, // Only compress very large frames
      
      // Frame skipping - more tolerant for quality
      enableFrameSkipping: options.enableFrameSkipping !== false,
      maxSkippedFrames: options.maxSkippedFrames || 30,
      
      // Delta/keyframe settings
      keyframeInterval: options.keyframeInterval || 60, // Less frequent keyframes
    };

    // Per-room state
    this.roomState = new Map(); // roomId -> { lastFrameTime, frameNumber, quality, fps, ... }
    
    // Metrics
    this.metrics = {
      framesProcessed: 0,
      framesSkipped: 0,
      bytesOriginal: 0,
      bytesCompressed: 0,
      compressionRatio: 0,
      avgProcessingTime: 0,
      lastUpdated: Date.now()
    };

    // Processing times for average calculation
    this.processingTimes = [];
    this.maxProcessingTimeSamples = 100;

    safeLog.info('✅ FrameOptimizer initialized', {
      minFrameInterval: this.config.minFrameInterval,
      enableCompression: this.config.enableCompression,
      compressionLevel: this.config.compressionLevel
    });
  }

  /**
   * Initialize room state
   */
  initRoom(roomId, studentCount = 0) {
    const settings = this.getQualitySettings(studentCount);
    
    this.roomState.set(roomId, {
      lastFrameTime: 0,
      frameNumber: 0,
      studentCount,
      quality: settings.quality,
      fps: settings.fps,
      frameInterval: 1000 / settings.fps,
      skippedFrames: new Map(), // connectionId -> skipped count
      lastKeyframe: 0
    });

    return settings;
  }

  /**
   * Update room student count and recalculate quality
   */
  updateRoomStudentCount(roomId, studentCount) {
    let state = this.roomState.get(roomId);
    if (!state) {
      return this.initRoom(roomId, studentCount);
    }

    const oldSettings = { quality: state.quality, fps: state.fps };
    const newSettings = this.getQualitySettings(studentCount);
    
    state.studentCount = studentCount;
    state.quality = newSettings.quality;
    state.fps = newSettings.fps;
    state.frameInterval = 1000 / newSettings.fps;

    // Emit quality change event if changed significantly
    if (Math.abs(oldSettings.quality - newSettings.quality) > 0.1) {
      this.emit('quality:changed', {
        roomId,
        oldQuality: oldSettings.quality,
        newQuality: newSettings.quality,
        studentCount
      });
    }

    return newSettings;
  }

  /**
   * Get quality settings based on student count
   */
  getQualitySettings(studentCount) {
    for (const threshold of this.config.qualityThresholds) {
      if (studentCount <= threshold.maxStudents) {
        return { quality: threshold.quality, fps: threshold.fps };
      }
    }
    // Fallback to lowest quality
    return { quality: 0.3, fps: 3 };
  }

  /**
   * Check if frame should be sent (rate limiting)
   */
  shouldSendFrame(roomId) {
    const now = Date.now();
    let state = this.roomState.get(roomId);
    
    if (!state) {
      state = this.initRoom(roomId, 0);
      this.roomState.set(roomId, state);
    }

    const timeSinceLastFrame = now - state.lastFrameTime;
    
    if (timeSinceLastFrame < state.frameInterval) {
      this.metrics.framesSkipped++;
      return false;
    }

    state.lastFrameTime = now;
    state.frameNumber++;
    this.metrics.framesProcessed++;
    
    return true;
  }

  /**
   * Check if this should be a keyframe
   */
  isKeyframe(roomId) {
    const state = this.roomState.get(roomId);
    if (!state) return true;

    return state.frameNumber % this.config.keyframeInterval === 0;
  }

  /**
   * Track skipped frames for a specific connection
   */
  trackSkippedFrame(roomId, connectionId) {
    let state = this.roomState.get(roomId);
    if (!state) {
      // Auto-initialize room if it doesn't exist
      this.initRoom(roomId, 0);
      state = this.roomState.get(roomId);
    }
    
    // Ensure skippedFrames map exists
    if (!state.skippedFrames) {
      state.skippedFrames = new Map();
    }

    const current = state.skippedFrames.get(connectionId) || 0;
    state.skippedFrames.set(connectionId, current + 1);
    return current + 1;
  }

  /**
   * Reset skipped frame count for a connection
   */
  resetSkippedFrames(roomId, connectionId) {
    const state = this.roomState.get(roomId);
    if (state && state.skippedFrames) {
      state.skippedFrames.set(connectionId, 0);
    }
  }

  /**
   * Check if connection has skipped too many frames
   */
  hasExceededSkipLimit(roomId, connectionId) {
    const state = this.roomState.get(roomId);
    if (!state || !state.skippedFrames) return false;

    const skipped = state.skippedFrames.get(connectionId) || 0;
    return skipped >= this.config.maxSkippedFrames;
  }

  /**
   * Compress frame data using gzip
   */
  async compressFrame(data) {
    if (!this.config.enableCompression) {
      return { data, compressed: false, originalSize: data.length, compressedSize: data.length };
    }

    const startTime = Date.now();
    
    // Convert to Buffer if needed
    let buffer;
    if (typeof data === 'string') {
      buffer = Buffer.from(data, 'base64');
    } else if (Buffer.isBuffer(data)) {
      buffer = data;
    } else {
      buffer = Buffer.from(data);
    }

    const originalSize = buffer.length;
    
    // Skip compression for small payloads
    if (originalSize < this.config.compressionThreshold) {
      return { data, compressed: false, originalSize, compressedSize: originalSize };
    }

    try {
      const compressed = await new Promise((resolve, reject) => {
        zlib.gzip(buffer, { level: this.config.compressionLevel }, (err, result) => {
          if (err) reject(err);
          else resolve(result);
        });
      });

      const processingTime = Date.now() - startTime;
      this.recordProcessingTime(processingTime);

      const compressedSize = compressed.length;
      
      // Update metrics
      this.metrics.bytesOriginal += originalSize;
      this.metrics.bytesCompressed += compressedSize;
      this.metrics.compressionRatio = this.metrics.bytesOriginal > 0 
        ? (1 - this.metrics.bytesCompressed / this.metrics.bytesOriginal)
        : 0;

      return {
        data: compressed.toString('base64'),
        compressed: true,
        originalSize,
        compressedSize,
        ratio: 1 - (compressedSize / originalSize)
      };
    } catch (error) {
      safeLog.error('Compression error:', error);
      return { data, compressed: false, originalSize, compressedSize: originalSize };
    }
  }

  /**
   * Compress frame data synchronously (for hot path)
   */
  compressFrameSync(data) {
    if (!this.config.enableCompression) {
      return { data, compressed: false };
    }

    let buffer;
    if (typeof data === 'string') {
      buffer = Buffer.from(data, 'base64');
    } else if (Buffer.isBuffer(data)) {
      buffer = data;
    } else {
      buffer = Buffer.from(data);
    }

    const originalSize = buffer.length;
    
    // Skip compression for small payloads
    if (originalSize < this.config.compressionThreshold) {
      return { data, compressed: false, originalSize };
    }

    try {
      const compressed = zlib.gzipSync(buffer, { level: this.config.compressionLevel });
      
      // Update metrics
      this.metrics.bytesOriginal += originalSize;
      this.metrics.bytesCompressed += compressed.length;

      return {
        data: compressed,
        compressed: true,
        originalSize,
        compressedSize: compressed.length
      };
    } catch (error) {
      return { data, compressed: false, originalSize };
    }
  }

  /**
   * Record processing time for metrics
   */
  recordProcessingTime(time) {
    this.processingTimes.push(time);
    if (this.processingTimes.length > this.maxProcessingTimeSamples) {
      this.processingTimes.shift();
    }
    
    this.metrics.avgProcessingTime = 
      this.processingTimes.reduce((a, b) => a + b, 0) / this.processingTimes.length;
  }

  /**
   * Get room quality settings
   */
  getRoomSettings(roomId) {
    const state = this.roomState.get(roomId);
    if (!state) return null;

    return {
      quality: state.quality,
      fps: state.fps,
      frameNumber: state.frameNumber,
      studentCount: state.studentCount
    };
  }

  /**
   * Get optimizer metrics
   */
  getMetrics() {
    this.metrics.lastUpdated = Date.now();
    
    const roomStats = {};
    for (const [roomId, state] of this.roomState) {
      roomStats[roomId] = {
        studentCount: state.studentCount,
        quality: state.quality,
        fps: state.fps,
        frameNumber: state.frameNumber
      };
    }

    return {
      ...this.metrics,
      rooms: roomStats,
      compressionEnabled: this.config.enableCompression,
      adaptiveFrameRate: this.config.adaptiveFrameRate
    };
  }

  /**
   * Cleanup room state
   */
  cleanupRoom(roomId) {
    this.roomState.delete(roomId);
  }

  /**
   * Destroy optimizer
   */
  destroy() {
    this.roomState.clear();
    this.processingTimes = [];
    this.removeAllListeners();
    safeLog.info('🧹 FrameOptimizer destroyed');
  }
}

// Singleton instance
const frameOptimizer = new FrameOptimizer();

module.exports = frameOptimizer;
module.exports.FrameOptimizer = FrameOptimizer;
module.exports.safeLog = safeLog;
