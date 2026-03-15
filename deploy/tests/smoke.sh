#!/usr/bin/env bash
# Simple smoke test for backend and SFU endpoints
set -euo pipefail
BASE=${BASE:-http://localhost:4000}
SFU=${SFU:-http://localhost:4002}

echo "Checking backend /api/health"
curl -f -sS ${BASE}/api/health | jq . || true

echo "Checking backend /metrics"
curl -f -sS ${BASE}/metrics | head -n 5 || true

echo "Checking backend /ready"
curl -f -sS -o /dev/null -w "%{http_code}\n" ${BASE}/ready || true

echo "Checking SFU /health"
curl -f -sS ${SFU}/health | jq . || true

echo "Smoke tests completed"
