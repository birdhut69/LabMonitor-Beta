#!/bin/bash
# LabMonitor Agent Linux Service Installer
# This script installs the LabMonitor Agent as a systemd service

echo "========================================"
echo "LabMonitor Agent Service Installer"
echo "========================================"

# Check if running as root
if [[ $EUID -ne 0 ]]; then
   echo "ERROR: This script must be run as root (use sudo)"
   exit 1
fi

# Get the directory where this script is located
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$SCRIPT_DIR/../dist/linux-unpacked"
SERVICE_NAME="labmonitor-agent"
SERVICE_FILE="/etc/systemd/system/$SERVICE_NAME.service"
USER="labmonitor"

echo "Installing LabMonitor Agent as systemd service..."
echo "App Directory: $APP_DIR"

# Check if the app directory exists
if [ ! -d "$APP_DIR" ]; then
    echo "ERROR: Application directory not found: $APP_DIR"
    echo "Please build the application first using: npm run build:linux"
    exit 1
fi

# Check if the main executable exists
if [ ! -f "$APP_DIR/labmonitor-agent" ]; then
    echo "ERROR: Main executable not found: $APP_DIR/labmonitor-agent"
    exit 1
fi

# Create labmonitor user if it doesn't exist
if ! id "$USER" &>/dev/null; then
    echo "Creating user: $USER"
    useradd --system --shell /bin/false --home-dir /var/lib/labmonitor --create-home "$USER"
fi

# Create application directory
APP_INSTALL_DIR="/opt/labmonitor-agent"
echo "Installing application to: $APP_INSTALL_DIR"
mkdir -p "$APP_INSTALL_DIR"
cp -r "$APP_DIR"/* "$APP_INSTALL_DIR/"
chown -R "$USER:$USER" "$APP_INSTALL_DIR"
chmod +x "$APP_INSTALL_DIR/labmonitor-agent"

# Create log directory
LOG_DIR="/var/log/labmonitor"
mkdir -p "$LOG_DIR"
chown "$USER:$USER" "$LOG_DIR"

# Stop existing service if it's running
echo "Stopping existing service if running..."
systemctl stop "$SERVICE_NAME" 2>/dev/null || true

# Create the systemd service file
echo "Creating systemd service file..."
cat > "$SERVICE_FILE" << EOF
[Unit]
Description=LabMonitor Agent - Device Management Service (LAN-Only)
Documentation=https://github.com/labmonitor/labmonitor-agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$USER
Group=$USER
WorkingDirectory=$APP_INSTALL_DIR
ExecStart=$APP_INSTALL_DIR/labmonitor-agent
ExecReload=/bin/kill -HUP \$MAINPID
Restart=always
RestartSec=5
StartLimitIntervalSec=0
StandardOutput=journal
StandardError=journal
SyslogIdentifier=labmonitor-agent
TimeoutStopSec=30

# Security settings
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$LOG_DIR /var/lib/labmonitor /etc/labmonitor

# Resource limits
LimitNOFILE=65536
LimitNPROC=4096

# Environment — production + LAN-only
Environment=NODE_ENV=production
Environment=ELECTRON_IS_DEV=0
Environment=FORCE_LAN_ONLY=true
Environment=ELECTRON_NO_ATTACH_CONSOLE=1

[Install]
WantedBy=multi-user.target
EOF

# Set proper permissions
chmod 644 "$SERVICE_FILE"

# Reload systemd and enable the service
echo "Reloading systemd and enabling service..."
systemctl daemon-reload
systemctl enable "$SERVICE_NAME"

# Create config directory and file if not present
CONFIG_DIR="/etc/labmonitor"
mkdir -p "$CONFIG_DIR"
if [ ! -f "$CONFIG_DIR/backend.json" ]; then
    # Check for bundled config
    if [ -f "$SCRIPT_DIR/config/backend.json" ]; then
        echo "Using bundled backend config..."
        cp "$SCRIPT_DIR/config/backend.json" "$CONFIG_DIR/backend.json"
    elif [ -f "$SCRIPT_DIR/backend.json" ]; then
        cp "$SCRIPT_DIR/backend.json" "$CONFIG_DIR/backend.json"
    else
        echo "Creating default backend config..."
        cat > "$CONFIG_DIR/backend.json" << CFGEOF
{
  "backendUrl": "http://127.0.0.1:4000",
  "sfuUrl": "http://127.0.0.1:4002",
  "labName": "Computer Lab",
  "offlineMode": true,
  "forceLanOnly": true
}
CFGEOF
    fi
    chown "$USER:$USER" "$CONFIG_DIR/backend.json"
    chmod 644 "$CONFIG_DIR/backend.json"
    echo "  Config created: $CONFIG_DIR/backend.json"
    echo "  IMPORTANT: Edit backendUrl to match your server IP!"
fi

# Start the service
echo "Starting service..."
systemctl start "$SERVICE_NAME"

if systemctl is-active --quiet "$SERVICE_NAME"; then
    echo "Service started successfully"
else
    echo "WARNING: Service failed to start"
    echo "Check status with: systemctl status $SERVICE_NAME"
    echo "Check logs with: journalctl -u $SERVICE_NAME -f"
fi

# Compute and write ASAR SHA256 to /etc/labmonitor/asar.sha256
echo "Computing ASAR SHA256..."
NODE_BIN=$(which node || true)
# If an asar.sha256 is bundled alongside the installer, use it
if [ -f "$SCRIPT_DIR/asar.sha256" ]; then
    echo "Found bundled asar.sha256, copying to /etc/labmonitor/asar.sha256"
    cp "$SCRIPT_DIR/asar.sha256" /etc/labmonitor/asar.sha256
    chmod 600 /etc/labmonitor/asar.sha256 || true
    chown root:root /etc/labmonitor/asar.sha256 || true
else
    if [ -z "$NODE_BIN" ]; then
        echo "Node not found in PATH; please run scripts/write_asar_hash.js manually with node"
    else
        "$NODE_BIN" "$SCRIPT_DIR/scripts/write_asar_hash.js" "$APP_INSTALL_DIR/resources/app.asar" || echo "Failed to write ASAR hash via node script"
    fi
fi


# Optionally create a skip-signature marker to allow beta installs to bypass code signature enforcement
SKIP_MARKER_PATH="$SCRIPT_DIR/skip_signature"
if [ -f "$SKIP_MARKER_PATH" ]; then
    echo "Found bundled skip_signature marker, copying to /etc/labmonitor/skip_signature"
    mkdir -p /etc/labmonitor || true
    cp "$SKIP_MARKER_PATH" /etc/labmonitor/skip_signature
    chmod 600 /etc/labmonitor/skip_signature || true
    chown root:root /etc/labmonitor/skip_signature || true
elif [ "$LABMONITOR_INSTALL_SKIP_SIGNATURE" = "true" ]; then
    echo "LABMONITOR_INSTALL_SKIP_SIGNATURE is true — creating /etc/labmonitor/skip_signature marker"
    mkdir -p /etc/labmonitor || true
    echo "beta" > /etc/labmonitor/skip_signature
    chmod 600 /etc/labmonitor/skip_signature || true
    chown root:root /etc/labmonitor/skip_signature || true
fi
# Create desktop file for GUI
DESKTOP_FILE="/usr/share/applications/labmonitor-agent.desktop"
echo "Creating desktop file..."
cat > "$DESKTOP_FILE" << EOF
[Desktop Entry]
Version=1.0
Type=Application
Name=LabMonitor Agent
Comment=LabMonitor Device Management Agent
Exec=$APP_INSTALL_DIR/labmonitor-agent
Icon=labmonitor-agent
Terminal=false
Categories=System;Monitor;
StartupNotify=true
EOF

chmod 644 "$DESKTOP_FILE"

echo "========================================"
echo "Installation Complete!"
echo "========================================"
echo "Service Name: $SERVICE_NAME"
echo "Service File: $SERVICE_FILE"
echo "Install Directory: $APP_INSTALL_DIR"
echo "Log Directory: $LOG_DIR"
echo "Status: Installed and Started"
echo ""
echo "The service will start automatically on system boot."
echo "You can manage it using:"
echo "  systemctl start $SERVICE_NAME"
echo "  systemctl stop $SERVICE_NAME"
echo "  systemctl restart $SERVICE_NAME"
echo "  systemctl status $SERVICE_NAME"
echo ""
echo "View logs with: journalctl -u $SERVICE_NAME -f"
echo ""

# Show service status
echo "Current service status:"
systemctl status "$SERVICE_NAME" --no-pager -l
