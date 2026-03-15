#!/bin/bash

# Check if running as root
if [ "$(id -u)" -ne 0 ]; then
  echo "This script must be run as root. Please use sudo." >&2
  exit 1
fi

# Get the absolute path to the script's directory
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" &> /dev/null && pwd)

# Name of the service
SERVICE_NAME="labmonitor-agent"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

# Path to the agent's executable
# The executable is often inside the dist/linux-unpacked folder after build
APP_EXECUTABLE_NAME="labmonitor-agent"
APP_PATH="${SCRIPT_DIR}/dist/linux-unpacked/${APP_EXECUTABLE_NAME}"

if [ ! -f "$APP_PATH" ]; then
    echo "Error: Agent executable not found at ${APP_PATH}" >&2
    echo "Please build the agent first using 'npm run build:linux'" >&2
    exit 1
fi

# Get the username of the user who ran sudo
# This is to run the Electron app as a user, not as root
SUDO_USER=${SUDO_USER:-$(whoami)}

echo "--- LabMonitor Agent Service Installer for Linux ---"

# Stop any existing service
if systemctl is-active --quiet ${SERVICE_NAME}; then
    echo "Stopping existing service..."
    systemctl stop ${SERVICE_NAME}
fi
if systemctl is-enabled --quiet ${SERVICE_NAME}; then
    echo "Disabling existing service..."
    systemctl disable ${SERVICE_NAME}
fi

# Create systemd service file
echo "Creating systemd service file at ${SERVICE_FILE}..."

cat > ${SERVICE_FILE} << EOL
[Unit]
Description=LabMonitor Agent
After=network.target

[Service]
Type=simple
User=${SUDO_USER}
ExecStart=${APP_PATH} --headless
Restart=on-failure
RestartSec=5

# Recommended for Electron apps
Environment=DISPLAY=:0

[Install]
WantedBy=multi-user.target
EOL

# Reload systemd, enable and start the service

echo "Reloading systemd daemon..."
systemctl daemon-reload

echo "Enabling service to start on boot..."
systemctl enable ${SERVICE_NAME}


echo "Starting service..."
systemctl start ${SERVICE_NAME}

# Check status
if systemctl is-active --quiet ${SERVICE_NAME}; then
    echo "✅ LabMonitor Agent service has been installed and started successfully!"
    echo "The agent will now run automatically on system boot."
else
    echo "❌ Service failed to start. Please check the status using:"
    echo "   sudo systemctl status ${SERVICE_NAME}"
    echo "   journalctl -u ${SERVICE_NAME}"
fi
