# ============================================
#   LabMonitor Agent - Windows Build Script
# ============================================

param(
    [ValidateSet("portable", "installer", "both")]
    [string]$BuildType = "portable"
)

Write-Host "============================================" -ForegroundColor Cyan
Write-Host "   LabMonitor Agent - Windows EXE Builder" -ForegroundColor Cyan
Write-Host "============================================" -ForegroundColor Cyan
Write-Host ""

$scriptPath = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptPath

# Check Node.js
Write-Host "[1/5] Checking prerequisites..." -ForegroundColor White
try {
    $nodeVersion = node --version
    Write-Host "  [OK] Node.js $nodeVersion" -ForegroundColor Green
} catch {
    Write-Host "  [ERROR] Node.js is not installed!" -ForegroundColor Red
    Write-Host "  Download from: https://nodejs.org/" -ForegroundColor Yellow
    exit 1
}

try {
    $npmVersion = npm --version
    Write-Host "  [OK] npm $npmVersion" -ForegroundColor Green
} catch {
    Write-Host "  [ERROR] npm is not installed!" -ForegroundColor Red
    exit 1
}

# Clean previous builds
Write-Host ""
Write-Host "[2/5] Cleaning previous builds..." -ForegroundColor White
if (Test-Path "dist") {
    Remove-Item -Recurse -Force "dist"
}
Write-Host "  [OK] Clean complete" -ForegroundColor Green

# Install dependencies
Write-Host ""
Write-Host "[3/5] Installing dependencies..." -ForegroundColor White
Write-Host "  [INFO] This may take a few minutes..." -ForegroundColor Yellow
npm install 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) {
    Write-Host "  [ERROR] Failed to install dependencies!" -ForegroundColor Red
    exit 1
}
Write-Host "  [OK] Dependencies installed" -ForegroundColor Green

# Rebuild native modules for Electron
Write-Host ""
Write-Host "[4/5] Rebuilding native modules..." -ForegroundColor White
npm run postinstall 2>&1 | Out-Null
Write-Host "  [OK] Native modules rebuilt" -ForegroundColor Green

# Build
Write-Host ""
Write-Host "[5/5] Building Windows application..." -ForegroundColor White
Write-Host "  [INFO] Build type: $BuildType" -ForegroundColor Yellow
Write-Host "  [INFO] This may take several minutes..." -ForegroundColor Yellow
Write-Host ""

switch ($BuildType) {
    "portable" {
        Write-Host "Building PORTABLE EXE (single file, no installation)..." -ForegroundColor Cyan
        npm run build:win-portable
    }
    "installer" {
        Write-Host "Building INSTALLER (Setup.exe with uninstaller)..." -ForegroundColor Cyan
        npm run build:win-installer
    }
    "both" {
        Write-Host "Building BOTH portable and installer..." -ForegroundColor Cyan
        npm run build:win
    }
}

if ($LASTEXITCODE -ne 0) {
    Write-Host ""
    Write-Host "[ERROR] Build failed!" -ForegroundColor Red
    Write-Host ""
    Write-Host "Troubleshooting tips:" -ForegroundColor Yellow
    Write-Host "  1. Run: npm cache clean --force" -ForegroundColor Gray
    Write-Host "  2. Delete node_modules and run: npm install" -ForegroundColor Gray
    Write-Host "  3. Make sure you have Visual Studio Build Tools installed" -ForegroundColor Gray
    exit 1
}

# Success
Write-Host ""
Write-Host "============================================" -ForegroundColor Green
Write-Host "   BUILD SUCCESSFUL!" -ForegroundColor Green
Write-Host "============================================" -ForegroundColor Green
Write-Host ""

Write-Host "Output files in 'dist' folder:" -ForegroundColor White
Get-ChildItem -Path "dist" -Filter "*.exe" | ForEach-Object {
    $size = [math]::Round($_.Length / 1MB, 2)
    Write-Host "  - $($_.Name) ($size MB)" -ForegroundColor Cyan
}

Write-Host ""
Write-Host "How to use:" -ForegroundColor White
Write-Host "  PORTABLE: Just run the EXE file directly" -ForegroundColor Gray
Write-Host "  INSTALLER: Run Setup.exe to install on target machine" -ForegroundColor Gray
Write-Host ""
Write-Host "How to delete/remove:" -ForegroundColor White
Write-Host "  PORTABLE: Just delete the EXE file" -ForegroundColor Gray
Write-Host "  INSTALLER: Use Control Panel > Programs > Uninstall" -ForegroundColor Gray
Write-Host ""

# Open dist folder
$openDist = Read-Host "Open dist folder? (y/n)"
if ($openDist -eq 'y' -or $openDist -eq 'Y') {
    Start-Process "explorer.exe" "dist"
}
