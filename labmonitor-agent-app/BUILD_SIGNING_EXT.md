Local signature verification
----------------------------

After you produce signed installers, you can verify the installed application's signature locally using the included helper script.

Run locally (verifies current running binary by default):

```bash
# Unix/macOS
npm run verify-signature-local -- /path/to/LabMonitor\ Agent.app/Contents/MacOS/LabMonitor\ Agent

# Windows (PowerShell)
npm run verify-signature-local -- "C:\\Program Files\\LabMonitor\\labmonitor-agent.exe"
```

Notes:
- On macOS the script runs `codesign -v --deep` and reports success or a failing message from `codesign`.
- On Windows the script runs a PowerShell `Get-AuthenticodeSignature` call and checks for `Valid` status.
- On Linux the script prints a message recommending verifying package signatures or using the ASAR hash check.

Beta installers: skipping signature checks
----------------------------------------

For beta installers we optionally create a marker file on the device so the agent skips runtime signature enforcement.

- Linux: `/etc/labmonitor/skip_signature`
- macOS: `/etc/labmonitor/skip_signature`
- Windows: `%ProgramData%\LabMonitor\skip_signature`

Installers will copy a bundled `skip_signature` file (if included) or create the marker if the installer is run with the environment variable `LABMONITOR_INSTALL_SKIP_SIGNATURE=true`.

Example (create marker during install on Linux):

```bash
# Run installer with environment flag so it creates the marker
LABMONITOR_INSTALL_SKIP_SIGNATURE=true sudo ./install_linux_service.sh
```

This is intended for test/BETA deployments only — do NOT use in production.
