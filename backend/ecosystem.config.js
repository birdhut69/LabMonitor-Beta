/**
 * PM2 Ecosystem Configuration for LabMonitor Backend
 * Optimized for 150-200+ concurrent device connections
 * Auto-tunes based on available system resources.
 * 
 * Usage:
 *   pm2 start ecosystem.config.js
 *   pm2 start ecosystem.config.js --env production
 *   pm2 start ecosystem.config.js --env development
 * 
 * Monitoring:
 *   pm2 monit
 *   pm2 logs
 *   pm2 status
 */

// Auto-tune based on system resources
const os = require('os');
const totalMemMB = Math.round(os.totalmem() / 1024 / 1024);
const cpuCount = os.cpus().length;

// Memory allocation: use 50% of system RAM for backend (min 1GB, max 4GB)
const maxHeapMB = Math.min(Math.max(Math.round(totalMemMB * 0.5), 1024), 4096);
const maxMemRestart = `${maxHeapMB}M`;

// UV threadpool: 2x CPU cores (min 8, max 32)
const threadPoolSize = Math.min(Math.max(cpuCount * 2, 8), 32);

// MongoDB pool: scale with expected devices (default 100, max 200)
const mongoPoolSize = totalMemMB >= 8192 ? 150 : totalMemMB >= 4096 ? 100 : 50;
const mongoMinPool = Math.max(Math.round(mongoPoolSize * 0.2), 5);

module.exports = {
  apps: [
    {
      name: 'labmonitor-backend',
      script: 'index.js',
      cwd: __dirname,
      
      // Fork mode for WebSocket compatibility (no sticky sessions needed)
      // For multi-core scaling, switch to cluster + nginx sticky sessions
      instances: 1,
      exec_mode: 'fork',
      
      // CRITICAL: Ensure PM2 always restarts the process
      autorestart: true,
      
      // Graceful reload
      wait_ready: true,
      listen_timeout: 10000,
      kill_timeout: 5000,
      
      // Auto-restart configuration — resilient to crashes and OOM
      max_restarts: 50,       // Allow more restarts before PM2 gives up
      min_uptime: '10s',
      restart_delay: 2000,
      exp_backoff_restart_delay: 1000, // Exponential backoff on repeated crashes
      
      // Memory limits — auto-tuned based on system RAM
      max_memory_restart: maxMemRestart,
      
      // Logging
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      error_file: 'logs/pm2-error.log',
      out_file: 'logs/pm2-out.log',
      merge_logs: true,
      
      // Environment variables
      env: {
        NODE_ENV: 'development',
        PORT: 4000,
        
        // Scalability settings
        MAX_STUDENTS_PER_BROADCAST: 200,
        ENABLE_FRAME_COMPRESSION: 'true',
        ENABLE_ADAPTIVE_QUALITY: 'true',
        LOG_FRAME_STATS: 'false',
        
        // Connection limits
        MAX_CONNECTIONS_PER_ROOM: 200,
        MAX_TOTAL_CONNECTIONS: 1000,
        
        // Performance optimizations
        NODE_OPTIONS: '--max-old-space-size=1024',
      },
      
      env_production: {
        NODE_ENV: 'production',
        PORT: 4000,
        
        // LAN / Offline mode — disables external network deps
        OFFLINE_MODE: 'true',
        FORCE_LAN_ONLY: 'true',
        
        // Disable HTTPS redirect/HSTS for LAN-only HTTP deployment
        FORCE_HTTPS: 'false',
        
        // Serve frontend SPA from backend port (no separate frontend server)
        SERVE_FRONTEND_PROD: 'true',
        
        // Require enrollment tokens for device registration in production
        ALLOW_OPEN_REGISTRATION: 'false',
        
        // Production scalability settings
        MAX_STUDENTS_PER_BROADCAST: 200,
        ENABLE_FRAME_COMPRESSION: 'true',
        ENABLE_ADAPTIVE_QUALITY: 'true',
        LOG_FRAME_STATS: 'false',
        
        // Higher limits for production
        MAX_CONNECTIONS_PER_ROOM: 250,
        MAX_TOTAL_CONNECTIONS: 2000,
        
        // Production performance optimizations — auto-tuned heap + GC exposure
        NODE_OPTIONS: `--max-old-space-size=${maxHeapMB} --expose-gc`,
        
        // Increase libuv thread pool for faster I/O (auto-tuned)
        UV_THREADPOOL_SIZE: String(threadPoolSize),
        
        // MongoDB optimized pool (auto-tuned based on system RAM)
        MONGO_MAX_POOL_SIZE: mongoPoolSize,
        MONGO_MIN_POOL_SIZE: mongoMinPool,
        
        // Rate limiting (tuned for 200 devices + dashboard users)
        RATE_LIMIT_MAX: 500,
        RATE_LIMIT_AGENT_MAX: 10000,
        
        // Heartbeat & status batching (ms) — bigger batches = fewer DB writes
        LOG_BATCH_FLUSH_INTERVAL: 5000,
        SSE_THROTTLE_INTERVAL: 1000,
        HEARTBEAT_BATCH_FLUSH_INTERVAL: 3000,
        
        // Screenshot retention (24 hours)
        SCREENSHOT_RETENTION_MS: '86400000',
      },
      
      env_development: {
        NODE_ENV: 'development',
        PORT: 4000,
        LOG_FRAME_STATS: 'true',
      },
    },
    
    // Watchdog — monitors MongoDB + backend health, auto-restarts on failure
    {
      name: 'labmonitor-watchdog',
      script: 'scripts/watchdog.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      
      // Watchdog should always be running — never stop restarting
      autorestart: true,
      max_restarts: 100,
      min_uptime: '10s',
      restart_delay: 5000,
      
      // Minimal memory footprint
      max_memory_restart: '150M',
      node_args: '--max-old-space-size=128',
      
      // Separate logs
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      error_file: 'logs/watchdog-pm2-error.log',
      out_file: 'logs/watchdog-pm2-out.log',
      merge_logs: true,
      
      // Wait for backend to be ready before watchdog starts checking
      wait_ready: true,
      listen_timeout: 10000,
      
      env: {
        WATCHDOG_INTERVAL_MS: 60000,    // Check every 60 seconds
        WATCHDOG_MAX_FAILURES: 3,       // 3 consecutive failures before restart
      },
      
      env_production: {
        WATCHDOG_INTERVAL_MS: 60000,
        WATCHDOG_MAX_FAILURES: 3,
      },
    },

    // Optional: Separate process for WebSocket signaling (if needed)
    // Uncomment if you want to run signaling on a separate process
    /*
    {
      name: 'labmonitor-signaling',
      script: 'webrtc-signaling.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      
      env: {
        NODE_ENV: 'production',
        SIGNALING_PORT: 4001,
      },
    },
    */
    
    // Frontend — In production with SERVE_FRONTEND_PROD=true, the backend serves
    // the frontend SPA directly on port 4000. No separate frontend process needed.
    //
    // In development, uncomment below to run Vite dev server on port 5173:
    /*
    {
      name: 'labmonitor-frontend',
      script: 'npx',
      args: 'vite --host 0.0.0.0 --port 5173',
      cwd: require('path').join(__dirname, '..', 'frontend'),
      instances: 1,
      exec_mode: 'fork',
      
      // Auto-restart
      max_restarts: 10,
      min_uptime: '5s',
      restart_delay: 2000,
      
      // Logging
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      error_file: require('path').join(__dirname, 'logs', 'frontend-error.log'),
      out_file: require('path').join(__dirname, 'logs', 'frontend-out.log'),
      merge_logs: true,
      
      env: {
        NODE_ENV: 'development',
        VITE_BACKEND_URL: process.env.VITE_BACKEND_URL || 'http://localhost:4000',
        VITE_SFU_URL: process.env.VITE_SFU_URL || 'http://localhost:4002',
        VITE_API_BASE: '/api',
      },
    },
    */
  ],
  
  // Deployment configuration for remote servers
  deploy: {
    production: {
      user: 'deploy',
      host: ['your-server.com'],
      ref: 'origin/main',
      repo: 'git@github.com:your-org/labmonitor-backend.git',
      path: '/var/www/labmonitor',
      'pre-deploy-local': '',
      'post-deploy': 'npm install && pm2 reload ecosystem.config.js --env production',
      'pre-setup': '',
    },
  },
};
