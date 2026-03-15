LabMonitor Agent deployment helpers

Files in this folder:
- run-agent.sh - wrapper to start agent as a service (Linux/macOS). Prefers packaged binary in dist/ otherwise dev fallback.
- labmonitor-agent.service - systemd unit template (copy to /etc/systemd/system/)
- com.labmonitor.agent.plist - launchd plist template (copy to ~/Library/LaunchAgents or /Library/LaunchDaemons)
- install_windows_service.ps1 - PowerShell script to register a Windows service using NSSM

Quick install (Linux)
1. Copy the agent to /opt/labmonitor-agent-app
2. Ensure config present: /opt/labmonitor-agent-app/config/backend.json with { "backendUrl": "https://your-backend:4000" }
3. Copy service unit and runner:
   sudo cp deploy/run-agent.sh /opt/labmonitor-agent-app/deploy/run-agent.sh
   sudo cp deploy/labmonitor-agent.service /etc/systemd/system/labmonitor-agent.service
   sudo chmod +x /opt/labmonitor-agent-app/deploy/run-agent.sh
4. Reload and enable:
   sudo systemctl daemon-reload
   sudo systemctl enable --now labmonitor-agent
5. View logs:
   sudo journalctl -u labmonitor-agent -f
   tail -f /var/log/labmonitor-agent/agent.log

Quick install (macOS)
1. Copy the agent to /opt/labmonitor-agent-app
2. Place plist at ~/Library/LaunchAgents/com.labmonitor.agent.plist (for current user) or /Library/LaunchDaemons/com.labmonitor.agent.plist for system-wide
3. Ensure run-agent.sh is executable and points to correct paths
4. Load the plist:
   launchctl load ~/Library/LaunchAgents/com.labmonitor.agent.plist
5. View logs:
   tail -f /var/log/labmonitor-agent/agent.log

Quick install (Windows)
1. Copy agent directory to C:\Program Files\LabMonitorAgent
2. Install NSSM (https://nssm.cc/) and ensure nssm.exe is in PATH
3. Run PowerShell as Administrator and execute deploy\install_windows_service.ps1
4. Start/stop service via Services.msc or:
   nssm start LabMonitorAgent
5. Logs will be in Program Files or Event Viewer depending on configuration

Configuration
- Preferred: create /opt/labmonitor-agent-app/config/backend.json with the backendUrl to use.
- Or export BACKEND_URL env variable in system service configuration (/etc/default/labmonitor-agent or Environment in systemd)

Security & notes
- Packaged apps are recommended for production. Build with `npm run build`/electron-builder and place resulting binary under dist/.
- Ensure keytar is rebuilt for the target platform during packaging; `postinstall` already runs electron-rebuild for keytar.
- Run agent as an unprivileged user where possible.
