#!/usr/bin/env bash
set -euo pipefail
WORKDIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WORKDIR"

echo "Stopping compose stack and removing containers (keeps volumes)..."
docker compose down --remove-orphans

echo "Done."
