#!/bin/bash

# Stop the service
launchctl unload ~/Library/LaunchAgents/com.labmonitor.agent.plist
rm -f ~/Library/LaunchAgents/com.labmonitor.agent.plist

# Kill any running agent processes
pkill -f "LabMonitorAgent"

# Remove the application
# The path might need adjustment depending on where the app is installed.
# Assuming it's in /Applications for macOS
rm -rf "/Applications/LabMonitorAgent.app"
# Remove skip_signature marker if present
if [ -f "/etc/labmonitor/skip_signature" ]; then
	echo "Removing /etc/labmonitor/skip_signature marker"
	sudo rm -f /etc/labmonitor/skip_signature || true
fi

# Optionally remove /etc/labmonitor if empty
if [ -d "/etc/labmonitor" ] && [ -z "$(ls -A /etc/labmonitor)" ]; then
	sudo rmdir /etc/labmonitor || true
fi

echo "LabMonitor Agent uninstalled."