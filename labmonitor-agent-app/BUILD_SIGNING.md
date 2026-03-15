CI Code Signing & Notarization Guide

Overview
- This document explains how to enable code signing for Windows and macOS in CI and what secrets/credentials are required.

Why sign
- Authenticode / codesign prevents attackers from replacing binaries without invalidating signature.
- Enables runtime signature verification in the agent (`SECURITY_CONFIG.VERIFY_CODE_SIGNATURE = true`).
- Required for macOS notarization and to avoid SmartScreen warnings on Windows.

Required secrets (GitHub Actions)
- `WIN_PFX_B64` (optional): base64-encoded Windows .pfx file containing the Authenticode certificate + private key.
- `CSC_KEY_PASSWORD` / `WIN_PFX_PASSWORD`: password for the .pfx.
- `CSC_LINK` (optional): URL to a code signing certificate (electron-builder supports using a remote link).
- `APPLE_ID`: Apple ID used for notarization.
- `APPLE_PASSWORD`: Apple app-specific password for notarization (format: "@keychain:NAME" if using macOS keychain in runner).

High-level CI steps
1. Build unpacked application to produce `app.asar` (already implemented in CI).
2. Compute `app.asar` SHA256 and persist as `build/asar.sha256` (already implemented).
3. Inject `build/asar.sha256` into `extraResources` so final installers include it (already implemented).
4. Provide signing credentials to the CI runner (secrets). Two common approaches:
   - Upload a base64 PFX (Windows) and decode it on the runner (`WIN_PFX_B64`).
   - Use `CSC_LINK` pointing to a protected URL that electron-builder can fetch in CI (e.g., from an internal secure artifact store).
5. Run `electron-builder` to produce signed installers. For macOS, follow codesign + notarization steps.

Windows (Authenticode) example
- Store your PFX as `WIN_PFX_B64` in GitHub secrets.
- In the workflow, decode it:

  echo "$WIN_PFX_B64" | base64 -d > win_sign.pfx

- Set `CSC_LINK` to `file://$PWD/win_sign.pfx` and `CSC_KEY_PASSWORD` to your pfx password; electron-builder will pick it up.
- Or run signtool manually against the produced installer using the PFX.

macOS (codesign + notarize) example
- Use an Apple Developer ID certificate in a keychain on the runner, or provide `CSC_LINK` to a .p12 and `CSC_KEY_PASSWORD`.
- Set `APPLE_ID` and `APPLE_PASSWORD` (app-specific password) in secrets.
- electron-builder can perform codesign and notarize if configured, or you can run `codesign` and `xcrun altool` manually.

Security notes
- Never commit certificates or passwords to the repository.
- Limit repository-level access to the secrets; use organization-level secrets if possible.
- Consider using a signing server or Azure Key Vault / AWS KMS with ephemeral keys instead of storing private keys in CI.

Automation tips
- Use `release` or `tag` triggers to run signing only for releases.
- Keep a staging channel for unsigned builds and a release pipeline for signed builds.

If you want, I can:
- (A) Implement the detailed GitHub Actions steps to decode `WIN_PFX_B64`, run `electron-builder` with `CSC_LINK=file://...`, and show how to notarize macOS.
- (B) Add a PowerShell/ Bash deployment script that verifies the embedded `asar.sha256` and checks signature locally after installation.

Pick A or B and I'll implement it next.
