#!/bin/bash

# --- Colors for Output ---
GREEN='\033[0;32m'
RED='\033[0;31m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}🚀 Starting LabMonitor Setup for macOS...${NC}"

# 1. Check for Node.js
if ! command -v node &> /dev/null; then
    echo -e "${RED}❌ Node.js not found. Please install it first.${NC}"
    exit 1
fi

# 2. Fix Electron & Clean Install
echo -e "${BLUE}🧹 Cleaning corrupted Electron binaries...${NC}"
rm -rf node_modules/electron
# Uncomment the line below if you want a TOTAL clean
# rm -rf node_modules package-lock.json

echo -e "${BLUE}📦 Installing dependencies...${NC}"
npm install

# 3. Running your Custom Health Check
echo -e "${BLUE}🔍 Running Backend Module Integrity Check...${NC}"
node -e "
try {
  require('./config');
  console.log('✅ Config: OK');
  require('./routes/v1');
  console.log('✅ Routes: OK');
  require('./middleware/auth');
  console.log('✅ Auth: OK');
} catch(e) {
  console.error('❌ Error during health check:', e.message);
  process.exit(1);
}
"

# 4. Final Success Message
if [ $? -eq 0 ]; then
    echo -e "${GREEN}✨ Setup Complete! System is ready to run.${NC}"
    echo -e "To start the app, run: ${BLUE}npm start${NC}"
else
    echo -e "${RED}⚠️ Setup finished with errors. Check the logs above.${NC}"
fi