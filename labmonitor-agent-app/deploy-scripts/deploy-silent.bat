@echo off
REM LabMonitor Agent - Silent Deployment Script
REM Run as Administrator on each target PC

echo ========================================
echo  LabMonitor Agent - Silent Deployment
echo ========================================
echo.

REM Check for admin privileges
net session >nul 2>&1
if %errorLevel% neq 0 (
    echo ERROR: This script requires Administrator privileges!
    echo Right-click and select "Run as Administrator"
    pause
    exit /b 1
)

echo [1/4] Checking for existing installation...
if exist "C:\Program Files\LabMonitor Agent\LabMonitor Agent.exe" (
    echo Found existing installation. Uninstalling...
    "C:\Program Files\LabMonitor Agent\Uninstall LabMonitor Agent.exe" /S
    timeout /t 5 /nobreak >nul
    echo Uninstall complete.
) else (
    echo No existing installation found.
)

echo.
echo [2/4] Installing LabMonitor Agent...

REM Check if installer exists in current directory
if not exist "%~dp0LabMonitor-Agent-Setup-1.0.0.exe" (
    echo ERROR: Installer not found: LabMonitor-Agent-Setup-1.0.0.exe
    echo Please ensure the installer is in the same directory as this script.
    pause
    exit /b 1
)

REM Silent installation
"%~dp0LabMonitor-Agent-Setup-1.0.0.exe" /S

REM Wait for installation to complete
echo Waiting for installation to complete...
timeout /t 15 /nobreak >nul

echo.
echo [3/4] Verifying installation...

if exist "C:\Program Files\LabMonitor Agent\LabMonitor Agent.exe" (
    echo ✓ Installation successful
) else (
    echo ✗ Installation failed - executable not found
    pause
    exit /b 1
)

REM Verify registry entries
reg query "HKLM\Software\Microsoft\Windows\CurrentVersion\Run" /v LabMonitorAgent >nul 2>&1
if %errorLevel% equ 0 (
    echo ✓ Auto-start configured
) else (
    echo ✗ Auto-start not configured
)

reg query "HKLM\Software\LabMonitor\Agent" /v BackgroundMode >nul 2>&1
if %errorLevel% equ 0 (
    echo ✓ Background mode enabled
) else (
    echo ✗ Background mode not set
)

echo.
echo [4/4] Starting agent...

REM Start the agent
start "" "C:\Program Files\LabMonitor Agent\LabMonitor Agent.exe"

timeout /t 3 /nobreak >nul

REM Verify agent is running
tasklist | findstr /i "LabMonitor Agent.exe" >nul
if %errorLevel% equ 0 (
    echo ✓ Agent started successfully
) else (
    echo ✗ Agent failed to start
)

echo.
echo ========================================
echo  Deployment Complete!
echo ========================================
echo.
echo The agent will:
echo  - Run in system tray (background mode)
echo  - Show setup wizard on first run
echo  - Auto-start on every boot
echo.
echo Computer: %COMPUTERNAME%
echo User: %USERNAME%
echo Installation Path: C:\Program Files\LabMonitor Agent
echo.
pause
