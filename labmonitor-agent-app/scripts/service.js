#!/usr/bin/env node
const path = require('path');
const os = require('os');
const cmd = process.argv[2] || 'install';

const APP_ROOT = path.resolve(__dirname, '..');
const WATCHDOG_SCRIPT = path.join(APP_ROOT, 'agent-watchdog.js');

function winInstall() {
  const { Service } = require('node-windows');
  const svc = new Service({
    name: 'LabMonitor Agent Watchdog',
    description: 'Watches LabMonitor agent and restarts it on crash or freeze',
    script: WATCHDOG_SCRIPT,
    wait: 2,
    grow: .5,
    // ensure auto start
    startMode: 'auto'
  });

  svc.on('install', () => {
    console.log('Service installed. Starting...');
    svc.start();
  });
  svc.on('alreadyinstalled', () => console.log('Service already installed'));
  svc.on('invalidinstallation', () => console.warn('Invalid installation'));
  svc.on('error', (e) => console.error('Service error', e));

  if (cmd === 'install') svc.install();
  else svc.uninstall();
}

function macInstall() {
  const { Service } = require('node-mac');
  const svc = new Service({
    name: 'LabMonitor Agent Watchdog',
    description: 'Watches LabMonitor agent and restarts it on crash or freeze',
    script: WATCHDOG_SCRIPT,
    // set to run at load
    env: [{ name: 'NODE_ENV', value: process.env.NODE_ENV || 'production' }]
  });

  svc.on('install', () => { console.log('Service (launchd) installed'); svc.start(); });
  svc.on('uninstall', () => console.log('Service (launchd) uninstalled'));
  if (cmd === 'install') svc.install(); else svc.uninstall();
}

function linuxInstall() {
  // node-linux provides systemd/init script support
  const Service = require('node-linux').Service;
  const svc = new Service({
    name: 'labmonitor-watchdog',
    description: 'LabMonitor agent watchdog service',
    script: WATCHDOG_SCRIPT
  });

  svc.on('install', () => { console.log('Service installed (systemd/sysv)'); svc.start(); });
  svc.on('uninstall', () => console.log('Service uninstalled'));
  if (cmd === 'install') svc.install(); else svc.uninstall();
}

try {
  console.log(`Service script invoked: ${cmd} on ${os.platform()}`);
  if (os.platform() === 'win32') return winInstall();
  if (os.platform() === 'darwin') return macInstall();
  return linuxInstall();
} catch (e) {
  console.error('Service install/uninstall failed:', e && e.message ? e.message : e);
  process.exit(1);
}
