LabMonitor Backend - Offline / Campus Deployment Guide
=====================================================

This guide walks you through installing and running the LabMonitor backend stack inside a campus network (air-gapped or offline) and enrolling agents to talk to it.

Overview
--------
We provide a small production-like deployment using Docker Compose that runs the backend, MongoDB, and Redis. For campus production deployments consider provisioning a VM or a small cluster, adding TLS, monitoring, backups, and a secure update mechanism.

Components
- Backend API server: listens on port 4000
- MongoDB: persistent data store
- Redis: pub/sub & short-lived state

Prerequisites
- A host machine (VM or physical) on the campus network with Docker Engine and docker-compose installed.
- Open the required ports on the host firewall:
  - 4000/tcp (backend API)
  - 27017/tcp (MongoDB) — internal only; do not expose publicly unless required
  - 6379/tcp (Redis) — internal only

Quick deploy (single-host)
--------------------------
1. Copy the repo to the host (or clone it there):
   ```bash
   git clone <repo-url> labmonitor-backend
   cd labmonitor-backend/backend
   ```

2. Build and start the stack (detach):
   ```bash
   docker compose up -d --build
   ```

3. Verify the services are running:
   ```bash
   docker compose ps
   docker compose logs -f backend
   ```

4. Check backend health:
   ```bash
   curl http://localhost:4000/api/health
   # or from another host on the LAN:
   curl http://<backend-host-ip>:4000/api/health
   ```

TLS and internal certificates
-----------------------------
- For production, terminate TLS at the load balancer or web proxy (NGINX/HAProxy) in front of the backend.
- If the campus has an internal CA, generate a certificate for `labmonitor.local` or the chosen hostname and configure your reverse proxy to use it. Add the CA to campus-trusted CAs on endpoints if needed.

Quick self-signed CA + server cert (for internal pilots)
--------------------------------------------------------
We provide a helper script to create a simple internal CA and a server certificate used by the NGINX reverse proxy.

1. Generate certificates (run on the backend host):

```bash
cd /path/to/repo/backend
chmod +x certs/generate-certs.sh
./certs/generate-certs.sh 192.168.1.11
```

This creates `backend/certs/ca.crt`, `server.crt`, and `server.key`.

2. Start docker-compose (nginx will use the certs):

```bash
docker compose up -d --build
```

3. Trusting the CA on client machines (Windows/macOS/Linux)

- macOS (add to System keychain):
  - Double-click `ca.crt` and add to System keychain, then set it to `Always Trust` for SSL.

- Windows (add to Trusted Root Certification Authorities):
  - Open `mmc.exe`, add Certificates snap-in (Local Computer), import `ca.crt` into Trusted Root Certification Authorities.

- Linux (Ubuntu example):
  - Copy `ca.crt` to `/usr/local/share/ca-certificates/` and run `sudo update-ca-certificates`.

After clients trust the CA, browsers and agents that connect to `https://192.168.1.11` will accept the cert.

Security note: For production, use certificates signed by a trusted CA (or an internal PKI) and rotate keys regularly.

Configuring agents to use the local backend
------------------------------------------
- Using helper script (recommended):
  - macOS/Linux agent hosts:
    ```bash
    cd /path/to/labmonitor-agent-app/scripts
    ./set-backend.sh http://<backend-host-ip>:4000
    ```
  - Windows agent hosts (PowerShell, run as Admin):
    ```powershell
    cd C:\path\to\labmonitor-agent-app\scripts
    .\set-backend.ps1 -BackendUrl "http://<backend-host-ip>:4000" -RestartService
    ```
- Manual method: edit `labmonitor-agent-app/config/backend.json` on the agent host to set `backendUrl` and restart the agent service.

Enrolling an agent (token-based)
--------------------------------
After the backend is running, you can enroll an agent to obtain a device token used for authenticated operations:

1. From an agent host (or any machine with network access to the backend):

```bash
curl -X POST http://<backend-host-ip>:4000/api/devices/enroll -H "Content-Type: application/json" \
  -d '{"name":"lab-pc-01","ip":"10.0.0.101"}'
```

Response:
```json
{ "deviceId": "60f...", "token": "<long-uuid-token>" }
```

2. Save the token on the agent host in `labmonitor-agent-app/config/backend.json` or use the UI helper script to set the backend and enroll.

3. The agent can now call protected endpoints by sending the header `X-Device-Token: <token>` for both HTTP and WebSocket connections. Passing tokens in the query string (e.g. `?token=...`) is deprecated and should not be used, as URLs may be logged or leaked by proxies and browsers.


Agent enrollment & device auth
------------------------------
- For production you should implement an enrollment flow that issues unique credentials for each agent during installation. For pilots you can pre-provision a device token in the agent config or have an enrollment URL.

Monitoring & backups
--------------------
- Regularly back up the MongoDB data volume. Example using mongodump or filesystem snapshots.
- Export Redis persistence (RDB/AOF) periodically if you require recovery of ephemeral state.
- Collect logs centrally (forward to Splunk/ELK/Loki or campus SIEM) and monitor:
  - Agent connection count
  - Command delivery success/failure
  - Error rates

Scaling beyond a single host
----------------------------
- Run multiple backend instances behind a load balancer.
- Use Redis pub/sub for real-time command fanout across instances.
- For large-scale (thousands of devices) use a dedicated gateway tier for persistent connections and horizontally scale websocket workers.

Upgrading the stack (offline)
-----------------------------
- Build or download new release artifacts and copy them to the offline host.
- To update agent installers, distribute new installers using campus software distribution (SCCM, Jamf, or manual install).
- For backend updates: stop services, replace images, start new containers, and run DB migrations if needed.

Troubleshooting
---------------
- Check backend logs: `docker compose logs -f backend`
- Verify database connectivity: `docker compose exec backend node -e "console.log(require('mongodb').MongoClient)"`
- If agents cannot connect: ensure port 4000 is reachable from agent hosts and the `backendUrl` is correct.

Security notes
--------------
- Use internal-only network interfaces for MongoDB/Redis access.
- Prefer short-lived tokens for agent auth; rotate keys regularly.
- Document which agent actions require admin privileges on the endpoint.

Next steps / recommended improvements
- Add TLS (internal CA) and a reverse proxy (NGINX) in front of backend.
- Implement agent enrollment + device authentication (tokens or mutual TLS).
- Automate OS-specific packaging and silent install options for bulk deployment.
- Create a tested rollback plan for exam-mode state changes on Windows hosts.

