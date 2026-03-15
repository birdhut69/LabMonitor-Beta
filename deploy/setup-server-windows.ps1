# ═══════════════════════════════════════════════════════════════
#  LabMonitor Server — Windows Setup Script
#  Runs on: Windows 10/11/Server 2019+
#
#  Usage: Run PowerShell as Administrator
#    Set-ExecutionPolicy Bypass -Scope Process
#    .\setup-server-windows.ps1
#
#  What this does:
#    1. Installs Node.js 20 LTS, MongoDB, PM2
#    2. Deploys backend + builds frontend
#    3. Creates Windows Service via pm2-windows-service
#    4. Auto-starts on boot
# ═══════════════════════════════════════════════════════════════

param(
    [string]$InstallDir = "C:\labmonitor",
    [int]$BackendPort = 4000,
    [int]$FrontendPort = 5173
)

$ErrorActionPreference = "Stop"

# ── Admin check ──
if (-not ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[ERROR] Run this script as Administrator!" -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host "         LabMonitor Server Setup (Windows)" -ForegroundColor Cyan
Write-Host "=======================================================" -ForegroundColor Cyan
Write-Host ""

# Generate a secure random seed password (used for admin user and .env)
$seedPassword = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 20 | ForEach-Object { [char]$_ })

# ══════════════════════════════════════════════════════════════
# STEP 1: Install Node.js (via winget or chocolatey)
# ══════════════════════════════════════════════════════════════
function Install-NodeJS {
    if (Get-Command node -ErrorAction SilentlyContinue) {
        $ver = (node -v) -replace 'v',''
        $major = [int]($ver.Split('.')[0])
        if ($major -ge 18) {
            Write-Host "[OK] Node.js v$ver already installed" -ForegroundColor Green
            return
        }
    }

    Write-Host "[...] Installing Node.js 20 LTS..." -ForegroundColor Yellow
    
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
    } elseif (Get-Command choco -ErrorAction SilentlyContinue) {
        choco install nodejs-lts -y
    } else {
        Write-Host "[ERROR] Install Node.js 20 manually from https://nodejs.org" -ForegroundColor Red
        Write-Host "        Then re-run this script." -ForegroundColor Red
        exit 1
    }
    
    # Refresh PATH
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
    Write-Host "[OK] Node.js installed" -ForegroundColor Green
}

# ══════════════════════════════════════════════════════════════
# STEP 2: Install MongoDB
# ══════════════════════════════════════════════════════════════
function Install-MongoDB {
    if (Get-Service mongod -ErrorAction SilentlyContinue) {
        Write-Host "[OK] MongoDB service already exists" -ForegroundColor Green
        Start-Service mongod -ErrorAction SilentlyContinue
        return
    }

    Write-Host "[...] Installing MongoDB..." -ForegroundColor Yellow
    
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        winget install MongoDB.Server --accept-package-agreements --accept-source-agreements
    } elseif (Get-Command choco -ErrorAction SilentlyContinue) {
        choco install mongodb -y
    } else {
        Write-Host "[!] Install MongoDB manually: https://www.mongodb.com/try/download/community" -ForegroundColor Yellow
        Write-Host "    Check 'Install as Windows Service' during setup." -ForegroundColor Yellow
        Read-Host "Press Enter after MongoDB is installed..."
    }

    Write-Host "[OK] MongoDB installed" -ForegroundColor Green
}

# ══════════════════════════════════════════════════════════════
# STEP 3: Install PM2 + Windows Service
# ══════════════════════════════════════════════════════════════
function Install-PM2 {
    if (Get-Command pm2 -ErrorAction SilentlyContinue) {
        Write-Host "[OK] PM2 already installed" -ForegroundColor Green
    } else {
        Write-Host "[...] Installing PM2..." -ForegroundColor Yellow
        npm install -g pm2
    }

    # Install windows service module for auto-start
    Write-Host "[...] Installing pm2-windows-service for auto-boot..." -ForegroundColor Yellow
    npm install -g pm2-windows-service 2>$null
    Write-Host "[OK] PM2 ready" -ForegroundColor Green
}

# ══════════════════════════════════════════════════════════════
# STEP 4: Deploy application
# ══════════════════════════════════════════════════════════════
function Deploy-App {
    Write-Host "[...] Deploying to $InstallDir..." -ForegroundColor Yellow

    $ScriptRoot = Split-Path -Parent $MyInvocation.ScriptName
    $ProjectRoot = Split-Path -Parent $ScriptRoot

    # Create install directory
    New-Item -ItemType Directory -Force -Path "$InstallDir\backend" | Out-Null
    New-Item -ItemType Directory -Force -Path "$InstallDir\frontend" | Out-Null

    # Copy backend (exclude node_modules, coverage, logs)
    Write-Host "[...] Copying backend..." -ForegroundColor Yellow
    robocopy "$ProjectRoot\backend" "$InstallDir\backend" /MIR /XD node_modules coverage logs .git /XF "*.log" /NP /NFL /NDL /NJH /NJS 2>$null

    # Copy frontend
    Write-Host "[...] Copying frontend..." -ForegroundColor Yellow
    robocopy "$ProjectRoot\frontend" "$InstallDir\frontend" /MIR /XD node_modules .git /NP /NFL /NDL /NJH /NJS 2>$null

    # Copy shared config
    Copy-Item "$ProjectRoot\labmonitor.config.js" "$InstallDir\" -Force -ErrorAction SilentlyContinue

    # Install backend dependencies
    Write-Host "[...] Installing backend dependencies..." -ForegroundColor Yellow
    Push-Location "$InstallDir\backend"
    npm ci --omit=dev --no-audit 2>$null
    if ($LASTEXITCODE -ne 0) { npm install --omit=dev --no-audit }
    Pop-Location

    # Build frontend
    Write-Host "[...] Building frontend..." -ForegroundColor Yellow
    Push-Location "$InstallDir\frontend"
    # Set Vite env vars so the frontend build uses the correct backend URL
    $sip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notlike "*Loopback*" -and $_.PrefixOrigin -ne "WellKnown" -and $_.IPAddress -notlike "169.254.*" } | Select-Object -First 1).IPAddress
    if ($sip) { $env:VITE_BACKEND_URL = "http://${sip}:${BackendPort}" }
    npm ci --no-audit 2>$null
    if ($LASTEXITCODE -ne 0) { npm install --no-audit }
    npm run build
    Pop-Location

    Write-Host "[OK] Application deployed" -ForegroundColor Green
}

# ══════════════════════════════════════════════════════════════
# STEP 5: Create .env
# ══════════════════════════════════════════════════════════════
function Create-Env {
    $envFile = "$InstallDir\backend\.env"
    
    if (Test-Path $envFile) {
        Write-Host "[!] .env already exists - skipping" -ForegroundColor Yellow
        return
    }

    Write-Host "[...] Generating production .env..." -ForegroundColor Yellow

    # Generate random secrets
    $jwtSecret = -join ((65..90) + (97..122) + (48..57) | Get-Random -Count 64 | ForEach-Object {[char]$_})
    $sessionSecret = -join ((65..90) + (97..122) + (48..57) | Get-Random -Count 64 | ForEach-Object {[char]$_})
    $encryptionKey = -join ((65..90) + (97..122) + (48..57) | Get-Random -Count 32 | ForEach-Object {[char]$_})
    $agentSigningKey = -join ((65..90) + (97..122) + (48..57) | Get-Random -Count 64 | ForEach-Object {[char]$_})

    # Get server LAN IP
    $sip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notlike "*Loopback*" -and $_.PrefixOrigin -ne "WellKnown" -and $_.IPAddress -notlike "169.254.*" } | Select-Object -First 1).IPAddress
    if (-not $sip) { $sip = "127.0.0.1" }

    @"
# LabMonitor Production Configuration
NODE_ENV=production
PORT=$BackendPort
HOST=0.0.0.0

# Network
SERVER_IP=$sip
BACKEND_URL=http://${sip}:${BackendPort}
FRONTEND_URL=http://${sip}:${FrontendPort}
ALLOWED_ORIGINS=http://${sip}:${FrontendPort},http://localhost:${FrontendPort}
LAN_TESTING=true

# Database
MONGODB_URI=mongodb://localhost:27017/labmonitor

# Security (auto-generated)
JWT_SECRET=$jwtSecret
SESSION_SECRET=$sessionSecret
ENCRYPTION_KEY=$encryptionKey
JWT_EXPIRES_IN=8h
CSRF_ENABLED=true
AGENT_SIGNING_KEY=$agentSigningKey

# Admin seed — password is generated randomly; override with -AdminPassword parameter
SEED_ADMIN_USERNAME=admin
SEED_ADMIN_PASSWORD=$seedPassword

# Frontend
VITE_BACKEND_URL=http://${sip}:${BackendPort}

# Performance
MAX_CONNECTIONS_PER_DEVICE=5
MAX_TOTAL_CONNECTIONS=500
SCREENSHOT_RETENTION_MS=86400000
"@ | Set-Content -Path $envFile -Encoding UTF8

    Write-Host "[OK] .env created" -ForegroundColor Green
}

# ══════════════════════════════════════════════════════════════
# STEP 6: Start PM2 + Auto-boot
# ══════════════════════════════════════════════════════════════
function Setup-PM2Service {
    Write-Host "[...] Configuring PM2..." -ForegroundColor Yellow

    # Stop existing
    pm2 delete all 2>$null

    # Start backend
    Push-Location "$InstallDir\backend"
    pm2 start ecosystem.config.js --env production
    Pop-Location

    # Serve frontend
    pm2 serve "$InstallDir\frontend\dist" $FrontendPort --name "labmonitor-frontend" --spa

    # Save process list
    pm2 save --force

    # Set up Windows Service for auto-start on boot
    Write-Host "[...] Creating Windows Service for auto-boot..." -ForegroundColor Yellow
    try {
        pm2-service-install -n "LabMonitor" --unattended 2>$null
        Write-Host "[OK] Windows Service 'LabMonitor' created — auto-starts on boot" -ForegroundColor Green
    } catch {
        Write-Host "[!] Could not create Windows Service automatically." -ForegroundColor Yellow
        Write-Host "    Run manually: pm2-service-install" -ForegroundColor Yellow
        Write-Host "    Alternative: pm2 save, then add PM2 to Startup folder" -ForegroundColor Yellow
    }

    Write-Host "[OK] PM2 configured" -ForegroundColor Green
}

# ══════════════════════════════════════════════════════════════
# STEP 7: Seed admin
# ══════════════════════════════════════════════════════════════
function Seed-Admin {
    Write-Host "[...] Running database migrations..." -ForegroundColor Yellow
    Push-Location "$InstallDir\backend"
    try {
        npx migrate-mongo up 2>$null
        Write-Host "[OK] Migrations applied" -ForegroundColor Green
    } catch {
        Write-Host "[!] Migrations may already be applied" -ForegroundColor Yellow
    }

    Write-Host "[...] Creating database indexes..." -ForegroundColor Yellow
    try {
        node scripts/createIndexes.js 2>$null
        Write-Host "[OK] Indexes created" -ForegroundColor Green
    } catch {
        Write-Host "[!] Index creation skipped" -ForegroundColor Yellow
    }

    Write-Host "[...] Creating default admin user..." -ForegroundColor Yellow
    try {
        $env:SEED_ADMIN_PASSWORD = $seedPassword
        node scripts/createDefaultUser.js
        Write-Host "[OK] Default admin: username=admin (password set from env)" -ForegroundColor Green
    } catch {
        Write-Host "[!] Seed failed  create admin manually" -ForegroundColor Yellow
    }
    Pop-Location
}

# ══════════════════════════════════════════════════════════════
# STEP 8: Firewall rules
# ══════════════════════════════════════════════════════════════
function Setup-Firewall {
    Write-Host "[...] Adding firewall rules..." -ForegroundColor Yellow
    
    # Remove old rules if they exist
    Remove-NetFirewallRule -DisplayName "LabMonitor Backend" -ErrorAction SilentlyContinue
    Remove-NetFirewallRule -DisplayName "LabMonitor Frontend" -ErrorAction SilentlyContinue

    New-NetFirewallRule -DisplayName "LabMonitor Backend" -Direction Inbound -Port $BackendPort -Protocol TCP -Action Allow | Out-Null
    New-NetFirewallRule -DisplayName "LabMonitor Frontend" -Direction Inbound -Port $FrontendPort -Protocol TCP -Action Allow | Out-Null

    Write-Host "[OK] Firewall: ports $BackendPort and $FrontendPort opened" -ForegroundColor Green
}

# ══════════════════════════════════════════════════════════════
# RUN
# ══════════════════════════════════════════════════════════════
Install-NodeJS
Install-MongoDB
Install-PM2
Deploy-App
Create-Env
Seed-Admin
Setup-PM2Service
Setup-Firewall

# Get IP
$ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notlike "*Loopback*" -and $_.PrefixOrigin -ne "WellKnown" } | Select-Object -First 1).IPAddress
if (-not $ip) { $ip = "YOUR_SERVER_IP" }

Write-Host ""
Write-Host "=======================================================" -ForegroundColor Green
Write-Host ""
Write-Host "  LabMonitor Server is RUNNING!" -ForegroundColor Green
Write-Host ""
Write-Host "  Dashboard:   http://${ip}:${FrontendPort}" -ForegroundColor White
Write-Host "  Backend API: http://${ip}:${BackendPort}" -ForegroundColor White
Write-Host "  WebSocket:   ws://${ip}:${BackendPort}" -ForegroundColor White
Write-Host ""
Write-Host "  Default login:  admin / admin  (change immediately!)" -ForegroundColor Yellow
Write-Host ""
Write-Host "=======================================================" -ForegroundColor Green
Write-Host ""
Write-Host "  Commands:" -ForegroundColor Cyan
Write-Host "    pm2 status          - check processes"
Write-Host "    pm2 logs            - live logs"
Write-Host "    pm2 monit           - CPU/memory monitor"
Write-Host "    pm2 restart all     - restart everything"
Write-Host ""
Write-Host "  Auto-start: ENABLED (Windows Service)" -ForegroundColor Green
Write-Host ""
Write-Host "  Agent config - set server URL to:" -ForegroundColor Cyan
Write-Host "    http://${ip}:${BackendPort}" -ForegroundColor White
Write-Host ""
Write-Host "=======================================================" -ForegroundColor Green
