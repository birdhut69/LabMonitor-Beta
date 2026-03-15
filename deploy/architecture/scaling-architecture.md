## LabMonitor: Scaling & Reliability Architecture

Last updated: 2025-10-25

Purpose

- Provide a concrete, actionable architecture for scaling LabMonitor to production workloads.
- Cover SFU separation, WebSocket/command delivery using Redis, S3 storage flow, worker queues, DB HA, monitoring, and autoscaling recommendations.

Assumptions and goals

- Goals: high availability, horizontal scale, predictable command delivery, observable metrics, and safe resource usage for file uploads and screenshots.
- Assumes cloud or VM-based deployment (Docker containers, Kubernetes or Nomad). Works equally for single-host docker-compose during staging.
- Core components: Backend (Express + WebSocket), SFU (mediasoup workers / signalling process), Redis (pub/sub + durable state), MongoDB (primary data), Object Storage (S3 or MinIO), and optional queue workers.

Contract: inputs / outputs / success criteria

- Inputs: device commands (API), websocket transports (signaling), media (SFU), agent uploads (S3 presigned), admin interactions via web UI.
- Outputs: delivered commands with ACKs, recordings/screenshots stored in S3, metrics exported to Prometheus, and audit logs in MongoDB.
- Success: command ACK latency < CMD_ACK_TIMEOUT_MS in normal operation, at-most-once or at-least-once semantics clearly documented, and service remains available under node loss.

Key design choices (summary)

- Separate SFU (media-plane) from backend API to avoid head-of-line blocking and to scale media independently.
- Use Redis for pub/sub (realtime broadcasts), durable pending-command state, and leader-less retries across application instances.
- Use presigned S3 uploads from agents to offload file traffic from backend disk/network.
- Implement worker processes for background work (e.g., scan TTL cleanup, re-deliveries, screenshot ingestion) reading jobs from a Redis-backed queue.
- Expose Prometheus metrics from both backend and SFU; add Grafana dashboards and alert rules for admin absence, failed-command-rate and queue backlog.

Topology

- Backend API (stateless, multiple replicas) behind a load balancer. Responsible for HTTP APIs, REST, auth, DB writes for commands, and metrics endpoint. Uses Redis for broadcasts and pending state.
- Websocket workers: co-located with backend or as a separate set of pods/containers that maintain persistent client sockets. Each WebSocket instance subscribes to Redis pub/sub channels and uses Redis for pending delivery state.
- SFU cluster: mediasoup workers running separately. Signaling service (socket.io or similar) is a thin process that only handles signaling and routes to mediasoup workers. Run multiple mediasoup workers per host/VM and use a load-balancer for signaling.
- Redis cluster: single primary + replicas (or managed Redis like AWS ElastiCache) for pub/sub and durable state (use Redis Streams or Sets for persistent queues if necessary).
- MongoDB: replica set for durability; use a managed offering or provision replica set nodes.
- Object storage: S3 or S3-compatible MinIO for screenshots and recordings.

Detailed component patterns

1) SFU separation

- Run SFU (mediasoup) in its own service with env RUN_SFU_INTEGRATED=false in the backend.
- Provide a small signaling service (socket.io) that handles createTransport/connect/produce/consume flows, but keep heavy RTP/DTLS/SRTP on mediasoup worker processes.
- Use sticky sessions (if using HTTP LB + socket.io) or run signaling behind a load balancer that supports session affinity. Alternatively use an external message bus that signals which SFU worker to contact for a room.

Deployment notes

- K8s: deploy mediasoup as a StatefulSet or Deployment with host networking or properly routed ports for RTP/RTCP. Use nodeSelector/taints for media nodes if you need specific NICs.
- Docker Compose: run SFU as separate service, expose port 4002 (or configured) and ensure the backend's test scripts target that address.

2) WebSocket + command delivery using Redis

- Problem: in-memory pendingDelivery prevents safe multi-node command retries.
- Solution:
  - When issuing a command to a device, store a `pending:<deviceId>:<cmdId>` key in Redis with a JSON payload: {cmd, attempts, expireAt}. Use a TTL slightly larger than ACK timeout.
  - Publish a `cmd:<deviceId>` channel event so the WebSocket instance that owns the socket will deliver it.
  - The delivering WebSocket instance should attempt delivery and update `attempts` in Redis atomically (use HINCRBY or a Lua script to be safe).
  - On ACK, delete `pending:<deviceId>:<cmdId>` from Redis.
  - A background worker (or all app instances via a scheduled loop) periodically scans `pending:*` keys and re-publishes deliveries for attempts < CMD_MAX_RETRIES. Use Redis Streams or Sorted Sets for large scale.

3) Durable queues and workers

- For heavier background jobs (e.g., generate thumbnails, transcode recordings, long-running retries), use a Redis-based queue library (BullMQ, Bee-Queue or RSMQ) and a dedicated worker pool.
- Keep workers idempotent and use job attempts/counters provided by the queue.

4) Presigned S3 uploads

- Agents request a presigned PUT URL from backend: `POST /api/storage/presign` with filename/metadata. Backend calls S3 to create presigned URL and returns it.
- Agent PUTs file directly to S3 and then calls a backend callback (or the backend consumes S3 event notifications) to register the uploaded asset. This prevents the backend from proxying large payloads and reduces disk/memory usage.

5) MongoDB HA and TTL indexes

- Run MongoDB as a replica set with at least 3 nodes for production. Use managed MongoDB when possible.
- Create TTL indexes for logs and screenshots to auto-expire old data (we added scripts under `backend/scripts/create_ttl_indexes.js`).

6) Metrics and alerting

- Export metrics from backend and SFU via `prom-client` and `/metrics` endpoint.
- Important metrics:
  - labmonitor_lab_admin_up{lab} gauge (admin presence per lab)
  - commands_sent_total, commands_failed_total, commands_ack_latency_seconds histogram
  - pending_commands_total, pending_command_attempts_max
  - sfu_transports_created_total, sfu_media_bytes_sent / received
- Alerts (examples):
  - admin_missing: if labmonitor_lab_admin_up{lab} == 0 for > 5m
  - command_failure_rate: if commands_failed_total increase > X% in 5m
  - pending_backlog: pending_commands_total > threshold
  - sfu_unavailable or high sfu error rate

7) Autoscaling guidance

- Backend replicas: scale on CPU/RPS and pending_commands_total. Aim to keep each backend instance under a safe concurrency bound.
- WebSocket workers: scale based on number of sockets (connections) and socket CPU/heap. Prefer a fixed size per host for predictable socket capacity.
- SFU workers: scale on CPU and network bandwidth. Scale horizontally by adding mediasoup worker processes on multiple nodes.

Operational runbook (short)

1. Deploy backend and Redis, Mongo replicas, and S3/MinIO. Configure `REDIS_URL`, `MONGODB_URI`, `S3_*` envs.
2. Start backend replicas (stateless). Ensure `metrics` endpoint is reachable.
3. Start WebSocket worker set and ensure they connect to Redis pub/sub.
4. Start SFU signaling + mediasoup workers. Run `deploy/tests/load-test-sfu.js` against the signaling endpoint to validate control-plane.
5. Start worker pool (BullMQ) for background jobs.
6. Validate key dashboards and alerts.

Next steps and priorities

- Implement full Redis-backed pending delivery with durable queues and worker re-delivery. This is essential for multi-node scaling. (High)
- Separate SFU deployment and run integrated load tests for media-plane (publish/subscribe). (High)
- Implement full worker-based background processing (screenshots, TTL cleanup, retries). (Medium)
- Add CI integration: build images, run smoke tests, and deploy to staging. (Medium)

Appendix: Useful references

- Mediasoup deployment guide: https://mediasoup.org/documentation/v3/mediasoup/installation/
- Redis Streams and BullMQ docs for durable queues.
- Prometheus alerting: rule examples for CPU/memory/Prometheus client library usage.
