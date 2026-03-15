# LabMonitor — full scale & reliability audit

Date: 2025-10-25

This document expands the initial findings and includes matched code snippets from key components (backend, SFU, agent, websocket, storage, Redis pub/sub). It is intended to support Todo 1: "Audit: scale & reliability discovery".

----

## 1) Backend (`backend/index.js`) — runtime knobs & health

- Rate limiting: optional `express-rate-limit` is loaded if installed. If absent, API rate limiting is a noop (see app-level apiLimiter).

Snippet (rate limiting & CORS):

```js
// Restrict CORS to allowed origins (configurable via ALLOWED_ORIGINS env var, comma-separated)
const allowed = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173').split(',').map(s => s.trim());
app.use(cors({ origin: (origin, cb) => { /* ... */ }}));

// Basic rate limiting for API endpoints
const apiLimiter = rateLimit ? rateLimit({ windowMs: 15 * 60 * 1000, max: 200 }) : ((req, res, next) => next());
app.use('/api/', apiLimiter);
```

- DB connectivity: `MONGODB_URI` is used; `connectWithRetry()` implements exponential backoff with capped delay and serverSelectionTimeoutMS to fail fast.

Snippet (Mongo connect):

```js
const MONGO_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/labmonitor';
async function connectWithRetry(attempt = 0) {
  const maxAttempts = 10;
  const delayMs = Math.min(30000, 1000 * Math.pow(2, Math.min(attempt, 6)));
  try { await mongoose.connect(MONGO_URI, { useNewUrlParser: true, useUnifiedTopology: true, serverSelectionTimeoutMS: 5000 }); }
  catch (err) { /* retry logic */ }
}
```

- Health & readiness endpoints: `/`, `/metrics`, `/api/health`, `/ready` exist in backend.

Snippet (health endpoints):

```js
app.get('/', (req, res) => res.json({ status: 'ok', message: 'LabMonitor backend is running.' }));
app.get('/metrics', async (req, res) => { res.set('Content-Type', metrics.client.register.contentType); res.end(await metrics.client.register.metrics()); });
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.get('/ready', (req, res) => { const mongoReady = mongoose.connection.readyState === 1; let redisReady = true; try { redisReady = redisPubSub.isReady(); } catch (e) { redisReady = false; } res.status(mongoReady && redisReady ? 200 : 503).json({ ready: mongoReady && redisReady }); });
```

- SFU integration: backend can spawn SFU child process when `RUN_SFU_INTEGRATED` is true (default). This centralization simplifies small deployments but is not ideal for scale.

Snippet (SFU spawn):

```js
const runSfu = (process.env.RUN_SFU_INTEGRATED || 'true').toLowerCase();
if (runSfu === 'false' || runSfu === '0') { /* disabled */ }
sfuProcess = spawn(process.execPath, [sfuEntry], { env: Object.assign({}, process.env), stdio: ['ignore','pipe','pipe'] });
```

Notes / concerns (backend):
- Good readiness endpoints exist, and a `/metrics` endpoint is present (assumes `utils/metrics` is implemented). That makes Prometheus integration tractable.
- Rate limiting is optional — recommend adding `express-rate-limit` to dependencies and enabling default conservative limits.
- Spawning SFU in-process reduces deployment complexity but complicates scaling and isolation; recommend separating SFU for production.

----

## 2) WebSocket server (`backend/websocket-server.js`) — delivery, ACK/retry, metrics

- Configurable command delivery timings via env: `CMD_ACK_TIMEOUT_MS`, `CMD_MAX_RETRIES`.
- Delivery uses an in-memory map of pending deliveries and timers for retries. In large deployments this needs monitoring and a durable queue or worker to avoid memory growth.

Snippet (ACK/retry knobs):

```js
const ACK_TIMEOUT_MS = parseInt(process.env.CMD_ACK_TIMEOUT_MS || '5000');
const MAX_RETRIES = parseInt(process.env.CMD_MAX_RETRIES || '3');
```

Snippet (delivery with timers -> potential leak):

```js
const pendingDeliveries = new Map();
function deliverCommandWithRetries(deviceId, payload, session) {
  const key = `${deviceId}:${payload.id}`;
  // sets timeout and stores { attempts, timeout } in pendingDeliveries
}
```

Notes / concerns (websocket):
- Current approach relies on in-memory timers and state; for multi-node or long-running queues consider moving to Redis-backed delivery state or a worker queue with TTLs and monitoring.
- Metrics gauges (`metrics.wsConnections`, `metrics.commandsFailed`) are used if `utils/metrics` exposes them — good for integration with Prometheus.

----

## 3) Storage (`backend/utils/storage.js`) — S3 presign & direct uploads

- S3 integration is opt-in via `ENABLE_S3=true`. SDK v3 is lazily required.
- Exposes `getPresignedUpload(deviceId, filename)` (presigned PUT) and `putBuffer` (direct upload from buffer) which the websocket server may call.

Snippet (isS3Enabled & presign):

```js
function isS3Enabled() { return (process.env.ENABLE_S3 || 'false').toLowerCase() === 'true'; }
async function getPresignedUpload(deviceId, filename, expires = DEFAULT_EXPIRES) { const S = await getS3Client(); const cmd = new PutObjectCommand({ Bucket: process.env.S3_BUCKET, Key: key }); const url = await getSignedUrl(client, cmd, { expiresIn: expires }); return { key, url, expiresIn: expires }; }
```

Notes (storage):
- Presigned uploads are supported — prefer using presigned flows for agents to reduce backend memory/disk use. There is already a `getPresignedUpload` helper to build on.
- Ensure S3 credentials are provided via env (S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY) in CI/staging secrets, not checked into code.

----

## 4) SFU (`backend/sfu/server.js`) — mediasoup, Redis adapter, limits

- Uses `mediasoup` and exposes `/health`, `/ready`, `/metrics` endpoints.
- Supports optional Socket.IO Redis adapter when `REDIS_URL` is configured; includes reconnect strategy and reuse of `redisPubSub` clients when available.

Key knobs:
- `REDIS_URL` / `REDIS_ENDPOINT`
- `MAX_SFU_CONNECTIONS_PER_IP` (default 10)
- `MAX_ROOM_PARTICIPANTS` (default 200)
- `SFU_PORT` (default 4002)
- `SKIP_MEDIASOUP` for tests or non-media runs

Snippet (redis adapter reuse):

```js
const REDIS_URL = process.env.REDIS_URL || process.env.REDIS_ENDPOINT || null;
if (REDIS_URL) { /* createAdapter / reuse redisPubSub.getClients() if available */ }
```

Notes (SFU):
- Worker restart/backoff and `runMediasoupWithRetries` have retries and attempt to re-create worker on `died` event — good resilience.
- SFU exposes metrics and health endpoints (helps orchestration), and IP-based connection caps are enforced (good DDoS mitigation baseline).

----

## 5) Redis pub/sub utility (`backend/utils/redisPubSub.js`)

- Initializes `publisher` and `subscriber` clients using `redis` package, subscribes to `device:*` and `broadcast:*` patterns, and emits local events when Redis is not configured.

Snippet (init & readiness):

```js
const url = process.env.REDIS_URL || process.env.REDIS || null;
if (!url) { console.warn('REDIS_URL not configured — running without Redis pub/sub'); return; }
publisher = createClient({ url }); subscriber = createClient({ url }); await Promise.all([publisher.connect(), subscriber.connect()]); await subscriber.pSubscribe('device:*', (message, channel) => { const [, deviceId] = channel.split(':'); emitter.emit('message', { deviceId, payload: JSON.parse(message) }); });
```

Notes (Redis):
- `isReady()` returns true when Redis isn't configured — design choice means single-node deployments continue to work without Redis.
- For scale, ensure `REDIS_URL` is provided and that `createClient` reconnect strategy is tuned. The code already uses reconnection/backoff in SFU adapter config path.

----

## 6) Agent (`labmonitor-agent-app/main.js`) — discovery, enrollment, logs

- Agent attempts to auto-discover backend endpoints and validates `/api/health` during discovery. It stores `deviceId` and `deviceToken` using `electron-store`.
- Logs are written to a per-run log file under userData; multiple log files may accumulate without rotation.

Snippet (health check usage):

```js
async function testBackendUrl(url) { const client = createAxiosClient(url, allowInsecureTLS); const res = await client.get('/api/health'); return res && (res.status === 200 || res.status === 204 || res.status === 201); }
```

Notes (agent):
- Agent uses `BACKEND_URL` env or saved `backendUrl` config. Enrollment posts to `/api/devices/enroll` to obtain a token. This supports presigned upload flows if backend exposes a presign endpoint.
- Add log rotation in agent (rotate by size/date) to avoid disk growth on endpoints (Todo candidate).

----

## 7) Quick candidate low-risk fixes (mapped to Todo 2)

1. Enable & pin `express-rate-limit` in `backend/package.json` and enable default API limits to 200 req per 15m (already supported in code when module present).
2. Prefer presigned uploads path: add an API `POST /api/storage/presign` that calls `getPresignedUpload` and returns URL to agent; update agent to use presigned PUT for large screenshots. This reduces memory/disk pressure on backend.
3. Add log rotation for agent logs and backend file logs (rotate by size/days); Node apps can use `rotating-file-stream` or configure system logrotate for installed services.
4. Add TTL indexes on MongoDB collections with unbounded growth (e.g., `logs`, `screenshots` metadata) — identify collections and create `expireAfterSeconds` indexes.
5. Convert in-memory pending command delivery state to a Redis-backed structure or push commands into a worker queue to make delivery multi-node safe and bounded.

----

## 8) Findings checklist

- Health/check endpoints: present for backend and SFU (`/ready`, `/health`, `/metrics`). ✅
- Prometheus metrics surfaced via `utils/metrics` and `/metrics` endpoints. Partial — ensure metrics client is configured in deployments. ✅
- Redis optional: code supports operation without Redis but recommends it for multi-node. Single-node fallback exists. ✅
- S3 presigned flow exists in `utils/storage.js`. ✅
- No evidence of automated log rotation in agent or backend — add as low-risk fix. ❌
- In-memory command delivery needs hardening for scale (TTL, redis-backed state, monitoring). ❌

----

## 9) Recommended immediate next steps (propose for Todo 2)

1. Create branch `deploy/automation-fixes` and add:
   - `backend/api/storage.js` with `GET /api/storage/presign` wrapping `getPresignedUpload` (no secrets in repo).
   - Add `express-rate-limit` dependency and enable default limiter.
   - Add a simple `/health` and `/ready` check for agent (if applicable) and document required secrets.
2. Add a migration script that creates TTL indexes for `logs` and `screenshots` metadata.
3. Add small smoke test to hit `/api/health`, `/metrics`, and `GET /ready` for backend and SFU.

----

If you'd like, I will now (pick one):

- A) Open branch `deploy/automation-fixes` and implement the presign endpoint + rate-limit dependency (low-risk), run quick local smoke tests. — requires no secrets.
- B) Start implementing TTL index migration and plan for moving pending command state into Redis-backed store (design + PR). — requires changes to DB.
- C) Stop here and wait for your instruction.

I can proceed with A immediately and will update the todo status for id=2 to `in-progress` when I start discovery/implementation work.
