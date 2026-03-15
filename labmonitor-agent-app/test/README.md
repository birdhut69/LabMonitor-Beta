Test harness for `socketService` (labmonitor-agent-app)

What it does:
- Spins up a local WebSocket server
- Starts `SocketService` pointed at the server
- Sends logs while connected, then closes server to force offline queueing
- Restarts server to verify queued messages are flushed
- Prints final queue file state

Run:

```bash
cd labmonitor-agent-app
node test/socket_service_harness.js
```

Files:
- `test/socket_service_harness.js` - the harness
- Outbox file: `$TMPDIR/labmonitor-agent/outbox_<deviceId>.json` (e.g. `/var/folders/.../labmonitor-agent/outbox_test-device-123.json`)

Notes:
- The harness uses an in-memory fake token. In production the `getToken` option should return a valid device token.
- Use logs printed by the harness to validate reconnect scheduling and queue flush behavior.
