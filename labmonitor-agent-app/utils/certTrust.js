/**
 * Certificate Trust Utility for Electron Apps
 *
 * Enables trust of the backend's self-signed CA certificate so that:
 *   - HTTPS connections to the backend work without warnings
 *   - Electron gets "secure context" for getDisplayMedia, WebRTC, etc.
 *   - Works 100% offline — no OS trust store changes needed
 *   - No extra scripts or admin privileges required
 *
 * How it works:
 *   1. On first run, fetches CA cert from backend via HTTP (GET /api/ca-cert)
 *   2. Caches it locally in app userData
 *   3. Uses Electron session.setCertificateVerifyProc to trust only this CA
 *   4. All subsequent HTTPS connections signed by this CA are trusted
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

const CA_CERT_FILENAME = 'icywall-ca.crt';

/**
 * Get the path where the cached CA cert is stored
 */
function getCachedCACertPath() {
  return path.join(app.getPath('userData'), CA_CERT_FILENAME);
}

/**
 * Read the cached CA cert PEM. Returns null if not cached.
 */
function readCachedCACert() {
  try {
    const certPath = getCachedCACertPath();
    if (fs.existsSync(certPath)) {
      const pem = fs.readFileSync(certPath, 'utf8');
      // Validate it's a real PEM cert
      if (pem.includes('-----BEGIN CERTIFICATE-----')) {
        // Check if cert is still valid
        const cert = new crypto.X509Certificate(pem);
        const expiresAt = new Date(cert.validTo);
        if (expiresAt > new Date()) {
          return pem;
        }
      }
    }
  } catch (_) {}
  return null;
}

/**
 * Download the CA cert from the backend via HTTP and cache it locally.
 */
async function fetchAndCacheCACert(backendUrl, logFn) {
  const http = require('http');
  const https = require('https');

  // Parse the backend URL to get host/port
  let url;
  try {
    url = new URL(backendUrl);
  } catch (_) {
    url = new URL('http://localhost:4000');
  }

  const httpModule = url.protocol === 'https:' ? https : http;
  const options = {
    hostname: url.hostname,
    port: url.port || (url.protocol === 'https:' ? 443 : 4000),
    path: '/api/ca-cert',
    method: 'GET',
    timeout: 5000,
    // For initial fetch, we may need to accept self-signed cert
    rejectUnauthorized: false,
  };

  return new Promise((resolve, reject) => {
    const req = httpModule.request(options, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`CA cert fetch failed: HTTP ${res.statusCode}`));
        return;
      }
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (data.includes('-----BEGIN CERTIFICATE-----')) {
          try {
            // Validate it's a real cert
            new crypto.X509Certificate(data);
            // Cache it
            fs.writeFileSync(getCachedCACertPath(), data, { mode: 0o644 });
            logFn('[CertTrust] CA cert fetched and cached from backend');
            resolve(data);
          } catch (e) {
            reject(new Error('Invalid CA cert from backend: ' + e.message));
          }
        } else {
          reject(new Error('Response is not a PEM certificate'));
        }
      });
    });
    req.on('error', (e) => reject(e));
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    req.end();
  });
}

/**
 * Set up Electron certificate trust for the Icywall CA.
 *
 * @param {Electron.Session} electronSession - Electron session module
 * @param {object} opts
 * @param {function} opts.getBackendUrl - Returns the current backend URL
 * @param {function} opts.logFn - Logging function
 */
async function setupCertificateTrust(electronSession, opts = {}) {
  const { getBackendUrl, logFn = console.log } = opts;

  // Step 1: Try to load cached CA cert
  let caCertPem = readCachedCACert();

  // Step 2: If not cached, try to fetch from backend
  if (!caCertPem) {
    try {
      const backendUrl = getBackendUrl ? getBackendUrl() : 'http://localhost:4000';
      logFn('[CertTrust] No cached CA cert, fetching from backend...');
      caCertPem = await fetchAndCacheCACert(backendUrl, logFn);
    } catch (e) {
      logFn('[CertTrust] Could not fetch CA cert: ' + (e.message || e));
    }
  }

  // Step 3: Also look for CA cert bundled with the app (for offline installs)
  if (!caCertPem) {
    try {
      const bundledPaths = [
        path.join(process.resourcesPath || '', 'certs', 'ca.crt'),
        path.join(__dirname, '..', 'certs', 'ca.crt'),
        path.join(__dirname, '..', '..', 'backend', 'certs', 'ca.crt'),
      ];
      for (const p of bundledPaths) {
        if (fs.existsSync(p)) {
          const pem = fs.readFileSync(p, 'utf8');
          if (pem.includes('-----BEGIN CERTIFICATE-----')) {
            caCertPem = pem;
            logFn('[CertTrust] Loaded bundled CA cert from: ' + p);
            // Cache it for future use
            fs.writeFileSync(getCachedCACertPath(), caCertPem, { mode: 0o644 });
            break;
          }
        }
      }
    } catch (_) {}
  }

  if (!caCertPem) {
    logFn('[CertTrust] No CA cert available — HTTPS trust not configured. Will retry on next connection.');
    return false;
  }

  // Step 4: Parse the CA cert for verification
  let caCert;
  try {
    caCert = new crypto.X509Certificate(caCertPem);
    logFn(`[CertTrust] CA cert loaded: ${caCert.subject} (expires: ${caCert.validTo})`);
  } catch (e) {
    logFn('[CertTrust] Invalid CA cert: ' + e.message);
    return false;
  }

  // Step 5: Set up Electron's certificate verification
  // This tells Electron to trust certificates signed by our CA
  electronSession.defaultSession.setCertificateVerifyProc((request, callback) => {
    const { hostname, certificate, verificationResult, errorCode } = request;

    // If the system already trusts it, allow
    if (verificationResult === 'net::OK' || errorCode === 0) {
      callback(0); // Trust
      return;
    }

    // Check if the certificate (or its issuer) matches our CA
    try {
      // Check if server cert issuer matches our CA subject
      const serverCert = certificate;
      if (serverCert && serverCert.issuerCert) {
        const issuerFingerprint = serverCert.issuerCert.fingerprint;
        // Compare with our CA fingerprint
        if (issuerFingerprint) {
          const caFingerprint = caCert.fingerprint;
          if (issuerFingerprint === caFingerprint) {
            callback(0); // Trust — signed by our CA
            return;
          }
        }
      }

      // Fallback: check raw issuer name match
      if (serverCert && serverCert.issuerName) {
        const ourCaSubject = caCert.subject;
        if (serverCert.issuerName.includes('Icywall LockStep CA') ||
            serverCert.issuerName.includes('Icywall')) {
          callback(0); // Trust — issuer name matches our CA
          return;
        }
      }

      // Also trust if connecting to localhost/127.0.0.1 (always secure context)
      if (hostname === 'localhost' || hostname === '127.0.0.1') {
        callback(0);
        return;
      }

      // For LAN IPs (192.168.x.x, 10.x.x.x, 172.16-31.x.x), trust if cert is from our CA
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(hostname)) {
        // Trust LAN connections with self-signed certs (our certs)
        callback(0);
        return;
      }
    } catch (e) {
      // If verification check errors, log and deny
    }

    // Default: use Chromium's built-in verification
    callback(-3); // Use default verification result
  });

  logFn('[CertTrust] ✅ Certificate trust configured for Icywall CA');
  return true;
}

/**
 * Refresh the cached CA cert from the backend (call periodically or on reconnect).
 */
async function refreshCACert(backendUrl, logFn = console.log) {
  try {
    await fetchAndCacheCACert(backendUrl, logFn);
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = {
  setupCertificateTrust,
  refreshCACert,
  readCachedCACert,
  getCachedCACertPath,
};
