#!/bin/bash

# Get the absolute path to the script's directory
SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" &> /dev/null && pwd)

# Name of the service (must be unique)
PLIST_LABEL="com.labmonitor.agent"
PLIST_FILENAME="${PLIST_LABEL}.plist"

# Path for user-specific LaunchAgents
LAUNCH_AGENTS_DIR="${HOME}/Library/LaunchAgents"
PLIST_PATH="${LAUNCH_AGENTS_DIR}/${PLIST_FILENAME}"

# Path to the agent's executable
# On macOS, the executable is inside the .app bundle
APP_BUNDLE_NAME="LabMonitorAgent.app"
APP_PATH="${SCRIPT_DIR}/dist/mac/${APP_BUNDLE_NAME}"
EXECUTABLE_PATH="${APP_PATH}/Contents/MacOS/LabMonitorAgent"

if [ ! -d "$APP_PATH" ]; then
    echo "Error: Agent application not found at ${APP_PATH}" >&2
    echo "Please build the agent first using 'npm run build:mac'" >&2
    exit 1
fi

echo "--- LabMonitor Agent Service Installer for macOS ---"

# Ensure LaunchAgents directory exists
mkdir -p "${LAUNCH_AGENTS_DIR}"

# Unload any existing service to ensure a clean install
if [ -f "$PLIST_PATH" ]; then
    echo "Found existing service. Unloading it first..."
    launchctl unload "$PLIST_PATH"
fi

# Create the .plist file for launchd
echo "Creating launchd service file at ${PLIST_PATH}..."

cat > "$PLIST_PATH" << EOL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${PLIST_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${EXECUTABLE_PATH}</string>
        <string>--headless</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>${HOME}/.labmonitor-agent.log</string>
    <key>StandardErrorPath</key>
    <string>${HOME}/.labmonitor-agent.error.log</string>
</dict>
</plist>
EOL

# Set correct permissions
chmod 644 "$PLIST_PATH"

# Load the service
echo "Loading and starting the service..."
launchctl load "$PLIST_PATH"

# Check if it's running
if launchctl list | grep -q "${PLIST_LABEL}"; then
    echo "✅ LabMonitor Agent service has been installed and started successfully!"
    echo "The agent will now run automatically whenever you log in."
else
    echo "❌ Service failed to start. Please check for errors in the log files:"
    echo "   ${HOME}/.labmonitor-agent.log"
    echo "   ${HOME}/.labmonitor-agent.error.log"
fi
