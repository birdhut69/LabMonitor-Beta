# LabMonitor Agent - Quick Setup Guide

Get the agent running on student computers in 5 minutes!

## 📋 Prerequisites

1. **Backend Server Running**: The LabMonitor backend must be running on your admin machine
2. **Network Connectivity**: All computers must be on the same network
3. **Node.js 16+**: Required for building (not required on student machines after install)

---

## 🚀 Quick Setup (3 Steps)

### Step 1: Configure Backend URL

Find your backend server's IP address:

**On the Backend Server (Admin Machine):**
```bash
# macOS
ipconfig getifaddr en0

# Windows (in CMD)
ipconfig

# Linux
hostname -I | awk '{print $1}'
```

Write down the IP (e.g., `192.168.1.100`)

### Step 2: Configure & Build the Agent

```bash
# Navigate to agent directory
cd labmonitor-agent-app

# Install dependencies
npm install

# Run interactive configuration
npm run configure
```

The configuration script will:

- ✅ Save the backend URL
- ✅ Provide next steps

**Or manually edit** `config/backend.json`:
```json
{
  "backendUrl": "http://192.168.1.100:5001"
}
```

### Step 3: Build & Deploy

```bash
# Build for your platform
npm run build:mac    # macOS
npm run build:win    # Windows  
npm run build:linux  # Linux

# Or build for all platforms
npm run pack:all
```

Built files appear in `dist/` folder.

---

## 🖥️ Installing on Student Computers

### macOS

1. Copy `dist/mac/LabMonitor Agent.app` to student computer
2. Move to `/Applications` folder
3. Run installer script:
```bash
./install_macos_service.sh
```

The agent will:
- ✅ Start automatically on boot
- ✅ Run in system tray
- ✅ Connect to backend automatically

### Windows

1. Copy the built `.exe` from `dist/` to student computer
2. Run as Administrator:
```cmd
install_windows_service.bat
```

Or use the Setup Wizard:
- Run `LabMonitor Agent.exe`
- Complete the setup wizard
- Enable "Start at login"

### Linux

1. Copy the AppImage or deb file from `dist/`
2. Run installer:
```bash
sudo ./install_linux_service.sh
```

---

## ⚡ Auto-Start on Boot

The agent automatically starts on boot when installed as a service:

| Platform | Service Type | Auto-Start |
|----------|--------------|------------|
| macOS | LaunchAgent | ✅ Yes |
| Windows | Registry + Service | ✅ Yes |
| Linux | systemd | ✅ Yes |

---

## 🔧 Configuration Options

### Backend URL Priority

The agent checks for backend URL in this order:
1. Environment variable: `BACKEND_URL`
2. Config file: `config/backend.json`
3. Stored value from setup wizard
4. Default: `http://localhost:5001`

### Background Mode

The agent runs in "background mode" by default:
- No visible window
- System tray icon only
- Automatic connection to backend
- Heartbeat every 15 seconds

---

## ✅ Verify Installation

1. **Check System Tray**: Look for the LabMonitor icon
2. **Check Dashboard**: Open `http://YOUR_BACKEND:5001/dashboard`
3. **Verify Device**: The computer should appear in the Devices list

---

## 🔍 Troubleshooting

### Agent Not Connecting

1. Verify backend is running: `curl http://YOUR_BACKEND:5001/api/health`
2. Check firewall allows port 4000
3. Verify IP address is correct in `config/backend.json`

### Agent Not Starting on Boot

**macOS:**
```bash
# Check if LaunchAgent is loaded
launchctl list | grep labmonitor

# Manually load
launchctl load ~/Library/LaunchAgents/com.labmonitor.agent.plist
```

**Windows:**
```cmd
# Check registry
reg query "HKLM\Software\Microsoft\Windows\CurrentVersion\Run" /v LabMonitorAgent
```

**Linux:**
```bash
# Check systemd service
systemctl status labmonitor-agent
```

### View Logs

- **macOS**: `~/Library/Logs/LabMonitor/`
- **Windows**: `%APPDATA%/LabMonitor Agent/logs/`
- **Linux**: `/var/log/labmonitor/`

---

## 📱 Features After Installation

Once running, the agent provides:

- 📊 **Real-time Monitoring**: CPU, memory, disk usage sent to dashboard
- 🖥️ **Screen Viewing**: Admin can view student screens
- 📢 **Broadcast Viewing**: Students can view admin's shared screen
- 🔒 **Exam Mode**: Lock down the computer during exams
- 💬 **Messaging**: Receive messages from admin
- ⚡ **Remote Commands**: Shutdown, restart, lock screen
- 🎯 **Roll Number Assignment**: Prompt students to enter their roll number

---

## 🆘 Need Help?

1. Check logs in the locations above
2. Use `npm run configure` to test connection
3. Restart the agent from system tray
4. Contact your system administrator

---

**Tip**: For large deployments, you can pre-configure `config/backend.json` before distributing the agent to all computers!
