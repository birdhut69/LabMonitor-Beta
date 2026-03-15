param(
  [string]$InstallPath = "C:\Program Files\LabMonitorAgent",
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

# Stop and remove NSSM service if present
$nssm = Get-Command nssm -ErrorAction SilentlyContinue
if ($nssm) {
  try { & nssm stop $ServiceName -ErrorAction SilentlyContinue } catch {}
  try { & nssm remove $ServiceName confirm 0 } catch {}
}

# Restore ACLs (best-effort): give Users modify (remove deny)
try {
  icacls $InstallPath /remove:d "Users" 2>$null | Out-Null
  icacls $InstallPath /grant:r "Users:(OI)(CI)M" | Out-Null
} catch {}

# Optionally remove files
try { Remove-Item -Recurse -Force -Path $InstallPath -ErrorAction SilentlyContinue } catch {}

Write-Host "Uninstall completed (service removed, files deleted)."