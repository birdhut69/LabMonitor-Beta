MDM / GPO Hardening Guide (LabMonitor Agent)

This document lists recommended OS policies and settings for managed labs to reduce the ability of non-admin users to stop, uninstall, or tamper with the LabMonitor agent and watchdog.

Windows (Group Policy):
- Prevent access to Task Manager: User Configuration -> Administrative Templates -> System -> Ctrl+Alt+Del Options -> Remove Task Manager = Enabled
- Restrict access to Services MMC: Computer Configuration -> Administrative Templates -> Windows Components -> Services for NT-based Applications -> (lock down as required)
- AppLocker: create rules to allow only signed LabMonitor agent binary and installer under Program Files\LabMonitorAgent
- Require elevation for installers: ensure `msi`/installer packages require admin rights
- Disable access to PowerShell / Command Prompt for students where feasible
- Configure Windows Defender/AV exclusions for the agent folder and watchdog to avoid accidental quarantines
- Use Intune policies to assign the agent as a system-managed app and prevent uninstallation by non-admin users

Linux (MDM / Configuration Management):
- Install agent under `/opt/labmonitor-agent-app` or via package manager (deb/rpm)
- Register systemd service under `labmonitor` system user and restrict membership
- Use `chmod`, `chown`, and `setfacl` to deny `write` and `execute` to non-admin groups for installed files
- Use `chattr +i` for critical files on ext-based systems if appropriate (root can undo)
- Lock down `sudoers` to prevent local users from gaining root via common commands

General:
- Use centralized configuration management (MDM) to deploy signed installers and maintain updates
- Use code signing for all installers and binaries
- Monitor `agent.tamper_detected` audit events and create alerts/incident rules

Notes:
- These settings must be validated with your organization's IT policies and testing; overly aggressive locking can prevent legitimate administrative work.
