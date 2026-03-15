/**
 * electron-builder afterPack hook
 *
 * When cross-compiling from macOS/Linux → Windows, the mediasoup-worker binary
 * compiled at `npm install` time is for the host platform (e.g. Mach-O arm64).
 * This hook downloads the correct prebuilt mediasoup-worker for the target
 * platform and replaces the wrong binary in the packaged app.
 */
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { execSync } = require('child_process');

// mediasoup version must match what's installed in backend/sfu/node_modules
function getMediasoupVersion(backendDir) {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(backendDir, 'sfu', 'node_modules', 'mediasoup', 'package.json'), 'utf8')
    );
    return pkg.version;
  } catch {
    return null;
  }
}

function download(url) {
  return new Promise((resolve, reject) => {
    const proto = url.startsWith('https') ? https : http;
    proto.get(url, { headers: { 'User-Agent': 'electron-builder-afterPack' } }, (res) => {
      // Follow redirects (GitHub releases redirect to S3)
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return download(res.headers.location).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

/**
 * Recursively copy a directory, skipping patterns in `skip`.
 */
function copyDirSync(src, dest, skip = []) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (skip.some(s => entry.name === s || entry.name.match(s))) continue;
    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath, []);
    } else if (entry.isSymbolicLink()) {
      // Resolve symlink and copy the real file/dir
      const realPath = fs.realpathSync(srcPath);
      if (fs.statSync(realPath).isDirectory()) {
        copyDirSync(realPath, destPath, []);
      } else {
        fs.copyFileSync(realPath, destPath);
      }
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

module.exports = async function afterPack(context) {
  const { electronPlatformName, appOutDir } = context;

  // ── Fix: ensure backend/node_modules are copied ──
  // electron-builder's extraResources sometimes strips top-level node_modules.
  const resourcesDir = path.join(appOutDir, 'resources');
  const backendDest = path.join(resourcesDir, 'backend', 'node_modules');
  const backendSrc = path.resolve(__dirname, '..', '..', 'backend', 'node_modules');

  if (!fs.existsSync(backendDest) && fs.existsSync(backendSrc)) {
    console.log(`[afterPack] Copying backend/node_modules (${(getDirSize(backendSrc) / 1024 / 1024).toFixed(0)} MB) …`);
    const skipPatterns = ['.cache', '.package-lock.json'];
    copyDirSync(backendSrc, backendDest, skipPatterns);
    // Prune test/doc/map files to save space
    pruneNodeModules(backendDest);
    const finalSize = getDirSize(backendDest);
    console.log(`[afterPack] ✅ backend/node_modules copied (${(finalSize / 1024 / 1024).toFixed(0)} MB after pruning)`);
  } else if (fs.existsSync(backendDest)) {
    console.log('[afterPack] backend/node_modules already present — skipping copy');
  } else {
    console.warn('[afterPack] ⚠️ Source backend/node_modules not found at:', backendSrc);
  }

  // Only act when the TARGET is Windows but the HOST is not Windows
  // (i.e. cross-compiling from macOS/Linux → Windows)
  const hostPlatform = process.platform;
  if (electronPlatformName !== 'win32') {
    console.log(`[afterPack] Target is ${electronPlatformName}, skipping mediasoup-worker fix`);
    return;
  }

  // Paths inside the packaged app
  const workerDir = path.join(resourcesDir, 'backend', 'sfu', 'node_modules', 'mediasoup', 'worker', 'out', 'Release');

  if (!fs.existsSync(workerDir)) {
    console.log('[afterPack] mediasoup worker dir not found in packaged app — skipping');
    return;
  }

  const existingBin = path.join(workerDir, 'mediasoup-worker');
  const existingExe = path.join(workerDir, 'mediasoup-worker.exe');

  // Check if the existing binary is actually a Windows PE
  if (fs.existsSync(existingExe)) {
    try {
      const header = Buffer.alloc(2);
      const fd = fs.openSync(existingExe, 'r');
      fs.readSync(fd, header, 0, 2, 0);
      fs.closeSync(fd);
      if (header[0] === 0x4D && header[1] === 0x5A) {
        console.log('[afterPack] mediasoup-worker.exe is already a valid PE binary — skipping download');
        return;
      }
    } catch {}
  }

  // If a non-.exe binary exists (macOS/Linux), it's the wrong platform
  if (fs.existsSync(existingBin)) {
    console.log('[afterPack] Found non-Windows mediasoup-worker binary — will replace with Windows prebuilt');
  }

  // Get mediasoup version from the source backend dir
  const backendDir = path.resolve(__dirname, '..', '..', 'backend');
  const version = getMediasoupVersion(backendDir);
  if (!version) {
    console.warn('[afterPack] Could not determine mediasoup version — skipping worker binary fix');
    return;
  }

  // Download the prebuilt Windows x64 binary from mediasoup GitHub releases
  const tarName = `mediasoup-worker-${version}-win32-x64.tgz`;
  const tarUrl = `https://github.com/versatica/mediasoup/releases/download/${version}/${tarName}`;
  console.log(`[afterPack] Downloading mediasoup-worker prebuilt for Windows x64: ${tarUrl}`);

  try {
    const tarData = await download(tarUrl);
    // Write tar to a temp file and extract
    const tmpTar = path.join(workerDir, '__mediasoup-worker-win.tgz');
    fs.writeFileSync(tmpTar, tarData);

    // Extract using tar (available on macOS/Linux)
    execSync(`tar -xzf "${tmpTar}" -C "${workerDir}"`, { stdio: 'pipe' });
    fs.unlinkSync(tmpTar);

    // Remove the macOS/Linux binary if it exists
    if (fs.existsSync(existingBin) && !existingBin.endsWith('.exe')) {
      try { fs.unlinkSync(existingBin); } catch {}
    }

    // Verify the .exe exists
    if (fs.existsSync(existingExe)) {
      console.log(`[afterPack] ✅ mediasoup-worker.exe installed successfully (${(fs.statSync(existingExe).size / 1024 / 1024).toFixed(1)} MB)`);
    } else {
      // The tar might extract the binary without .exe extension — rename it
      if (fs.existsSync(existingBin)) {
        fs.renameSync(existingBin, existingExe);
        console.log('[afterPack] ✅ mediasoup-worker renamed to .exe');
      } else {
        console.warn('[afterPack] ⚠️ mediasoup-worker.exe not found after extraction — SFU will run in degraded mode');
      }
    }
  } catch (err) {
    console.warn(`[afterPack] ⚠️ Failed to download/install Windows mediasoup-worker: ${err.message}`);
    console.warn('[afterPack] SFU will start in degraded mode (no broadcast capability)');
  }
};

/** Get total size of a directory recursively */
function getDirSize(dir) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) total += getDirSize(p);
      else total += fs.statSync(p).size;
    }
  } catch { /* ignore */ }
  return total;
}

/** Remove test/doc/map/ts files from node_modules to save space */
function pruneNodeModules(nmDir) {
  const prunePatterns = [
    /^test$/i, /^tests$/i, /^__tests__$/i,
    /^benchmark$/i, /^benchmarks$/i,
    /^example$/i, /^examples$/i,
    /^docs$/i, /^doc$/i,
    /^\.github$/i, /^coverage$/i, /^\.nyc_output$/i,
  ];
  const pruneFileExts = ['.md', '.ts', '.map', '.d.ts', '.tgz'];
  const pruneFileNames = [
    'CHANGELOG', 'CHANGES', 'HISTORY', 'LICENSE', 'LICENCE', 'NOTICE',
    'AUTHORS', 'CONTRIBUTORS', '.npmignore', '.eslintrc', '.eslintrc.js',
    '.eslintrc.json', '.travis.yml', '.editorconfig', 'tsconfig.json',
    'tslint.json', 'Makefile', '.gitattributes',
  ];

  function walk(dir) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (prunePatterns.some(p => p.test(entry.name))) {
          fs.rmSync(full, { recursive: true, force: true });
        } else {
          walk(full);
        }
      } else {
        const ext = path.extname(entry.name).toLowerCase();
        const base = path.basename(entry.name);
        if (pruneFileExts.includes(ext) || pruneFileNames.some(n => base.startsWith(n))) {
          try { fs.unlinkSync(full); } catch { /* ignore */ }
        }
      }
    }
  }
  walk(nmDir);
}
