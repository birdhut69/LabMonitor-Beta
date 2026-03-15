#!/bin/bash
# Post-remove script for Linux (DEB/RPM packages)
# Removes LabMonitor Agent systemd service

set -e

SERVICE_NAME="labmonitor-agent"
SERVICE_FILE="/etc/systemd/system/$SERVICE_NAME.service"

echo "==================================="
echo "LabMonitor Agent Post-Remove"
echo "==================================="

# Check if running as root
if [ "$EUID" -ne 0 ]; then
  echo "❌ This script must be run as root"
  exit 1
fi

# Stop service if running
if systemctl is-active --quiet "$SERVICE_NAME"; then
  echo "🛑 Stopping service..."
  systemctl stop "$SERVICE_NAME"
fi

# Disable service
if systemctl is-enabled --quiet "$SERVICE_NAME" 2>/dev/null; then
  echo "📝 Disabling service..."
  systemctl disable "$SERVICE_NAME"
fi

# Remove service file
if [ -f "$SERVICE_FILE" ]; then
  echo "🗑️  Removing service file..."
  rm -f "$SERVICE_FILE"
fi

# Reload systemd
echo "🔄 Reloading systemd..."
systemctl daemon-reload

echo "✅ LabMonitor Agent service removed successfully"
echo ""

exit 0
