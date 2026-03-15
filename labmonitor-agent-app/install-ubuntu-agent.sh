#!/bin/bash
###############################################################################
#  Icywall LockStep Agent — Ubuntu Installer
#  Supports: Ubuntu 20.04 / 22.04 / 24.04 (x64)
#
#  Usage:
#    sudo bash install-ubuntu-agent.sh
#    sudo bash install-ubuntu-agent.sh --server http://192.168.1.100:4000
#    sudo bash install-ubuntu-agent.sh --server http://192.168.1.100:4000 --lab "Room A"
#    sudo bash install-ubuntu-agent.sh --uninstall
#
#  What this script does:
#    1. Installs system dependencies (libfuse2, GTK3, etc.)
#    2. Creates a dedicated 'labmonitor' system user
#    3. Copies the AppImage to /opt/icywall-lockstep/
#    4. Writes backend config (server URL, lab name)
#    5. Installs a systemd service for auto-start on boot
#    6. Installs a watchdog service for self-healing
#    7. Configures udev rules for USB monitoring
#    8. Opens firewall port if UFW is active
#    9. Starts the agent
###############################################################################

set -euo pipefail

# ─────────────────────────── Constants ───────────────────────────
PRODUCT_NAME="Icywall LockStep Agent"
SERVICE_NAME="icywall-agent"
WATCHDOG_SERVICE="icywall-agent-watchdog"
INSTALL_DIR="/opt/icywall-lockstep"
CONFIG_DIR="/etc/icywall-lockstep"
LOG_DIR="/var/log/icywall-lockstep"
DATA_DIR="/var/lib/icywall-lockstep"
RUN_USER="root"                       # Needs root for iptables, process control
APPIMAGE_NAME=""                       # Auto-detected below
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Colors
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'

# ─────────────────────────── Helpers ─────────────────────────────
log()   { echo -e "${GREEN}[✔]${NC} $*"; }
warn()  { echo -e "${YELLOW}[!]${NC} $*"; }
err()   { echo -e "${RED}[✘]${NC} $*"; }
info()  { echo -e "${CYAN}[i]${NC} $*"; }
banner() {
  echo ""
  echo -e "${CYAN}╔══════════════════════════════════════════════════════════════╗${NC}"
  echo -e "${CYAN}║        ${PRODUCT_NAME} — Ubuntu Installer            ║${NC}"
  echo -e "${CYAN}║                    Version 1.1.0                           ║${NC}"
  echo -e "${CYAN}╚══════════════════════════════════════════════════════════════╝${NC}"
  echo ""
}

# ─────────────────────── Parse Arguments ─────────────────────────
SERVER_URL=""
SFU_URL=""
LAB_NAME=""
DO_UNINSTALL=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --server)     SERVER_URL="$2"; shift 2 ;;
    --sfu)        SFU_URL="$2"; shift 2 ;;
    --lab)        LAB_NAME="$2"; shift 2 ;;
    --uninstall)  DO_UNINSTALL=true; shift ;;
    -h|--help)
      echo "Usage: sudo bash $0 [OPTIONS]"
      echo ""
      echo "Options:"
      echo "  --server URL    Backend server URL  (e.g. http://192.168.1.100:4000)"
      echo "  --sfu URL       SFU server URL      (e.g. http://192.168.1.100:4002)"
      echo "  --lab NAME      Lab / room name     (e.g. 'Computer Lab 1')"
      echo "  --uninstall     Remove the agent completely"
      echo "  -h, --help      Show this help"
      exit 0 ;;
    *) err "Unknown option: $1"; exit 1 ;;
  esac
done

# ─────────────────────── Root Check ──────────────────────────────
if [[ $EUID -ne 0 ]]; then
  err "This script must be run as root.  Use:  sudo bash $0 $*"
  exit 1
fi

# ─────────────────────── Uninstall Path ──────────────────────────
if $DO_UNINSTALL; then
  banner
  warn "Uninstalling ${PRODUCT_NAME}..."
  echo ""

  systemctl stop "$SERVICE_NAME" 2>/dev/null || true
  systemctl disable "$SERVICE_NAME" 2>/dev/null || true
  rm -f "/etc/systemd/system/${SERVICE_NAME}.service"

  systemctl stop "$WATCHDOG_SERVICE" 2>/dev/null || true
  systemctl disable "$WATCHDOG_SERVICE" 2>/dev/null || true
  rm -f "/etc/systemd/system/${WATCHDOG_SERVICE}.service"

  systemctl daemon-reload

  rm -rf "$INSTALL_DIR"
  rm -rf "$CONFIG_DIR"
  rm -rf "$LOG_DIR"
  rm -rf "$DATA_DIR"
  rm -f /etc/udev/rules.d/99-icywall-usb.rules
  udevadm control --reload-rules 2>/dev/null || true

  rm -f /usr/share/applications/icywall-lockstep-agent.desktop

  log "Agent uninstalled successfully."
  exit 0
fi

# ═══════════════════════ INSTALLATION ════════════════════════════
banner

# ─────────────────── Step 1: Find AppImage ───────────────────────
info "Step 1/8 — Locating AppImage..."

# Look in dist/ first, then current directory, then script directory
APPIMAGE_PATH=""
for candidate in \
    "${SCRIPT_DIR}/dist/"*".AppImage" \
    "${SCRIPT_DIR}/"*".AppImage" \
    "$(pwd)/dist/"*".AppImage" \
    "$(pwd)/"*".AppImage"; do
  if [[ -f "$candidate" ]]; then
    APPIMAGE_PATH="$candidate"
    break
  fi
done

if [[ -z "$APPIMAGE_PATH" ]]; then
  err "No .AppImage file found!"
  echo "  Searched:"
  echo "    ${SCRIPT_DIR}/dist/"
  echo "    ${SCRIPT_DIR}/"
  echo "    $(pwd)/dist/"
  echo "    $(pwd)/"
  echo ""
  echo "  Build it first:  npm run build:linux"
  exit 1
fi

APPIMAGE_NAME="$(basename "$APPIMAGE_PATH")"
log "Found: $APPIMAGE_NAME"

# ─────────────────── Step 2: System Dependencies ─────────────────
info "Step 2/8 — Installing system dependencies..."

apt-get update -qq 2>/dev/null

PACKAGES=(
  libfuse2            # Required for AppImage
  libgtk-3-0          # GTK3 for Electron
  libnotify4           # Desktop notifications
  libnss3              # Network Security Services
  libxss1              # X11 Screen Saver extension
  libxtst6             # X11 Testing
  libatspi2.0-0        # Accessibility
  libsecret-1-0        # Secret storage (keytar)
  xdg-utils            # xdg-open, desktop integration
  libgbm1              # GBM for headless rendering
  libasound2t64        # ALSA audio (Ubuntu 24.04+)
  xvfb                 # Virtual framebuffer for headless mode
  x11-xserver-utils    # xdpyinfo, xrandr
  scrot                # Screenshot utility (fallback)
)

for pkg in "${PACKAGES[@]}"; do
  pkg_name="${pkg%% *}"
  if dpkg -s "$pkg_name" &>/dev/null; then
    : # already installed
  else
    apt-get install -y -qq "$pkg_name" 2>/dev/null || warn "Optional package $pkg_name not available — skipping"
  fi
done

# ALSA audio: package name differs between Ubuntu versions
if ! dpkg -s libasound2t64 &>/dev/null && ! dpkg -s libasound2 &>/dev/null; then
  apt-get install -y -qq libasound2t64 2>/dev/null || apt-get install -y -qq libasound2 2>/dev/null || warn "libasound2 not available — audio may not work"
fi

log "Dependencies installed."

# ─────────────────── Step 3: Create Directories ──────────────────
info "Step 3/8 — Creating directories..."

mkdir -p "$INSTALL_DIR"
mkdir -p "$CONFIG_DIR"
mkdir -p "$LOG_DIR"
mkdir -p "$DATA_DIR"
mkdir -p "$DATA_DIR/screenshots"
mkdir -p "$DATA_DIR/practicals"

log "Directories created."

# ─────────────────── Step 4: Install AppImage ────────────────────
info "Step 4/8 — Installing AppImage to ${INSTALL_DIR}..."

# Stop service if already running (upgrade path)
systemctl stop "$SERVICE_NAME" 2>/dev/null || true
systemctl stop "$WATCHDOG_SERVICE" 2>/dev/null || true

cp "$APPIMAGE_PATH" "${INSTALL_DIR}/agent.AppImage"
chmod +x "${INSTALL_DIR}/agent.AppImage"

# Copy watchdog if present
if [[ -f "${SCRIPT_DIR}/agent-watchdog.js" ]]; then
  cp "${SCRIPT_DIR}/agent-watchdog.js" "${INSTALL_DIR}/agent-watchdog.js"
fi

log "AppImage installed."

# ─────────────────── Step 5: Configure Agent ─────────────────────
info "Step 5/8 — Configuring agent..."

# Interactive prompts if flags not provided
if [[ -z "$SERVER_URL" ]]; then
  # Try to detect from existing config
  if [[ -f "${CONFIG_DIR}/backend.json" ]]; then
    EXISTING_URL=$(python3 -c "import json; d=json.load(open('${CONFIG_DIR}/backend.json')); print(d.get('backendUrl',''))" 2>/dev/null || echo "")
    if [[ -n "$EXISTING_URL" && "$EXISTING_URL" != "http://127.0.0.1:4000" ]]; then
      SERVER_URL="$EXISTING_URL"
      info "Using existing server URL: $SERVER_URL"
    fi
  fi
fi

if [[ -z "$SERVER_URL" ]]; then
  echo ""
  echo -e "${CYAN}Enter the backend server URL (e.g. http://192.168.1.100:4000):${NC}"
  read -r -p "> " SERVER_URL
  if [[ -z "$SERVER_URL" ]]; then
    SERVER_URL="http://127.0.0.1:4000"
    warn "No URL entered — defaulting to $SERVER_URL"
  fi
fi

# Derive SFU URL from server URL if not specified
if [[ -z "$SFU_URL" ]]; then
  SFU_HOST=$(echo "$SERVER_URL" | sed -E 's|(https?://[^:/]+).*|\1|')
  SFU_URL="${SFU_HOST}:4002"
fi

if [[ -z "$LAB_NAME" ]]; then
  if [[ -f "${CONFIG_DIR}/backend.json" ]]; then
    EXISTING_LAB=$(python3 -c "import json; d=json.load(open('${CONFIG_DIR}/backend.json')); print(d.get('labName',''))" 2>/dev/null || echo "")
    if [[ -n "$EXISTING_LAB" ]]; then
      LAB_NAME="$EXISTING_LAB"
      info "Using existing lab name: $LAB_NAME"
    fi
  fi
fi

if [[ -z "$LAB_NAME" ]]; then
  echo -e "${CYAN}Enter the lab/room name (default: Computer Lab):${NC}"
  read -r -p "> " LAB_NAME
  LAB_NAME="${LAB_NAME:-Computer Lab}"
fi

# Write config
cat > "${CONFIG_DIR}/backend.json" << CFGEOF
{
  "backendUrl": "${SERVER_URL}",
  "sfuUrl": "${SFU_URL}",
  "labName": "${LAB_NAME}",
  "offlineMode": true,
  "description": "Auto-configured by install-ubuntu-agent.sh"
}
CFGEOF

# Symlink config into install dir so the AppImage can find it
ln -sf "${CONFIG_DIR}/backend.json" "${INSTALL_DIR}/backend.json" 2>/dev/null || true
mkdir -p "${INSTALL_DIR}/config"
ln -sf "${CONFIG_DIR}/backend.json" "${INSTALL_DIR}/config/backend.json" 2>/dev/null || true

# Write backward-compat copy to /etc/labmonitor/ (agent also searches this path)
if [[ "${CONFIG_DIR}" != "/etc/labmonitor" ]]; then
  mkdir -p /etc/labmonitor
  cp -f "${CONFIG_DIR}/backend.json" /etc/labmonitor/backend.json 2>/dev/null || true
  # Also write the URLS-format config.json that older code paths expect
  cat > /etc/labmonitor/config.json << LEGACYCFGEOF
{
  "URLS": {
    "BACKEND_URL": "${SERVER_URL}",
    "SFU_URL": "${SFU_URL}"
  },
  "LAB_NAME": "${LAB_NAME}"
}
LEGACYCFGEOF
  log "Backward-compat config written to /etc/labmonitor/"
fi

log "Configuration written: ${CONFIG_DIR}/backend.json"
echo "    Server URL : $SERVER_URL"
echo "    SFU URL    : $SFU_URL"
echo "    Lab Name   : $LAB_NAME"

# ─────────────────── Step 6: Systemd Service ─────────────────────
info "Step 6/8 — Installing systemd services..."

# Detect primary display (for screenshot support)
DISPLAY_VAR=":0"
XAUTHORITY_VAR="/run/user/1000/.Xauthority"
if [[ -n "${DISPLAY:-}" ]]; then
  DISPLAY_VAR="$DISPLAY"
fi
# Find the first real user (UID >= 1000)
REAL_USER=$(awk -F: '$3 >= 1000 && $3 < 60000 { print $1; exit }' /etc/passwd 2>/dev/null || echo "")
if [[ -n "$REAL_USER" ]]; then
  REAL_UID=$(id -u "$REAL_USER" 2>/dev/null || echo "1000")
  XAUTHORITY_VAR="/run/user/${REAL_UID}/.Xauthority"
  # Also try home directory
  REAL_HOME=$(eval echo "~${REAL_USER}" 2>/dev/null || echo "/home/${REAL_USER}")
  if [[ -f "${REAL_HOME}/.Xauthority" ]]; then
    XAUTHORITY_VAR="${REAL_HOME}/.Xauthority"
  fi
fi

# --- Main agent service ---
cat > "/etc/systemd/system/${SERVICE_NAME}.service" << SVCEOF
[Unit]
Description=${PRODUCT_NAME} — Device Management Agent
Documentation=https://icywall.in
After=network-online.target graphical.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${INSTALL_DIR}/agent.AppImage --no-sandbox --headless
WorkingDirectory=${INSTALL_DIR}
Restart=always
RestartSec=10
StartLimitIntervalSec=300
StartLimitBurst=5

# Environment
Environment=NODE_ENV=production
Environment=ELECTRON_IS_DEV=0
Environment=ELECTRON_NO_ATTACH_CONSOLE=1
Environment=DISPLAY=${DISPLAY_VAR}
Environment=XAUTHORITY=${XAUTHORITY_VAR}
Environment=XDG_RUNTIME_DIR=/run/user/0
Environment=DBUS_SESSION_BUS_ADDRESS=unix:path=/run/dbus/system_bus_socket
Environment=ICYWALL_CONFIG_DIR=${CONFIG_DIR}
Environment=ICYWALL_DATA_DIR=${DATA_DIR}
Environment=ICYWALL_LOG_DIR=${LOG_DIR}
Environment=BACKEND_URL=${SERVER_URL}

# Logging
StandardOutput=append:${LOG_DIR}/agent.log
StandardError=append:${LOG_DIR}/agent-error.log

# Resource limits
LimitNOFILE=65536
LimitNPROC=4096
LimitCORE=0

# Watchdog integration
WatchdogSec=120

[Install]
WantedBy=multi-user.target
SVCEOF

# --- Watchdog service ---
if [[ -f "${INSTALL_DIR}/agent-watchdog.js" ]] && command -v node &>/dev/null; then
  cat > "/etc/systemd/system/${WATCHDOG_SERVICE}.service" << WDEOF
[Unit]
Description=${PRODUCT_NAME} — Watchdog
After=${SERVICE_NAME}.service
BindsTo=${SERVICE_NAME}.service

[Service]
Type=simple
ExecStart=$(command -v node) ${INSTALL_DIR}/agent-watchdog.js
WorkingDirectory=${INSTALL_DIR}
Restart=always
RestartSec=30
Environment=NODE_ENV=production
StandardOutput=append:${LOG_DIR}/watchdog.log
StandardError=append:${LOG_DIR}/watchdog-error.log

[Install]
WantedBy=multi-user.target
WDEOF
  systemctl daemon-reload
  systemctl enable "$WATCHDOG_SERVICE" 2>/dev/null || true
  log "Watchdog service installed."
else
  info "Watchdog skipped (node not found or watchdog.js missing)."
fi

systemctl daemon-reload
systemctl enable "$SERVICE_NAME"
log "Systemd services installed and enabled."

# ─────────────────── Step 7: Firewall / udev ─────────────────────
info "Step 7/8 — Configuring firewall & udev..."

# UFW — allow agent traffic if UFW is active
if command -v ufw &>/dev/null && ufw status | grep -q "active"; then
  ufw allow out 4000/tcp comment "LockStep Agent → backend" 2>/dev/null || true
  ufw allow out 4002/tcp comment "LockStep Agent → SFU" 2>/dev/null || true
  log "UFW rules added (outbound 4000, 4002)."
else
  info "UFW not active — skipping firewall rules."
fi

# udev rule for USB monitoring
cat > /etc/udev/rules.d/99-icywall-usb.rules << 'UDEVEOF'
# Icywall LockStep Agent — Notify agent on USB insert/remove
ACTION=="add", SUBSYSTEM=="usb", RUN+="/bin/bash -c 'echo USB_ADDED > /tmp/icywall-usb-event 2>/dev/null || true'"
ACTION=="remove", SUBSYSTEM=="usb", RUN+="/bin/bash -c 'echo USB_REMOVED > /tmp/icywall-usb-event 2>/dev/null || true'"
UDEVEOF
udevadm control --reload-rules 2>/dev/null || true
log "udev USB monitoring rules installed."

# ─────────────────── Step 8: Start Agent ─────────────────────────
info "Step 8/8 — Starting agent..."

# Set up log rotation
cat > /etc/logrotate.d/icywall-lockstep << 'LREOF'
/var/log/icywall-lockstep/*.log {
    daily
    missingok
    rotate 7
    compress
    delaycompress
    notifempty
    copytruncate
    maxsize 50M
}
LREOF

systemctl start "$SERVICE_NAME"
sleep 3

if systemctl is-active --quiet "$SERVICE_NAME"; then
  log "Agent is running!"
else
  warn "Agent may not have started — check logs below."
fi

# ═══════════════════════ SUMMARY ═════════════════════════════════
echo ""
echo -e "${GREEN}╔══════════════════════════════════════════════════════════════╗${NC}"
echo -e "${GREEN}║              Installation Complete!                         ║${NC}"
echo -e "${GREEN}╚══════════════════════════════════════════════════════════════╝${NC}"
echo ""
echo "  Install Dir   : ${INSTALL_DIR}"
echo "  Config File   : ${CONFIG_DIR}/backend.json"
echo "  Log Files     : ${LOG_DIR}/"
echo "  Data Dir      : ${DATA_DIR}/"
echo "  Service       : ${SERVICE_NAME}"
echo ""
echo "  Server URL    : ${SERVER_URL}"
echo "  SFU URL       : ${SFU_URL}"
echo "  Lab Name      : ${LAB_NAME}"
echo ""
echo -e "${CYAN}Useful Commands:${NC}"
echo "  sudo systemctl status  ${SERVICE_NAME}    # Check status"
echo "  sudo systemctl restart ${SERVICE_NAME}    # Restart agent"
echo "  sudo systemctl stop    ${SERVICE_NAME}    # Stop agent"
echo "  sudo journalctl -u ${SERVICE_NAME} -f     # Live logs"
echo "  sudo tail -f ${LOG_DIR}/agent.log          # Log file"
echo ""
echo "  sudo bash $0 --uninstall                   # Remove completely"
echo ""

# Show current status
echo -e "${CYAN}Current Status:${NC}"
systemctl status "$SERVICE_NAME" --no-pager -l 2>/dev/null | head -15 || true
echo ""
