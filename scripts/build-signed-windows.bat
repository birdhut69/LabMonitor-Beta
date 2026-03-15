@echo off
setlocal enabledelayedexpansion
REM ============================================================================
REM  Build SIGNED Windows installers for both Agent and Admin apps.
REM  Requires: certs\codesign\icywall-codesign.pfx (run generate-codesign-cert.ps1 first)
REM  Usage:    scripts\build-signed-windows.bat [pfx-password]
REM ============================================================================

set "ROOT=%~dp0.."
set "PFX=%ROOT%\certs\codesign\icywall-codesign.pfx"

REM --- Check PFX exists ---
if not exist "%PFX%" (
    echo.
    echo [ERROR] Code signing certificate not found at:
    echo   %PFX%
    echo.
    echo Run this first on any Windows PC ^(as Admin^):
    echo   powershell -ExecutionPolicy Bypass -File scripts\generate-codesign-cert.ps1
    echo.
    exit /b 1
)

REM --- Get password ---
if "%~1"=="" (
    set /p "CSC_KEY_PASSWORD=Enter PFX password: "
) else (
    set "CSC_KEY_PASSWORD=%~1"
)

REM --- Set electron-builder signing env vars ---
set "CSC_LINK=%PFX%"
echo.
echo ============================================
echo   Building SIGNED Windows Installers
echo ============================================
echo   CSC_LINK=%CSC_LINK%
echo   CSC_KEY_PASSWORD=****
echo.

REM --- Build Agent ---
echo [1/2] Building Agent installer...
cd /d "%ROOT%\labmonitor-agent-app"
call npm run build:win
if errorlevel 1 (
    echo [ERROR] Agent build failed!
    exit /b 1
)
echo [OK] Agent installer built and signed.
echo.

REM --- Build Admin ---
echo [2/2] Building Admin installer...
cd /d "%ROOT%\admin-master-app"
call npm run dist:win
if errorlevel 1 (
    echo [ERROR] Admin build failed!
    exit /b 1
)
echo [OK] Admin installer built and signed.
echo.

echo ============================================
echo   ALL BUILDS SIGNED SUCCESSFULLY
echo ============================================
echo.
echo Agent installer:
dir /b "%ROOT%\labmonitor-agent-app\release\*.exe" 2>nul
echo.
echo Admin installer:
dir /b "%ROOT%\admin-master-app\release\*.exe" 2>nul
echo.
echo Next: Distribute the .cer to lab PCs:
echo   powershell -File scripts\trust-codesign-cert.ps1
echo.
