#!/usr/bin/env bash
# Helper to rebuild native electron modules for the target Electron ABI
# Usage: sudo ./rebuild-native.sh <electron-version> (e.g. 25.0.0)
set -euo pipefail
if [ "$EUID" -eq 0 ]; then
  echo "Do not run as root; run as normal user using your development account." >&2
fi
if [ -z "${1-}" ]; then
  echo "Usage: $0 <electron-version>" >&2
  echo "Example: $0 25.0.0" >&2
  exit 2
fi
ELECTRON_VER="$1"

if ! command -v npx >/dev/null 2>&1; then
  echo "npx is required. Install Node.js (npm) before running." >&2
  exit 1
fi

# Install electron-rebuild if not present
if ! npx -y electron-rebuild --version >/dev/null 2>&1; then
  echo "Installing electron-rebuild locally..."
  npm install --no-save --no-audit electron-rebuild@latest
fi

# Run rebuild for common native modules (uiohook-napi/iohook)
npx electron-rebuild -v "$ELECTRON_VER" -f -w uiohook-napi || true
npx electron-rebuild -v "$ELECTRON_VER" -f -w iohook || true

# Also run npm rebuild as fallback
npm rebuild --runtime=electron --target="$ELECTRON_VER" || true

echo "Native rebuild attempts finished. Package the app with electron-builder after this step."
