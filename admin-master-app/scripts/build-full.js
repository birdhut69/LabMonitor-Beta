#!/usr/bin/env node
/**
 * LabMonitor Admin Master — Full-Pack Build Script
 *
 * Produces a completely self-contained Windows installer/portable exe.
 * The target machine needs NOTHING pre-installed — Node.js, MongoDB, and
 * all dependencies are bundled inside.
 *
 * Pipeline:
 *   0. Download portable deps (node.exe + mongod.exe for Windows)
 *   1. Install backend production dependencies (npm ci --omit=dev)
 *   2. Install frontend dependencies (npm ci)
 *   3. Build frontend (vite build)
 *   4. Copy frontend dist → admin-master-app/frontend-dist/
 *   5. Install admin-master-app dependencies (npm ci)
 *   6. Run electron-builder to produce NSIS installer or portable exe
 *
 * Usage:
 *   node scripts/build-full.js              # NSIS installer
 *   node scripts/build-full.js --portable   # Portable exe
 *   node scripts/build-full.js --dir        # Unpacked directory (for testing)
 *
 * Environment:
 *   SKIP_FRONTEND_BUILD=1   — skip frontend build if dist/ already exists
 *   SKIP_BACKEND_DEPS=1     — skip backend npm install if node_modules/ exists
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------
const ROOT = path.resolve(__dirname, '..');           // admin-master-app/
const MONOREPO = path.resolve(ROOT, '..');            // workspace root
const BACKEND = path.join(MONOREPO, 'backend');
const FRONTEND = path.join(MONOREPO, 'frontend');
const FRONTEND_DIST_SRC = path.join(FRONTEND, 'dist');
const FRONTEND_DIST_DST = path.join(ROOT, 'frontend-dist');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';
const npx = isWin ? 'npx.cmd' : 'npx';
const args = process.argv.slice(2);
const isPortable = args.includes('--portable');
const isDirOnly = args.includes('--dir');

function log(msg) {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`[${ts}] ${msg}`);
}

function run(cmd, cwd, label, envOverrides = {}) {
  log(`▸ ${label || cmd}`);
  try {
    execSync(cmd, {
      cwd,
      stdio: 'inherit',
      env: { ...process.env, ...envOverrides },
      shell: true,
    });
  } catch (err) {
    console.error(`\n❌ FAILED: ${label || cmd}`);
    console.error(err.message);
    process.exit(1);
  }
}

function dirExists(p) {
  return fs.existsSync(p) && fs.statSync(p).isDirectory();
}

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------
log('=== LabMonitor Full-Pack Build ===');
log(`Platform: ${process.platform} (${process.arch})`);
log(`Mode: ${isPortable ? 'portable' : isDirOnly ? 'dir (unpacked)' : 'NSIS installer'}`);
log('');

// Step 0: Ensure icon exists (prefer logo.ico from project root)
const iconPath = path.join(ROOT, 'build', 'icon.ico');
const logoPath = path.join(ROOT, 'logo.ico');
if (!fs.existsSync(iconPath)) {
  if (fs.existsSync(logoPath)) {
    log('── Step 0a: Copying logo.ico → build/icon.ico ──');
    fs.mkdirSync(path.join(ROOT, 'build'), { recursive: true });
    fs.copyFileSync(logoPath, iconPath);
    log('Custom logo copied.');
  } else {
    log('── Step 0a: Generating app icon ──');
    run(`node ${path.join(ROOT, 'scripts', 'generate-icon.js')}`, ROOT, 'generate-icon.js');
  }
  log('');
}

// Step 0b: Download portable dependencies (node.exe + mongod.exe)
log('── Step 0b: Portable dependencies (node.exe + mongod.exe) ──');
const portableDir = path.join(ROOT, 'portable');
const hasNode = fs.existsSync(path.join(portableDir, 'node.exe'));
const hasMongo = fs.existsSync(path.join(portableDir, 'mongod.exe'));
if (process.env.SKIP_PORTABLE_DEPS === '1') {
  log('Skipping (SKIP_PORTABLE_DEPS=1)');
} else if (hasNode && hasMongo) {
  log('Portable deps already present — skipping (use --force-portable or delete portable/ to re-download)');
} else {
  const downloadScript = path.join(ROOT, 'scripts', 'download-portable-deps.js');
  if (fs.existsSync(downloadScript)) {
    const forceFlag = args.includes('--force-portable') ? ' --force' : '';
    run(`node "${downloadScript}"${forceFlag}`, ROOT, 'download-portable-deps.js');
  } else {
    log('⚠  download-portable-deps.js not found — portable deps will not be bundled');
    log('   The app will need Node.js and MongoDB installed on the target machine');
  }
}
log('');

// Step 1: Backend production dependencies
log('── Step 1/6: Backend dependencies ──');
if (process.env.SKIP_BACKEND_DEPS === '1' && dirExists(path.join(BACKEND, 'node_modules'))) {
  log('Skipping (SKIP_BACKEND_DEPS=1 and node_modules exists)');
} else {
  if (!dirExists(BACKEND)) {
    console.error('❌ Backend directory not found:', BACKEND);
    process.exit(1);
  }
  // Use npm ci for reproducible builds, fall back to npm install
  const lockFile = path.join(BACKEND, 'package-lock.json');
  if (fs.existsSync(lockFile)) {
    run(`${npm} ci --omit=dev`, BACKEND, 'npm ci --omit=dev (backend)', { NODE_ENV: 'production' });
  } else {
    run(`${npm} install --omit=dev`, BACKEND, 'npm install --omit=dev (backend)', { NODE_ENV: 'production' });
  }
}
log('');

// Step 1b: SFU dependencies (separate package.json in backend/sfu/)
const SFU_DIR = path.join(BACKEND, 'sfu');
if (dirExists(SFU_DIR) && fs.existsSync(path.join(SFU_DIR, 'package.json'))) {
  log('── Step 1b: SFU dependencies ──');
  if (process.env.SKIP_BACKEND_DEPS === '1' && dirExists(path.join(SFU_DIR, 'node_modules'))) {
    log('Skipping (SKIP_BACKEND_DEPS=1 and sfu/node_modules exists)');
  } else {
    const sfuLock = path.join(SFU_DIR, 'package-lock.json');
    if (fs.existsSync(sfuLock)) {
      run(`${npm} ci --omit=dev`, SFU_DIR, 'npm ci --omit=dev (sfu)', { NODE_ENV: 'production' });
    } else {
      run(`${npm} install --omit=dev`, SFU_DIR, 'npm install --omit=dev (sfu)', { NODE_ENV: 'production' });
    }
  }
  log('');
} else {
  log('⚠  SFU package.json not found — SFU dependencies will not be installed');
  log('');
}

// Step 2: Frontend dependencies
log('── Step 2/6: Frontend dependencies ──');
if (process.env.SKIP_FRONTEND_BUILD === '1' && dirExists(FRONTEND_DIST_SRC)) {
  log('Skipping (SKIP_FRONTEND_BUILD=1 and dist/ exists)');
} else {
  if (!dirExists(FRONTEND)) {
    console.error('❌ Frontend directory not found:', FRONTEND);
    process.exit(1);
  }
  const lockFile = path.join(FRONTEND, 'package-lock.json');
  if (fs.existsSync(lockFile)) {
    run(`${npm} ci`, FRONTEND, 'npm ci (frontend — includes devDependencies for vite)', { NODE_ENV: 'development' });
  } else {
    run(`${npm} install`, FRONTEND, 'npm install (frontend — includes devDependencies for vite)', { NODE_ENV: 'development' });
  }
}
log('');

// Step 3: Build frontend
log('── Step 3/6: Build frontend (vite) ──');
if (process.env.SKIP_FRONTEND_BUILD === '1' && dirExists(FRONTEND_DIST_SRC)) {
  log('Skipping (SKIP_FRONTEND_BUILD=1 and dist/ exists)');
} else {
  // Use local vite from node_modules to avoid npx version mismatch
  const localVite = path.join(FRONTEND, 'node_modules', '.bin', 'vite');
  if (fs.existsSync(localVite)) {
    run(`"${localVite}" build`, FRONTEND, 'vite build (frontend — local binary)', { NODE_ENV: 'production' });
  } else {
    run(`${npm} run build`, FRONTEND, 'npm run build (frontend)', { NODE_ENV: 'production' });
  }
}
log('');

// Step 4: Copy frontend dist
log('── Step 4/6: Copy frontend dist → admin-master-app/frontend-dist/ ──');
if (!dirExists(FRONTEND_DIST_SRC)) {
  console.error('❌ Frontend dist not found at:', FRONTEND_DIST_SRC);
  console.error('Run vite build first or check for build errors.');
  process.exit(1);
}
// Remove old copy
if (dirExists(FRONTEND_DIST_DST)) {
  fs.rmSync(FRONTEND_DIST_DST, { recursive: true, force: true });
}
fs.cpSync(FRONTEND_DIST_SRC, FRONTEND_DIST_DST, { recursive: true });
log(`Copied ${FRONTEND_DIST_SRC} → ${FRONTEND_DIST_DST}`);
log('');

// Step 5: Admin Master dependencies (electron + electron-builder)
log('── Step 5/6: Admin Master app dependencies ──');
const adminLock = path.join(ROOT, 'package-lock.json');
if (fs.existsSync(adminLock)) {
  run(`${npm} ci`, ROOT, 'npm ci (admin-master-app)');
} else {
  run(`${npm} install`, ROOT, 'npm install (admin-master-app)');
}
log('');

// Step 6: Build with electron-builder
log('── Step 6/6: Electron Builder ──');
let builderArgs = '--win';
if (isPortable) {
  builderArgs = '--win portable';
} else if (isDirOnly) {
  builderArgs = '--dir';
}
run(`${npx} electron-builder ${builderArgs}`, ROOT, `electron-builder ${builderArgs}`, { NODE_ENV: 'production' });
log('');

// Done
log('=== Build Complete ===');
const releaseDir = path.join(ROOT, 'release');
if (dirExists(releaseDir)) {
  const files = fs.readdirSync(releaseDir).filter(f => /\.(exe|msi|zip|AppImage|dmg)$/i.test(f));
  if (files.length > 0) {
    log('Output files:');
    files.forEach(f => {
      const stat = fs.statSync(path.join(releaseDir, f));
      const sizeMB = (stat.size / (1024 * 1024)).toFixed(1);
      log(`  📦 ${f} (${sizeMB} MB)`);
    });
  }
}
log('');
log('The installer bundles everything — Node.js, MongoDB, and all');
log('dependencies. The target Windows machine needs NOTHING pre-installed.');
