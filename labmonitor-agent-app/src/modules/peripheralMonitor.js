/**
 * Peripheral Monitor Module
 * Monitors USB and peripheral device connections with policy enforcement
 * Supports read-only mode, blocking, and audit logging
 */

const { EventEmitter } = require('events');
const { exec, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const logger = require('../utils/remoteLogger');

class PeripheralMonitor extends EventEmitter {
  constructor() {
    super();
    this.isMonitoring = false;
    this.connectedDevices = new Map();
    this.policies = [];
    this.blockedDeviceTypes = new Set();
    this.whitelistedVendors = new Set();
    this.auditLog = [];
    this.platform = os.platform();
    this.pollInterval = null;
    this.pollIntervalMs = 2000;
    
    // Default policies
    this.defaultPolicy = {
      allowUSBStorage: true,
      allowHID: true, // Keyboards, mice
      allowPrinters: true,
      allowNetwork: true,
      allowAudio: true,
      readOnlyStorage: false,
      logAllConnections: true,
      blockUnknown: false
    };
    
    this.currentPolicy = { ...this.defaultPolicy };
    
    // Device type classifications
    this.deviceClasses = {
      '01': 'audio',
      '02': 'comm',
      '03': 'hid',
      '06': 'imaging',
      '07': 'printer',
      '08': 'mass_storage',
      '09': 'hub',
      '0a': 'cdc_data',
      '0b': 'smart_card',
      '0e': 'video',
      'e0': 'wireless',
      'ef': 'misc',
      'fe': 'application',
      'ff': 'vendor'
    };
  }

  /**
   * Start monitoring peripherals
   */
  async start(policy = null) {
    if (this.isMonitoring) {
      logger.logInfo('[PeripheralMonitor] Already monitoring').catch(() => {});
      return;
    }

    if (policy) {
      this.setPolicy(policy);
    }

    logger.logInfo('[PeripheralMonitor] Starting peripheral monitoring...').catch(() => {});
    this.isMonitoring = true;

    // Initial scan
    await this.scanDevices();

    // Platform-specific monitoring setup
    if (this.platform === 'win32') {
      await this.setupWindowsMonitoring();
    } else if (this.platform === 'darwin') {
      await this.setupMacOSMonitoring();
    } else if (this.platform === 'linux') {
      await this.setupLinuxMonitoring();
    }

    // Start polling as fallback/supplement
    this.startPolling();

    this.emit('started');
  }

  /**
   * Stop monitoring
   */
  stop() {
    logger.logInfo('[PeripheralMonitor] Stopping peripheral monitoring...').catch(() => {});
    this.isMonitoring = false;

    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }

    // Reverse system-wide USB write-protect if it was set
    if (this.currentPolicy.readOnlyStorage) {
      try {
        if (this.platform === 'win32') {
          exec('reg delete "HKLM\\SYSTEM\\CurrentControlSet\\Control\\StorageDevicePolicies" /v WriteProtect /f', () => {});
        }
      } catch (e) {}
    }

    this.emit('stopped');
  }

  /**
   * Set device policy
   */
  setPolicy(policy) {
    this.currentPolicy = { ...this.defaultPolicy, ...policy };
    logger.logInfo('PeripheralMonitor: Policy updated', this.currentPolicy).catch(() => {});
    
    // Re-evaluate connected devices against new policy
    this.evaluateConnectedDevices();
    
    this.emit('policyChanged', this.currentPolicy);
  }

  /**
   * Set whitelist of allowed vendor IDs
   */
  setVendorWhitelist(vendorIds) {
    this.whitelistedVendors = new Set(vendorIds);
    logger.logInfo('PeripheralMonitor: Vendor whitelist updated', vendorIds).catch(() => {});
    this.evaluateConnectedDevices();
  }

  /**
   * Scan for currently connected devices
   */
  async scanDevices() {
    try {
      let devices = [];

      if (this.platform === 'win32') {
        devices = await this.scanWindowsDevices();
      } else if (this.platform === 'darwin') {
        devices = await this.scanMacOSDevices();
      } else if (this.platform === 'linux') {
        devices = await this.scanLinuxDevices();
      }

      // Update connected devices map
      const currentIds = new Set(devices.map(d => d.id));
      
      // Check for disconnected devices
      for (const [id, device] of this.connectedDevices) {
        if (!currentIds.has(id)) {
          this.handleDeviceDisconnected(device);
        }
      }

      // Check for new devices
      for (const device of devices) {
        if (!this.connectedDevices.has(device.id)) {
          this.handleDeviceConnected(device);
        }
      }

      return devices;
    } catch (error) {
      logger.logError('PeripheralMonitor: Scan error', error).catch(() => {});
      return [];
    }
  }

  /**
   * Windows device scanning (uses PowerShell CIM with wmic fallback)
   */
  async scanWindowsDevices() {
    return new Promise((resolve) => {
      // Primary: PowerShell Get-CimInstance (works on Windows 11 24H2+ where wmic is removed)
      exec('powershell -NoProfile -NonInteractive -Command "Get-CimInstance Win32_USBControllerDevice | Select-Object -ExpandProperty Dependent | Select-Object -ExpandProperty DeviceID"',
        { timeout: 8000 }, (error, stdout) => {
        if (!error && stdout && stdout.trim()) {
          const devices = [];
          for (const line of stdout.split('\n')) {
            const trimmed = line.trim();
            if (trimmed) {
              const device = this.parseWindowsDeviceId(trimmed);
              if (device) devices.push(device);
            }
          }
          resolve(devices);
          return;
        }

        // Fallback: legacy wmic for older Windows
        exec('wmic path Win32_USBControllerDevice get Dependent /value', { timeout: 5000 }, (error2, stdout2) => {
          if (error2) {
            logger.logError('PeripheralMonitor: Windows scan error', (error2 || error).message).catch(() => {});
            resolve([]);
            return;
          }
          const devices = [];
          const lines = stdout2.split('\n');
          for (const line of lines) {
            if (line.includes('DeviceID=')) {
              const match = line.match(/DeviceID="([^"]+)"/);
              if (match) {
                const device = this.parseWindowsDeviceId(match[1]);
                if (device) devices.push(device);
              }
            }
          }
          resolve(devices);
        });
      });
    });
  }

  /**
   * Parse Windows device ID
   */
  parseWindowsDeviceId(deviceId) {
    // Format: USB\VID_XXXX&PID_XXXX\...
    const usbMatch = deviceId.match(/USB\\VID_([0-9A-Fa-f]+)&PID_([0-9A-Fa-f]+)/);
    
    if (usbMatch) {
      return {
        id: deviceId,
        vendorId: usbMatch[1].toLowerCase(),
        productId: usbMatch[2].toLowerCase(),
        type: this.inferDeviceType(deviceId),
        name: this.getDeviceName(deviceId),
        platform: 'win32'
      };
    }

    return null;
  }

  /**
   * macOS device scanning
   */
  async scanMacOSDevices() {
    return new Promise((resolve) => {
      exec('system_profiler SPUSBDataType -json', { timeout: 5000 }, (error, stdout) => {
        if (error) {
          logger.logError('PeripheralMonitor: macOS scan error', error.message).catch(() => {});
          resolve([]);
          return;
        }

        try {
          const data = JSON.parse(stdout);
          const devices = [];
          
          const parseUSBTree = (items) => {
            if (!Array.isArray(items)) return;
            
            for (const item of items) {
              if (item.vendor_id && item.product_id) {
                devices.push({
                  id: `${item.vendor_id}-${item.product_id}-${item._name || ''}`,
                  vendorId: item.vendor_id.replace('0x', '').toLowerCase(),
                  productId: item.product_id.replace('0x', '').toLowerCase(),
                  name: item._name || 'Unknown Device',
                  manufacturer: item.manufacturer || '',
                  type: this.inferMacOSDeviceType(item),
                  serialNumber: item.serial_num || '',
                  platform: 'darwin'
                });
              }
              
              // Recurse into children
              if (item._items) {
                parseUSBTree(item._items);
              }
            }
          };

          if (data.SPUSBDataType) {
            for (const bus of data.SPUSBDataType) {
              parseUSBTree(bus._items);
            }
          }

          resolve(devices);
        } catch (e) {
          logger.logError('PeripheralMonitor: macOS parse error', e).catch(() => {});
          resolve([]);
        }
      });
    });
  }

  /**
   * Linux device scanning
   */
  async scanLinuxDevices() {
    return new Promise((resolve) => {
      exec('lsusb', { timeout: 5000 }, (error, stdout) => {
        if (error) {
          logger.logError('PeripheralMonitor: Linux scan error', error.message).catch(() => {});
          resolve([]);
          return;
        }

        const devices = [];
        const lines = stdout.split('\n');

        for (const line of lines) {
          // Format: Bus XXX Device XXX: ID XXXX:XXXX Name
          const match = line.match(/Bus (\d+) Device (\d+): ID ([0-9a-f]+):([0-9a-f]+)\s*(.*)/i);
          
          if (match) {
            const device = {
              id: `${match[1]}-${match[2]}-${match[3]}-${match[4]}`,
              bus: match[1],
              device: match[2],
              vendorId: match[3].toLowerCase(),
              productId: match[4].toLowerCase(),
              name: match[5] || 'Unknown Device',
              type: this.inferLinuxDeviceType(match[3], match[4]),
              platform: 'linux'
            };
            devices.push(device);
          }
        }

        resolve(devices);
      });
    });
  }

  /**
   * Handle device connection
   */
  handleDeviceConnected(device) {
    logger.logInfo('PeripheralMonitor: Device connected', { name: device.name || device.id }).catch(() => {});
    
    this.connectedDevices.set(device.id, device);
    
    // Evaluate against policy
    const evaluation = this.evaluateDevice(device);
    device.allowed = evaluation.allowed;
    device.reason = evaluation.reason;

    // Log the connection
    this.logAuditEvent('connect', device, evaluation);

    // Emit event
    this.emit('deviceConnected', {
      device,
      allowed: evaluation.allowed,
      reason: evaluation.reason
    });

    // Take action if blocked
    if (!evaluation.allowed && this.currentPolicy.blockUnknown) {
      this.blockDevice(device, evaluation.reason);
    }

    // Apply read-only mode if needed
    if (evaluation.allowed && this.currentPolicy.readOnlyStorage && device.type === 'mass_storage') {
      this.setDeviceReadOnly(device);
    }
  }

  /**
   * Handle device disconnection
   */
  handleDeviceDisconnected(device) {
    logger.logInfo('PeripheralMonitor: Device disconnected', { name: device.name || device.id }).catch(() => {});
    
    this.connectedDevices.delete(device.id);
    
    this.logAuditEvent('disconnect', device);
    
    this.emit('deviceDisconnected', { device });
  }

  /**
   * Evaluate device against policy
   */
  evaluateDevice(device) {
    const result = { allowed: true, reason: '' };

    // Check whitelist first
    if (this.whitelistedVendors.size > 0) {
      if (this.whitelistedVendors.has(device.vendorId)) {
        result.reason = 'Vendor whitelisted';
        return result;
      }
    }

    // Check device type policies
    switch (device.type) {
      case 'mass_storage':
        if (!this.currentPolicy.allowUSBStorage) {
          result.allowed = false;
          result.reason = 'USB storage devices are blocked by policy';
        }
        break;

      case 'hid':
        if (!this.currentPolicy.allowHID) {
          result.allowed = false;
          result.reason = 'HID devices are blocked by policy';
        }
        break;

      case 'printer':
        if (!this.currentPolicy.allowPrinters) {
          result.allowed = false;
          result.reason = 'Printers are blocked by policy';
        }
        break;

      case 'wireless':
      case 'network':
        if (!this.currentPolicy.allowNetwork) {
          result.allowed = false;
          result.reason = 'Network devices are blocked by policy';
        }
        break;

      case 'audio':
        if (!this.currentPolicy.allowAudio) {
          result.allowed = false;
          result.reason = 'Audio devices are blocked by policy';
        }
        break;

      case 'unknown':
        if (this.currentPolicy.blockUnknown) {
          result.allowed = false;
          result.reason = 'Unknown devices are blocked by policy';
        }
        break;
    }

    return result;
  }

  /**
   * Re-evaluate all connected devices against current policy
   */
  evaluateConnectedDevices() {
    for (const [id, device] of this.connectedDevices) {
      const evaluation = this.evaluateDevice(device);
      
      if (device.allowed !== evaluation.allowed) {
        device.allowed = evaluation.allowed;
        device.reason = evaluation.reason;
        
        if (!evaluation.allowed) {
          this.emit('deviceBlocked', { device, reason: evaluation.reason });
          this.logAuditEvent('blocked', device, evaluation);
        } else {
          this.emit('deviceUnblocked', { device });
          this.logAuditEvent('unblocked', device, evaluation);
        }
      }
    }
  }

  /**
   * Block a device (platform-specific)
   */
  async blockDevice(device, reason) {
    logger.logInfo('PeripheralMonitor: Blocking device', { name: device.name || device.id, reason }).catch(() => {});
    
    try {
      if (this.platform === 'win32') {
        // Windows: Disable device using devcon or pnputil
        // Note: Requires elevated privileges
        exec(`pnputil /disable-device "${device.id}"`, (error) => {
          if (error) {
            logger.logError('PeripheralMonitor: Failed to block device', error.message).catch(() => {});
          }
        });
      } else if (this.platform === 'linux') {
        // Linux: Unbind USB device
        // Validate bus/device values — only allow digits to prevent sysfs injection
        const bus = String(device.bus || '');
        const dev = String(device.device || '');
        if (/^\d+$/.test(bus) && /^\d+$/.test(dev)) {
          const sysPath = `/sys/bus/usb/drivers/usb/unbind`;
          if (fs.existsSync(sysPath)) {
            try { fs.writeFileSync(sysPath, `${bus}-${dev}`); } catch (e) {
              logger.logError('PeripheralMonitor: sysfs unbind failed', e.message).catch(() => {});
            }
          }
        } else {
          logger.logError('PeripheralMonitor: Invalid bus/device values, skipping sysfs write', { bus, dev }).catch(() => {});
        }
      }
      // macOS: Requires kernel extension or special privileges
      
      this.emit('deviceBlocked', { device, reason });
    } catch (error) {
      logger.logError('PeripheralMonitor: Block error', error).catch(() => {});
    }
  }

  /**
   * Set USB storage device to read-only mode
   */
  async setDeviceReadOnly(device) {
    logger.logInfo('PeripheralMonitor: Setting device to read-only', { name: device.name || device.id }).catch(() => {});
    
    try {
      if (this.platform === 'win32') {
        // Windows: Set via registry
        exec('reg add "HKLM\\SYSTEM\\CurrentControlSet\\Control\\StorageDevicePolicies" /v WriteProtect /t REG_DWORD /d 1 /f', (error) => {
          if (error) {
            logger.logError('PeripheralMonitor: Failed to set read-only', error.message).catch(() => {});
          }
        });
      } else if (this.platform === 'linux') {
        // Linux: Remount as read-only
        // This requires knowing the mount point
        // Implementation depends on specific setup
      }
      
      device.readOnly = true;
      this.emit('deviceReadOnly', { device });
    } catch (error) {
      logger.logError('PeripheralMonitor: Read-only error', error).catch(() => {});
    }
  }

  /**
   * Infer device type from device information
   */
  inferDeviceType(deviceId) {
    const lower = deviceId.toLowerCase();
    
    if (lower.includes('storage') || lower.includes('disk') || lower.includes('mass')) {
      return 'mass_storage';
    } else if (lower.includes('keyboard') || lower.includes('mouse') || lower.includes('hid')) {
      return 'hid';
    } else if (lower.includes('printer') || lower.includes('print')) {
      return 'printer';
    } else if (lower.includes('audio') || lower.includes('sound')) {
      return 'audio';
    } else if (lower.includes('network') || lower.includes('ethernet') || lower.includes('wifi')) {
      return 'network';
    } else if (lower.includes('camera') || lower.includes('webcam') || lower.includes('video')) {
      return 'video';
    }
    
    return 'unknown';
  }

  /**
   * Infer macOS device type
   */
  inferMacOSDeviceType(item) {
    const name = (item._name || '').toLowerCase();
    const bcdDevice = item.bcd_device || '';

    if (name.includes('storage') || name.includes('disk') || name.includes('flash')) {
      return 'mass_storage';
    } else if (name.includes('keyboard') || name.includes('mouse') || name.includes('trackpad')) {
      return 'hid';
    } else if (name.includes('printer')) {
      return 'printer';
    } else if (name.includes('audio') || name.includes('headphone') || name.includes('speaker')) {
      return 'audio';
    } else if (name.includes('ethernet') || name.includes('wifi') || name.includes('wireless')) {
      return 'network';
    } else if (name.includes('camera') || name.includes('webcam') || name.includes('facetime')) {
      return 'video';
    } else if (name.includes('hub')) {
      return 'hub';
    }

    return 'unknown';
  }

  /**
   * Infer Linux device type from USB class
   */
  inferLinuxDeviceType(vendorId, productId) {
    // Would need to read from sysfs or use libusb for accurate classification
    // This is a simplified version
    return 'unknown';
  }

  /**
   * Get device friendly name (Windows)
   */
  getDeviceName(deviceId) {
    try {
      const result = execSync(`wmic path Win32_PnPEntity where "DeviceID='${deviceId.replace(/\\/g, '\\\\')}" get Name /value`, { timeout: 2000 });
      const match = result.toString().match(/Name=(.+)/);
      return match ? match[1].trim() : 'Unknown Device';
    } catch (e) {
      return 'Unknown Device';
    }
  }

  /**
   * Log audit event
   */
  logAuditEvent(action, device, evaluation = null) {
    const event = {
      timestamp: new Date().toISOString(),
      action,
      deviceId: device.id,
      vendorId: device.vendorId,
      productId: device.productId,
      deviceName: device.name,
      deviceType: device.type,
      allowed: device.allowed,
      reason: evaluation?.reason || device.reason,
      platform: this.platform
    };

    this.auditLog.push(event);
    
    // Keep log size manageable
    if (this.auditLog.length > 1000) {
      this.auditLog = this.auditLog.slice(-500);
    }

    if (this.currentPolicy.logAllConnections) {
      this.emit('auditEvent', event);
    }
  }

  /**
   * Get audit log
   */
  getAuditLog(limit = 100) {
    return this.auditLog.slice(-limit);
  }

  /**
   * Get connected devices
   */
  getConnectedDevices() {
    return Array.from(this.connectedDevices.values());
  }

  /**
   * Start polling for devices
   */
  startPolling() {
    if (this.pollInterval) return;

    this.pollInterval = setInterval(() => {
      this.scanDevices().catch(err => {
        logger.logError('PeripheralMonitor: Polling scan error', err && err.message ? err.message : String(err)).catch(() => {});
      });
    }, this.pollIntervalMs);
  }

  /**
   * Setup Windows-specific event monitoring
   */
  async setupWindowsMonitoring() {
    // Windows: Could use WMI event subscriptions for real-time monitoring
    // For now, rely on polling
  }

  /**
   * Setup macOS-specific event monitoring
   */
  async setupMacOSMonitoring() {
    // macOS: Could use IOKit notifications
    // For now, rely on polling
  }

  /**
   * Setup Linux-specific event monitoring
   */
  async setupLinuxMonitoring() {
    // Linux: Could use udev or inotify on /dev
    // For now, rely on polling
  }
}

module.exports = new PeripheralMonitor();
