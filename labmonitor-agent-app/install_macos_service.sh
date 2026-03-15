#!/bin/bash
# LabMonitor Agent macOS Service Installer
# This script installs the LabMonitor Agent as a macOS LaunchAgent

echo "========================================"
echo "LabMonitor Agent Service Installer"
echo "========================================"

# Check if running as root (not required for LaunchAgent, but good to check)
if [[ $EUID -eq 0 ]]; then
   echo "WARNING: Running as root. LaunchAgents should be installed for the current user."
   echo "Continuing anyway..."
fi

# Get the directory where this script is located
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$SCRIPT_DIR/../dist/mac/LabMonitor Agent.app"
SERVICE_NAME="com.labmonitor.agent"
PLIST_NAME="com.labmonitor.agent.plist"
LAUNCH_AGENTS_DIR="$HOME/Library/LaunchAgents"

echo "Installing LabMonitor Agent as macOS LaunchAgent..."
echo "App Directory: $APP_DIR"

# Check if the app directory exists
if [ ! -d "$APP_DIR" ]; then
    echo "ERROR: Application directory not found: $APP_DIR"
    echo "Please build the application first using: npm run build:mac"
    exit 1
fi

# Check if the main executable exists
if [ ! -f "$APP_DIR/Contents/MacOS/LabMonitor Agent" ]; then
    echo "ERROR: Main executable not found: $APP_DIR/Contents/MacOS/LabMonitor Agent"
    exit 1
fi

# Create LaunchAgents directory if it doesn't exist
mkdir -p "$LAUNCH_AGENTS_DIR"

# Stop existing service if it's running
echo "Stopping existing service if running..."
launchctl unload "$LAUNCH_AGENTS_DIR/$PLIST_NAME" 2>/dev/null || true

# Create the plist file
echo "Creating LaunchAgent plist..."
cat > "$LAUNCH_AGENTS_DIR/$PLIST_NAME" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$SERVICE_NAME</string>
    <key>ProgramArguments</key>
    <array>
        <string>$APP_DIR/Contents/MacOS/LabMonitor Agent</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ProcessType</key>
    <string>Background</string>
    <key>StandardOutPath</key>
    <string>$HOME/Library/Logs/LabMonitor/agent.log</string>
    <key>StandardErrorPath</key>
    <string>$HOME/Library/Logs/LabMonitor/agent-error.log</string>
    <key>WorkingDirectory</key>
    <string>$APP_DIR/Contents/Resources</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    </dict>
</dict>
</plist>
EOF

# Set proper permissions
chmod 644 "$LAUNCH_AGENTS_DIR/$PLIST_NAME"

# Create log directory
mkdir -p "$HOME/Library/Logs/LabMonitor"

# Load the service
echo "Loading LaunchAgent..."
launchctl load "$LAUNCH_AGENTS_DIR/$PLIST_NAME"

if [ $? -eq 0 ]; then
    echo "Service loaded successfully"
else
    echo "WARNING: Failed to load LaunchAgent"
    echo "You may need to load it manually using: launchctl load $LAUNCH_AGENTS_DIR/$PLIST_NAME"
fi

# Compute and write ASAR SHA256
echo "Computing ASAR SHA256..."
NODE_BIN=$(which node || true)
if [ -f "$SCRIPT_DIR/asar.sha256" ]; then
    echo "Found bundled asar.sha256, copying to /etc/labmonitor/asar.sha256"
    sudo mkdir -p /etc/labmonitor || true
    sudo cp "$SCRIPT_DIR/asar.sha256" /etc/labmonitor/asar.sha256
    sudo chmod 600 /etc/labmonitor/asar.sha256 || true
    sudo chown root:wheel /etc/labmonitor/asar.sha256 || true
else
    if [ -z "$NODE_BIN" ]; then
        echo "Node not found in PATH; please run scripts/write_asar_hash.js manually with node"
    else
        "$NODE_BIN" "$SCRIPT_DIR/scripts/write_asar_hash.js" "$APP_DIR/Contents/Resources/app.asar" || echo "Failed to write ASAR hash via node script"
    fi
fi

# Optionally create a skip-signature marker so beta installs can bypass signature checks
SKIP_MARKER_PATH="$SCRIPT_DIR/skip_signature"
if [ -f "$SKIP_MARKER_PATH" ]; then
    echo "Found bundled skip_signature marker, copying to /etc/labmonitor/skip_signature"
    sudo mkdir -p /etc/labmonitor || true
    sudo cp "$SKIP_MARKER_PATH" /etc/labmonitor/skip_signature
    sudo chmod 600 /etc/labmonitor/skip_signature || true
    sudo chown root:wheel /etc/labmonitor/skip_signature || true
elif [ "$LABMONITOR_INSTALL_SKIP_SIGNATURE" = "true" ]; then
    echo "LABMONITOR_INSTALL_SKIP_SIGNATURE is true — creating /etc/labmonitor/skip_signature marker"
    sudo mkdir -p /etc/labmonitor || true
    echo "beta" | sudo tee /etc/labmonitor/skip_signature > /dev/null
    sudo chmod 600 /etc/labmonitor/skip_signature || true
    sudo chown root:wheel /etc/labmonitor/skip_signature || true
fi

# Create Applications symlink if it doesn't exist
if [ ! -L "/Applications/LabMonitor Agent.app" ] && [ ! -d "/Applications/LabMonitor Agent.app" ]; then
    echo "Creating Applications symlink..."
    sudo ln -sf "$APP_DIR" "/Applications/LabMonitor Agent.app"
fi

echo "========================================"
echo "Installation Complete!"
echo "========================================"
echo "Service Name: $SERVICE_NAME"
echo "Plist File: $LAUNCH_AGENTS_DIR/$PLIST_NAME"
echo "Status: Installed and Loaded"
echo ""
echo "The service will start automatically on system boot."
echo "You can manage it through Activity Monitor or the LabMonitor Agent UI."
echo ""
echo "To uninstall, run: launchctl unload $LAUNCH_AGENTS_DIR/$PLIST_NAME"
echo ""

# Test the service
echo "Testing service..."
sleep 2
if launchctl list | grep -q "$SERVICE_NAME"; then
    echo "✓ Service is running"
else
    echo "⚠ Service may not be running properly"
fi
