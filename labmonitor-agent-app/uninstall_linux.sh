#!/bin/bash
# Uninstall script for LabMonitor Agent on Linux (systemd)

SERVICE_NAME=labmonitor-agent
APP_INSTALL_DIR="/opt/labmonitor-agent"
LOG_DIR="/var/log/labmonitor"

if [[ $EUID -ne 0 ]]; then
   echo "ERROR: This script must be run as root (use sudo)"
   exit 1
fi

echo "Stopping service..."
systemctl stop "$SERVICE_NAME" 2>/dev/null || true
systemctl disable "$SERVICE_NAME" 2>/dev/null || true

echo "Removing service file..."
SERVICE_FILE="/etc/systemd/system/$SERVICE_NAME.service"
if [ -f "$SERVICE_FILE" ]; then
  rm -f "$SERVICE_FILE"
  systemctl daemon-reload
fi

echo "Removing files..."
rm -rf "$APP_INSTALL_DIR" || true
rm -rf "$LOG_DIR" || true

# Remove skip_signature marker
if [ -f "/etc/labmonitor/skip_signature" ]; then
    echo "Removing /etc/labmonitor/skip_signature"
    rm -f /etc/labmonitor/skip_signature || true
fi

# Remove /etc/labmonitor if empty
if [ -d "/etc/labmonitor" ] && [ -z "$(ls -A /etc/labmonitor)" ]; then
    rmdir /etc/labmonitor || true
fi

echo "Uninstall complete."
