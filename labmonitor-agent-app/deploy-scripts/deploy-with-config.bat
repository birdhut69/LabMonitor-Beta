@echo off
REM LabMonitor Agent - Silent Deployment with Pre-configured Backend
REM Run as Administrator

echo ========================================
echo  LabMonitor Agent - Configured Deployment
echo ========================================
echo.

REM ============================================
REM CONFIGURATION: Set your backend URL here
REM ============================================
set BACKEND_URL=http://192.168.1.100:4000

REM Alternatively, accept backend URL as parameter
if not "%~1"=="" set BACKEND_URL=%~1

echo Backend URL: %BACKEND_URL%
echo.

REM Check for admin privileges
net session >nul 2>&1
if %errorLevel% neq 0 (
    echo ERROR: This script requires Administrator privileges!
    pause
    exit /b 1
)

echo [1/5] Pre-configuring backend URL...
reg add "HKLM\Software\LabMonitor\Agent" /v BackendUrl /t REG_SZ /d "%BACKEND_URL%" /f >nul 2>&1
if %errorLevel% equ 0 (
    echo ✓ Backend URL configured in registry
) else (
    echo ⚠ Failed to set registry value
)

echo.
echo [2/5] Checking for existing installation...
if exist "C:\Program Files\LabMonitor Agent\LabMonitor Agent.exe" (
    echo Uninstalling existing version...
    "C:\Program Files\LabMonitor Agent\Uninstall LabMonitor Agent.exe" /S
    timeout /t 5 /nobreak >nul
)

echo.
echo [3/5] Installing LabMonitor Agent...

if not exist "%~dp0LabMonitor-Agent-Setup-1.0.0.exe" (
    echo ERROR: Installer not found!
    pause
    exit /b 1
)

"%~dp0LabMonitor-Agent-Setup-1.0.0.exe" /S
timeout /t 15 /nobreak >nul

echo.
echo [4/5] Creating config file...

REM Create config directory
if not exist "C:\Program Files\LabMonitor Agent\config" mkdir "C:\Program Files\LabMonitor Agent\config"

REM Create backend.json with pre-configured URL
echo {"backendUrl":"%BACKEND_URL%"} > "C:\Program Files\LabMonitor Agent\config\backend.json"
echo ✓ Config file created

echo.
echo [5/5] Starting agent...
start "" "C:\Program Files\LabMonitor Agent\LabMonitor Agent.exe"
timeout /t 3 /nobreak >nul

echo.
echo ========================================
echo  Deployment Complete!
echo ========================================
echo.
echo Configuration:
echo  - Backend URL: %BACKEND_URL%
echo  - Auto-start: Enabled
echo  - Background mode: Enabled
echo.
echo The setup wizard will be skipped if backend
echo URL is valid and reachable.
echo.
pause
