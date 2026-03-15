<#
.SYNOPSIS
  Update the LabMonitor Agent backend URL and optionally restart the Windows service.

.DESCRIPTION
  This script updates `config\backend.json` in the labmonitor-agent-app folder. Run in an elevated PowerShell (Run as Administrator) to restart the Windows service.

.PARAMETER BackendUrl
  The base URL of the backend (e.g. http://192.168.1.11:4000)

.PARAMETER RestartService
  If specified, the script will attempt to stop and start the Windows service named 'LabMonitorAgent'. Requires Administrator privileges.

.EXAMPLE
  .\set-backend.ps1 -BackendUrl 'http://192.168.1.11:4000' -RestartService
#>

param(
    [Parameter(Mandatory=$true)]
    [string]
    $BackendUrl,

    [switch]
    $RestartService
)

# Determine script and root path
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$rootDir = Resolve-Path (Join-Path $scriptDir "..")
$configPath = Join-Path $rootDir 'config\backend.json'

# Ensure config directory exists
$configDir = Split-Path -Parent $configPath
if (-not (Test-Path $configDir)) {
    New-Item -ItemType Directory -Path $configDir | Out-Null
}

# If existing file, try to preserve other keys
if (Test-Path $configPath) {
    try {
        $json = Get-Content $configPath -Raw | ConvertFrom-Json
        $json.backendUrl = $BackendUrl
        $json | ConvertTo-Json -Depth 8 | Set-Content $configPath -Encoding UTF8
    } catch {
        Write-Warning "Failed to parse existing JSON; overwriting $configPath with minimal JSON"
        @{ backendUrl = $BackendUrl } | ConvertTo-Json -Depth 8 | Set-Content $configPath -Encoding UTF8
    }
} else {
    @{ backendUrl = $BackendUrl } | ConvertTo-Json -Depth 8 | Set-Content $configPath -Encoding UTF8
}

Write-Host "Wrote backend URL to $configPath : $BackendUrl"

if ($RestartService) {
    $serviceName = 'LabMonitorAgent'
    Write-Host "Attempting to restart service: $serviceName"

    $svc = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
    if ($null -eq $svc) {
        Write-Warning "Service '$serviceName' not found. If the agent is packaged differently, restart it manually."
        exit 0
    }

    try {
        if ($svc.Status -eq 'Running') {
            Write-Host "Stopping service..."
            Stop-Service -Name $serviceName -Force -ErrorAction Stop
            Start-Sleep -Seconds 2
        }
        Write-Host "Starting service..."
        Start-Service -Name $serviceName -ErrorAction Stop
        Write-Host "Service restarted successfully."
    } catch {
        Write-Warning "Failed to restart service: $_"
        Write-Host "You may need to manage the service via Services.msc or run this script as Administrator."
    }
}
