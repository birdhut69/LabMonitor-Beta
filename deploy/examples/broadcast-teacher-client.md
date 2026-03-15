# Teacher Broadcast — Simple client example

This small example shows how a teacher client can connect to the backend's broadcast WebSocket and start/stop a broadcast. It works with the built-in broadcast WebSocket server at `/broadcast` and uses a `sessionId` returned from the `POST /api/broadcast/start` endpoint.

Usage (high level):

1. Call POST /api/broadcast/start with JSON: { deviceIds: [...], teacherName, teacherId }
   - The API returns the Broadcast object including `sessionId`.
2. Open a WebSocket to: ws(s)://<BACKEND>/broadcast?broadcastId=<sessionId>&type=teacher&deviceId=<teacherDeviceId>
  - If authentication is required, send the token via the `x-device-token` header instead of embedding it in the URL.
3. When connected, send a `broadcast-start` message to begin sending screen/audio data or to notify students.
4. To stop, send `broadcast-stop` or call POST /api/broadcast/stop.

Minimal teacher client (Node.js example):

```javascript
// node deploy/examples/teacher-client.js
const WebSocket = require('ws');
const fetch = require('node-fetch');

const BACKEND = process.env.BACKEND || 'http://localhost:3000';
const TOKEN = process.env.BROADCAST_TOKEN || ''; // optional auth token if your backend requires it

async function createBroadcast(deviceIds, teacherName, teacherId) {
  const resp = await fetch(BACKEND + '/api/broadcast/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}) },
    body: JSON.stringify({ deviceIds, teacherName, teacherId })
  });
  return resp.json();
}

function connectTeacherWs(sessionId, teacherDeviceId) {
  const wsUrl = (BACKEND.startsWith('https') ? 'wss' : 'ws') + '://' + new URL(BACKEND).host + `/broadcast?broadcastId=${encodeURIComponent(sessionId)}&type=teacher&deviceId=${encodeURIComponent(teacherDeviceId)}`;
  console.log('Connecting to', wsUrl);
  // If TOKEN is provided, pass as header to avoid leaking token in URL
  const ws = TOKEN ? new WebSocket(wsUrl, { headers: { 'x-device-token': TOKEN } }) : new WebSocket(wsUrl);

  ws.on('open', () => {
    console.log('Teacher WS connected');
    // Notify students: broadcast-start (no media attached in this simple example)
    ws.send(JSON.stringify({ type: 'broadcast-start', config: { resolution: '1280x720' } }));
  });

  ws.on('message', (msg) => {
    try {
      const data = JSON.parse(msg.toString());
      console.log('->', data);
    } catch (e) {
      console.log('raw message:', msg.toString());
    }
  });

  ws.on('close', () => console.log('Teacher WS closed'));
  ws.on('error', (err) => console.error('Teacher WS error', err));

  return ws;
}

async function main() {
  // Example usage - replace device IDs and teacher info
  const deviceIds = []; // ObjectId strings for devices (students)
  const teacherName = 'Ms. Example';
  const teacherId = 'teacher-123';

  const start = await createBroadcast(deviceIds, teacherName, teacherId);
  if (!start || !start.broadcast) {
    console.error('Failed to create broadcast', start);
    process.exit(1);
  }

  const sessionId = start.broadcast.sessionId;
  console.log('Broadcast session:', sessionId);

  const ws = connectTeacherWs(sessionId, teacherId);

  // stop after 5 minutes (example)
  setTimeout(() => {
    try {
      ws.send(JSON.stringify({ type: 'broadcast-stop' }));
      ws.close();
    } catch (e) {}
  }, 5 * 60 * 1000);
}

if (require.main === module) main().catch(err => console.error(err));
```

Notes & troubleshooting

- If your environment uses HTTPS and WSS, make sure to use `wss://` and expose the `/broadcast` upgrade path to the client.
- If WebRTC signaling is available (SFU), the renderer agent will attempt WebRTC first. The WS fallback ensures students still receive the broadcast events and simple screen frames if the SFU is offline.
- Use the `GET /api/broadcast/active/:deviceId` endpoint from student agents to determine if they should connect to a broadcast.
