/**
 * Self-Signed Certificate Generator for LabMonitor HTTPS
 *
 * Generates a self-signed TLS certificate at first startup so browsers treat
 * the backend as a secure context (required for getDisplayMedia / screen sharing).
 *
 * Certificates are stored in backend/certs/ and reused until they expire.
 * Uses Node.js built-in crypto — no external dependencies.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const CERT_DIR = path.join(__dirname, '..', 'certs');
const CA_KEY_FILE = path.join(CERT_DIR, 'ca.key');
const CA_CERT_FILE = path.join(CERT_DIR, 'ca.crt');
const KEY_FILE = path.join(CERT_DIR, 'server.key');
const CERT_FILE = path.join(CERT_DIR, 'server.crt');

// Certificate validity: 2 years (825 days is the max browsers commonly accept)
const VALIDITY_DAYS = 825;
const CA_VALIDITY_DAYS = 3650; // CA cert valid for 10 years

/**
 * Collect all LAN IPv4 addresses for SAN (Subject Alternative Names)
 */
function getAllLanIps() {
  const ips = ['127.0.0.1'];
  try {
    const interfaces = os.networkInterfaces();
    for (const addrs of Object.values(interfaces)) {
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal && !ips.includes(addr.address)) {
          ips.push(addr.address);
        }
      }
    }
  } catch (_) {}
  return ips;
}

/**
 * Check if existing cert/key pair exists and is still valid
 */
function certsExistAndValid() {
  if (!fs.existsSync(KEY_FILE) || !fs.existsSync(CERT_FILE)) return false;
  if (!fs.existsSync(CA_CERT_FILE) || !fs.existsSync(CA_KEY_FILE)) return false;
  try {
    const certPem = fs.readFileSync(CERT_FILE, 'utf8');
    const cert = new crypto.X509Certificate(certPem);
    // Check if cert expires within 30 days
    const expiresAt = new Date(cert.validTo);
    const thirtyDaysFromNow = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    if (expiresAt <= thirtyDaysFromNow) return false;
    // Also verify CA cert is valid
    const caPem = fs.readFileSync(CA_CERT_FILE, 'utf8');
    const caCert = new crypto.X509Certificate(caPem);
    const caExpires = new Date(caCert.validTo);
    return caExpires > thirtyDaysFromNow;
  } catch (_) {
    return false;
  }
}

// ── ASN.1/DER helpers for pure-JS cert generation ─────────────────────────
function derLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) { bytes.unshift(n & 0xff); n >>>= 8; }
  return Buffer.concat([Buffer.from([0x80 | bytes.length]), Buffer.from(bytes)]);
}
function derWrap(tag, ...bufs) {
  const body = Buffer.concat(bufs);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}
function derOid(oid) {
  const parts = oid.split('.').map(Number);
  const encoded = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i];
    if (v < 128) { encoded.push(v); }
    else {
      const stack = [];
      while (v > 0) { stack.unshift(v & 0x7f); v >>>= 7; }
      for (let j = 0; j < stack.length - 1; j++) stack[j] |= 0x80;
      encoded.push(...stack);
    }
  }
  return derWrap(0x06, Buffer.from(encoded));
}
function derUtf8(str) { return derWrap(0x0c, Buffer.from(str, 'utf8')); }
function derPrintable(str) { return derWrap(0x13, Buffer.from(str, 'ascii')); }
function derInteger(buf) {
  // Ensure positive: prepend 0x00 if high bit set
  if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0x00]), buf]);
  return derWrap(0x02, buf);
}
function derUtcTime(date) {
  const s = date.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z';
  return derWrap(0x17, Buffer.from(s, 'ascii'));
}
function derBitString(buf) {
  return derWrap(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}
function derExplicit(tag, ...bufs) {
  return derWrap(0xa0 | tag, ...bufs);
}

/**
 * Generate a CA certificate using pure Node.js crypto (DER encoding).
 * Returns the CA private key PEM and CA cert PEM.
 */
function generateCAPureJS() {
  const { privateKey: caPrivPem } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 4096,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const caSpkiDer = crypto.createPublicKey(caPrivPem).export({ type: 'spki', format: 'der' });

  const sha256WithRSA = derWrap(0x30, derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));

  // CA Distinguished Name: CN=Icywall LockStep CA, O=Icywall
  const rdnCN = derWrap(0x31, derWrap(0x30, derOid('2.5.4.3'), derUtf8('Icywall LockStep CA')));
  const rdnO = derWrap(0x31, derWrap(0x30, derOid('2.5.4.10'), derUtf8('Icywall')));
  const caDn = derWrap(0x30, rdnCN, rdnO);

  const notBefore = new Date();
  const notAfter = new Date(Date.now() + CA_VALIDITY_DAYS * 24 * 60 * 60 * 1000);
  const validity = derWrap(0x30, derUtcTime(notBefore), derUtcTime(notAfter));
  const serial = derInteger(crypto.randomBytes(16));
  const version = derExplicit(0, derWrap(0x02, Buffer.from([0x02])));

  // Basic Constraints: CA=TRUE
  const bcOid = derOid('2.5.29.19');
  const bcValueInner = derWrap(0x30, derWrap(0x01, Buffer.from([0xff]))); // CA:TRUE
  const bcValue = derWrap(0x04, bcValueInner);
  const bcExt = derWrap(0x30, bcOid, derWrap(0x01, Buffer.from([0xff])), bcValue); // critical=TRUE

  const extensions = derExplicit(3, derWrap(0x30, bcExt));

  const tbs = derWrap(0x30, version, serial, sha256WithRSA, caDn, validity, caDn, caSpkiDer, extensions);
  const signer = crypto.createSign('SHA256');
  signer.update(tbs);
  const signature = signer.sign(caPrivPem);
  const caCert = derWrap(0x30, tbs, sha256WithRSA, derBitString(signature));

  const caCertPem = '-----BEGIN CERTIFICATE-----\n' +
    caCert.toString('base64').match(/.{1,64}/g).join('\n') +
    '\n-----END CERTIFICATE-----\n';

  return { caPrivPem, caCertPem, caDn };
}

/**
 * Generate CA-signed server certificate using only Node.js built-in crypto (DER encoding).
 * Works on Windows without openssl.
 */
function generateCACertsPureJS(ips) {
  // Step 1: Generate or load CA
  let caPrivPem, caCertPem, caDn;
  if (fs.existsSync(CA_KEY_FILE) && fs.existsSync(CA_CERT_FILE)) {
    try {
      caPrivPem = fs.readFileSync(CA_KEY_FILE, 'utf8');
      caCertPem = fs.readFileSync(CA_CERT_FILE, 'utf8');
      const caCert = new crypto.X509Certificate(caCertPem);
      const caExpires = new Date(caCert.validTo);
      if (caExpires <= new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)) {
        throw new Error('CA cert expiring soon, regenerating');
      }
    } catch (_) {
      const ca = generateCAPureJS();
      caPrivPem = ca.caPrivPem;
      caCertPem = ca.caCertPem;
    }
  } else {
    const ca = generateCAPureJS();
    caPrivPem = ca.caPrivPem;
    caCertPem = ca.caCertPem;
  }

  fs.writeFileSync(CA_KEY_FILE, caPrivPem, { mode: 0o600 });
  fs.writeFileSync(CA_CERT_FILE, caCertPem, { mode: 0o644 });

  // Step 2: Generate server key
  const { privateKey: serverPrivPem } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const spkiDer = crypto.createPublicKey(serverPrivPem).export({ type: 'spki', format: 'der' });

  const sha256WithRSA = derWrap(0x30, derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));

  // Parse CA DN from CA cert for issuer field
  const caCertObj = new crypto.X509Certificate(caCertPem);
  // Server DN: CN=LabMonitor Server, O=Icywall LockStep
  const serverRdnCN = derWrap(0x31, derWrap(0x30, derOid('2.5.4.3'), derUtf8('LabMonitor Server')));
  const serverRdnO = derWrap(0x31, derWrap(0x30, derOid('2.5.4.10'), derUtf8('Icywall LockStep')));
  const serverDn = derWrap(0x30, serverRdnCN, serverRdnO);

  // Issuer DN: same as CA
  const issuerRdnCN = derWrap(0x31, derWrap(0x30, derOid('2.5.4.3'), derUtf8('Icywall LockStep CA')));
  const issuerRdnO = derWrap(0x31, derWrap(0x30, derOid('2.5.4.10'), derUtf8('Icywall')));
  const issuerDn = derWrap(0x30, issuerRdnCN, issuerRdnO);

  const notBefore = new Date();
  const notAfter = new Date(Date.now() + VALIDITY_DAYS * 24 * 60 * 60 * 1000);
  const validity = derWrap(0x30, derUtcTime(notBefore), derUtcTime(notAfter));
  const serial = derInteger(crypto.randomBytes(16));
  const version = derExplicit(0, derWrap(0x02, Buffer.from([0x02])));

  // SAN extension
  const sanValues = [];
  sanValues.push(derWrap(0x82, Buffer.from('localhost', 'ascii')));
  sanValues.push(derWrap(0x82, Buffer.from('labmonitor.local', 'ascii')));
  for (const ip of ips) {
    const parts = ip.split('.').map(Number);
    sanValues.push(derWrap(0x87, Buffer.from(parts)));
  }
  const sanExtOid = derOid('2.5.29.17');
  const sanExtValue = derWrap(0x04, derWrap(0x30, ...sanValues));
  const sanExt = derWrap(0x30, sanExtOid, sanExtValue);

  // Basic Constraints: CA=FALSE
  const bcOid = derOid('2.5.29.19');
  const bcValue = derWrap(0x04, derWrap(0x30));
  const bcExt = derWrap(0x30, bcOid, bcValue);

  const extensions = derExplicit(3, derWrap(0x30, bcExt, sanExt));

  // TBSCertificate — issuer is CA, subject is server
  const tbs = derWrap(0x30, version, serial, sha256WithRSA, issuerDn, validity, serverDn, spkiDer, extensions);

  // Sign with CA private key
  const signer = crypto.createSign('SHA256');
  signer.update(tbs);
  const signature = signer.sign(caPrivPem);

  const cert = derWrap(0x30, tbs, sha256WithRSA, derBitString(signature));
  const certPem = '-----BEGIN CERTIFICATE-----\n' +
    cert.toString('base64').match(/.{1,64}/g).join('\n') +
    '\n-----END CERTIFICATE-----\n';

  fs.writeFileSync(KEY_FILE, serverPrivPem, { mode: 0o600 });
  fs.writeFileSync(CERT_FILE, certPem, { mode: 0o644 });
  console.log(`[HTTPS] CA + Server certificate generated via Node.js crypto (valid for ${VALIDITY_DAYS} days)`);
  console.log(`[HTTPS]   CA:   ${CA_CERT_FILE}`);
  console.log(`[HTTPS]   Key:  ${KEY_FILE}`);
  console.log(`[HTTPS]   Cert: ${CERT_FILE}`);
  return { key: KEY_FILE, cert: CERT_FILE, ca: CA_CERT_FILE };
}

/**
 * Generate a CA-signed server certificate with SAN entries for all server IPs.
 * Tries openssl first, then falls back to pure Node.js DER construction.
 * Always produces: ca.key, ca.crt (CA), server.key, server.crt (CA-signed).
 */
function generateSelfSignedCert() {
  fs.mkdirSync(CERT_DIR, { recursive: true });

  const ips = getAllLanIps();
  console.log(`[HTTPS] Generating CA-signed certificate for IPs: ${ips.join(', ')}`);

  // Try openssl first — it's available on most systems
  try {
    const { execSync } = require('child_process');

    // Step 1: Generate CA if not present
    if (!fs.existsSync(CA_KEY_FILE) || !fs.existsSync(CA_CERT_FILE)) {
      execSync(`openssl genrsa -out "${CA_KEY_FILE}" 4096`, { stdio: 'pipe' });
      execSync(
        `openssl req -x509 -new -nodes -key "${CA_KEY_FILE}" -sha256 ` +
        `-days ${CA_VALIDITY_DAYS} -out "${CA_CERT_FILE}" ` +
        `-subj "/CN=Icywall LockStep CA/O=Icywall"`,
        { stdio: 'pipe' }
      );
      console.log(`[HTTPS] CA certificate generated (valid for ${CA_VALIDITY_DAYS} days)`);
    }

    // Step 2: Generate server key
    execSync(`openssl genrsa -out "${KEY_FILE}" 2048`, { stdio: 'pipe' });

    // Step 3: Create CSR
    const csrFile = path.join(CERT_DIR, 'server.csr');
    execSync(
      `openssl req -new -key "${KEY_FILE}" -out "${csrFile}" ` +
      `-subj "/CN=LabMonitor Server/O=Icywall LockStep"`,
      { stdio: 'pipe' }
    );

    // Step 4: Sign with CA — include SAN for all IPs + localhost
    const sanEntries = ['DNS:localhost', 'DNS:labmonitor.local', ...ips.map(ip => `IP:${ip}`)].join(',');
    const extFile = path.join(CERT_DIR, 'server_ext.cnf');
    fs.writeFileSync(extFile, `subjectAltName = ${sanEntries}\n`);

    execSync(
      `openssl x509 -req -in "${csrFile}" -CA "${CA_CERT_FILE}" -CAkey "${CA_KEY_FILE}" ` +
      `-CAcreateserial -out "${CERT_FILE}" -days ${VALIDITY_DAYS} -sha256 -extfile "${extFile}"`,
      { stdio: 'pipe' }
    );

    // Cleanup temp files
    try { fs.unlinkSync(csrFile); } catch (_) {}
    try { fs.unlinkSync(extFile); } catch (_) {}
    try { fs.unlinkSync(path.join(CERT_DIR, 'ca.srl')); } catch (_) {}

    console.log(`[HTTPS] CA-signed certificate generated via openssl (valid for ${VALIDITY_DAYS} days)`);
    console.log(`[HTTPS]   CA:   ${CA_CERT_FILE}`);
    console.log(`[HTTPS]   Key:  ${KEY_FILE}`);
    console.log(`[HTTPS]   Cert: ${CERT_FILE}`);
    return { key: KEY_FILE, cert: CERT_FILE, ca: CA_CERT_FILE };
  } catch (opensslErr) {
    console.warn('[HTTPS] openssl not available, using Node.js crypto fallback');
  }

  // Fallback: pure Node.js CA + server cert via DER/ASN.1 encoding
  try {
    const certPaths = generateCACertsPureJS(ips);
    if (certPaths) return certPaths;
  } catch (err) {
    console.error('[HTTPS] Certificate generation failed:', err.message);
    return null;
  }
}

/**
 * Ensure valid cert/key pair exists. Generate if missing or expired.
 * Returns { key, cert } paths or null if generation failed.
 */
function ensureCerts() {
  if (certsExistAndValid()) {
    console.log('[HTTPS] Using existing certificate');
    return { key: KEY_FILE, cert: CERT_FILE };
  }
  return generateSelfSignedCert();
}

/**
 * Load cert/key as buffers for https.createServer()
 * Also includes the CA cert for use in HTTPS server options.
 */
function loadCertBuffers() {
  const paths = ensureCerts();
  if (!paths) return null;
  try {
    const result = {
      key: fs.readFileSync(paths.key),
      cert: fs.readFileSync(paths.cert),
    };
    // Include CA cert if available (for full chain)
    if (fs.existsSync(CA_CERT_FILE)) {
      result.ca = fs.readFileSync(CA_CERT_FILE);
    }
    return result;
  } catch (err) {
    console.error('[HTTPS] Failed to read certificate files:', err.message);
    return null;
  }
}

/**
 * Get the CA certificate PEM string for distribution to clients (Agent/Admin apps).
 * Returns null if CA cert doesn't exist.
 */
function getCACertPem() {
  try {
    if (fs.existsSync(CA_CERT_FILE)) {
      return fs.readFileSync(CA_CERT_FILE, 'utf8');
    }
  } catch (_) {}
  return null;
}

module.exports = {
  ensureCerts,
  loadCertBuffers,
  getCACertPem,
  getAllLanIps,
  CERT_DIR,
  CA_KEY_FILE,
  CA_CERT_FILE,
  KEY_FILE,
  CERT_FILE,
};
