#!/bin/bash
# kill-agents.sh — Stop all running LabMonitor Electron agent instances
# Usage: bash scripts/kill-agents.sh

echo "🔍 Checking for running LabMonitor Agent processes..."

# 1. Unload LaunchAgent if loaded (prevents auto-respawn)
PLIST="$HOME/Library/LaunchAgents/com.labmonitor.agent.plist"
if launchctl list 2>/dev/null | grep -q "com.labmonitor.agent"; then
  echo "⏹  Disabling LaunchAgent (KeepAlive auto-restart)..."
  launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null
  launchctl unload -w "$PLIST" 2>/dev/null
  echo "   LaunchAgent disabled."
fi

# 2. Kill Node.js watchdog/launcher processes spawning Electron
node_pids=$(ps -eo pid,ppid,args 2>/dev/null \
  | grep "node.*labmonitor-agent\|node.*watchdog\|node.*electron" \
  | grep -v grep \
  | awk '{print $1}')

if [ -n "$node_pids" ]; then
  echo "⏹  Killing Node.js watchdog processes..."
  for pid in $node_pids; do
    kill -9 "$pid" 2>/dev/null
  done
fi

# 3. Kill all Electron processes (children first via reverse sort)
sleep 1
electron_pids=$(ps -eo pid,args 2>/dev/null \
  | grep "Electron" \
  | grep -v grep \
  | awk '{print $1}' \
  | sort -rn)

count=$(echo "$electron_pids" | grep -c '[0-9]')

if [ "$count" -eq 0 ]; then
  echo "✅ No Electron agent processes found."
  exit 0
fi

echo "⏹  Killing $count Electron processes..."
for pid in $electron_pids; do
  kill -9 "$pid" 2>/dev/null
done

# 4. Verify
sleep 2
remaining=$(ps -eo pid,comm 2>/dev/null | grep "Electron" | grep -v grep | wc -l | tr -d ' ')

if [ "$remaining" -eq 0 ]; then
  echo "✅ All agent processes stopped successfully."
else
  echo "⚠️  $remaining processes still running. Run this script again."
fi

echo ""
echo "ℹ️  To re-enable auto-start later, run:"
echo "   launchctl load $PLIST"
