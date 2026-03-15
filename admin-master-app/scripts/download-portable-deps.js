#!/usr/bin/env node
/**
 * download-portable-deps.js
 *
 * Downloads portable Windows binaries for Node.js and MongoDB so the
 * Electron app can ship as a fully self-contained installer.
 *
 * Usage:
 *   node scripts/download-portable-deps.js          # downloads both
 *   node scripts/download-portable-deps.js --node   # Node.js only
 *   node scripts/download-portable-deps.js --mongo  # MongoDB only
 *   node scripts/download-portable-deps.js --force  # re-download even if exists
 *
 * Binaries are placed in  admin-master-app/portable/
 * which electron-builder copies to resources/portable/ via extraResources.
 */

'use strict';

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const NODE_VERSION = 'v22.14.0';
const NODE_URL = `https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-win-x64.zip`;

const MONGO_VERSION = '8.0.4';
const MONGO_URL = `https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-${MONGO_VERSION}.zip`;

const PORTABLE_DIR = path.resolve(__dirname, '..', 'portable');
const TEMP_DIR = path.join(PORTABLE_DIR, '.tmp');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function download(url, dest) {
  console.log(`  ↓  Downloading ${path.basename(dest)}...`);
  console.log(`     ${url}`);
  execSync(`curl -L --retry 3 --progress-bar -o "${dest}" "${url}"`, { stdio: 'inherit' });
  const stat = fs.statSync(dest);
  console.log(`     Downloaded ${Math.round(stat.size / 1024 / 1024)} MB`);
}

function cleanup() {
  if (fs.existsSync(TEMP_DIR)) {
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Download Node.js
// ---------------------------------------------------------------------------
function downloadNode(force) {
  const target = path.join(PORTABLE_DIR, 'node.exe');
  if (!force && fs.existsSync(target)) {
    console.log('  ✓  node.exe already exists — skipping (use --force to re-download)');
    return;
  }

  ensureDir(TEMP_DIR);
  const zipFile = path.join(TEMP_DIR, 'node.zip');
  download(NODE_URL, zipFile);

  console.log('  ⚙  Extracting node.exe...');
  // Extract only node.exe from the zip
  const innerDir = `node-${NODE_VERSION}-win-x64`;
  try {
    execSync(`unzip -o -j "${zipFile}" "${innerDir}/node.exe" -d "${TEMP_DIR}"`, { stdio: 'pipe' });
  } catch {
    // Fallback: extract everything and find it
    execSync(`unzip -o "${zipFile}" -d "${TEMP_DIR}"`, { stdio: 'pipe' });
  }

  const extracted = path.join(TEMP_DIR, 'node.exe');
  const extractedFallback = path.join(TEMP_DIR, innerDir, 'node.exe');
  const src = fs.existsSync(extracted) ? extracted : extractedFallback;

  if (!fs.existsSync(src)) {
    throw new Error('Failed to extract node.exe from zip');
  }

  fs.copyFileSync(src, target);
  const size = Math.round(fs.statSync(target).size / 1024 / 1024);
  console.log(`  ✓  node.exe (${size} MB) → portable/node.exe`);
}

// ---------------------------------------------------------------------------
// Download MongoDB
// ---------------------------------------------------------------------------
function downloadMongo(force) {
  const target = path.join(PORTABLE_DIR, 'mongod.exe');
  if (!force && fs.existsSync(target)) {
    console.log('  ✓  mongod.exe already exists — skipping (use --force to re-download)');
    return;
  }

  ensureDir(TEMP_DIR);
  const zipFile = path.join(TEMP_DIR, 'mongodb.zip');
  download(MONGO_URL, zipFile);

  console.log('  ⚙  Extracting mongod.exe (this may take a moment)...');
  // Extract only bin/mongod.exe
  try {
    execSync(`unzip -o -j "${zipFile}" "*/bin/mongod.exe" -d "${TEMP_DIR}"`, { stdio: 'pipe' });
  } catch {
    // Fallback: extract everything
    execSync(`unzip -o "${zipFile}" -d "${TEMP_DIR}"`, { stdio: 'pipe' });
  }

  // Find mongod.exe
  const directExtract = path.join(TEMP_DIR, 'mongod.exe');
  let src = directExtract;
  if (!fs.existsSync(src)) {
    const found = execSync(`find "${TEMP_DIR}" -name "mongod.exe" -type f`, { encoding: 'utf-8' }).trim();
    if (found) {
      src = found.split('\n')[0].trim();
    }
  }

  if (!fs.existsSync(src)) {
    throw new Error('Failed to extract mongod.exe from zip');
  }

  fs.copyFileSync(src, target);
  const size = Math.round(fs.statSync(target).size / 1024 / 1024);
  console.log(`  ✓  mongod.exe (${size} MB) → portable/mongod.exe`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function main() {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const nodeOnly = args.includes('--node');
  const mongoOnly = args.includes('--mongo');
  const both = !nodeOnly && !mongoOnly;

  console.log('');
  console.log('╔══════════════════════════════════════════╗');
  console.log('║   LabMonitor — Download Portable Deps    ║');
  console.log('╚══════════════════════════════════════════╝');
  console.log('');

  ensureDir(PORTABLE_DIR);

  try {
    if (both || nodeOnly) {
      console.log(`[1/2] Node.js ${NODE_VERSION} (win-x64)`);
      downloadNode(force);
      console.log('');
    }

    if (both || mongoOnly) {
      console.log(`[2/2] MongoDB ${MONGO_VERSION} (win-x64)`);
      downloadMongo(force);
      console.log('');
    }
  } finally {
    cleanup();
  }

  // Show summary
  console.log('─────────────────────────────────────────────');
  const files = fs.readdirSync(PORTABLE_DIR).filter(f => !f.startsWith('.'));
  let totalMB = 0;
  for (const f of files) {
    const size = fs.statSync(path.join(PORTABLE_DIR, f)).size;
    totalMB += size;
    console.log(`  ${f.padEnd(20)} ${Math.round(size / 1024 / 1024)} MB`);
  }
  console.log(`  ${'TOTAL'.padEnd(20)} ${Math.round(totalMB / 1024 / 1024)} MB`);
  console.log('─────────────────────────────────────────────');
  console.log('');
  console.log('These will be bundled into the installer via extraResources.');
  console.log('Run `npm run build:full` or `npx electron-builder --win` to build.');
  console.log('');
}

main();
