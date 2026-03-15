#!/bin/bash
# Installer postinstall script for macOS packages
# Copies launchd plist to /Library/LaunchDaemons and loads it
set -e
PREFIX="/Library/LabMonitor/agent"
PLIST_SRC="$PWD/launchd/labmonitor-watchdog.plist"
PLIST_DST="/Library/LaunchDaemons/com.labmonitor.agent.watchdog.plist"
mkdir -p "$PREFIX"
cp -f "$PLIST_SRC" "$PREFIX/"
# Adjust ProgramArguments path to installed location if necessary
cp -f "$PLIST_SRC" "$PLIST_DST"
chown root:wheel "$PLIST_DST"
chmod 644 "$PLIST_DST"
# Load the daemon
launchctl unload "$PLIST_DST" 2>/dev/null || true
launchctl load -w "$PLIST_DST"
# Run programmatic installer if available
if [ -x "/usr/local/bin/node" ]; then
  /usr/local/bin/node "$PREFIX/scripts/service.js" install || true
elif command -v node >/dev/null 2>&1; then
  node "$PREFIX/scripts/service.js" install || true
fi
