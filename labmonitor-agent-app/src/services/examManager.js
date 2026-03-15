const Store = require('electron-store');
const { clipboard, dialog, BrowserWindow, screen, Notification: ElNotification } = require('electron');
const si = require('systeminformation');
const { exec } = require('child_process');
const path = require('path');

class ExamManager {
  constructor({ mainWindow = null, logger = console } = {}) {
    this.mainWindow = mainWindow;
    this.logger = logger || console;
    this.store = new Store({ name: 'labmonitor-agent-state' });
    this._watchdogTimer = null;
    this._clipboardTimer = null;
    this._usbWatchTimer = null;
    this._knownUsbDevices = new Map();
    this._isActive = false;
    this._settings = {};

    // Restore state on startup if exam was active
    // Supports BOTH persistence formats:
    //   - main.js writes:        store.set('examMode', true)  (boolean)
    //   - examManager writes:    store.set('examMode', { isExamActive: true, settings, startedAt })
    try {
      const s = this.store.get('examMode');
      const isActive = (s === true) || (s && typeof s === 'object' && s.isExamActive === true);
      if (isActive) {
        // Retrieve settings from either the object format or the separate key
        const settings = (s && typeof s === 'object' && s.settings) ? s.settings : (this.store.get('examSettings') || {});
        // Defer until app/window is ready
        setTimeout(() => {
          try {
            this.logger.info('ExamManager: restoring exam mode from persisted state');
            this._applyLockdown(settings);
          } catch (e) { this.logger.warn('ExamManager: restore failed', e && e.stack ? e.stack : (e && e.message ? e.message : e)); }
        }, 1200);
      }
    } catch (e) {
      this.logger.warn('ExamManager: failed to read persisted state', e && e.stack ? e.stack : (e && e.message ? e.message : e));
    }
  }

  setMainWindow(win) {
    this.mainWindow = win;
  }

  async enableExamMode(settings = {}) {
    // Persist first (anti-cheat across reboot)
    this.store.set('examMode', { isExamActive: true, settings, startedAt: Date.now() });
    // Apply lockdown immediately
    await this._applyLockdown(settings);
    this.logger.info('ExamManager: enabled exam mode');
  }

  async disableExamMode() {
    try {
      // Clear persisted state
      this.store.set('examMode', { isExamActive: false });
      this._isActive = false;
      this._settings = {};

      // Stop timers
      if (this._watchdogTimer) { clearInterval(this._watchdogTimer); this._watchdogTimer = null; }
      if (this._clipboardTimer) { clearInterval(this._clipboardTimer); this._clipboardTimer = null; }
      if (this._usbWatchTimer) { clearInterval(this._usbWatchTimer); this._usbWatchTimer = null; }
      this._knownUsbDevices = new Map();
      this._usbAlertPending = false;
      this._alertedDeviceKeys = new Set();

      // ── Safety net: restore internet access ──
      // Internet blocking is managed by platform-specific functions in main.js,
      // but if disableExamMode() is called directly (e.g. from a fallback path),
      // we must ensure firewall rules are cleaned up.
      try {
        if (typeof global.restoreInternetAccess === 'function') {
          await global.restoreInternetAccess();
          this.logger.info('ExamManager: safety-net internet restoration completed');
        }
      } catch (e) {
        this.logger.warn('ExamManager: safety-net internet restoration failed', e && e.message ? e.message : e);
      }

      // Ensure mainWindow stays hidden (agent runs in background)
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        try {
          this.mainWindow.setSkipTaskbar(true);
          this.mainWindow.hide();
        } catch (e) {
          this.logger.warn('ExamManager: failed to restore window state', e && e.message ? e.message : e);
        }
      }

      this.logger.info('ExamManager: disabled exam mode');
    } catch (e) {
      this.logger.error('ExamManager: disableExamMode error', e && e.stack ? e.stack : (e && e.message ? e.message : e));
      throw e;
    }
  }

  async _applyLockdown(settings = {}) {
    // =========================================================================
    // EXAM MODE PHILOSOPHY:
    // - Students should be able to CONTINUE WORKING on their devices
    // - NO fullscreen lock window — the student keeps their desktop
    // - Restrictions are applied SILENTLY in the background:
    //   internet blocking, USB blocking, app blocking, clipboard clearing, etc.
    // - The mainWindow (admin panel) stays HIDDEN
    // - USB insertion triggers an ALERT (notification + optional dialog)
    // =========================================================================

    this._isActive = true;
    this._settings = settings;

    // Ensure mainWindow stays hidden
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      try {
        this.mainWindow.hide();
        this.mainWindow.setSkipTaskbar(true);
      } catch (e) {
        this.logger.warn('ExamManager: failed to hide mainWindow', e && e.message ? e.message : e);
      }
    }

    // NO lock screen window — students keep working on their desktop

    // --- Practical/Exam App Control ---
    // Support both blocklist and allowlist modes
    const blockList = Array.isArray(settings.blockApplications) ? settings.blockApplications.map(s => String(s).toLowerCase()) : [];
    const allowList = Array.isArray(settings.allowApplications) ? settings.allowApplications.map(s => String(s).toLowerCase()) : [];
    const blockMode = blockList.length > 0;
    const allowMode = allowList.length > 0;
    // Normalize for matching (strip .exe, lowercase, also add macOS variants)
    function normalizeName(name) {
      return String(name).toLowerCase().replace(/\.exe$/i, '').replace(/\s+/g, '');
    }
    // Add extra variants for System Settings/Preferences on macOS
    let extraBlock = [];
    if (process.platform === 'darwin') {
      extraBlock = ['systemsettings', 'systempreferences', 'com.apple.systempreferences', 'com.apple.systemsettings'];
    }
    const blockMatchers = blockList.map(normalizeName).concat(extraBlock);
    const allowMatchers = allowList.map(normalizeName);

    // Clipboard clearing every 1s
    try {
      if (this._clipboardTimer) clearInterval(this._clipboardTimer);
      this._clipboardTimer = setInterval(() => {
        try { clipboard.writeText(''); } catch (e) { this.logger.debug('ExamManager: clipboard clear failed', e && e.stack ? e.stack : (e && e.message ? e.message : e)); }
      }, 1000);
    } catch (e) { this.logger.warn('ExamManager: failed to start clipboard clear', e && e.stack ? e.stack : (e && e.message ? e.message : e)); }

    // USB monitoring during exam — alert when USB storage detected
    if (settings.blockUSB || settings.blockUsb) {
      this._startUsbWatch();
    }

    // Watchdog for processes every 3s (only if blocking apps)
    if (blockMode || allowMode) {
      // System-critical processes that must NEVER be killed (would crash the OS)
      const SYSTEM_CRITICAL = new Set([
        // Windows
        'system', 'smss.exe', 'csrss.exe', 'wininit.exe', 'winlogon.exe',
        'services.exe', 'lsass.exe', 'svchost.exe', 'dwm.exe', 'explorer.exe',
        'taskhostw.exe', 'runtimebroker.exe', 'sihost.exe', 'fontdrvhost.exe',
        'ctfmon.exe', 'conhost.exe', 'lsaiso.exe', 'ntoskrnl.exe',
        'system idle process', 'registry', 'memory compression', 'wininit',
        'searchhost.exe', 'startmenuexperiencehost.exe', 'shellexperiencehost.exe',
        'applicationframehost.exe', 'textinputhost.exe', 'wmiprvse.exe',
        'spoolsv.exe', 'audiodg.exe', 'msmpeng.exe', 'securityhealthservice.exe',
        // macOS
        'kernel_task', 'launchd', 'windowserver', 'loginwindow', 'systemuiserver',
        'dock', 'finder', 'coreaudiod', 'cfprefsd', 'distnoted', 'mds',
        'mds_stores', 'notifyd', 'usernoted', 'coreservicesd', 'powerd',
        'diskarbitrationd', 'fseventsd', 'logd', 'sandboxd', 'securityd',
        'trustd', 'opendirectoryd', 'configd', 'airportd', 'bluetoothd',
        // Linux
        'systemd', 'init', 'kthreadd', 'rcu_gp', 'rcu_par_gp', 'kworker',
        'dbus-daemon', 'gnome-shell', 'Xorg', 'Xwayland', 'gdm', 'sddm',
        'lightdm', 'kwin', 'plasmashell', 'pulseaudio', 'pipewire',
        'NetworkManager', 'rsyslogd', 'journald', 'udevd',
      ]);
      // Always protect our own agent process and its parent
      const ownPid = process.pid;
      const ownPpid = process.ppid;

      try {
        if (this._watchdogTimer) clearInterval(this._watchdogTimer);
        this._watchdogTimer = setInterval(async () => {
          try {
            const procData = await si.processes();
            if (!procData || !procData.list) return;
            for (const p of procData.list) {
              try {
                const pname = (p.name || '').toLowerCase();
                const pcmd = (p.cmd || '').toLowerCase();
                const pid = p.pid;

                // NEVER touch system-critical processes or our own agent
                if (pid === ownPid || pid === ownPpid || pid <= 4) continue;
                if (SYSTEM_CRITICAL.has(pname) || SYSTEM_CRITICAL.has(pname.replace(/\.exe$/i, ''))) continue;
                // Skip if the process name contains 'labmonitor' or 'electron' (ourselves)
                if (pname.includes('labmonitor') || pname.includes('electron')) continue;

                const normName = normalizeName(pname);
                const normCmd = normalizeName(pcmd);
                const isBlocked = blockMode && blockMatchers.some(m => normName.includes(m) || normCmd.includes(m));
                const isNotAllowed = allowMode && !allowMatchers.some(m => normName.includes(m) || normCmd.includes(m));
                if (isBlocked || isNotAllowed) {
                  // Try to minimize the window instead of killing
                  const pid = p.pid;
                  const tryMinimize = () => new Promise((resolve) => {
                    const timer = setTimeout(() => resolve(false), 2000);
                    const done = (ok) => { clearTimeout(timer); resolve(ok); };
                    if (process.platform === 'win32') {
                      const psCmd = `powershell -Command "$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p -and $p.MainWindowHandle -ne 0) { $sig = '[DllImport(\\"user32.dll\\")]public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);'; Add-Type -MemberDefinition $sig -Name NativeMethods -Namespace Win32; [Win32.NativeMethods]::ShowWindow($p.MainWindowHandle, 6) }"`;
                      exec(psCmd, (err) => done(!err));
                    } else if (process.platform === 'linux') {
                      exec(`wmctrl -lp | grep ' ${pid} ' | awk '{print $1}' | xargs -I{} wmctrl -ir {} -b add,hidden`, (err) => {
                        if (!err) return done(true);
                        exec(`xdotool search --pid ${pid} windowminimize %@`, (err2) => done(!err2));
                      });
                    } else if (process.platform === 'darwin') {
                      const script = `osascript -e 'tell application "System Events" to set miniaturized of every window of (every process whose unix id is ${pid}) to true'`;
                      exec(script, (err) => done(!err));
                    } else {
                      done(false);
                    }
                  });
                  tryMinimize().then((minimized) => {
                    if (!minimized) {
                      try {
                        process.kill(pid, 'SIGTERM');
                        this.logger.info(`ExamManager: terminated process ${pname} (${pid})`);
                      } catch (err) {
                        this.logger.debug('ExamManager: minimize+kill failed, attempting force', err && err.stack ? err.stack : (err && err.message ? err.message : err));
                        if (process.platform === 'win32') {
                          exec(`taskkill /PID ${pid} /F`, () => {});
                          try {
                            const img = pname.split(' ').pop();
                            if (img) exec(`taskkill /IM ${img} /F`, () => {});
                          } catch (_) {}
                        } else {
                          exec(`kill -9 ${pid}`, () => {});
                        }
                      }
                    }
                  }).catch(() => {});
                }
              } catch (e) { void e; }
            }
          } catch (e) {
            this.logger.debug('ExamManager: watchdog iteration failed', e && e.stack ? e.stack : (e && e.message ? e.message : e));
          }
        }, 3000);
      } catch (e) { this.logger.warn('ExamManager: failed to start watchdog', e); }
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // USB MONITORING — detect USB storage insertion during exam and alert
  // ─────────────────────────────────────────────────────────────────────────

  // Built-in USB controllers and hubs that should NEVER trigger alerts.
  // These are internal motherboard hardware, not removable USB devices.
  static get USB_IGNORE_PATTERNS() {
    return [
      /host\s*controller/i,
      /root\s*hub/i,
      /usb\s*hub/i,
      /extensible\s*host/i,
      /ehci/i,
      /xhci/i,
      /ohci/i,
      /uhci/i,
      /companion\s*controller/i,
      /composite\s*device/i,
      /generic\s*hub/i,
      /intel.*usb.*controller/i,
      /amd.*usb.*controller/i,
      /via.*usb.*controller/i,
      /renesas.*usb.*controller/i,
      /asmedia.*usb.*controller/i,
    ];
  }

  /**
   * Check if a USB device name is a built-in controller/hub that should be ignored.
   */
  _isBuiltInUsbDevice(deviceName) {
    if (!deviceName) return false;
    return ExamManager.USB_IGNORE_PATTERNS.some(pattern => pattern.test(deviceName));
  }

  async _getUsbStorageDevices() {
    try {
      if (process.platform === 'darwin') {
        const out = await new Promise((resolve, reject) => {
          exec('system_profiler SPUSBDataType -json 2>/dev/null', { timeout: 10000, encoding: 'utf8', maxBuffer: 5 * 1024 * 1024 }, (err, stdout) => {
            if (err) return reject(err);
            resolve(stdout);
          });
        });
        const data = JSON.parse(out);
        const devices = [];
        const self = this;
        function walkUsb(items) {
          if (!Array.isArray(items)) return;
          for (const item of items) {
            if (item._name && item._name !== 'USB Bus' && item._name !== 'Root Hub') {
              // Skip built-in controllers/hubs
              if (!self._isBuiltInUsbDevice(item._name)) {
                devices.push({
                  name: item._name,
                  vendor: item.manufacturer || item.vendor_id || '',
                  product: item.product_id || '',
                  serial: item.serial_num || '',
                  type: (item._name || '').toLowerCase().includes('storage') || (item._name || '').toLowerCase().includes('disk') ? 'storage' : 'other'
                });
              }
            }
            if (item._items) walkUsb(item._items);
          }
        }
        walkUsb(data.SPUSBDataType || []);
        return devices;
      } else if (process.platform === 'win32') {
        // Use async exec to avoid blocking the main Electron process
        let devices = [];
        try {
          // Query both USB class AND DiskDrive/USBSTOR classes to catch USB storage
          // that registers under different device classes
          const out = await new Promise((resolve, reject) => {
            exec('powershell -NoProfile -Command "Get-PnpDevice -Status OK 2>$null | Where-Object { $_.Class -in @(\'USB\',\'DiskDrive\',\'USBSTOR\',\'WPD\') } | Select-Object FriendlyName,InstanceId,Class | ConvertTo-Json -Compress"',
              { timeout: 10000, encoding: 'utf8', maxBuffer: 5 * 1024 * 1024 },
              (err, stdout) => {
                if (err) return reject(err);
                resolve(stdout);
              });
          });
          const parsed = JSON.parse(out || '[]');
          const items = Array.isArray(parsed) ? parsed : [parsed];
          devices = items
            .filter(d => d && d.FriendlyName)
            .filter(d => !this._isBuiltInUsbDevice(d.FriendlyName)) // Filter out built-in controllers
            .map(d => {
              const nameLower = (d.FriendlyName || '').toLowerCase();
              const classLower = (d.Class || '').toLowerCase();
              const isStorage = nameLower.includes('storage') || nameLower.includes('mass') ||
                classLower === 'usbstor' || classLower === 'diskdrive' || classLower === 'wpd';
              return {
                name: d.FriendlyName,
                vendor: '',
                product: d.InstanceId || '',
                serial: '',
                type: isStorage ? 'storage' : 'other'
              };
            });
        } catch (e) {
          // Fallback: empty list if PowerShell fails
          devices = [];
        }
        return devices;
      } else {
        const out = await new Promise((resolve, reject) => {
          exec('lsusb 2>/dev/null', { timeout: 5000, encoding: 'utf8' }, (err, stdout) => {
            if (err) return reject(err);
            resolve(stdout);
          });
        });
        return out.split('\n').filter(l => l.trim())
          .map(l => {
            const m = l.match(/Bus \d+ Device \d+: ID ([0-9a-f:]+)\s*(.*)/i);
            return { name: m ? m[2] : l.trim(), vendor: m ? m[1] : '', product: '', serial: '', type: 'other' };
          })
          .filter(d => !this._isBuiltInUsbDevice(d.name)); // Filter out built-in
      }
    } catch (e) {
      return [];
    }
  }

  _usbKey(d) {
    return `${(d.name || '').toLowerCase()}|${d.vendor || ''}|${d.product || ''}`;
  }

  _startUsbWatch() {
    if (this._usbWatchTimer) clearInterval(this._usbWatchTimer);
    this._knownUsbDevices = new Map();
    this._usbAlertPending = false;     // Prevent dialog stacking
    this._alertedDeviceKeys = new Set(); // Track already-alerted devices (prevent re-alert)

    // Snapshot current USB devices first (so we only alert on NEW ones)
    this._getUsbStorageDevices().then(devices => {
      for (const d of devices) {
        this._knownUsbDevices.set(this._usbKey(d), d);
      }
      this.logger.info(`ExamManager: USB watch started, ${devices.length} existing USB devices baselined`);
    }).catch(err => {
      // If initial snapshot fails, start with empty baseline — all current devices
      // will be detected as "new" on first scan. This is acceptably conservative.
      this.logger.warn('ExamManager: USB baseline snapshot failed, starting with empty baseline', err && err.message ? err.message : err);
    });

    // Check every 5 seconds for new USB devices
    this._usbWatchTimer = setInterval(async () => {
      // Skip this scan if a dialog is currently showing (prevents stacking)
      if (this._usbAlertPending) return;
      
      try {
        const current = await this._getUsbStorageDevices();
        const currentMap = new Map();
        for (const d of current) currentMap.set(this._usbKey(d), d);

        // Collect newly connected USB devices (batch alerts)
        const newDevices = [];
        for (const [key, d] of currentMap) {
          if (!this._knownUsbDevices.has(key) && !this._alertedDeviceKeys.has(key)) {
            this.logger.info(`ExamManager: USB ALERT — new device detected: ${d.name} (${d.vendor})`);
            newDevices.push(d);
            this._alertedDeviceKeys.add(key); // Don't alert again for same device
          }
        }

        // Update known devices to current state
        this._knownUsbDevices = currentMap;
        
        // Show a single alert for all new devices (not one per device)
        if (newDevices.length > 0) {
          this._showUsbAlert(newDevices);
          // Auto-eject USB storage on macOS to actively prevent USB usage
          if (process.platform === 'darwin') {
            try {
              exec('osascript -e \'tell application "Finder" to eject (every disk whose ejectable is true)\'',
                { timeout: 5000 }, (err) => {
                  if (err) this.logger.debug('ExamManager: USB auto-eject failed', err.message);
                  else this.logger.info('ExamManager: USB storage auto-ejected during exam');
                });
            } catch (_) {}
          }
        }
      } catch (e) { /* best-effort */ }
    }, 5000);
  }

  _showUsbAlert(devices) {
    // Accept both single device and array of devices
    const deviceList = Array.isArray(devices) ? devices : [devices];
    if (deviceList.length === 0) return;
    
    const deviceNames = deviceList.map(d => d.name || 'Unknown USB Device');
    const hasStorage = deviceList.some(d => d.type === 'storage');
    const displayName = deviceNames.join(', ');

    // System notification (non-blocking)
    try {
      if (ElNotification.isSupported()) {
        new ElNotification({
          title: 'USB Device Detected — Exam Mode',
          body: `${hasStorage ? 'USB Storage' : 'USB device'} "${displayName}" was connected.\nUSB access is restricted during the exam.`,
          urgency: 'critical',
          silent: false,
          timeoutType: 'default'  // Auto-dismiss instead of 'never'
        }).show();
      }
    } catch (e) {
      this.logger.debug('ExamManager: USB notification failed', e && e.message ? e.message : e);
    }

    // Show a SINGLE dialog box — guard against stacking
    this._usbAlertPending = true;
    try {
      dialog.showMessageBox(null, {
        type: 'warning',
        title: 'USB Device Detected',
        message: `USB access is restricted during the exam`,
        detail: `A USB device "${displayName}" was detected.\nUSB storage is blocked while Exam Mode is active.\n\nPlease remove the USB device.\nThis activity has been logged.`,
        buttons: ['OK'],
        defaultId: 0,
        noLink: true
      }).then(() => {
        this._usbAlertPending = false;
      }).catch(() => {
        this._usbAlertPending = false;
      });
    } catch (e) {
      this._usbAlertPending = false;
      this.logger.debug('ExamManager: USB dialog failed', e && e.message ? e.message : e);
    }

    // Report to backend (once per batch)
    try {
      if (typeof global.reportActivityEvent === 'function') {
        for (const device of deviceList) {
          global.reportActivityEvent('usb_violation_exam', {
            action: 'usb_detected_during_exam',
            deviceName: device.name || 'Unknown',
            vendor: device.vendor || '',
            deviceType: device.type || 'unknown',
            isStorage: device.type === 'storage',
            timestamp: new Date().toISOString()
          }).catch(() => {});
        }
      }
    } catch (e) { /* best-effort */ }
  }
}

/**
 * Reboot Persistence comment:
 * - ExamManager saves the exam state to an `electron-store` key `examMode` when
 *   `enableExamMode` is called. This write is atomic and persisted to disk.
 * - On agent startup the ExamManager constructor reads the persisted key and,
 *   if `isExamActive` is true, re-applies the lockdown automatically (after a
 *   short delay to allow the app and main window to initialize). This prevents
 *   students from bypassing protections by rebooting the machine.
 * - Disabling exam mode clears the persisted flag so normal operation resumes.
 *
 * Design:
 * - NO fullscreen lock screen. Students can continue working on their tasks.
 * - Restrictions (internet, USB, apps, clipboard) are applied silently in background.
 * - USB insertion triggers a visible ALERT dialog + system notification.
 */

module.exports = ExamManager;
