Watchdog installation

Linux (systemd)
1. Copy `agent-watchdog.js` to `/opt/labmonitor-agent-app/` (or your install dir).
2. Ensure Node is installed at `/usr/bin/node` or edit `/etc/systemd/system/labmonitor-watchdog.service` to point to Node binary.
3. Copy `labmonitor-watchdog.service` to `/etc/systemd/system/` and run:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now labmonitor-watchdog
sudo journalctl -u labmonitor-watchdog -f
```

Windows (NSSM)
1. Download NSSM (https://nssm.cc/) and place `nssm.exe` in PATH or `C:\nssm\nssm.exe`.
2. Copy `agent-watchdog.js` and ensure Node.exe path (e.g. `C:\Program Files\nodejs\node.exe`) or use a packaged exe.
3. Install service:

```powershell
nssm install LabMonitorWatchdog "C:\Program Files\nodejs\node.exe" "C:\path\to\labmonitor-agent-app\agent-watchdog.js"
nssm set LabMonitorWatchdog AppDirectory C:\path\to\labmonitor-agent-app
nssm set LabMonitorWatchdog Start SERVICE_AUTO_START
nssm start LabMonitorWatchdog
```

Notes
- For security, run the service as SYSTEM/root so unprivileged students cannot stop it.
- Ensure the agent directory and scripts are write-protected by admins only.
- If packaging as a single exe, set `ELECTRON_CMD` env or update `agent-watchdog.js` to point to the executable.
