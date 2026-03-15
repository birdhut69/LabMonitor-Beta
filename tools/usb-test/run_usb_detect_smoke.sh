#!/bin/bash
# Simple smoke test for USB detection on macOS/Linux/Windows (via WSL)
# Usage: ./run_usb_detect_smoke.sh

set -e
echo "Running USB detection smoke test..."

if [[ "$OSTYPE" == "darwin"* ]]; then
  echo "Platform: macOS"
  echo "-> diskutil list"
  diskutil list | sed -n '1,200p'
  echo
  echo "-> diskutil info for external disks (if any)"
  # Look for /dev/diskN occurrences
  for d in $(diskutil list | awk '/\/dev\/disk/ {print $1}' | uniq); do
    info=$(diskutil info "$d" 2>/dev/null || true)
    if echo "$info" | grep -iq "external"; then
      echo "Found external device: $d"
      echo "$info" | sed -n '1,200p'
    fi
  done
elif [[ "$OSTYPE" == "linux-gnu"* ]]; then
  echo "Platform: Linux"
  lsblk -o NAME,RM,MOUNTPOINT -P || true
else
  echo "Platform: $OSTYPE (attempting Windows commands if available)"
  if command -v wmic >/dev/null 2>&1; then
    wmic logicaldisk where drivetype=2 get DeviceID,VolumeName /format:csv || true
  else
    echo "wmic not available"
  fi
fi

echo "Smoke test complete."