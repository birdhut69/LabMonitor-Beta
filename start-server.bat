@echo off
:: ===================================================================
::  LabMonitor Server -- Windows Startup Script
::
::  FIRST TIME:  Right-click > Run as Administrator
::  This will:
::    1. Start MongoDB
::    2. Generate .env if missing
::    3. Install dependencies if needed
::    4. Build frontend for production
::    5. Start Backend (PM2) on port 4000 (serves both API + frontend)
::    6. Open Windows Firewall
::    7. Register auto-start on boot
::
::  After installation:
::    - Dashboard + API on http://<IP>:4000
::    - Login: admin / admin
::    - Agents connect to: http://<IP>:4000
:: ===================================================================

title LabMonitor Server
setlocal enabledelayedexpansion

:: -- Configuration --
set "PROJECT_DIR=%~dp0"
set "BACKEND_DIR=%PROJECT_DIR%backend"
set "FRONTEND_DIR=%PROJECT_DIR%frontend"
set "FRONTEND_DIST=%PROJECT_DIR%frontend\dist"
set BACKEND_PORT=4000
set SFU_PORT=4002

:: -- Check Admin --
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo.
    echo [!] Administrator privileges required.
    echo     Right-click this file and select "Run as Administrator"
    echo.
    pause
    exit /b 1
)

echo.
echo ================================================================
echo         LabMonitor Server -- Starting...
echo ================================================================
echo.

:: ================================================================
:: STEP 1: Start MongoDB (with service recovery config)
:: ================================================================
echo [1/7] Starting MongoDB...
set MONGO_OK=0
set MONGO_SVC_NAME=

:: Try Windows service names
for %%S in (MongoDB mongod) do (
    sc query "%%S" >nul 2>&1
    if !errorlevel! equ 0 (
        set MONGO_SVC_NAME=%%S
        net start "%%S" 2>nul
        set MONGO_OK=1
        echo       MongoDB service "%%S" started.

        :: Configure automatic startup and crash recovery
        sc config "%%S" start= auto >nul 2>&1
        sc failure "%%S" reset= 86400 actions= restart/5000/restart/5000/restart/10000 >nul 2>&1
        echo       MongoDB service recovery configured (auto-restart on failure^)

        goto :mongo_done
    )
)

if !MONGO_OK! equ 0 (
    echo [!] MongoDB service not found.
    echo     Install MongoDB Community with "Install as Windows Service" checked:
    echo     https://www.mongodb.com/try/download/community
    echo.
    echo     Or the INSTALL-SERVER.bat script will install it for you.
    echo.
    set /p CONTINUE="     Type 'continue' to proceed anyway, or press Enter to exit: "
    if /i not "!CONTINUE!"=="continue" (
        pause
        exit /b 1
    )
)

:mongo_done
:: Wait for MongoDB to actually accept TCP connections (up to 30 seconds)
echo       Waiting for MongoDB to accept connections...
set MONGO_WAIT=0
:wait_mongo_loop
set /a MONGO_WAIT+=1
if %MONGO_WAIT% GTR 30 (
    echo [!] MongoDB not responding after 30 seconds. Continuing anyway...
    goto :mongo_ready
)
powershell -Command "try { $t = New-Object System.Net.Sockets.TcpClient; $t.Connect('127.0.0.1', 27017); $t.Close(); exit 0 } catch { exit 1 }" >nul 2>&1
if %errorlevel% neq 0 (
    timeout /t 1 /nobreak >nul
    goto :wait_mongo_loop
)
echo       MongoDB accepting connections on port 27017
:mongo_ready

:: ================================================================
:: STEP 2: Check Node.js
:: ================================================================
echo [2/7] Checking Node.js...
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo [ERROR] Node.js not found! Install from https://nodejs.org
    echo         Or run INSTALL-SERVER.bat for automatic installation.
    pause
    exit /b 1
)
for /f "tokens=*" %%i in ('node -v') do echo       Node.js %%i OK

:: ================================================================
:: STEP 3: Detect Server IP
:: ================================================================
echo [3/7] Detecting server IP...
set "SERVER_IP=127.0.0.1"
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do (
    set "RAW_IP=%%a"
    :: Trim leading space
    for /f "tokens=*" %%b in ("!RAW_IP!") do set "SERVER_IP=%%b"
    goto :got_ip
)
:got_ip
:: Remove any remaining spaces
set "SERVER_IP=%SERVER_IP: =%"
echo       Server IP: %SERVER_IP%

:: ================================================================
:: STEP 4: Generate .env if missing
:: ================================================================
echo [4/7] Checking configuration...
if not exist "%BACKEND_DIR%\.env" (
    echo       Generating .env file...

    :: Generate random secrets using Node.js
    for /f "tokens=*" %%j in ('node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"') do set "JWT_SECRET=%%j"
    for /f "tokens=*" %%j in ('node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"') do set "SESSION_SECRET=%%j"
    for /f "tokens=*" %%j in ('node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"') do set "ENCRYPTION_KEY=%%j"
    for /f "tokens=*" %%j in ('node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"') do set "AGENT_SIGNING_KEY=%%j"

    (
        echo # LabMonitor -- Auto-Generated Configuration
        echo # Server IP: %SERVER_IP%
        echo.
        echo NODE_ENV=production
        echo PORT=%BACKEND_PORT%
        echo HOST=0.0.0.0
        echo SERVE_FRONTEND_PROD=true
        echo OFFLINE_MODE=true
        echo.
        echo SERVER_IP=%SERVER_IP%
        echo BACKEND_URL=http://%SERVER_IP%:%BACKEND_PORT%
        echo FRONTEND_URL=http://%SERVER_IP%:%BACKEND_PORT%
        echo.
        echo ALLOWED_ORIGINS=http://%SERVER_IP%:%BACKEND_PORT%,http://localhost:%BACKEND_PORT%,http://127.0.0.1:%BACKEND_PORT%
        echo LAN_TESTING=true
        echo.
        echo MONGODB_URI=mongodb://127.0.0.1:27017/labmonitor
        echo.
        echo JWT_SECRET=%JWT_SECRET%
        echo SESSION_SECRET=%SESSION_SECRET%
        echo ENCRYPTION_KEY=%ENCRYPTION_KEY%
        echo AGENT_SIGNING_KEY=%AGENT_SIGNING_KEY%
        echo JWT_EXPIRES_IN=8h
        echo FORCE_HTTPS=false
        echo CSRF_ENABLED=false
        echo.
        echo RUN_SFU_INTEGRATED=true
        echo SFU_PORT=%SFU_PORT%
        echo SFU_URL=http://%SERVER_IP%:%SFU_PORT%
        echo MEDIASOUP_ANNOUNCED_IP=%SERVER_IP%
        echo MEDIASOUP_LISTEN_IP=0.0.0.0
        echo.
        echo MAX_CONNECTIONS_PER_DEVICE=5
        echo MAX_TOTAL_CONNECTIONS=500
        echo SCREENSHOT_RETENTION_MS=86400000
        echo RATE_LIMIT_MAX=5000
        echo RATE_LIMIT_AGENT_MAX=10000
        echo.
        echo SEED_ADMIN_USERNAME=admin
        echo SEED_ADMIN_PASSWORD=admin
        echo.
        echo VITE_BACKEND_URL=http://%SERVER_IP%:%BACKEND_PORT%
        echo VITE_SFU_URL=http://%SERVER_IP%:%SFU_PORT%
        echo VITE_API_BASE=/api
        echo.
        echo LOG_LEVEL=info
        echo ICE_SERVERS=[]
        echo ALLOW_OPEN_REGISTRATION=true
        echo FEATURE_ANALYTICS=false
        echo FEATURE_EMAIL_NOTIFICATIONS=false
        echo EMAIL_ENABLED=false
        echo STORAGE_PROVIDER=local
    ) > "%BACKEND_DIR%\.env"

    :: Also create frontend .env.production
    (
        echo VITE_BACKEND_URL=http://%SERVER_IP%:%BACKEND_PORT%
        echo VITE_SFU_URL=http://%SERVER_IP%:%SFU_PORT%
        echo VITE_API_BASE=/api
        echo VITE_ICE_SERVERS=[]
    ) > "%FRONTEND_DIR%\.env.production"

    echo       .env generated with IP: %SERVER_IP%
) else (
    echo       .env already exists -- using existing configuration
)

:: ================================================================
:: STEP 5: Install dependencies and build frontend
:: ================================================================
echo [5/7] Installing dependencies...

:: Backend dependencies
cd /d "%BACKEND_DIR%"
if not exist "node_modules" (
    echo       Installing backend dependencies (this may take 1-2 minutes)...
    :: Remove macOS package-lock if present (causes platform mismatch errors)
    if exist "package-lock.json" (
        node -e "try{const p=require('./package-lock.json');if(p.packages&&p.packages['']&&JSON.stringify(p).includes('darwin')){process.exit(1)}else{process.exit(0)}}catch(e){process.exit(0)}"
        if errorlevel 1 (
            echo       Removing macOS-generated package-lock.json...
            del package-lock.json 2>nul
        )
    )
    call npm install --omit=dev --no-audit --no-fund
    if errorlevel 1 (
        echo [!] npm install failed, retrying with --force...
        call npm install --omit=dev --force --no-audit --no-fund
    )
) else (
    echo       Backend dependencies already installed
)

:: Frontend build
if not exist "%FRONTEND_DIST%\index.html" (
    echo       Building frontend (this may take 30-90 seconds)...
    cd /d "%FRONTEND_DIR%"

    :: Set Vite env vars
    set "VITE_BACKEND_URL=http://%SERVER_IP%:%BACKEND_PORT%"
    set "VITE_SFU_URL=http://%SERVER_IP%:%SFU_PORT%"
    set "VITE_API_BASE=/api"
    set "NODE_OPTIONS=--max-old-space-size=2048"

    :: Remove macOS package-lock if present
    if exist "package-lock.json" (
        node -e "try{const p=require('./package-lock.json');if(JSON.stringify(p).includes('darwin')){process.exit(1)}else{process.exit(0)}}catch(e){process.exit(0)}"
        if errorlevel 1 (
            echo       Removing macOS-generated package-lock.json...
            del package-lock.json 2>nul
        )
    )

    if not exist "node_modules" (
        call npm install --no-audit --no-fund
        if errorlevel 1 (
            call npm install --force --no-audit --no-fund
        )
    )
    call npm run build
    if errorlevel 1 (
        echo [!] Frontend build failed. Dashboard will not be available.
        echo     Try manually: cd frontend ^&^& npm run build
    ) else (
        echo       Frontend built successfully
    )

    :: Restore NODE_OPTIONS
    set "NODE_OPTIONS=--max-old-space-size=1024"
) else (
    echo       Frontend already built
)

:: ================================================================
:: STEP 6: Check/Install PM2 and Start Services
:: ================================================================
echo [6/7] Starting LabMonitor...

cd /d "%BACKEND_DIR%"

:: Check PM2
where pm2 >nul 2>&1
if %errorlevel% neq 0 (
    echo       Installing PM2...
    call npm install -g pm2
    call npm install -g pm2-windows-service 2>nul
)

:: Create logs directory
if not exist "logs" mkdir logs

:: Stop old processes
call pm2 delete all 2>nul

:: Start backend via PM2 ecosystem
if exist ecosystem.config.js (
    call pm2 start ecosystem.config.js --env production
) else (
    call pm2 start index.js --name labmonitor-backend --node-args="--max-old-space-size=1024"
)

:: Save process list for resurrection
call pm2 save --force 2>nul

:: Run database seed (create admin user if not exists)
echo       Seeding admin user...
node scripts\createDefaultUser.js 2>nul

:: Wait for backend to start
echo       Waiting for backend to be ready...
timeout /t 5 /nobreak >nul

:: Health check
curl -s http://127.0.0.1:%BACKEND_PORT%/api/health >nul 2>&1
if %errorlevel% equ 0 (
    echo       Backend is healthy and responding!
) else (
    echo [!] Backend may still be starting. Check: pm2 logs
)

:: ================================================================
:: STEP 7: Firewall + Auto-Start
:: ================================================================
echo [7/7] Configuring firewall and auto-start...

:: Firewall rules
netsh advfirewall firewall delete rule name="LabMonitor Backend" >nul 2>&1
netsh advfirewall firewall delete rule name="LabMonitor SFU" >nul 2>&1
netsh advfirewall firewall delete rule name="LabMonitor RTC UDP" >nul 2>&1
netsh advfirewall firewall add rule name="LabMonitor Backend" dir=in action=allow protocol=TCP localport=%BACKEND_PORT% >nul 2>&1
netsh advfirewall firewall add rule name="LabMonitor SFU" dir=in action=allow protocol=TCP localport=%SFU_PORT% >nul 2>&1
netsh advfirewall firewall add rule name="LabMonitor RTC UDP" dir=in action=allow protocol=UDP localport=10000-10500 >nul 2>&1
echo       Firewall rules added for ports %BACKEND_PORT%, %SFU_PORT%, 10000-10500

:: Auto-start via Task Scheduler (runs as SYSTEM, no login needed)
set "STARTUP_SCRIPT=%PROJECT_DIR%start-on-boot.bat"

:: Detect Node.js and PM2 paths for SYSTEM account (which has no user PATH)
for /f "tokens=*" %%N in ('where node 2^>nul') do set "NODE_PATH_DIR=%%~dpN"
for /f "tokens=*" %%P in ('where pm2 2^>nul') do set "PM2_PATH_DIR=%%~dpP"

(
    echo @echo off
    echo setlocal enabledelayedexpansion
    echo title LabMonitor Server ^(Auto-Start^)
    echo REM LabMonitor Auto-Start Script — runs at system boot
    echo REM Waits for MongoDB, then starts PM2 processes
    echo.
    echo REM Ensure Node.js and PM2 are on PATH for SYSTEM account
    echo set "PATH=%NODE_PATH_DIR%;%PM2_PATH_DIR%;%%PATH%%"
    echo.
    echo REM Wait for MongoDB to accept TCP connections ^(up to 90 seconds^)
    echo set ATTEMPTS=0
    echo :WaitMongo
    echo set /a ATTEMPTS+=1
    echo if %%ATTEMPTS%% GTR 90 goto StartPM2
    echo powershell -Command "try { $t = New-Object System.Net.Sockets.TcpClient; $t.Connect('127.0.0.1', 27017); $t.Close(); exit 0 } catch { exit 1 }" ^>nul 2^>^&1
    echo if %%errorlevel%% neq 0 ^(
    echo     timeout /t 1 /nobreak ^>nul
    echo     goto WaitMongo
    echo ^)
    echo.
    echo :StartPM2
    echo cd /d "%BACKEND_DIR%"
    echo.
    echo REM Load .env variables safely using PowerShell ^(avoids batch FOR loop issues^)
    echo if exist ".env" ^(
    echo     for /f "usebackq tokens=*" %%%%L in ^(`powershell -Command "Get-Content '.env' ^| Where-Object { $_ -match '^[A-Za-z_][A-Za-z0-9_]*=' -and $_ -notmatch '^\s*#' } ^| ForEach-Object { $_ }"`^) do set "%%%%L"
    echo ^)
    echo.
    echo REM Try resurrect first ^(restores saved process list^), then start fresh
    echo call pm2 resurrect 2^>nul
    echo timeout /t 3 /nobreak ^>nul
    echo.
    echo REM Verify backend is in PM2 list, start if not
    echo call pm2 list 2^>nul ^| findstr "labmonitor" ^>nul
    echo if %%errorlevel%% neq 0 ^(
    echo     call pm2 start ecosystem.config.js --env production 2^>nul
    echo ^)
    echo call pm2 save --force 2^>nul
    echo.
    echo REM Health check ^(up to 45 seconds^)
    echo set HC=0
    echo :HealthLoop
    echo set /a HC+=1
    echo if %%HC%% GTR 45 goto Done
    echo curl -s -o nul -w "%%%%{http_code}" http://127.0.0.1:%BACKEND_PORT%/api/health 2^>nul ^| findstr "200" ^>nul
    echo if %%errorlevel%% neq 0 ^(
    echo     timeout /t 1 /nobreak ^>nul
    echo     goto HealthLoop
    echo ^)
    echo :Done
    echo echo [%%date%% %%time%%] LabMonitor boot complete ^>^> "%BACKEND_DIR%\logs\boot.log"
) > "%STARTUP_SCRIPT%"

:: Register auto-start scheduled task (runs as SYSTEM at boot, no login needed)
schtasks /delete /tn "LabMonitorServer" /f >nul 2>&1
schtasks /create /tn "LabMonitorServer" /tr "cmd.exe /c \"%STARTUP_SCRIPT%\"" /sc onstart /ru SYSTEM /rl highest /f >nul 2>&1
if %errorlevel% equ 0 (
    echo       Auto-start registered (runs at boot as SYSTEM, no login needed)
) else (
    :: Fallback: onlogon if SYSTEM fails
    schtasks /create /tn "LabMonitorServer" /tr "\"%STARTUP_SCRIPT%\"" /sc onlogon /rl highest /f >nul 2>&1
    if !errorlevel! equ 0 (
        echo       Auto-start registered (runs on login)
    ) else (
        echo [!] Could not register auto-start. Place start-on-boot.bat in Startup folder.
    )
)

:: Create watchdog.bat for periodic health monitoring
set "WATCHDOG_SCRIPT=%PROJECT_DIR%watchdog.bat"
(
    echo @echo off
    echo REM LabMonitor Watchdog — checks health and restarts if needed
    echo REM Runs as a scheduled task every 5 minutes
    echo.
    echo REM Check backend health
    echo curl -s -o nul -w "%%%%{http_code}" http://127.0.0.1:%BACKEND_PORT%/api/health 2^>nul ^| findstr "200" ^>nul
    echo if %%errorlevel%% equ 0 goto :EOF
    echo.
    echo REM Backend NOT responding — attempt recovery
    echo echo [%%date%% %%time%%] Backend not responding, restarting... ^>^> "%BACKEND_DIR%\logs\watchdog.log"
    echo.
    echo REM Ensure MongoDB is running
    echo net start MongoDB 2^>nul
    echo net start mongod 2^>nul
    echo timeout /t 5 /nobreak ^>nul
    echo.
    echo REM Restart PM2 processes
    echo cd /d "%BACKEND_DIR%"
    echo call pm2 restart all 2^>nul
    echo.
    echo REM If no PM2 processes, start fresh
    echo call pm2 list 2^>nul ^| findstr "labmonitor" ^>nul
    echo if %%errorlevel%% neq 0 ^(
    echo     echo [%%date%% %%time%%] No PM2 processes found, starting fresh... ^>^> "%BACKEND_DIR%\logs\watchdog.log"
    echo     call pm2 start ecosystem.config.js --env production 2^>nul
    echo     call pm2 save --force 2^>nul
    echo ^)
    echo.
    echo REM Verify recovery
    echo timeout /t 10 /nobreak ^>nul
    echo curl -s -o nul -w "%%%%{http_code}" http://127.0.0.1:%BACKEND_PORT%/api/health 2^>nul ^| findstr "200" ^>nul
    echo if %%errorlevel%% equ 0 ^(
    echo     echo [%%date%% %%time%%] Recovery successful ^>^> "%BACKEND_DIR%\logs\watchdog.log"
    echo ^) else ^(
    echo     echo [%%date%% %%time%%] Recovery FAILED — manual intervention needed ^>^> "%BACKEND_DIR%\logs\watchdog.log"
    echo ^)
) > "%WATCHDOG_SCRIPT%"

:: Register watchdog scheduled task (every 5 minutes)
schtasks /delete /tn "LabMonitorWatchdog" /f >nul 2>&1
schtasks /create /tn "LabMonitorWatchdog" /tr "cmd.exe /c \"%WATCHDOG_SCRIPT%\"" /sc minute /mo 5 /ru SYSTEM /rl highest /f >nul 2>&1
if %errorlevel% equ 0 (
    echo       Watchdog scheduled task registered (health check every 5 minutes)
) else (
    echo [!] Could not register watchdog task. The Node.js watchdog in PM2 is still active.
)

:: Try pm2-service-install (best effort)
call pm2-service-install -n LabMonitor --unattended 2>nul

:: ================================================================
:: DONE
:: ================================================================
echo.
echo ================================================================
echo.
echo   LabMonitor Server is RUNNING!
echo.
echo   Dashboard + API:  http://%SERVER_IP%:%BACKEND_PORT%
echo   Health Check:     http://%SERVER_IP%:%BACKEND_PORT%/api/health
echo   SFU Server:       http://%SERVER_IP%:%SFU_PORT%
echo.
echo   Admin Login:
echo     Username:  admin
echo     Password:  admin  (change after first login!)
echo.
echo   Agent Connection URL:  http://%SERVER_IP%:%BACKEND_PORT%
echo.
echo ================================================================
echo.
echo   Commands:
echo     pm2 status       - check processes
echo     pm2 logs         - view live logs
echo     pm2 monit        - CPU/memory monitor
echo     pm2 restart all  - restart everything
echo     pm2 stop all     - stop everything
echo.
echo   Auto-start: ENABLED
echo.
echo   DO NOT close this window (or minimize it).
echo.
echo ================================================================

pause
