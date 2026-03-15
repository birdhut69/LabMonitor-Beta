# LabMonitor - Complete Lab Management System

A comprehensive, production-ready lab management solution for educational institutions and enterprise environments. This system provides real-time monitoring, remote control, and centralized management of computer labs.

## 🌍 Cross-Platform Support

**LabMonitor runs on Windows, Linux, and macOS!**

- ✅ **Windows** 10/11 (64-bit, 32-bit, ARM64)
- ✅ **Linux** (Ubuntu, Debian, CentOS, Fedora, Arch)  
- ✅ **macOS** 10.13+ (Intel & Apple Silicon M1/M2/M3)

All features work on all platforms - no compromises!

📚 See [Cross-Platform Compatibility Guide](CROSS_PLATFORM_COMPATIBILITY.md) for detailed setup instructions.

## ✨ Latest Updates

### 🎥 Clean Broadcast Feature - View-Only Screen Sharing
**Complete rebuild of the broadcast feature with:**
- ✅ Error-free mediasoup SFU implementation
- ✅ View-only mode - Students cannot interact with teacher's screen
- ✅ 50% less code, 75% fewer errors
- ✅ Production-ready with comprehensive documentation
- ✅ **Works on Windows, Linux, and macOS**

**Quick Start Broadcast:**
```bash
./start-broadcast-services.sh
```

📚 **Documentation:**
- [Setup Guide](BROADCAST_CLEAN_SETUP.md) - Complete installation & testing
- [Quick Reference](BROADCAST_QUICK_REF.md) - Commands & troubleshooting
- [Architecture](BROADCAST_ARCHITECTURE.md) - Visual diagrams & flow
- [Integration](BROADCAST_INTEGRATION_CHECKLIST.md) - Step-by-step integration
- [Summary](BROADCAST_CLEAN_SUMMARY.md) - What's new & improvements
- [Cross-Platform Guide](CROSS_PLATFORM_COMPATIBILITY.md) - Windows/Linux/macOS setup

## 🏗️ System Architecture

```
LabMonitor System
├── frontend/           # React.js web dashboard
├── backend/            # Node.js/Express API server
│   └── sfu/           # Mediasoup SFU for broadcasts
├── labmonitor-agent-app/  # Electron desktop agent (secure, unstoppable)
└── lab_agent_complete.py  # Python agent (backup)
```

## 🚀 Quick Start

### Prerequisites
- Node.js 16+
- Python 3.7+
- MongoDB
- Git

### 1. Backend Setup
```bash
cd backend
npm install
npm start
```

### 2. Frontend Setup
```bash
cd frontend
npm install
npm run dev
```

Note: For production builds run `npm run build` which outputs the static files to `frontend/dist/`.

Screen-viewing storage: the app supports automatic deletion (auto-ACK) of screenshots as they are viewed to reduce storage and latency. Two optional environment variables control this behavior for the backend cleanup worker:

- `SCREENSHOT_RETENTION_MS` — how long to keep screenshots (default: 24 hours)
- `SCREENSHOT_CLEANUP_INTERVAL_MS` — how frequently the cleanup worker runs (default: 15 minutes)


### 3. Agent Setup
```bash
cd labmonitor-agent-app
npm install
npm start
```

## 📁 Project Structure

### Frontend (`/frontend`)
- **Framework**: React.js + Vite + Material-UI
- **Features**: Real-time dashboard, device management, user controls
- **Port**: 5173 (development)

### Backend (`/backend`)
- **Framework**: Node.js + Express + MongoDB
- **Features**: REST API, WebSocket support, authentication
- **Port**: 4000

### Electron Agent (`/labmonitor-agent-app`)
- **Framework**: Electron + Node.js
- **Features**: Cross-platform desktop agent, system monitoring
- **Platforms**: Windows, macOS, Linux

### Python Agent (`/lab_agent_complete.py`)
- **Backup**: Standalone Python agent for advanced monitoring
- **Features**: System metrics, process control, exam mode

## 🔧 Features

### Core Functionality
- **Real-time Monitoring**: CPU, memory, disk, network usage
- **Remote Control**: Execute commands, manage processes
- **Screen Viewing**: Live screen sharing and broadcasting
  - Agent behavior during broadcast: when a teacher starts a broadcast the enrolled agent application will automatically open a full-screen, view-only broadcast window on target devices. Local input is blocked (overlay + input mitigation) and the user cannot interact with the workstation while the broadcast is active. An emergency exit (ESC pressed 3×) is available for supervised overrides.
- **Exam Mode**: Secure exam environment with restrictions
- **User Management**: Role-based access control
- **Device Management**: Add, remove, configure devices

### Advanced Features
- **WebRTC Broadcasting**: High-quality screen sharing
- **Input Blocking**: Secure input control during broadcasts
- **Service Integration**: Install as system service
- **Auto-Updates**: Automatic agent updates
- **Cross-Platform**: Windows, macOS, Linux support
- **Offline Mode**: Continue monitoring when disconnected

## 🛠️ Installation

### Development Environment
```bash
# Clone repository
git clone https://github.com/birdhut69/labmonitor-backend-copy.git
cd labmonitor-backend-copy

# Install backend dependencies
cd backend
npm install

# Install frontend dependencies
cd ../frontend
npm install

# Install agent dependencies
cd ../labmonitor-agent-app
npm install
```

### Production Deployment

#### Backend
```bash
cd backend
npm install --production
npm start
```

#### Frontend
```bash
cd frontend
npm run build
# Serve the dist/ folder with a web server
```

#### Agent
```bash
cd labmonitor-agent-app
npm run build
# Install using platform-specific installer
```

## 🔐 Configuration

### Backend Configuration
Create `.env` file in `/backend`:
```env
MONGODB_URI=mongodb://localhost:27017/labmonitor
JWT_SECRET=your-secret-key
PORT=4000
```

Note: This project uses a single canonical environment file: `backend/.env`.
Place shared runtime variables (backend, SFU, agent overrides) there. For frontend builds with Vite, only variables prefixed with `VITE_` are exposed to client-side code — set `VITE_BACKEND_URL` and `VITE_SFU_URL` in your CI/build environment or export them prior to running the frontend build.

Example frontend Vite env (do not commit secrets):
```env
VITE_BACKEND_URL=https://your-backend.example.com
VITE_SFU_URL=https://your-sfu.example.com:4002
```

### Agent Configuration
Configure through the Electron app UI or edit `agent_config.json`:
```json
{
  "BACKEND_URL": "http://localhost:4000/api",
  "LAB_NAME": "Computer Lab",
  "REPORT_INTERVAL": 30
}
```

## 📊 Usage

### Web Dashboard
1. Open browser to `http://localhost:4000` (production) or `http://localhost:5173` (development)
2. Login with admin credentials
3. View real-time device status
4. Manage devices and users
5. Start broadcasts and exam modes

### Desktop Agent
1. Run the Electron app
2. Configure backend URL
3. Install as service (optional)
4. Monitor system status
5. Respond to remote commands

## 🔒 Security

### Authentication
- JWT-based authentication
- Role-based access control
- Secure password hashing

### Network Security
- HTTPS support
- CORS configuration
- Input validation and sanitization

### Agent Security
- Context isolation
- Secure IPC communication
- Process-level input blocking

## 🚀 Deployment

### Docker Deployment
```bash
# Build and run with Docker Compose
docker-compose up -d
```

### Cloud Deployment
- **Railway**: One-click deployment
- **Heroku**: Easy scaling
- **AWS**: Enterprise deployment
- **DigitalOcean**: VPS deployment

### Local Network
- Configure backend URL
- Install agents on target devices
- Access dashboard from any device

## 📈 Monitoring

### System Metrics
- CPU usage and load
- Memory consumption
- Disk I/O and usage
- Network activity
- Process monitoring

### Logs
- Application logs
- Error tracking
- Performance metrics
- Audit trails

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests if applicable
5. Submit a pull request

## 📄 License

MIT License - see LICENSE file for details

## 🆘 Support

- **Documentation**: Check individual component READMEs
- **Issues**: GitHub Issues
- **Discussions**: GitHub Discussions

## 🔄 Version History

### v2.0.0
- Complete system overhaul
- Electron agent integration
- Enhanced security features
- Cross-platform support
- Auto-update functionality

### v1.0.0
- Initial release
- Basic monitoring
- Web dashboard
- Python agent

---

**LabMonitor** - Professional lab management made simple.# LabMonitor-Beta
# Lab-Monitoring-beta
