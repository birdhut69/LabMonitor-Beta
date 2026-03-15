# LabMonitor — Complete Lab Deployment & Setup Guide

> **Version:** 2026.02 | **Target:** 50–200 student devices  
> **Platforms:** Windows 10/11 (primary), macOS, Linux  
> **Network:** Works on both Ethernet and WiFi — no special adapters required

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Hardware Requirements](#2-hardware-requirements)
3. [Step 1: Set Up the Admin/Server Machine](#3-step-1-set-up-the-adminserver-machine)
4. [Step 2: Configure the Network](#4-step-2-configure-the-network)
5. [Step 3: Build & Deploy the Agent](#5-step-3-build--deploy-the-agent)
6. [Step 4: Mass Deployment (GPO / Scripts)](#6-step-4-mass-deployment)
7. [Step 5: Verify Everything Works](#7-step-5-verify-everything-works)
8. [WiFi vs Ethernet — How LabMonitor Works on Both](#8-wifi-vs-ethernet)
9. [Student Security — Preventing Agent Tampering](#9-student-security)
10. [Performance Optimization for 100+ Devices](#10-performance-optimization)
11. [Tailscale Setup — Access Dashboard from Anywhere](#11-tailscale-setup)
12. [Troubleshooting](#12-troubleshooting)
13. [Quick Reference Card](#13-quick-reference)

---

## 1. Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                        ADMIN MACHINE                            │
│                    (Windows/Mac/Linux)                           │
│                                                                 │
│   ┌──────────┐  ┌──────────────┐  ┌─────────────┐              │
│   │ Backend  │  │  Frontend    │  │  MongoDB     │              │
│   │ :4000    │  │  :5173       │  │  :27017      │              │
│   │ (API+WS) │  │  (Dashboard) │  │  (Database)  │              │
│   └────┬─────┘  └──────────────┘  └─────────────┘              │
│        │         ▲                                              │
│        │ WebSocket (persistent)    ▲ HTTP (browser)             │
└────────┼─────────┼──────────────────────────────────────────────┘
         │         │
    ┌────┴─────────┴────┐      LAN / WiFi / Tailscale
    │    Network         │
    │  (Switch/Router)   │
    └──┬────┬────┬───┬───┘
       │    │    │   │
  ┌────┴┐ ┌┴───┐│ ┌─┴───┐
  │PC-01│ │PC-02│ │PC-N  │     Student machines with Agent
  │Agent│ │Agent│ │Agent │     (runs as background service)
  └─────┘ └────┘  └─────┘
```

**Key points:**
- Backend + Frontend run on **one admin machine** (teacher's PC or a dedicated server)
- Each student PC runs the **LabMonitor Agent** (Electron app, runs at startup, hidden)
- Communication is via **WebSocket** — works on Ethernet AND WiFi
- Agent auto-reconnects if network drops (exponential backoff, max 30s delay)

---

## 2. Hardware Requirements

### Admin/Server Machine

| Component | Minimum (50 PCs) | Recommended (100+ PCs) |
|-----------|-------------------|------------------------|
| CPU | Intel i5 / Ryzen 5 | Intel i7 / Ryzen 7 |
| RAM | 8 GB | 16 GB |
| Storage | 50 GB SSD | 100 GB SSD |
| Network | 100 Mbps Ethernet | 1 Gbps Ethernet |
| OS | Windows 10/11, Ubuntu 22+, macOS | Any |

### Student Machines

| Component | Minimum |
|-----------|---------|
| CPU | Any dual-core |
| RAM | 4 GB |
| OS | Windows 10/11 (primary support), macOS, Linux |
| Network | Ethernet OR WiFi (either works) |

### Network Equipment

| Item | Details |
|------|---------|
| Switch/Router | Gigabit managed switch recommended |
| WiFi AP | Any enterprise AP (Ubiquiti, TP-Link Omada, etc.) |
| DHCP | Router's built-in DHCP is fine |

---

## 3. Step 1: Set Up the Admin/Server Machine

### 3.1 Install Prerequisites

```bash
# Install Node.js 18+ (LTS)
# Windows: Download from https://nodejs.org
# macOS: brew install node
# Ubuntu: curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs

node --version   # Should be 18.x or 20.x

# Install MongoDB 7.0+
# Windows: Download from https://www.mongodb.com/try/download/community
# macOS: brew install mongodb-community
# Ubuntu: https://www.mongodb.com/docs/manual/tutorial/install-mongodb-on-ubuntu/

# Install PM2 (production process manager)
npm install -g pm2
```

### 3.2 Clone & Install Backend

```bash
# Clone the project (or copy from USB)
cd /opt  # or any directory
git clone <your-repo-url> labmonitor
cd labmonitor

# Install backend dependencies
cd backend
npm install --production

# Create production .env file
cat > .env << 'EOF'
NODE_ENV=production
PORT=4000
MONGODB_URI=mongodb://localhost:27017/labmonitor

# CRITICAL: Generate secure secrets (run: node -e "console.log(require('crypto').randomBytes(64).toString('hex'))")
JWT_SECRET=<paste-64-char-hex-here>
SESSION_SECRET=<paste-64-char-hex-here>
ENCRYPTION_KEY=<paste-32-char-string-here>

# Network: Allow all lab IPs (for LAN use)
LAN_TESTING=true
ALLOW_CORS_ALL=true

# Performance tuning for 100+ devices
CMD_ACK_TIMEOUT_MS=8000
CMD_MAX_RETRIES=3
SCREENSHOT_RETENTION_MS=86400000
EOF

# Generate secrets automatically
node -e "
const c = require('crypto');
const lines = require('fs').readFileSync('.env', 'utf8');
let result = lines
  .replace('<paste-64-char-hex-here>', c.randomBytes(64).toString('hex'))
  .replace('<paste-64-char-hex-here>', c.randomBytes(64).toString('hex'))
  .replace('<paste-32-char-string-here>', c.randomBytes(16).toString('hex'));
require('fs').writeFileSync('.env', result);
console.log('✅ Secrets generated');
"

# Seed the admin user
npm run seed
# Default login: admin / admin (CHANGE THIS IMMEDIATELY)

# Run database migrations
npm run migrate:up
```

### 3.3 Start Backend with PM2

```bash
# Start in cluster mode (uses all CPU cores)
pm2 start ecosystem.config.js --env production

# Save PM2 process list (survives reboot)
pm2 save

# Set PM2 to start on boot
pm2 startup
# Copy and run the command it gives you

# Verify
pm2 status
pm2 logs --lines 20
```

### 3.4 Build & Serve Frontend

```bash
cd ../frontend
npm install

# Build for production
VITE_BACKEND_URL=http://<ADMIN-IP>:4000 npm run build

# Serve with a simple static server or Nginx
npm install -g serve
serve -s dist -l 5173 &

# Or better: use PM2
pm2 serve dist 5173 --name labmonitor-frontend --spa
pm2 save
```

### 3.5 Verify Server

Open a browser and go to: `http://localhost:5173`  
Login with `admin` / `admin`, then **immediately change the password** in Settings.

---

## 4. Step 2: Configure the Network

### Option A: Static IP for Admin Machine (Recommended)

1. **Set a static IP** on the admin machine:
   - Windows: Settings → Network → Ethernet/WiFi → IP assignment → Manual  
   - Example: `192.168.1.100`, Subnet: `255.255.255.0`, Gateway: `192.168.1.1`

2. **Reserve this IP in your DHCP** server (router admin page) so no other device gets it

3. **Update the config**:
   ```bash
   # In labmonitor.config.js
   BACKEND_URL: 'http://192.168.1.100:4000'
   ```

### Option B: Use Hostname (Works with DHCP)

If you cannot set a static IP (shared with IT department):

```bash
# Windows: Use the computer name
BACKEND_URL: 'http://ADMIN-PC-NAME:4000'

# macOS: Use .local
BACKEND_URL: 'http://admin-mac.local:4000'

# Check your hostname:
# Windows: hostname
# macOS: scutil --get LocalHostName
```

### Firewall Rules

On the admin machine, open these ports:

```bash
# Windows (run as Administrator)
netsh advfirewall firewall add rule name="LabMonitor Backend" dir=in action=allow protocol=tcp localport=4000
netsh advfirewall firewall add rule name="LabMonitor Frontend" dir=in action=allow protocol=tcp localport=5173

# macOS
sudo /usr/libexec/ApplicationFirewall/socketfilterfw --add /usr/local/bin/node
sudo /usr/libexec/ApplicationFirewall/socketfilterfw --unblockapp /usr/local/bin/node

# Ubuntu
sudo ufw allow 4000/tcp
sudo ufw allow 5173/tcp
```

---

## 5. Step 3: Build & Deploy the Agent

### 5.1 Configure the Agent

Edit `labmonitor.config.js` in the project root:

```javascript
module.exports = {
  URLS: {
    // Use YOUR admin machine's IP address
    BACKEND_URL: 'http://192.168.1.100:4000',
    SFU_URL: 'http://192.168.1.100:4002',
    FRONTEND_URL: 'http://192.168.1.100:5173',
  },
  // ... rest of config
};
```

### 5.2 Build the Agent

```bash
cd labmonitor-agent-app

# Install dependencies
npm install

# Build for Windows (creates .exe installer)
npm run build:win
# Output: dist/LabMonitor Agent Setup *.exe

# Build for macOS
npm run build:mac
# Output: dist/LabMonitor Agent-*.dmg

# Build for Linux
npm run build:linux
# Output: dist/LabMonitor-Agent-*.AppImage
```

### 5.3 Distribute the Installer

**Method 1: USB Drive**
1. Copy the `.exe` installer to a USB drive
2. Walk around and install on each PC
3. Run the installer as Administrator

**Method 2: Shared Network Folder**
1. Create a shared folder on the admin PC: `\\ADMIN-PC\LabMonitor$`
2. Copy the `.exe` there
3. On each student PC, open `\\ADMIN-PC\LabMonitor$\Setup.exe`

**Method 3: Group Policy (Best for 50+ PCs)** — See Step 4

### 5.4 Install on a Student PC

```powershell
# Run as Administrator
.\LabMonitor-Agent-Setup-1.0.0.exe /S

# The installer will:
# 1. Install to C:\Program Files\LabMonitor Agent\
# 2. Create a registry entry for auto-start
# 3. Start the agent immediately
# 4. The agent runs hidden (no visible window)
```

### 5.5 Configure Agent on Student PC

Create the system-level config file:

```powershell
# Windows (run as Administrator)
mkdir "C:\ProgramData\LabMonitor" -Force
@"
{
  "backendUrl": "http://192.168.1.100:4000",
  "sfuUrl": "http://192.168.1.100:4002",
  "deviceName": "$env:COMPUTERNAME"
}
"@ | Out-File "C:\ProgramData\LabMonitor\config.json" -Encoding utf8
```

---

## 6. Step 4: Mass Deployment

### PowerShell Deployment Script

Save this as `deploy-agent.ps1` and run from the admin machine:

```powershell
# Deploy LabMonitor Agent to multiple PCs
# Usage: .\deploy-agent.ps1 -ComputerList "PC-01,PC-02,PC-03"
# Or:    .\deploy-agent.ps1 -LabPrefix "LAB" -Start 1 -End 50

param(
    [string]$ComputerList = "",
    [string]$LabPrefix = "PC",
    [int]$Start = 1,
    [int]$End = 30,
    [string]$InstallerPath = "\\$env:COMPUTERNAME\LabMonitor$\LabMonitor-Agent-Setup.exe",
    [string]$BackendUrl = "http://192.168.1.100:4000"
)

# Build computer list
$computers = if ($ComputerList) {
    $ComputerList -split ","
} else {
    $Start..$End | ForEach-Object { "$LabPrefix-$($_.ToString('D2'))" }
}

$results = @()

foreach ($pc in $computers) {
    $pc = $pc.Trim()
    Write-Host "Deploying to $pc..." -ForegroundColor Cyan
    
    try {
        # Test connectivity
        if (!(Test-Connection $pc -Count 1 -Quiet)) {
            Write-Host "  SKIP: $pc is offline" -ForegroundColor Yellow
            $results += [PSCustomObject]@{ PC=$pc; Status="Offline" }
            continue
        }

        # Copy installer
        $remotePath = "\\$pc\C$\Temp\LabMonitor-Setup.exe"
        Copy-Item $InstallerPath $remotePath -Force

        # Create config
        $configJson = @{
            backendUrl = $BackendUrl
            sfuUrl = $BackendUrl -replace ':4000', ':4002'
            deviceName = $pc
        } | ConvertTo-Json
        
        $remoteConfig = "\\$pc\C$\ProgramData\LabMonitor\config.json"
        New-Item -Path (Split-Path $remoteConfig) -ItemType Directory -Force | Out-Null
        $configJson | Out-File $remoteConfig -Encoding utf8

        # Run installer silently
        Invoke-Command -ComputerName $pc -ScriptBlock {
            Start-Process "C:\Temp\LabMonitor-Setup.exe" -ArgumentList "/S" -Wait -NoNewWindow
            Remove-Item "C:\Temp\LabMonitor-Setup.exe" -Force
        } -ErrorAction Stop

        Write-Host "  OK: $pc deployed successfully" -ForegroundColor Green
        $results += [PSCustomObject]@{ PC=$pc; Status="Deployed" }
    }
    catch {
        Write-Host "  FAIL: $pc - $($_.Exception.Message)" -ForegroundColor Red
        $results += [PSCustomObject]@{ PC=$pc; Status="Failed: $($_.Exception.Message)" }
    }
}

# Summary
Write-Host "`n=== Deployment Summary ===" -ForegroundColor White
$results | Format-Table -AutoSize
$deployed = ($results | Where-Object Status -eq "Deployed").Count
Write-Host "Deployed: $deployed / $($results.Count)" -ForegroundColor $(if ($deployed -eq $results.Count) { "Green" } else { "Yellow" })
```

### Group Policy (Active Directory)

If your lab uses Active Directory:

1. Copy the `.exe` to `\\domain-controller\NETLOGON\LabMonitor\`
2. Create a GPO:  
   `Computer Configuration → Policies → Software Settings → Software Installation`
3. Or use a **Startup Script**:
   ```
   Computer Configuration → Policies → Windows Settings → Scripts → Startup
   ```
   Script: `\\NETLOGON\LabMonitor\install.bat`

`install.bat`:
```batch
@echo off
if exist "C:\Program Files\LabMonitor Agent\LabMonitor Agent.exe" exit /b 0
start /wait "" "\\NETLOGON\LabMonitor\LabMonitor-Agent-Setup.exe" /S
mkdir "C:\ProgramData\LabMonitor" 2>nul
copy /y "\\NETLOGON\LabMonitor\config.json" "C:\ProgramData\LabMonitor\config.json"
```

---

## 7. Step 5: Verify Everything Works

### On the Admin Machine

```bash
# Check backend health
curl http://localhost:4000/api/health
# Expected: {"status":"ok","database":"connected","devices":{"total":N,"online":N}}

# Check PM2
pm2 status
# Should show 'labmonitor-backend' as 'online'
```

### On the Dashboard

1. Open `http://<admin-ip>:5173` in a browser
2. Login with admin credentials
3. Go to **Dashboard** — you should see all connected devices
4. Try:
   - Click a device → View screenshot
   - Send a command (lock screen, message)
   - Start exam mode on a few devices
   - Check the Activity Log

### On a Student PC

```powershell
# Check if agent is running
Get-Process "LabMonitor Agent" -ErrorAction SilentlyContinue
# Should show a process

# Check agent logs
Get-Content "$env:APPDATA\LabMonitor Agent\logs\agent.log" -Tail 20

# Try to kill it (should fail — agent is protected)
Stop-Process -Name "LabMonitor Agent" -Force
# Agent should restart automatically within 5-10 seconds
```

---

## 8. WiFi vs Ethernet — How LabMonitor Works on Both

### The Problem

> "Sometimes students use WiFi and sometimes Ethernet is not connected"

### The Solution — Already Built In

LabMonitor is **network-agnostic**. The agent connects to the backend via WebSocket using the configured `BACKEND_URL` (IP or hostname). It doesn't matter whether the student's PC is connected via:

- **Ethernet cable** (most reliable)
- **WiFi** (works fine, just make sure same network)
- **Switching between them** (agent auto-reconnects)

### What Happens When Network Changes

| Scenario | What Happens |
|----------|-------------|
| WiFi disconnects | Agent detects loss, starts reconnecting (1s → 30s backoff) |
| Switch from WiFi to Ethernet | Agent detects new IP, reconnects automatically |
| Switch from Ethernet to WiFi | Same — auto-reconnects with new IP |
| Network goes down entirely | Agent queues all commands to disk, replays when back |
| Student disconnects network | Admin sees device go "Offline" in dashboard |

### Network Resilience Features Already Built In

1. **Exponential backoff reconnection**: 1s → 1.8s → 3.2s → ... → max 30s
2. **Persistent message queue**: Up to 10,000 messages saved to disk during disconnection
3. **Heartbeat monitoring**: 30s ping/pong — detects stale connections within 60s
4. **Network change detection**: Polls every 10s for IP/WiFi/interface changes
5. **WiFi power management disabled**: Agent disables WiFi adapter power saving on Windows

### Tips for WiFi Labs

1. **Use hostname instead of IP** in `BACKEND_URL`:
   ```
   BACKEND_URL: 'http://ADMIN-PC-NAME:4000'
   ```
   Hostnames work regardless of IP changes.

2. **Ensure same subnet**: All machines (admin + students) must be on the same network/VLAN.

3. **WiFi bandwidth**: For 100 devices sending screenshots over WiFi:
   - Each screenshot ≈ 30-80 KB (compressed JPEG)
   - At 1 screenshot every 2 seconds = 15-40 KB/s per device
   - 100 devices = 1.5-4 MB/s total (easily handled by any WiFi 5/6 AP)

4. **Enterprise WiFi**: If using WPA2-Enterprise (802.1X), make sure agents can authenticate before the user logs in (machine certificates or pre-authentication).

---

## 9. Student Security — Preventing Agent Tampering

### Already-Implemented Protections

| Protection | How It Works |
|------------|-------------|
| **Admin password to quit** | Students can't close the agent without knowing the password (default: `LabMonitor@2026!`) |
| **Auto-restart on crash** | If agent crashes, it immediately relaunches itself |
| **Process protection (Win)** | Agent runs at HIGH priority; difficult to kill |
| **DevTools blocked** | F12, Ctrl+Shift+I completely disabled in production |
| **Debugger detection** | Agent exits if `--inspect` or `--debug` flags are detected |
| **Code signature verification** | Verifies ASAR integrity at startup |
| **Single instance lock** | Prevents running duplicate agents |
| **Stealth mode** | No tray icon, completely hidden from users |
| **Rate-limited auth** | 5 wrong passwords → 15-minute lockout |
| **Navigation blocked** | Agent windows can't navigate to external URLs |
| **Self-healing watchdog** | External watchdog process restarts agent if killed |
| **HMAC command signing** | Commands verified with timestamp + HMAC to prevent replay attacks |

### Additional Hardening Steps for Production

**1. Change the default admin password:**
```javascript
// On each agent, or via remote command from dashboard:
// Default is: LabMonitor@2026!
// Change to something unique for your lab
```

**2. Block Task Manager (Windows GPO):**
```
Computer Configuration → Administrative Templates → System → Ctrl+Alt+Del Options
→ Remove Task Manager: Enabled
```

**3. Restrict student accounts:**
```powershell
# Create restricted student accounts (non-admin)
net user Student1 P@ssw0rd /add
net localgroup Administrators Student1 /delete

# Students without admin rights CANNOT:
# - Install/uninstall software
# - Kill protected processes
# - Modify Program Files
# - Change startup programs
# - Modify registry (HKLM)
```

**4. Use Windows Software Restriction Policy:**
```
Computer Configuration → Windows Settings → Security Settings → Software Restriction Policies
→ Additional Rules → Block: cmd.exe, powershell.exe, regedit.exe, taskkill.exe
```

**5. Hide the agent install directory:**
```powershell
# Set hidden + system attributes
attrib +h +s "C:\Program Files\LabMonitor Agent" /S /D
```

**6. Can a student access the Admin Dashboard?**

**No**, because:
- The dashboard requires **JWT authentication** (username + password)
- Default rate limit: 200 requests/minute per IP
- Failed logins are rate-limited and logged
- The dashboard URL is on the **admin machine**, not the student machine
- There's no link or shortcut to it on student machines

**Extra precaution**: Set `ALLOWED_ORIGINS` in the `.env` to restrict which IPs can access the dashboard:
```bash
# Only allow admin machine's browser
ALLOWED_ORIGINS=http://192.168.1.100:5173,http://localhost:5173
```

---

## 10. Performance Optimization for 100+ Devices

### Backend Tuning (already optimized)

| Setting | Current | For 100+ Devices |
|---------|---------|-------------------|
| PM2 instances | `max` (all cores) | Keep `max` |
| DB pool | 20 connections | Increase to 30 for 150+ |
| Device cache TTL | 5s | Keep 5s |
| WS heartbeat | 30s | Keep 30s |
| Rate limit | 200/min | Increase to 500/min for 100+ |
| Screenshot quality | 70% JPEG | Lower to 60% for slow WiFi |
| Screenshot interval | 2000ms | Increase to 3000ms for WiFi |

### .env Performance Settings

```bash
# Add to backend/.env for 100+ devices:

# Increase worker pool
PM2_INSTANCES=max
UV_THREADPOOL_SIZE=16

# Increase connection limits
MAX_CONNECTIONS_PER_DEVICE=3
MAX_TOTAL_CONNECTIONS=500

# Reduce screenshot load
SCREENSHOT_QUALITY=60
SCREENSHOT_MAX_WIDTH=1280

# Increase rate limits for many devices
RATE_LIMIT_MAX=500

# MongoDB optimization
MONGODB_URI=mongodb://localhost:27017/labmonitor?maxPoolSize=30&minPoolSize=5
```

### MongoDB Optimization

```bash
# Create indexes for performance (run once)
mongosh labmonitor --eval '
  db.devices.createIndex({ isOnline: 1, lastSeen: -1 });
  db.devices.createIndex({ deviceId: 1 }, { unique: true });
  db.devices.createIndex({ lab: 1, isOnline: 1 });
  db.commands.createIndex({ deviceId: 1, status: 1, createdAt: -1 });
  db.commands.createIndex({ status: 1, createdAt: 1 }, { expireAfterSeconds: 86400 });
  db.screenshots.createIndex({ deviceId: 1, createdAt: -1 });
  db.screenshots.createIndex({ createdAt: 1 }, { expireAfterSeconds: 86400 });
  db.logs.createIndex({ deviceId: 1, createdAt: -1 });
  db.logs.createIndex({ createdAt: 1 }, { expireAfterSeconds: 604800 });
  print("Indexes created successfully");
'
```

### Network Performance

```
Bandwidth estimate for 100 devices:
- Status updates: ~500 bytes × 100 devices × 1/30s = 1.6 KB/s
- Screenshots: ~50 KB × 100 devices × 1/3s = 1.6 MB/s (only when viewing)
- Commands: negligible (sporadic, <1 KB each)
- WebSocket overhead: ~200 bytes × 100 devices × 1/30s = 0.6 KB/s

Total sustained: ~1.7 MB/s (14 Mbps) — ANY Gigabit switch handles this easily
WiFi: A single WiFi 5 AP (802.11ac) handles 300+ Mbps — plenty for 100 devices
```

---

## 11. Tailscale Setup — Access Dashboard from Anywhere

### What is Tailscale?

Tailscale creates a **secure VPN mesh network** using WireGuard. It lets you access your lab's dashboard from your phone, home PC, or anywhere — without port forwarding, dynamic DNS, or firewall changes.

**Free tier**: 3 users, 100 devices — more than enough for a lab admin.

### Step-by-Step Setup

#### Step 1: Create a Tailscale Account

1. Go to [https://login.tailscale.com/start](https://login.tailscale.com/start)
2. Sign up with Google, Microsoft, or GitHub
3. You'll get a **tailnet** (your private network, e.g., `yourname.ts.net`)

#### Step 2: Install Tailscale on the Admin Machine

```bash
# Windows
# Download from: https://tailscale.com/download/windows
# Run the installer, sign in when prompted

# macOS
brew install tailscale
# Or download from: https://tailscale.com/download/mac

# Ubuntu/Debian
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up

# Verify
tailscale status
# You'll see your machine listed with a Tailscale IP (e.g., 100.x.y.z)
tailscale ip -4
# Example output: 100.64.0.1
```

#### Step 3: Install Tailscale on Your Phone/Home PC

1. **iPhone/Android**: Install "Tailscale" from App Store / Play Store
2. **Home PC**: Download from [tailscale.com/download](https://tailscale.com/download)
3. Sign in with the **same account** used in Step 1
4. Once connected, run `tailscale status` — you should see both devices

#### Step 4: Access the Dashboard Remotely

Once both devices are on the same tailnet:

```
# From your phone/home browser, open:
http://100.64.0.1:5173

# Replace 100.64.0.1 with your admin machine's Tailscale IP
# (find it with: tailscale ip -4 on the admin machine)
```

**That's it!** No port forwarding, no firewall changes needed.

#### Step 5: Use MagicDNS (Optional but Recommended)

Tailscale provides automatic DNS so you don't need to remember IPs:

1. Go to [Tailscale Admin Console](https://login.tailscale.com/admin/dns)  
2. Enable **MagicDNS**
3. Your admin machine is now accessible as:
   ```
   http://admin-pc.tailnet-name.ts.net:5173
   ```
4. Even better — set a short machine name:
   ```bash
   # On admin machine
   sudo tailscale set --hostname=labmonitor
   ```
   Now access from anywhere:
   ```
   http://labmonitor.tailnet-name.ts.net:5173
   ```

#### Step 6: Enable HTTPS (Optional)

Tailscale can auto-provision HTTPS certificates:

1. In Tailscale Admin → DNS → Enable **HTTPS Certificates**
2. On admin machine:
   ```bash
   tailscale cert labmonitor.tailnet-name.ts.net
   ```
3. Configure the backend to use the cert, or use Tailscale's built-in proxy:
   ```bash
   tailscale serve --bg 5173
   ```
   Now access: `https://labmonitor.tailnet-name.ts.net`

#### Step 7: Share Access with Other Teachers (Optional)

1. Go to Tailscale Admin → Users → **Invite user**
2. Share the invite link with the other teacher
3. They install Tailscale, sign in, and can access the dashboard immediately
4. Set ACLs to restrict what they can access:

```json
// In Tailscale Admin → Access Controls → Edit
{
  "acls": [
    {
      "action": "accept",
      "src": ["group:teachers"],
      "dst": ["tag:labserver:5173", "tag:labserver:4000"]
    }
  ],
  "groups": {
    "group:teachers": ["teacher1@gmail.com", "teacher2@gmail.com"]
  },
  "tagOwners": {
    "tag:labserver": ["autogroup:admin"]
  }
}
```

Then tag the admin machine:
```bash
sudo tailscale up --advertise-tags=tag:labserver
```

#### Step 8: Exit Node (Access Student PCs Remotely — Advanced)

If you also want to remotely control student PCs:

1. On admin machine:
   ```bash
   sudo tailscale up --advertise-exit-node
   ```
2. In Tailscale Admin → Machines → Admin PC → Enable Exit Node
3. On your phone/home:
   ```bash
   tailscale up --exit-node=admin-pc
   ```
4. Now ALL your traffic routes through the lab — you can access student PCs, printers, etc.

---

### Tailscale Quick Reference

| Task | Command |
|------|---------|
| Check status | `tailscale status` |
| Get Tailscale IP | `tailscale ip -4` |
| List all devices | `tailscale status --json` |
| Ping a device | `tailscale ping labmonitor` |
| Connect | `tailscale up` |
| Disconnect | `tailscale down` |
| Set hostname | `tailscale set --hostname=labmonitor` |
| Generate HTTPS cert | `tailscale cert labmonitor.ts.net` |
| Serve port publicly | `tailscale serve --bg 5173` |

---

## 12. Troubleshooting

### Agent Won't Connect

```powershell
# 1. Check if agent is running
Get-Process "LabMonitor Agent" -ErrorAction SilentlyContinue

# 2. Check agent logs
Get-Content "$env:APPDATA\LabMonitor Agent\logs\agent.log" -Tail 30

# 3. Test connectivity to backend
Test-NetConnection -ComputerName 192.168.1.100 -Port 4000

# 4. Check if backend URL is configured correctly
Get-Content "C:\ProgramData\LabMonitor\config.json"

# 5. Re-run the agent manually for verbose output
& "C:\Program Files\LabMonitor Agent\LabMonitor Agent.exe"
```

### Dashboard Shows Devices as Offline

1. **Check backend logs**: `pm2 logs --lines 50`
2. **Check WebSocket**: Open browser DevTools → Network → WS tab
3. **Restart backend**: `pm2 restart labmonitor-backend`
4. **Check MongoDB**: `mongosh --eval "db.adminCommand('ping')"`

### Screenshots Are Slow

```bash
# Reduce quality in .env
SCREENSHOT_QUALITY=50
SCREENSHOT_MAX_WIDTH=960

# Increase interval (less frequent)
# In labmonitor.config.js:
SCREENSHOT_INTERVAL: 3000   # 3 seconds instead of 2
```

### Exam Mode Not Working

1. Check frontend console for errors (F12 → Console)
2. Verify the route: `curl -X POST http://localhost:4000/api/devices/exam-mode/start -H "Content-Type: application/json" -H "Authorization: Bearer <your-token>" -d '{"examName":"Test","deviceIds":[],"settings":{}}'`
3. Check agent logs on student PC for exam commands

---

## 13. Quick Reference

### Default Credentials

| Service | Username | Password |
|---------|----------|----------|
| Dashboard | admin | admin (CHANGE THIS) |
| Agent exit password | — | LabMonitor@2026! |
| MongoDB | — | No auth (local only) |

### Default Ports

| Service | Port |
|---------|------|
| Backend API + WebSocket | 4000 |
| Frontend Dashboard | 5173 |
| SFU (Screen Broadcast) | 4002 |
| MongoDB | 27017 |

### Key File Locations

| File | Purpose |
|------|---------|
| `backend/.env` | Production secrets |
| `labmonitor.config.js` | Shared config (URLs, settings) |
| `C:\ProgramData\LabMonitor\config.json` | Agent config (per-device) |
| `backend/ecosystem.config.js` | PM2 production settings |
| `backend/logs/` | Backend logs |
| `%APPDATA%\LabMonitor Agent\logs\` | Agent logs (per student PC) |

### Key Commands

```bash
# Backend
pm2 start ecosystem.config.js --env production   # Start
pm2 restart labmonitor-backend                     # Restart
pm2 stop labmonitor-backend                        # Stop
pm2 logs --lines 50                                # View logs
pm2 monit                                          # Live monitoring

# Database
npm run seed                   # Create admin user
npm run migrate:up             # Run migrations
npm run migrate:status         # Check migration status

# Agent
npm run build:win              # Build Windows installer
npm run build:mac              # Build macOS installer
node configure-agent.js        # Interactive agent configuration
```

---

## Deployment Checklist

- [ ] Admin machine has static IP or reserved DHCP
- [ ] Node.js 18+ installed
- [ ] MongoDB 7+ installed and running
- [ ] Backend `.env` has secure secrets (not defaults)
- [ ] Backend running via PM2 with `pm2 startup`
- [ ] Frontend built and served
- [ ] Firewall ports 4000, 5173 open
- [ ] `labmonitor.config.js` has correct `BACKEND_URL`
- [ ] Agent built with `npm run build:win`
- [ ] Agent installer tested on one student PC
- [ ] Agent connects and appears in dashboard
- [ ] Admin password changed from default
- [ ] Agent exit password changed from default
- [ ] Student accounts are non-admin (Standard User)
- [ ] Task Manager restricted via GPO (optional)
- [ ] Exam mode tested end-to-end
- [ ] Tailscale installed for remote access (optional)
- [ ] Backups configured for MongoDB
