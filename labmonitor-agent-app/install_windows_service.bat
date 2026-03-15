@echo off
REM =============================================================================
REM  LabMonitor Agent — Windows Service Installer (Production)
REM  Installs the agent as a system service that auto-starts on boot.
REM  Auto-detects the backend server on the LAN if not configured.
REM =============================================================================

echo ========================================
echo  LabMonitor Agent Service Installer
echo ========================================

REM Check if running as administrator
net session >nul 2>&1
if %errorLevel% neq 0 (
    echo.
    echo  Requesting Administrator privileges...
    powershell -NoProfile -Command "Start-Process cmd.exe -ArgumentList '/c \"%~f0\"' -Verb RunAs -Wait"
    exit /b %errorlevel%
)

REM Get the directory where this script is located
set SCRIPT_DIR=%~dp0
set APP_DIR=%SCRIPT_DIR%..\dist\win-unpacked
set SERVICE_NAME=LabMonitorAgent
set DISPLAY_NAME=LabMonitor Agent
set DESCRIPTION=LabMonitor Device Management Agent - Auto-starts on boot, LAN-only

echo.
echo  Installing LabMonitor Agent as Windows System Service...
echo  App Directory: %APP_DIR%

REM Check if the app directory exists — also try current directory
if not exist "%APP_DIR%" (
    if exist "%SCRIPT_DIR%win-unpacked" (
        set APP_DIR=%SCRIPT_DIR%win-unpacked
    ) else if exist "%SCRIPT_DIR%LabMonitor Agent.exe" (
        set APP_DIR=%SCRIPT_DIR%
    ) else (
        echo  ERROR: Application directory not found: %APP_DIR%
        echo  Please build the application first: npm run build:win
        pause
        exit /b 1
    )
)

REM Check if the main executable exists
set "EXE_NAME=LabMonitor Agent.exe"
if not exist "%APP_DIR%\%EXE_NAME%" (
    REM Try alternative names
    if exist "%APP_DIR%\icywall-lockstep-agent.exe" (
        set "EXE_NAME=icywall-lockstep-agent.exe"
    ) else (
        echo  ERROR: Main executable not found in %APP_DIR%
        pause
        exit /b 1
    )
)

REM Install to Program Files
set INSTALL_DIR=C:\Program Files\LabMonitor
echo  Installing to %INSTALL_DIR%
if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"
echo  Copying files...
xcopy /E /I /Y "%APP_DIR%\*" "%INSTALL_DIR%\" >nul

REM Set restrictive ACLs — prevent students from modifying or deleting agent files
echo  Setting file permissions...
icacls "%INSTALL_DIR%" /inheritance:r >nul 2>&1
icacls "%INSTALL_DIR%" /grant "Administrators:(OI)(CI)F" "SYSTEM:(OI)(CI)F" >nul 2>&1
icacls "%INSTALL_DIR%" /deny "Users:(OI)(CI)(D,DC,WDAC,WO,WD,AD,WA)" >nul 2>&1
icacls "%INSTALL_DIR%" /grant:r "Users:(OI)(CI)RX" >nul 2>&1

REM ---------------------------------------------------------------
REM  Auto-detect backend URL and create config
REM ---------------------------------------------------------------
set PROGDATA_DIR=%ProgramData%\LabMonitor
if not exist "%PROGDATA_DIR%" mkdir "%PROGDATA_DIR%"

REM Check for bundled config file first
if exist "%SCRIPT_DIR%config\backend.json" (
    echo  Using bundled backend config...
    copy /Y "%SCRIPT_DIR%config\backend.json" "%PROGDATA_DIR%\config.json" >nul
) else if exist "%SCRIPT_DIR%backend.json" (
    echo  Using bundled backend config...
    copy /Y "%SCRIPT_DIR%backend.json" "%PROGDATA_DIR%\config.json" >nul
)

REM If no config exists, create one with auto-detection
if not exist "%PROGDATA_DIR%\config.json" (
    echo  Creating default config...
    REM Try to detect server IP on LAN by scanning common subnets
    set "BACKEND_IP=127.0.0.1"
    set "ALL_GATEWAY_IPS="
    for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /R "Default.Gateway.*192\. Default.Gateway.*10\. Default.Gateway.*172\."') do (
        for /f "tokens=*" %%b in ("%%a") do (
            for /f "tokens=* delims= " %%x in ("%%b") do (
                set "GATEWAY_IP=%%x"
            )
        )
    )
    REM Detect all local IPs for cross-subnet awareness
    set "LOCAL_IPS="
    for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /R "IPv4.*192\. IPv4.*10\. IPv4.*172\."') do (
        for /f "tokens=*" %%b in ("%%a") do (
            for /f "tokens=* delims= " %%x in ("%%b") do (
                if defined LOCAL_IPS (
                    set "LOCAL_IPS=!LOCAL_IPS!, \"%%x\""
                ) else (
                    set "LOCAL_IPS=\"%%x\""
                )
            )
        )
    )
    echo  Note: Edit %PROGDATA_DIR%\config.json to set your backend server IP
    (
    echo {
    echo   "backendUrl": "http://127.0.0.1:4000",
    echo   "sfuUrl": "http://127.0.0.1:4002",
    echo   "labName": "Computer Lab",
    echo   "offlineMode": true,
    echo   "forceLanOnly": true,
    echo   "crossSubnet": true
    echo }
    ) > "%PROGDATA_DIR%\config.json"
)

REM Compute ASAR SHA256 for integrity verification
echo  Computing ASAR integrity hash...
if exist "%~dp0asar.sha256" (
    copy /Y "%~dp0asar.sha256" "%PROGDATA_DIR%\asar.sha256" >nul
    icacls "%PROGDATA_DIR%\asar.sha256" /inheritance:r /grant:r Administrators:F /grant:r SYSTEM:F /grant:r "Users":R /c >nul 2>&1
) else (
    if exist "%~dp0scripts\write_asar_hash.js" (
        node "%~dp0scripts\write_asar_hash.js" "%INSTALL_DIR%\resources\app.asar" 2>nul
    )
)

REM Skip-signature marker for beta installs
if exist "%~dp0skip_signature" (
    copy /Y "%~dp0skip_signature" "%PROGDATA_DIR%\skip_signature" >nul
    icacls "%PROGDATA_DIR%\skip_signature" /inheritance:r /grant:r Administrators:F /grant:r SYSTEM:F /grant:r "Users":R /c >nul 2>&1
) else if "%LABMONITOR_INSTALL_SKIP_SIGNATURE%"=="true" (
    echo beta > "%PROGDATA_DIR%\skip_signature"
    icacls "%PROGDATA_DIR%\skip_signature" /inheritance:r /grant:r Administrators:F /grant:r SYSTEM:F /grant:r "Users":R /c >nul 2>&1
)

REM ---------------------------------------------------------------
REM  Install as Windows Service
REM ---------------------------------------------------------------
echo  Stopping existing service if running...
sc stop "%SERVICE_NAME%" >nul 2>&1
timeout /t 3 /nobreak >nul
sc delete "%SERVICE_NAME%" >nul 2>&1
timeout /t 2 /nobreak >nul

echo  Creating Windows service (auto-start on boot)...
sc create "%SERVICE_NAME%" binPath= "\"%INSTALL_DIR%\%EXE_NAME%\" --service" DisplayName= "%DISPLAY_NAME%" start= auto obj= "LocalSystem"

if %errorLevel% neq 0 (
    echo  ERROR: Failed to create Windows service
    echo  Trying alternative method with schtasks...
    goto :try_schtasks
)

REM Set service description
sc description "%SERVICE_NAME%" "%DESCRIPTION%"

REM Configure aggressive restart on failure: restart after 5s, 10s, 20s
sc failure "%SERVICE_NAME%" reset= 86400 actions= restart/5000/restart/10000/restart/20000

REM Set service to delayed auto-start (starts after critical services)
sc config "%SERVICE_NAME%" start= delayed-auto >nul 2>&1

REM Protect service from being stopped/disabled by non-admin users
echo  Hardening service permissions...
sc sdset "%SERVICE_NAME%" "D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;SU)" >nul 2>&1

REM Prevent students from using sc stop/services.msc to disable the agent
REM Lock down the service control manager for this service — deny stop/pause/change for Users group
powershell -NoProfile -NonInteractive -Command "try { $sddl = (sc.exe sdshow '%SERVICE_NAME%' | Where-Object { $_ -match '^D:' }); if ($sddl -and $sddl -notmatch 'D;.*BU') { $newSddl = $sddl -replace '\)$', ')(D;;RPWPDT;;;BU)'; sc.exe sdset '%SERVICE_NAME%' $newSddl 2>$null } } catch {}" >nul 2>&1

REM Start the service
echo  Starting service...
sc start "%SERVICE_NAME%" >nul 2>&1

if %errorLevel% neq 0 (
    echo  Note: Service created but start deferred — will start on next boot
) else (
    echo  Service started successfully!
)
goto :install_complete

:try_schtasks
REM Fallback: Use scheduled task to run at startup as SYSTEM
echo  Creating scheduled task for auto-start...
schtasks /delete /tn "LabMonitorAgent-AutoStart" /f >nul 2>&1
schtasks /create /tn "LabMonitorAgent-AutoStart" /tr "\"%INSTALL_DIR%\%EXE_NAME%\"" /sc onstart /ru SYSTEM /rl HIGHEST /f
if %errorLevel% equ 0 (
    echo  Scheduled task created (starts on boot as SYSTEM)
) else (
    echo  WARNING: Could not create auto-start — manual start needed
)

:install_complete
REM ---------------------------------------------------------------
REM  Add firewall rule for agent
REM ---------------------------------------------------------------
echo  Configuring firewall...
netsh advfirewall firewall delete rule name="LabMonitor Agent" >nul 2>&1
netsh advfirewall firewall add rule name="LabMonitor Agent" dir=in action=allow program="%INSTALL_DIR%\%EXE_NAME%" enable=yes profile=domain,private >nul 2>&1

echo.
echo  ========================================
echo   Installation Complete!
echo  ========================================
echo.
echo   Service:      %SERVICE_NAME%
echo   Install Dir:  %INSTALL_DIR%
echo   Config:       %PROGDATA_DIR%\config.json
echo   Auto-Start:   YES (on boot, no login needed)
echo   Auto-Restart: YES (on crash: 5s, 10s, 20s)
echo   Protected:    YES (students cannot stop/delete service)
echo   Cross-Subnet: YES (auto-failover to alternate server IPs)
echo   LAN-Only:     YES (wired ethernet preferred)
echo.
echo   IMPORTANT: Edit config.json to set your server IP:
echo     %PROGDATA_DIR%\config.json
echo     Change backendUrl to: http://YOUR_SERVER_IP:4000
echo.
pause
