@echo off
setlocal EnableDelayedExpansion
REM ===================================================================
REM  LabMonitor Server -- One-Click Production Installer
REM  For College Labs -- Works WITH or WITHOUT internet.
REM
REM  Double-click this file to install EVERYTHING:
REM    Server (Backend + Frontend + Database + Auto-Start Service)
REM    Agent config package for student PCs
REM    Firewall rules, watchdog, management tools
REM
REM  Result: System service that auto-starts on boot, no login needed.
REM ===================================================================

:: ---------------------------------------------------------------
:: ANTI-LOOP GUARD: Prevent infinite re-elevation cycles.
:: ---------------------------------------------------------------
if defined LABMONITOR_ELEVATED goto :already_elevated

:: Check for admin rights and self-elevate if needed
net session >nul 2>&1
if %errorlevel% equ 0 goto :already_elevated

echo.
echo  Requesting Administrator privileges...
echo.
powershell -NoProfile -Command ^
    "Start-Process cmd.exe -ArgumentList '/c set LABMONITOR_ELEVATED=1 && \"%~f0\"' -Verb RunAs -Wait"
exit /b %errorlevel%

:already_elevated
set "LABMONITOR_ELEVATED="

title LabMonitor Server -- College Production Installer
color 0B

echo.
echo  ================================================================
echo       LabMonitor Server -- College Production Installer
echo  ================================================================
echo.
echo  This will FULLY install LabMonitor as a SYSTEM SERVICE:
echo.
echo    [x] Node.js 20 LTS (runtime)
echo    [x] MongoDB Community (database service)
echo    [x] PM2 Process Manager (auto-restart on crash)
echo    [x] Backend API + WebSocket + SFU server
echo    [x] Frontend dashboard (built + served on same port)
echo    [x] Database migrations + indexes + admin user
echo    [x] Production .env with secure secrets
echo    [x] Firewall rules for LAN access (ports 4000, 4002, 10000-10100)
echo    [x] SYSTEM SERVICE: auto-start on boot (no login needed)
echo    [x] MongoDB service: auto-restart on failure
echo    [x] PM2: auto-restart backend on crash
echo    [x] Watchdog: health checks every 60 seconds
echo    [x] LAN-ONLY mode: forces local network connections
echo    [x] Management scripts (control-panel, logs, health)
echo    [x] Agent config package (ready for student PCs)
echo.
echo  After installation:
echo    - Server runs as SYSTEM service (survives reboots)
echo    - Dashboard: http://SERVER_IP:4000
echo    - Login: admin / [your password]
echo.
echo  ================================================================
echo.

:: ---------------------------------------------------------------
:: Auto-detect ALL LAN IPs (cross-subnet awareness)
:: ---------------------------------------------------------------
set "SERVER_IP=localhost"
set "IP_COUNT=0"
echo  Detected LAN interfaces:
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /R "IPv4.*192\. IPv4.*10\. IPv4.*172\."') do (
    for /f "tokens=* delims= " %%b in ("%%a") do (
        set /a IP_COUNT+=1
        echo    - %%b
        if "!SERVER_IP!"=="localhost" set "SERVER_IP=%%b"
    )
)

:: Trim leading space
for /f "tokens=* delims= " %%x in ("%SERVER_IP%") do set "SERVER_IP=%%x"

echo.
echo  Primary IP: %SERVER_IP%
if %IP_COUNT% GTR 1 (
    echo  [NOTE] Multiple IPs detected. Agents on other subnets can
    echo         connect if routing exists between subnets.
)
echo.
echo  Press any key to begin installation...
pause >nul

:: ---------------------------------------------------------------
:: Set production environment variables for the installer
:: ---------------------------------------------------------------
set "NODE_ENV=production"
set "OFFLINE_MODE=true"
set "FORCE_LAN_ONLY=true"
set "SERVE_FRONTEND_PROD=true"

:: ---------------------------------------------------------------
:: Run the installer PowerShell script
:: ---------------------------------------------------------------
set "PS1_EXIT_CODE=1"

if exist "%~dp0deploy\setup-labmonitor-offline.ps1" (
    echo.
    echo  Starting production installer...
    echo  (This may take 5-15 minutes depending on system speed)
    echo.
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy\setup-labmonitor-offline.ps1"
    set "PS1_EXIT_CODE=%errorlevel%"
) else if exist "%~dp0deploy\install-labmonitor-windows.ps1" (
    echo.
    echo  Starting online installer...
    echo.
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy\install-labmonitor-windows.ps1"
    set "PS1_EXIT_CODE=%errorlevel%"
) else (
    echo.
    echo  [ERROR] Installer scripts not found in deploy\ folder!
    echo          Expected: deploy\setup-labmonitor-offline.ps1
    echo.
    pause
    exit /b 1
)

:: ---------------------------------------------------------------
:: Post-install: Verify services are running
:: ---------------------------------------------------------------
echo.
echo  ================================================================
echo   POST-INSTALL VERIFICATION
echo  ================================================================
echo.

:: Check MongoDB service
sc query MongoDB >nul 2>&1
if %errorlevel% equ 0 (
    echo   [OK] MongoDB service is running
) else (
    sc query mongod >nul 2>&1
    if %errorlevel% equ 0 (
        echo   [OK] MongoDB service is running
    ) else (
        echo   [!!] MongoDB service not detected - check installation
    )
)

:: Check PM2
where pm2 >nul 2>&1
if %errorlevel% equ 0 (
    echo   [OK] PM2 is installed
    pm2 list 2>nul | findstr "labmonitor-backend" >nul
    if %errorlevel% equ 0 (
        echo   [OK] Backend is running via PM2
    ) else (
        echo   [!!] Backend not running in PM2 - run: pm2 start ecosystem.config.js --env production
    )
) else (
    echo   [!!] PM2 not found - check Node.js installation
)

:: Check auto-start task
schtasks /query /tn "LabMonitor-AutoStart" >nul 2>&1
if %errorlevel% equ 0 (
    echo   [OK] Auto-start scheduled task is configured
    echo   [OK] Server will start on boot WITHOUT login
) else (
    echo   [!!] Auto-start task not found - server needs manual start after reboot
)

:: Check firewall
netsh advfirewall firewall show rule name="LabMonitor Backend" >nul 2>&1
if %errorlevel% equ 0 (
    echo   [OK] Firewall rules configured
) else (
    echo   [!!] Firewall rules may need manual configuration
)

:: Quick health check
echo.
echo   Running health check...
curl -s -o nul -w "%%{http_code}" http://127.0.0.1:4000/api/health 2>nul | findstr "200" >nul
if %errorlevel% equ 0 (
    echo   [OK] Backend health check PASSED
) else (
    timeout /t 5 /nobreak >nul
    curl -s -o nul -w "%%{http_code}" http://127.0.0.1:4000/api/health 2>nul | findstr "200" >nul
    if %errorlevel% equ 0 (
        echo   [OK] Backend health check PASSED (after warm-up)
    ) else (
        echo   [!!] Backend not responding yet - may still be starting
    )
)

echo.
echo  ================================================================
if "%PS1_EXIT_CODE%"=="0" (
    color 0A
    echo   INSTALLATION COMPLETED SUCCESSFULLY!
) else (
    color 0E
    echo   Installation finished (check output above for warnings).
)
echo  ================================================================
echo.
echo   Dashboard:     http://%SERVER_IP%:4000
echo   Login:         admin / [password you set]
echo.
echo   Management:    C:\labmonitor\control-panel.bat
echo   View Logs:     C:\labmonitor\logs.bat
echo   Health Check:  C:\labmonitor\health.bat
echo.
echo   System Service:
echo     - Starts on boot (no login required)
echo     - Auto-restarts on crash (PM2 + MongoDB)
echo     - Watchdog checks every 60 seconds
echo     - LAN-only mode enabled
echo.
echo   Agent Deployment:
echo     Copy C:\labmonitor\agent-config\config.json to student PCs
echo     at: %%ProgramData%%\LabMonitor\config.json
echo.
echo   Press any key to close...
echo  ================================================================
pause >nul
exit /b 0
