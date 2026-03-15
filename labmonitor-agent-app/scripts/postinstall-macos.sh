#!/bin/bash
# Post-install script for macOS PKG installer
# Automatically installs LabMonitor Agent as LaunchDaemon (system-wide service)

set -e

APP_NAME="LabMonitor Agent"
DAEMON_LABEL="com.labmonitor.agent"
DAEMON_PLIST="/Library/LaunchDaemons/$DAEMON_LABEL.plist"
APP_PATH="/Applications/$APP_NAME.app"
EXECUTABLE="$APP_PATH/Contents/MacOS/LabMonitor Agent"
LOG_DIR="/Library/Logs/LabMonitor"

echo "==================================="
echo "LabMonitor Agent Post-Install (macOS)"
echo "==================================="

# Check if running as root
if [ "$EUID" -ne 0 ]; then
  echo "❌ This script must be run as root"
  exit 1
fi

# Create log directory
echo "📁 Creating log directory..."
mkdir -p "$LOG_DIR"
chmod 755 "$LOG_DIR"

# Create LaunchDaemon plist (system-wide, runs at boot)
echo "📝 Creating LaunchDaemon..."
cat > "$DAEMON_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$DAEMON_LABEL</string>
    
    <key>ProgramArguments</key>
    <array>
        <string>$EXECUTABLE</string>
        <string>--headless</string>
    </array>
    
    <key>RunAtLoad</key>
    <true/>
    
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
        <key>Crashed</key>
        <true/>
    </dict>
    
    <key>ProcessType</key>
    <string>Background</string>
    
    <key>StandardOutPath</key>
    <string>$LOG_DIR/agent.log</string>
    
    <key>StandardErrorPath</key>
    <string>$LOG_DIR/agent-error.log</string>
    
    <key>EnvironmentVariables</key>
    <dict>
        <key>NODE_ENV</key>
        <string>production</string>
    </dict>
    
    <key>ThrottleInterval</key>
    <integer>10</integer>
    
    <key>WorkingDirectory</key>
    <string>$APP_PATH/Contents/Resources</string>
</dict>
</plist>
EOF

# Set permissions
echo "🔒 Setting permissions..."
chmod 644 "$DAEMON_PLIST"
chown root:wheel "$DAEMON_PLIST"

# Load the daemon
echo "🚀 Loading LaunchDaemon..."
launchctl unload "$DAEMON_PLIST" 2>/dev/null || true
launchctl load -w "$DAEMON_PLIST"

# Wait and check status
sleep 2
if launchctl list | grep -q "$DAEMON_LABEL"; then
  echo "✅ LabMonitor Agent daemon loaded successfully!"
else
  echo "⚠️ Daemon loaded but may need configuration"
fi

echo ""
echo "==================================="
echo "Installation Complete!"
echo "==================================="
echo ""
echo "The agent is now running as a system daemon."
echo "It will automatically start at boot (before user login)."
echo ""
echo "Useful commands:"
echo "  sudo launchctl list | grep labmonitor      - Check status"
echo "  sudo launchctl unload $DAEMON_PLIST        - Stop daemon"
echo "  sudo launchctl load -w $DAEMON_PLIST       - Start daemon"
echo "  tail -f $LOG_DIR/agent.log                 - View logs"
echo ""

exit 0
