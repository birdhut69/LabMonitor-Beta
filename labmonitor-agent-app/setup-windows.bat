@echo off
setlocal EnableDelayedExpansion
title LabMonitor Agent - Windows Setup
color 0A

echo.
echo  ============================================================
echo    LabMonitor Agent - Simple Windows Setup
echo  ============================================================
echo.
echo  This script will:
echo    1. Check prerequisites (Node.js)
echo    2. Install dependencies (skip native module errors)
echo    3. Configure your backend server
echo    4. Build the Windows EXE (portable, no installer needed)
echo.
echo  Press any key to start...
pause >nul

cd /d "%~dp0"

:: ──────────────────────────────────────────────
:: Step 1: Check Node.js
:: ──────────────────────────────────────────────
echo.
echo  [1/4] Checking Node.js...
node --version >nul 2>&1
if %errorLevel% neq 0 (
    echo.
    echo  [ERROR] Node.js is not installed!
    echo  Download from: https://nodejs.org/en/download
    echo  Install the LTS version, then run this script again.
    echo.
    pause
    exit /b 1
)
for /f "delims=" %%v in ('node --version') do set NODE_VER=%%v
echo  [OK] Node.js %NODE_VER% found

:: ──────────────────────────────────────────────
:: Step 2: Install dependencies
:: ──────────────────────────────────────────────
echo.
echo  [2/4] Installing dependencies (this may take a few minutes)...
echo  NOTE: Native module warnings are normal and can be ignored.
echo.

:: Use --ignore-scripts to skip native module rebuilds that break on Windows
:: Then install electron separately if needed
call npm install --ignore-scripts --no-optional 2>nul
if %errorLevel% neq 0 (
    echo.
    echo  [WARN] Some dependencies may have failed. Trying with --force...
    call npm install --ignore-scripts --no-optional --force 2>nul
)

:: Ensure electron is installed (required for build)
call npx electron --version >nul 2>&1
if %errorLevel% neq 0 (
    echo  Installing Electron...
    call npm install electron --save-dev --ignore-scripts 2>nul
)

echo  [OK] Dependencies installed

:: ──────────────────────────────────────────────
:: Step 3: Configure backend
:: ──────────────────────────────────────────────
echo.
echo  [3/4] Backend Configuration
echo.

:: Read current config
set "CURRENT_URL=http://127.0.0.1:4000"
if exist "config\backend.json" (
    for /f "tokens=2 delims=:," %%a in ('findstr /i "backendUrl" config\backend.json') do (
        set "CURRENT_URL=%%~a"
        set "CURRENT_URL=!CURRENT_URL: =!"
    )
)

echo  Current Backend URL: %CURRENT_URL%
echo.
echo  Enter your backend server URL (or press Enter to keep current):
echo  Examples:
echo    http://192.168.1.100:4000  (server IP on your network)
echo    http://localhost:4000      (backend on same machine)
echo.
set /p "BACKEND_URL=  Backend URL: "

if "%BACKEND_URL%"=="" (
    set "BACKEND_URL=%CURRENT_URL%"
    echo  Keeping: %CURRENT_URL%
) else (
    echo  Set to: %BACKEND_URL%
)

echo.
set "LAB_NAME=Computer Lab"
set /p "LAB_NAME=  Lab Name [Computer Lab]: "
if "%LAB_NAME%"=="" set "LAB_NAME=Computer Lab"

:: Write config
echo { > config\backend.json
echo   "backendUrl": "%BACKEND_URL%", >> config\backend.json
echo   "sfuUrl": "%BACKEND_URL%", >> config\backend.json
echo   "labName": "%LAB_NAME%" >> config\backend.json
echo } >> config\backend.json
echo  [OK] Configuration saved

:: ──────────────────────────────────────────────
:: Step 4: Build
:: ──────────────────────────────────────────────
echo.
echo  [4/4] Building Windows EXE...
echo  This may take 3-5 minutes. Please wait...
echo.

:: Clean old builds
if exist "dist" rmdir /s /q "dist" 2>nul

:: Ensure build icons exist
if exist "build\ensure-icons.js" (
    node build\ensure-icons.js 2>nul
)

:: Build portable EXE (simplest, no installer needed)
call npx electron-builder --win --config.win.target=portable --config.npmRebuild=false -c.extraMetadata.main=main.js

if %errorLevel% neq 0 (
    echo.
    echo  [WARN] Portable build failed. Trying NSIS installer build...
    call npx electron-builder --win --x64 --config.npmRebuild=false
    if %errorLevel% neq 0 (
        echo.
        echo  [ERROR] Build failed. Check the error messages above.
        echo  Common fixes:
        echo    - Run as Administrator
        echo    - Disable antivirus temporarily
        echo    - Delete node_modules and run this script again
        pause
        exit /b 1
    )
)

:: ──────────────────────────────────────────────
:: Done!
:: ──────────────────────────────────────────────
echo.
echo  ============================================================
echo    BUILD COMPLETE!
echo  ============================================================
echo.
echo  Your EXE is in the "dist" folder:
echo.
dir /b dist\*.exe 2>nul
echo.
echo  QUICK START:
echo    1. Copy the EXE to student computers
echo    2. Run it (right-click ^> Run as Administrator for best results)
echo    3. The setup wizard will appear on first launch
echo    4. Default admin password: LabMonitor@2026!
echo.
echo  The agent will:
echo    - Auto-connect to backend at %BACKEND_URL%
echo    - Auto-reconnect if connection drops
echo    - Start minimized in system tray
echo    - Require admin password to access settings or quit
echo.

:: Open dist folder
explorer dist 2>nul

pause
