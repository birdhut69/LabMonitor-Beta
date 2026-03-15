#!/usr/bin/env node
/**
 * Generate self-signed SSL certificates for Vite HTTPS dev server.
 * This allows screen sharing (getDisplayMedia) when accessing the dashboard
 * from LAN IP addresses (e.g., https://192.168.1.100:5173).
 *
 * Usage:
 *   node scripts/generate-certs.js
 *   # or via npm:
 *   npm run generate-certs
 *
 * Then start with HTTPS:
 *   VITE_HTTPS=true npm run dev
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const certDir = path.resolve(__dirname, '..', 'certs');
const keyPath = path.join(certDir, 'key.pem');
const certPath = path.join(certDir, 'cert.pem');

// Get all LAN IPs for SAN (Subject Alternative Names)
function getLanIPs() {
  const interfaces = os.networkInterfaces();
  const ips = new Set(['127.0.0.1', '::1']);
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (!iface.internal) {
        ips.add(iface.address);
      }
    }
  }
  return [...ips];
}

function main() {
  // Check if openssl is available
  try {
    execSync('openssl version', { stdio: 'pipe' });
  } catch {
    console.error('❌ openssl is not installed or not in PATH.');
    console.error('   macOS: brew install openssl');
    console.error('   Ubuntu: sudo apt install openssl');
    console.error('   Windows: install from https://slproweb.com/products/Win32OpenSSL.html');
    process.exit(1);
  }

  // Create certs directory
  if (!fs.existsSync(certDir)) {
    fs.mkdirSync(certDir, { recursive: true });
  }

  // Build SAN entries
  const ips = getLanIPs();
  const sanEntries = [
    'DNS:localhost',
    'DNS:*.localhost',
    ...ips.map((ip, i) => `IP:${ip}`)
  ].join(',');

  console.log('🔐 Generating self-signed SSL certificate...');
  console.log(`   SAN entries: ${sanEntries}`);

  // Generate cert valid for 365 days with all LAN IPs
  const cmd = [
    'openssl', 'req', '-x509', '-newkey', 'rsa:2048',
    '-keyout', keyPath,
    '-out', certPath,
    '-days', '365',
    '-nodes',
    '-subj', '"/CN=LabMonitor Dev/O=LabMonitor/C=US"',
    '-addext', `"subjectAltName=${sanEntries}"`
  ].join(' ');

  try {
    execSync(cmd, { stdio: 'pipe' });
    console.log('✅ Certificates generated:');
    console.log(`   Key:  ${keyPath}`);
    console.log(`   Cert: ${certPath}`);
    console.log('');
    console.log('To start with HTTPS:');
    console.log('   VITE_HTTPS=true npm run dev');
    console.log('');
    console.log('⚠️  Your browser will show a security warning for self-signed certs.');
    console.log('   Click "Advanced" → "Proceed" to accept.');
    console.log('   Or import cert.pem into your system trust store for a clean experience.');
  } catch (err) {
    console.error('❌ Failed to generate certificates:', err.message);
    process.exit(1);
  }
}

main();
