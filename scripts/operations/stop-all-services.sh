#!/bin/bash

echo "🛑 Stopping LabMonitor Services..."
echo ""

# Stop Agent
echo "1️⃣ Stopping Agent..."
pkill -f "electron.*labmonitor-agent-app"
sleep 1

# Stop Frontend
echo "2️⃣ Stopping Frontend..."
pkill -f "vite.*frontend"
sleep 1

# Stop Backend
echo "3️⃣ Stopping Backend..."
pkill -f "node.*backend/index.js"
sleep 1

# Stop MongoDB (optional - comment out if you want to keep it running)
# echo "4️⃣ Stopping MongoDB..."
# brew services stop mongodb-community

echo ""
echo "✅ All services stopped!"
echo ""
echo "Note: MongoDB is still running. To stop it: brew services stop mongodb-community"
