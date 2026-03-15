#!/usr/bin/env bash
set -euo pipefail

WORKDIR="$(cd "$(dirname "$0")/.." && pwd)"
BACKUP_DIR="$HOME/labmonitor-backup/$(date +%Y%m%d_%H%M%S)"
mkdir -p "$BACKUP_DIR"
cd "$WORKDIR"

echo "Backup folder: $BACKUP_DIR"

# Ensure docker compose services are up enough to exec commands
# We will attempt to run mongodump inside the mongo container if available
if docker compose ps -q mongo >/dev/null 2>&1; then
  echo "Creating MongoDB dump..."
  docker compose exec mongo bash -lc "mkdir -p /dump && mongodump --archive=/dump/labmonitor.archive --db=labmonitor" \
    && docker cp "$(docker compose ps -q mongo):/dump/labmonitor.archive" "$BACKUP_DIR/labmonitor.mongo.archive" || echo "Mongo dump failed or mongodump not available"
else
  echo "Mongo container not running; skipping Mongo backup"
fi

if docker compose ps -q redis >/dev/null 2>&1; then
  echo "Copying Redis dump.rdb if present..."
  docker cp "$(docker compose ps -q redis):/data/dump.rdb" "$BACKUP_DIR/redis.dump.rdb" 2>/dev/null || echo "No dump.rdb found or copy failed"
else
  echo "Redis container not running; skipping Redis backup"
fi

echo "Backup completed. Files in: $BACKUP_DIR"
ls -l "$BACKUP_DIR" || true
