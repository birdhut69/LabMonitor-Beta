@echo off
echo ============================================
echo   LabMonitor Agent - Windows Installer Builder
echo ============================================
echo.

cd /d "%~dp0"

:: Check Node.js
node --version >nul 2>&1
if %errorLevel% neq 0 (
    echo [ERROR] Node.js is not installed!
    pause
    exit /b 1
)

echo [1/4] Cleaning previous builds...
if exist "dist" rmdir /s /q "dist"

echo.
echo [2/4] Installing dependencies...
call npm install

echo.
echo [3/4] Building Windows Installer (NSIS)...
echo [INFO] This creates a proper Windows installer with:
echo        - Desktop shortcut
echo        - Start menu shortcut
echo        - Uninstaller in Control Panel
echo.

call npm run build:win-installer

if %errorLevel% neq 0 (
    echo [ERROR] Build failed!
    pause
    exit /b 1
)

echo.
echo ============================================
echo    SUCCESS! Installer created in: dist\
echo ============================================
echo.

dir /b dist\*Setup*.exe 2>nul
echo.

echo To install on Windows:
echo   1. Copy the Setup EXE to target machine
echo   2. Run the installer
echo   3. Follow installation wizard
echo.
echo To uninstall:
echo   - Go to Control Panel ^> Programs ^> Uninstall
echo   - Find 'LabMonitor Agent' and uninstall
echo.

pause
