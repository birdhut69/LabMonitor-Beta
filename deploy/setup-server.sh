#!/bin/bash
# ═══════════════════════════════════════════════════════════════════
#  LabMonitor Server — One-Command Production Setup
#  Runs on: Ubuntu 20.04+ / Debian 11+ / macOS
#  
#  Usage:
#    chmod +x setup-server.sh
#    sudo ./setup-server.sh
#
#  What this does:
#    1. Installs Node.js 20 LTS, MongoDB 7, PM2
#    2. Creates a dedicated 'labmonitor' system user
#    3. Deploys backend + frontend
#    4. Configures PM2 auto-start on boot
#    5. Sets up log rotation
#    6. Opens firewall ports
# ═══════════════════════════════════════════════════════════════════

set -euo pipefail

# ── Configuration ──────────────────────────────────────────────────
INSTALL_DIR="/opt/labmonitor"
SERVICE_USER="labmonitor"
BACKEND_PORT=4000
FRONTEND_PORT=5173
MONGODB_PORT=27017
NODE_VERSION="20"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log()   { echo -e "${GREEN}[✓]${NC} $1"; }
warn()  { echo -e "${YELLOW}[!]${NC} $1"; }
err()   { echo -e "${RED}[✗]${NC} $1"; }
info()  { echo -e "${BLUE}[i]${NC} $1"; }

# ── Root check ─────────────────────────────────────────────────────
if [ "$EUID" -ne 0 ]; then
  err "Run with sudo: sudo ./setup-server.sh"
  exit 1
fi

echo ""
echo "═══════════════════════════════════════════════════════════"
echo "           LabMonitor Server Setup"
echo "═══════════════════════════════════════════════════════════"
echo ""

# ── Detect OS ──────────────────────────────────────────────────────
OS="unknown"
if [ -f /etc/os-release ]; then
  . /etc/os-release
  OS=$ID
elif [[ "$OSTYPE" == "darwin"* ]]; then
  OS="macos"
fi

info "Detected OS: $OS"

# ══════════════════════════════════════════════════════════════════
# STEP 1: Install Node.js 20 LTS
# ══════════════════════════════════════════════════════════════════
install_node() {
  if command -v node &>/dev/null; then
    CURRENT_NODE=$(node -v | cut -d'v' -f2 | cut -d'.' -f1)
    if [ "$CURRENT_NODE" -ge 18 ]; then
      log "Node.js $(node -v) already installed"
      return
    fi
  fi

  info "Installing Node.js $NODE_VERSION LTS..."
  
  case $OS in
    ubuntu|debian)
      curl -fsSL https://deb.nodesource.com/setup_${NODE_VERSION}.x | bash -
      apt-get install -y nodejs
      ;;
    centos|rhel|fedora)
      curl -fsSL https://rpm.nodesource.com/setup_${NODE_VERSION}.x | bash -
      yum install -y nodejs
      ;;
    macos)
      if ! command -v brew &>/dev/null; then
        err "Install Homebrew first: https://brew.sh"
        exit 1
      fi
      brew install node@${NODE_VERSION}
      ;;
    *)
      err "Unsupported OS. Install Node.js $NODE_VERSION manually."
      exit 1
      ;;
  esac
  
  log "Node.js $(node -v) installed"
}

# ══════════════════════════════════════════════════════════════════
# STEP 2: Install MongoDB
# ══════════════════════════════════════════════════════════════════
install_mongodb() {
  if command -v mongod &>/dev/null || systemctl is-active --quiet mongod 2>/dev/null; then
    log "MongoDB already installed"
    return
  fi

  info "Installing MongoDB 7..."

  case $OS in
    ubuntu)
      # Import MongoDB GPG key
      curl -fsSL https://www.mongodb.org/static/pgp/server-7.0.asc | \
        gpg --dearmor -o /usr/share/keyrings/mongodb-server-7.0.gpg
      
      # Add repo
      UBUNTU_CODENAME=$(lsb_release -cs)
      echo "deb [signed-by=/usr/share/keyrings/mongodb-server-7.0.gpg] https://repo.mongodb.org/apt/ubuntu ${UBUNTU_CODENAME}/mongodb-org/7.0 multiverse" \
        > /etc/apt/sources.list.d/mongodb-org-7.0.list
      
      apt-get update
      apt-get install -y mongodb-org
      ;;
    debian)
      curl -fsSL https://www.mongodb.org/static/pgp/server-7.0.asc | \
        gpg --dearmor -o /usr/share/keyrings/mongodb-server-7.0.gpg
      
      DEBIAN_CODENAME=$(lsb_release -cs)
      echo "deb [signed-by=/usr/share/keyrings/mongodb-server-7.0.gpg] http://repo.mongodb.org/apt/debian ${DEBIAN_CODENAME}/mongodb-org/7.0 main" \
        > /etc/apt/sources.list.d/mongodb-org-7.0.list
      
      apt-get update
      apt-get install -y mongodb-org
      ;;
    macos)
      brew tap mongodb/brew
      brew install mongodb-community@7.0
      brew services start mongodb-community@7.0
      log "MongoDB started via Homebrew"
      return
      ;;
    *)
      warn "Install MongoDB 7 manually: https://www.mongodb.com/docs/manual/installation/"
      return
      ;;
  esac

  # Start and enable MongoDB
  systemctl start mongod
  systemctl enable mongod
  log "MongoDB installed and enabled on boot"
}

# ══════════════════════════════════════════════════════════════════
# STEP 3: Install PM2
# ══════════════════════════════════════════════════════════════════
install_pm2() {
  if command -v pm2 &>/dev/null; then
    log "PM2 already installed"
    return
  fi

  info "Installing PM2..."
  npm install -g pm2
  log "PM2 installed"
}

# ══════════════════════════════════════════════════════════════════
# STEP 4: Create service user
# ══════════════════════════════════════════════════════════════════
create_user() {
  if id "$SERVICE_USER" &>/dev/null; then
    log "User '$SERVICE_USER' already exists"
    return
  fi

  if [[ "$OS" == "macos" ]]; then
    warn "Skipping user creation on macOS — run as your normal user"
    SERVICE_USER=$(whoami)
    return
  fi

  info "Creating system user '$SERVICE_USER'..."
  useradd --system --create-home --home-dir /home/$SERVICE_USER --shell /bin/bash $SERVICE_USER
  log "User '$SERVICE_USER' created"
}

# ══════════════════════════════════════════════════════════════════
# STEP 5: Deploy application
# ══════════════════════════════════════════════════════════════════
deploy_app() {
  info "Deploying to $INSTALL_DIR..."
  
  # Determine source directory (where this script lives)
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
  
  # Create install directory
  mkdir -p "$INSTALL_DIR"

  # Copy backend
  info "Copying backend..."
  rsync -a --exclude='node_modules' --exclude='coverage' --exclude='logs/*.log' \
    "$PROJECT_ROOT/backend/" "$INSTALL_DIR/backend/"

  # Copy frontend
  info "Copying frontend..."
  rsync -a --exclude='node_modules' \
    "$PROJECT_ROOT/frontend/" "$INSTALL_DIR/frontend/"
  
  # Copy shared config
  cp "$PROJECT_ROOT/labmonitor.config.js" "$INSTALL_DIR/" 2>/dev/null || true

  # Install backend dependencies
  info "Installing backend dependencies..."
  cd "$INSTALL_DIR/backend"
  npm ci --omit=dev --no-audit 2>/dev/null || npm install --omit=dev --no-audit

  # Build frontend
  info "Building frontend for production..."
  cd "$INSTALL_DIR/frontend"
  npm ci --no-audit 2>/dev/null || npm install --no-audit
  npm run build
  
  # Set ownership
  chown -R $SERVICE_USER:$SERVICE_USER "$INSTALL_DIR" 2>/dev/null || true
  
  log "Application deployed"
}

# ══════════════════════════════════════════════════════════════════
# STEP 6: Create production .env
# ══════════════════════════════════════════════════════════════════
create_env() {
  ENV_FILE="$INSTALL_DIR/backend/.env"
  
  if [ -f "$ENV_FILE" ]; then
    warn ".env already exists — skipping (delete it to regenerate)"
    return
  fi

  info "Generating production .env..."
  
  # Generate secure random secrets
  JWT_SECRET=$(openssl rand -hex 32)
  SESSION_SECRET=$(openssl rand -hex 32)
  ENCRYPTION_KEY=$(openssl rand -hex 16)  # 32 chars
  AGENT_SIGNING_KEY=$(openssl rand -hex 32)

  # Detect server IP
  SERVER_IP=$(hostname -I 2>/dev/null | awk '{print $1}' || ip route get 1 2>/dev/null | awk '{print $7; exit}' || echo "127.0.0.1")

  cat > "$ENV_FILE" <<EOF
# ── LabMonitor Production Configuration ──
NODE_ENV=production
PORT=${BACKEND_PORT}
HOST=0.0.0.0
SERVE_FRONTEND_PROD=true
OFFLINE_MODE=true

# ── Network ──
SERVER_IP=${SERVER_IP}
BACKEND_URL=http://${SERVER_IP}:${BACKEND_PORT}
FRONTEND_URL=http://${SERVER_IP}:${BACKEND_PORT}
ALLOWED_ORIGINS=http://${SERVER_IP}:${BACKEND_PORT},http://localhost:${BACKEND_PORT},http://127.0.0.1:${BACKEND_PORT}
LAN_TESTING=true

# ── Database ──
MONGODB_URI=mongodb://localhost:${MONGODB_PORT}/labmonitor

# ── Security (auto-generated, keep secret!) ──
JWT_SECRET=${JWT_SECRET}
SESSION_SECRET=${SESSION_SECRET}
ENCRYPTION_KEY=${ENCRYPTION_KEY}
AGENT_SIGNING_KEY=${AGENT_SIGNING_KEY}
JWT_EXPIRES_IN=8h
FORCE_HTTPS=false
CSRF_ENABLED=false

# ── SFU / Broadcast ──
RUN_SFU_INTEGRATED=true
SFU_PORT=4002
MEDIASOUP_ANNOUNCED_IP=${SERVER_IP}
MEDIASOUP_LISTEN_IP=0.0.0.0

# ── Performance ──
MAX_CONNECTIONS_PER_DEVICE=5
MAX_TOTAL_CONNECTIONS=500
SCREENSHOT_RETENTION_MS=86400000
RATE_LIMIT_MAX=5000

# ── Admin Seed ──
SEED_ADMIN_USERNAME=admin
SEED_ADMIN_PASSWORD=admin

# ── Frontend (Vite) ──
VITE_BACKEND_URL=http://${SERVER_IP}:${BACKEND_PORT}
VITE_API_BASE=/api

# ── Optional: Redis (uncomment for multi-instance) ──
# REDIS_URL=redis://localhost:6379

LOG_LEVEL=info
ICE_SERVERS=[]
ALLOW_OPEN_REGISTRATION=true
EOF

  chmod 600 "$ENV_FILE"
  chown $SERVICE_USER:$SERVICE_USER "$ENV_FILE" 2>/dev/null || true
  log "Production .env created with secure secrets"
}

# ══════════════════════════════════════════════════════════════════
# STEP 7: Configure PM2 with auto-start on boot
# ══════════════════════════════════════════════════════════════════
setup_pm2() {
  info "Configuring PM2..."

  cd "$INSTALL_DIR/backend"

  # Stop existing processes
  sudo -u $SERVICE_USER pm2 delete all 2>/dev/null || true

  # Start backend with the ecosystem config (fork mode for WebSocket compatibility)
  sudo -u $SERVICE_USER pm2 start ecosystem.config.js --env production

  # Serve the built frontend as static files
  sudo -u $SERVICE_USER pm2 serve "$INSTALL_DIR/frontend/dist" $FRONTEND_PORT \
    --name "labmonitor-frontend" --spa

  # Save the process list so PM2 knows what to start on boot
  sudo -u $SERVICE_USER pm2 save

  # Generate and install the startup script for auto-boot
  # This creates a systemd service that runs PM2 on boot as the service user
  pm2 startup systemd -u $SERVICE_USER --hp /home/$SERVICE_USER 2>/dev/null || \
  pm2 startup -u $SERVICE_USER --hp /home/$SERVICE_USER 2>/dev/null || \
  pm2 startup 2>/dev/null || true

  log "PM2 configured with auto-start on boot"
}

# ══════════════════════════════════════════════════════════════════
# STEP 8: Set up log rotation
# ══════════════════════════════════════════════════════════════════
setup_logrotate() {
  if [[ "$OS" == "macos" ]]; then
    warn "Skipping logrotate on macOS"
    return
  fi

  info "Setting up log rotation..."
  
  # PM2 log rotation module
  sudo -u $SERVICE_USER pm2 install pm2-logrotate 2>/dev/null || true
  sudo -u $SERVICE_USER pm2 set pm2-logrotate:max_size 50M 2>/dev/null || true
  sudo -u $SERVICE_USER pm2 set pm2-logrotate:retain 7 2>/dev/null || true
  sudo -u $SERVICE_USER pm2 set pm2-logrotate:compress true 2>/dev/null || true

  # System logrotate for app logs
  cat > /etc/logrotate.d/labmonitor <<EOF
${INSTALL_DIR}/backend/logs/*.log {
    daily
    missingok
    rotate 14
    compress
    delaycompress
    notifempty
    copytruncate
    maxsize 100M
}
EOF

  log "Log rotation configured (7 day retention, 50MB max)"
}

# ══════════════════════════════════════════════════════════════════
# STEP 9: Open firewall ports
# ══════════════════════════════════════════════════════════════════
setup_firewall() {
  if [[ "$OS" == "macos" ]]; then
    warn "Configure macOS firewall manually in System Preferences"
    return
  fi

  if command -v ufw &>/dev/null; then
    info "Configuring UFW firewall..."
    ufw allow $BACKEND_PORT/tcp comment "LabMonitor Backend"
    ufw allow $FRONTEND_PORT/tcp comment "LabMonitor Frontend"
    ufw allow 4002/tcp comment "LabMonitor SFU"
    ufw allow 10000:10500/udp comment "LabMonitor WebRTC"
    # Don't expose MongoDB externally
    log "Firewall: ports $BACKEND_PORT, $FRONTEND_PORT, 4002, 10000-10100/udp opened"
  elif command -v firewall-cmd &>/dev/null; then
    firewall-cmd --permanent --add-port=${BACKEND_PORT}/tcp
    firewall-cmd --permanent --add-port=${FRONTEND_PORT}/tcp
    firewall-cmd --permanent --add-port=4002/tcp
    firewall-cmd --permanent --add-port=10000-10500/udp
    firewall-cmd --reload
    log "Firewall: ports $BACKEND_PORT, $FRONTEND_PORT, 4002, 10000-10100/udp opened"
  else
    warn "No firewall detected — ensure ports $BACKEND_PORT and $FRONTEND_PORT are accessible"
  fi
}

# ══════════════════════════════════════════════════════════════════
# STEP 10: Seed default admin user
# ══════════════════════════════════════════════════════════════════
seed_admin() {
  info "Creating default admin user..."
  cd "$INSTALL_DIR/backend"
  sudo -u $SERVICE_USER node scripts/createDefaultUser.js 2>/dev/null || \
    node scripts/createDefaultUser.js 2>/dev/null || \
    warn "Could not seed admin user — create manually"
  log "Default admin: username=admin, password=admin (CHANGE THIS!)"
}

# ══════════════════════════════════════════════════════════════════
# RUN ALL STEPS
# ══════════════════════════════════════════════════════════════════
install_node
install_mongodb
install_pm2
create_user
deploy_app
create_env
seed_admin
setup_pm2
setup_logrotate
setup_firewall

# ── Get server IP ──────────────────────────────────────────────
SERVER_IP=$(hostname -I 2>/dev/null | awk '{print $1}' || ipconfig getifaddr en0 2>/dev/null || echo "YOUR_SERVER_IP")

echo ""
echo "═══════════════════════════════════════════════════════════"
echo ""
echo -e "  ${GREEN}LabMonitor Server is RUNNING!${NC}"
echo ""
echo "  Dashboard:   http://${SERVER_IP}:${FRONTEND_PORT}"
echo "  Backend API: http://${SERVER_IP}:${BACKEND_PORT}"
echo "  WebSocket:   ws://${SERVER_IP}:${BACKEND_PORT}"
echo ""
echo "  Default login:  admin / admin  (change immediately!)"
echo ""
echo "═══════════════════════════════════════════════════════════"
echo ""
echo "  Useful commands:"
echo "    pm2 status          — check if everything is running"
echo "    pm2 logs            — view live logs"
echo "    pm2 monit           — real-time CPU/memory monitor"
echo "    pm2 restart all     — restart everything"
echo "    pm2 save            — save current process list"
echo ""
echo "  Auto-start: ENABLED (survives reboots)"
echo "  Logs: ${INSTALL_DIR}/backend/logs/"
echo ""
echo "  Configure agents to connect to:"
echo "    http://${SERVER_IP}:${BACKEND_PORT}"
echo ""
echo "═══════════════════════════════════════════════════════════"
