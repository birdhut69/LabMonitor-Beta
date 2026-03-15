# LabMonitor Agent - PowerShell Network Deployment
# Run as Administrator

param(
    [Parameter(Mandatory=$true)]
    [string]$BackendUrl,
    
    [Parameter(Mandatory=$false)]
    [string]$ComputerListFile = "computers.txt",
    
    [Parameter(Mandatory=$false)]
    [string]$InstallerPath = ".\LabMonitor-Agent-Setup-1.0.0.exe",
    
    [Parameter(Mandatory=$false)]
    [int]$MaxConcurrent = 5,
    
    [Parameter(Mandatory=$false)]
    [switch]$VerifyOnly
)

# Check if running as administrator
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Error "This script requires Administrator privileges. Please run as Administrator."
    exit 1
}

Write-Host "========================================" -ForegroundColor Cyan
Write-Host " LabMonitor Agent - Network Deployment" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# Verify installer exists
if (-not (Test-Path $InstallerPath)) {
    Write-Error "Installer not found: $InstallerPath"
    exit 1
}

# Verify computer list exists
if (-not (Test-Path $ComputerListFile)) {
    Write-Error "Computer list not found: $ComputerListFile"
    Write-Host "Creating sample computers.txt..." -ForegroundColor Yellow
    
    @"
LAB-PC-01
LAB-PC-02
LAB-PC-03
"@ | Out-File -FilePath $ComputerListFile -Encoding UTF8
    
    Write-Host "Please edit $ComputerListFile and add your computer names." -ForegroundColor Yellow
    exit 1
}

# Load computer list
$computers = Get-Content $ComputerListFile | Where-Object { $_ -and $_.Trim() -ne "" }

Write-Host "Configuration:" -ForegroundColor Green
Write-Host "  Backend URL: $BackendUrl"
Write-Host "  Installer: $InstallerPath"
Write-Host "  Target computers: $($computers.Count)"
Write-Host "  Max concurrent: $MaxConcurrent"
Write-Host "  Verify only: $VerifyOnly"
Write-Host ""

if ($VerifyOnly) {
    Write-Host "Running in VERIFY ONLY mode - no changes will be made" -ForegroundColor Yellow
    Write-Host ""
}

# Deployment script block
$deployScript = {
    param($computer, $installerPath, $backendUrl, $verifyOnly)
    
    $result = @{
        Computer = $computer
        Online = $false
        Installed = $false
        Running = $false
        Configured = $false
        Error = $null
    }
    
    try {
        # Test connectivity
        if (Test-Connection -ComputerName $computer -Count 1 -Quiet) {
            $result.Online = $true
            
            if ($verifyOnly) {
                # Verify installation
                $result.Installed = Invoke-Command -ComputerName $computer -ScriptBlock {
                    Test-Path "C:\Program Files\LabMonitor Agent\LabMonitor Agent.exe"
                } -ErrorAction SilentlyContinue
                
                # Check if running
                $result.Running = Invoke-Command -ComputerName $computer -ScriptBlock {
                    Get-Process "LabMonitor Agent" -ErrorAction SilentlyContinue
                } -ErrorAction SilentlyContinue
                
                # Check configuration
                $result.Configured = Invoke-Command -ComputerName $computer -ScriptBlock {
                    param($url)
                    $regValue = Get-ItemProperty -Path "HKLM:\Software\LabMonitor\Agent" -Name BackendUrl -ErrorAction SilentlyContinue
                    $regValue.BackendUrl -eq $url
                } -ArgumentList $backendUrl -ErrorAction SilentlyContinue
                
            } else {
                # Copy installer
                $destPath = "\\$computer\C$\Temp\LabMonitor-Agent-Setup.exe"
                Copy-Item -Path $installerPath -Destination $destPath -Force
                
                # Pre-configure backend URL
                Invoke-Command -ComputerName $computer -ScriptBlock {
                    param($url)
                    New-Item -Path "HKLM:\Software\LabMonitor" -Name "Agent" -Force | Out-Null
                    Set-ItemProperty -Path "HKLM:\Software\LabMonitor\Agent" -Name BackendUrl -Value $url -Type String
                } -ArgumentList $backendUrl
                
                $result.Configured = $true
                
                # Install silently
                Invoke-Command -ComputerName $computer -ScriptBlock {
                    Start-Process -FilePath "C:\Temp\LabMonitor-Agent-Setup.exe" -ArgumentList "/S" -Wait -NoNewWindow
                } -ErrorAction Stop
                
                # Verify installation
                Start-Sleep -Seconds 10
                
                $result.Installed = Invoke-Command -ComputerName $computer -ScriptBlock {
                    Test-Path "C:\Program Files\LabMonitor Agent\LabMonitor Agent.exe"
                }
                
                # Start agent
                if ($result.Installed) {
                    Invoke-Command -ComputerName $computer -ScriptBlock {
                        Start-Process -FilePath "C:\Program Files\LabMonitor Agent\LabMonitor Agent.exe"
                    }
                    
                    Start-Sleep -Seconds 3
                    
                    $result.Running = Invoke-Command -ComputerName $computer -ScriptBlock {
                        Get-Process "LabMonitor Agent" -ErrorAction SilentlyContinue
                    }
                }
                
                # Cleanup
                Remove-Item -Path $destPath -Force -ErrorAction SilentlyContinue
            }
        }
    }
    catch {
        $result.Error = $_.Exception.Message
    }
    
    return $result
}

# Process computers in parallel
Write-Host "Processing $($computers.Count) computers..." -ForegroundColor Green
Write-Host ""

$jobs = @()
$results = @()

foreach ($computer in $computers) {
    # Wait if max concurrent jobs reached
    while ((Get-Job -State Running).Count -ge $MaxConcurrent) {
        Start-Sleep -Milliseconds 500
    }
    
    Write-Host "[$computer] Starting deployment..." -ForegroundColor Cyan
    $job = Start-Job -ScriptBlock $deployScript -ArgumentList $computer, $InstallerPath, $BackendUrl, $VerifyOnly
    $jobs += $job
}

# Wait for all jobs to complete
Write-Host ""
Write-Host "Waiting for all deployments to complete..." -ForegroundColor Yellow
$jobs | Wait-Job | Out-Null

# Collect results
foreach ($job in $jobs) {
    $result = Receive-Job -Job $job
    $results += $result
    Remove-Job -Job $job
}

# Display results
Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host " Deployment Results" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

$successCount = 0
$failCount = 0

foreach ($result in $results) {
    $status = "✗ FAILED"
    $color = "Red"
    
    if ($VerifyOnly) {
        if ($result.Online -and $result.Installed -and $result.Running -and $result.Configured) {
            $status = "✓ OK"
            $color = "Green"
            $successCount++
        } else {
            $failCount++
        }
    } else {
        if ($result.Online -and $result.Installed -and $result.Running) {
            $status = "✓ SUCCESS"
            $color = "Green"
            $successCount++
        } else {
            $failCount++
        }
    }
    
    Write-Host "[$($result.Computer)]" -NoNewline
    Write-Host " $status" -ForegroundColor $color
    
    if ($VerifyOnly) {
        Write-Host "  Online: $($result.Online) | Installed: $($result.Installed) | Running: $($result.Running) | Configured: $($result.Configured)"
    } else {
        Write-Host "  Online: $($result.Online) | Installed: $($result.Installed) | Running: $($result.Running)"
    }
    
    if ($result.Error) {
        Write-Host "  Error: $($result.Error)" -ForegroundColor Red
    }
    Write-Host ""
}

# Summary
Write-Host "========================================" -ForegroundColor Cyan
Write-Host " Summary" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Total: $($results.Count)" -ForegroundColor White
Write-Host "Success: $successCount" -ForegroundColor Green
Write-Host "Failed: $failCount" -ForegroundColor Red
Write-Host ""

# Export results to CSV
$csvPath = "deployment-results-$(Get-Date -Format 'yyyyMMdd-HHmmss').csv"
$results | Export-Csv -Path $csvPath -NoTypeInformation
Write-Host "Results exported to: $csvPath" -ForegroundColor Yellow
Write-Host ""

# Exit with appropriate code
if ($failCount -eq 0) {
    exit 0
} else {
    exit 1
}
