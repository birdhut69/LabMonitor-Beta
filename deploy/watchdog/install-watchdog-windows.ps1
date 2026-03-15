# PowerShell script to install LabMonitor Watchdog as a Windows service using NSSM (assumes nssm.exe available)
param(
  [string]$SourcePath = "$PSScriptRoot\..\..\labmonitor-agent-app",
  [string]$InstallPath = "C:\\Program Files\\LabMonitorAgent",
  [string]$NodeExe = "C:\\Program Files\\nodejs\\node.exe",
  [string]$ServiceName = "LabMonitorWatchdog"
)

function Ensure-Admin {
  $current = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($current)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltinRole]::Administrator)) {
    Write-Error "Run this script in an elevated PowerShell (Run as Administrator)"
    exit 1
  }
}

Ensure-Admin

$nssm = Get-Command nssm -ErrorAction SilentlyContinue
if (-not $nssm) {
  Write-Error "nssm not found in PATH. Download from https://nssm.cc/ and add to PATH or place nssm.exe next to this script."
  exit 1
}

# Prepare installation directory under Program Files
$sourceResolved = (Resolve-Path "$SourcePath").ProviderPath
if (-not (Test-Path $sourceResolved)) { Write-Error "Source path not found: $SourcePath"; exit 1 }

if (-not (Test-Path $InstallPath)) { New-Item -ItemType Directory -Path $InstallPath -Force | Out-Null }

# Copy files (preserve existing if any)
robocopy $sourceResolved $InstallPath /MIR /COPY:DAT /R:3 /W:5 | Out-Null

# Verify watchdog exists
$watchdog = Join-Path $InstallPath 'agent-watchdog.js'
if (-not (Test-Path $watchdog)) { Write-Error "agent-watchdog.js not found in $InstallPath"; exit 1 }

# Tighten ACLs: remove inheritance, grant Administrators and SYSTEM full control, deny write to Users
icacls $InstallPath /inheritance:r | Out-Null
icacls $InstallPath /grant:r "Administrators:(OI)(CI)F" "SYSTEM:(OI)(CI)F" | Out-Null
icacls $InstallPath /remove:g "Users" 2>$null | Out-Null
icacls $InstallPath /deny "Users:(OI)(CI)WD" 2>$null | Out-Null

# Install service via NSSM and configure
& nssm install $ServiceName "$NodeExe" "$watchdog"
& nssm set $ServiceName AppDirectory "$InstallPath"
& nssm set $ServiceName Start SERVICE_AUTO_START
& nssm set $ServiceName Description "LabMonitor Agent Watchdog service (managed)"

# Configure restart on crash
& nssm set $ServiceName AppRestartDelay 5000

# Ensure service runs as LocalSystem (default for NSSM), and set service permissions to restrict STOP/DELETE to Admins only
try {
  sc.exe sdset $ServiceName D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRC;;;BA)
} catch {}

# Start service
& nssm start $ServiceName

Write-Host "Service $ServiceName installed and started at $InstallPath. ACLs tightened to prevent non-admin writes."