#!/usr/bin/env node
const Store = require('electron-store');
const crypto = require('crypto');
const path = require('path');
const os = require('os');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}$${derived}`;
}

function hashAdminPassword(password) {
  // Use random-salt scrypt (same format as security.js hashPassword)
  const salt = crypto.randomBytes(32);
  const derived = crypto.scryptSync(password, salt, 64);
  return salt.toString('hex') + '$' + derived.toString('hex');
}

function writeToStoreDir(dir, password) {
  try {
    const store = new Store({ cwd: dir });
    const hashed = hashPassword(password);
    const adminHash = hashAdminPassword(password);
    store.set('adminPassword', hashed);
    store.set('adminPasswordHash', adminHash);
    console.log(`✅ Wrote admin password to store at: ${store.path}`);
    return true;
  } catch (e) {
    console.error(`Failed to write store at ${dir}:`, e && e.message ? e.message : e);
    return false;
  }
}

async function run() {
  const arg = process.argv[2] || process.env.PASSWORD || 'LabMonitor@2026!';
  const password = String(arg);

  // 1) Write to default store (where this script runs)
  try {
    const defaultStore = new Store();
    defaultStore.set('adminPassword', hashPassword(password));
    defaultStore.set('adminPasswordHash', hashAdminPassword(password));
    console.log('✅ Wrote admin password to default store (script cwd) at:', defaultStore.path);
  } catch (e) {
    console.error('Failed to write default store:', e && e.message ? e.message : e);
  }

  // 2) Attempt to write to likely Electron userData locations (platform-specific)
  const homedir = os.homedir();
  const appName = 'LabMonitor Agent';
  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push(path.join(homedir, 'Library', 'Application Support', appName));
  } else if (process.platform === 'win32') {
    const appdata = process.env.APPDATA || path.join(homedir, 'AppData', 'Roaming');
    candidates.push(path.join(appdata, appName));
  } else {
    // linux
    candidates.push(path.join(homedir, '.config', appName));
    candidates.push(path.join(homedir, '.config', 'labmonitor-agent'));
  }

  let success = false;
  for (const dir of candidates) {
    try {
      // ensure directory exists
      const fs = require('fs');
      if (!fs.existsSync(dir)) {
        // try create so Store can write
        try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
      }
      const ok = writeToStoreDir(dir, password);
      success = success || ok;
    } catch (e) {
      console.error('Error handling candidate dir', dir, e && e.message ? e.message : e);
    }
  }

  if (!success) {
    console.warn('⚠️ Could not write to any platform userData store locations. The running agent may use a different store path.');
  }
}

run();
