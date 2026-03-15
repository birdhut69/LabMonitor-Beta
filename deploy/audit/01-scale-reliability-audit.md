## LabMonitor — initial scale & reliability audit

Date: 2025-10-25

Summary
-------
This is the initial discovery pass for Todo 1: audit key files and surface runtime configs, env vars, and health endpoints for backend, SFU, agent, websocket, and storage.

Key files discovered
--------------------
- `backend/index.js` — main server; reads MONGODB_URI, PORT, RUN_SFU_INTEGRATED, etc.
- `backend/websocket-server.js` — websocket server; CMD_ACK_TIMEOUT_MS, CMD_MAX_RETRIES and session secret usage.
- `backend/utils/storage.js` — S3 integration: ENABLE_S3, S3_REGION, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_BUCKET.
- `backend/sfu/server.js` — SFU service (mediasoup-based): REDIS_URL, MAX_SFU_CONNECTIONS_PER_IP, MAX_ROOM_PARTICIPANTS, SFU_PORT, SKIP_MEDIASOUP flags.
- `labmonitor-agent-app/` — agent app with `main.js`, install scripts and `config/backend.json` (agent config and install scripts present).
- `backend/utils/redisPubSub.js` — Redis pub/sub usage; env REDIS_URL.
- `backend/config.example.js` — documented env defaults and many runtime config keys.

Env vars and runtime knobs of interest
-------------------------------------
- Persistence/DB: `MONGODB_URI`
- Web server: `PORT`, `HOST`, `CORS_ORIGIN` (see `config.example.js`)
- Security: `JWT_SECRET`, `SESSION_SECRET`, `ADMIN_TOKEN`, `ADMIN_USER`, `ADMIN_PASS`
- WebSocket/commands: `CMD_ACK_TIMEOUT_MS`, `CMD_MAX_RETRIES`, `SESSION_SECRET`
- Redis: `REDIS_URL`, `REDIS` (used by SFU/redisPubSub)
- SFU: `SFU_PORT`, `RUN_SFU_INTEGRATED`, `SFU_AUTOSTART`, `SKIP_MEDIASOUP`, `ANNOUNCED_IP`, `MAX_SFU_CONNECTIONS_PER_IP`, `MAX_ROOM_PARTICIPANTS`
- Storage/S3: `ENABLE_S3`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET`
- Agent: `BACKEND_URL` (agent scripts reference `BACKEND_URL` / backend endpoints)

Health endpoints and monitoring
-------------------------------
- I did not find an explicit `/health` or `/status` HTTP handler in the top-level backend files during this pass. There may be internal readiness checks or process-level health checks (SFU autostart checks, tests), but no globally obvious health endpoint.
- No Prometheus metrics config present in repo root; monitoring/metrics appear not yet integrated (Todo 8).

Immediate risks & quick wins (candidate items for Todo 2)
------------------------------------------------------
1. S3 credentials and ENABLE_S3: ensure agent or backend uses presigned uploads rather than server-side large uploads to reduce memory/disk pressure.
2. Redis dependency: make sure `REDIS_URL` is configurable and use reconnection/backoff; check for TTL indices on DB collections (logs, commands) to bound storage growth.
3. WebSocket command ack/retry: consider rate-limiting and backlog monitoring; CMD_ACK_TIMEOUT_MS and CMD_MAX_RETRIES are present and configurable.
4. Agent install scripts: validate idempotency and add retries; scripts exist under `labmonitor-agent-app/`.

Next actions (suggested)
------------------------
1. Produce a short findings document (this file) — done.
2. Open specific TODO items for low-risk fixes (rate-limiting, presigned upload, log rotation, install script robustness, TTL indexes). — move to Todo 2.
3. Add a lightweight `/health` HTTP endpoint returning minimal liveness/readiness for the backend and SFU.
4. Add basic Prometheus metrics exporters to backend and SFU (or expose a /metrics endpoint) to enable monitoring.

Files checked (non-exhaustive)
- backend/index.js
- backend/websocket-server.js
- backend/utils/storage.js
- backend/utils/redisPubSub.js
- backend/sfu/server.js
- labmonitor-agent-app/main.js
- backend/config.example.js

If you want, I'll proceed to:
- expand this audit into `deploy/audit/full-audit.md` with matched code snippets and line references, or
- start implementing low-risk fixes from Todo 2 (I can create a new branch `deploy/automation-fixes` and open PR drafts).

Notes
-----
- No secrets were created or written. If we need to run deployments/tests that require secrets (S3 keys, DB URI, Redis), I will stop and report the exact secret names required.
