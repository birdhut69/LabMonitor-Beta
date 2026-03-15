#!/bin/bash

# ============================================================================
# LabMonitor Lab Setup Script
# ============================================================================
# This script helps you set up LabMonitor for a real lab environment
# Run this on your admin device first, then on each student device
# ============================================================================

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

echo -e "${BLUE}"
echo "╔════════════════════════════════════════════════════════════════╗"
echo "║               LabMonitor Lab Setup Script                      ║"
echo "╚════════════════════════════════════════════════════════════════╝"
echo -e "${NC}"

# Detect OS
OS="unknown"
if [[ "$OSTYPE" == "linux-gnu"* ]]; then
    OS="linux"
elif [[ "$OSTYPE" == "darwin"* ]]; then
    OS="macos"
elif [[ "$OSTYPE" == "msys" ]] || [[ "$OSTYPE" == "cygwin" ]] || [[ "$OSTYPE" == "win32" ]]; then
    OS="windows"
fi

echo -e "${YELLOW}Detected OS: $OS${NC}"

# Get script directory
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
ROOT_DIR="$( cd "$SCRIPT_DIR/.." && pwd )"

# Function to get local IP
get_local_ip() {
    if [[ "$OS" == "macos" ]]; then
        ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "localhost"
    elif [[ "$OS" == "linux" ]]; then
        hostname -I | awk '{print $1}' 2>/dev/null || echo "localhost"
    else
        echo "localhost"
    fi
}

# Ask for setup type
echo ""
echo -e "${YELLOW}What would you like to set up?${NC}"
echo "1) Admin Device (Backend + Frontend)"
echo "2) Student Device (Agent only)"
echo "3) Both (Full development setup)"
read -p "Enter choice [1-3]: " SETUP_TYPE

case $SETUP_TYPE in
    1)
        echo -e "${GREEN}Setting up Admin Device...${NC}"
        
        # Get admin IP
        LOCAL_IP=$(get_local_ip)
        echo -e "${YELLOW}Detected IP: $LOCAL_IP${NC}"
        read -p "Use this IP for backend? [Y/n]: " USE_IP
        
        if [[ "$USE_IP" =~ ^[Nn] ]]; then
            read -p "Enter admin IP address: " LOCAL_IP
        fi
        
        BACKEND_URL="http://$LOCAL_IP:4000"
        
        # Update configuration
        echo -e "${BLUE}Updating configuration...${NC}"
        
        # Create/update .env file
        cat > "$ROOT_DIR/backend/.env" << EOF
NODE_ENV=production
PORT=4000
HOST=0.0.0.0
MONGODB_URI=mongodb://localhost:27017/labmonitor
JWT_SECRET=$(openssl rand -hex 32)
SESSION_SECRET=$(openssl rand -hex 32)
ENCRYPTION_KEY=$(openssl rand -hex 16)
CORS_ORIGIN=http://$LOCAL_IP:5173
EOF
        
        echo -e "${GREEN}✅ Backend .env created${NC}"
        
        # Create frontend .env
        cat > "$ROOT_DIR/frontend/.env" << EOF
VITE_API_URL=http://$LOCAL_IP:4000
VITE_WS_URL=ws://$LOCAL_IP:4000
EOF
        
        echo -e "${GREEN}✅ Frontend .env created${NC}"
        
        # Update centralized config
        sed -i.bak "s|BACKEND_URL: process.env.BACKEND_URL || 'http://localhost:4000'|BACKEND_URL: process.env.BACKEND_URL || '$BACKEND_URL'|g" "$ROOT_DIR/labmonitor.config.js" 2>/dev/null || true
        
        # Install dependencies
        echo -e "${BLUE}Installing dependencies...${NC}"
        cd "$ROOT_DIR/backend" && npm install --production
        cd "$ROOT_DIR/frontend" && npm install
        
        # Start MongoDB if not running
        echo -e "${BLUE}Checking MongoDB...${NC}"
        if command -v mongod &> /dev/null; then
            if ! pgrep -x "mongod" > /dev/null; then
                echo -e "${YELLOW}Starting MongoDB...${NC}"
                mongod --fork --logpath /var/log/mongodb.log 2>/dev/null || echo "MongoDB might already be running"
            fi
        else
            echo -e "${YELLOW}MongoDB not found. Please install and start MongoDB manually.${NC}"
        fi
        
        # Create admin user
        echo ""
        echo -e "${YELLOW}Creating admin user...${NC}"
        read -p "Admin username [admin]: " ADMIN_USER
        ADMIN_USER=${ADMIN_USER:-admin}
        read -sp "Admin password: " ADMIN_PASS
        echo ""
        
        # Start backend temporarily to create user
        cd "$ROOT_DIR/backend"
        node -e "
        const mongoose = require('mongoose');
        const bcrypt = require('bcryptjs');
        
        async function createAdmin() {
            await mongoose.connect('mongodb://localhost:27017/labmonitor');
            const User = require('./models/User');
            
            const existing = await User.findOne({ username: '$ADMIN_USER' });
            if (existing) {
                console.log('Admin user already exists');
            } else {
                const hash = await bcrypt.hash('$ADMIN_PASS', 12);
                await User.create({
                    username: '$ADMIN_USER',
                    email: '$ADMIN_USER@localhost',
                    password: hash,
                    role: 'admin'
                });
                console.log('Admin user created');
            }
            await mongoose.disconnect();
        }
        createAdmin().catch(console.error);
        " 2>/dev/null || echo "Could not create admin user automatically"
        
        echo ""
        echo -e "${GREEN}╔════════════════════════════════════════════════════════════════╗${NC}"
        echo -e "${GREEN}║                    Admin Setup Complete!                        ║${NC}"
        echo -e "${GREEN}╚════════════════════════════════════════════════════════════════╝${NC}"
        echo ""
        echo -e "${YELLOW}Backend URL: $BACKEND_URL${NC}"
        echo ""
        echo -e "${BLUE}To start the server:${NC}"
        echo "  cd backend && npm start"
        echo ""
        echo -e "${BLUE}To start the frontend:${NC}"
        echo "  cd frontend && npm run dev -- --host"
        echo ""
        echo -e "${BLUE}For student devices, configure them with:${NC}"
        echo "  Backend URL: $BACKEND_URL"
        ;;
        
    2)
        echo -e "${GREEN}Setting up Student Device (Agent)...${NC}"
        
        read -p "Enter admin device IP address (e.g., 192.168.1.100): " ADMIN_IP
        BACKEND_URL="http://$ADMIN_IP:4000"
        
        # Update agent config
        echo -e "${BLUE}Updating agent configuration...${NC}"
        
        # Create backend.json for agent
        mkdir -p "$ROOT_DIR/labmonitor-agent-app/config"
        cat > "$ROOT_DIR/labmonitor-agent-app/config/backend.json" << EOF
{
  "backendUrl": "$BACKEND_URL",
  "autoConnect": true,
  "allowInsecureTLS": true
}
EOF
        
        echo -e "${GREEN}✅ Agent configuration updated${NC}"
        
        # Install agent dependencies
        echo -e "${BLUE}Installing agent dependencies...${NC}"
        cd "$ROOT_DIR/labmonitor-agent-app" && npm install
        
        echo ""
        echo -e "${GREEN}╔════════════════════════════════════════════════════════════════╗${NC}"
        echo -e "${GREEN}║                   Student Setup Complete!                       ║${NC}"
        echo -e "${GREEN}╚════════════════════════════════════════════════════════════════╝${NC}"
        echo ""
        echo -e "${YELLOW}Backend URL: $BACKEND_URL${NC}"
        echo ""
        echo -e "${BLUE}To start the agent:${NC}"
        echo "  cd labmonitor-agent-app && npm start"
        echo ""
        echo -e "${BLUE}Or build for production:${NC}"
        echo "  npm run build"
        ;;
        
    3)
        echo -e "${GREEN}Setting up Full Development Environment...${NC}"
        
        # Install all dependencies
        echo -e "${BLUE}Installing all dependencies...${NC}"
        cd "$ROOT_DIR/backend" && npm install
        cd "$ROOT_DIR/frontend" && npm install
        cd "$ROOT_DIR/labmonitor-agent-app" && npm install
        
        # Create default .env files with auto-generated secrets
        _jwt_secret=$(openssl rand -hex 32 2>/dev/null || head -c 64 /dev/urandom | xxd -p | tr -d '\n')
        _session_secret=$(openssl rand -hex 32 2>/dev/null || head -c 64 /dev/urandom | xxd -p | tr -d '\n')
        _encryption_key=$(openssl rand -hex 16 2>/dev/null || head -c 32 /dev/urandom | xxd -p | tr -d '\n')
        cat > "$ROOT_DIR/backend/.env" << EOF
NODE_ENV=development
PORT=4000
HOST=0.0.0.0
MONGODB_URI=mongodb://localhost:27017/labmonitor
JWT_SECRET=${_jwt_secret}
SESSION_SECRET=${_session_secret}
ENCRYPTION_KEY=${_encryption_key}
CORS_ORIGIN=http://localhost:5173
EOF
        
        cat > "$ROOT_DIR/frontend/.env" << EOF
VITE_API_URL=http://localhost:4000
VITE_WS_URL=ws://localhost:4000
EOF
        
        echo ""
        echo -e "${GREEN}╔════════════════════════════════════════════════════════════════╗${NC}"
        echo -e "${GREEN}║                Development Setup Complete!                      ║${NC}"
        echo -e "${GREEN}╚════════════════════════════════════════════════════════════════╝${NC}"
        echo ""
        echo -e "${BLUE}To start development:${NC}"
        echo "  Terminal 1: cd backend && npm run dev"
        echo "  Terminal 2: cd frontend && npm run dev"
        echo "  Terminal 3: cd labmonitor-agent-app && npm start"
        ;;
        
    *)
        echo -e "${RED}Invalid choice${NC}"
        exit 1
        ;;
esac

echo ""
echo -e "${BLUE}For more information, see README.md${NC}"
