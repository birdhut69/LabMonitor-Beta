/**
 * LabMonitor Centralized Configuration
 * 
 * This file is used by both the backend and agent apps.
 * Update BACKEND_URL to your admin device's IP address or hostname.
 * 
 * SETUP INSTRUCTIONS FOR DHCP ENVIRONMENTS:
 * ==========================================
 * Since DHCP assigns dynamic IPs, you have two options:
 * 
 * Option 1: Set a STATIC IP for the admin/backend device only
 *   - Reserve an IP in your DHCP server for the admin device
 *   - Use that IP: 'http://192.168.1.100:4000'
 * 
 * Option 2: Use HOSTNAME instead of IP (recommended)
 *   - Windows: 'http://ADMIN-PC-NAME:4000' (use computer name)
 *   - macOS: 'http://admin-mac.local:4000' (use hostname.local)
 *   - Linux: Configure mDNS/Avahi for .local resolution
 * 
 * Student devices can have dynamic IPs - they are identified by hostname, not IP.
 */

module.exports = {
  // ============================================================================
  // URLS - UPDATE THESE FOR YOUR LAB
  // ============================================================================
  URLS: {
    // Backend URL - Set this to your admin device's IP address or hostname
    // For DHCP: Use hostname (e.g., 'http://admin-pc:4000') or reserve static IP
    // Examples:
    //   'http://192.168.1.100:4000'  - Static IP (recommended for reliability)
    //   'http://ADMIN-PC:4000'       - Windows hostname
    //   'http://admin-mac.local:4000' - macOS hostname
    BACKEND_URL: process.env.BACKEND_URL || 'http://localhost:4000',
    
    // SFU URL for screen broadcasting (usually same as backend)
    SFU_URL: process.env.SFU_URL || 'http://localhost:4002',
    
    // Frontend URL (for CORS configuration)
    FRONTEND_URL: process.env.FRONTEND_URL || 'http://localhost:5173',
  },

  // ============================================================================
  // AGENT CONFIGURATION - Optimized for 50+ devices
  // ============================================================================
  AGENT: {
    // Force LAN-only mode: agents only use wired ethernet interfaces
    // When true and ethernet is available, WiFi/hotspot interfaces are ignored
    FORCE_LAN_ONLY: true,
    
    // How often to report device stats (CPU, memory, etc.)
    // Recommended: 30000ms (30 seconds) for 50+ devices
    REPORT_INTERVAL: 30000,
    
    // How often to check for new commands
    // Recommended: 5000ms (5 seconds) - balance between responsiveness and load
    COMMAND_POLL_INTERVAL: 5000,
    
    // Screenshot settings
    SCREENSHOT_QUALITY: 70,           // JPEG quality (1-100), lower = smaller files
    SCREENSHOT_MAX_WIDTH: 1280,       // Max width in pixels
    SCREENSHOT_INTERVAL: 2000,        // Minimum time between screenshots
    
    // Connection retry settings
    RETRY_ATTEMPTS: 5,                // Number of retries before giving up
    RETRY_DELAY: 2000,                // Initial delay between retries (ms)
    RETRY_MAX_DELAY: 30000,           // Maximum delay between retries (ms)
    
    // Logging
    LOG_LEVEL: 'INFO',                // DEBUG, INFO, WARN, ERROR
    LOG_MAX_SIZE: 10 * 1024 * 1024,   // Max log file size (10MB)
    LOG_MAX_FILES: 5,                 // Number of log files to keep
  },

  // ============================================================================
  // BACKEND CONFIGURATION - Optimized for 100+ devices
  // ============================================================================
  BACKEND: {
    // Server settings
    PORT: 4000,
    HOST: '0.0.0.0',                  // Listen on all interfaces
    
    // LAN-only mode: reject connections from non-private IP ranges
    FORCE_LAN_ONLY: true,
    
    // WebSocket settings — tuned for 100+ concurrent devices
    WS_MAX_CONNECTIONS: 500,          // Max total WebSocket connections
    WS_MAX_PER_DEVICE: 3,             // Max connections per device
    WS_HEARTBEAT_INTERVAL: 30000,     // Heartbeat interval (30s)
    WS_CONNECTION_TIMEOUT: 60000,     // Connection timeout (60s)
    
    // API rate limiting — high limits for LAN-only deployment
    RATE_LIMIT_WINDOW: 60000,         // 1 minute window
    RATE_LIMIT_MAX: 500,              // Max requests per window per IP
    
    // Database settings — connection pool for 100+ devices
    DB_POOL_SIZE: 100,                // MongoDB connection pool size
    
    // Caching — aggressive caching for device list queries
    CACHE_TTL: 5000,                  // Cache TTL for device lists (5s)
    CACHE_MAX_SIZE: 200,              // Max cached items
  },

  // ============================================================================
  // LAB SETTINGS
  // ============================================================================
  LAB: {
    // Default lab name (optional)
    DEFAULT_LAB: 'Main Lab',
    
    // Auto-register devices when they first connect
    AUTO_REGISTER: true,
    
    // Require enrollment token for new devices
    REQUIRE_ENROLLMENT_TOKEN: false,
    
    // Device naming pattern (use {MAC}, {IP}, {HOSTNAME})
    DEVICE_NAME_PATTERN: '{HOSTNAME}',
  },

  // ============================================================================
  // SECURITY SETTINGS
  // ============================================================================
  SECURITY: {
    // Enable HTTPS (requires certificates)
    ENABLE_HTTPS: false,
    
    // JWT token expiry
    JWT_EXPIRES_IN: '24h',
    
    // Session timeout (for frontend)
    SESSION_TIMEOUT: 3600000,         // 1 hour
    
    // Enable MFA for admin login
    ENABLE_MFA: false,
  },

  // ============================================================================
  // EXAM MODE SETTINGS
  // ============================================================================
  EXAM: {
    // Default exam duration (minutes)
    DEFAULT_DURATION: 60,
    
    // Block internet by default
    BLOCK_INTERNET: true,
    
    // Block USB by default
    BLOCK_USB: true,
    
    // Disable task manager by default
    DISABLE_TASK_MANAGER: true,
    
    // Take periodic screenshots during exam
    AUTO_SCREENSHOT: true,
    AUTO_SCREENSHOT_INTERVAL: 60000,  // 1 minute
  },

  // ============================================================================
  // MCQ TEST SETTINGS
  // ============================================================================
  MCQ: {
    // Default test duration (minutes)
    DEFAULT_DURATION: 30,
    
    // Enable proctoring by default
    ENABLE_PROCTORING: true,
    
    // Auto-submit when time expires
    AUTO_SUBMIT: true,
    
    // Shuffle questions
    SHUFFLE_QUESTIONS: true,
    
    // Show results immediately after submission
    SHOW_IMMEDIATE_RESULTS: false,
  },
};
