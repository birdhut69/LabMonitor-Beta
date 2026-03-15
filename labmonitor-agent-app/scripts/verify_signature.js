#!/usr/bin/env node
const { spawnSync } = require('child_process');
const os = require('os');
const path = require('path');

function verifyMac(exePath) {
  const res = spawnSync('codesign', ['-v', '--deep', exePath]);
  if (res.status === 0) return { ok: true };
  return { ok: false, stderr: (res.stderr || '').toString().trim() };
}

function verifyWindows(exePath) {
  try {
    const ps = spawnSync('powershell', ['-NoProfile', '-Command', `Get-AuthenticodeSignature -FilePath '${exePath}' | Select-Object -ExpandProperty Status`], { shell: true });
    const out = (ps.stdout || '').toString().trim();
    if (/Valid/i.test(out)) return { ok: true };
    return { ok: false, output: out, stderr: (ps.stderr||'').toString() };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function verifyLinux(exePath) {
  // No standard binary signing on Linux for arbitrary ELF; fallback to reporting presence only
  return { ok: null, message: 'Linux: no standard code-signature check available; verify package signature or ASAR hash instead' };
}

function main() {
  const exe = process.argv[2] || process.execPath;
  console.log('Verifying signature for:', exe);
  if (os.platform() === 'darwin') {
    const r = verifyMac(exe);
    if (r.ok) console.log('✅ codesign verification OK'); else console.error('❌ codesign verification failed', r.stderr || r.error || r.output);
    process.exit(r.ok ? 0 : 2);
  } else if (os.platform() === 'win32') {
    const r = verifyWindows(exe);
    if (r.ok) console.log('✅ Authenticode signature valid'); else console.error('❌ Authenticode invalid:', r.output || r.stderr || r.error);
    process.exit(r.ok ? 0 : 2);
  } else {
    const r = verifyLinux(exe);
    console.log(r.message);
    process.exit(0);
  }
}

main();
