#!/usr/bin/env bash
set -euo pipefail

# WARNING: This script will REMOVE the project's containers, images, and named volumes.
# Use backup_mongo_redis.sh first if you want to keep DB data.

WORKDIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WORKDIR"

echo "Stopping and removing compose stack (containers + networks)..."
docker compose down --remove-orphans || true

echo "Removing project images created by compose..."
docker compose down --rmi all --remove-orphans || true

# Remove named volumes (adjust names if different) - destructive
V1="backend_mongo-data"
V2="backend_redis-data"

echo "Removing named volumes: $V1 $V2"
docker volume rm "$V1" "$V2" || echo "Some volumes may not exist or could not be removed"

# Optional global prune - uncomment if you want to free more space (destructive)
# echo "Running docker system prune -a --volumes --force"
# docker system prune -a --volumes --force

echo "Rebuilding and starting the compose stack (this may take a few minutes)..."
docker compose up -d --build

echo "Waiting a few seconds to let services initialize..."
sleep 6

echo "Showing status"
docker compose ps

echo "Tailing logs for backend, sfu, frontend (press Ctrl+C to stop)"
docker compose logs -f backend sfu frontend nginx
