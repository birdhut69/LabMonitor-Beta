# Running multiple backend instances behind NGINX (local/dev)

This file shows how to run two backend instances behind an NGINX reverse proxy for local horizontal-scaling testing.

Files added:

- `docker-compose.multinode.yml` - brings up `mongo`, `redis`, `backend1`, `backend2`, `nginx`, `sfu`, and `frontend`.
- `nginx/default.multinode.conf` - NGINX config that proxies to `backend1` and `backend2` with `ip_hash` sticky sessions and websocket proxy headers.

How to run

From the `backend` folder run:

```bash
# build images and start services in foreground
docker-compose -f docker-compose.multinode.yml up --build
```

Notes and recommendations

- This setup is for local/dev testing. It uses `ip_hash` to provide simple sticky sessions for websocket clients.
- For production Kubernetes, use a Service/Ingress with session affinity as needed, or prefer stateless apps and the Socket.IO Redis adapter so ws state is shared across nodes.
- The project already includes Redis-based pub/sub and Socket.IO adapter wiring (see `backend/utils/redisPubSub.js` and `backend/sfu/server.js`). Ensure `REDIS_URL` is set in production so events and socket.io adapter messages are propagated across nodes.
- If you migrate `ws`-based servers to Socket.IO (recommended), the Redis adapter will automatically distribute messages across nodes and reduce the need for sticky sessions.

Troubleshooting

- If websocket upgrades fail, verify the NGINX config sends `Upgrade` and `Connection` headers and that your clients connect over `wss://` when using TLS.
- If events do not propagate across nodes, verify Redis connectivity and that `REDIS_URL` is configured in each backend service.

