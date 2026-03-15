/**
 * File Protection Module
 * Prevents deletion/modification of critical agent files via:
 * - Windows: NTFS ACL deny-delete + hidden/system attributes
 * - macOS: chflags uchg (user immutable)
 * - Linux: chattr +i (immutable, requires root)
 * - Cross-platform: fs.watch to detect and alert on changes
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const os = require('os');
const crypto = require('crypto');

class FileProtection {
  constructor(options = {}) {
    this.platform = os.platform();
    this.protectedFiles = [];
    this.watchers = [];
    this.hashes = new Map();
    this.log = options.log || console.log;
    this.onTamper = options.onTamper || (() => {});
    this._checkInterval = null;
  }

  /**
   * Calculate file hash using streaming to avoid reading large files into memory
   */
  _hashFile(fp) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(fp);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex')));
      stream.on('error', reject);
    });
  }

  /**
   * Add files to protection list and apply OS-level protections
   */
  async protect(filePaths) {
    for (const fp of filePaths) {
      if (!fs.existsSync(fp)) continue;
      this.protectedFiles.push(fp);
      // Calculate baseline hash using streaming
      try {
        const hash = await this._hashFile(fp);
        this.hashes.set(fp, hash);
      } catch (e) {}
      // Apply OS protection
      this._applyOsProtection(fp);
      // Watch for changes
      this._watchFile(fp);
    }

    // Periodic integrity check every 30s
    if (!this._checkInterval) {
      this._checkInterval = setInterval(() => this.verifyIntegrity(), 30000);
    }

    this.log(`[FileProtection] Protecting ${this.protectedFiles.length} files`);
  }

  _applyOsProtection(fp) {
    try {
      if (this.platform === 'win32') {
        // Set hidden + system attributes (makes files harder to find/delete)
        try { execSync(`attrib +H +S +R "${fp}"`, { timeout: 3000 }); } catch (e) {}
        // Deny delete for Users group via icacls
        try {
          execSync(`icacls "${fp}" /deny "Users:(D,DC)" /T /C`, { timeout: 5000 });
        } catch (e) {}
        // Also deny for the directory containing the file
        try {
          execSync(`icacls "${path.dirname(fp)}" /deny "Users:(D,DC)" /T /C`, { timeout: 5000 });
        } catch (e) {}
      } else if (this.platform === 'darwin') {
        // Set user immutable flag (prevents deletion even by file owner; requires sudo to remove)
        try { execSync(`chflags uchg "${fp}"`, { timeout: 3000 }); } catch (e) {}
      } else if (this.platform === 'linux') {
        // Set immutable attribute (requires root)
        try { execSync(`chattr +i "${fp}" 2>/dev/null`, { timeout: 3000 }); } catch (e) {}
        // Fallback: make read-only
        try { fs.chmodSync(fp, 0o444); } catch (e) {}
      }
    } catch (e) {
      this.log(`[FileProtection] OS protection failed for ${fp}: ${e.message}`);
    }
  }

  _watchFile(fp) {
    try {
      const watcher = fs.watch(fp, (eventType) => {
        if (eventType === 'rename' || eventType === 'change') {
          this.log(`[FileProtection] ⚠️ Protected file event: ${eventType} on ${fp}`);
          // Verify hash asynchronously
          const expected = this.hashes.get(fp);
          if (expected) {
            this._hashFile(fp).then(current => {
              if (current !== expected) {
                this.log(`[FileProtection] ❌ TAMPER DETECTED: ${fp}`);
                this.onTamper({ file: fp, expected, actual: current, event: eventType });
              }
            }).catch(() => {
              // File may have been deleted
              this.log(`[FileProtection] ❌ FILE DELETED: ${fp}`);
              this.onTamper({ file: fp, expected, actual: null, event: 'deleted' });
            });
          }
        }
      });
      watcher.on('error', (err) => {
        this.log(`[FileProtection] Watcher error on ${fp}: ${err.message}`);
      });
      this.watchers.push(watcher);
    } catch (e) {
      // File might not support watching
    }
  }

  /**
   * Periodic integrity verification
   */
  async verifyIntegrity() {
    const tampered = [];
    for (const [fp, expected] of this.hashes.entries()) {
      try {
        if (!fs.existsSync(fp)) {
          tampered.push({ file: fp, issue: 'missing' });
          continue;
        }
        const current = await this._hashFile(fp);
        if (current !== expected) {
          tampered.push({ file: fp, issue: 'modified', expected, actual: current });
        }
      } catch (e) {
        tampered.push({ file: fp, issue: 'unreadable', error: e.message });
      }
    }
    if (tampered.length > 0) {
      this.log(`[FileProtection] Integrity check found ${tampered.length} issues`);
      this.onTamper({ multiple: true, issues: tampered });
    }
    return tampered;
  }

  /**
   * Protect the installation directory from deletion
   */
  protectInstallDir(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) return;
    try {
      if (this.platform === 'win32') {
        // Deny delete on the entire installation directory for Users
        execSync(`icacls "${dirPath}" /deny "Users:(D,DC)" /T /C`, { timeout: 10000 });
        this.log(`[FileProtection] Install dir protected: ${dirPath}`);
      } else if (this.platform === 'darwin') {
        // Make directory sticky + user immutable
        try { execSync(`chflags uchg "${dirPath}"`, { timeout: 3000 }); } catch (e) {}
      } else if (this.platform === 'linux') {
        try { execSync(`chattr +i "${dirPath}" 2>/dev/null`, { timeout: 3000 }); } catch (e) {}
      }
    } catch (e) {
      this.log(`[FileProtection] Dir protection failed: ${e.message}`);
    }
  }

  /**
   * Clean up watchers on shutdown
   */
  destroy() {
    if (this._checkInterval) { clearInterval(this._checkInterval); this._checkInterval = null; }
    for (const w of this.watchers) {
      try { w.close(); } catch (e) {}
    }
    this.watchers = [];
  }
}

module.exports = FileProtection;
