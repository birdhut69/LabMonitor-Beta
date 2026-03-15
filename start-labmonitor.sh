#!/bin/bash
#=============================================================================
# LabMonitor — One-Click Start Script (macOS)
# 
# This script:
#   1. Ensures MongoDB is running
#   2. Starts backend (API + WebSocket + SFU) via PM2
#   3. Starts frontend (Vite dev server) via PM2
#   4. Opens the dashboard in your browser
#
# Usage:
#   chmod +x start-labmonitor.sh
#   ./start-labmonitor.sh
#
# First-time setup:
#   ./start-labmonitor.sh --setup
#
# To enable auto-start on boot:
#   ./start-labmonitor.sh --autostart
#=============================================================================

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKEND_DIR="$SCRIPT_DIR/backend"
FRONTEND_DIR="$SCRIPT_DIR/frontend"

# Get LAN IP
get_lan_ip() {
  ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "127.0.0.1"
}

SERVER_IP=$(get_lan_ip)

echo -e "${BLUE}╔══════════════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║          🖥️  LabMonitor Control Panel            ║${NC}"
echo -e "${BLUE}╠══════════════════════════════════════════════════╣${NC}"
echo -e "${BLUE}║  Server IP: ${GREEN}$SERVER_IP${BLUE}                        ║${NC}"
echo -e "${BLUE}╚══════════════════════════════════════════════════╝${NC}"
echo ""

# ─── First-time setup ───────────────────────────────────────────────────────
if [[ "$1" == "--setup" ]]; then
  echo -e "${YELLOW}▶ Running first-time setup...${NC}"
  
  # Install backend dependencies
  echo -e "${BLUE}  Installing backend dependencies...${NC}"
  cd "$BACKEND_DIR" && npm install
  
  # Install frontend dependencies
  echo -e "${BLUE}  Installing frontend dependencies...${NC}"
  cd "$FRONTEND_DIR" && npm install
  
  # Run database migrations
  echo -e "${BLUE}  Running database migrations...${NC}"
  cd "$BACKEND_DIR" && npm run migrate:up 2>/dev/null || echo -e "${YELLOW}  (Migrations may already be applied)${NC}"
  
  # Seed default admin user
  echo -e "${BLUE}  Seeding default admin user...${NC}"
  cd "$BACKEND_DIR" && npm run seed 2>/dev/null || echo -e "${YELLOW}  (Admin user may already exist)${NC}"
  
  # Create indexes
  echo -e "${BLUE}  Creating database indexes...${NC}"
  cd "$BACKEND_DIR" && npm run db:indexes 2>/dev/null || echo -e "${YELLOW}  (Indexes may already exist)${NC}"
  
  echo -e "${GREEN}✅ Setup complete!${NC}"
  echo ""
fi

# ─── Auto-start on boot ─────────────────────────────────────────────────────
if [[ "$1" == "--autostart" ]]; then
  echo -e "${YELLOW}▶ Setting up auto-start on boot...${NC}"
  
  # Ensure MongoDB starts on boot
  echo -e "${BLUE}  Enabling MongoDB auto-start...${NC}"
  brew services start mongodb-community 2>/dev/null || echo -e "${YELLOW}  MongoDB already configured${NC}"
  
  # PM2 startup — generates a launchd plist so PM2 resurrects on boot
  echo -e "${BLUE}  Configuring PM2 startup...${NC}"
  pm2 startup launchd 2>&1 | grep "sudo" | bash 2>/dev/null || {
    echo -e "${YELLOW}  Run this command manually if prompted:${NC}"
    pm2 startup launchd
  }
  
  # Start services first, then save the process list
  echo -e "${BLUE}  Starting services...${NC}"
  cd "$BACKEND_DIR"
  pm2 start ecosystem.config.js --env production 2>/dev/null || pm2 restart all
  
  # Save current PM2 process list (this is what gets restored on boot)
  echo -e "${BLUE}  Saving PM2 process list for auto-restore...${NC}"
  pm2 save
  
  echo -e "${GREEN}✅ Auto-start configured!${NC}"
  echo -e "${GREEN}   MongoDB will start on boot via Homebrew services${NC}"
  echo -e "${GREEN}   Backend + Frontend will start on boot via PM2${NC}"
  echo -e "${YELLOW}   After reboot, services will start automatically — no action needed.${NC}"
  exit 0
fi

# ─── Stop command ────────────────────────────────────────────────────────────
if [[ "$1" == "--stop" ]]; then
  echo -e "${YELLOW}▶ Stopping LabMonitor services...${NC}"
  pm2 stop all 2>/dev/null || true
  echo -e "${GREEN}✅ All services stopped${NC}"
  exit 0
fi

# ─── Status command ──────────────────────────────────────────────────────────
if [[ "$1" == "--status" ]]; then
  echo -e "${YELLOW}▶ Service Status:${NC}"
  echo ""
  echo -e "${BLUE}MongoDB:${NC}"
  brew services list 2>/dev/null | grep mongo || echo "  Not found"
  echo ""
  echo -e "${BLUE}PM2 Processes:${NC}"
  pm2 status
  exit 0
fi

# ─── Main Start Flow ────────────────────────────────────────────────────────

# Step 1: Check MongoDB
echo -e "${YELLOW}▶ Step 1: Checking MongoDB...${NC}"
if mongosh --eval "db.runCommand({ping:1})" --quiet 2>/dev/null | grep -q "ok"; then
  echo -e "${GREEN}  ✅ MongoDB is running${NC}"
else
  echo -e "${YELLOW}  Starting MongoDB...${NC}"
  brew services start mongodb-community 2>/dev/null || {
    echo -e "${RED}  ❌ Failed to start MongoDB. Install with: brew install mongodb-community${NC}"
    exit 1
  }
  sleep 2
  echo -e "${GREEN}  ✅ MongoDB started${NC}"
fi

# Step 2: Start backend + frontend via PM2
echo -e "${YELLOW}▶ Step 2: Starting backend + frontend...${NC}"
cd "$BACKEND_DIR"

# Check if already running
if pm2 describe labmonitor-backend > /dev/null 2>&1; then
  echo -e "${BLUE}  Restarting existing PM2 processes...${NC}"
  pm2 restart ecosystem.config.js --env production 2>/dev/null || pm2 start ecosystem.config.js --env production
else
  echo -e "${BLUE}  Starting PM2 processes...${NC}"
  pm2 start ecosystem.config.js --env production
fi

# Wait for backend to be ready
echo -e "${BLUE}  Waiting for backend to be ready...${NC}"
for i in {1..15}; do
  if curl -s "http://127.0.0.1:4000/api/health" > /dev/null 2>&1; then
    echo -e "${GREEN}  ✅ Backend is ready${NC}"
    break
  fi
  sleep 1
  if [ $i -eq 15 ]; then
    echo -e "${YELLOW}  ⚠️  Backend may still be starting. Check: pm2 logs labmonitor-backend${NC}"
  fi
done

# Always save PM2 state so 'pm2 resurrect' can restore on reboot
pm2 save --force 2>/dev/null || true

# If PM2 startup hasn't been configured yet, prompt the user
if ! launchctl list 2>/dev/null | grep -q pm2; then
  echo ""
  echo -e "${YELLOW}  💡 TIP: To auto-start LabMonitor on boot, run:${NC}"
  echo -e "${YELLOW}     ./start-labmonitor.sh --autostart${NC}"
fi

# Step 3: Show status
echo ""
echo -e "${YELLOW}▶ Step 3: Service status${NC}"
pm2 status

echo ""
echo -e "${GREEN}╔══════════════════════════════════════════════════╗${NC}"
echo -e "${GREEN}║              ✅ LabMonitor is RUNNING            ║${NC}"
echo -e "${GREEN}╠══════════════════════════════════════════════════╣${NC}"
echo -e "${GREEN}║                                                  ║${NC}"
echo -e "${GREEN}║  Dashboard:  http://$SERVER_IP:4000          ║${NC}"
echo -e "${GREEN}║  Backend:    http://$SERVER_IP:4000          ║${NC}"
echo -e "${GREEN}║  SFU:        http://$SERVER_IP:4002          ║${NC}"
echo -e "${GREEN}║                                                  ║${NC}"
echo -e "${GREEN}║  Login:  admin / admin (change on first login!)  ║${NC}"
echo -e "${GREEN}║                                                  ║${NC}"
echo -e "${GREEN}╠══════════════════════════════════════════════════╣${NC}"
echo -e "${GREEN}║  Commands:                                       ║${NC}"
echo -e "${GREEN}║    pm2 logs          — View live logs            ║${NC}"
echo -e "${GREEN}║    pm2 monit         — Resource monitor          ║${NC}"
echo -e "${GREEN}║    pm2 status        — Service status            ║${NC}"
echo -e "${GREEN}║    ./start-labmonitor.sh --stop   — Stop all     ║${NC}"
echo -e "${GREEN}║    ./start-labmonitor.sh --status — Check status ║${NC}"
echo -e "${GREEN}╚══════════════════════════════════════════════════╝${NC}"

# Open dashboard in browser
if [[ "$1" != "--no-browser" ]]; then
  echo ""
  echo -e "${BLUE}Opening dashboard in browser...${NC}"
  sleep 2
  open "http://$SERVER_IP:4000" 2>/dev/null || true
fi
