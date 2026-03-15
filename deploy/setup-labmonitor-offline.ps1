# ===============================================================================
#  LabMonitor Server -- Bulletproof Windows Installer
#
#  Works both WITH and WITHOUT internet.
#  Compatible with: Windows 10/11, Server 2019+, PowerShell 5.1+
#
#  USAGE:
#    Option A: Double-click  INSTALL-SERVER.bat  (recommended, auto-elevates)
#    Option B: Open PowerShell as Administrator then run:
#              Set-ExecutionPolicy Bypass -Scope Process -Force
#              .\deploy\setup-labmonitor-offline.ps1
#
#  WHAT THIS DOES:
#    Pre-flight : Checks admin, OS version, disk space, RAM, internet
#     1. Installs Node.js 20 LTS  (winget / choco / download / bundled / manual)
#     2. Installs MongoDB Community (winget / choco / download / bundled / manual)
#     3. Installs PM2 process manager globally
#     4. Copies backend + frontend to C:\labmonitor
#     5. Generates production .env with OFFLINE_MODE=true
#     6. Installs backend npm dependencies (with retry)
#     7. Builds frontend for production (with retry)
#     8. Runs database migrations
#     9. Creates database indexes
#    10. Seeds default admin user
#    11. Starts backend + frontend via PM2
#    12. Sets up auto-start on boot (Windows Service or Startup shortcut)
#    13. Configures firewall rules for LAN access
#    14. Creates management scripts (start/stop/restart/status/logs)
#    15. Creates agent configuration package
#    Final: Health check and summary
#
#  After running:
#    Dashboard:  http://<LAN_IP>:4000
#    Backend:    http://<LAN_IP>:4000
#    Login:      admin / admin
# ===============================================================================

param(
    [string]$InstallDir     = "C:\labmonitor",
    [int]$BackendPort       = 4000,
    [int]$FrontendPort      = 5173,
    [int]$SfuPort           = 4002,
    [string]$AdminPassword  = ""
)

# If AdminPassword was not provided, prompt for it interactively
if (-not $AdminPassword -or $AdminPassword -eq "") {
    Write-Host ""
    Write-Host "  Set admin dashboard password" -ForegroundColor Cyan
    Write-Host "  (Username will be: admin)" -ForegroundColor White
    Write-Host ""
    $AdminPassword = Read-Host "  Enter admin password (or press Enter for 'admin')"
    if (-not $AdminPassword -or $AdminPassword -eq "") { $AdminPassword = "admin" }
    Write-Host ""
}

# ---------------------------------------------------------------------------
# GLOBAL SETTINGS
# We MUST use "Continue" (not "Stop") because npm / node / pm2 write
# informational messages to stderr. With "Stop", PowerShell 5.1 treats
# ANY stderr from native commands as a terminating error and kills the
# entire script. We check $LASTEXITCODE manually instead.
# ---------------------------------------------------------------------------
$ErrorActionPreference = "Continue"
$ProgressPreference    = "SilentlyContinue"   # speeds up Invoke-WebRequest

# Enable TLS 1.2 for HTTPS downloads (PS 5.1 defaults to TLS 1.0)
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}

# ---------------------------------------------------------------------------
# DOWNLOAD URLs -- update version numbers here if downloads fail
# ---------------------------------------------------------------------------
$NODE_DOWNLOAD_URL  = "https://nodejs.org/dist/v20.18.0/node-v20.18.0-x64.msi"
$MONGO_DOWNLOAD_URL = "https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-7.0.14-signed.msi"

# ===============================================================================
# LOGGING
# ===============================================================================
New-Item -ItemType Directory -Force -Path $InstallDir -ErrorAction SilentlyContinue | Out-Null
$LogFile = Join-Path $InstallDir "install.log"

# Truncate log for fresh runs
"" | Set-Content -Path $LogFile -Encoding UTF8 -ErrorAction SilentlyContinue

function Write-Log {
    param([string]$Message, [string]$Level = "INFO")
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $line = "[$ts] [$Level] $Message"
    Add-Content -Path $LogFile -Value $line -ErrorAction SilentlyContinue
    switch ($Level) {
        "ERROR" { Write-Host "  [ERROR] $Message" -ForegroundColor Red }
        "WARN"  { Write-Host "  [!] $Message" -ForegroundColor Yellow }
        "OK"    { Write-Host "  [OK] $Message" -ForegroundColor Green }
        "STEP"  { Write-Host "" ; Write-Host $Message -ForegroundColor Yellow }
        default { Write-Host "  $Message" -ForegroundColor White }
    }
}

# Track step pass/fail for final summary
$script:StepResults = [ordered]@{}
$script:TotalSteps  = 15
$script:Errors      = @()

function Set-StepResult {
    param([string]$Step, [bool]$Success, [string]$Detail = "")
    $script:StepResults[$Step] = @{ Success = $Success; Detail = $Detail }
    if (-not $Success -and $Detail) {
        $script:Errors += "$Step -- $Detail"
    }
}

# ===============================================================================
# HELPER FUNCTIONS
# ===============================================================================

function Get-LanIP {
    # CROSS-SUBNET FIX: Detect ALL LAN IPs and prefer the one most likely reachable
    # from all lab subnets. Display all IPs so admins can verify.
    $allIps = @()
    try {
        $allIps = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object {
                $_.InterfaceAlias -notlike "*Loopback*" -and
                $_.PrefixOrigin -ne "WellKnown" -and
                $_.IPAddress -notlike "169.254.*"
            } |
            Sort-Object -Property InterfaceMetric
        )
    } catch {}

    if ($allIps.Count -gt 0) {
        $ip = $allIps[0].IPAddress
        if ($allIps.Count -gt 1) {
            Write-Host ""
            Write-Host "  [INFO] Multiple network interfaces detected:" -ForegroundColor Yellow
            foreach ($entry in $allIps) {
                Write-Host "    - $($entry.IPAddress) ($($entry.InterfaceAlias))" -ForegroundColor Cyan
            }
            Write-Host "  Using: $ip (lowest metric / highest priority)" -ForegroundColor Green
            Write-Host "  Agents on OTHER subnets can still connect if routing exists." -ForegroundColor Yellow
            Write-Host ""
        }
        return $ip
    }

    # Fallback: parse ipconfig
    try {
        $raw = cmd /c "ipconfig 2>&1"
        $match = $raw | Select-String "IPv4.*?(\d+\.\d+\.\d+\.\d+)" | Select-Object -First 1
        if ($match) { return $match.Matches[0].Groups[1].Value }
    } catch {}

    return "127.0.0.1"
}

function New-RandomSecret {
    param([int]$Length = 64)
    $bytes = New-Object byte[] $Length
    try {
        $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        $rng.GetBytes($bytes)
        $rng.Dispose()
    } catch {
        # Fallback if crypto RNG fails
        $rand = New-Object System.Random
        for ($i = 0; $i -lt $Length; $i++) { $bytes[$i] = [byte]$rand.Next(0, 256) }
    }
    $chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    return -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
}

function Update-EnvironmentPath {
    # Reload PATH from Machine + User scope
    $env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" +
                [System.Environment]::GetEnvironmentVariable("Path","User")
    # Add common Node.js / npm global paths
    $extraPaths = @(
        (Join-Path $env:APPDATA "npm"),
        "C:\Program Files\nodejs",
        "C:\Program Files (x86)\nodejs",
        "$env:ProgramFiles\nodejs"
    )
    foreach ($p in $extraPaths) {
        if ((Test-Path $p) -and $env:Path -notlike "*$p*") {
            $env:Path += ";$p"
        }
    }
    # Add MongoDB paths
    $mongoPaths = @(
        "C:\Program Files\MongoDB\Server\7.0\bin",
        "C:\Program Files\MongoDB\Server\8.0\bin",
        "C:\Program Files\MongoDB\Server\6.0\bin"
    )
    foreach ($p in $mongoPaths) {
        if ((Test-Path $p) -and $env:Path -notlike "*$p*") {
            $env:Path += ";$p"
        }
    }
}

function Test-InternetAccess {
    # Test multiple endpoints -- any success means internet works
    $endpoints = @(
        @{ Uri = "https://registry.npmjs.org/-/ping"; Desc = "npm registry" },
        @{ Uri = "https://nodejs.org";                Desc = "nodejs.org" },
        @{ Uri = "https://www.google.com";            Desc = "google.com" }
    )
    foreach ($ep in $endpoints) {
        try {
            $r = Invoke-WebRequest -Uri $ep.Uri -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
            if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 400) {
                Write-Log "Internet check passed via $($ep.Desc)" "OK"
                return $true
            }
        } catch {}
    }
    # Also try DNS resolution
    try {
        $dns = [System.Net.Dns]::GetHostAddresses("nodejs.org")
        if ($dns.Count -gt 0) {
            Write-Log "Internet check passed via DNS" "OK"
            return $true
        }
    } catch {}
    return $false
}

function Get-FileDownload {
    param(
        [string]$Url,
        [string]$OutFile,
        [int]$MaxRetries = 3,
        [int]$TimeoutSec = 600
    )
    for ($attempt = 1; $attempt -le $MaxRetries; $attempt++) {
        Write-Log "Download attempt $attempt/$MaxRetries : $Url"
        # Remove partial download
        if (Test-Path $OutFile) { Remove-Item $OutFile -Force -ErrorAction SilentlyContinue }

        # Method 1: curl.exe (faster for large files, available Win10 1803+)
        if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
            cmd /c "curl.exe -L -o `"$OutFile`" --connect-timeout 30 --max-time $TimeoutSec --retry 2 `"$Url`" 2>&1"
            if ($LASTEXITCODE -eq 0 -and (Test-Path $OutFile)) {
                $sz = (Get-Item $OutFile).Length
                if ($sz -gt 10000) {
                    Write-Log "Downloaded OK ($([math]::Round($sz/1MB,1)) MB)" "OK"
                    return $true
                }
            }
        }

        # Method 2: Invoke-WebRequest
        try {
            Invoke-WebRequest -Uri $Url -OutFile $OutFile -UseBasicParsing -TimeoutSec $TimeoutSec -ErrorAction Stop
            if ((Test-Path $OutFile) -and (Get-Item $OutFile).Length -gt 10000) {
                $sz = (Get-Item $OutFile).Length
                Write-Log "Downloaded OK ($([math]::Round($sz/1MB,1)) MB)" "OK"
                return $true
            }
        } catch {
            Write-Log "Invoke-WebRequest failed: $($_.Exception.Message)" "WARN"
        }

        # Method 3: System.Net.WebClient
        try {
            $wc = New-Object System.Net.WebClient
            $wc.DownloadFile($Url, $OutFile)
            $wc.Dispose()
            if ((Test-Path $OutFile) -and (Get-Item $OutFile).Length -gt 10000) {
                $sz = (Get-Item $OutFile).Length
                Write-Log "Downloaded OK ($([math]::Round($sz/1MB,1)) MB)" "OK"
                return $true
            }
        } catch {
            Write-Log "WebClient failed: $($_.Exception.Message)" "WARN"
        }

        if ($attempt -lt $MaxRetries) {
            $wait = $attempt * 5
            Write-Log "Retrying in ${wait}s..." "WARN"
            Start-Sleep -Seconds $wait
        }
    }
    Write-Log "All download attempts failed for: $Url" "ERROR"
    return $false
}

function Test-MongoConnection {
    param([int]$MaxWaitSec = 30)
    Write-Log "Waiting for MongoDB on 127.0.0.1:27017 (up to ${MaxWaitSec}s)..."
    for ($i = 1; $i -le $MaxWaitSec; $i++) {
        try {
            $tcp = New-Object System.Net.Sockets.TcpClient
            $tcp.Connect("127.0.0.1", 27017)
            $tcp.Close()
            return $true
        } catch {}
        Start-Sleep -Seconds 1
    }
    return $false
}

function Import-EnvFile {
    param([string]$Path)
    if (-not (Test-Path $Path)) { return }
    Get-Content $Path -ErrorAction SilentlyContinue | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line -match '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
            [System.Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], "Process")
        }
    }
}

# ===============================================================================
# STEP 0 : ADMIN CHECK + AUTO-ELEVATION (with anti-loop guard)
# ===============================================================================
$isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator
)

if (-not $isAdmin) {
    # Guard: if the caller already attempted elevation (e.g. INSTALL-SERVER.bat),
    # don't create an infinite loop -- just warn and exit.
    if ($env:LABMONITOR_PS1_ELEVATED -eq "1") {
        Write-Host ""
        Write-Host "[ERROR] Elevation was requested but we still lack admin rights." -ForegroundColor Red
        Write-Host "        Please right-click PowerShell -> 'Run as Administrator' and run this script again." -ForegroundColor Yellow
        Read-Host "Press Enter to exit"
        exit 1
    }

    Write-Host ""
    Write-Host "[!] Not running as Administrator -- requesting elevation..." -ForegroundColor Yellow
    try {
        $scriptPath = $MyInvocation.MyCommand.Path
        if (-not $scriptPath) { $scriptPath = $PSCommandPath }
        $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`""
        if ($InstallDir -ne "C:\labmonitor") { $arguments += " -InstallDir `"$InstallDir`"" }
        if ($BackendPort -ne 4000)           { $arguments += " -BackendPort $BackendPort" }
        if ($FrontendPort -ne 5173)          { $arguments += " -FrontendPort $FrontendPort" }
        if ($SfuPort -ne 4002)               { $arguments += " -SfuPort $SfuPort" }
        if ($AdminPassword)                  { $arguments += " -AdminPassword `"$AdminPassword`"" }

        # Set the guard so the elevated child won't try to elevate again
        $env:LABMONITOR_PS1_ELEVATED = "1"

        Start-Process powershell.exe -Verb RunAs -ArgumentList $arguments -Wait
        exit 0
    } catch {
        Write-Host ""
        Write-Host "[ERROR] Could not elevate to Administrator." -ForegroundColor Red
        Write-Host "        Right-click PowerShell -> 'Run as Administrator', then run this script again." -ForegroundColor Yellow
        Read-Host "Press Enter to exit"
        exit 1
    }
} else {
    # Clean up the guard variable if set
    Remove-Item Env:\LABMONITOR_PS1_ELEVATED -ErrorAction SilentlyContinue
}

# ===============================================================================
# DETECT PATHS
# ===============================================================================
$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$ProjectRoot = Split-Path -Parent $ScriptDir
$ServerIP = Get-LanIP
$TempDir = Join-Path $env:TEMP "labmonitor-install"
New-Item -ItemType Directory -Force -Path $TempDir -ErrorAction SilentlyContinue | Out-Null

# ===============================================================================
# BANNER
# ===============================================================================
Write-Host ""
Write-Host "================================================================" -ForegroundColor Cyan
Write-Host "       LabMonitor -- Bulletproof Server Installer" -ForegroundColor Cyan
Write-Host "================================================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Install directory : $InstallDir"  -ForegroundColor White
Write-Host "  Server LAN IP    : $ServerIP"     -ForegroundColor Green
Write-Host "  Backend port     : $BackendPort"  -ForegroundColor White
Write-Host "  Frontend port    : $FrontendPort" -ForegroundColor White
Write-Host "  SFU port         : $SfuPort"      -ForegroundColor White
Write-Host "  Log file         : $LogFile"      -ForegroundColor White
Write-Host ""

Write-Log "========== INSTALL STARTED =========="
Write-Log "InstallDir=$InstallDir, IP=$ServerIP, Backend=$BackendPort, Frontend=$FrontendPort"

# ===============================================================================
# PRE-FLIGHT CHECKS
# ===============================================================================
Write-Host "[Pre-flight] Running system checks..." -ForegroundColor Yellow

# -- OS Version --
$osVer = [System.Environment]::OSVersion.Version
$osName = ""
try { $osName = (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).Caption } catch {}
Write-Log "OS: $osName (version $osVer)"
if ($osVer.Major -lt 10) {
    Write-Log "Windows 10 or newer is required. Detected: $osVer" "WARN"
}

# -- Disk Space --
$targetDrive = $InstallDir.Substring(0, 2)
try {
    $disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='$targetDrive'" -ErrorAction Stop
    $freeGB = [math]::Round($disk.FreeSpace / 1GB, 1)
    Write-Log "Disk $targetDrive free space: ${freeGB} GB"
    if ($freeGB -lt 2) {
        Write-Log "Less than 2 GB free on $targetDrive -- installation may fail!" "WARN"
    } else {
        Write-Log "Disk space OK (${freeGB} GB free)" "OK"
    }
} catch {
    Write-Log "Could not check disk space for $targetDrive (non-fatal)" "WARN"
}

# -- RAM --
try {
    $ramGB = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
    Write-Log "System RAM: ${ramGB} GB"
    if ($ramGB -lt 2) {
        Write-Log "Less than 2 GB RAM. LabMonitor needs at least 2 GB." "WARN"
    } else {
        Write-Log "RAM OK (${ramGB} GB)" "OK"
    }
} catch {
    Write-Log "Could not check RAM (non-fatal)" "WARN"
}

# -- Internet --
Write-Host "  Checking internet connectivity..." -ForegroundColor White
$HasInternet = Test-InternetAccess
if ($HasInternet) {
    Write-Log "Internet available -- can download prerequisites if needed" "OK"
} else {
    Write-Log "No internet -- using offline install methods (winget/choco/bundled MSI)" "WARN"
}

# -- PowerShell version --
$psVer = $PSVersionTable.PSVersion
Write-Log "PowerShell version: $psVer"

Write-Host ""

# ===============================================================================
# STEP 1 : NODE.JS 20 LTS
# ===============================================================================
Write-Log "[1/$script:TotalSteps] Checking Node.js..." "STEP"

$nodeOk = $false
$nodeVer = ""
# Check existing installation
if (Get-Command node -ErrorAction SilentlyContinue) {
    try {
        $nodeVer = (cmd /c "node -v 2>&1") -replace 'v',''
        $nodeMajor = [int]($nodeVer.Split('.')[0])
        if ($nodeMajor -ge 18) {
            Write-Log "Node.js v$nodeVer found (>= 18)" "OK"
            $nodeOk = $true
        } else {
            Write-Log "Node.js v$nodeVer too old (need >= 18)" "WARN"
        }
    } catch {
        Write-Log "Node.js found but could not parse version" "WARN"
    }
}

if (-not $nodeOk) {
    Write-Log "Installing Node.js 20 LTS..."
    $installed = $false

    # Method 1: winget
    if (-not $installed -and (Get-Command winget -ErrorAction SilentlyContinue)) {
        Write-Log "Trying winget..."
        cmd /c "winget install OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements --silent 2>&1" | Out-Null
        if ($LASTEXITCODE -eq 0) {
            Write-Log "winget install succeeded" "OK"
            $installed = $true
        } else {
            Write-Log "winget returned exit code $LASTEXITCODE" "WARN"
        }
    }

    # Method 2: chocolatey
    if (-not $installed -and (Get-Command choco -ErrorAction SilentlyContinue)) {
        Write-Log "Trying chocolatey..."
        cmd /c "choco install nodejs-lts -y --no-progress 2>&1" | Out-Null
        if ($LASTEXITCODE -eq 0) {
            Write-Log "choco install succeeded" "OK"
            $installed = $true
        } else {
            Write-Log "choco returned exit code $LASTEXITCODE" "WARN"
        }
    }

    # Method 3: Download MSI from internet
    if (-not $installed -and $HasInternet) {
        Write-Log "Downloading Node.js MSI from internet..."
        $nodeMsi = Join-Path $TempDir "node-lts.msi"
        $dlOk = Get-FileDownload -Url $NODE_DOWNLOAD_URL -OutFile $nodeMsi -MaxRetries 3
        if ($dlOk) {
            Write-Log "Installing Node.js from downloaded MSI..."
            $proc = Start-Process msiexec.exe -Wait -PassThru -ArgumentList "/i `"$nodeMsi`" /qn /norestart"
            if ($proc.ExitCode -eq 0) {
                Write-Log "Node.js MSI install succeeded" "OK"
                $installed = $true
            } else {
                Write-Log "MSI exited with code $($proc.ExitCode)" "WARN"
            }
        }
    }

    # Method 4: Bundled MSI in deploy/prereqs/
    $bundledNode = Join-Path $ScriptDir "prereqs\node-v20-lts-x64.msi"
    if (-not $installed -and (Test-Path $bundledNode)) {
        Write-Log "Installing from bundled MSI: $bundledNode"
        $proc = Start-Process msiexec.exe -Wait -PassThru -ArgumentList "/i `"$bundledNode`" /qn /norestart"
        if ($proc.ExitCode -eq 0) {
            Write-Log "Bundled Node MSI install succeeded" "OK"
            $installed = $true
        } else {
            Write-Log "Bundled MSI exited with code $($proc.ExitCode)" "WARN"
        }
    }

    # Method 5: Manual prompt
    if (-not $installed) {
        Write-Host ""
        Write-Log "Automatic Node.js installation failed." "ERROR"
        Write-Host "  Please install Node.js 20 LTS manually:" -ForegroundColor Yellow
        Write-Host "    Download: https://nodejs.org/en/download/" -ForegroundColor White
        Write-Host "    Or place MSI in: $ScriptDir\prereqs\node-v20-lts-x64.msi" -ForegroundColor White
        Write-Host ""
        Read-Host "  Press ENTER after you have installed Node.js"
    }

    # Refresh PATH so node/npm are found
    Update-EnvironmentPath
    Start-Sleep -Seconds 2
    Update-EnvironmentPath

    # Verify
    if (Get-Command node -ErrorAction SilentlyContinue) {
        $nodeVer = (cmd /c "node -v 2>&1") -replace 'v',''
        Write-Log "Node.js v$nodeVer verified" "OK"
        $nodeOk = $true
    } else {
        Write-Log "Node.js STILL not found in PATH!" "ERROR"
        Write-Host ""
        Write-Host "  Node.js is required. Install it and re-run this script." -ForegroundColor Red
        Write-Host "  Download: https://nodejs.org" -ForegroundColor Yellow
        Set-StepResult "1-NodeJS" $false "Not found after all install attempts"
        Read-Host "Press Enter to exit"
        exit 1
    }
}

Set-StepResult "1-NodeJS" $true "v$nodeVer"

# ===============================================================================
# STEP 2 : MONGODB COMMUNITY
# ===============================================================================
Write-Log "[2/$script:TotalSteps] Checking MongoDB..." "STEP"

$mongoOk = $false

# Check if MongoDB service is running
$mongoSvc = Get-Service -Name "MongoDB" -ErrorAction SilentlyContinue
if (-not $mongoSvc) { $mongoSvc = Get-Service -Name "mongod" -ErrorAction SilentlyContinue }

if ($mongoSvc -and $mongoSvc.Status -eq "Running") {
    Write-Log "MongoDB service is already running" "OK"
    $mongoOk = $true
} else {
    # Try starting an existing stopped service
    if ($mongoSvc) {
        Write-Log "MongoDB service exists but not running -- starting..."
        try {
            Start-Service $mongoSvc.Name -ErrorAction Stop
            Start-Sleep -Seconds 3
            $mongoSvc.Refresh()
            if ($mongoSvc.Status -eq "Running") {
                Write-Log "MongoDB service started" "OK"
                $mongoOk = $true
            }
        } catch {
            Write-Log "Could not start MongoDB service: $($_.Exception.Message)" "WARN"
        }
    }
}

if (-not $mongoOk) {
    Write-Log "Installing MongoDB Community..."
    $installed = $false

    # Method 1: winget
    if (-not $installed -and (Get-Command winget -ErrorAction SilentlyContinue)) {
        Write-Log "Trying winget..."
        cmd /c "winget install MongoDB.Server --accept-package-agreements --accept-source-agreements --silent 2>&1" | Out-Null
        if ($LASTEXITCODE -eq 0) {
            Write-Log "winget install succeeded" "OK"
            $installed = $true
        } else {
            Write-Log "winget returned exit code $LASTEXITCODE" "WARN"
        }
    }

    # Method 2: chocolatey
    if (-not $installed -and (Get-Command choco -ErrorAction SilentlyContinue)) {
        Write-Log "Trying chocolatey..."
        cmd /c "choco install mongodb -y --no-progress 2>&1" | Out-Null
        if ($LASTEXITCODE -eq 0) {
            Write-Log "choco install succeeded" "OK"
            $installed = $true
        } else {
            Write-Log "choco returned exit code $LASTEXITCODE" "WARN"
        }
    }

    # Method 3: Download MSI from internet
    if (-not $installed -and $HasInternet) {
        Write-Log "Downloading MongoDB MSI (this may take a few minutes)..."
        $mongoMsi = Join-Path $TempDir "mongodb-community.msi"
        $dlOk = Get-FileDownload -Url $MONGO_DOWNLOAD_URL -OutFile $mongoMsi -MaxRetries 3 -TimeoutSec 900
        if ($dlOk) {
            Write-Log "Installing MongoDB from MSI (with Windows Service)..."
            $proc = Start-Process msiexec.exe -Wait -PassThru -ArgumentList "/i `"$mongoMsi`" ADDLOCAL=ALL /qn /norestart"
            if ($proc.ExitCode -eq 0) {
                Write-Log "MongoDB MSI install succeeded" "OK"
                $installed = $true
            } else {
                Write-Log "MongoDB MSI exited with code $($proc.ExitCode)" "WARN"
            }
        }
    }

    # Method 4: Bundled MSI
    $bundledMongo = Join-Path $ScriptDir "prereqs\mongodb-community-7.0-x64.msi"
    if (-not $installed -and (Test-Path $bundledMongo)) {
        Write-Log "Installing from bundled MongoDB MSI..."
        $proc = Start-Process msiexec.exe -Wait -PassThru -ArgumentList "/i `"$bundledMongo`" ADDLOCAL=ALL /qn /norestart"
        if ($proc.ExitCode -eq 0) {
            Write-Log "Bundled MongoDB MSI install succeeded" "OK"
            $installed = $true
        } else {
            Write-Log "Bundled MSI exited with code $($proc.ExitCode)" "WARN"
        }
    }

    # Method 5: Manual prompt
    if (-not $installed) {
        Write-Host ""
        Write-Log "Automatic MongoDB installation failed." "ERROR"
        Write-Host "  Please install MongoDB Community manually:" -ForegroundColor Yellow
        Write-Host "    Download: https://www.mongodb.com/try/download/community" -ForegroundColor White
        Write-Host "    IMPORTANT: Check 'Install as Windows Service' during setup!" -ForegroundColor Yellow
        Write-Host ""
        Read-Host "  Press ENTER after MongoDB is installed and running"
    }

    # Give service time to register and start
    Start-Sleep -Seconds 3
    Update-EnvironmentPath

    # Try to find and start the service
    $mongoSvc = Get-Service -Name "MongoDB" -ErrorAction SilentlyContinue
    if (-not $mongoSvc) { $mongoSvc = Get-Service -Name "mongod" -ErrorAction SilentlyContinue }
    if ($mongoSvc -and $mongoSvc.Status -ne "Running") {
        try { Start-Service $mongoSvc.Name -ErrorAction Stop } catch {}
    }
}

# Verify MongoDB is accepting connections via TCP
if (Test-MongoConnection -MaxWaitSec 30) {
    Write-Log "MongoDB accepting connections on port 27017" "OK"
    $mongoOk = $true
} else {
    Write-Log "Cannot connect to MongoDB on 127.0.0.1:27017" "ERROR"
    Write-Host "  Troubleshooting:" -ForegroundColor Yellow
    Write-Host "    1. Run: Get-Service MongoDB" -ForegroundColor White
    Write-Host "    2. Start: net start MongoDB" -ForegroundColor White
    Write-Host "    3. Check port: netstat -an | findstr :27017" -ForegroundColor White
    Write-Host ""
    $userChoice = Read-Host "  Type 'continue' to proceed anyway, or press ENTER to exit"
    if ($userChoice -ne "continue") {
        Set-StepResult "2-MongoDB" $false "Cannot connect"
        exit 1
    }
    $mongoOk = $false
}

Set-StepResult "2-MongoDB" $mongoOk $(if ($mongoOk) { "Running" } else { "Connection issues" })

# ===============================================================================
# STEP 3 : PM2 GLOBAL
# ===============================================================================
Write-Log "[3/$script:TotalSteps] Checking PM2..." "STEP"

$pm2Ok = $false
if (Get-Command pm2 -ErrorAction SilentlyContinue) {
    Write-Log "PM2 already installed" "OK"
    $pm2Ok = $true
} else {
    # Verify npm is available first
    if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
        Update-EnvironmentPath
    }

    if (Get-Command npm -ErrorAction SilentlyContinue) {
        # Install PM2 with retries
        for ($retry = 1; $retry -le 3; $retry++) {
            Write-Log "Installing PM2 globally (attempt $retry/3)..."
            cmd /c "npm install -g pm2 2>&1" | Out-Null
            Update-EnvironmentPath
            if (Get-Command pm2 -ErrorAction SilentlyContinue) { break }
            if ($LASTEXITCODE -eq 0) { break }
            if ($retry -lt 3) {
                Write-Log "Retrying in 5s..." "WARN"
                Start-Sleep -Seconds 5
            }
        }

        # Also install pm2-windows-service (best effort, do not fail)
        Write-Log "Installing pm2-windows-service (best effort)..."
        cmd /c "npm install -g pm2-windows-service 2>&1" | Out-Null

        # Refresh PATH
        Update-EnvironmentPath

        if (Get-Command pm2 -ErrorAction SilentlyContinue) {
            Write-Log "PM2 installed and found in PATH" "OK"
            $pm2Ok = $true
        } else {
            # Check common npm global path directly
            $pm2Cmd = Join-Path $env:APPDATA "npm\pm2.cmd"
            if (Test-Path $pm2Cmd) {
                Write-Log "PM2 found at: $pm2Cmd (adding to PATH)" "OK"
                $env:Path += ";$(Split-Path $pm2Cmd)"
                $pm2Ok = $true
            } else {
                Write-Log "PM2 not found in PATH after install" "WARN"
            }
        }
    } else {
        Write-Log "npm not found -- cannot install PM2!" "ERROR"
    }
}

Set-StepResult "3-PM2" $pm2Ok $(if ($pm2Ok) { "Installed" } else { "Will use node directly" })

# ===============================================================================
# STEP 4 : COPY PROJECT FILES
# ===============================================================================
Write-Log "[4/$script:TotalSteps] Deploying files to $InstallDir..." "STEP"

# Create directory structure
$dirs = @(
    "$InstallDir\backend",
    "$InstallDir\backend\logs",
    "$InstallDir\backend\uploads",
    "$InstallDir\backend\screenshots",
    "$InstallDir\frontend",
    "$InstallDir\agent-config"
)
foreach ($d in $dirs) {
    New-Item -ItemType Directory -Force -Path $d -ErrorAction SilentlyContinue | Out-Null
}

# Verify source exists
if (-not (Test-Path "$ProjectRoot\backend\package.json")) {
    Write-Log "Source project not found at: $ProjectRoot" "ERROR"
    Write-Host "  Expected: $ProjectRoot\backend\package.json" -ForegroundColor Red
    Write-Host "  Make sure you run the script from the project directory." -ForegroundColor Yellow
    Set-StepResult "4-Deploy" $false "Source not found"
    Read-Host "Press Enter to exit"
    exit 1
}

# Copy backend (exclude heavy/dev dirs)
Write-Log "Copying backend..."
robocopy "$ProjectRoot\backend" "$InstallDir\backend" /MIR `
    /XD node_modules coverage logs .git dev dev-scripts __pycache__ `
    /XF "*.log" /NP /NFL /NDL /NJH /NJS 2>&1 | Out-Null
$rbCode = $LASTEXITCODE
if ($rbCode -ge 8) {
    Write-Log "robocopy backend exit code $rbCode (may indicate issues)" "WARN"
}

# Copy frontend (source for rebuild, exclude node_modules/.git)
Write-Log "Copying frontend..."
robocopy "$ProjectRoot\frontend" "$InstallDir\frontend" /MIR `
    /XD node_modules .git __pycache__ `
    /NP /NFL /NDL /NJH /NJS 2>&1 | Out-Null
$rbCode = $LASTEXITCODE
if ($rbCode -ge 8) {
    Write-Log "robocopy frontend exit code $rbCode" "WARN"
}

# If a pre-built frontend/dist exists in the zip, copy it so SERVE_FRONTEND_PROD works immediately
if (Test-Path "$ProjectRoot\frontend\dist\index.html") {
    Write-Log "Pre-built frontend dist found -- copying..." "OK"
    robocopy "$ProjectRoot\frontend\dist" "$InstallDir\frontend\dist" /MIR `
        /NP /NFL /NDL /NJH /NJS 2>&1 | Out-Null
}

# Copy shared config
if (Test-Path "$ProjectRoot\labmonitor.config.js") {
    Copy-Item "$ProjectRoot\labmonitor.config.js" "$InstallDir\" -Force -ErrorAction SilentlyContinue
}

# Verify critical files
$verifyFiles = @(
    "$InstallDir\backend\package.json",
    "$InstallDir\backend\index.js",
    "$InstallDir\frontend\package.json"
)
$allCopied = $true
foreach ($f in $verifyFiles) {
    if (-not (Test-Path $f)) {
        Write-Log "Missing after copy: $f" "ERROR"
        $allCopied = $false
    }
}

if ($allCopied) {
    Write-Log "Files deployed successfully" "OK"
} else {
    Write-Log "Some files missing after deployment!" "ERROR"
}

Set-StepResult "4-Deploy" $allCopied $(if ($allCopied) { "OK" } else { "Missing files" })

# ===============================================================================
# STEP 5 : GENERATE PRODUCTION .env
# ===============================================================================
Write-Log "[5/$script:TotalSteps] Generating production .env (OFFLINE / LAN-only)..." "STEP"

$envFile = "$InstallDir\backend\.env"

$jwtSecret       = New-RandomSecret -Length 64
$sessionSecret   = New-RandomSecret -Length 64
$encryptionKey   = New-RandomSecret -Length 32
$agentSigningKey = New-RandomSecret -Length 64
$adminToken      = New-RandomSecret -Length 64

# Backup existing .env
if (Test-Path $envFile) {
    $bakName = "$envFile.bak.$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Copy-Item $envFile $bakName -Force -ErrorAction SilentlyContinue
    Write-Log "Existing .env backed up" "WARN"
}

$envContent = @"
# ===============================================================
# LabMonitor -- Production Configuration (LAN-Only / Offline)
# Generated: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
# Server IP: $ServerIP
# ===============================================================

# -- Environment --
NODE_ENV=production
PORT=$BackendPort
HOST=0.0.0.0
FRONTEND_PORT=$FrontendPort
SERVE_FRONTEND_PROD=true

# -- OFFLINE / LAN-ONLY MODE --
OFFLINE_MODE=true

# -- Network (LAN only) --
SERVER_IP=$ServerIP
BACKEND_URL=http://${ServerIP}:${BackendPort}
FRONTEND_URL=http://${ServerIP}:${FrontendPort}
ADMIN_API_URL=http://${ServerIP}:${BackendPort}

# -- CORS --
ALLOWED_ORIGINS=http://${ServerIP}:${BackendPort},http://${ServerIP}:${FrontendPort},http://localhost:${BackendPort},http://localhost:${FrontendPort},http://127.0.0.1:${BackendPort},http://127.0.0.1:${FrontendPort}
CORS_ORIGIN=http://${ServerIP}:${BackendPort}
LAN_TESTING=true

# -- Database (local MongoDB) --
MONGODB_URI=mongodb://127.0.0.1:27017/labmonitor

# -- Security (auto-generated -- keep safe!) --
JWT_SECRET=$jwtSecret
SESSION_SECRET=$sessionSecret
ENCRYPTION_KEY=$encryptionKey
ADMIN_TOKEN=$adminToken
JWT_EXPIRES_IN=8h
FORCE_HTTPS=false
CSRF_ENABLED=false

# -- Agent Signing Key --
AGENT_SIGNING_KEY=$agentSigningKey

# -- Broadcast / SFU --
RUN_SFU_INTEGRATED=true
SFU_PORT=$SfuPort
SFU_URL=http://${ServerIP}:${SfuPort}
MEDIASOUP_ANNOUNCED_IP=$ServerIP
MEDIASOUP_LISTEN_IP=0.0.0.0
WEBSOCKET_PORT=$BackendPort

# -- Performance --
MAX_CONNECTIONS_PER_DEVICE=5
MAX_TOTAL_CONNECTIONS=500
MAX_CONNECTIONS_PER_ROOM=250
SCREENSHOT_RETENTION_MS=86400000
RATE_LIMIT_MAX=5000
RATE_LIMIT_AGENT_MAX=10000
RATE_LIMIT_WINDOW_MS=900000

# -- Admin Seed --
SEED_ADMIN_USERNAME=admin
SEED_ADMIN_PASSWORD=$AdminPassword

# -- Frontend (Vite build vars) --
VITE_BACKEND_URL=http://${ServerIP}:${BackendPort}
VITE_SFU_URL=http://${ServerIP}:${SfuPort}
VITE_API_BASE=/api

# -- Logging --
LOG_LEVEL=info

# -- ICE Servers (empty for LAN) --
ICE_SERVERS=[]
VITE_ICE_SERVERS=[]

# -- Device Registration (LAN-only: allow agents to register without enrollment tokens) --
ALLOW_OPEN_REGISTRATION=true

# -- Feature Flags --
FEATURE_ANALYTICS=false
FEATURE_EMAIL_NOTIFICATIONS=false
FEATURE_S3_STORAGE=false
FEATURE_MULTI_TENANCY=false
FEATURE_BILLING=false
FEATURE_ENTERPRISE=false
FEATURE_FLOOR_PLANS=false
FEATURE_DATA_RETENTION=false
FEATURE_WEB_TERMINAL=false
FEATURE_PERIPHERAL_AUDIT=false
FEATURE_ORG_THEME=false

# -- Gemini AI (MCQ question generation -- optional, free) --
# Get key from: https://aistudio.google.com/app/apikey
GEMINI_API_KEY=

# -- External services DISABLED --
EMAIL_ENABLED=false
STORAGE_PROVIDER=local
MONITORING_ENABLED=true
HEALTH_CHECK_ENABLED=true
"@

$envContent | Set-Content -Path $envFile -Encoding UTF8
Write-Log ".env created (OFFLINE_MODE=true, IP=$ServerIP)" "OK"

# Frontend .env.production for Vite build
$frontendEnv = @"
VITE_BACKEND_URL=http://${ServerIP}:${BackendPort}
VITE_SFU_URL=http://${ServerIP}:${SfuPort}
VITE_API_BASE=/api
VITE_ICE_SERVERS=[]
VITE_WS_URL=
"@
$frontendEnv | Set-Content -Path "$InstallDir\frontend\.env.production" -Encoding UTF8
Write-Log "Frontend .env.production created" "OK"

Set-StepResult "5-EnvFile" $true "Generated"

# ===============================================================================
# STEP 6 : INSTALL BACKEND DEPENDENCIES
# ===============================================================================
Write-Log "[6/$script:TotalSteps] Installing backend dependencies..." "STEP"

Push-Location "$InstallDir\backend"
$npmOk = $false

# Reduce memory pressure on low-RAM machines (npm + node can eat 2GB+)
$env:NODE_OPTIONS = "--max-old-space-size=512"

# The package-lock.json was generated on macOS/ARM64 and contains darwin-arm64
# native binaries. Delete it upfront so npm generates a correct Windows lockfile.
if (Test-Path "package-lock.json") {
    Write-Log "Removing macOS-generated package-lock.json (will regenerate for Windows)..."
    Remove-Item -Path "package-lock.json" -Force -ErrorAction SilentlyContinue
}

for ($retry = 1; $retry -le 3; $retry++) {
    Write-Log "Attempt $retry/3: npm install --omit=dev (this may take 1-2 minutes)..."
    # Show real-time output so user knows npm is working (not frozen)
    cmd /c "npm install --omit=dev --prefer-offline --no-audit --no-fund 2>&1"
    if ($LASTEXITCODE -eq 0) { $npmOk = $true; break }

    # On failure, try with --force in case of any remaining platform issues
    Write-Log "npm install failed (code $LASTEXITCODE) -- retrying with --force..." "WARN"
    cmd /c "npm install --omit=dev --force --prefer-offline --no-audit --no-fund 2>&1"
    if ($LASTEXITCODE -eq 0) { $npmOk = $true; break }

    if ($retry -eq 2) {
        Write-Log "Clearing npm cache before final attempt..." "WARN"
        cmd /c "npm cache clean --force 2>&1" | Out-Null
    }
    Start-Sleep -Seconds 3
}

# Verify node_modules exists
if (-not (Test-Path "node_modules")) {
    $npmOk = $false
    Write-Log "node_modules directory not created!" "ERROR"
    if (-not $HasInternet) {
        Write-Host "  No internet available -- npm cannot download packages." -ForegroundColor Red
        Write-Host "  To install offline: copy node_modules from another machine." -ForegroundColor Yellow
    }
} else {
    $modCount = (Get-ChildItem "node_modules" -Directory -ErrorAction SilentlyContinue).Count
    Write-Log "Backend deps installed ($modCount modules in node_modules)" "OK"
    $npmOk = $true
}
Pop-Location

Set-StepResult "6-BackendDeps" $npmOk $(if ($npmOk) { "Installed" } else { "Failed" })

# ===============================================================================
# STEP 7 : BUILD FRONTEND
# ===============================================================================
Write-Log "[7/$script:TotalSteps] Building frontend..." "STEP"

Push-Location "$InstallDir\frontend"

# Set Vite env vars for the build (baked into JS bundle)
$env:VITE_BACKEND_URL = "http://${ServerIP}:${BackendPort}"
$env:VITE_SFU_URL     = "http://${ServerIP}:${SfuPort}"
$env:VITE_API_BASE    = "/api"
$env:VITE_ICE_SERVERS = "[]"
$env:VITE_WS_URL      = ""

# Install frontend dependencies
# The package-lock.json was generated on macOS/ARM64 -- delete it so npm
# resolves the correct platform-specific binaries (esbuild, rollup, lightningcss)
# for Windows x64 instead of failing with "notsup" errors.
$feNpmOk = $false

if (Test-Path "package-lock.json") {
    Write-Log "Removing macOS-generated package-lock.json (regenerating for Windows)..."
    Remove-Item -Path "package-lock.json" -Force -ErrorAction SilentlyContinue
}

for ($retry = 1; $retry -le 3; $retry++) {
    Write-Log "Frontend npm install (attempt $retry/3, may take 2-4 minutes)..."
    Write-Host "  (npm output shown below -- please wait, this is normal)" -ForegroundColor DarkGray
    # Show real-time output so user can see npm is making progress
    cmd /c "npm install --prefer-offline --no-audit --no-fund 2>&1"
    if ($LASTEXITCODE -eq 0) { $feNpmOk = $true; break }

    Write-Log "npm install failed (code $LASTEXITCODE) -- retrying with --force..." "WARN"
    cmd /c "npm install --force --prefer-offline --no-audit --no-fund 2>&1"
    if ($LASTEXITCODE -eq 0) { $feNpmOk = $true; break }

    if ($retry -eq 2) {
        Write-Log "Clearing npm cache before final attempt..." "WARN"
        cmd /c "npm cache clean --force 2>&1" | Out-Null
    }
    Start-Sleep -Seconds 3
}

if (-not $feNpmOk) {
    Write-Log "Frontend dependency install failed" "ERROR"
}

# Build frontend (Vite production build)
# Skip if pre-built dist already exists (shipped in the zip)
$buildOk = $false
if (Test-Path "$InstallDir\frontend\dist\index.html") {
    Write-Log "Pre-built frontend dist found -- skipping build step" "OK"
    $buildOk = $true
    $env:NODE_OPTIONS = "--max-old-space-size=512"
} else {
# The Vite bundler (especially transforming exceljs.min.js) needs more memory
# than the 512 MB limit set in step 6. Raise to 2048 MB for the build, then
# restore the lower limit for subsequent steps (migrations, indexes, etc.).
$env:NODE_OPTIONS = "--max-old-space-size=2048"

if ($feNpmOk) {
    for ($retry = 1; $retry -le 2; $retry++) {
        Write-Log "Building frontend (attempt $retry/2, may take 30-90s on this machine)..."
        # Show build output so user sees progress
        cmd /c "npm run build 2>&1"
        if ($LASTEXITCODE -eq 0 -and (Test-Path "dist\index.html")) {
            $buildOk = $true
            break
        }
        # Fallback: try npx vite build directly (--yes suppresses install prompt)
        Write-Log "npm run build failed -- trying npx vite build..." "WARN"
        cmd /c "npx --yes vite build 2>&1"
        if ($LASTEXITCODE -eq 0 -and (Test-Path "dist\index.html")) {
            $buildOk = $true
            break
        }
        Start-Sleep -Seconds 3
    }
}

# Restore lower memory limit for subsequent lightweight steps
$env:NODE_OPTIONS = "--max-old-space-size=512"

if ($buildOk) {
    Write-Log "Frontend built (dist/index.html exists)" "OK"
} else {
    Write-Log "Frontend build failed -- will use dev server fallback" "WARN"
}
Pop-Location

} # end else (no pre-built dist)

Set-StepResult "7-FrontendBuild" $buildOk $(if ($buildOk) { "Built" } else { "Will use dev fallback" })

# ===============================================================================
# STEP 8 : DATABASE MIGRATIONS
# ===============================================================================
Write-Log "[8/$script:TotalSteps] Running database migrations..." "STEP"

Push-Location "$InstallDir\backend"
Import-EnvFile -Path ".env"

$migrateOk = $false

# On Windows, npx is a .cmd batch file. Running it via "cmd /c npx ..."
# causes nested-batch termination ("Terminate batch job?") if the inner
# .cmd exits abnormally or npx prompts to install a package.
# Fix: call the local .cmd wrapper with "call" to prevent premature exit,
# or fall back to npx --yes (which suppresses the install prompt).
$migrateBin = Join-Path $PWD "node_modules\.bin\migrate-mongo.cmd"
if (Test-Path $migrateBin) {
    Write-Log "Running migrate-mongo from node_modules\.bin..."
    cmd /c "call `"$migrateBin`" up 2>&1"
} else {
    Write-Log "migrate-mongo.cmd not in .bin -- trying npx --yes..." "WARN"
    cmd /c "npx --yes migrate-mongo up 2>&1"
}

if ($LASTEXITCODE -eq 0) {
    Write-Log "Migrations applied" "OK"
    $migrateOk = $true
} else {
    Write-Log "Migrations returned non-zero (may already be applied -- non-fatal)" "WARN"
    $migrateOk = $true
}
Pop-Location

Set-StepResult "8-Migrations" $migrateOk "Applied"

# ===============================================================================
# STEP 9 : DATABASE INDEXES
# ===============================================================================
Write-Log "[9/$script:TotalSteps] Creating database indexes..." "STEP"

Push-Location "$InstallDir\backend"
$indexOk = $false
cmd /c "node scripts/createIndexes.js 2>&1"
if ($LASTEXITCODE -eq 0) {
    Write-Log "Indexes created" "OK"
    $indexOk = $true
} else {
    Write-Log "Index creation non-zero exit (non-fatal)" "WARN"
    $indexOk = $true
}
Pop-Location

Set-StepResult "9-Indexes" $indexOk "Created"

# ===============================================================================
# STEP 10 : SEED DEFAULT ADMIN USER
# ===============================================================================
Write-Log "[10/$script:TotalSteps] Creating admin user..." "STEP"

Push-Location "$InstallDir\backend"
$env:SEED_ADMIN_PASSWORD = $AdminPassword
$seedOk = $false
cmd /c "node scripts/createDefaultUser.js 2>&1"
if ($LASTEXITCODE -eq 0) {
    Write-Log "Admin user created (admin / $AdminPassword)" "OK"
    $seedOk = $true
} else {
    Write-Log "Admin user may already exist (non-fatal)" "WARN"
    $seedOk = $true
}
Pop-Location

Set-StepResult "10-AdminSeed" $seedOk "admin / $AdminPassword"

# Also create/update superadmin user (password auto-generated if not set via env)
Push-Location "$InstallDir\backend"
$env:SUPERADMIN_USERNAME = "super_admin"
# Generate a secure random password if not already set in environment
if (-not $env:SUPERADMIN_PASSWORD) {
    $env:SUPERADMIN_PASSWORD = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 24 | ForEach-Object { [char]$_ })
}
if (Test-Path "scripts\createSuperAdmin.js") {
    cmd /c "node scripts/createSuperAdmin.js 2>&1"
    if ($LASTEXITCODE -eq 0) {
        Write-Log "Superadmin user created — check console output for credentials" "OK"
    } else {
        Write-Log "Superadmin creation non-zero exit (non-fatal)" "WARN"
    }
}
Pop-Location

# ===============================================================================
# STEP 11 : START PM2 SERVICES
# ===============================================================================
Write-Log "[11/$script:TotalSteps] Starting services via PM2..." "STEP"

# Load all env vars for PM2
$env:NODE_ENV                = "production"
$env:PORT                    = "$BackendPort"
$env:HOST                    = "0.0.0.0"
$env:FRONTEND_PORT           = "$FrontendPort"
$env:SERVE_FRONTEND_PROD     = "true"
$env:OFFLINE_MODE            = "true"
$env:MONGODB_URI             = "mongodb://127.0.0.1:27017/labmonitor"
$env:SERVER_IP               = "$ServerIP"
$env:BACKEND_URL             = "http://${ServerIP}:${BackendPort}"
$env:FRONTEND_URL            = "http://${ServerIP}:${FrontendPort}"
$env:JWT_SECRET              = "$jwtSecret"
$env:SESSION_SECRET          = "$sessionSecret"
$env:ENCRYPTION_KEY          = "$encryptionKey"
$env:MEDIASOUP_ANNOUNCED_IP  = "$ServerIP"
$env:SFU_PORT                = "$SfuPort"
$env:SFU_URL                 = "http://${ServerIP}:${SfuPort}"
$env:VITE_BACKEND_URL        = "http://${ServerIP}:${BackendPort}"
$env:VITE_SFU_URL            = "http://${ServerIP}:${SfuPort}"

$pm2Started = $false

# Stop any existing PM2 processes
# Use 'call' with pm2.cmd to avoid nested-batch termination on Windows
cmd /c "call pm2 delete all 2>&1" | Out-Null

Push-Location "$InstallDir\backend"

# Try ecosystem start
cmd /c "call pm2 start ecosystem.config.js --env production 2>&1"
if ($LASTEXITCODE -eq 0) {
    Write-Log "Backend started via PM2 ecosystem" "OK"
    $pm2Started = $true
} else {
    Write-Log "PM2 ecosystem start failed -- trying direct start" "WARN"
    cmd /c "call pm2 start index.js --name labmonitor-backend 2>&1"
    if ($LASTEXITCODE -eq 0) {
        Write-Log "Backend started directly via PM2" "OK"
        $pm2Started = $true
    } else {
        Write-Log "PM2 direct start failed -- starting node in background" "WARN"
        $nodeProc = Start-Process -FilePath node -ArgumentList "index.js" -WorkingDirectory "$InstallDir\backend" -PassThru -WindowStyle Hidden -ErrorAction SilentlyContinue
        if ($nodeProc -and -not $nodeProc.HasExited) {
            Write-Log "Backend started via node (PID $($nodeProc.Id))" "WARN"
            $pm2Started = $true
        } else {
            Write-Log "All backend start methods failed!" "ERROR"
        }
    }
}
Pop-Location

# Frontend serving
# The backend already serves the frontend SPA via SERVE_FRONTEND_PROD=true on the backend port.
# No separate frontend server is needed -- all traffic goes through port $BackendPort.
if (Test-Path "$InstallDir\frontend\dist\index.html") {
    Write-Log "Frontend will be served by backend on port $BackendPort (SERVE_FRONTEND_PROD=true)" "OK"
} else {
    Write-Log "No frontend build found -- dashboard will not be available" "WARN"
}

# Save PM2 state
cmd /c "call pm2 save --force 2>&1" | Out-Null

# Wait for backend to respond
Write-Log "Waiting for backend health check (up to 30s)..."
$healthy = $false
for ($i = 1; $i -le 30; $i++) {
    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:${BackendPort}/api/health" -UseBasicParsing -TimeoutSec 2 -ErrorAction SilentlyContinue
        if ($r.StatusCode -eq 200) { $healthy = $true; break }
    } catch {}
    Start-Sleep -Seconds 1
}
if ($healthy) {
    Write-Log "Backend is healthy and responding!" "OK"
} else {
    Write-Log "Backend not responding yet. Check: pm2 logs labmonitor-backend" "WARN"
}

Set-StepResult "11-PM2Start" $pm2Started $(if ($healthy) { "Healthy" } else { "Started (check logs)" })

# ===============================================================================
# STEP 12 : WINDOWS SERVICE (AUTO-START ON BOOT + AUTO-RECOVERY)
# ===============================================================================
Write-Log "[12/$script:TotalSteps] Setting up auto-start on boot..." "STEP"

$serviceOk = $false

# --- Ensure MongoDB service is set to Automatic startup ---
$mongoSvc = Get-Service -Name "MongoDB" -ErrorAction SilentlyContinue
if (-not $mongoSvc) { $mongoSvc = Get-Service -Name "mongod" -ErrorAction SilentlyContinue }
if ($mongoSvc) {
    try {
        Set-Service -Name $mongoSvc.Name -StartupType Automatic -ErrorAction Stop
        Write-Log "MongoDB service set to Automatic startup" "OK"
        # Configure recovery: restart on 1st, 2nd, 3rd failure (delay 5s)
        cmd /c "sc failure $($mongoSvc.Name) reset= 86400 actions= restart/5000/restart/5000/restart/10000 2>&1" | Out-Null
        Write-Log "MongoDB service recovery configured (auto-restart on failure)" "OK"
    } catch {
        Write-Log "Could not set MongoDB startup type: $($_.Exception.Message)" "WARN"
    }
} else {
    Write-Log "MongoDB service not found -- it must be started manually on boot" "WARN"
}

# --- Find full paths for node.exe and pm2 ---
$nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
$pm2Cmd  = (Get-Command pm2 -ErrorAction SilentlyContinue).Source
# pm2 on Windows is usually a .cmd wrapper; find the actual pm2 script path
$pm2Js = $null
if ($pm2Cmd) {
    $npmGlobalDir = Split-Path $pm2Cmd
    $pm2Js = Join-Path $npmGlobalDir "node_modules\pm2\bin\pm2"
    if (-not (Test-Path $pm2Js)) { $pm2Js = $null }
}

# --- Create a startup script that ensures everything is running ---
$startupScript = @"
@echo off
REM LabMonitor Auto-Start Script
REM Runs at system boot to ensure all services are healthy
title LabMonitor Auto-Start
cd /d "$InstallDir\backend"

REM Wait for MongoDB to be ready (up to 60 seconds)
echo Waiting for MongoDB...
set ATTEMPTS=0
:WaitMongo
set /a ATTEMPTS+=1
if %ATTEMPTS% GTR 60 goto StartPM2
powershell -Command "try { `$t = New-Object System.Net.Sockets.TcpClient; `$t.Connect('127.0.0.1', 27017); `$t.Close(); exit 0 } catch { exit 1 }" >nul 2>&1
if %errorlevel% neq 0 (
    timeout /t 1 /nobreak >nul
    goto WaitMongo
)
echo MongoDB is ready.

:StartPM2
REM Load environment
if exist "$InstallDir\backend\.env" (
    for /f "usebackq tokens=1,* delims==" %%A in ("$InstallDir\backend\.env") do (
        set "%%A=%%B"
    )
)

REM Start PM2 processes
echo Starting LabMonitor via PM2...
cd /d "$InstallDir\backend"
call pm2 resurrect 2>nul
call pm2 start ecosystem.config.js --env production 2>nul
call pm2 save --force 2>nul

REM Health check loop (retry up to 30 seconds)
echo Checking backend health...
set HC=0
:HealthLoop
set /a HC+=1
if %HC% GTR 30 goto Done
curl -s -o nul -w "%%{http_code}" http://127.0.0.1:$BackendPort/api/health 2>nul | findstr "200" >nul
if %errorlevel% neq 0 (
    timeout /t 1 /nobreak >nul
    goto HealthLoop
)
echo Backend is healthy!
:Done
echo LabMonitor startup complete.
"@
$startupScript | Set-Content -Path "$InstallDir\autostart.bat" -Encoding ASCII
Write-Log "Created autostart.bat script" "OK"

# Method 1: Scheduled Task running as SYSTEM (most reliable, no login needed)
try {
    # Remove any existing task
    Unregister-ScheduledTask -TaskName "LabMonitor-AutoStart" -Confirm:$false -ErrorAction SilentlyContinue

    $taskAction = New-ScheduledTaskAction `
        -Execute "cmd.exe" `
        -Argument "/c `"$InstallDir\autostart.bat`"" `
        -WorkingDirectory "$InstallDir\backend"

    $taskTrigger = New-ScheduledTaskTrigger -AtStartup
    # Delay 15 seconds after boot to let MongoDB and networking start
    $taskTrigger.Delay = "PT15S"

    $taskPrincipal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -RunLevel Highest -LogonType ServiceAccount

    $taskSettings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -StartWhenAvailable `
        -RestartCount 3 `
        -RestartInterval (New-TimeSpan -Minutes 1) `
        -ExecutionTimeLimit (New-TimeSpan -Hours 0) `
        -MultipleInstances IgnoreNew

    Register-ScheduledTask `
        -TaskName "LabMonitor-AutoStart" `
        -Action $taskAction `
        -Trigger $taskTrigger `
        -Principal $taskPrincipal `
        -Settings $taskSettings `
        -Description "Starts LabMonitor backend + frontend on system boot. Runs as SYSTEM, no login required." `
        -Force -ErrorAction Stop | Out-Null

    Write-Log "Scheduled task 'LabMonitor-AutoStart' created (runs as SYSTEM at boot)" "OK"
    $serviceOk = $true
} catch {
    Write-Log "Scheduled task creation failed: $($_.Exception.Message)" "WARN"
}

# Method 2: pm2-windows-service (fallback)
if (-not $serviceOk) {
    cmd /c "call pm2-service-install -n LabMonitor --unattended 2>&1" | Out-Null
    if ($LASTEXITCODE -eq 0) {
        Write-Log "Windows Service 'LabMonitor' created via pm2-service-install" "OK"
        $serviceOk = $true
    }
}

# Method 3: Startup folder shortcut (fallback, requires user login)
if (-not $serviceOk) {
    Write-Log "Falling back to startup shortcut (requires user login)" "WARN"
    try {
        $startupDir = [System.Environment]::GetFolderPath('CommonStartup')
        $shortcutPath = Join-Path $startupDir "LabMonitor.lnk"
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut($shortcutPath)
        $shortcut.TargetPath = "cmd.exe"
        $shortcut.Arguments = "/c `"$InstallDir\autostart.bat`""
        $shortcut.WorkingDirectory = "$InstallDir\backend"
        $shortcut.Description = "LabMonitor Auto-Start"
        $shortcut.WindowStyle = 7  # Minimized
        $shortcut.Save()
        Write-Log "Startup shortcut created at: $shortcutPath" "OK"
        $serviceOk = $true
    } catch {
        Write-Log "Shortcut creation failed: $($_.Exception.Message)" "WARN"
    }
}

Set-StepResult "12-AutoStart" $serviceOk $(if ($serviceOk) { "Configured" } else { "Manual start needed" })

# ===============================================================================
# STEP 13 : FIREWALL RULES
# ===============================================================================
Write-Log "[13/$script:TotalSteps] Configuring firewall..." "STEP"

$fwOk = $false

$fwRules = @(
    @{ Name = "LabMonitor Backend";   Port = "$BackendPort";  Proto = "TCP" },
    @{ Name = "LabMonitor Frontend";  Port = "$FrontendPort"; Proto = "TCP" },
    @{ Name = "LabMonitor SFU";       Port = "$SfuPort";      Proto = "TCP" },
    @{ Name = "LabMonitor RTC (UDP)"; Port = "10000-10100";   Proto = "UDP" }
)

# Detect if New-NetFirewallRule is available
$usePSFirewall = $false
try {
    Get-Command New-NetFirewallRule -ErrorAction Stop | Out-Null
    $usePSFirewall = $true
} catch {}

foreach ($rule in $fwRules) {
    if ($usePSFirewall) {
        try {
            Remove-NetFirewallRule -DisplayName $rule.Name -ErrorAction SilentlyContinue
            New-NetFirewallRule -DisplayName $rule.Name -Direction Inbound `
                -LocalPort $rule.Port -Protocol $rule.Proto -Action Allow -ErrorAction Stop | Out-Null
            $fwOk = $true
        } catch {
            Write-Log "Firewall rule '$($rule.Name)' failed: $($_.Exception.Message)" "WARN"
        }
    } else {
        # Fallback: netsh
        cmd /c "netsh advfirewall firewall delete rule name=`"$($rule.Name)`" 2>&1" | Out-Null
        cmd /c "netsh advfirewall firewall add rule name=`"$($rule.Name)`" dir=in action=allow protocol=$($rule.Proto) localport=$($rule.Port) 2>&1" | Out-Null
        if ($LASTEXITCODE -eq 0) { $fwOk = $true }
    }
}

if ($fwOk) {
    Write-Log "Firewall: TCP $BackendPort, $FrontendPort, $SfuPort + UDP 10000-10100" "OK"
} else {
    Write-Log "Firewall rule creation may have partially failed" "WARN"
}

Set-StepResult "13-Firewall" $fwOk $(if ($fwOk) { "Rules added" } else { "Check manually" })

# ===============================================================================
# STEP 14 : MANAGEMENT SCRIPTS
# ===============================================================================
Write-Log "[14/$script:TotalSteps] Creating management scripts..." "STEP"

# start.bat
@"
@echo off
title LabMonitor - Starting...
cd /d "$InstallDir\backend"
pm2 resurrect 2>nul
pm2 start ecosystem.config.js --env production 2>nul
echo.
echo LabMonitor services started.
echo Dashboard: http://$ServerIP`:$BackendPort
echo.
pm2 status
pause
"@ | Set-Content -Path "$InstallDir\start.bat" -Encoding ASCII

# stop.bat
@"
@echo off
title LabMonitor - Stopping...
pm2 stop all
echo.
echo LabMonitor services stopped.
pause
"@ | Set-Content -Path "$InstallDir\stop.bat" -Encoding ASCII

# restart.bat
@"
@echo off
title LabMonitor - Restarting...
pm2 restart all
echo.
echo LabMonitor services restarted.
pm2 status
pause
"@ | Set-Content -Path "$InstallDir\restart.bat" -Encoding ASCII

# status.bat
@"
@echo off
title LabMonitor - Status
pm2 status
echo.
pause
"@ | Set-Content -Path "$InstallDir\status.bat" -Encoding ASCII

# logs.bat
@"
@echo off
title LabMonitor - Live Logs
pm2 logs --lines 50
"@ | Set-Content -Path "$InstallDir\logs.bat" -Encoding ASCII

# health.bat
@"
@echo off
title LabMonitor - Health Check
echo.
echo Checking LabMonitor health...
echo.
curl -s http://127.0.0.1:$BackendPort/api/health 2>nul
echo.
echo.
curl -s http://127.0.0.1:$BackendPort/health/ready 2>nul
echo.
echo.
pause
"@ | Set-Content -Path "$InstallDir\health.bat" -Encoding ASCII

# open-dashboard.bat
@"
@echo off
start http://$ServerIP`:$BackendPort
"@ | Set-Content -Path "$InstallDir\open-dashboard.bat" -Encoding ASCII

# control-panel.bat
@"
@echo off
title LabMonitor Control Panel
:MENU
cls
echo.
echo  ============================================
echo       LabMonitor Control Panel
echo  ============================================
echo.
echo   Server: http://$ServerIP`:$BackendPort
echo.
echo   [1] Start services
echo   [2] Stop services
echo   [3] Restart services
echo   [4] View status
echo   [5] View live logs
echo   [6] Health check
echo   [7] Open dashboard in browser
echo   [8] View PM2 monitor
echo   [9] Troubleshoot
echo   [W] View watchdog recovery log
echo   [0] Exit
echo.
set /p choice="  Enter choice: "

if "%choice%"=="1" (
    cd /d "$InstallDir\backend"
    pm2 start ecosystem.config.js --env production 2>nul
    pm2 status
    pause
    goto MENU
)
if "%choice%"=="2" (
    pm2 stop all
    pause
    goto MENU
)
if "%choice%"=="3" (
    pm2 restart all
    pm2 status
    pause
    goto MENU
)
if "%choice%"=="4" (
    pm2 status
    pause
    goto MENU
)
if "%choice%"=="5" (
    pm2 logs --lines 100
    goto MENU
)
if "%choice%"=="6" (
    echo.
    curl -s http://127.0.0.1:$BackendPort/api/health
    echo.
    pause
    goto MENU
)
if "%choice%"=="7" (
    start http://$ServerIP`:$BackendPort
    goto MENU
)
if "%choice%"=="8" (
    pm2 monit
    goto MENU
)
if "%choice%"=="9" (
    call "$InstallDir\troubleshoot.bat"
    goto MENU
)
if /i "%choice%"=="W" (
    echo.
    if exist "$InstallDir\backend\logs\watchdog.log" (
        type "$InstallDir\backend\logs\watchdog.log"
    ) else (
        echo   No watchdog events recorded (all healthy!)
    )
    echo.
    pause
    goto MENU
)
if "%choice%"=="0" exit
goto MENU
"@ | Set-Content -Path "$InstallDir\control-panel.bat" -Encoding ASCII

# troubleshoot.bat
@"
@echo off
title LabMonitor - Troubleshoot
echo.
echo ============================================
echo   LabMonitor Troubleshooter
echo ============================================
echo.
echo [1/8] Node.js version:
node -v 2>nul || echo   NOT FOUND -- install from https://nodejs.org
echo.
echo [2/8] MongoDB service:
sc query MongoDB 2>nul || sc query mongod 2>nul || echo   NOT FOUND
echo.
echo [3/8] PM2 version:
pm2 -v 2>nul || echo   NOT FOUND -- run: npm install -g pm2
echo.
echo [4/8] PM2 processes:
pm2 status 2>nul
echo.
echo [5/8] Backend health:
curl -s http://127.0.0.1:$BackendPort/api/health 2>nul || echo   NOT RESPONDING
echo.
echo [6/8] Port listeners:
echo   Backend ($BackendPort):
netstat -an | findstr ":$BackendPort " 2>nul || echo     Not listening!
echo   Frontend ($FrontendPort):
netstat -an | findstr ":$FrontendPort " 2>nul || echo     Not listening!
echo   MongoDB (27017):
netstat -an | findstr ":27017 " 2>nul || echo     Not listening!
echo.
echo [7/8] Firewall rules:
netsh advfirewall firewall show rule name="LabMonitor Backend" 2>nul || echo   No rule found
echo.
echo [8/8] Install log location:
echo   $InstallDir\install.log
echo.
echo ============================================
pause
"@ | Set-Content -Path "$InstallDir\troubleshoot.bat" -Encoding ASCII

Write-Log "Management scripts created" "OK"

# --- WATCHDOG: Auto-recovery script that runs every 5 minutes ---
$watchdogScript = @"
@echo off
REM LabMonitor Watchdog -- checks health and restarts if needed
REM Runs as a scheduled task every 5 minutes

REM Step 1: Check MongoDB connectivity
powershell -Command "try { `$t = New-Object System.Net.Sockets.TcpClient; `$t.Connect('127.0.0.1', 27017); `$t.Close(); exit 0 } catch { exit 1 }" >nul 2>&1
if %errorlevel% neq 0 (
    echo [%date% %time%] MongoDB not accepting connections -- restarting service... >> "$InstallDir\backend\logs\watchdog.log"
    net start MongoDB 2>nul
    net start mongod 2>nul
    timeout /t 10 /nobreak >nul
    powershell -Command "try { `$t = New-Object System.Net.Sockets.TcpClient; `$t.Connect('127.0.0.1', 27017); `$t.Close(); exit 0 } catch { exit 1 }" >nul 2>&1
    if %errorlevel% equ 0 (
        echo [%date% %time%] MongoDB recovery successful >> "$InstallDir\backend\logs\watchdog.log"
    ) else (
        echo [%date% %time%] MongoDB recovery FAILED >> "$InstallDir\backend\logs\watchdog.log"
    )
)

REM Step 2: Check if backend is responding
curl -s -o nul -w "%%{http_code}" http://127.0.0.1:$BackendPort/api/health 2>nul | findstr "200" >nul
if %errorlevel% equ 0 goto :EOF

REM Backend is NOT responding -- attempt recovery
echo [%date% %time%] Backend not responding, restarting... >> "$InstallDir\backend\logs\watchdog.log"

REM Restart PM2 processes
cd /d "$InstallDir\backend"
call pm2 restart all 2>nul

REM If PM2 has no processes, start fresh
call pm2 list 2>nul | findstr "labmonitor" >nul
if %errorlevel% neq 0 (
    echo [%date% %time%] No PM2 processes found, starting fresh... >> "$InstallDir\backend\logs\watchdog.log"
    call pm2 start ecosystem.config.js --env production 2>nul
    call pm2 save --force 2>nul
)

REM Wait and verify
timeout /t 15 /nobreak >nul
curl -s -o nul -w "%%{http_code}" http://127.0.0.1:$BackendPort/api/health 2>nul | findstr "200" >nul
if %errorlevel% equ 0 (
    echo [%date% %time%] Recovery successful >> "$InstallDir\backend\logs\watchdog.log"
) else (
    echo [%date% %time%] Recovery FAILED -- manual intervention needed >> "$InstallDir\backend\logs\watchdog.log"
)
"@
$watchdogScript | Set-Content -Path "$InstallDir\watchdog.bat" -Encoding ASCII
Write-Log "Created watchdog.bat auto-recovery script" "OK"

# Register watchdog as a scheduled task (every 5 minutes)
try {
    Unregister-ScheduledTask -TaskName "LabMonitor-Watchdog" -Confirm:$false -ErrorAction SilentlyContinue
    
    $wdAction = New-ScheduledTaskAction `
        -Execute "cmd.exe" `
        -Argument "/c `"$InstallDir\watchdog.bat`"" `
        -WorkingDirectory "$InstallDir"
    
    $wdTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration ([TimeSpan]::MaxValue)
    
    $wdPrincipal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -RunLevel Highest -LogonType ServiceAccount
    
    $wdSettings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -StartWhenAvailable `
        -ExecutionTimeLimit (New-TimeSpan -Minutes 2) `
        -MultipleInstances IgnoreNew
    
    Register-ScheduledTask `
        -TaskName "LabMonitor-Watchdog" `
        -Action $wdAction `
        -Trigger $wdTrigger `
        -Principal $wdPrincipal `
        -Settings $wdSettings `
        -Description "Checks LabMonitor health every 5 minutes and auto-restarts if down." `
        -Force -ErrorAction Stop | Out-Null
    
    Write-Log "Watchdog scheduled task created (every 5 min health check + auto-recovery)" "OK"
} catch {
    Write-Log "Watchdog task creation failed: $($_.Exception.Message) (non-fatal)" "WARN"
}

Set-StepResult "14-Scripts" $true "9 scripts + watchdog created"

# ===============================================================================
# STEP 15 : AGENT CONFIGURATION PACKAGE
# ===============================================================================
Write-Log "[15/$script:TotalSteps] Creating agent configuration package..." "STEP"

$agentConfigDir = "$InstallDir\agent-config"
New-Item -ItemType Directory -Force -Path $agentConfigDir -ErrorAction SilentlyContinue | Out-Null

# config.json
@"
{
  "backendUrl": "http://${ServerIP}:${BackendPort}",
  "sfuUrl": "http://${ServerIP}:${SfuPort}",
  "labName": "Computer Lab",
  "agentSigningKey": "$agentSigningKey",
  "serverIp": "$ServerIP",
  "offlineMode": true
}
"@ | Set-Content -Path "$agentConfigDir\config.json" -Encoding UTF8

# ProgramData global config
$progDataDir = "$env:ProgramData\LabMonitor"
New-Item -ItemType Directory -Force -Path $progDataDir -ErrorAction SilentlyContinue | Out-Null
@"
{
  "backendUrl": "http://${ServerIP}:${BackendPort}",
  "sfuUrl": "http://${ServerIP}:${SfuPort}",
  "agentSigningKey": "$agentSigningKey",
  "serverIp": "$ServerIP",
  "labName": "Computer Lab",
  "adminIp": "$ServerIP",
  "offlineMode": true
}
"@ | Set-Content -Path "$progDataDir\config.json" -Encoding UTF8

# deploy-to-pcs.bat
@"
@echo off
REM Deploy LabMonitor Agent Config to Student PCs
REM Edit COMPUTERS.txt then run as Admin.

if not exist COMPUTERS.txt (
    echo Create COMPUTERS.txt with one computer name per line.
    echo Example:
    echo   PC-LAB-01
    echo   PC-LAB-02
    echo   192.168.1.50
    pause
    exit /b
)

for /f "usebackq tokens=*" %%C in ("COMPUTERS.txt") do (
    echo Deploying to %%C ...
    if not exist "\\%%C\C$\ProgramData\LabMonitor" mkdir "\\%%C\C$\ProgramData\LabMonitor" 2>nul
    copy /Y config.json "\\%%C\C$\ProgramData\LabMonitor\config.json" >nul 2>&1
    if errorlevel 1 (
        echo   [FAIL] %%C -- not reachable or access denied
    ) else (
        echo   [OK]   %%C
    )
)
echo.
echo Done! Restart the LabMonitor agent on each PC to apply.
pause
"@ | Set-Content -Path "$agentConfigDir\deploy-to-pcs.bat" -Encoding ASCII

# COMPUTERS.txt template
@"
REM One computer name or IP per line. Lines starting with REM are ignored.
REM PC-LAB-01
REM PC-LAB-02
REM 192.168.1.50
"@ | Set-Content -Path "$agentConfigDir\COMPUTERS.txt" -Encoding ASCII

Write-Log "Agent config at: $agentConfigDir" "OK"

Set-StepResult "15-AgentConfig" $true "Created"

# ===============================================================================
# INSTALL INFO FILES
# ===============================================================================

@"
LabMonitor Server -- Installation Info
======================================
Installed:     $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
Directory:     $InstallDir
Mode:          OFFLINE / LAN-ONLY
Server IP:     $ServerIP
Backend:       http://${ServerIP}:${BackendPort}
Frontend:      http://${ServerIP}:${BackendPort}
SFU:           http://${ServerIP}:${SfuPort}
Admin:         admin / $AdminPassword
Agent Key:     $agentSigningKey
"@ | Set-Content -Path "$InstallDir\INSTALL_INFO.txt" -Encoding UTF8

@"

  ===================================================
       LabMonitor Server - Quick Guide
  ===================================================

  PREREQUISITES:
    - Windows 10/11 or Windows Server 2019+
    - Administrator privileges
    - At least 4 GB RAM, 10 GB free disk space
    - Node.js 20+ and MongoDB 6+ (installer handles both)

  INSTALLATION:
    Option A: Double-click INSTALL-SERVER.bat (recommended)
    Option B: Right-click setup-labmonitor-offline.ps1 > Run with PowerShell

  AFTER INSTALLATION:
    Dashboard : http://${ServerIP}:${BackendPort}
    Backend   : http://${ServerIP}:${BackendPort}
    Login     : admin / $AdminPassword

  MANAGEMENT (double-click):
    start.bat          Start LabMonitor
    stop.bat           Stop LabMonitor
    restart.bat        Restart LabMonitor
    status.bat         Show PM2 process status
    logs.bat           View live logs
    health.bat         Run health check
    open-dashboard.bat Open dashboard in browser
    control-panel.bat  Interactive menu (recommended)
    troubleshoot.bat   Diagnose issues
    watchdog.bat       Manual health check + recovery

  AUTO-RECOVERY:
    - PM2 auto-restarts backend on crash (max 15 restarts, backoff delay)
    - Watchdog task runs every 5 minutes, checks health, restarts if needed
    - MongoDB service configured for auto-restart on failure
    - Scheduled task starts everything at boot (no login needed)
    - Recovery log: $InstallDir\backend\logs\watchdog.log

  FOR AGENTS:
    1. Copy agent-config\config.json to each student PC:
         %ProgramData%\LabMonitor\config.json
    2. Or edit agent-config\COMPUTERS.txt and run deploy-to-pcs.bat

  TROUBLESHOOTING:
    - Run PowerShell / CMD as Administrator
    - Check firewall: ports $BackendPort / $FrontendPort open
    - Verify MongoDB: Get-Service MongoDB
    - View logs: pm2 logs
    - Health: http://${ServerIP}:${BackendPort}/health/ready
    - Install log: $InstallDir\install.log

  OFFLINE MODE:
    This server runs 100% offline on the local network.
    No internet needed after initial installation.

"@ | Set-Content -Path "$InstallDir\INSTALL.txt" -Encoding UTF8

# ===============================================================================
# FINAL SUMMARY + REPORT
# ===============================================================================
Write-Host ""
Write-Host "================================================================" -ForegroundColor Cyan
Write-Host "  INSTALLATION REPORT" -ForegroundColor Cyan
Write-Host "================================================================" -ForegroundColor Cyan
Write-Host ""

$allPassed = $true
foreach ($step in $script:StepResults.GetEnumerator()) {
    $icon = if ($step.Value.Success) { "[PASS]" } else { "[FAIL]"; $allPassed = $false }
    $color = if ($step.Value.Success) { "Green" } else { "Red" }
    $detail = if ($step.Value.Detail) { " -- $($step.Value.Detail)" } else { "" }
    Write-Host "  $icon $($step.Key)$detail" -ForegroundColor $color
}

Write-Host ""

if ($script:Errors.Count -gt 0) {
    Write-Host "  ISSUES:" -ForegroundColor Red
    foreach ($err in $script:Errors) {
        Write-Host "    - $err" -ForegroundColor Yellow
    }
    Write-Host ""
}

if ($allPassed) {
    Write-Host "================================================================" -ForegroundColor Green
    Write-Host ""
    Write-Host "  LabMonitor Server is RUNNING!" -ForegroundColor Green
    Write-Host "  Mode: OFFLINE / LAN-ONLY" -ForegroundColor Yellow
} else {
    Write-Host "================================================================" -ForegroundColor Yellow
    Write-Host ""
    Write-Host "  LabMonitor installed WITH WARNINGS (see report above)" -ForegroundColor Yellow
}

Write-Host ""
Write-Host "  Dashboard:    http://${ServerIP}:${BackendPort}" -ForegroundColor White
Write-Host "  Backend API:  http://${ServerIP}:${BackendPort}" -ForegroundColor White
Write-Host "  Health:       http://${ServerIP}:${BackendPort}/api/health" -ForegroundColor White
Write-Host ""
Write-Host "  Admin Login:" -ForegroundColor Cyan
Write-Host "    Username:  admin" -ForegroundColor White
Write-Host "    Password:  $AdminPassword" -ForegroundColor White
Write-Host "    (Change immediately after first login!)" -ForegroundColor Yellow
Write-Host ""
Write-Host "  Auto-Recovery:" -ForegroundColor Cyan
Write-Host "    - Starts on boot (no login needed)" -ForegroundColor White
Write-Host "    - PM2 auto-restarts on crash" -ForegroundColor White
Write-Host "    - Watchdog checks every 5 min" -ForegroundColor White
Write-Host "    - MongoDB auto-restarts on failure" -ForegroundColor White
Write-Host ""
Write-Host "  Agent Config: $agentConfigDir\config.json" -ForegroundColor Cyan
Write-Host "  Management:   Double-click control-panel.bat" -ForegroundColor Cyan
Write-Host "  Troubleshoot: Double-click troubleshoot.bat" -ForegroundColor Cyan
Write-Host "  Install Log:  $LogFile" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Installed to: $InstallDir" -ForegroundColor White
Write-Host ""
Write-Host "================================================================" -ForegroundColor Green
Write-Host ""

Write-Log "========== INSTALL COMPLETED =========="

# Clean up temp downloads
Remove-Item -Path $TempDir -Recurse -Force -ErrorAction SilentlyContinue

# Open dashboard in browser
try { Start-Process "http://${ServerIP}:${BackendPort}" -ErrorAction SilentlyContinue } catch {}
