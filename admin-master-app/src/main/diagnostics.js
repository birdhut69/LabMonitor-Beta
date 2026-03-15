/**
 * Icywall LockStep — Diagnostics Export
 *
 * Creates a ZIP bundle of logs, configuration, system info, and
 * service status for troubleshooting. Secrets are scrubbed.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const archiver = require('archiver');
const { getLogDirectory, getRecentLogs } = require('./logger');

/**
 * Scrub secrets from text (JWT, passwords, keys)
 */
function scrubSecrets(text) {
  return text
    .replace(/(JWT_SECRET|SESSION_SECRET|ENCRYPTION_KEY|password|secret|token)=([^\n\r]+)/gi,
      '$1=***REDACTED***')
    .replace(/(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,
      '***JWT_REDACTED***');
}

/**
 * Export diagnostics bundle as a ZIP file
 * @param {object} opts
 * @param {string} opts.outputPath - Where to write the ZIP
 * @param {object} opts.processManager - ProcessManager instance
 * @param {object} opts.healthMonitor - HealthMonitor instance
 * @returns {Promise<string>} Path to the created ZIP
 */
async function exportDiagnostics({ outputPath, processManager, healthMonitor }) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const zipPath = outputPath || path.join(os.tmpdir(), `icywall-lockstep-diagnostics-${timestamp}.zip`);

  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const archive = archiver('zip', { zlib: { level: 9 } });

    output.on('close', () => resolve(zipPath));
    archive.on('error', reject);
    archive.pipe(output);

    // 1. System info
    const sysInfo = {
      timestamp: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      electronVersion: process.versions.electron || 'N/A',
      hostname: os.hostname(),
      cpus: os.cpus().length,
      totalMemory: `${Math.round(os.totalmem() / 1024 / 1024)} MB`,
      freeMemory: `${Math.round(os.freemem() / 1024 / 1024)} MB`,
      uptime: `${Math.round(os.uptime() / 3600)} hours`,
      networkInterfaces: os.networkInterfaces(),
    };
    archive.append(JSON.stringify(sysInfo, null, 2), { name: 'system-info.json' });

    // 2. Service status
    if (processManager) {
      archive.append(JSON.stringify(processManager.getStatus(), null, 2), { name: 'service-status.json' });
    }

    // 3. Health status
    if (healthMonitor) {
      archive.append(JSON.stringify(healthMonitor.getLastHealth(), null, 2), { name: 'health-status.json' });
    }

    // 4. Recent logs from ring buffer
    const recentLogs = getRecentLogs(2000);
    archive.append(JSON.stringify(recentLogs, null, 2), { name: 'recent-logs.json' });

    // 5. Log files
    const logDir = getLogDirectory();
    if (fs.existsSync(logDir)) {
      const logFiles = fs.readdirSync(logDir).filter(f => f.endsWith('.log'));
      for (const file of logFiles) {
        const content = fs.readFileSync(path.join(logDir, file), 'utf-8');
        archive.append(scrubSecrets(content), { name: `logs/${file}` });
      }
    }

    // 6. Backend .env (scrubbed)
    const backendDir = processManager?.backendDir;
    if (backendDir) {
      const envPath = path.join(backendDir, '.env');
      if (fs.existsSync(envPath)) {
        const content = fs.readFileSync(envPath, 'utf-8');
        archive.append(scrubSecrets(content), { name: 'backend-env-scrubbed.txt' });
      }
    }

    // 7. Backend package.json (version info)
    if (backendDir) {
      const pkgPath = path.join(backendDir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        archive.file(pkgPath, { name: 'backend-package.json' });
      }
    }

    archive.finalize();
  });
}

module.exports = { exportDiagnostics, scrubSecrets };
