# install_windows_service.ps1
# Requires NSSM (Non-Sucking Service Manager) in PATH or specify nssm path
param(
  [string]$AppDir = "C:\\Program Files\\LabMonitorAgent",
  [string]$ServiceName = "LabMonitorAgent",
  [string]$NssmPath = "nssm"
)

$runScript = Join-Path $AppDir "deploy\\run-agent.bat"
if (-not (Test-Path $runScript)) {
  # create simple runner
  $runScriptContent = @"
@echo off
set BACKEND_URL=%BACKEND_URL%
cd /d "%~dp0.."
if exist "%ProgramFiles%\\LabMonitorAgent\\LabMonitorAgent.exe" (
  "%ProgramFiles%\\LabMonitorAgent\\LabMonitorAgent.exe" --headless
) else (
  npm ci
  npx electron-rebuild -f -w keytar
  npm run start -- --headless
)
"@
  New-Item -Path $runScript -ItemType File -Force -Value $runScriptContent | Out-Null
}

Write-Host "Installing service $ServiceName using NSSM..."
& $NssmPath install $ServiceName $runScript
& $NssmPath set $ServiceName AppDirectory $AppDir
& $NssmPath set $ServiceName Start SERVICE_AUTO_START
& $NssmPath start $ServiceName

Write-Host "Service $ServiceName installed and started. Check Event Viewer or logs for output."