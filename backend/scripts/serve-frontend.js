/**
 * Lightweight static file server for the LabMonitor frontend production build.
 * Used by PM2 in production to serve frontend/dist/ on port 5173 with SPA fallback.
 *
 * This replaces `npx vite` (dev server) for production deployments where
 * the frontend has been pre-built with `cd frontend && npm run build`.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.env.FRONTEND_PORT, 10) || 5173;
const DIST_DIR = path.join(__dirname, '..', 'frontend', 'dist');

// MIME types for frontend assets
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif':  'image/gif',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.woff': 'font/woff',
  '.woff2':'font/woff2',
  '.ttf':  'font/ttf',
  '.eot':  'application/vnd.ms-fontobject',
  '.webp': 'image/webp',
  '.map':  'application/json',
  '.txt':  'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

// Check dist exists
if (!fs.existsSync(DIST_DIR)) {
  console.error(`❌ Frontend build not found at: ${DIST_DIR}`);
  console.error('   Run: cd frontend && npm run build');
  process.exit(1);
}

const indexHtml = path.join(DIST_DIR, 'index.html');
if (!fs.existsSync(indexHtml)) {
  console.error(`❌ index.html not found at: ${indexHtml}`);
  process.exit(1);
}

// Cache-control: immutable for hashed assets, no-cache for index.html
function getCacheControl(filePath) {
  // Vite hashed assets (e.g. assets/index-abc123.js)
  // Use path.sep to handle both Windows (\) and Unix (/) separators
  const normalizedPath = filePath.replace(/\\/g, '/');
  if (normalizedPath.includes('/assets/') && /\.[a-f0-9]{8,}\.\w+$/.test(normalizedPath)) {
    return 'public, max-age=31536000, immutable';
  }
  // HTML — always revalidate
  if (filePath.endsWith('.html')) {
    return 'no-cache, no-store, must-revalidate';
  }
  // Everything else — short cache
  return 'public, max-age=3600';
}

const server = http.createServer((req, res) => {
  // Strip query string
  let urlPath = req.url.split('?')[0];
  
  // Decode URL
  try { urlPath = decodeURIComponent(urlPath); } catch (e) { /* keep as-is */ }
  
  // Security: prevent path traversal
  const safePath = path.normalize(urlPath).replace(/^(\.\.[\/\\])+/, '');
  let filePath = path.join(DIST_DIR, safePath);
  
  // Ensure we don't serve files outside dist
  if (!filePath.startsWith(DIST_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  // Try to serve the file; if not found, serve index.html (SPA fallback)
  fs.stat(filePath, (err, stats) => {
    if (!err && stats.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }

    fs.readFile(err && !filePath.endsWith('.html') ? filePath : filePath, (readErr, data) => {
      if (readErr) {
        // SPA fallback: serve index.html for all non-file routes
        fs.readFile(indexHtml, (fallbackErr, indexData) => {
          if (fallbackErr) {
            res.writeHead(500);
            res.end('Internal Server Error');
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(indexData);
        });
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME[ext] || 'application/octet-stream';
      
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': getCacheControl(filePath),
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
    });
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`✅ Frontend production server running on http://0.0.0.0:${PORT}`);
  console.log(`   Serving: ${DIST_DIR}`);
  // Signal PM2 that we're ready
  if (process.send) process.send('ready');
});

server.on('error', (err) => {
  console.error('Frontend server error:', err.message);
  process.exit(1);
});
