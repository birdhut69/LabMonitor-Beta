#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Generates a FREE self-signed Authenticode code signing certificate for Icywall LockStep.
  Run this ONCE on a Windows machine, then use the .pfx to sign all builds.

.DESCRIPTION
  Creates:
    certs/icywall-codesign.pfx   — Used by electron-builder (CSC_LINK)
    certs/icywall-codesign.cer   — Public cert to trust on lab PCs

.EXAMPLE
  # Run as Administrator on any Windows PC:
  powershell -ExecutionPolicy Bypass -File scripts\generate-codesign-cert.ps1
#>

$ErrorActionPreference = 'Stop'
$CertDir = Join-Path $PSScriptRoot '..' 'certs' 'codesign'
$PfxPath = Join-Path $CertDir 'icywall-codesign.pfx'
$CerPath = Join-Path $CertDir 'icywall-codesign.cer'

if (Test-Path $PfxPath) {
    Write-Host "`n[!] Certificate already exists at: $PfxPath" -ForegroundColor Yellow
    Write-Host "    Delete it first if you want to regenerate.`n"
    exit 0
}

# Prompt for password
$Password = Read-Host -Prompt 'Enter a password for the PFX file' -AsSecureString
$PasswordConfirm = Read-Host -Prompt 'Confirm password' -AsSecureString

# Compare passwords
$pw1 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($Password))
$pw2 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($PasswordConfirm))
if ($pw1 -ne $pw2) {
    Write-Error 'Passwords do not match. Aborting.'
    exit 1
}

# Create output directory
if (!(Test-Path $CertDir)) {
    New-Item -ItemType Directory -Path $CertDir -Force | Out-Null
}

Write-Host "`n[1/4] Creating self-signed code signing certificate..." -ForegroundColor Cyan

$cert = New-SelfSignedCertificate `
    -Type CodeSigningCert `
    -Subject 'CN=Icywall LockStep, O=Icywall, L=Lab, C=IN' `
    -KeyUsage DigitalSignature `
    -KeyAlgorithm RSA `
    -KeyLength 4096 `
    -HashAlgorithm SHA256 `
    -FriendlyName 'Icywall LockStep Code Signing' `
    -CertStoreLocation Cert:\CurrentUser\My `
    -NotAfter (Get-Date).AddYears(5) `
    -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3')

Write-Host "[2/4] Exporting PFX (private key)..." -ForegroundColor Cyan
Export-PfxCertificate -Cert $cert -FilePath $PfxPath -Password $Password | Out-Null

Write-Host "[3/4] Exporting CER (public cert for lab PCs)..." -ForegroundColor Cyan
Export-Certificate -Cert $cert -FilePath $CerPath | Out-Null

Write-Host "[4/4] Cleaning up cert store..." -ForegroundColor Cyan
# Remove from personal store (cert lives in .pfx now)
Remove-Item -Path "Cert:\CurrentUser\My\$($cert.Thumbprint)" -Force -ErrorAction SilentlyContinue

Write-Host "`n=======================================" -ForegroundColor Green
Write-Host " Certificate Generated Successfully!" -ForegroundColor Green
Write-Host "=======================================" -ForegroundColor Green
Write-Host ""
Write-Host "  PFX (for signing builds):" -ForegroundColor White
Write-Host "    $PfxPath" -ForegroundColor Yellow
Write-Host ""
Write-Host "  CER (distribute to lab PCs):" -ForegroundColor White
Write-Host "    $CerPath" -ForegroundColor Yellow
Write-Host ""
Write-Host "  Thumbprint: $($cert.Thumbprint)" -ForegroundColor Gray
Write-Host ""
Write-Host "NEXT STEPS:" -ForegroundColor Cyan
Write-Host "  1. Build signed installers:" -ForegroundColor White
Write-Host "     set CSC_LINK=$PfxPath" -ForegroundColor Yellow
Write-Host "     set CSC_KEY_PASSWORD=<your-password>" -ForegroundColor Yellow
Write-Host "     cd admin-master-app && npm run dist:win" -ForegroundColor Yellow
Write-Host "     cd labmonitor-agent-app && npm run build:win" -ForegroundColor Yellow
Write-Host ""
Write-Host "  2. Trust on lab PCs (run ONCE per machine as Admin):" -ForegroundColor White
Write-Host "     powershell -File scripts\trust-codesign-cert.ps1" -ForegroundColor Yellow
Write-Host ""
Write-Host "  IMPORTANT: Add certs/codesign/ to .gitignore!" -ForegroundColor Red
Write-Host ""
