#!/usr/bin/env bash
# run-agent.sh
# Wrapper to start the LabMonitor Agent in headless/service mode.
# Behavior:
# - Uses /opt/labmonitor-agent-app/config/backend.json or $BACKEND_URL
# - Prefers packaged binary in dist/; falls back to running from source (dev)
# - Rotates logs under /var/log/labmonitor-agent
# - Ensures only one instance runs (simple PID check)

set -euo pipefail

APP_DIR="/opt/labmonitor-agent-app"
CONFIG_DIR="$APP_DIR/config"
LOG_DIR="/var/log/labmonitor-agent"
PID_FILE="/var/run/labmonitor-agent.pid"

mkdir -p "$LOG_DIR"
mkdir -p "$CONFIG_DIR"

# read backendUrl from config if present
if [ -f "$CONFIG_DIR/backend.json" ]; then
  BACKEND_URL=$(jq -r '.backendUrl // empty' "$CONFIG_DIR/backend.json" 2>/dev/null || true)
fi

# fallback to env if not set
BACKEND_URL=${BACKEND_URL:-${BACKEND_URL:-}}

# allow override from env
BACKEND_URL=${BACKEND_URL:-$BACKEND_URL}

export BACKEND_URL
export NODE_ENV=production

# ensure single instance
if [ -f "$PID_FILE" ]; then
  oldpid=$(cat "$PID_FILE" 2>/dev/null || true)
  if [ -n "$oldpid" ] && kill -0 "$oldpid" 2>/dev/null; then
    echo "Agent already running (pid $oldpid)" >&2
    exit 0
  else
    rm -f "$PID_FILE" || true
  fi
fi

# function to start the agent
start_agent() {
  echo "Starting LabMonitor Agent - backend: $BACKEND_URL"

  # Prefer packaged binary. Check dist-normalized first (CI artifacts), then dist/ as a fallback.
  search_dirs=("dist-normalized" "dist")
  candidates=()

  for d in "${search_dirs[@]}"; do
    dir="$APP_DIR/$d"
    if [ -d "$dir" ]; then
      # common names (with and without space) and .exe variants
      for n in "LabMonitor Agent" "LabMonitorAgent" "labmonitor-agent" "labmonitor-agent.exe" "LabMonitorAgent.exe"; do
        if [ -x "$dir/$n" ]; then
          candidates+=("$dir/$n")
        fi
      done

      # any .exe files in the directory (useful when CI normalized names to .exe)
      while IFS= read -r -d '' f; do
        candidates+=("$f")
      done < <(find "$dir" -maxdepth 1 -type f -iname "*.exe" -print0 2>/dev/null || true)

      # as a last resort, add any file that's executable in the dir
      while IFS= read -r -d '' f; do
        if [ -x "$f" ]; then
          candidates+=("$f")
        fi
      done < <(find "$dir" -maxdepth 1 -type f -print0 2>/dev/null || true)
    fi
  done

  # de-duplicate preserving order
  seen=()
  uniq_candidates=()
  for c in "${candidates[@]}"; do
    if [ -n "${c}" ] && [ -z "${seen[$c]:-}" ]; then
      uniq_candidates+=("$c")
      seen[$c]=1
    fi
  done

  if [ ${#uniq_candidates[@]} -gt 0 ]; then
    BIN="${uniq_candidates[0]}"
    echo "Found packaged binary: $BIN"
    # Ensure it's executable
    chmod +x "$BIN" 2>/dev/null || true
    "$BIN" --headless >> "$LOG_DIR/agent.log" 2>&1 &
    echo $! > "$PID_FILE"
    wait $!
  else
    # Dev fallback - ensure dependencies installed and native rebuild attempted
    cd "$APP_DIR"
    # attempt minimal install if node_modules missing
    if [ ! -d node_modules ]; then
      npm ci --no-audit --no-fund >> "$LOG_DIR/install.log" 2>&1 || true
    fi
    # Attempt electron-rebuild for keytar (non-fatal)
    npx electron-rebuild -f -w keytar >> "$LOG_DIR/rebuild.log" 2>&1 || true

    # Start electron in headless mode
    npm run start -- --headless >> "$LOG_DIR/agent.log" 2>&1 &
    echo $! > "$PID_FILE"
    wait $!
  fi
}

# rotate logs: keep last 5
rotate_logs() {
  cd "$LOG_DIR"
  for f in agent.log install.log rebuild.log; do
    if [ -f "$f" ]; then
      # rotate
      mv "$f" "$f.1" 2>/dev/null || true
    fi
  done
  # remove older
  find "$LOG_DIR" -type f -name "*.2" -delete || true
}

rotate_logs
start_agent

# cleanup
rm -f "$PID_FILE" || true

