/**
 * Icywall LockStep — Agent Distribution
 *
 * Serves agent installer files over a lightweight Express server on a
 * dedicated port so student machines can download the agent via browser
 * or QR code.
 *
 * Also generates QR codes for LAN URLs to simplify setup.
 */

const path = require('path');
const fs = require('fs');
const express = require('express');
const QRCode = require('qrcode');
const { createLogger } = require('./logger');
const { getLanIp } = require('./bootstrap');

const log = createLogger('AgentDistributor');

const DIST_PORT = 4010;

class AgentDistributor {
  constructor(opts = {}) {
    this.port = opts.port || DIST_PORT;
    this.server = null;
    this._app = null;
    this._fileCache = null;
    this._fileCacheTs = 0;
    this._fileCacheTTL = 30000; // Cache file listings for 30s

    // Resolve agent installer directory
    const packaged = path.join(process.resourcesPath || '', 'agent-installers');
    if (fs.existsSync(packaged)) {
      this.installerDir = packaged;
    } else {
      // Dev fallback
      this.installerDir = path.resolve(__dirname, '..', '..', '..', 'labmonitor-agent-app', 'release');
    }
  }

  _getInstallerFilesCached() {
    const now = Date.now();
    if (this._fileCache && (now - this._fileCacheTs) < this._fileCacheTTL) {
      return this._fileCache;
    }
    if (!fs.existsSync(this.installerDir)) {
      this._fileCache = [];
      this._fileCacheTs = now;
      return [];
    }
    try {
      const files = fs.readdirSync(this.installerDir)
        .filter(f => /\.(exe|msi|dmg|AppImage|zip|deb|rpm)$/i.test(f))
        .map(f => {
          try {
            return { name: f, size: fs.statSync(path.join(this.installerDir, f)).size, url: `/download/${encodeURIComponent(f)}` };
          } catch { return null; }
        }).filter(Boolean);
      this._fileCache = files;
      this._fileCacheTs = now;
      return files;
    } catch {
      return this._fileCache || [];
    }
  }

  start() {
    if (this.server) return;

    this._app = express();

    // Serve installer files (cached)
    this._app.get('/installers', (_req, res) => {
      const files = this._getInstallerFilesCached();
      if (files.length === 0) {
        return res.json({ files: [], message: 'No installers found. Build the agent first.' });
      }
      res.json({ files });
    });

    this._app.get('/download/:filename', (req, res) => {
      try {
        const filename = decodeURIComponent(req.params.filename);
        // Security: prevent path traversal — normalize and verify
        if (filename.includes('..') || filename.includes('/') || filename.includes('\\') || filename.includes('\0')) {
          return res.status(400).json({ error: 'Invalid filename' });
        }
        const filePath = path.resolve(this.installerDir, filename);
        // Ensure resolved path is still within installerDir
        if (!filePath.startsWith(path.resolve(this.installerDir))) {
          return res.status(400).json({ error: 'Invalid filename' });
        }
        if (!fs.existsSync(filePath)) {
          return res.status(404).json({ error: 'File not found' });
        }
        res.download(filePath);
      } catch (err) {
        res.status(400).json({ error: 'Invalid request' });
      }
    });

    // QR code endpoint — returns PNG image
    this._app.get('/qr', async (req, res) => {
      try {
        const lanIp = getLanIp();
        const url = `http://${lanIp}:${this.port}/installers`;
        const qr = await QRCode.toBuffer(url, { width: 300, margin: 2 });
        res.type('image/png').send(qr);
      } catch (err) {
        log.error('QR generation failed', { error: err.message });
        res.status(500).json({ error: 'QR generation failed' });
      }
    });

    // QR code as data URL (for embedding in renderer)
    this._app.get('/qr-data', async (req, res) => {
      try {
        const lanIp = getLanIp();
        const backendPort = req.query.backendPort || 4000;
        const url = `http://${lanIp}:${backendPort}`;
        const dataUrl = await QRCode.toDataURL(url, { width: 300, margin: 2 });
        res.json({ url, qr: dataUrl });
      } catch (err) {
        res.status(500).json({ error: 'QR generation failed' });
      }
    });

    // Landing page
    this._app.get('/', (_req, res) => {
      const lanIp = getLanIp();
      res.send(`
        <!DOCTYPE html>
        <html><head><title>Icywall LockStep Agent Download</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
                 max-width: 600px; margin: 50px auto; padding: 20px;
                 background: #f5f5f5; color: #333; }
          h1 { color: #2563eb; }
          a { color: #2563eb; }
          .card { background: white; border-radius: 8px; padding: 20px;
                  margin: 16px 0; box-shadow: 0 2px 4px rgba(0,0,0,0.1); }
        </style>
        </head><body>
          <h1>Icywall LockStep Agent</h1>
          <div class="card">
            <p>Download and install the Icywall LockStep Agent on student machines.</p>
            <p>Server: <strong>http://${lanIp}:4000</strong></p>
          </div>
          <div class="card">
            <h3>Available Downloads</h3>
            <div id="files">Loading...</div>
          </div>
          <script>
            fetch('/installers').then(r=>r.json()).then(d=>{
              const el=document.getElementById('files');
              if(!d.files||d.files.length===0) {
                el.innerHTML='<p>No installers available. Build the agent first.</p>';
                return;
              }
              el.innerHTML=d.files.map(f=>
                '<p><a href="'+f.url+'">'+f.name+'</a> ('+Math.round(f.size/1024/1024)+'MB)</p>'
              ).join('');
            });
          </script>
        </body></html>
      `);
    });

    this.server = this._app.listen(this.port, '0.0.0.0', () => {
      const lanIp = getLanIp();
      log.info(`Agent distribution server running`, {
        port: this.port,
        url: `http://${lanIp}:${this.port}`,
      });
    });

    this.server.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        log.warn(`Agent distribution port ${this.port} in use — trying ${this.port + 1}`);
        this.server = null;
        this.port++;
        if (this.port <= DIST_PORT + 10) {
          setTimeout(() => this.start(), 500); // Avoid stack overflow with setTimeout
        } else {
          log.error('Agent distribution server could not find an available port (tried 10 ports)');
        }
      } else {
        log.warn('Agent distribution server error', { error: err.message });
        this.server = null;
      }
    });
  }

  stop() {
    if (this.server) {
      this.server.close();
      this.server = null;
      log.info('Agent distribution server stopped');
    }
  }

  async getQrDataUrl(backendPort = 4000) {
    const lanIp = getLanIp();
    const url = `http://${lanIp}:${backendPort}`;
    const dataUrl = await QRCode.toDataURL(url, { width: 300, margin: 2 });
    return { url, qr: dataUrl };
  }

  getInstallerFiles() {
    return this._getInstallerFilesCached().map(({ name, size }) => ({ name, size }));
  }
}

module.exports = AgentDistributor;
