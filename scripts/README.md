# 📜 LabMonitor Scripts Directory

This directory contains organized scripts for LabMonitor installation, operations, and maintenance.

## 📁 Directory Structure

```
scripts/
├── installation/          Service installation scripts
│   ├── install_linux_service.sh
│   ├── install_macos_service.sh
│   └── install_windows_service.bat
└── operations/            Operational scripts
    ├── start-all-services.sh
    └── stop-all-services.sh
```

## 🔧 Installation Scripts

### Linux Service Installation
```bash
sudo ./scripts/installation/install_linux_service.sh
```
Installs LabMonitor as a systemd service on Linux systems.

**Features:**
- Creates systemd service file
- Configures auto-start on boot
- Sets up proper permissions
- Enables service management via systemctl

**Usage:**
```bash
sudo systemctl start labmonitor
sudo systemctl status labmonitor
sudo systemctl stop labmonitor
```

---

### macOS Service Installation
```bash
sudo ./scripts/installation/install_macos_service.sh
```
Installs LabMonitor as a LaunchDaemon on macOS systems.

**Features:**
- Creates LaunchDaemon plist file
- Configures auto-start on boot
- Sets up proper permissions
- Enables service management via launchctl

**Usage:**
```bash
sudo launchctl load /Library/LaunchDaemons/com.labmonitor.plist
sudo launchctl unload /Library/LaunchDaemons/com.labmonitor.plist
```

---

### Windows Service Installation
```batch
install_windows_service.bat
```
Installs LabMonitor as a Windows Service (requires Administrator privileges).

**Features:**
- Creates Windows Service
- Configures auto-start on boot
- Sets up proper permissions
- Enables service management via services.msc

**Usage:**
```batch
REM Run as Administrator
net start LabMonitor
net stop LabMonitor
```

---

## ⚙️ Operational Scripts

### Start All Services
```bash
./scripts/operations/start-all-services.sh
```
Starts all LabMonitor components in the correct order.

**Starts:**
1. MongoDB (if not running)
2. Backend server
3. Frontend development server
4. WebSocket server
5. Broadcast server

**Environment:**
- Development mode by default
- Loads environment variables from `.env`
- Displays status for each service

---

### Stop All Services
```bash
./scripts/operations/stop-all-services.sh
```
Gracefully stops all LabMonitor services.

**Stops:**
1. Broadcast server
2. WebSocket server
3. Frontend server
4. Backend server
5. MongoDB (optional)

**Features:**
- Graceful shutdown
- Waits for processes to terminate
- Cleans up PID files
- Displays shutdown status

---

## 🚀 Quick Start

### Development Environment

1. **Start all services:**
   ```bash
   ./scripts/operations/start-all-services.sh
   ```

2. **Access the application:**
   - Frontend: http://localhost:5173
   - Backend API: http://localhost:4000
   - WebSocket: ws://localhost:4000

3. **Stop all services:**
   ```bash
   ./scripts/operations/stop-all-services.sh
   ```

### Production Installation

1. **Choose your platform:**
   - Linux: `sudo ./scripts/installation/install_linux_service.sh`
   - macOS: `sudo ./scripts/installation/install_macos_service.sh`
   - Windows: Run `install_windows_service.bat` as Administrator

2. **Start the service:**
   - Linux: `sudo systemctl start labmonitor`
   - macOS: `sudo launchctl load /Library/LaunchDaemons/com.labmonitor.plist`
   - Windows: `net start LabMonitor`

---

## 📝 Script Permissions

Make sure scripts have execute permissions:

```bash
# Installation scripts
chmod +x scripts/installation/install_linux_service.sh
chmod +x scripts/installation/install_macos_service.sh

# Operational scripts
chmod +x scripts/operations/start-all-services.sh
chmod +x scripts/operations/stop-all-services.sh
```

---

## 🔒 Security Notes

### Installation Scripts
- Require sudo/administrator privileges
- Modify system service configurations
- Review scripts before running with elevated privileges

### Operational Scripts
- Run with user privileges
- Check environment variables
- Ensure `.env` file exists and is configured

---

## 🐛 Troubleshooting

### Services Won't Start
```bash
# Check logs
tail -f logs/backend.log
tail -f logs/frontend.log

# Check port availability
lsof -i :4000  # Backend + WebSocket
lsof -i :5173  # Frontend
```

### Permission Denied
```bash
# Fix script permissions
chmod +x scripts/**/*.sh

# Fix log directory permissions
chmod 755 logs/
```

### Service Installation Fails
```bash
# Check system compatibility
uname -a
node --version
npm --version

# Verify paths in installation scripts
cat scripts/installation/install_*.sh
```

---

## 📚 Additional Resources

- **Main Documentation:** [../README.md](../README.md)
- **Quick Start Guide:** [../QUICK_START.md](../QUICK_START.md)
- **Production Deployment:** [../PRODUCTION_DEPLOYMENT_GUIDE.md](../PRODUCTION_DEPLOYMENT_GUIDE.md)
- **API Documentation:** [../API_DOCUMENTATION.md](../API_DOCUMENTATION.md)

---

## 🤝 Contributing

When adding new scripts:

1. Place them in the appropriate subdirectory
2. Add execute permissions
3. Document in this README
4. Include error handling
5. Add usage examples

---

**Last Updated:** November 11, 2025
**Version:** 1.0.0
