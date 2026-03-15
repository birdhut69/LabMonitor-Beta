#!/bin/bash
# Post-install script for Linux (DEB/RPM packages)
# Automatically installs and enables LabMonitor Agent as systemd service

set -e

APP_NAME="labmonitor-agent"
SERVICE_NAME="labmonitor-agent"
INSTALL_DIR="/opt/LabMonitor Agent"
EXECUTABLE="$INSTALL_DIR/labmonitor-agent"
SERVICE_FILE="/etc/systemd/system/$SERVICE_NAME.service"
USER_NAME="labmonitor"

echo "==================================="
echo "LabMonitor Agent Post-Install"
echo "==================================="

# Check if running as root
if [ "$EUID" -ne 0 ]; then
  echo "❌ This script must be run as root"
  exit 1
fi

# Create service user if doesn't exist
if ! id "$USER_NAME" &>/dev/null; then
  echo "📝 Creating service user: $USER_NAME"
  useradd -r -s /bin/false -d /var/lib/labmonitor -m "$USER_NAME"
fi

# Create service file
echo "📝 Creating systemd service..."
cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=LabMonitor Agent - Device Monitoring and Management
Documentation=https://github.com/abhayjadhav-dev/Lab-Monitoring
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$USER_NAME
Group=$USER_NAME
ExecStart=$EXECUTABLE --headless
Restart=always
RestartSec=10
StandardOutput=journal
StandardError=journal

# Security hardening
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/labmonitor

# Resource limits
LimitNOFILE=65536
LimitNPROC=512

# Environment
Environment="NODE_ENV=production"
Environment="ELECTRON_DISABLE_GPU=1"

[Install]
WantedBy=multi-user.target
EOF

# Set permissions
echo "🔒 Setting permissions..."
chmod 644 "$SERVICE_FILE"
chown -R "$USER_NAME:$USER_NAME" /var/lib/labmonitor

# Reload systemd
echo "🔄 Reloading systemd..."
systemctl daemon-reload

# Enable service
echo "✅ Enabling service..."
systemctl enable "$SERVICE_NAME"

# Start service
echo "🚀 Starting service..."
systemctl start "$SERVICE_NAME"

# Check status
sleep 2
if systemctl is-active --quiet "$SERVICE_NAME"; then
  echo "✅ LabMonitor Agent service started successfully!"
  echo ""
  echo "Service status: systemctl status $SERVICE_NAME"
  echo "Service logs: journalctl -u $SERVICE_NAME -f"
else
  echo "⚠️ Service started but may need configuration"
  echo "Check logs: journalctl -u $SERVICE_NAME -n 50"
fi

echo ""
echo "==================================="
echo "Installation Complete!"
echo "==================================="
echo ""
echo "The agent is now running as a system service."
echo "It will automatically start on boot."
echo ""
echo "Useful commands:"
echo "  systemctl status $SERVICE_NAME   - Check status"
echo "  systemctl stop $SERVICE_NAME     - Stop service"
echo "  systemctl start $SERVICE_NAME    - Start service"
echo "  systemctl restart $SERVICE_NAME  - Restart service"
echo "  journalctl -u $SERVICE_NAME -f   - View logs"
echo ""

exit 0
