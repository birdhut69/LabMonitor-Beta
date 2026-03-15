@echo off
:: ===================================================================
::  Icywall LockStep — Standalone Backend Launcher
::
::  Use this if the Electron app is not starting properly.
::  This script uses the bundled Node.js and MongoDB to start
::  the backend directly, serving both the API and dashboard.
::
::  After starting:
::    - Open http://127.0.0.1:4000 in your browser
::    - Default login: IT_ADMIN / (check .env SEED_ADMIN_PASSWORD)
:: ===================================================================

title Icywall LockStep — Standalone Mode
setlocal enabledelayedexpansion

:: -- Locate resources (works from both install dir and dev) --
set "SCRIPT_DIR=%~dp0"

:: Try packaged layout: ..\resources\
set "RES_DIR=%SCRIPT_DIR%..\release\win-unpacked\resources"
if not exist "%RES_DIR%\backend" (
  set "RES_DIR=%SCRIPT_DIR%..\resources"
)
if not exist "%RES_DIR%\backend" (
  :: Fallback: maybe running from within resources already
  set "RES_DIR=%SCRIPT_DIR%..\"
)
if not exist "%RES_DIR%\backend" (
  echo ERROR: Cannot find backend directory.
  echo Run this script from the Icywall LockStep install folder.
  pause
  exit /b 1
)

set "BACKEND_DIR=%RES_DIR%\backend"
set "PORTABLE_DIR=%RES_DIR%\portable"
set "FRONTEND_DIST=%RES_DIR%\frontend-dist"
set "NODE_EXE=%PORTABLE_DIR%\node.exe"
set "MONGOD_EXE=%PORTABLE_DIR%\mongod.exe"
set "BACKEND_PORT=4000"

:: -- Check bundled Node.js --
if not exist "%NODE_EXE%" (
  echo Bundled node.exe not found at %NODE_EXE%
  echo Trying system Node.js...
  where node.exe >nul 2>&1
  if errorlevel 1 (
    echo ERROR: Node.js not found. Install Node.js or reinstall Icywall LockStep.
    pause
    exit /b 1
  )
  set "NODE_EXE=node.exe"
)

echo ============================================
echo   Icywall LockStep — Standalone Mode
echo ============================================
echo.

:: -- Copy frontend dist if needed --
set "FE_TARGET=%BACKEND_DIR%\..\frontend\dist"
if not exist "%FE_TARGET%\index.html" (
  if exist "%FRONTEND_DIST%\index.html" (
    echo Copying frontend dashboard...
    xcopy /E /I /Q /Y "%FRONTEND_DIST%" "%FE_TARGET%"  >nul 2>&1
  )
)

:: -- Generate .env if missing --
if not exist "%BACKEND_DIR%\.env" (
  echo Generating .env configuration...

  :: Generate random secrets using Node.js
  for /f "delims=" %%i in ('"%NODE_EXE%" -e "process.stdout.write(require('crypto').randomBytes(48).toString('hex'))"') do set "JWT_SECRET=%%i"
  for /f "delims=" %%i in ('"%NODE_EXE%" -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))"') do set "SESSION_SECRET=%%i"
  for /f "delims=" %%i in ('"%NODE_EXE%" -e "process.stdout.write(require('crypto').randomBytes(16).toString('hex'))"') do set "ENCRYPTION_KEY=%%i"
  for /f "delims=" %%i in ('"%NODE_EXE%" -e "process.stdout.write(require('crypto').randomBytes(16).toString('base64url'))"') do set "ADMIN_PASS=%%i"

  (
    echo NODE_ENV=production
    echo PORT=%BACKEND_PORT%
    echo HOST=0.0.0.0
    echo MONGODB_URI=mongodb://localhost:27017/labmonitor
    echo JWT_SECRET=!JWT_SECRET!
    echo SESSION_SECRET=!SESSION_SECRET!
    echo ENCRYPTION_KEY=!ENCRYPTION_KEY!
    echo SERVE_FRONTEND_PROD=true
    echo SEED_ADMIN_USERNAME=IT_ADMIN
    echo SEED_ADMIN_PASSWORD=!ADMIN_PASS!
    echo ALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
    echo RUN_SFU_INTEGRATED=false
    echo SCREENSHOT_RETENTION_MS=86400000
    echo OFFLINE_MODE=true
  ) > "%BACKEND_DIR%\.env"
  echo .env created.
) else (
  echo .env already exists — using existing configuration.
)

:: -- Start MongoDB if bundled --
set "MONGO_DATA=%BACKEND_DIR%\..\data\db"
if exist "%MONGOD_EXE%" (
  :: Check if MongoDB is already running
  netstat -an | findstr ":27017 " | findstr "LISTENING" >nul 2>&1
  if errorlevel 1 (
    echo Starting bundled MongoDB...
    if not exist "%MONGO_DATA%" mkdir "%MONGO_DATA%"
    start "MongoDB" /min "%MONGOD_EXE%" --dbpath "%MONGO_DATA%" --port 27017
    timeout /t 3 /nobreak >nul
  ) else (
    echo MongoDB already running on port 27017.
  )
) else (
  echo No bundled MongoDB — expecting system MongoDB on port 27017.
)

:: -- Seed admin user --
if exist "%BACKEND_DIR%\scripts\seed-superadmin.js" (
  echo Seeding admin user...
  :: Load .env vars for the seed script
  for /f "tokens=1,* delims==" %%a in ('type "%BACKEND_DIR%\.env" 2^>nul ^| findstr /r "^[A-Z]"') do (
    set "%%a=%%b"
  )
  set "SUPERADMIN_USERNAME=%SEED_ADMIN_USERNAME%"
  set "SUPERADMIN_PASSWORD=%SEED_ADMIN_PASSWORD%"
  "%NODE_EXE%" "%BACKEND_DIR%\scripts\seed-superadmin.js" 2>nul
)

:: -- Start Backend --
echo.
echo Starting backend on port %BACKEND_PORT%...
echo Dashboard will be available at: http://127.0.0.1:%BACKEND_PORT%
echo.
echo Press Ctrl+C to stop.
echo ============================================

:: Load .env vars into environment before starting
for /f "tokens=1,* delims==" %%a in ('type "%BACKEND_DIR%\.env" 2^>nul ^| findstr /r "^[A-Z]"') do (
  set "%%a=%%b"
)

"%NODE_EXE%" "%BACKEND_DIR%\index.js"

echo.
echo Backend stopped.
pause
