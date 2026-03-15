# Code Signing Guide — Icywall LockStep

## Overview

Both the **Admin App** (`admin-master-app/`) and **Agent App** (`labmonitor-agent-app/`) should be code-signed for production releases. Code signing:
- Prevents Windows SmartScreen warnings
- Enables macOS Gatekeeper approval
- Allows `verifyUpdateCodeSignature: true` for secure auto-updates

## Windows (Authenticode)

### 1. Obtain a Certificate

Purchase an EV or standard code-signing certificate from:
- **DigiCert** — https://www.digicert.com/signing/code-signing-certificates
- **Sectigo** — https://sectigo.com/ssl-certificates-tls/code-signing
- **GlobalSign** — https://www.globalsign.com/en/code-signing-certificate

Export as a `.p12` (PKCS#12) file with a strong password.

### 2. Configure GitHub Secrets

Add these repository secrets in **Settings → Secrets → Actions**:

| Secret | Value |
|--------|-------|
| `CSC_LINK` | Base64-encoded `.p12` file: `base64 -i cert.p12 \| pbcopy` |
| `CSC_KEY_PASSWORD` | Password for the `.p12` file |

### 3. Enable Signature Verification

In both `admin-master-app/package.json` and `labmonitor-agent-app/package.json`, change:

```json
"verifyUpdateCodeSignature": true
```

## macOS (Developer ID + Notarization)

### 1. Obtain Certificates

- Join the **Apple Developer Program** ($99/year)
- In Xcode → Preferences → Accounts, create:
  - **Developer ID Application** certificate (for signing)
  - **Developer ID Installer** certificate (for pkg/dmg)

### 2. Configure GitHub Secrets

| Secret | Value |
|--------|-------|
| `CSC_LINK` | Base64-encoded `.p12` export of your Developer ID cert |
| `CSC_KEY_PASSWORD` | Password for the `.p12` file |
| `APPLE_ID` | Your Apple Developer account email |
| `APPLE_ID_PASSWORD` | An **app-specific password** (generate at appleid.apple.com) |
| `APPLE_TEAM_ID` | Your Apple Developer Team ID (found in developer portal) |

### 3. electron-builder Configuration

electron-builder automatically uses these env vars for signing and notarization when present.

## Testing Locally

To sign a local build:

```bash
# Windows
export CSC_LINK="$(base64 -i path/to/cert.p12)"
export CSC_KEY_PASSWORD="your-password"
cd admin-master-app && npm run build:win

# macOS
export CSC_LINK="$(base64 -i path/to/cert.p12)"
export CSC_KEY_PASSWORD="your-password"
export APPLE_ID="your@email.com"
export APPLE_ID_PASSWORD="app-specific-password"
export APPLE_TEAM_ID="TEAMID"
cd admin-master-app && npm run build:mac
```

## CI/CD Integration

The GitHub Actions workflow (`.github/workflows/ci.yml`) will automatically use `CSC_LINK` and `CSC_KEY_PASSWORD` secrets when they are set. No workflow changes are needed — electron-builder reads these from the environment.

## Verification

After signing, verify:

```bash
# Windows (requires signtool from Windows SDK)
signtool verify /pa "dist/Icywall-LockStep-Setup-*.exe"

# macOS
codesign --verify --deep --strict "dist/mac/Icywall LockStep.app"
spctl --assess --type execute "dist/mac/Icywall LockStep.app"
```
