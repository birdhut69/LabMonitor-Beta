#!/usr/bin/env node
/*
  crossnode-demo.js

  Demonstrates cross-node command delivery using Redis pub/sub.
  - Registers a device on backend B (port 4001)
  - Opens a WebSocket as that device to backend A (port 4000)
  - Creates a command on backend B; the WS client on backend A should receive it via Redis

  Usage:
    node dev/crossnode-demo.js

  Assumes docker compose from backend/dev/docker-compose.redis.yml is running.
*/

let fetchFn;
try {
  // prefer global fetch (Node 18+), fallback to node-fetch if available
  fetchFn = global.fetch || require('node-fetch');
} catch (e) {
  fetchFn = global.fetch;
}
const WebSocket = require('ws');

const BACKEND_A = process.env.BACKEND_A || 'http://localhost:4000';
const BACKEND_B = process.env.BACKEND_B || 'http://localhost:4001';

async function registerDevice() {
  const res = await fetchFn(`${BACKEND_B}/api/devices/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: `demo-${Date.now()}`, name: `demo-device-${Date.now()}` })
  });
  if (!res.ok) throw new Error(`Failed to register device: ${res.statusText}`);
  return res.json();
}

async function createCommand(deviceId) {
  const res = await fetchFn(`${BACKEND_B}/api/devices/${deviceId}/command`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command: 'demo_command', params: { message: 'hello from backend B' } })
  });
  if (!res.ok) throw new Error(`Failed to create command: ${res.statusText}`);
  return res.json();
}

async function main() {
  console.log('Registering device on backend B...');
  const reg = await registerDevice();
  const deviceId = reg.deviceId || (reg.device && reg.device._id) || (reg.deviceId || reg.device && reg.device._id);
  const token = reg.deviceToken || (reg.deviceToken);
  if (!deviceId) {
    console.error('Could not determine deviceId from registration response:', reg);
    process.exit(1);
  }
  console.log('Registered device', deviceId);

  const wsUrl = `${BACKEND_A.replace('http', 'ws')}/ws?deviceId=${deviceId}`;
  console.log('Connecting WebSocket to backend A at', wsUrl);

  const ws = new WebSocket(wsUrl);

  ws.on('open', () => {
    console.log('WebSocket open — waiting for messages...');
  });

  ws.on('message', (msg) => {
    try {
      const data = JSON.parse(msg.toString());
      console.log('WS message:', data);
      if (data.type === 'screenshot') return; // ignore screenshot broadcasts
      if (data.type === 'command' || data.command) {
        console.log('Received command via WebSocket:', data);
        process.exit(0);
      }
    } catch (e) {
      console.log('Non-JSON WS message:', msg.toString());
    }
  });

  ws.on('error', (err) => {
    console.error('WebSocket error', err);
  });

  // Wait a moment for WS to settle, then create a command on backend B
  setTimeout(async () => {
    console.log('Creating command on backend B...');
    try {
      const res = await createCommand(deviceId);
      console.log('Command created:', res.command ? res.command._id || res.command.id : res);
    } catch (e) {
      console.error('Failed to create command:', e);
      process.exit(1);
    }
  }, 1000);
}

main().catch(err => { console.error(err); process.exit(1); });
