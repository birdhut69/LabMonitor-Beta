#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const filePath = path.join(__dirname, 'main.js');
let src = fs.readFileSync(filePath, 'utf8');
let changed = false;

// 1. Add LAN-STICKY BINDING after socketService.setUrl() and before forceReconnect()
const search1 = `      global.socketService.setUrl(currentWsUrl);
      // Only force reconnect if the socket is not already connected
      if (!global.socketService.connected) {
        logToFile('Triggering SocketService reconnect after successful registration');
        global.socketService.forceReconnect();
      }`;

const replace1 = `      global.socketService.setUrl(currentWsUrl);

      // LAN-STICKY BINDING: Discover which local IP actually routes to the backend
      // and lock all future HTTP + WebSocket connections to that IP. This prevents
      // students from bypassing monitoring by connecting a personal hotspot/WiFi.
      if (CONFIG.forceLanOnly) {
        try {
          const bUrl = new URL(backendUrl);
          const bHost = bUrl.hostname;
          const bPort = parseInt(bUrl.port) || (bUrl.protocol === 'https:' ? 443 : 80);
          const localIp = await _networking.discoverLocalAddress(bHost, bPort);
          if (localIp) {
            _networking.setPreferredLanIp(localIp);
            global.socketService.setLocalAddress(localIp);
            logToFile('[LAN] Sticky LAN binding active: all connections locked to ' + localIp);
          } else {
            logToFile('[LAN] Could not discover local address for backend — LAN binding skipped');
          }
        } catch (lanErr) {
          logToFile('[LAN] LAN discovery failed: ' + String(lanErr));
        }
      }

      // Only force reconnect if the socket is not already connected
      if (!global.socketService.connected) {
        logToFile('Triggering SocketService reconnect after successful registration');
        global.socketService.forceReconnect();
      }`;

if (src.includes(search1)) {
  src = src.replace(search1, replace1);
  changed = true;
  console.log('[1] LAN-STICKY wiring after setUrl: APPLIED');
} else if (src.includes('LAN-STICKY BINDING')) {
  console.log('[1] LAN-STICKY wiring: already applied');
} else {
  console.log('[1] LAN-STICKY wiring: search text not found');
  // Try to find the line to debug
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('socketService.setUrl(currentWsUrl)')) {
      console.log('  Found setUrl at line', i + 1, ':', lines[i].trim());
      console.log('  Next lines:', lines[i+1].trim(), '|', lines[i+2].trim());
    }
  }
}

// 2. Add LAN cleanup on network errors in the catch block
const search2 = `    logToFile(\`❌ Failed to connect to backend: \${error.message}\`);
    if (error.code) logToFile(\`Error code: \${error.code}\`);`;

const replace2 = `    logToFile(\`❌ Failed to connect to backend: \${error.message}\`);
    if (error.code) logToFile(\`Error code: \${error.code}\`);

    // Clear sticky LAN binding on network errors so retry doesn't bind to a dead interface
    if (error.code === 'EHOSTUNREACH' || error.code === 'ENETUNREACH' || error.code === 'EADDRNOTAVAIL') {
      _networking.setPreferredLanIp(null);
      if (global.socketService) global.socketService.setLocalAddress(null);
      logToFile('[LAN] Cleared sticky LAN binding due to network error: ' + error.code);
    }`;

if (src.includes(search2) && !src.includes('Cleared sticky LAN binding')) {
  src = src.replace(search2, replace2);
  changed = true;
  console.log('[2] LAN error cleanup: APPLIED');
} else if (src.includes('Cleared sticky LAN binding')) {
  console.log('[2] LAN error cleanup: already applied');
} else {
  console.log('[2] LAN error cleanup: search text not found');
}

if (changed) {
  // Write to temp then mv to avoid EPERM on overwrite
  const tmpPath = filePath + '.patched';
  fs.writeFileSync(tmpPath, src);
  // Atomic replace via rename
  fs.unlinkSync(filePath);
  fs.renameSync(tmpPath, filePath);
  console.log('\nPatched main.js successfully');
} else {
  console.log('\nNo changes needed');
}

// Verify
const verify = fs.readFileSync(filePath, 'utf8');
console.log('  LAN-STICKY wiring:', verify.includes('LAN-STICKY BINDING'));
console.log('  discoverLocalAddress:', verify.includes('_networking.discoverLocalAddress'));
console.log('  setLocalAddress:', verify.includes('socketService.setLocalAddress'));
console.log('  error cleanup:', verify.includes('Cleared sticky LAN binding'));
