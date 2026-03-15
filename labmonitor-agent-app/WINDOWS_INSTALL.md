Windows Service Installation Guide for LabMonitor Agent

Overview
--------
This guide explains how to install LabMonitor Agent as a Windows Service (headless) using the provided installer script. The installer copies the built app to `C:\Program Files\LabMonitor`, sets NTFS ACLs to harden files, and creates a Windows Service.

Prerequisites
-------------
- Build the Windows distribution using `npm run pack:win` (produces `dist\win-unpacked`).
- Run installer with Administrator privileges (right-click -> Run as administrator).
- Code-signed binaries are strongly recommended for production.

Install steps (automated)
-------------------------
1. Open an elevated (Administrator) Command Prompt or PowerShell.
2. Run the bundled installer script from the app folder:

```powershell
cd "C:\path\to\labmonitor-agent-app"
install_windows_service.bat
```

What the installer does
-----------------------
- Verifies the build in `dist\win-unpacked` exists.
- Copies files to `C:\Program Files\LabMonitor`.
- Sets permissions: Administrators and SYSTEM get full control; Users are denied delete (best-effort).
- Creates a Windows Service named `LabMonitorAgent` and sets restart-on-failure.
- Starts the service.

Post-install commands (manual troubleshooting)
---------------------------------------------
# Check service status (elevated PowerShell)
Get-Service -Name LabMonitorAgent

# Query process
tasklist | findstr "LabMonitor"

# View service events (Event Viewer) or use the built-in logs under the agent's log folder (if configured).

Uninstall
---------
1. Stop and remove the service (elevated PowerShell):

```powershell
sc stop LabMonitorAgent
sc delete LabMonitorAgent
```

2. Remove files from `C:\Program Files\LabMonitor` (Administrator):

```powershell
Remove-Item -Recurse -Force "C:\Program Files\LabMonitor"
```

Hardening notes
---------------
- Preventing an administrator from uninstalling or deleting software is not possible; these steps raise the bar for non-admin users.
- Use Group Policy, AppLocker, and device management (Intune, SCCM) to enforce install/uninstall policies.
- Sign the executable and enable `VERIFY_CODE_SIGNATURE` to ensure tamper detection on startup.

If you want, I can:
- Generate a signed MSI installer (requires signing cert) and add an unattended install option.
- Add a PowerShell-based bootstrap that enrolls the agent with your backend and creates service with the correct environment variables (Admin IP / Lab name).
