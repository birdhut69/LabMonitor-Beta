#!/usr/bin/env node
/**
 * Bundle mediasoup-client as a browser-compatible IIFE for the Electron renderer.
 *
 * The Electron broadcast window runs with sandbox:true and contextIsolation:true,
 * so regular Node.js require() does not work. This script uses esbuild to create
 * a self-contained browser bundle that exposes `window.mediasoupClient`.
 *
 * Run: node scripts/bundle-mediasoup-client.js
 * Output: renderer/mediasoup-client.bundle.js
 */
const { execSync } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
const entry = path.join(root, 'node_modules', 'mediasoup-client', 'lib', 'index.js');
const outfile = path.join(root, 'renderer', 'mediasoup-client.bundle.js');

const cmd = [
  'npx', 'esbuild', entry,
  '--bundle',
  '--format=iife',
  '--global-name=mediasoupClient',
  '--platform=browser',
  '--target=chrome120',
  `--outfile=${outfile}`,
  '--minify'
].join(' ');

console.log('Bundling mediasoup-client for browser...');
try {
  execSync(cmd, { cwd: root, stdio: 'inherit' });
  console.log(`✅ Bundle written to renderer/mediasoup-client.bundle.js`);
} catch (err) {
  console.error('❌ Failed to bundle mediasoup-client:', err.message);
  process.exit(1);
}
