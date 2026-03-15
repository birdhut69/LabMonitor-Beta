# LabMonitor Agent - Deployment Scripts

This folder contains ready-to-use scripts for deploying the LabMonitor Agent to multiple Windows devices.

---

## 📁 Files Overview

### Batch Scripts (Windows)
- **`deploy-silent.bat`** - Silent installation on single PC
- **`deploy-with-config.bat`** - Silent install with pre-configured backend URL
- **`deploy-to-network.bat`** - Batch deployment to multiple PCs (requires PSExec)
- **`computers.txt`** - List of target computer names (one per line)

### PowerShell Scripts (Advanced)
- **`Deploy-LabMonitorAgent.ps1`** - Advanced PowerShell deployment with parallel processing

---

## 🚀 Quick Start

### 1. Single Device Deployment

**Run on target PC as Administrator:**
```batch
deploy-silent.bat
```

**What it does:**
1. Checks for existing installation
2. Installs agent silently
3. Verifies installation
4. Starts agent

---

### 2. Pre-configured Deployment

**Edit `deploy-with-config.bat` and set your backend URL:**
```batch
set BACKEND_URL=http://192.168.1.100:4000
```

**Run as Administrator:**
```batch
deploy-with-config.bat
```

**Or pass backend URL as parameter:**
```batch
deploy-with-config.bat http://192.168.1.100:4000
```

**What it does:**
1. Pre-configures backend URL in registry
2. Installs agent silently
3. Creates config file with backend URL
4. Starts agent (setup wizard will be skipped if URL is valid)

---

### 3. Network Deployment (Multiple PCs)

#### Prerequisites
1. **PSExec** - Download from: https://docs.microsoft.com/sysinternals/downloads/psexec
2. **Admin privileges** on all target computers
3. **Network share** accessible to all computers

#### Setup
1. Edit `computers.txt` and add your computer names:
```
LAB-PC-01
LAB-PC-02
LAB-PC-03
```

2. Copy installer to network share or keep in same directory as script

3. Run as Administrator:
```batch
deploy-to-network.bat
```

**What it does:**
1. Pings each computer to check if online
2. Copies installer to `C:\Temp\` on each PC
3. Executes silent installation remotely
4. Verifies installation
5. Starts agent
6. Shows deployment summary

---

### 4. PowerShell Deployment (Advanced)

**Prerequisites:**
- PowerShell 5.1 or later
- Admin privileges
- WinRM enabled on target computers

**Setup:**
1. Edit `computers.txt` with target computer names

2. Run PowerShell as Administrator:
```powershell
# Deploy to all computers
.\Deploy-LabMonitorAgent.ps1 -BackendUrl "http://192.168.1.100:4000"

# Deploy with custom settings
.\Deploy-LabMonitorAgent.ps1 `
    -BackendUrl "http://192.168.1.100:4000" `
    -ComputerListFile "computers.txt" `
    -InstallerPath ".\LabMonitor-Agent-Setup-1.0.0.exe" `
    -MaxConcurrent 10

# Verify only (check installation status)
.\Deploy-LabMonitorAgent.ps1 `
    -BackendUrl "http://192.168.1.100:4000" `
    -VerifyOnly
```

**Features:**
- Parallel deployment (default: 5 concurrent)
- Progress tracking
- Detailed error reporting
- CSV export of results
- Verify-only mode (no changes)

---

## 🔧 Configuration

### Backend URL Methods

#### Method 1: Edit Script
Open `deploy-with-config.bat` and change:
```batch
set BACKEND_URL=http://YOUR-SERVER-IP:4000
```

#### Method 2: Command Line Parameter
```batch
deploy-with-config.bat http://YOUR-SERVER-IP:4000
```

#### Method 3: PowerShell Parameter
```powershell
.\Deploy-LabMonitorAgent.ps1 -BackendUrl "http://YOUR-SERVER-IP:4000"
```

---

## 📋 Computer List Format

**File:** `computers.txt`

**Format:**
- One computer name per line
- Comments start with `#`
- Empty lines ignored

**Example:**
```
# Lab computers
LAB-PC-01
LAB-PC-02
LAB-PC-03

# Teacher computer
TEACHER-PC-01

# Spare devices
SPARE-01
SPARE-02
```

---

## 🛠️ Troubleshooting

### "Access Denied" Error
**Cause:** Script not running with admin privileges  
**Solution:** Right-click script → "Run as Administrator"

### "PSExec not found"
**Cause:** PSExec not in PATH or same directory  
**Solution:** Download PSExec and place in same folder as script

### "Computer offline or unreachable"
**Cause:** Target PC is turned off, network issue, or wrong name  
**Solution:** 
1. Verify computer name: `ping COMPUTER-NAME`
2. Check network connectivity
3. Ensure PC is powered on
4. Verify firewall allows ping

### "Installation failed"
**Cause:** Installer not found or corrupted  
**Solution:** 
1. Verify installer exists: `dir LabMonitor-Agent-Setup-1.0.0.exe`
2. Re-download installer if corrupted
3. Check available disk space on target PC

### "Agent not starting"
**Cause:** Installation incomplete or missing dependencies  
**Solution:**
1. Check logs: `%APPDATA%\LabMonitor Agent\logs\`
2. Verify installation: `C:\Program Files\LabMonitor Agent\`
3. Try manual start: Run agent executable as admin

---

## 📊 Verification

### Check Single PC
```batch
# Check if installed
dir "C:\Program Files\LabMonitor Agent"

# Check if running
tasklist | findstr "LabMonitor"

# Check auto-start
reg query "HKLM\Software\Microsoft\Windows\CurrentVersion\Run" /v LabMonitorAgent

# Check background mode
reg query "HKLM\Software\LabMonitor\Agent" /v BackgroundMode
```

### Check All PCs (PowerShell)
```powershell
# Run verification script
.\Deploy-LabMonitorAgent.ps1 `
    -BackendUrl "http://192.168.1.100:4000" `
    -VerifyOnly

# Or manual check
$computers = Get-Content "computers.txt" | Where-Object { $_ -notmatch "^#" }
foreach ($pc in $computers) {
    $installed = Test-Path "\\$pc\C$\Program Files\LabMonitor Agent\LabMonitor Agent.exe"
    Write-Host "$pc : $installed"
}
```

### Check Backend
```bash
# From backend server
curl http://localhost:4000/api/devices

# Should list all connected agents
```

---

## 🔒 Security Considerations

### Admin Privileges Required
All scripts require Administrator privileges because:
- Installation to `C:\Program Files\` requires admin
- Registry writes to HKLM require admin
- System-wide auto-start requires admin

### Network Security
When deploying over network:
- Ensure secure network (not public WiFi)
- Use VPN if deploying remotely
- Verify installer integrity (hash check)

### Pre-configured Backend URL
If using pre-configured backend URL:
- Backend URL is stored in registry (readable by all users)
- Backend URL is stored in config file (readable by all users)
- Consider HTTPS for backend if exposing to internet

---

## 📝 Deployment Workflow

### Recommended Steps

1. **Test on 5 sample devices**
   ```batch
   # On each test PC
   deploy-with-config.bat http://192.168.1.100:4000
   ```

2. **Verify test devices**
   ```powershell
   .\Deploy-LabMonitorAgent.ps1 -VerifyOnly
   ```

3. **Deploy to 20% of devices** (staged rollout)
   ```powershell
   # Edit computers.txt with first 20% of devices
   .\Deploy-LabMonitorAgent.ps1 -BackendUrl "http://192.168.1.100:4000"
   ```

4. **Monitor for 1 week**
   - Check backend dashboard
   - Verify all devices connecting
   - Test features (broadcast, commands, etc.)

5. **Deploy to remaining devices**
   ```powershell
   # Edit computers.txt with remaining devices
   .\Deploy-LabMonitorAgent.ps1 -BackendUrl "http://192.168.1.100:4000"
   ```

6. **Final verification**
   ```powershell
   .\Deploy-LabMonitorAgent.ps1 -VerifyOnly
   ```

---

## 🆘 Support

### Get Help
- **Documentation:** `../PRODUCTION_DEPLOYMENT_GUIDE.md` (full guide)
- **Quick Start:** `../QUICK_START_PRODUCTION.md`
- **Issues:** [GitHub Issues](https://github.com)
- **Email:** support@labmonitor.com

### Report Issues
When reporting issues, include:
1. Computer name where error occurred
2. Error message (exact text)
3. Deployment script used
4. Windows version
5. Agent log files: `%APPDATA%\LabMonitor Agent\logs\`

---

## 📚 Additional Resources

- **Full Deployment Guide:** `../PRODUCTION_DEPLOYMENT_GUIDE.md`
- **Quick Reference:** `../QUICK_START_PRODUCTION.md`
- **Security Guide:** `../SECURITY.md`
- **Backend Setup:** `../../backend/README.md`

---

**Version:** 1.0.0  
**Last Updated:** November 2025  
**Supported OS:** Windows 10/11 (x64)
