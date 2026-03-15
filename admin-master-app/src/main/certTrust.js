/**
 * Certificate Trust for Admin Master Electron App
 *
 * Trusts the backend's self-signed CA certificate so that:
 *   - HTTPS connections to the backend work without warnings
 *   - Electron gets "secure context" for getDisplayMedia, WebRTC, etc.
 *   - Works 100% offline — no OS trust store changes needed
 *   - No extra scripts or admin privileges required
 *
 * The Admin app bundles the backend, so it can read the CA cert directly
 * from backend/certs/ca.crt.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, session } = require('electron');

/**
 * Find the CA cert from the bundled backend resources.
 * Checks multiple potential locations (dev, packaged, asar).
 */
function findCACert() {
  const candidates = [
    // Packaged app: backend is in resources/backend/certs/
    path.join(process.resourcesPath || '', 'backend', 'certs', 'ca.crt'),
    // Dev mode: relative to admin-master-app/
    path.join(__dirname, '..', '..', '..', '..', 'backend', 'certs', 'ca.crt'),
    // Alternative dev path
    path.join(__dirname, '..', '..', '..', 'backend', 'certs', 'ca.crt'),
    // UserData cache (fetched from running backend)
    path.join(app.getPath('userData'), 'icywall-ca.crt'),
  ];

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const pem = fs.readFileSync(p, 'utf8');
        if (pem.includes('-----BEGIN CERTIFICATE-----')) {
          return { pem, path: p };
        }
      }
    } catch (_) {}
  }
  return null;
}

/**
 * Fetch CA cert from the running backend server and cache it.
 */
async function fetchCACertFromBackend(port = 4000) {
  const http = require('http');
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/api/ca-cert',
      method: 'GET',
      timeout: 5000,
    }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (data.includes('-----BEGIN CERTIFICATE-----')) {
          try {
            new crypto.X509Certificate(data);
            const cachePath = path.join(app.getPath('userData'), 'icywall-ca.crt');
            fs.writeFileSync(cachePath, data, { mode: 0o644 });
            resolve(data);
          } catch (e) {
            reject(new Error('Invalid cert: ' + e.message));
          }
        } else {
          reject(new Error('Not a PEM cert'));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Timeout')); });
    req.end();
  });
}

/**
 * Set up certificate trust for the Admin app's Electron session.
 * Call this early in app.whenReady().
 *
 * @param {object} opts
 * @param {function} opts.logFn - Logging function
 * @param {number} opts.backendPort - Backend port (default 4000)
 */
async function setupCertificateTrust(opts = {}) {
  const { logFn = console.log, backendPort = 4000 } = opts;

  // Step 1: Try to find bundled CA cert
  let caCertPem;
  const found = findCACert();
  if (found) {
    caCertPem = found.pem;
    logFn(`[CertTrust] Found CA cert at: ${found.path}`);
  }

  // Step 2: If not found, try to fetch from backend (it may already be running)
  if (!caCertPem) {
    try {
      caCertPem = await fetchCACertFromBackend(backendPort);
      logFn('[CertTrust] Fetched CA cert from backend');
    } catch (e) {
      logFn('[CertTrust] Could not fetch CA cert from backend: ' + (e.message || e));
    }
  }

  if (!caCertPem) {
    logFn('[CertTrust] No CA cert available — will retry after backend starts');
    return false;
  }

  // Step 3: Parse and validate the CA cert
  let caCert;
  try {
    caCert = new crypto.X509Certificate(caCertPem);
    logFn(`[CertTrust] CA cert: ${caCert.subject} (expires: ${caCert.validTo})`);
  } catch (e) {
    logFn('[CertTrust] Invalid CA cert: ' + e.message);
    return false;
  }

  // Step 4: Configure Electron's certificate verification
  session.defaultSession.setCertificateVerifyProc((request, callback) => {
    const { hostname, certificate, verificationResult, errorCode } = request;

    // If already trusted by the system, allow
    if (verificationResult === 'net::OK' || errorCode === 0) {
      callback(0);
      return;
    }

    // Trust localhost always
    if (hostname === 'localhost' || hostname === '127.0.0.1') {
      callback(0);
      return;
    }

    // Check if the cert is signed by our CA
    try {
      if (certificate && certificate.issuerCert) {
        const issuerFingerprint = certificate.issuerCert.fingerprint;
        if (issuerFingerprint && issuerFingerprint === caCert.fingerprint) {
          callback(0);
          return;
        }
      }

      // Fallback: issuer name match
      if (certificate && certificate.issuerName &&
          (certificate.issuerName.includes('Icywall LockStep CA') ||
           certificate.issuerName.includes('Icywall'))) {
        callback(0);
        return;
      }

      // Trust LAN IPs (our server will be on LAN)
      if (/^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(hostname)) {
        callback(0);
        return;
      }
    } catch (_) {}

    // Default: use Chromium's built-in verification
    callback(-3);
  });

  logFn('[CertTrust] ✅ Certificate trust configured for Icywall CA');
  return true;
}

/**
 * Retry fetching CA cert after backend has started.
 * Call this after ProcessManager reports backend is healthy.
 */
async function retryCertTrust(opts = {}) {
  const { logFn = console.log, backendPort = 4000 } = opts;
  try {
    const caPem = await fetchCACertFromBackend(backendPort);
    if (caPem) {
      await setupCertificateTrust({ logFn, backendPort });
      return true;
    }
  } catch (_) {}
  return false;
}

module.exports = {
  setupCertificateTrust,
  retryCertTrust,
  findCACert,
};
