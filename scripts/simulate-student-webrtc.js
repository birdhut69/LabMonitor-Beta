#!/usr/bin/env node
// Simple WebSocket client to simulate a student connecting to /webrtc-signal
// Usage: node simulate-student-webrtc.js --roomId=ROOM --deviceId=DEVICE --host=localhost --port=4000

const args = require('minimist')(process.argv.slice(2));
const roomId = args.roomId || args.room || 'broadcast_test';
const deviceId = args.deviceId || args.device || 'simulated-student-001';
const host = args.host || 'localhost';
const port = args.port || 4000;

(async function main() {
  let WebSocketClient;
  if (typeof WebSocket !== 'undefined') {
    WebSocketClient = WebSocket;
  } else {
    try {
      WebSocketClient = require('ws');
    } catch (e) {
      console.error('Please install the "ws" package in this workspace (npm i ws) or run on Node 18+ with global WebSocket available.');
      process.exit(1);
    }
  }

  const url = `ws://${host}:${port}/webrtc-signal?roomId=${encodeURIComponent(roomId)}&type=student&deviceId=${encodeURIComponent(deviceId)}`;
  console.log('Connecting to', url);

  const ws = new WebSocketClient(url);

  ws.on('open', () => {
    console.log('WebSocket open — upgrade succeeded');
    // Send a small hello so server may log/message
    try { ws.send(JSON.stringify({ type: 'hello', from: deviceId })); } catch (e) {}
  });

  ws.on('message', (msg) => {
    try { msg = msg.toString(); } catch(e){}
    console.log('<< message:', msg);
    // Log parsed JSON if possible
    try { const j = JSON.parse(msg); console.log('<< parsed:', j); } catch (e) {}
  });

  ws.on('close', (code, reason) => {
    console.log('WebSocket closed', code, reason && reason.toString && reason.toString());
    process.exit(0);
  });

  ws.on('error', (err) => {
    console.error('WebSocket error:', err && err.message ? err.message : err);
    process.exit(1);
  });

  // keep alive
  setInterval(() => {
    if (ws.readyState === ws.OPEN) {
      try { ws.ping && ws.ping(); } catch (e) {}
    }
  }, 15000);
})();
