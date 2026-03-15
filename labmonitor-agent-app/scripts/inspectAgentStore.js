#!/usr/bin/env node
const Store = require('electron-store');
const fs = require('fs');
const path = require('path');
const os = require('os');

function readStoreAt(dir) {
  try {
    const store = new Store({ cwd: dir });
    const ap = store.get('adminPassword');
    const ah = store.get('adminPasswordHash');
    console.log(`Store at: ${store.path}`);
    console.log(`  adminPassword: ${ap ? '[SET]' : '[NOT SET]'}`);
    if (ap) console.log(`    value: ${ap}`);
    console.log(`  adminPasswordHash: ${ah ? '[SET]' : '[NOT SET]'}`);
    if (ah) console.log(`    value: ${ah}`);
    console.log('');
    return true;
  } catch (e) {
    console.warn('Failed to read store at', dir, e && e.message ? e.message : e);
    return false;
  }
}

(async function main(){
  console.log('Inspecting electron-store for admin password entries...');
  // default store (cwd)
  try {
    const defaultStore = new Store();
    console.log('Default store (script cwd):', defaultStore.path);
    console.log('  adminPassword:', defaultStore.get('adminPassword') ? '[SET]' : '[NOT SET]');
    console.log('  adminPasswordHash:', defaultStore.get('adminPasswordHash') ? '[SET]' : '[NOT SET]');
    console.log('');
  } catch (e) {}

  const homedir = os.homedir();
  const appName = 'LabMonitor Agent';
  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push(path.join(homedir, 'Library', 'Application Support', appName));
  } else if (process.platform === 'win32') {
    const appdata = process.env.APPDATA || path.join(homedir, 'AppData', 'Roaming');
    candidates.push(path.join(appdata, appName));
  } else {
    candidates.push(path.join(homedir, '.config', appName));
    candidates.push(path.join(homedir, '.config', 'labmonitor-agent'));
  }

  for (const dir of candidates) {
    try {
      if (!fs.existsSync(dir)) continue;
      readStoreAt(dir);
    } catch (e) { }
  }

  console.log('Done. If no store entries found, run scripts/setAgentAdminPassword.js to write them.');
})();
