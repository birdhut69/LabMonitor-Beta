@echo off
REM LabMonitor Agent - Network Deployment to Multiple PCs
REM Run as Administrator from a central location

echo ========================================
echo  LabMonitor Agent - Network Deployment
echo ========================================
echo.

REM Check for admin privileges
net session >nul 2>&1
if %errorLevel% neq 0 (
    echo ERROR: This script requires Administrator privileges!
    pause
    exit /b 1
)

REM ============================================
REM CONFIGURATION
REM ============================================

REM Path to installer (network share or local)
set INSTALLER_PATH=%~dp0LabMonitor-Agent-Setup-1.0.0.exe

REM Backend URL (optional - leave empty to skip pre-configuration)
set BACKEND_URL=http://192.168.1.100:4000

REM List of target computers (one per line in computers.txt)
set COMPUTER_LIST=%~dp0computers.txt

echo Configuration:
echo  - Installer: %INSTALLER_PATH%
echo  - Backend URL: %BACKEND_URL%
echo  - Computer List: %COMPUTER_LIST%
echo.

REM Verify installer exists
if not exist "%INSTALLER_PATH%" (
    echo ERROR: Installer not found: %INSTALLER_PATH%
    pause
    exit /b 1
)

REM Verify computer list exists
if not exist "%COMPUTER_LIST%" (
    echo ERROR: Computer list not found: %COMPUTER_LIST%
    echo.
    echo Creating sample computers.txt...
    echo LAB-PC-01 > "%COMPUTER_LIST%"
    echo LAB-PC-02 >> "%COMPUTER_LIST%"
    echo LAB-PC-03 >> "%COMPUTER_LIST%"
    echo.
    echo Please edit computers.txt and add your computer names, then run this script again.
    pause
    exit /b 1
)

echo.
echo Starting deployment to target computers...
echo.

REM Initialize counters
set SUCCESS_COUNT=0
set FAIL_COUNT=0
set TOTAL_COUNT=0

REM Process each computer
for /f "tokens=* delims=" %%C in (%COMPUTER_LIST%) do (
    set /a TOTAL_COUNT+=1
    echo ----------------------------------------
    echo [%%C] Starting deployment...
    
    REM Test if computer is online
    ping -n 1 -w 1000 %%C >nul 2>&1
    if errorlevel 1 (
        echo [%%C] ✗ Computer offline or unreachable
        set /a FAIL_COUNT+=1
    ) else (
        echo [%%C] ✓ Computer online
        
        REM Copy installer to target
        echo [%%C] Copying installer...
        copy /Y "%INSTALLER_PATH%" "\\%%C\C$\Temp\LabMonitor-Agent-Setup.exe" >nul 2>&1
        if errorlevel 1 (
            echo [%%C] ✗ Failed to copy installer - check permissions
            set /a FAIL_COUNT+=1
        ) else (
            echo [%%C] ✓ Installer copied
            
            REM Pre-configure backend URL if specified
            if not "%BACKEND_URL%"=="" (
                echo [%%C] Pre-configuring backend URL...
                reg add "\\%%C\HKLM\Software\LabMonitor\Agent" /v BackendUrl /t REG_SZ /d "%BACKEND_URL%" /f >nul 2>&1
            )
            
            REM Execute installer remotely
            echo [%%C] Installing agent...
            psexec \\%%C -s -accepteula "C:\Temp\LabMonitor-Agent-Setup.exe" /S
            
            REM Wait for installation
            timeout /t 10 /nobreak >nul
            
            REM Verify installation
            dir "\\%%C\C$\Program Files\LabMonitor Agent\LabMonitor Agent.exe" >nul 2>&1
            if errorlevel 1 (
                echo [%%C] ✗ Installation failed - verify manually
                set /a FAIL_COUNT+=1
            ) else (
                echo [%%C] ✓ Installation successful
                
                REM Start agent
                psexec \\%%C -s -accepteula "C:\Program Files\LabMonitor Agent\LabMonitor Agent.exe"
                
                echo [%%C] ✓ Agent started
                set /a SUCCESS_COUNT+=1
            )
            
            REM Cleanup
            del "\\%%C\C$\Temp\LabMonitor-Agent-Setup.exe" >nul 2>&1
        )
    )
    echo.
)

echo ========================================
echo  Deployment Summary
echo ========================================
echo.
echo Total computers: %TOTAL_COUNT%
echo Successful: %SUCCESS_COUNT%
echo Failed: %FAIL_COUNT%
echo.
echo.
echo NOTE: This script requires PSExec from Sysinternals.
echo Download from: https://docs.microsoft.com/sysinternals/downloads/psexec
echo Place psexec.exe in the same directory as this script.
echo.
pause
