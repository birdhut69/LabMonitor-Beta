#!/bin/bash
# Installer postinstall script for Linux packages
# Copies systemd unit and enables the service
set -e
PREFIX="/opt/labmonitor/agent"
UNIT_SRC="$PWD/systemd/labmonitor-watchdog.service"
UNIT_DST="/etc/systemd/system/labmonitor-watchdog.service"
mkdir -p "$PREFIX"
cp -f "$UNIT_SRC" "$PREFIX/"
cp -f "$UNIT_SRC" "$UNIT_DST"
chmod 644 "$UNIT_DST"
# Reload systemd and enable/start the service
systemctl daemon-reload
systemctl enable --now labmonitor-watchdog.service || true
# Attempt programmatic install via bundled script
if [ -x "/usr/bin/node" ]; then
  /usr/bin/node "$PREFIX/scripts/service.js" install || true
elif command -v node >/dev/null 2>&1; then
  node "$PREFIX/scripts/service.js" install || true
fi
