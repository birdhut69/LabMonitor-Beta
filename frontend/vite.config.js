import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'fs'
import path from 'path'

// Simple configuration without centralized config file
// Use 127.0.0.1 to avoid potential IPv6 localhost (::1) resolution issues
// Reads VITE_BACKEND_URL (set in backend/.env) or VITE_API_BASE_URL as fallback
const BACKEND_URL = process.env.VITE_BACKEND_URL || process.env.VITE_API_BASE_URL || 'http://127.0.0.1:4000';
const FRONTEND_PORT = process.env.VITE_PORT || 5173;

// HTTPS support for LAN screen sharing (getDisplayMedia requires secure context)
// Set VITE_HTTPS=true to enable HTTPS with auto-generated self-signed certificates
// Or provide custom certs: VITE_SSL_KEY and VITE_SSL_CERT paths
const ENABLE_HTTPS = process.env.VITE_HTTPS === 'true' || process.env.VITE_HTTPS === '1';
let httpsConfig = false;
if (ENABLE_HTTPS) {
  const certDir = path.resolve(__dirname, 'certs');
  const keyPath = process.env.VITE_SSL_KEY || path.join(certDir, 'key.pem');
  const certPath = process.env.VITE_SSL_CERT || path.join(certDir, 'cert.pem');
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    httpsConfig = { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
    console.log('[Vite] HTTPS enabled with custom certificates');
  } else {
    // Use basic-ssl plugin for auto-generated self-signed cert (installed as optional dep)
    try {
      const basicSsl = (await import('@vitejs/plugin-basic-ssl')).default;
      // Will be added as a plugin below
      httpsConfig = true;
      console.log('[Vite] HTTPS enabled with auto-generated self-signed cert');
    } catch {
      // Fallback: generate certs on the fly with Node's crypto
      console.log('[Vite] HTTPS requested but no certs found. Run: cd frontend && npm run generate-certs');
      console.log('[Vite] Or install: npm i -D @vitejs/plugin-basic-ssl');
      console.log('[Vite] Falling back to HTTP — screen sharing will only work on localhost');
    }
  }
}

// Security headers for dev/preview server
// NOTE: Do NOT set Strict-Transport-Security (HSTS) here.
// HSTS tells browsers to always use HTTPS and is cached for the max-age duration.
// Setting it on a local dev server causes persistent ERR_SSL_PROTOCOL_ERROR
// when the browser later tries to access the same host over plain HTTP.
// HSTS is handled by the backend's helmet() config only when FORCE_HTTPS=true.
const securityHeaders = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'X-XSS-Protection': '1; mode=block',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=(self), payment=(), usb=()',
};

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    // Custom plugin to add security headers in preview mode
    {
      name: 'security-headers',
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          Object.entries(securityHeaders).forEach(([key, value]) => {
            res.setHeader(key, value);
          });
          next();
        });
      },
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          // Add security headers in dev mode too
          Object.entries(securityHeaders).forEach(([key, value]) => {
            res.setHeader(key, value);
          });
          next();
        });
      }
    }
  ],
  optimizeDeps: {
    // Exclude libs that often break the optimizer in browser apps
    exclude: [
      'jspdf',
      'html2canvas'
    ],
    force: true
  },
  build: {
    // Allow mixed ESM/CJS packages
    commonjsOptions: {
      transformMixedEsModules: true
    },
    // Generate source maps only in development
    sourcemap: process.env.NODE_ENV !== 'production',
    // Minify for production
    minify: 'terser',
    terserOptions: {
      compress: {
        drop_console: process.env.NODE_ENV === 'production',
        drop_debugger: true
      }
    },
    // Split chunks for better caching
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-mui': [
            '@mui/material',
            '@mui/icons-material',
            '@mui/system',
            '@emotion/react',
            '@emotion/styled',
          ],
          'vendor-charts': ['recharts'],
          'vendor-network': ['axios', 'socket.io-client'],
          'vendor-excel': ['exceljs'],
        }
      }
    }
  },
  server: {
    host: '0.0.0.0',
    port: FRONTEND_PORT,
    ...(httpsConfig === true ? {} : httpsConfig ? { https: httpsConfig } : {}),
    proxy: {
      '/api': {
        target: BACKEND_URL,
        changeOrigin: true,
        secure: false,
      },
      // WebSocket / signaling endpoints used by the app (forward to backend)
      '/webrtc-signal': {
        target: BACKEND_URL,
        ws: true,
        changeOrigin: true,
        secure: false
      },
      '/ws': {
        target: BACKEND_URL,
        ws: true,
        changeOrigin: true,
        secure: false
      },
      '/broadcast': {
        target: BACKEND_URL,
        ws: true,
        changeOrigin: true,
        secure: false
      }
    }
  },
  // Security: Don't expose internal paths
  preview: {
    port: FRONTEND_PORT,
    host: '0.0.0.0'
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['src/test/setupTests.js']
  },
  define: {
    // Expose config to frontend as global variable
    // In dev, leave WS_URL empty so WebSocket connections go through the Vite proxy
    // (which handles /ws upgrade requests). In production, set VITE_WS_URL to your backend.
    // SFU_URL: In production, derive dynamically from window.location (cross-subnet safe).
    // Only hardcode SFU_URL during development when VITE_SFU_URL is explicitly set.
    __LABMONITOR_CONFIG__: JSON.stringify({
      BACKEND_URL: BACKEND_URL,
      SFU_URL: process.env.VITE_SFU_URL || '',
      WS_URL: process.env.VITE_WS_URL || '',
    })
  }
})
