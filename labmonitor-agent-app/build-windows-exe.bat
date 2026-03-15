@echo off
echo ============================================
echo    LabMonitor Agent - Windows EXE Builder
echo ============================================
echo.

cd /d "%~dp0"

:: Check Node.js
node --version >nul 2>&1
if %errorLevel% neq 0 (
    echo [ERROR] Node.js is not installed!
    echo Download from: https://nodejs.org/
    pause
    exit /b 1
)

echo [1/4] Cleaning previous builds...
if exist "dist" rmdir /s /q "dist"
echo [OK] Clean complete

echo.
echo [2/4] Installing dependencies...
call npm install
if %errorLevel% neq 0 (
    echo [ERROR] Failed to install dependencies!
    pause
    exit /b 1
)
echo [OK] Dependencies installed

echo.
echo [3/4] Building Windows EXE...
echo [INFO] This may take several minutes...
echo.

:: Build portable EXE (no installation required)
call npm run build:win-portable

if %errorLevel% neq 0 (
    echo.
    echo [ERROR] Build failed!
    echo [TIP] Try running: npm cache clean --force
    echo [TIP] Then run this script again
    pause
    exit /b 1
)

echo.
echo [4/4] Build complete!
echo.
echo ============================================
echo    SUCCESS! EXE files created in: dist\
echo ============================================
echo.

:: Show output files
echo Output files:
dir /b dist\*.exe 2>nul
echo.

echo To run the agent:
echo   1. Go to the 'dist' folder
echo   2. Run 'LabMonitor Agent*.exe'
echo.
echo To delete/uninstall:
echo   - Simply delete the EXE file
echo   - Or delete the entire 'dist' folder
echo.

pause
