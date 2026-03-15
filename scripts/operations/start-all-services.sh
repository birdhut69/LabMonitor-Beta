#!/bin/bash

echo "🚀 Starting LabMonitor Services..."
echo ""

# 1. Start MongoDB
echo "1️⃣ Starting MongoDB..."
brew services start mongodb-community 2>&1 | grep -v "successfully started"
sleep 2

# 2. Start Backend
echo "2️⃣ Starting Backend..."
cd backend
node index.js > ../logs/backend.log 2>&1 &
BACKEND_PID=$!
echo "   Backend PID: $BACKEND_PID"
sleep 3

# 3. Start Frontend
echo "3️⃣ Starting Frontend..."
cd ../frontend
npm run dev > ../logs/frontend.log 2>&1 &
FRONTEND_PID=$!
echo "   Frontend PID: $FRONTEND_PID"
sleep 2

# 4. Start Agent
echo "4️⃣ Starting Agent..."
cd ../labmonitor-agent-app
AGENT_DEBUG_NO_KIOSK=1 npm start &
AGENT_PID=$!
echo "   Agent PID: $AGENT_PID"

echo ""
echo "✅ All services started!"
echo ""
echo "📊 Service URLs:"
echo "   Backend:  http://127.0.0.1:4000"
echo "   Frontend: http://localhost:5173"
echo "   SFU:      http://127.0.0.1:4002"
echo ""
echo "🛑 To stop all services: pkill -f 'node.*index.js|vite|electron'"
echo ""
echo "Waiting for services... Press Ctrl+C to exit script (services will continue running)"
sleep 5
echo "✅ Services are running in background"
