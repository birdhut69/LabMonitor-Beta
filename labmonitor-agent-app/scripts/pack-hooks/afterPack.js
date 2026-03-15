const fs = require('fs');
const path = require('path');

function copyRecursiveSync(src, dest) {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursiveSync(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.copyFileSync(src, dest);
    try { fs.chmodSync(dest, stat.mode); } catch (e) {}
  }
}

module.exports = async function(context) {
  // context.appOutDir is the directory where the unpacked app is stored
  const appOutDir = context.appOutDir;
  const projectDir = path.resolve(__dirname, '..', '..');

  console.log('afterPack: appOutDir=', appOutDir);

  // copy installer-scripts (we included scripts in extraResources but ensure they are present in final unpacked dir)
  const installerSrc = path.join(projectDir, 'scripts');
  const destInstaller = path.join(appOutDir, 'installer-scripts');
  copyRecursiveSync(installerSrc, destInstaller);

  // copy launchd/systemd templates if present
  const launchdSrc = path.join(projectDir, 'build', 'launchd');
  const destLaunchd = path.join(appOutDir, 'launchd');
  copyRecursiveSync(launchdSrc, destLaunchd);

  const systemdSrc = path.join(projectDir, 'build', 'systemd');
  const destSystemd = path.join(appOutDir, 'systemd');
  copyRecursiveSync(systemdSrc, destSystemd);

  // ensure scripts are executable on unix platforms
  try {
    const postmac = path.join(destInstaller, 'installer-macos-postinstall.sh');
    if (fs.existsSync(postmac)) fs.chmodSync(postmac, 0o755);
    const postlinux = path.join(destInstaller, 'installer-linux-postinstall.sh');
    if (fs.existsSync(postlinux)) fs.chmodSync(postlinux, 0o755);
  } catch (e) {
    // ignore
  }

  console.log('afterPack: installer scripts and templates copied into packaged app');

  // Compute ASAR SHA256 hash for tamper detection (Fix 3)
  const crypto = require('crypto');
  const asarPath = path.join(appOutDir, 'resources', 'app.asar');
  if (fs.existsSync(asarPath)) {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(asarPath)).digest('hex');
    const hashDest = path.join(appOutDir, 'resources', 'asar.sha256');
    fs.writeFileSync(hashDest, hash);
    console.log('afterPack: ASAR SHA256 written to', hashDest, '→', hash.substring(0, 16) + '...');
  } else {
    console.warn('afterPack: app.asar not found at', asarPath, '— skipping hash computation');
  }
};
