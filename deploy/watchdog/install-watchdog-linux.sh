#!/usr/bin/env bash
# Installs agent and watchdog under /opt/labmonitor-agent-app and enables systemd service
set -euo pipefail
APP_DIR="/opt/labmonitor-agent-app"
SERVICE_FILE="/etc/systemd/system/labmonitor-watchdog.service"

if [ "$EUID" -ne 0 ]; then
  echo "Run as root: sudo $0" >&2
  exit 2
fi

mkdir -p "$APP_DIR"
SRC_DIR="$(pwd)/labmonitor-agent-app"

cp -a "$SRC_DIR"/* "$APP_DIR/"

# Create dedicated system user if it doesn't exist
if ! id -u labmonitor >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin labmonitor || true
fi

# Make /var/lib/labmonitor for runtime state (heartbeats, signals)
STATE_DIR="/var/lib/labmonitor"
mkdir -p "$STATE_DIR"
chown root:labmonitor "$STATE_DIR"
chmod 0750 "$STATE_DIR"

# Secure application files: owned by root, readable/executable by service user
chown -R root:root "$APP_DIR"
find "$APP_DIR" -type d -exec chmod 0755 {} +
find "$APP_DIR" -type f -exec chmod 0644 {} +

# Make known executables readable and executable
if [ -f "$APP_DIR/agent-watchdog.js" ]; then
  chmod 0755 "$APP_DIR/agent-watchdog.js"
fi

# Try to apply ACLs to prevent non-root edits (best-effort)
if command -v setfacl >/dev/null 2>&1; then
  setfacl -R -m u:labmonitor:rx "$APP_DIR" || true
  setfacl -R -m g::r,o::r "$APP_DIR" || true
  setfacl -d -m u::rwx "$APP_DIR" || true
fi

# Optionally set immutable bit for critical files (requires ext filesystem and chattr present)
if command -v chattr >/dev/null 2>&1; then
  # mark installed JS sources read-only as an extra protection; root can undo
  chattr -R +i "$APP_DIR" 2>/dev/null || true
fi

# install systemd unit with sandboxing and limited privileges
mkdir -p /etc/systemd/system
cat > "$SERVICE_FILE" <<'EOF'
[Unit]
Description=LabMonitor Agent Watchdog
After=network.target

[Service]
Type=simple
User=labmonitor
Group=labmonitor
WorkingDirectory=/opt/labmonitor-agent-app
ExecStart=/usr/bin/node /opt/labmonitor-agent-app/agent-watchdog.js
Restart=on-failure
RestartSec=5
LimitNOFILE=4096
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=full
ProtectHome=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
ReadWritePaths=/var/lib/labmonitor

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload

# Install tmpfiles.d entry to ensure state dir exists on boot
TMPFILES_SRC="$(pwd)/labmonitor.conf"
TMPFILES_DEST="/etc/tmpfiles.d/labmonitor.conf"
if [ -f "$TMPFILES_SRC" ]; then
  cp "$TMPFILES_SRC" "$TMPFILES_DEST"
  systemd-tmpfiles --create /etc/tmpfiles.d/labmonitor.conf || true
fi

systemctl enable --now labmonitor-watchdog
systemctl restart labmonitor-watchdog || true

echo "Watchdog installed and started. Check status with: systemctl status labmonitor-watchdog"