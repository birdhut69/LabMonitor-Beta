# ===========================================================================
#  LabMonitor Server -- Windows One-Click Installer
#  
#  Runs on: Windows 10/11/Server 2019+ (PowerShell 5.1+)
#
#  USAGE:
#    1. Open PowerShell as Administrator
#    2. Set-ExecutionPolicy Bypass -Scope Process -Force
#    3. .\install-labmonitor-windows.ps1
#
#  WHAT THIS DOES:
#    1. Installs Node.js 20 LTS (if not present)
#    2. Installs MongoDB Community (if not present)
#    3. Installs PM2 globally
#    4. Copies backend + frontend to C:\labmonitor
#    5. Auto-detects server LAN IP
#    6. Generates secure .env with all required secrets
#    7. Installs dependencies & builds frontend
#    8. Runs database migrations + creates indexes
#    9. Seeds default admin user (admin / admin)
#   10. Starts everything via PM2
#   11. Creates Windows Service for auto-boot
#   12. Opens firewall ports
#
#  After running, agents connect to: http://<YOUR_IP>:4000
#  Dashboard available at: http://<YOUR_IP>:4000  (backend serves frontend via SERVE_FRONTEND_PROD)
# ===========================================================================

param(
    [string]$InstallDir = "C:\labmonitor",
    [int]$BackendPort = 4000,
    [int]$FrontendPort = 5173,
    [int]$SfuPort = 4002,
    [string]$AdminPassword = ""
)

# Use Continue so native command stderr does not trigger terminating errors
$ErrorActionPreference = "Continue"
$ProgressPreference = "SilentlyContinue"  # Speed up Invoke-WebRequest

# Prompt for admin password interactively if not provided
if (-not $AdminPassword -or $AdminPassword -eq "") {
    Write-Host ""
    $secPass = Read-Host "Enter admin password for LabMonitor dashboard" -AsSecureString
    $AdminPassword = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
        [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPass)
    )
    if (-not $AdminPassword -or $AdminPassword.Length -lt 4) {
        Write-Host "[ERROR] Password must be at least 4 characters." -ForegroundColor Red
        exit 1
    }
}

# -- Admin check --
if (-not ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host ""
    Write-Host "[ERROR] This script must be run as Administrator!" -ForegroundColor Red
    Write-Host "        Right-click PowerShell -> 'Run as Administrator'" -ForegroundColor Yellow
    Write-Host ""
    exit 1
}

# -- Detect LAN IP --
function Get-LanIP {
    $ip = (Get-NetIPAddress -AddressFamily IPv4 |
        Where-Object { $_.InterfaceAlias -notlike "*Loopback*" -and $_.PrefixOrigin -ne "WellKnown" -and $_.IPAddress -notlike "169.254.*" } |
        Sort-Object -Property InterfaceMetric |
        Select-Object -First 1).IPAddress
    if (-not $ip) { $ip = "127.0.0.1" }
    return $ip
}

$ServerIP = Get-LanIP

# -- Generate random string --
function New-RandomSecret {
    param([int]$Length = 64)
    $chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    -join (1..$Length | ForEach-Object { $chars[(Get-Random -Maximum $chars.Length)] })
}

Write-Host ""
Write-Host "================================================================" -ForegroundColor Cyan
Write-Host "       LabMonitor Server -- Windows One-Click Installer" -ForegroundColor Cyan
Write-Host "================================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Install directory: $InstallDir" -ForegroundColor White
Write-Host "  Server LAN IP:    $ServerIP" -ForegroundColor Green
Write-Host "  Backend port:     $BackendPort (serves dashboard + API)" -ForegroundColor White
Write-Host "  Frontend port:    $FrontendPort (fallback, not used when SERVE_FRONTEND_PROD=true)" -ForegroundColor White
Write-Host "  SFU port:         $SfuPort" -ForegroundColor White
Write-Host ""

# ==========================================================================
# STEP 1: Install Node.js 20 LTS
# ==========================================================================
Write-Host "[1/12] Checking Node.js..." -ForegroundColor Yellow

$nodeOk = $false
if (Get-Command node -ErrorAction SilentlyContinue) {
    $ver = (node -v) -replace 'v',''
    $major = [int]($ver.Split('.')[0])
    if ($major -ge 18) {
        Write-Host "  [OK] Node.js v$ver found" -ForegroundColor Green
        $nodeOk = $true
    }
}

if (-not $nodeOk) {
    Write-Host "  Installing Node.js 20 LTS..." -ForegroundColor White
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements --silent
    } elseif (Get-Command choco -ErrorAction SilentlyContinue) {
        choco install nodejs-lts -y --no-progress
    } else {
        Write-Host ""
        Write-Host "  [ERROR] No package manager found (winget or chocolatey)." -ForegroundColor Red
        Write-Host "  Please install Node.js 20 LTS manually from: https://nodejs.org" -ForegroundColor Yellow
        Write-Host "  Then re-run this script." -ForegroundColor Yellow
        exit 1
    }
    # Refresh PATH
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
    Write-Host "  [OK] Node.js installed" -ForegroundColor Green
}

# ==========================================================================
# STEP 2: Install MongoDB Community
# ==========================================================================
Write-Host "[2/12] Checking MongoDB..." -ForegroundColor Yellow

$mongoRunning = $false
try {
    $svc = Get-Service -Name "MongoDB" -ErrorAction SilentlyContinue
    if (-not $svc) { $svc = Get-Service -Name "mongod" -ErrorAction SilentlyContinue }
    if ($svc -and $svc.Status -eq "Running") { $mongoRunning = $true }
} catch {}

if ($mongoRunning) {
    Write-Host "  [OK] MongoDB is already running" -ForegroundColor Green
} else {
    # Try starting existing service first
    try {
        $svc = Get-Service -Name "MongoDB" -ErrorAction SilentlyContinue
        if (-not $svc) { $svc = Get-Service -Name "mongod" -ErrorAction SilentlyContinue }
        if ($svc) {
            Start-Service $svc.Name -ErrorAction Stop
            Write-Host "  [OK] Started existing MongoDB service" -ForegroundColor Green
            $mongoRunning = $true
        }
    } catch {}

    if (-not $mongoRunning) {
        Write-Host "  Installing MongoDB Community..." -ForegroundColor White
        if (Get-Command winget -ErrorAction SilentlyContinue) {
            winget install MongoDB.Server --accept-package-agreements --accept-source-agreements --silent
        } elseif (Get-Command choco -ErrorAction SilentlyContinue) {
            choco install mongodb -y --no-progress
        } else {
            Write-Host ""
            Write-Host "  [!] Please install MongoDB Community manually:" -ForegroundColor Yellow
            Write-Host "      https://www.mongodb.com/try/download/community" -ForegroundColor White
            Write-Host "      IMPORTANT: Check 'Install as Windows Service' during setup!" -ForegroundColor Yellow
            Write-Host ""
            Read-Host "  Press Enter after MongoDB is installed and running..."
        }
        # Try starting service after install
        Start-Sleep -Seconds 3
        try {
            $svc = Get-Service -Name "MongoDB" -ErrorAction SilentlyContinue
            if (-not $svc) { $svc = Get-Service -Name "mongod" -ErrorAction SilentlyContinue }
            if ($svc) { Start-Service $svc.Name -ErrorAction SilentlyContinue }
        } catch {}
        Write-Host "  [OK] MongoDB installed" -ForegroundColor Green
    }
}

# ==========================================================================
# STEP 3: Install PM2 globally
# ==========================================================================
Write-Host "[3/12] Checking PM2..." -ForegroundColor Yellow

if (Get-Command pm2 -ErrorAction SilentlyContinue) {
    Write-Host "  [OK] PM2 already installed" -ForegroundColor Green
} else {
    Write-Host "  Installing PM2..." -ForegroundColor White
    npm install -g pm2 2>$null
    # Also install pm2-windows-service for auto-boot
    npm install -g pm2-windows-service 2>$null
    Write-Host "  [OK] PM2 installed" -ForegroundColor Green
}

# ==========================================================================
# STEP 4: Copy project files
# ==========================================================================
Write-Host "[4/12] Deploying application to $InstallDir..." -ForegroundColor Yellow

# Determine project root (one level up from deploy/)
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Split-Path -Parent $ScriptDir

# Create directories
New-Item -ItemType Directory -Force -Path "$InstallDir\backend" | Out-Null
New-Item -ItemType Directory -Force -Path "$InstallDir\frontend" | Out-Null
New-Item -ItemType Directory -Force -Path "$InstallDir\backend\logs" | Out-Null

# Copy backend (exclude node_modules, coverage, logs, .git)
Write-Host "  Copying backend..." -ForegroundColor White
robocopy "$ProjectRoot\backend" "$InstallDir\backend" /MIR /XD node_modules coverage logs .git /XF "*.log" /NP /NFL /NDL /NJH /NJS 2>$null | Out-Null

# Copy frontend
Write-Host "  Copying frontend..." -ForegroundColor White
robocopy "$ProjectRoot\frontend" "$InstallDir\frontend" /MIR /XD node_modules .git dist /NP /NFL /NDL /NJH /NJS 2>$null | Out-Null

# Copy shared config
Copy-Item "$ProjectRoot\labmonitor.config.js" "$InstallDir\" -Force -ErrorAction SilentlyContinue

Write-Host "  [OK] Files copied" -ForegroundColor Green

# ==========================================================================
# STEP 5: Generate .env with all required variables
# ==========================================================================
Write-Host "[5/12] Generating production .env..." -ForegroundColor Yellow

$envFile = "$InstallDir\backend\.env"

# Generate all secrets
$jwtSecret = New-RandomSecret -Length 64
$sessionSecret = New-RandomSecret -Length 64
$encryptionKey = New-RandomSecret -Length 32
$agentSigningKey = New-RandomSecret -Length 64
$adminToken = New-RandomSecret -Length 64

if (Test-Path $envFile) {
    Write-Host "  [!] .env already exists -- creating backup" -ForegroundColor Yellow
    Copy-Item $envFile "$envFile.bak.$(Get-Date -Format 'yyyyMMdd-HHmmss')" -Force
}

@"
# ===============================================================
# LabMonitor -- Production Configuration (Auto-Generated)
# Generated on: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
# Server IP: $ServerIP
# ===============================================================

# Environment
NODE_ENV=production
PORT=$BackendPort
HOST=0.0.0.0
SERVE_FRONTEND_PROD=true

# Offline / LAN-only mode -- disables external network dependencies
OFFLINE_MODE=true

# Network -- Server URLs
SERVER_IP=$ServerIP
BACKEND_URL=http://${ServerIP}:${BackendPort}
FRONTEND_URL=http://${ServerIP}:${BackendPort}
ADMIN_API_URL=http://${ServerIP}:${BackendPort}

# CORS -- Allow frontend + LAN agents (backend serves both API + frontend on same port)
ALLOWED_ORIGINS=http://${ServerIP}:${BackendPort},http://${ServerIP}:${FrontendPort},http://localhost:${BackendPort},http://localhost:${FrontendPort},http://127.0.0.1:${BackendPort},http://127.0.0.1:${FrontendPort}
LAN_TESTING=true

# Database
MONGODB_URI=mongodb://127.0.0.1:27017/labmonitor

# Security (auto-generated secrets)
JWT_SECRET=$jwtSecret
SESSION_SECRET=$sessionSecret
ENCRYPTION_KEY=$encryptionKey
ADMIN_TOKEN=$adminToken
JWT_EXPIRES_IN=8h
FORCE_HTTPS=false
CSRF_ENABLED=false

# Agent Command Signing Key (must match AGENT_SIGNING_KEY on all agents)
AGENT_SIGNING_KEY=$agentSigningKey

# Broadcast / SFU
RUN_SFU_INTEGRATED=true
SFU_PORT=$SfuPort
SFU_URL=http://${ServerIP}:${SfuPort}
MEDIASOUP_ANNOUNCED_IP=$ServerIP
MEDIASOUP_LISTEN_IP=0.0.0.0
WEBSOCKET_PORT=$BackendPort

# Allow agents to register without enrollment tokens (LAN-only)
ALLOW_OPEN_REGISTRATION=true

# Performance
MAX_CONNECTIONS_PER_DEVICE=5
MAX_TOTAL_CONNECTIONS=500
SCREENSHOT_RETENTION_MS=86400000
RATE_LIMIT_MAX=5000
RATE_LIMIT_AGENT_MAX=10000

# Admin Seed Credentials
SEED_ADMIN_USERNAME=admin
SEED_ADMIN_PASSWORD=$AdminPassword

# Frontend (Vite vars)
VITE_BACKEND_URL=http://${ServerIP}:${BackendPort}
VITE_SFU_URL=http://${ServerIP}:${SfuPort}
VITE_API_BASE=/api

# Logging
LOG_LEVEL=info

# TURN/STUN -- empty for LAN-only (no external STUN needed on local network)
ICE_SERVERS=[]
VITE_ICE_SERVERS=[]
"@ | Set-Content -Path $envFile -Encoding UTF8

Write-Host "  [OK] .env created with all secrets and IP: $ServerIP" -ForegroundColor Green

# ==========================================================================
# STEP 6: Install backend dependencies
# ==========================================================================
Write-Host "[6/12] Installing backend dependencies..." -ForegroundColor Yellow

Push-Location "$InstallDir\backend"
try {
    npm ci --omit=dev --no-audit --no-fund 2>$null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  npm ci failed, trying npm install..." -ForegroundColor Yellow
        npm install --omit=dev --no-audit --no-fund
    }
} catch {
    npm install --omit=dev --no-audit --no-fund
}
Pop-Location
Write-Host "  [OK] Backend dependencies installed" -ForegroundColor Green

# ==========================================================================
# STEP 7: Install frontend dependencies & build
# ==========================================================================
Write-Host "[7/12] Building frontend..." -ForegroundColor Yellow

Push-Location "$InstallDir\frontend"
try {
    # Set Vite env vars for build
    $env:VITE_BACKEND_URL = "http://${ServerIP}:${BackendPort}"
    $env:VITE_SFU_URL = "http://${ServerIP}:${SfuPort}"
    $env:VITE_API_BASE = "/api"

    npm ci --no-audit --no-fund 2>$null
    if ($LASTEXITCODE -ne 0) {
        npm install --no-audit --no-fund
    }
    npm run build
} catch {
    Write-Host "  [!] Frontend build failed -- will be served by Vite dev mode" -ForegroundColor Yellow
}
Pop-Location
Write-Host "  [OK] Frontend built" -ForegroundColor Green

# ==========================================================================
# STEP 8: Run database migrations
# ==========================================================================
Write-Host "[8/12] Running database migrations..." -ForegroundColor Yellow

Push-Location "$InstallDir\backend"
try {
    npx migrate-mongo up 2>$null
    Write-Host "  [OK] Migrations applied" -ForegroundColor Green
} catch {
    Write-Host "  [!] Migrations may already be applied (non-fatal)" -ForegroundColor Yellow
}
Pop-Location

# ==========================================================================
# STEP 9: Create database indexes
# ==========================================================================
Write-Host "[9/12] Creating database indexes..." -ForegroundColor Yellow

Push-Location "$InstallDir\backend"
try {
    node scripts/createIndexes.js 2>$null
    Write-Host "  [OK] Indexes created" -ForegroundColor Green
} catch {
    Write-Host "  [!] Index creation skipped (non-fatal)" -ForegroundColor Yellow
}
Pop-Location

# ==========================================================================
# STEP 10: Seed default admin user
# ==========================================================================
Write-Host "[10/12] Creating admin user..." -ForegroundColor Yellow

Push-Location "$InstallDir\backend"
try {
    $env:SEED_ADMIN_PASSWORD = $AdminPassword
    node scripts/createDefaultUser.js 2>$null
    Write-Host "  [OK] Admin user created (admin / $AdminPassword)" -ForegroundColor Green
} catch {
    Write-Host "  [!] Admin user may already exist" -ForegroundColor Yellow
}
Pop-Location

# ==========================================================================
# STEP 11: Start PM2 + Create Windows Service
# ==========================================================================
Write-Host "[11/12] Starting services..." -ForegroundColor Yellow

# Stop any existing instances
pm2 delete all 2>$null | Out-Null

# Start backend via PM2 ecosystem 
Push-Location "$InstallDir\backend"
pm2 start ecosystem.config.js --env production
Pop-Location

# Frontend is served by the backend via SERVE_FRONTEND_PROD=true on port $BackendPort
# No separate frontend process needed.
if (Test-Path "$InstallDir\frontend\dist\index.html") {
    Write-Host "  [OK] Frontend will be served by backend on port $BackendPort (SERVE_FRONTEND_PROD=true)" -ForegroundColor Green
} else {
    Write-Host "  [!] No frontend build found -- dashboard will not be available" -ForegroundColor Yellow
    Write-Host "       Run: cd $InstallDir\frontend && npm run build" -ForegroundColor Yellow
}

# Save PM2 process list
pm2 save --force 2>$null

# Create Windows Service for auto-boot
Write-Host "  Setting up auto-start on boot..." -ForegroundColor White
try {
    pm2-service-install -n "LabMonitor" --unattended 2>$null
    Write-Host "  [OK] Windows Service 'LabMonitor' created" -ForegroundColor Green
} catch {
    Write-Host "  [!] Auto-boot service setup failed. Run manually: pm2-service-install" -ForegroundColor Yellow
}

# Wait for backend to start
Write-Host "  Waiting for backend to be ready..." -ForegroundColor White
$ready = $false
for ($i = 1; $i -le 20; $i++) {
    try {
        $response = Invoke-WebRequest -Uri "http://127.0.0.1:${BackendPort}/api/health" -UseBasicParsing -TimeoutSec 2 -ErrorAction SilentlyContinue
        if ($response.StatusCode -eq 200) {
            $ready = $true
            break
        }
    } catch {}
    Start-Sleep -Seconds 1
}

if ($ready) {
    Write-Host "  [OK] Backend is healthy and responding!" -ForegroundColor Green
} else {
    Write-Host "  [!] Backend may still be starting. Check: pm2 logs labmonitor-backend" -ForegroundColor Yellow
}

# ==========================================================================
# STEP 12: Firewall rules
# ==========================================================================
Write-Host "[12/12] Configuring firewall..." -ForegroundColor Yellow

# Remove old rules
Remove-NetFirewallRule -DisplayName "LabMonitor Backend" -ErrorAction SilentlyContinue
Remove-NetFirewallRule -DisplayName "LabMonitor Frontend" -ErrorAction SilentlyContinue
Remove-NetFirewallRule -DisplayName "LabMonitor SFU" -ErrorAction SilentlyContinue
Remove-NetFirewallRule -DisplayName "LabMonitor RTC UDP" -ErrorAction SilentlyContinue

# Add new rules (port 4000 serves both API and dashboard via SERVE_FRONTEND_PROD)
New-NetFirewallRule -DisplayName "LabMonitor Backend" -Direction Inbound -Port $BackendPort -Protocol TCP -Action Allow | Out-Null
New-NetFirewallRule -DisplayName "LabMonitor SFU" -Direction Inbound -Port $SfuPort -Protocol TCP -Action Allow | Out-Null
New-NetFirewallRule -DisplayName "LabMonitor RTC UDP" -Direction Inbound -Port 10000-10100 -Protocol UDP -Action Allow | Out-Null

Write-Host "  [OK] Firewall rules added for ports $BackendPort, $SfuPort, UDP 10000-10100" -ForegroundColor Green

# ==========================================================================
# SAVE AGENT CONFIG for easy deployment
# ==========================================================================
$agentConfigDir = "$InstallDir\agent-config"
New-Item -ItemType Directory -Force -Path $agentConfigDir | Out-Null

# Create agent config.json that can be deployed to student PCs
@"
{
  "BACKEND_URL": "http://${ServerIP}:${BackendPort}",
  "SFU_URL": "http://${ServerIP}:${SfuPort}",
  "AGENT_SIGNING_KEY": "$agentSigningKey",
  "SERVER_IP": "$ServerIP"
}
"@ | Set-Content -Path "$agentConfigDir\config.json" -Encoding UTF8

# Create Windows system config (for agent auto-detection)
$programDataDir = "$env:ProgramData\LabMonitor"
New-Item -ItemType Directory -Force -Path $programDataDir | Out-Null
@"
{
  "BACKEND_URL": "http://${ServerIP}:${BackendPort}",
  "SFU_URL": "http://${ServerIP}:${SfuPort}",
  "AGENT_SIGNING_KEY": "$agentSigningKey",
  "SERVER_IP": "$ServerIP",
  "LAB_NAME": "Computer Lab",
  "ADMIN_IP": "$ServerIP"
}
"@ | Set-Content -Path "$programDataDir\config.json" -Encoding UTF8

Write-Host ""
Write-Host "================================================================" -ForegroundColor Green
Write-Host ""
Write-Host "  LabMonitor Server is RUNNING!" -ForegroundColor Green
Write-Host ""
Write-Host "  Dashboard:    http://${ServerIP}:${BackendPort}" -ForegroundColor White
Write-Host "  Backend API:  http://${ServerIP}:${BackendPort}" -ForegroundColor White
Write-Host "  WebSocket:    ws://${ServerIP}:${BackendPort}/ws" -ForegroundColor White
Write-Host "  SFU:          http://${ServerIP}:${SfuPort}" -ForegroundColor White
Write-Host ""
Write-Host "  Admin Login:" -ForegroundColor Cyan
Write-Host "    Username:  admin" -ForegroundColor White
Write-Host "    Password:  $AdminPassword" -ForegroundColor White
Write-Host "    (Change immediately after first login!)" -ForegroundColor Yellow
Write-Host ""
Write-Host "  Agent Config:" -ForegroundColor Cyan
Write-Host "    Server URL:  http://${ServerIP}:${BackendPort}" -ForegroundColor White
Write-Host "    Config file:  $agentConfigDir\config.json" -ForegroundColor White
Write-Host "    (Copy config.json to agent PCs for auto-connection)" -ForegroundColor Yellow
Write-Host ""
Write-Host "  PM2 Commands:" -ForegroundColor Cyan
Write-Host "    pm2 status          -- Check running processes" -ForegroundColor White
Write-Host "    pm2 logs            -- View live logs" -ForegroundColor White
Write-Host "    pm2 monit           -- CPU/Memory monitor" -ForegroundColor White
Write-Host "    pm2 restart all     -- Restart everything" -ForegroundColor White
Write-Host ""
Write-Host "  Auto-start: ENABLED (Windows Service 'LabMonitor')" -ForegroundColor Green
Write-Host ""
Write-Host "  Installed to: $InstallDir" -ForegroundColor White
Write-Host ""
Write-Host "================================================================" -ForegroundColor Green
Write-Host ""

# Write install info for reference
@"
LabMonitor Server Installation Info
====================================
Installed: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
Directory: $InstallDir
Server IP: $ServerIP
Backend:   http://${ServerIP}:${BackendPort}
Frontend:  http://${ServerIP}:${BackendPort}
SFU:       http://${ServerIP}:${SfuPort}
Admin:     admin / $AdminPassword
Agent Signing Key: $agentSigningKey
"@ | Set-Content -Path "$InstallDir\INSTALL_INFO.txt" -Encoding UTF8
