Simulate a student WebSocket connection to /webrtc-signal

Prerequisites:
- Backend server must be running (default port 4000). Start it from the `backend/` folder: `node index.js` or use your usual start script.
- Ensure `ws` package is installed in the workspace: `npm install ws` (only needed if running on Node version < 18).

Run:

```bash
node scripts/simulate-student-webrtc.js --roomId=broadcast_1760810097998 --deviceId=68835899b1bd6faf7eaae88d
```

What to watch for in backend logs:
- `🔌 WebSocket upgrade request: /webrtc-signal?...` — shows the raw upgrade path the server receives.
- Any `❌ Missing deviceId or role` logs from the server — indicates the query parsing failed or params absent.
- `student_joined` events forwarded to teachers.

If you see the script print "WebSocket open — upgrade succeeded" then the server accepted the upgrade.
If it immediately closes or errors with session/auth issues, copy the printed backend logs here and I'll analyze further.
