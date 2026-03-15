const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');

(async function(){
  const SocketService = require('../socketService');

  // Start a simple WebSocket server to accept agent connections
  const server = http.createServer();
  const wss = new WebSocket.Server({ server });

  wss.on('connection', (ws, req) => {
    console.log('Test WS server: client connected');
    ws.on('message', (msg) => {
      try {
        const data = JSON.parse(msg);
        console.log('Server received:', data.type, data);
        // echo log messages back as ack
        if (data.type === 'log') {
          ws.send(JSON.stringify({ type: 'log_ack', ts: Date.now(), ok: true }));
        }
      } catch (e) {}
    });
  });

  server.listen(0, '127.0.0.1', async () => {
    const { port } = server.address();
    const wsUrl = `ws://127.0.0.1:${port}`;
    console.log('Test WS server listening at', wsUrl);

    const deviceId = 'test-device-123';
    const outDir = path.join(require('os').tmpdir(), 'labmonitor-agent');
    const queueFile = path.join(outDir, `outbox_${deviceId}.json`);
    try { if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true }); } catch(e){}
    if (fs.existsSync(queueFile)) fs.unlinkSync(queueFile);

    const socket = new SocketService({ url: wsUrl, deviceId, getToken: async () => 'fake-token' });

    socket.on('connect', () => console.log('Harness: socket connected'));
    socket.on('disconnect', () => console.log('Harness: socket disconnected'));
    socket.on('reconnect_scheduled', (info) => console.log('Harness: reconnect scheduled', info));
    socket.on('queue_length', (len) => console.log('Harness: queue length', len));

    await socket.connect();

    console.log('Sending 10 logs while connected...');
    for (let i=0;i<10;i++) socket.sendLog('info', `hello ${i}`, { idx: i });

    // Wait a bit then kill server to force disconnect and queueing
    setTimeout(() => {
      console.log('\n--- Simulating server drop ---');
      server.close(() => console.log('Test WS server closed'));
    }, 1500);

    // Send logs while offline (they should be enqueued)
    setTimeout(() => {
      console.log('Sending 20 logs while offline (should be queued)');
      for (let i=0;i<20;i++) socket.sendLog('warn', `offline ${i}`, { offline: true, i });
    }, 2500);

    // Restart server to allow reconnect and flush
    setTimeout(() => {
      server.listen(port, '127.0.0.1', () => console.log('Test WS server restarted'));
    }, 6000);

    // After some time, inspect queue file
    setTimeout(() => {
      try {
        const q = fs.existsSync(queueFile) ? JSON.parse(fs.readFileSync(queueFile, 'utf8')) : [];
        console.log('\nFinal queue file length:', q.length);
        console.log('Queue sample:', q.slice(0,5));
      } catch (e) { console.error('Failed reading queue file', e); }
      process.exit(0);
    }, 10000);
  });
})();
