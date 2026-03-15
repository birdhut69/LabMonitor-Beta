# Mediasoup SFU scaffold

This folder contains a minimal mediasoup SFU scaffold for local/offline deployment.

What it provides
- A simple Express + Socket.IO signaling server (`server.js`) that creates a mediasoup worker and router.
- Basic handlers to create transports, produce a publisher (teacher) stream, and create consumers for viewers.

Notes
- This is a scaffold — not production hardened. It demonstrates how to get a local SFU running in a lab.
- Mediasoup requires opening UDP port ranges for RTP (configured in `server.js` as 10000-10100). Adjust for production.
- You should run a local TURN server (coturn) if clients are on different VLANs or there are firewall/NAT boundaries.

Quick start
1. Install dependencies from the `backend/sfu` directory:

```bash
cd backend/sfu
npm install
```

2. Start the SFU:

```bash
npm start
```

3. By default the server listens on port 4002. Expose UDP ports 10000-10100 to allow RTP.

Client hints
- The server exposes `/rtpCapabilities` to retrieve router RTP capabilities.
- The signaling channel is Socket.IO on the same port; clients must exchange transport creation/connect DTLS params, then `produce` for the teacher and `consume` for viewers.

Next steps to integrate
- Hook this signaling into your teacher and student clients (use socket.io-client) to create transports, send DTLS params, produce and consume streams.
- Implement authentication, room lifecycle (remove room on all disconnect), and producers-per-room if needed.
- Consider autoscaling mediasoup workers and exposing stats for monitoring.
