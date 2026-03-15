#!/usr/bin/env node
// Simple agent simulator: HTTP register, SSE subscribe, optional socket.io connect
// Usage: node agent_simulator.js --count=50 --backend=http://127.0.0.1:5001 --start-port=20000

const axios = require('axios');
const EventSource = require('eventsource');
const { io } = require('socket.io-client');
const os = require('os');
const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');

const argv = yargs(hideBin(process.argv)).option('count', { type: 'number', default: 50 })
  .option('backend', { type: 'string', default: 'http://127.0.0.1:5001' })
  .option('startPort', { type: 'number', default: 20000 })
  .option('sse', { type: 'boolean', default: true })
  .option('ws', { type: 'boolean', default: false })
  .argv;

const COUNT = argv.count;
const BACKEND = argv.backend.replace(/\/$/, '');
const START_PORT = argv.startPort;
const USE_SSE = argv.sse;
const USE_WS = argv.ws;

console.log(`Starting simulation: count=${COUNT}, backend=${BACKEND}, sse=${USE_SSE}, ws=${USE_WS}`);

const agents = [];

function makeDevicePayload(i) {
  return {
    deviceId: `sim-${Date.now()}-${i}-${Math.floor(Math.random()*10000)}`,
    name: `sim-agent-${i}`,
    lab: 'load-test',
    type: 'computer',
    platform: process.platform,
    version: 'sim-0.1'
  };
}

async function startAgent(i) {
  const payload = makeDevicePayload(i);
  const client = axios.create({ baseURL: BACKEND, timeout: 10000 });
  try {
    const res = await client.post('/api/devices/register', payload);
    const deviceId = (res.data && res.data.deviceId) ? res.data.deviceId : payload.deviceId;
    console.log(`[${i}] registered -> deviceId=${deviceId}`);

    const obj = { i, deviceId, payload };

    if (USE_SSE) {
      const sseUrl = BACKEND + '/api/settings/stream';
      const es = new EventSource(sseUrl);
      es.onopen = () => { /*console.log(`[${i}] SSE open`);*/ };
      es.onerror = (e) => { /*console.error(`[${i}] SSE error`, e && e.message);*/ };
      es.addEventListener('settings-update', (e) => {
        // noop
      });
      obj.es = es;
    }

    if (USE_WS) {
      const socket = io(BACKEND, { transports: ['websocket'], reconnection: false });
      socket.on('connect', () => { /*console.log(`[${i}] ws connected`);*/ });
      socket.on('connect_error', (e) => { /*console.error(`[${i}] ws err`, e.message);*/ });
      obj.socket = socket;
    }

    agents.push(obj);
  } catch (err) {
    console.error(`[${i}] register failed:`, err && err.message ? err.message : err);
  }
}

async function run() {
  for (let i=0;i<COUNT;i++) {
    await startAgent(i);
    // stagger startups a bit
    await new Promise(r => setTimeout(r, 20));
  }
  console.log(`Launched ${agents.length}/${COUNT} agents.`);
  console.log('Press Ctrl-C to stop.');
}

run();
