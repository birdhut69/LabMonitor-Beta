#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

function usage() {
  console.log('Usage: node write_asar_hash.js [path/to/app.asar]');
  process.exit(2);
}

const asarArg = process.argv[2];
let asarPath = asarArg;

try {
  if (!asarPath) {
    // Try to locate app.asar relative to this script
    const probable = path.join(__dirname, '..', 'resources', 'app.asar');
    if (fs.existsSync(probable)) asarPath = probable;
  }

  if (!asarPath || !fs.existsSync(asarPath)) {
    console.error('app.asar not found. Provide path to app.asar as first argument.');
    usage();
  }

  const buf = fs.readFileSync(asarPath);
  const hash = crypto.createHash('sha256').update(buf).digest('hex');

  if (process.platform === 'win32') {
    const progData = process.env.ProgramData || 'C:\\ProgramData';
    const outDir = path.join(progData, 'LabMonitor');
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, 'asar.sha256');
    fs.writeFileSync(outFile, hash + '\n', { mode: 0o600 });

    // Set ACLs: Administrators & SYSTEM full control, Users read-only (best-effort)
    try {
      execSync(`icacls "${outFile}" /inheritance:r /grant:r Administrators:F /grant:r SYSTEM:F /grant:r "Users":R /c`);
    } catch (e) {
      console.warn('Warning: failed to set NTFS ACLs with icacls:', e.message);
    }

    console.log('WROTE', outFile);
  } else {
    // Unix-like
    const outDir = '/etc/labmonitor';
    try {
      if (!fs.existsSync(outDir)) execSync(`mkdir -p ${outDir}`);
      const outFile = path.join(outDir, 'asar.sha256');
      fs.writeFileSync(outFile, hash + '\n', { mode: 0o600 });
      try { execSync(`chown root:root ${outFile}`); } catch(e) {}
      console.log('WROTE', outFile);
    } catch (e) {
      // If writing to system path fails (no permission), optionally write to local build dir
      const localOut = process.env.LOCAL_ASAR_OUT === 'true' || process.argv.includes('--local');
      if (localOut) {
        try {
          const localDir = path.join(__dirname, '..');
          const localFile = path.join(localDir, 'asar.sha256');
          fs.writeFileSync(localFile, hash + '\n', { mode: 0o600 });
          console.log('WROTE (local)', localFile);
          console.log('ASAR SHA256:', hash);
          process.exit(0);
        } catch (le) {
          console.error('Failed to write local ASAR hash:', le.message);
        }
      }
      console.error('Failed to write ASAR hash to', outDir, e.message);
      process.exit(1);
    }
  }

  console.log('ASAR SHA256:', hash);
  process.exit(0);
} catch (e) {
  console.error('Error computing ASAR hash:', e && e.message ? e.message : String(e));
  process.exit(1);
}
