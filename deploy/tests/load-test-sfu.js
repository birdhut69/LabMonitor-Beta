#!/usr/bin/env node
/*
 SFU control-plane load test

 This script simulates many socket.io clients connecting to the SFU signaling server and
 repeatedly requesting WebRTC transports (createWebRtcTransport) to stress mediasoup's
 control-plane (router/worker) code paths.

 Usage:
 1. cd deploy/tests
 2. npm install
 3. node load-test-sfu.js --url http://localhost:4002 --clients 150 --rooms 10 --rate 5 --duration 60

 Options:
 --url      SFU base URL (default: http://localhost:4002)
 --clients  Number of simulated clients (default: 150)
 --rooms    Number of logical rooms to spread clients across (default: 10)
 --rate     Actions per client per minute (how often to request a new transport) (default: 5)
 --duration Test duration in seconds (default: 60)
 */

const io = require('socket.io-client');
const yargs = require('yargs');

const argv = yargs
  .option('url', { type: 'string', default: 'http://localhost:4002' })
  .option('clients', { type: 'number', default: 150 })
  .option('rooms', { type: 'number', default: 10 })
  .option('rate', { type: 'number', default: 5 })
  .option('duration', { type: 'number', default: 60 })
  .help()
  .argv;

const SFU_URL = argv.url;
const NUM_CLIENTS = argv.clients;
const NUM_ROOMS = Math.max(1, argv.rooms);
const RATE_PER_MIN = Math.max(1, argv.rate);
const DURATION = Math.max(10, argv.duration);

console.log(`SFU load test: url=${SFU_URL} clients=${NUM_CLIENTS} rooms=${NUM_ROOMS} rate/min=${RATE_PER_MIN} duration=${DURATION}s`);

let connected = 0;
let totalCreateTransportSuccess = 0;
let totalCreateTransportFail = 0;

const clients = [];

function mkRoomId(i) {
  return `loadtest-room-${i % NUM_ROOMS}`;
}

async function runClient(i) {
  return new Promise((resolve) => {
    const socket = io(SFU_URL, { transports: ['websocket'], reconnection: false, timeout: 5000 });
    const stats = { createTransportSuccess: 0, createTransportFail: 0 };

    const roomId = mkRoomId(i);

    socket.on('connect', async () => {
      connected++;
      // attempt to create or join room (createRoom may error if already exists)
      socket.emit('createRoom', { roomId }, (res) => {
        // ignore errors for createRoom
      });

      // join room
      socket.emit('joinRoom', { roomId }, (res) => {
        // ignore join errors for load test
      });

      // schedule periodic createWebRtcTransport calls at RATE_PER_MIN
      const intervalMs = Math.round((60 * 1000) / RATE_PER_MIN);
      const timer = setInterval(() => {
        socket.emit('createWebRtcTransport', { roomId }, (resp) => {
          if (resp && resp.id) {
            stats.createTransportSuccess++;
            totalCreateTransportSuccess++;
          } else {
            stats.createTransportFail++;
            totalCreateTransportFail++;
          }
        });
      }, intervalMs);

      // run for DURATION then cleanup
      setTimeout(() => {
        clearInterval(timer);
        try { socket.disconnect(); } catch (e) {}
        resolve(stats);
      }, DURATION * 1000);
    });

    socket.on('connect_error', (err) => {
      totalCreateTransportFail++;
      stats.createTransportFail++;
      resolve(stats);
    });

    socket.on('error', (e) => {
      // log and move on
    });

    clients.push(socket);
  });
}

(async function main() {
  const start = Date.now();
  console.log('Starting clients...');
  // run clients in small batches to avoid local resource spikes
  const BATCH = 50;
  for (let offset = 0; offset < NUM_CLIENTS; offset += BATCH) {
    const batch = [];
    for (let i = offset; i < Math.min(NUM_CLIENTS, offset + BATCH); i++) {
      batch.push(runClient(i));
    }
    await Promise.all(batch);
    console.log(`Started ${Math.min(NUM_CLIENTS, offset + BATCH)} / ${NUM_CLIENTS}`);
    // small pause between batches
    await new Promise(r => setTimeout(r, 2000));
  }

  // Wait for duration + small buffer while clients run
  console.log(`All clients started — waiting ${DURATION}s for run to complete...`);
  await new Promise(r => setTimeout(r, (DURATION + 2) * 1000));

  // Aggregate results
  console.log('Collecting results...');
  console.log(`Connected clients (peak): ${connected}`);
  console.log(`createWebRtcTransport success: ${totalCreateTransportSuccess}`);
  console.log(`createWebRtcTransport fail: ${totalCreateTransportFail}`);

  // ensure clients disconnected
  clients.forEach(s => { try { s.disconnect(); } catch (e) {} });

  const elapsed = (Date.now() - start) / 1000;
  console.log(`Test completed in ${elapsed}s`);
  process.exit(0);
})();
