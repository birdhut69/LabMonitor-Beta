# ============================================================================
#  Trust Icywall LockStep self-signed code signing certificate on a lab PC.
#  Must be run as Administrator.
#
#  Usage (single PC):
#    powershell -ExecutionPolicy Bypass -File scripts\trust-codesign-cert.ps1
#
#  Usage (all PCs via GPO or remote):
#    Invoke-Command -ComputerName PC01,PC02 -FilePath scripts\trust-codesign-cert.ps1
# ============================================================================

#Requires -RunAsAdministrator

param(
    [string]$CertPath
)

# --- Resolve certificate path ---
if (-not $CertPath) {
    $scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
    $CertPath = Join-Path (Split-Path -Parent $scriptDir) "certs\codesign\icywall-codesign.cer"
}

if (-not (Test-Path $CertPath)) {
    Write-Host ""
    Write-Host "[ERROR] Certificate not found at: $CertPath" -ForegroundColor Red
    Write-Host ""
    Write-Host "Generate it first with:" -ForegroundColor Yellow
    Write-Host "  powershell -ExecutionPolicy Bypass -File scripts\generate-codesign-cert.ps1"
    exit 1
}

Write-Host ""
Write-Host "============================================" -ForegroundColor Cyan
Write-Host "  Importing Icywall LockStep Certificate"    -ForegroundColor Cyan
Write-Host "============================================" -ForegroundColor Cyan
Write-Host "  Certificate: $CertPath"
Write-Host ""

# --- Import into TrustedPublisher (eliminates SmartScreen for signed binaries) ---
try {
    $cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($CertPath)
    
    $storePub = New-Object System.Security.Cryptography.X509Certificates.X509Store("TrustedPublisher", "LocalMachine")
    $storePub.Open("ReadWrite")
    $storePub.Add($cert)
    $storePub.Close()
    Write-Host "[OK] Added to TrustedPublisher store" -ForegroundColor Green
    
    $storeRoot = New-Object System.Security.Cryptography.X509Certificates.X509Store("Root", "LocalMachine")
    $storeRoot.Open("ReadWrite")
    $storeRoot.Add($cert)
    $storeRoot.Close()
    Write-Host "[OK] Added to Trusted Root CA store" -ForegroundColor Green
}
catch {
    Write-Host "[ERROR] Failed to import certificate: $_" -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "============================================" -ForegroundColor Green
Write-Host "  Certificate trusted successfully!"         -ForegroundColor Green
Write-Host "============================================" -ForegroundColor Green
Write-Host ""
Write-Host "  Subject:  $($cert.Subject)"
Write-Host "  Thumbprint: $($cert.Thumbprint)"
Write-Host "  Expires:  $($cert.NotAfter.ToString('yyyy-MM-dd'))"
Write-Host ""
Write-Host "  This PC will now trust Icywall-signed installers."
Write-Host "  SmartScreen and browser warnings should be eliminated."
Write-Host ""
