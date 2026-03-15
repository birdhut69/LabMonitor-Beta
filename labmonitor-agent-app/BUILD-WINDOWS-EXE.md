# LabMonitor Agent - Windows EXE Build Guide

## Quick Start (Windows)

### Option 1: Portable EXE (Recommended for Testing)
```batch
# Just run this batch file:
build-quick.bat
```

This creates a **single EXE file** that:
- ✅ Runs directly without installation
- ✅ Can be deleted to completely remove
- ✅ Perfect for testing

### Option 2: Full Build with Installer
```batch
# For installer:
build-windows-installer.bat

# For portable:
build-windows-exe.bat
```

## Build Options Comparison

| Type | File | Installation | Uninstall |
|------|------|--------------|-----------|
| **Portable** | Single .exe | None needed | Delete file |
| **Installer** | Setup.exe | Wizard | Control Panel |

## Requirements

1. **Node.js 18+** - Download from [nodejs.org](https://nodejs.org/)
2. **Windows 10/11** (64-bit)
3. **~500MB disk space** for build

## Build Steps

### 1. Install Node.js
Download and install from https://nodejs.org/

### 2. Open Command Prompt
Navigate to the agent folder:
```cmd
cd path\to\labmonitor-agent-app
```

### 3. Build the EXE

**For testing (portable, no install):**
```cmd
build-quick.bat
```

**For distribution (with installer):**
```cmd
build-windows-installer.bat
```

### 4. Find Your EXE
The EXE will be in the `dist` folder.

## Deleting / Removing

### Delete Built EXE Only
```batch
delete-exe-only.bat
```

### Complete Cleanup (removes everything)
```batch
delete-everything.bat
```

### Manual Deletion
- **Portable EXE**: Just delete the .exe file
- **Installed Version**: Control Panel → Programs → Uninstall

## Troubleshooting

### Build fails with "node-gyp" error
Install Windows Build Tools:
```cmd
npm install -g windows-build-tools
```

### Build fails with native module error
```cmd
npm run postinstall
```

### EXE doesn't start
1. Check Windows Defender isn't blocking it
2. Right-click → Run as Administrator
3. Check the logs in `%APPDATA%\LabMonitor Agent\logs`

### Screen capture not working
- Ensure the app has screen recording permissions
- Run as Administrator

## Configuration

Before building, you can configure settings in:
- `.env` file (create from `.env.example`)
- Or configure after first run in the app

## File Locations (After Install)

| Data | Location |
|------|----------|
| Config | `%APPDATA%\LabMonitor Agent\config.json` |
| Logs | `%APPDATA%\LabMonitor Agent\logs\` |
| Screenshots | `%APPDATA%\LabMonitor Agent\screenshots\` |

## Scripts Reference

| Script | Purpose |
|--------|---------|
| `build-quick.bat` | Fast portable build for testing |
| `build-windows-exe.bat` | Full portable build |
| `build-windows-installer.bat` | Create installer with uninstaller |
| `build-windows.ps1` | PowerShell build (all options) |
| `delete-exe-only.bat` | Delete dist folder only |
| `delete-everything.bat` | Full cleanup |
