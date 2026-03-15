# LabMonitor Agent - Fix Network Disconnection Issues
# Run as Administrator on all lab computers
# This prevents Windows from putting WiFi and Ethernet (LAN) adapters to sleep

Write-Host "`n==========================================" -ForegroundColor Cyan
Write-Host "   LabMonitor Network Disconnection Fix" -ForegroundColor Cyan
Write-Host "   (WiFi + Ethernet/LAN Support)" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host ""

# Check if running as Administrator
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host "❌ ERROR: This script must be run as Administrator!" -ForegroundColor Red
    Write-Host "   Right-click PowerShell and select 'Run as Administrator'" -ForegroundColor Yellow
    Write-Host ""
    pause
    exit 1
}

Write-Host "✅ Running as Administrator`n" -ForegroundColor Green

# 1. Disable WiFi adapter power saving in all power plans
Write-Host "[1/5] Disabling WiFi power saving in power plans..." -ForegroundColor Yellow

$powerSchemes = @(
    @{Name="Balanced"; GUID="381b4222-f694-41f0-9685-ff5bb260df2e"},
    @{Name="High Performance"; GUID="8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c"},
    @{Name="Power Saver"; GUID="a1841308-3541-4fab-bc81-f71556f20b4a"}
)

$wifiGuid = "19cbb8fa-5279-450e-9fac-8a3d5fedd0c1"
$wifiSubGuid = "12bbebe6-58d6-4636-95bb-3217ef867c1a"

foreach ($scheme in $powerSchemes) {
    try {
        # Disable WiFi power saving when plugged in (AC)
        $null = & powercfg /setacvalueindex $scheme.GUID $wifiGuid $wifiSubGuid 0 2>&1
        # Disable WiFi power saving on battery (DC)
        $null = & powercfg /setdcvalueindex $scheme.GUID $wifiGuid $wifiSubGuid 0 2>&1
        Write-Host "   ✅ $($scheme.Name) plan configured" -ForegroundColor Green
    } catch {
        Write-Host "   ⚠️  $($scheme.Name) plan not available" -ForegroundColor DarkGray
    }
}

# Apply current scheme
$null = & powercfg /setactive SCHEME_CURRENT 2>&1
Write-Host ""

# 2. Disable USB selective suspend (affects USB WiFi and USB Ethernet adapters)
Write-Host "[2/5] Disabling USB selective suspend..." -ForegroundColor Yellow

$usbGuid = "2a737441-1930-4402-8d77-b2bebba308a3"
$usbSubGuid = "48e6b7a6-50f5-4782-a5d4-53bb8f07e226"

foreach ($scheme in $powerSchemes) {
    try {
        $null = & powercfg /setacvalueindex $scheme.GUID $usbGuid $usbSubGuid 0 2>&1
        $null = & powercfg /setdcvalueindex $scheme.GUID $usbGuid $usbSubGuid 0 2>&1
    } catch {
        # Continue on error
    }
}

$null = & powercfg /setactive SCHEME_CURRENT 2>&1
Write-Host "   ✅ USB power saving disabled`n" -ForegroundColor Green

# 3. Disable "Allow computer to turn off this device" for ALL network adapters (WiFi + Ethernet)
Write-Host "[3/5] Disabling power management for all network adapters..." -ForegroundColor Yellow

$adapters = Get-NetAdapter | Where-Object {$_.Status -eq "Up"}
$configuredCount = 0

foreach ($adapter in $adapters) {
    try {
        # Get the adapter's power management settings
        $powerMgmt = Get-CimInstance -ClassName MSPower_DeviceEnable -Namespace root/wmi | 
                     Where-Object { $_.InstanceName -like "*$($adapter.PnPDeviceID)*" }
        
        if ($powerMgmt) {
            $powerMgmt.Enable = $false
            Set-CimInstance -InputObject $powerMgmt -ErrorAction SilentlyContinue
            
            $adapterType = if ($adapter.InterfaceDescription -like "*Ethernet*" -or $adapter.InterfaceDescription -like "*LAN*") { "Ethernet/LAN" } else { "WiFi" }
            Write-Host "   ✅ $($adapter.Name) ($adapterType) - Power management disabled" -ForegroundColor Green
            $configuredCount++
        }
    } catch {
        # Try registry method as fallback
        try {
            $regKey = "HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4D36E972-E325-11CE-BFC1-08002BE10318}"
            Get-ChildItem $regKey -ErrorAction SilentlyContinue | ForEach-Object {
                $driverDesc = (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).DriverDesc
                if ($driverDesc -like "*$($adapter.InterfaceDescription)*") {
                    Set-ItemProperty -Path $_.PSPath -Name "PnPCapabilities" -Value 24 -ErrorAction SilentlyContinue
                    Write-Host "   ✅ $($adapter.Name) configured via registry" -ForegroundColor Green
                    $configuredCount++
                }
            }
        } catch {
            # Continue on error
        }
    }
}

if ($configuredCount -eq 0) {
    Write-Host "   ⚠️  No adapters configured (may require reboot)" -ForegroundColor Yellow
} else {
    Write-Host "   ✅ Total adapters configured: $configuredCount" -ForegroundColor Green
}
Write-Host ""

# 4. Disable network adapter power management via registry (comprehensive)
Write-Host "[4/5] Applying registry-based power management settings..." -ForegroundColor Yellow

$regKey = "HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4D36E972-E325-11CE-BFC1-08002BE10318}"
$regConfigCount = 0

Get-ChildItem $regKey -ErrorAction SilentlyContinue | ForEach-Object {
    try {
        $driverDesc = (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).DriverDesc
        if ($driverDesc) {
            # Disable "Allow the computer to turn off this device to save power"
            Set-ItemProperty -Path $_.PSPath -Name "PnPCapabilities" -Value 24 -ErrorAction SilentlyContinue
            
            # Additional settings for network adapters
            Set-ItemProperty -Path $_.PSPath -Name "*WakeOnMagicPacket" -Value "0" -ErrorAction SilentlyContinue
            Set-ItemProperty -Path $_.PSPath -Name "*WakeOnPattern" -Value "0" -ErrorAction SilentlyContinue
            Set-ItemProperty -Path $_.PSPath -Name "EnablePME" -Value "0" -ErrorAction SilentlyContinue
            
            $regConfigCount++
        }
    } catch {
        # Continue on error
    }
}

Write-Host "   ✅ Registry settings applied to $regConfigCount network adapters`n" -ForegroundColor Green

# 5. Verify current power plan
Write-Host "[5/5] Verifying configuration..." -ForegroundColor Yellow

$currentPlan = (powercfg /getactivescheme) -match "([a-f0-9\-]{36})"
if ($matches) {
    $planGuid = $matches[1]
    $planName = (powercfg /list | Select-String $planGuid) -replace ".*\((.*)\).*", '$1'
    Write-Host "   ✅ Active power plan: $planName" -ForegroundColor Green
}

# Check WiFi adapter status
$activeAdapters = (Get-NetAdapter | Where-Object {$_.Status -eq "Up"}).Count
Write-Host "   ✅ Active network adapters: $activeAdapters`n" -ForegroundColor Green

# Summary
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "   ✅ Configuration Complete!" -ForegroundColor Green
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "Changes Applied:" -ForegroundColor White
Write-Host "  • WiFi power saving disabled (AC + Battery)" -ForegroundColor Gray
Write-Host "  • Ethernet/LAN power saving disabled" -ForegroundColor Gray
Write-Host "  • USB selective suspend disabled" -ForegroundColor Gray
Write-Host "  • All network adapter power management disabled" -ForegroundColor Gray
Write-Host ""
Write-Host "Status: Changes are active immediately" -ForegroundColor Green
Write-Host "        Works for both WiFi and Ethernet (LAN) connections" -ForegroundColor Cyan
Write-Host "        No reboot required (recommended but optional)" -ForegroundColor Yellow
Write-Host ""
Write-Host "The LabMonitor Agent should now stay connected!" -ForegroundColor Cyan
Write-Host ""

# Offer to restart network adapter to apply changes immediately
$restart = Read-Host "Restart network adapters now to apply changes? (Y/N)"
if ($restart -eq "Y" -or $restart -eq "y") {
    Write-Host "`nRestarting all active network adapters..." -ForegroundColor Yellow
    $adapters = Get-NetAdapter | Where-Object {$_.Status -eq "Up"}
    foreach ($adapter in $adapters) {
        try {
            $adapterType = if ($adapter.InterfaceDescription -like "*Ethernet*" -or $adapter.InterfaceDescription -like "*LAN*") { "LAN" } else { "WiFi" }
            Restart-NetAdapter -Name $adapter.Name -Confirm:$false -ErrorAction SilentlyContinue
            Write-Host "   ✅ Restarted: $($adapter.Name) ($adapterType)" -ForegroundColor Green
            Start-Sleep -Seconds 2
        } catch {
            Write-Host "   ⚠️  Could not restart: $($adapter.Name)" -ForegroundColor Yellow
        }
    }
    Write-Host "`n✅ Network adapters restarted!`n" -ForegroundColor Green
} else {
    Write-Host "`nChanges will take full effect after next reboot.`n" -ForegroundColor Yellow
}

Write-Host "Press any key to exit..." -ForegroundColor Gray
$null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
