#!/usr/bin/env bash
set -euo pipefail
WORKDIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$WORKDIR"

echo "Starting compose stack (build if necessary)..."
docker compose up -d --build

echo "Done. Use 'docker compose ps' and 'docker compose logs -f backend sfu frontend nginx' to see status and logs."
