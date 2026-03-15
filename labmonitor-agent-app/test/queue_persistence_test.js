const fs = require('fs');
const path = require('path');
const os = require('os');

(async function(){
  const SocketService = require('../socketService');
  const deviceId = 'unit-test-device';
  const tmp = path.join(os.tmpdir(), 'labmonitor-agent');
  if (!fs.existsSync(tmp)) fs.mkdirSync(tmp, { recursive: true });
  const qfile = path.join(tmp, `outbox_${deviceId}.json`);
  try { if (fs.existsSync(qfile)) fs.unlinkSync(qfile); } catch (e) {}

  const s = new SocketService({ url: 'ws://localhost:1', deviceId, getToken: async ()=>'t' });

  // enqueue some messages
  for (let i=0;i<5;i++) {
    s._enqueue({ type: 'log', message: `test ${i}` });
  }

  // persist and reload
  s._persistQueue();
  const raw = fs.readFileSync(qfile, 'utf8');
  const parsed = JSON.parse(raw);

  if (!Array.isArray(parsed) || parsed.length !== 5) {
    console.error('FAIL: expected 5 messages in queue, got', parsed && parsed.length);
    process.exit(2);
  }

  // Simulate service restart by creating new instance
  const s2 = new SocketService({ url: 'ws://localhost:1', deviceId, getToken: async ()=>'t' });
  if (!s2._queue || s2._queue.length !== 5) {
    console.error('FAIL: reloaded queue expected length 5, got', s2._queue && s2._queue.length);
    process.exit(3);
  }

  console.log('PASS: queue persisted and reloaded correctly (5 entries)');
  // cleanup
  try { fs.unlinkSync(qfile); } catch (e) {}
  process.exit(0);
})();
