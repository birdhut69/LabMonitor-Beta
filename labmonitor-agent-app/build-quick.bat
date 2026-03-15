@echo off
echo ============================================
echo   LabMonitor Agent - Quick Portable Build
echo ============================================
echo.
echo This will create a SINGLE EXE file that:
echo   - Runs directly without installation
echo   - Can be deleted to completely remove
echo   - Perfect for testing
echo.

cd /d "%~dp0"

:: Quick check
node --version >nul 2>&1
if %errorLevel% neq 0 (
    echo [ERROR] Node.js required! Download from nodejs.org
    pause
    exit /b 1
)

:: Check if node_modules exists
if not exist "node_modules" (
    echo [INFO] First run - installing dependencies...
    call npm install
)

echo [INFO] Building portable EXE...
echo.

:: Use electron-builder directly for portable
call npx electron-builder --win --config.win.target=portable -c.compression=store

if %errorLevel% neq 0 (
    echo.
    echo [ERROR] Build failed! Try:
    echo   npm install
    echo   Then run this script again
    pause
    exit /b 1
)

echo.
echo ============================================
echo   SUCCESS!
echo ============================================
echo.
echo Your portable EXE is in the 'dist' folder.
echo.
echo To run: Double-click the EXE file
echo To delete: Just delete the EXE file
echo.

:: Try to open dist folder
start "" "dist"

pause
