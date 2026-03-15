# Backend - LabMonitor

This folder contains the backend server for LabMonitor (Express + MongoDB + Redis + WebSocket + WebRTC signaling).

## Development

- Start backend: `npm run dev` (see `package.json`)

Cross-node Redis demo
----------------------

To validate cross-node delivery locally using Docker Compose:

1. Start the dev compose (from `backend/dev`):

```bash
docker compose -f docker-compose.redis.yml up --build
```

2. Run the demo script which registers a device on backend B, opens a WebSocket to backend A as that device, and posts a command on backend B. You should see the WS client receive the command:

```bash
node dev/crossnode-demo.js
```

You can override target hosts with env vars BACKEND_A/B if you mapped ports differently.


## Docker (backend + frontend)

There are helper scripts under `backend/scripts/` to backup data, stop/start the compose stack and perform a destructive clean + recreate.

Important: the `clean_recreate_stack.sh` script will remove named volumes (Mongo/Redis) and is destructive. Run `backup_mongo_redis.sh` first if you need to preserve data.

Examples:

```bash
# Backup DB data
./scripts/backup_mongo_redis.sh

# Start the full stack
./scripts/start_all.sh

# Stop the stack
./scripts/stop_all.sh

# Destructive: remove images & volumes, then rebuild
./scripts/clean_recreate_stack.sh
```

The compose stack includes `frontend`, `backend`, `sfu`, `mongo`, `redis`, and `nginx` services. When running locally via the scripts, the frontend will be available on host port 5173.
