/**
 * System Health Reporter Module
 * Collects and reports comprehensive system health metrics
 * Monitors CPU, memory, disk, GPU, SMART status, and temperatures
 */

const os = require('os');
const { exec, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

class SystemHealthReporter extends EventEmitter {
  constructor() {
    super();
    this.isMonitoring = false;
    this.reportInterval = null;
    this.reportIntervalMs = 60000; // Report every minute
    this.platform = os.platform();
    this.lastReport = null;
    this.healthHistory = [];
    this.maxHistorySize = 60; // Keep last 60 reports
    
    // Thresholds for risk detection
    this.thresholds = {
      cpu: { warning: 70, critical: 90 },
      memory: { warning: 75, critical: 90 },
      disk: { warning: 80, critical: 95 },
      temperature: { warning: 70, critical: 85 },
      gpuTemp: { warning: 75, critical: 90 },
      gpuMemory: { warning: 80, critical: 95 }
    };
  }

  /**
   * Start health monitoring
   */
  start(intervalMs = null) {
    if (this.isMonitoring) {
      console.log('[HealthReporter] Already monitoring');
      return;
    }

    if (intervalMs) {
      this.reportIntervalMs = intervalMs;
    }

    console.log('[HealthReporter] Starting health monitoring...');
    this.isMonitoring = true;

    // Initial report
    this.collectAndReport();

    // Start periodic reporting
    this.reportInterval = setInterval(() => {
      this.collectAndReport();
    }, this.reportIntervalMs);

    this.emit('started');
  }

  /**
   * Stop health monitoring
   */
  stop() {
    console.log('[HealthReporter] Stopping health monitoring...');
    this.isMonitoring = false;

    if (this.reportInterval) {
      clearInterval(this.reportInterval);
      this.reportInterval = null;
    }

    this.emit('stopped');
  }

  /**
   * Set custom thresholds
   */
  setThresholds(thresholds) {
    this.thresholds = { ...this.thresholds, ...thresholds };
    console.log('[HealthReporter] Thresholds updated:', this.thresholds);
  }

  /**
   * Collect and report health data
   */
  async collectAndReport() {
    try {
      const report = await this.collectHealthData();
      this.lastReport = report;
      
      // Add to history
      this.healthHistory.push(report);
      if (this.healthHistory.length > this.maxHistorySize) {
        this.healthHistory.shift();
      }

      // Analyze for risks
      const risks = this.analyzeRisks(report);
      report.risks = risks;
      report.riskLevel = this.calculateRiskLevel(risks);

      this.emit('report', report);

      // Emit specific alerts
      if (risks.length > 0) {
        this.emit('risksDetected', { risks, report });
      }

      return report;
    } catch (error) {
      console.error('[HealthReporter] Collection error:', error);
      this.emit('error', error);
      return null;
    }
  }

  /**
   * Collect comprehensive health data
   */
  async collectHealthData() {
    const [
      cpuInfo,
      memoryInfo,
      diskInfo,
      networkInfo,
      processInfo,
      temperatureInfo,
      gpuInfo,
      smartInfo,
      uptimeInfo,
      batteryInfo
    ] = await Promise.all([
      this.getCPUInfo(),
      this.getMemoryInfo(),
      this.getDiskInfo(),
      this.getNetworkInfo(),
      this.getProcessInfo(),
      this.getTemperatureInfo(),
      this.getGPUInfo(),
      this.getSMARTInfo(),
      this.getUptimeInfo(),
      this.getBatteryInfo()
    ]);

    return {
      timestamp: new Date().toISOString(),
      platform: this.platform,
      hostname: os.hostname(),
      cpu: cpuInfo,
      memory: memoryInfo,
      disk: diskInfo,
      network: networkInfo,
      processes: processInfo,
      temperature: temperatureInfo,
      gpu: gpuInfo,
      smart: smartInfo,
      uptime: uptimeInfo,
      battery: batteryInfo,
      os: {
        type: os.type(),
        release: os.release(),
        arch: os.arch()
      }
    };
  }

  /**
   * Get CPU information — uses delta between snapshots for accurate current usage
   */
  async getCPUInfo() {
    const cpus = os.cpus();
    const loadAvg = os.loadavg();
    
    // Calculate CPU usage from delta between current and previous snapshot
    let totalIdle = 0;
    let totalTick = 0;
    
    for (const cpu of cpus) {
      for (const type in cpu.times) {
        totalTick += cpu.times[type];
      }
      totalIdle += cpu.times.idle;
    }

    let usage = 0;
    if (this._prevCpuIdle !== undefined && this._prevCpuTick !== undefined) {
      const deltaIdle = totalIdle - this._prevCpuIdle;
      const deltaTick = totalTick - this._prevCpuTick;
      if (deltaTick > 0) {
        usage = ((deltaTick - deltaIdle) / deltaTick) * 100;
      }
    }
    // Store current snapshot for next call
    this._prevCpuIdle = totalIdle;
    this._prevCpuTick = totalTick;

    return {
      model: cpus[0]?.model || 'Unknown',
      cores: cpus.length,
      speed: cpus[0]?.speed || 0,
      usage: Math.round(usage * 100) / 100,
      loadAvg: {
        '1min': loadAvg[0],
        '5min': loadAvg[1],
        '15min': loadAvg[2]
      }
    };
  }

  /**
   * Get memory information
   */
  async getMemoryInfo() {
    const total = os.totalmem();
    const free = os.freemem();
    const used = total - free;
    const usagePercent = (used / total) * 100;

    let swap = { total: 0, used: 0, free: 0 };
    
    if (this.platform === 'linux') {
      try {
        const meminfo = fs.readFileSync('/proc/meminfo', 'utf8');
        const swapTotal = parseInt(meminfo.match(/SwapTotal:\s+(\d+)/)?.[1] || '0') * 1024;
        const swapFree = parseInt(meminfo.match(/SwapFree:\s+(\d+)/)?.[1] || '0') * 1024;
        swap = {
          total: swapTotal,
          used: swapTotal - swapFree,
          free: swapFree
        };
      } catch (e) {
        // Ignore
      }
    }

    return {
      total,
      used,
      free,
      usagePercent: Math.round(usagePercent * 100) / 100,
      swap
    };
  }

  /**
   * Get disk information
   */
  async getDiskInfo() {
    return new Promise((resolve) => {
      const disks = [];

      if (this.platform === 'win32') {
        // Primary: PowerShell Get-CimInstance (Windows 11 24H2+ compatible)
        exec('powershell -NoProfile -NonInteractive -Command "Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,FreeSpace,Size | ConvertTo-Csv -NoTypeInformation"',
          { timeout: 8000 }, (error, stdout) => {
          if (!error && stdout && stdout.trim()) {
            const lines = stdout.split('\n').slice(1);
            for (const line of lines) {
              const match = line.match(/"([^"]*?)","([^"]*?)","([^"]*?)"/);
              if (match) {
                const caption = match[1];
                const free = parseInt(match[2]) || 0;
                const size = parseInt(match[3]) || 0;
                if (size > 0) {
                  disks.push({
                    mount: caption,
                    size,
                    used: size - free,
                    free,
                    usagePercent: Math.round(((size - free) / size) * 100 * 100) / 100
                  });
                }
              }
            }
            resolve(disks);
            return;
          }
          // Fallback: legacy wmic
          exec('wmic logicaldisk get size,freespace,caption', { timeout: 5000 }, (error2, stdout2) => {
            if (error2) { resolve(disks); return; }
            const lines = stdout2.split('\n').slice(1);
            for (const line of lines) {
              const parts = line.trim().split(/\s+/);
              if (parts.length >= 3 && parts[1] && parts[2]) {
                const caption = parts[0];
                const free = parseInt(parts[1]) || 0;
                const size = parseInt(parts[2]) || 0;
                if (size > 0) {
                  disks.push({
                    mount: caption, size, used: size - free, free,
                    usagePercent: Math.round(((size - free) / size) * 100 * 100) / 100
                  });
                }
              }
            }
            resolve(disks);
          });
        });
      } else {
        exec('df -B1', { timeout: 5000 }, (error, stdout) => {
          if (error) {
            resolve(disks);
            return;
          }

          const lines = stdout.split('\n').slice(1);
          for (const line of lines) {
            const parts = line.split(/\s+/);
            if (parts.length >= 6) {
              const size = parseInt(parts[1]) || 0;
              const used = parseInt(parts[2]) || 0;
              const mount = parts[5];

              // Skip virtual filesystems
              if (mount.startsWith('/dev') || mount === '/' || mount.startsWith('/home') || mount.startsWith('/mnt')) {
                if (size > 0) {
                  disks.push({
                    mount,
                    size,
                    used,
                    free: size - used,
                    usagePercent: Math.round((used / size) * 100 * 100) / 100
                  });
                }
              }
            }
          }
          resolve(disks);
        });
      }
    });
  }

  /**
   * Get network information
   */
  async getNetworkInfo() {
    const interfaces = os.networkInterfaces();
    const result = [];

    for (const [name, addrs] of Object.entries(interfaces)) {
      if (name.includes('Loopback') || name === 'lo') continue;

      for (const addr of addrs) {
        if (addr.family === 'IPv4' || addr.family === 4) {
          result.push({
            interface: name,
            address: addr.address,
            mac: addr.mac,
            internal: addr.internal
          });
        }
      }
    }

    return result;
  }

  /**
   * Get top processes by resource usage
   */
  async getProcessInfo() {
    return new Promise((resolve) => {
      const processes = { cpu: [], memory: [] };

      if (this.platform === 'win32') {
        exec('tasklist /fo csv /nh', { timeout: 5000 }, (error, stdout) => {
          if (error) {
            resolve(processes);
            return;
          }
          // Parse Windows tasklist - simplified
          resolve(processes);
        });
      } else {
        // Get top CPU consumers
        exec('ps aux --sort=-%cpu | head -6', { timeout: 5000 }, (error, stdout) => {
          if (!error) {
            const lines = stdout.split('\n').slice(1, 6);
            for (const line of lines) {
              const parts = line.split(/\s+/);
              if (parts.length >= 11) {
                processes.cpu.push({
                  pid: parts[1],
                  user: parts[0],
                  cpu: parseFloat(parts[2]) || 0,
                  memory: parseFloat(parts[3]) || 0,
                  command: parts.slice(10).join(' ').substring(0, 50)
                });
              }
            }
          }

          // Get top memory consumers
          exec('ps aux --sort=-%mem | head -6', { timeout: 5000 }, (err, out) => {
            if (!err) {
              const lines = out.split('\n').slice(1, 6);
              for (const line of lines) {
                const parts = line.split(/\s+/);
                if (parts.length >= 11) {
                  processes.memory.push({
                    pid: parts[1],
                    user: parts[0],
                    cpu: parseFloat(parts[2]) || 0,
                    memory: parseFloat(parts[3]) || 0,
                    command: parts.slice(10).join(' ').substring(0, 50)
                  });
                }
              }
            }
            resolve(processes);
          });
        });
      }
    });
  }

  /**
   * Get temperature information
   */
  async getTemperatureInfo() {
    return new Promise((resolve) => {
      const temps = { cpu: null, gpu: null, disks: [] };

      if (this.platform === 'linux') {
        // Try lm-sensors
        exec('sensors 2>/dev/null | grep -E "^(Core|temp|GPU)" | head -10', { timeout: 5000 }, (error, stdout) => {
          if (!error && stdout) {
            const lines = stdout.split('\n');
            for (const line of lines) {
              const match = line.match(/(Core \d+|temp\d+|GPU):\s*\+?(\d+\.?\d*)/);
              if (match) {
                const temp = parseFloat(match[2]);
                if (match[1].startsWith('Core') || match[1].startsWith('temp')) {
                  temps.cpu = temps.cpu ? Math.max(temps.cpu, temp) : temp;
                } else if (match[1] === 'GPU') {
                  temps.gpu = temp;
                }
              }
            }
          }
          resolve(temps);
        });
      } else if (this.platform === 'darwin') {
        // macOS - requires osx-temperature-sensor or similar
        exec('sudo powermetrics --samplers smc -i1 -n1 2>/dev/null | grep -i "CPU die temperature"', { timeout: 5000 }, (error, stdout) => {
          if (!error && stdout) {
            const match = stdout.match(/(\d+\.?\d*)\s*C/);
            if (match) {
              temps.cpu = parseFloat(match[1]);
            }
          }
          resolve(temps);
        });
      } else if (this.platform === 'win32') {
        // Windows - PowerShell CIM with wmic fallback
        exec('powershell -NoProfile -NonInteractive -Command "try { $t = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop; $t[0].CurrentTemperature } catch { Write-Output \'FAIL\' }"',
          { timeout: 8000 }, (error, stdout) => {
          if (!error && stdout && !stdout.includes('FAIL')) {
            const match = stdout.trim().match(/(\d+)/);
            if (match) {
              temps.cpu = (parseInt(match[1]) / 10) - 273.15;
            }
          } else {
            // Fallback: legacy wmic
            exec('wmic /namespace:\\\\root\\wmi PATH MSAcpi_ThermalZoneTemperature get CurrentTemperature', { timeout: 5000 }, (error2, stdout2) => {
              if (!error2 && stdout2) {
                const match = stdout2.match(/(\d+)/);
                if (match) {
                  temps.cpu = (parseInt(match[1]) / 10) - 273.15;
                }
              }
            });
          }
          resolve(temps);
        });
      } else {
        resolve(temps);
      }
    });
  }

  /**
   * Get GPU information
   */
  async getGPUInfo() {
    return new Promise((resolve) => {
      const gpuInfo = { available: false, devices: [] };

      // Try NVIDIA first
      exec('nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>/dev/null', { timeout: 5000 }, (error, stdout) => {
        if (!error && stdout.trim()) {
          gpuInfo.available = true;
          const lines = stdout.trim().split('\n');
          
          for (const line of lines) {
            const parts = line.split(',').map(s => s.trim());
            if (parts.length >= 5) {
              gpuInfo.devices.push({
                name: parts[0],
                type: 'nvidia',
                utilization: parseFloat(parts[1]) || 0,
                memoryUsed: parseInt(parts[2]) * 1024 * 1024, // MB to bytes
                memoryTotal: parseInt(parts[3]) * 1024 * 1024,
                temperature: parseFloat(parts[4]) || null
              });
            }
          }
          resolve(gpuInfo);
        } else {
          // Try AMD ROCm
          exec('rocm-smi --showuse --showmeminfo vram --showtemp 2>/dev/null', { timeout: 5000 }, (err, out) => {
            if (!err && out) {
              gpuInfo.available = true;
              // Parse ROCm output (simplified)
            }
            resolve(gpuInfo);
          });
        }
      });
    });
  }

  /**
   * Get SMART disk health information
   */
  async getSMARTInfo() {
    // Wrap in a hard timeout to prevent hanging forever if smartctl blocks
    const SMART_TIMEOUT_MS = 15000;
    return Promise.race([
      this._getSMARTInfoInner(),
      new Promise(resolve => setTimeout(() => resolve({ available: false, disks: [], timedOut: true }), SMART_TIMEOUT_MS))
    ]);
  }

  async _getSMARTInfoInner() {
    return new Promise((resolve) => {
      const smartInfo = { available: false, disks: [] };

      if (this.platform !== 'win32') {
        // Try smartctl
        exec('smartctl --scan 2>/dev/null', { timeout: 5000 }, (error, stdout) => {
          if (error || !stdout) {
            resolve(smartInfo);
            return;
          }

          smartInfo.available = true;
          const devices = stdout.split('\n').filter(l => l.includes('/dev/'));
          
          const devicesToScan = devices.slice(0, 3); // Limit to 3 devices
          if (devicesToScan.length === 0) {
            resolve(smartInfo);
            return;
          }

          let processed = 0;
          for (const device of devicesToScan) {
            const devPath = device.split(' ')[0];
            exec(`smartctl -H ${devPath} 2>/dev/null`, { timeout: 5000 }, (err, out) => {
              processed++;
              
              if (!err && out) {
                const healthMatch = out.match(/SMART overall-health self-assessment test result: (\w+)/);
                smartInfo.disks.push({
                  device: devPath,
                  health: healthMatch ? healthMatch[1] : 'Unknown',
                  passed: healthMatch ? healthMatch[1] === 'PASSED' : null
                });
              }

              if (processed >= devicesToScan.length) {
                resolve(smartInfo);
              }
            });
          }
        });
      } else {
        // Windows - would need different approach
        resolve(smartInfo);
      }
    });
  }

  /**
   * Get system uptime information
   */
  async getUptimeInfo() {
    const uptimeSeconds = os.uptime();
    const bootTime = new Date(Date.now() - uptimeSeconds * 1000);

    return {
      seconds: uptimeSeconds,
      days: Math.floor(uptimeSeconds / 86400),
      hours: Math.floor((uptimeSeconds % 86400) / 3600),
      minutes: Math.floor((uptimeSeconds % 3600) / 60),
      bootTime: bootTime.toISOString()
    };
  }

  /**
   * Get battery information (for laptops)
   */
  async getBatteryInfo() {
    return new Promise((resolve) => {
      const batteryInfo = { available: false };

      if (this.platform === 'linux') {
        const batteryPath = '/sys/class/power_supply/BAT0';
        if (fs.existsSync(batteryPath)) {
          try {
            batteryInfo.available = true;
            batteryInfo.capacity = parseInt(fs.readFileSync(path.join(batteryPath, 'capacity'), 'utf8')) || 0;
            batteryInfo.status = fs.readFileSync(path.join(batteryPath, 'status'), 'utf8').trim();
            batteryInfo.charging = batteryInfo.status === 'Charging';
          } catch (e) {
            // Ignore
          }
        }
        resolve(batteryInfo);
      } else if (this.platform === 'darwin') {
        exec('pmset -g batt', { timeout: 5000 }, (error, stdout) => {
          if (!error && stdout) {
            const match = stdout.match(/(\d+)%/);
            if (match) {
              batteryInfo.available = true;
              batteryInfo.capacity = parseInt(match[1]);
              batteryInfo.charging = stdout.includes('charging') || stdout.includes('AC attached');
            }
          }
          resolve(batteryInfo);
        });
      } else if (this.platform === 'win32') {
        // Primary: PowerShell CIM (Windows 11 24H2+ compatible)
        exec('powershell -NoProfile -NonInteractive -Command "try { $b = Get-CimInstance Win32_Battery -ErrorAction Stop; Write-Output $b.EstimatedChargeRemaining; Write-Output $b.BatteryStatus } catch { Write-Output \'NOBATT\' }"',
          { timeout: 8000 }, (error, stdout) => {
          if (!error && stdout && !stdout.includes('NOBATT')) {
            const lines = stdout.trim().split('\n');
            if (lines.length >= 1) {
              const charge = parseInt(lines[0]);
              if (!isNaN(charge)) {
                batteryInfo.available = true;
                batteryInfo.capacity = charge;
                // BatteryStatus: 2 = AC, 1 = Discharging
                if (lines.length >= 2) {
                  batteryInfo.charging = parseInt(lines[1]) === 2;
                }
              }
            }
          } else {
            // Fallback: legacy wmic
            exec('WMIC Path Win32_Battery Get EstimatedChargeRemaining', { timeout: 5000 }, (error2, stdout2) => {
              if (!error2 && stdout2) {
                const match = stdout2.match(/(\d+)/);
                if (match) {
                  batteryInfo.available = true;
                  batteryInfo.capacity = parseInt(match[1]);
                }
              }
            });
          }
          resolve(batteryInfo);
        });
      } else {
        resolve(batteryInfo);
      }
    });
  }

  /**
   * Analyze report for risks
   */
  analyzeRisks(report) {
    const risks = [];

    // CPU risks
    if (report.cpu?.usage >= this.thresholds.cpu.critical) {
      risks.push({ type: 'cpu', severity: 'critical', message: `CPU usage critical: ${report.cpu.usage}%` });
    } else if (report.cpu?.usage >= this.thresholds.cpu.warning) {
      risks.push({ type: 'cpu', severity: 'warning', message: `CPU usage high: ${report.cpu.usage}%` });
    }

    // Memory risks
    if (report.memory?.usagePercent >= this.thresholds.memory.critical) {
      risks.push({ type: 'memory', severity: 'critical', message: `Memory usage critical: ${report.memory.usagePercent}%` });
    } else if (report.memory?.usagePercent >= this.thresholds.memory.warning) {
      risks.push({ type: 'memory', severity: 'warning', message: `Memory usage high: ${report.memory.usagePercent}%` });
    }

    // Disk risks
    for (const disk of report.disk || []) {
      if (disk.usagePercent >= this.thresholds.disk.critical) {
        risks.push({ type: 'disk', severity: 'critical', message: `Disk ${disk.mount} critical: ${disk.usagePercent}%` });
      } else if (disk.usagePercent >= this.thresholds.disk.warning) {
        risks.push({ type: 'disk', severity: 'warning', message: `Disk ${disk.mount} high: ${disk.usagePercent}%` });
      }
    }

    // Temperature risks
    if (report.temperature?.cpu >= this.thresholds.temperature.critical) {
      risks.push({ type: 'temperature', severity: 'critical', message: `CPU temp critical: ${report.temperature.cpu}°C` });
    } else if (report.temperature?.cpu >= this.thresholds.temperature.warning) {
      risks.push({ type: 'temperature', severity: 'warning', message: `CPU temp high: ${report.temperature.cpu}°C` });
    }

    // GPU risks
    for (const gpu of report.gpu?.devices || []) {
      if (gpu.temperature >= this.thresholds.gpuTemp.critical) {
        risks.push({ type: 'gpu', severity: 'critical', message: `GPU temp critical: ${gpu.temperature}°C` });
      }
      const gpuMemUsage = (gpu.memoryUsed / gpu.memoryTotal) * 100;
      if (gpuMemUsage >= this.thresholds.gpuMemory.critical) {
        risks.push({ type: 'gpu', severity: 'critical', message: `GPU memory critical: ${gpuMemUsage.toFixed(1)}%` });
      }
    }

    // SMART risks
    for (const disk of report.smart?.disks || []) {
      if (disk.passed === false) {
        risks.push({ type: 'smart', severity: 'critical', message: `Disk ${disk.device} SMART failure` });
      }
    }

    // Battery risks
    if (report.battery?.available && report.battery.capacity < 20 && !report.battery.charging) {
      risks.push({ type: 'battery', severity: 'warning', message: `Battery low: ${report.battery.capacity}%` });
    }

    return risks;
  }

  /**
   * Calculate overall risk level
   */
  calculateRiskLevel(risks) {
    if (risks.some(r => r.severity === 'critical')) {
      return 'critical';
    } else if (risks.some(r => r.severity === 'warning')) {
      return 'warning';
    }
    return 'healthy';
  }

  /**
   * Get last report
   */
  getLastReport() {
    return this.lastReport;
  }

  /**
   * Get health history
   */
  getHistory() {
    return this.healthHistory;
  }

  /**
   * Force immediate report
   */
  async forceReport() {
    return await this.collectAndReport();
  }
}

module.exports = new SystemHealthReporter();
