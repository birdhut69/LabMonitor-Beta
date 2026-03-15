#!/bin/bash
# =============================================================================
#  LabMonitor Production Build Script
#  Builds agent for Windows & Ubuntu, zips the entire project for deployment.
#
#  Usage:
#    ./build-production.sh              # Build for current platform
#    ./build-production.sh --all        # Build for Windows + Linux
#    ./build-production.sh --win        # Build for Windows only
#    ./build-production.sh --linux      # Build for Linux only
#    ./build-production.sh --zip-only   # Skip agent build, just zip
#
#  Output:
#    dist/labmonitor-server-deploy.zip     — Full server deployment package
#    dist/labmonitor-agent-windows.zip     — Windows agent (portable)
#    dist/labmonitor-agent-linux.zip       — Linux agent (AppImage)
# =============================================================================

set -e

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m'

PROJECT_ROOT="$(cd "$(dirname "$0")" && pwd)"
DIST_DIR="$PROJECT_ROOT/dist"
AGENT_DIR="$PROJECT_ROOT/labmonitor-agent-app"
BACKEND_DIR="$PROJECT_ROOT/backend"
FRONTEND_DIR="$PROJECT_ROOT/frontend"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)

echo -e "${CYAN}"
echo "  ================================================================"
echo "   LabMonitor Production Build"
echo "   $(date)"
echo "  ================================================================"
echo -e "${NC}"

# Parse arguments
BUILD_WIN=false
BUILD_LINUX=false
ZIP_ONLY=false

case "${1:-}" in
  --all)    BUILD_WIN=true; BUILD_LINUX=true ;;
  --win)    BUILD_WIN=true ;;
  --linux)  BUILD_LINUX=true ;;
  --zip-only) ZIP_ONLY=true ;;
  *)
    # Default: build for current platform
    case "$(uname -s)" in
      Linux*)  BUILD_LINUX=true ;;
      Darwin*) BUILD_WIN=true; BUILD_LINUX=true ;;  # macOS can cross-compile
      CYGWIN*|MINGW*|MSYS*) BUILD_WIN=true ;;
    esac
    ;;
esac

# Step counter
STEP=0
total_steps() {
  local count=3  # base: deps, frontend, zip
  $BUILD_WIN && count=$((count + 1))
  $BUILD_LINUX && count=$((count + 1))
  echo $count
}
TOTAL=$(total_steps)

step() {
  STEP=$((STEP + 1))
  echo -e "\n${BLUE}[$STEP/$TOTAL]${NC} ${GREEN}$1${NC}"
}

# =============================================================================
# Step 1: Install Dependencies
# =============================================================================
step "Installing dependencies..."

echo -e "  ${YELLOW}Backend dependencies...${NC}"
cd "$BACKEND_DIR"
npm ci --omit=dev --ignore-scripts 2>/dev/null || npm install --omit=dev 2>/dev/null || {
  echo -e "  Running full npm install..."
  npm install
}

echo -e "  ${YELLOW}Frontend dependencies...${NC}"
cd "$FRONTEND_DIR"
npm ci --ignore-scripts 2>/dev/null || npm install 2>/dev/null || npm install

if ! $ZIP_ONLY; then
  echo -e "  ${YELLOW}Agent dependencies...${NC}"
  cd "$AGENT_DIR"
  npm ci --ignore-scripts 2>/dev/null || npm install 2>/dev/null || npm install
fi

# =============================================================================
# Step 2: Build Frontend for Production
# =============================================================================
step "Building frontend for production..."

cd "$FRONTEND_DIR"
npm run build 2>&1 | tail -5
if [ -d "dist" ]; then
  echo -e "  ${GREEN}Frontend build successful ($(du -sh dist | cut -f1))${NC}"
else
  echo -e "  ${RED}Frontend build failed!${NC}"
  exit 1
fi

# =============================================================================
# Step 3-4: Build Agent
# =============================================================================
if ! $ZIP_ONLY; then
  cd "$AGENT_DIR"

  # Ensure build directory exists with icons
  mkdir -p build
  if [ ! -f "build/icon.png" ]; then
    echo -e "  ${YELLOW}No icon found, creating placeholder...${NC}"
    # 1x1 transparent PNG as absolute minimum
    echo "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==" | base64 -d > build/icon.png 2>/dev/null || true
  fi

  # Build for Windows
  if $BUILD_WIN; then
    step "Building agent for Windows (x64)..."
    echo -e "  ${YELLOW}This may take several minutes...${NC}"
    
    npx electron-builder --win --x64 --config 2>&1 | tail -10
    
    if ls dist/win-unpacked/*.exe 1>/dev/null 2>&1 || ls dist/*.exe 1>/dev/null 2>&1; then
      echo -e "  ${GREEN}Windows build successful!${NC}"
      # List built files
      find dist -maxdepth 2 -name "*.exe" -exec ls -lh {} \; 2>/dev/null | while read line; do
        echo -e "  ${CYAN}  $line${NC}"
      done
    else
      echo -e "  ${RED}Windows build may have failed — check dist/ directory${NC}"
    fi
  fi

  # Build for Linux
  if $BUILD_LINUX; then
    step "Building agent for Linux (x64)..."
    echo -e "  ${YELLOW}This may take several minutes...${NC}"
    
    npx electron-builder --linux --x64 --config 2>&1 | tail -10
    
    if ls dist/*.AppImage 1>/dev/null 2>&1 || ls dist/linux-unpacked/* 1>/dev/null 2>&1; then
      echo -e "  ${GREEN}Linux build successful!${NC}"
      find dist -maxdepth 2 \( -name "*.AppImage" -o -name "*.deb" \) -exec ls -lh {} \; 2>/dev/null | while read line; do
        echo -e "  ${CYAN}  $line${NC}"
      done
    else
      echo -e "  ${RED}Linux build may have failed — check dist/ directory${NC}"
    fi
  fi
fi

# =============================================================================
# Final Step: Create Deployment Zips
# =============================================================================
step "Creating deployment packages..."

mkdir -p "$DIST_DIR"
cd "$PROJECT_ROOT"

# --- Server deployment zip ---
echo -e "  ${YELLOW}Creating server deployment package...${NC}"
SERVER_ZIP="$DIST_DIR/labmonitor-server-deploy-${TIMESTAMP}.zip"

# Zip the entire project excluding unnecessary files
zip -r "$SERVER_ZIP" \
  backend/ \
  frontend/dist/ \
  frontend/package.json \
  deploy/ \
  labmonitor.config.js \
  package.json \
  INSTALL-SERVER.bat \
  start-server.bat \
  start-labmonitor.sh \
  docker-compose.dev.yml \
  README.md \
  QUICK_START.md \
  LAB_DEPLOYMENT_GUIDE.md \
  -x "*/node_modules/*" \
  -x "*/.git/*" \
  -x "*/coverage/*" \
  -x "*/logs/*" \
  -x "*/.env" \
  -x "*/test/*" \
  -x "*/__tests__/*" \
  > /dev/null 2>&1

if [ -f "$SERVER_ZIP" ]; then
  echo -e "  ${GREEN}Server package: $(du -h "$SERVER_ZIP" | cut -f1) → $SERVER_ZIP${NC}"
else
  echo -e "  ${RED}Failed to create server zip${NC}"
fi

# --- Agent Windows zip ---
if [ -d "$AGENT_DIR/dist/win-unpacked" ]; then
  echo -e "  ${YELLOW}Creating Windows agent package...${NC}"
  WIN_ZIP="$DIST_DIR/labmonitor-agent-windows-${TIMESTAMP}.zip"
  cd "$AGENT_DIR/dist"
  zip -r "$WIN_ZIP" win-unpacked/ > /dev/null 2>&1
  # Also include the installer if built
  ls *.exe 2>/dev/null | while read exe; do
    zip -j "$WIN_ZIP" "$exe" > /dev/null 2>&1
  done
  # Include the service installer script
  zip -j "$WIN_ZIP" "$AGENT_DIR/install_windows_service.bat" > /dev/null 2>&1
  zip -j "$WIN_ZIP" "$AGENT_DIR/config/backend.json" > /dev/null 2>&1
  
  if [ -f "$WIN_ZIP" ]; then
    echo -e "  ${GREEN}Windows agent: $(du -h "$WIN_ZIP" | cut -f1) → $WIN_ZIP${NC}"
  fi
  cd "$PROJECT_ROOT"
fi

# --- Agent Linux zip ---
LINUX_HAS_FILES=false
if ls "$AGENT_DIR/dist/"*.AppImage 1>/dev/null 2>&1 || [ -d "$AGENT_DIR/dist/linux-unpacked" ]; then
  LINUX_HAS_FILES=true
fi

if $LINUX_HAS_FILES; then
  echo -e "  ${YELLOW}Creating Linux agent package...${NC}"
  LINUX_ZIP="$DIST_DIR/labmonitor-agent-linux-${TIMESTAMP}.zip"
  cd "$AGENT_DIR/dist"
  
  # Add AppImage files
  ls *.AppImage 2>/dev/null | while read appimage; do
    zip -j "$LINUX_ZIP" "$appimage" > /dev/null 2>&1
  done
  # Add deb packages if any
  ls *.deb 2>/dev/null | while read deb; do
    zip -j "$LINUX_ZIP" "$deb" > /dev/null 2>&1
  done
  # Add linux-unpacked if exists
  if [ -d "linux-unpacked" ]; then
    zip -r "$LINUX_ZIP" linux-unpacked/ > /dev/null 2>&1
  fi
  # Include service installer and config
  zip -j "$LINUX_ZIP" "$AGENT_DIR/install_linux_service.sh" > /dev/null 2>&1
  zip -j "$LINUX_ZIP" "$AGENT_DIR/config/backend.json" > /dev/null 2>&1
  
  if [ -f "$LINUX_ZIP" ]; then
    echo -e "  ${GREEN}Linux agent: $(du -h "$LINUX_ZIP" | cut -f1) → $LINUX_ZIP${NC}"
  fi
  cd "$PROJECT_ROOT"
fi

# Also create a symlink for the latest build
cd "$DIST_DIR"
ln -sf "labmonitor-server-deploy-${TIMESTAMP}.zip" "labmonitor-server-deploy-latest.zip" 2>/dev/null || true

# =============================================================================
# Summary
# =============================================================================
echo -e "\n${CYAN}================================================================${NC}"
echo -e "${GREEN}  BUILD COMPLETE!${NC}"
echo -e "${CYAN}================================================================${NC}"
echo ""
echo -e "  ${YELLOW}Deployment Packages:${NC}"
ls -lh "$DIST_DIR"/*.zip 2>/dev/null | while read line; do
  echo -e "    $line"
done
echo ""
echo -e "  ${YELLOW}Deployment Steps:${NC}"
echo -e "  1. Copy ${CYAN}labmonitor-server-deploy-latest.zip${NC} to admin PC"
echo -e "  2. Extract and double-click ${CYAN}INSTALL-SERVER.bat${NC}"
echo -e "  3. Copy ${CYAN}labmonitor-agent-windows.zip${NC} to student PCs"
echo -e "  4. Extract and run ${CYAN}install_windows_service.bat${NC} as admin"
echo -e "  5. For Ubuntu: copy ${CYAN}labmonitor-agent-linux.zip${NC} and run install_linux_service.sh"
echo ""
echo -e "  ${YELLOW}Server auto-starts on boot (no login needed)${NC}"
echo -e "  ${YELLOW}Agents auto-connect to backend over LAN${NC}"
echo -e "${CYAN}================================================================${NC}"
