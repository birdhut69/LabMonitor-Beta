@echo off
SETLOCAL

REM Get the directory of the batch file
set SCRIPT_DIR=%~dp0

REM Set the name of the service
set SERVICE_NAME=LabMonitorAgent

REM Path to the agent's executable
set APP_PATH=%SCRIPT_DIR%LabMonitorAgent.exe

REM Check if running as administrator
openfiles >nul 2>&1
if %errorlevel% neq 0 (
    echo Requesting administrator privileges...
    powershell -Command "Start-Process '%~f0' -Verb RunAs" >nul 2>&1
    exit
)

echo --- LabMonitor Agent Service Installer ---

REM --- NSSM (Non-Sucking Service Manager) Setup ---

REM Path to nssm.exe
set NSSM_PATH=%SCRIPT_DIR%nssm.exe

REM Check if nssm.exe exists
if not exist "%NSSM_PATH%" (
    echo NSSM not found. Downloading...
    REM Download nssm
    powershell -Command "(New-Object System.Net.WebClient).DownloadFile('https://nssm.cc/release/nssm-2.24.zip', '%SCRIPT_DIR%nssm.zip')"
    if %errorlevel% neq 0 (
        echo Failed to download NSSM. Please check your internet connection.
        pause
        exit /b 1
    )
    
    echo Unzipping NSSM...
    powershell -Command "Expand-Archive -Path '%SCRIPT_DIR%nssm.zip' -DestinationPath '%SCRIPT_DIR%' -Force"
    if %errorlevel% neq 0 (
        echo Failed to unzip NSSM.
        pause
        exit /b 1
    )
    
    REM Move nssm.exe to the script directory
    move "%SCRIPT_DIR%nssm-2.24\win64\nssm.exe" "%NSSM_PATH%"
    if %errorlevel% neq 0 (
        echo Failed to move nssm.exe. Please check permissions.
        pause
        exit /b 1
    )
    
    echo NSSM setup complete.
)

REM --- Service Installation ---

echo Installing LabMonitor Agent service...

REM Stop and remove any existing service
"%NSSM_PATH%" stop %SERVICE_NAME% >nul 2>&1
"%NSSM_PATH%" remove %SERVICE_NAME% confirm >nul 2>&1

REM Install the new service
"%NSSM_PATH%" install %SERVICE_NAME% "%APP_PATH%" "--headless"
if %errorlevel% neq 0 (
    echo Service installation failed.
    pause
    exit /b 1
)

REM Set service parameters
"%NSSM_PATH%" set %SERVICE_NAME% AppDirectory "%SCRIPT_DIR%"
"%NSSM_PATH%" set %SERVICE_NAME% Description "LabMonitor agent for system monitoring and remote management."
"%NSSM_PATH%" set %SERVICE_NAME% DisplayName "LabMonitor Agent"
"%NSSM_PATH%" set %SERVICE_NAME% Start SERVICE_AUTO_START

REM Start the service
"%NSSM_PATH%" start %SERVICE_NAME%
if %errorlevel% neq 0 (
    echo Failed to start the service.
    pause
    exit /b 1
)

echo.
echo LabMonitor Agent service has been installed and started successfully!
echo The agent will now run automatically on system boot.

ENDLOCAL
pause
