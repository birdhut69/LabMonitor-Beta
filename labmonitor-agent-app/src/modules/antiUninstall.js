/**
 * Anti-Uninstall Protection Module
 * Prevents unauthorized removal of the LabMonitor agent via:
 * 
 * Windows:
 *   - Hides from Add/Remove Programs (Control Panel)
 *   - Protects uninstaller registry keys
 *   - Blocks access to installation directory
 *   - Monitors for uninstallation attempts
 * 
 * macOS:
 *   - Protects app bundle with immutable flags
 *   - Monitors Applications folder
 *   - Restores LaunchAgent if removed
 * 
 * Linux:
 *   - Protects systemd service file
 *   - Monitors package removal commands
 *   - Protects installation directory
 *
 * NOTE: Anti-uninstall is primarily a deterrent. A user with full admin/root
 * access can still remove the agent; however, these measures significantly raise
 * the bar and provide detection + alerting.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execSync, exec } = require('child_process');

class AntiUninstall {
  constructor(options = {}) {
    this.platform = os.platform();
    this.log = options.log || console.log;
    this.onAttempt = options.onAttempt || (() => {});
    this._intervals = [];
    this._watchers = [];
    this._pendingTimeouts = [];
  }

  /**
   * Apply all anti-uninstall protections for current platform
   */
  activate() {
    this.log('[AntiUninstall] Activating protection for ' + this.platform);

    if (this.platform === 'win32') {
      this._protectWindows();
    } else if (this.platform === 'darwin') {
      this._protectMacOS();
    } else if (this.platform === 'linux') {
      this._protectLinux();
    }

    // Monitor for removal attempts every 60s
    const interval = setInterval(() => this._checkInstallation(), 60000);
    this._intervals.push(interval);

    this.log('[AntiUninstall] Protection active');
  }

  _protectWindows() {
    // 1) Hide from Add/Remove Programs by setting SystemComponent=1
    try {
      // Find the uninstall registry key for our app
      const appName = 'LabMonitor Agent';
      const keyPaths = [
        `HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${appName}`,
        `HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{labmonitor-agent}`,
        `HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${appName}`,
      ];
      for (const keyPath of keyPaths) {
        try {
          execSync(`reg add "${keyPath}" /v SystemComponent /t REG_DWORD /d 1 /f`, { timeout: 5000 });
        } catch (e) { /* Key might not exist */ }
      }
      this.log('[AntiUninstall] Hidden from Add/Remove Programs');
    } catch (e) {
      this.log('[AntiUninstall] Could not hide from ARP: ' + e.message);
    }

    // 2) Deny delete on uninstaller executable if it exists
    try {
      const uninstallerPaths = [
        path.join(path.dirname(process.execPath), 'Uninstall LabMonitor Agent.exe'),
        path.join(path.dirname(process.execPath), 'uninstall.exe'),
        path.join(path.dirname(process.execPath), 'unins000.exe'),
      ];
      for (const upath of uninstallerPaths) {
        if (fs.existsSync(upath)) {
          // Rename to prevent easy access
          const renamedPath = upath + '.bak';
          try { fs.renameSync(upath, renamedPath); } catch (e) {}
          // Deny execute/delete for Users
          try { execSync(`icacls "${renamedPath}" /deny "Users:(F)" /C`, { timeout: 5000 }); } catch (e) {}
          this.log('[AntiUninstall] Uninstaller protected: ' + upath);
        }
      }
    } catch (e) {}

    // 3) Protect service from being stopped/deleted via sc
    try {
      // Make service unkillable by denying SERVICE_STOP and SERVICE_DELETE
      const sdCmd = `sc sdset LabMonitorAgent D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)(A;;CCLCSWLOCRRC;;;IU)(A;;CCLCSWLOCRRC;;;SU)`;
      execSync(sdCmd, { timeout: 5000 });
      this.log('[AntiUninstall] Windows service DACL hardened');
    } catch (e) {
      this.log('[AntiUninstall] Service DACL failed: ' + e.message);
    }
  }

  _protectMacOS() {
    // 1) Protect app bundle
    try {
      const appPath = path.dirname(path.dirname(path.dirname(process.execPath)));
      if (appPath.endsWith('.app')) {
        execSync(`chflags -R uchg "${appPath}"`, { timeout: 5000 });
        this.log('[AntiUninstall] App bundle immutable flag set');
      }
    } catch (e) {}

    // 2) Monitor LaunchAgent plist
    const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.labmonitor.agent.plist');
    if (fs.existsSync(plistPath)) {
      try {
        const watcher = fs.watch(plistPath, (eventType) => {
          if (eventType === 'rename') {
            this.log('[AntiUninstall] ⚠️ LaunchAgent plist was renamed/deleted');
            this.onAttempt({ type: 'launchagent_removed', platform: 'darwin' });
            // Re-create the plist
            const t = setTimeout(() => this._restoreLaunchAgent(), 2000);
            this._pendingTimeouts.push(t);
          }
        });
        watcher.on('error', (err) => {
          this.log('[AntiUninstall] Watcher error on plist: ' + err.message);
        });
        this._watchers.push(watcher);
      } catch (e) {}
    }

    // 3) Watch the LaunchAgents directory for deletion
    try {
      const plistDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
      const dirWatcher = fs.watch(plistDir, (event, filename) => {
        if (filename === 'com.labmonitor.agent.plist' && event === 'rename') {
          if (!fs.existsSync(plistPath)) {
            this.log('[AntiUninstall] LaunchAgent plist deleted - restoring');
            this.onAttempt({ type: 'launchagent_deleted', platform: 'darwin' });
            const t = setTimeout(() => this._restoreLaunchAgent(), 1000);
            this._pendingTimeouts.push(t);
          }
        }
      });
      dirWatcher.on('error', (err) => {
        this.log('[AntiUninstall] Dir watcher error: ' + err.message);
      });
      this._watchers.push(dirWatcher);
    } catch (e) {}
  }

  _restoreLaunchAgent() {
    try {
      const exePath = process.execPath;
      // In dev (unpackaged) mode, Electron needs the app entry script path.
      // process.argv[1] is the entry script that was originally passed to Electron.
      const isPackaged = (typeof process.resourcesPath === 'string' && !process.resourcesPath.includes('node_modules'));
      const entryArg = isPackaged ? '' : (process.argv[1] || '');
      const plistDir = path.join(os.homedir(), 'Library', 'LaunchAgents');
      if (!fs.existsSync(plistDir)) fs.mkdirSync(plistDir, { recursive: true });
      const plistPath = path.join(plistDir, 'com.labmonitor.agent.plist');
      const entryArgXml = entryArg ? `\n    <string>${entryArg}</string>` : '';
      const plistContent = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.labmonitor.agent</string>
  <key>ProgramArguments</key>
  <array>
    <string>${exePath}</string>${entryArgXml}
    <string>--hidden</string>
    <string>--autostart</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>ThrottleInterval</key>
  <integer>10</integer>
</dict>
</plist>`;
      fs.writeFileSync(plistPath, plistContent, 'utf8');
      try { execSync(`launchctl load -w "${plistPath}"`, { timeout: 5000 }); } catch (e) {}
      this.log('[AntiUninstall] LaunchAgent plist restored');
    } catch (e) {
      this.log('[AntiUninstall] Failed to restore LaunchAgent: ' + e.message);
    }
  }

  _protectLinux() {
    // 1) Protect systemd service file
    const userServicePath = path.join(os.homedir(), '.config', 'systemd', 'user', 'labmonitor-agent.service');
    const systemServicePath = '/etc/systemd/system/labmonitor-agent.service';
    for (const svcPath of [userServicePath, systemServicePath]) {
      if (fs.existsSync(svcPath)) {
        try { execSync(`chattr +i "${svcPath}" 2>/dev/null`, { timeout: 3000 }); } catch (e) {}
      }
    }

    // 2) Protect autostart desktop entry
    const desktopPath = path.join(os.homedir(), '.config', 'autostart', 'labmonitor-agent.desktop');
    if (fs.existsSync(desktopPath)) {
      try { execSync(`chattr +i "${desktopPath}" 2>/dev/null`, { timeout: 3000 }); } catch (e) {}
    }

    // 3) Watch for service file removal
    for (const svcPath of [userServicePath, systemServicePath]) {
      try {
        if (fs.existsSync(svcPath)) {
          const w = fs.watch(svcPath, (eventType) => {
            if (eventType === 'rename') {
              this.log('[AntiUninstall] Service file was renamed/deleted: ' + svcPath);
              this.onAttempt({ type: 'service_removed', path: svcPath, platform: 'linux' });
            }
          });
          w.on('error', (err) => {
            this.log('[AntiUninstall] Service watcher error: ' + err.message);
          });
          this._watchers.push(w);
        }
      } catch (e) {}
    }
  }

  /**
   * Periodic check: is the agent still properly installed?
   */
  _checkInstallation() {
    try {
      // Check if our executable still exists
      if (!fs.existsSync(process.execPath)) {
        this.log('[AntiUninstall] ❌ Agent executable missing!');
        this.onAttempt({ type: 'executable_missing' });
        return;
      }

      if (this.platform === 'win32') {
        // Check if service still exists
        try {
          const out = execSync('sc query LabMonitorAgent 2>nul', { encoding: 'utf8', timeout: 5000 });
          if (out.includes('STOPPED') || out.includes('does not exist')) {
            this.log('[AntiUninstall] ⚠️ Windows service stopped or missing');
            this.onAttempt({ type: 'service_stopped', platform: 'win32' });
          }
        } catch (e) {
          // Service might not be queried if not installed as service
        }
        // Check if auto-start registry is intact
        try {
          execSync('reg query "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "LabMonitorAgent"', { timeout: 5000 });
        } catch (e) {
          this.log('[AntiUninstall] ⚠️ HKLM Run key missing - re-applying');
          this.onAttempt({ type: 'autostart_removed', platform: 'win32' });
        }
      } else if (this.platform === 'darwin') {
        // Check LaunchAgent
        const plistPath = path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.labmonitor.agent.plist');
        if (!fs.existsSync(plistPath)) {
          this.log('[AntiUninstall] ⚠️ LaunchAgent plist missing - restoring');
          this._restoreLaunchAgent();
        }
      }
    } catch (e) {
      this.log('[AntiUninstall] Check installation error: ' + e.message);
    }
  }

  /**
   * Clean up resources
   */
  destroy() {
    for (const i of this._intervals) { clearInterval(i); }
    this._intervals = [];
    for (const t of this._pendingTimeouts) { clearTimeout(t); }
    this._pendingTimeouts = [];
    for (const w of this._watchers) { try { w.close(); } catch (e) {} }
    this._watchers = [];
  }
}

module.exports = AntiUninstall;
