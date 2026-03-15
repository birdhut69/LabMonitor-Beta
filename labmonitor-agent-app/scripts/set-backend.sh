#!/usr/bin/env bash
# set-backend.sh
# Usage: ./set-backend.sh http://192.168.1.11:4000
# Updates labmonitor-agent-app/config/backend.json -> backendUrl and restarts the agent service.

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" &> /dev/null && pwd)
ROOT_DIR=$(cd "${SCRIPT_DIR}/.." &> /dev/null && pwd)
CONFIG_FILE="${ROOT_DIR}/config/backend.json"

if [ "$#" -ne 1 ]; then
  echo "Usage: $0 <backend_base_url>"
  echo "Example: $0 http://192.168.1.11:4000"
  exit 2
fi

BACKEND_URL="$1"

# Ensure config dir exists
mkdir -p "${ROOT_DIR}/config"

# If config file exists, try to preserve other keys
if [ -f "${CONFIG_FILE}" ]; then
  # Use jq if available to edit JSON safely
  if command -v jq >/dev/null 2>&1; then
    tmpfile=$(mktemp)
    jq --arg url "$BACKEND_URL" '.backendUrl = $url' "${CONFIG_FILE}" > "$tmpfile" && mv "$tmpfile" "${CONFIG_FILE}"
  else
    # Fallback: create minimal JSON (warn user)
    echo "Warning: 'jq' not found; overwriting ${CONFIG_FILE} with minimal JSON" >&2
    cat > "${CONFIG_FILE}" <<EOF
{
  "backendUrl": "${BACKEND_URL}"
}
EOF
  fi
else
  cat > "${CONFIG_FILE}" <<EOF
{
  "backendUrl": "${BACKEND_URL}"
}
EOF
fi

echo "Wrote backend URL to ${CONFIG_FILE}: ${BACKEND_URL}"

# Restart service: try systemd, then launchctl, then fallback to running the app directly
# 1) systemd (Linux)
if command -v systemctl >/dev/null 2>&1; then
  SERVICE_NAME="labmonitor-agent"
  if systemctl list-units --full -all | grep -Fq "${SERVICE_NAME}.service"; then
    echo "Detected systemd service ${SERVICE_NAME}, restarting..."
    sudo systemctl daemon-reload || true
    sudo systemctl restart "${SERVICE_NAME}" && echo "Service restarted via systemctl." || echo "Failed to restart service via systemctl."
    exit 0
  fi
fi

# 2) launchctl (macOS user agent)
if command -v launchctl >/dev/null 2>&1; then
  PLIST_LABEL="com.labmonitor.agent"
  LAUNCH_PLIST="${HOME}/Library/LaunchAgents/${PLIST_LABEL}.plist"
  if [ -f "$LAUNCH_PLIST" ]; then
    echo "Detected launchd plist ${LAUNCH_PLIST}, unloading and reloading..."
    launchctl unload "$LAUNCH_PLIST" || true
    launchctl load "$LAUNCH_PLIST" && echo "Service restarted via launchctl." || echo "Failed to restart via launchctl. You may need to run the installer script to recreate the plist."
    exit 0
  fi
fi

# 3) Try to restart via sc (Windows uses PowerShell script instead) - skip here

# 4) Fallback: attempt to relaunch the packaged app in headless mode (if present)
APP_EXEC="${ROOT_DIR}/dist/linux-unpacked/labmonitor-agent"
if [ -x "$APP_EXEC" ]; then
  echo "Launching agent executable directly: ${APP_EXEC} --headless"
  # Try to stop any existing instances gracefully
  pkill -f "$APP_EXEC" || true
  nohup "$APP_EXEC" --headless >/dev/null 2>&1 &
  echo "Agent launched (background)."
  exit 0
fi

# If we reach here, we couldn't restart. Inform the user how to restart manually.
cat <<EOF
Could not automatically detect and restart the LabMonitor Agent service.
Please restart the agent manually.

On Linux (systemd):
  sudo systemctl restart labmonitor-agent

On macOS (user LaunchAgent):
  launchctl unload ~/Library/LaunchAgents/com.labmonitor.agent.plist
  launchctl load ~/Library/LaunchAgents/com.labmonitor.agent.plist

On Windows (PowerShell as Administrator):
  Open an elevated PowerShell and run the provided PowerShell helper script:
  .\scripts\set-backend.ps1 -BackendUrl '${BACKEND_URL}' -RestartService

EOF

exit 0
