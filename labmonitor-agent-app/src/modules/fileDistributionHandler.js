/**
 * File Distribution Handler Module
 * Handles receiving and managing distributed files from the server
 * Supports downloads, verification, scheduling, and automated execution
 */

const { EventEmitter } = require('events');
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const { exec, spawn } = require('child_process');
const os = require('os');

class FileDistributionHandler extends EventEmitter {
  constructor() {
    super();
    this.platform = os.platform();
    this.baseDownloadDir = path.join(os.homedir(), '.labmonitor', 'downloads');
    this.tempDir = path.join(os.tmpdir(), 'labmonitor-dist');
    this.activeDownloads = new Map();
    this.completedDownloads = new Map();
    this.scheduledTasks = new Map();
    this.downloadQueue = [];
    this.maxConcurrentDownloads = 3;
    this.currentDownloads = 0;
    
    // Ensure directories exist
    this.ensureDirectories();
  }

  /**
   * Ensure required directories exist
   */
  async ensureDirectories() {
    try {
      await fs.mkdir(this.baseDownloadDir, { recursive: true });
      await fs.mkdir(this.tempDir, { recursive: true });
    } catch (error) {
      console.error('[FileDistribution] Failed to create directories:', error);
    }
  }

  /**
   * Handle incoming distribution command from server
   */
  async handleDistribution(command) {
    const { distributionId, files, options = {} } = command;

    console.log(`[FileDistribution] Received distribution ${distributionId} with ${files?.length || 0} files`);

    if (!files || files.length === 0) {
      this.emit('error', { distributionId, error: 'No files in distribution' });
      return { success: false, error: 'No files in distribution' };
    }

    const results = {
      distributionId,
      files: [],
      success: true,
      startedAt: new Date().toISOString()
    };

    // Process each file
    for (const file of files) {
      try {
        const result = await this.processFile(distributionId, file, options);
        results.files.push(result);
      } catch (error) {
        results.files.push({
          fileName: file.fileName,
          success: false,
          error: error.message
        });
        results.success = false;
      }
    }

    results.completedAt = new Date().toISOString();

    // Store completion record
    this.completedDownloads.set(distributionId, results);

    // Clean up old completed records
    this.cleanupCompletedRecords();

    this.emit('distributionComplete', results);
    return results;
  }

  /**
   * Process a single file in the distribution
   */
  async processFile(distributionId, file, options) {
    const { 
      fileName, 
      downloadUrl, 
      checksum, 
      checksumAlgorithm = 'sha256',
      targetPath,
      overwrite = true,
      executeAfterDownload = false,
      executeArgs = [],
      permissions
    } = file;

    const downloadId = `${distributionId}-${fileName}`;
    
    console.log(`[FileDistribution] Processing file: ${fileName}`);

    // Determine target location
    let finalPath = targetPath;
    if (!finalPath) {
      finalPath = path.join(this.baseDownloadDir, distributionId, fileName);
    } else {
      // Resolve environment variables and special paths
      finalPath = this.resolveTargetPath(finalPath, fileName);
    }

    // Create target directory
    await fs.mkdir(path.dirname(finalPath), { recursive: true });

    // Check if file exists
    if (!overwrite) {
      try {
        await fs.access(finalPath);
        console.log(`[FileDistribution] File exists, skipping: ${fileName}`);
        return { fileName, success: true, skipped: true, path: finalPath };
      } catch (e) {
        // File doesn't exist, proceed
      }
    }

    // Track download
    this.activeDownloads.set(downloadId, {
      fileName,
      distributionId,
      progress: 0,
      startedAt: Date.now()
    });

    this.emit('downloadStarted', { distributionId, fileName });

    try {
      // Download to temp file first
      const tempPath = path.join(this.tempDir, `${downloadId}-${Date.now()}`);
      await this.downloadFile(downloadUrl, tempPath, (progress) => {
        const download = this.activeDownloads.get(downloadId);
        if (download) {
          download.progress = progress;
          this.emit('downloadProgress', { distributionId, fileName, progress });
        }
      });

      // Verify checksum if provided
      if (checksum) {
        const isValid = await this.verifyChecksum(tempPath, checksum, checksumAlgorithm);
        if (!isValid) {
          await fs.unlink(tempPath);
          throw new Error('Checksum verification failed');
        }
        console.log(`[FileDistribution] Checksum verified: ${fileName}`);
      }

      // Move to final location (fall back to copy+delete for cross-volume moves)
      try {
        await fs.rename(tempPath, finalPath);
      } catch (renameErr) {
        if (renameErr.code === 'EXDEV') {
          await fs.copyFile(tempPath, finalPath);
          await fs.unlink(tempPath);
        } else {
          throw renameErr;
        }
      }

      // Set permissions if specified
      if (permissions && this.platform !== 'win32') {
        await fs.chmod(finalPath, permissions);
      }

      // Execute if requested
      let executeResult = null;
      if (executeAfterDownload) {
        executeResult = await this.executeFile(finalPath, executeArgs, options);
      }

      this.activeDownloads.delete(downloadId);

      const result = {
        fileName,
        success: true,
        path: finalPath,
        size: (await fs.stat(finalPath)).size,
        checksumVerified: !!checksum,
        executed: executeAfterDownload,
        executeResult
      };

      this.emit('downloadComplete', { distributionId, ...result });
      return result;

    } catch (error) {
      this.activeDownloads.delete(downloadId);
      console.error(`[FileDistribution] Failed to process ${fileName}:`, error);
      throw error;
    }
  }

  /**
   * Download a file from URL
   * @param {string} url - Download URL
   * @param {string} destPath - Destination path
   * @param {Function} onProgress - Progress callback
   * @param {number} _redirectCount - Internal redirect counter (do not set manually)
   */
  downloadFile(url, destPath, onProgress, _redirectCount = 0, _downloadId = null) {
    const MAX_REDIRECTS = 5;
    return new Promise((resolve, reject) => {
      if (_redirectCount > MAX_REDIRECTS) {
        return reject(new Error(`Too many redirects (max ${MAX_REDIRECTS})`));
      }
      const file = fsSync.createWriteStream(destPath);
      const isHttps = url.startsWith('https');
      const protocol = isHttps ? https : http;
      let settled = false;
      const settle = (fn, val) => { if (!settled) { settled = true; fn(val); } };

      // Build request options — support TLS bypass for self-signed certs
      const reqUrl = new URL(url);
      const reqOpts = {
        hostname: reqUrl.hostname,
        port: reqUrl.port || (isHttps ? 443 : 80),
        path: reqUrl.pathname + reqUrl.search,
        headers: { 'User-Agent': 'LabMonitor-Agent' }
      };
      if (isHttps && this.allowInsecureTLS) {
        reqOpts.rejectUnauthorized = false;
      }

      const request = protocol.get(reqOpts, (response) => {
        // Handle redirects — wait for file.close() callback before unlinking (Windows EBUSY fix)
        if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          response.resume(); // Drain the response
          file.close(() => {
            try { fsSync.unlinkSync(destPath); } catch (e) {}
            this.downloadFile(response.headers.location, destPath, onProgress, _redirectCount + 1, _downloadId)
              .then(r => settle(resolve, r))
              .catch(e => settle(reject, e));
          });
          return;
        }

        if (response.statusCode !== 200) {
          response.resume();
          file.close(() => {
            try { fsSync.unlinkSync(destPath); } catch (e) {}
            settle(reject, new Error(`HTTP ${response.statusCode}`));
          });
          return;
        }

        const totalSize = parseInt(response.headers['content-length'], 10) || 0;
        let downloadedSize = 0;

        response.on('data', (chunk) => {
          downloadedSize += chunk.length;
          if (totalSize > 0 && onProgress) {
            onProgress(Math.round((downloadedSize / totalSize) * 100));
          }
        });

        response.pipe(file);

        file.on('finish', () => {
          file.close(() => settle(resolve, destPath));
        });
      });

      // Track the request so cancelDownload() can actually abort it
      if (_downloadId) {
        const dl = this.activeDownloads.get(_downloadId);
        if (dl) dl._request = request;
      }

      request.on('error', (error) => {
        file.close(() => {
          fs.unlink(destPath).catch(() => {});
          settle(reject, error);
        });
      });

      request.setTimeout(300000, () => { // 5 minute timeout
        request.destroy();
        file.close(() => {
          fs.unlink(destPath).catch(() => {});
          settle(reject, new Error('Download timeout'));
        });
      });
    });
  }

  /**
   * Verify file checksum
   */
  async verifyChecksum(filePath, expectedChecksum, algorithm = 'sha256') {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash(algorithm);
      const stream = fsSync.createReadStream(filePath);

      stream.on('data', (data) => hash.update(data));
      stream.on('end', () => {
        const computed = hash.digest('hex');
        resolve(computed.toLowerCase() === expectedChecksum.toLowerCase());
      });
      stream.on('error', reject);
    });
  }

  /**
   * Execute a downloaded file
   * Only files within the managed download/temp directories are allowed.
   */
  async executeFile(filePath, args = [], options = {}) {
    // Security: validate filePath is within managed directories to prevent arbitrary execution
    const resolvedPath = path.resolve(filePath);
    const allowedDirs = [
      path.resolve(this.baseDownloadDir),
      path.resolve(this.tempDir)
    ];
    const isAllowed = allowedDirs.some(dir => resolvedPath.startsWith(dir + path.sep) || resolvedPath === dir);
    if (!isAllowed) {
      throw new Error(`[FileDistribution] Execution denied: path outside managed directories: ${filePath}`);
    }
    // Verify file exists before attempting execution
    try {
      await fs.access(resolvedPath);
    } catch (e) {
      throw new Error(`[FileDistribution] File not found: ${resolvedPath}`);
    }

    return new Promise((resolve, reject) => {
      console.log(`[FileDistribution] Executing: ${resolvedPath}`);
      
      const { 
        timeout = 300000, // 5 minutes default
        shell = false,
        waitForExit = true,
        runAsAdmin = false 
      } = options;

      let command;
      let execArgs;

      // Determine execution method based on file type and platform
      const ext = path.extname(filePath).toLowerCase();

      if (this.platform === 'win32') {
        if (ext === '.msi') {
          command = 'msiexec';
          execArgs = ['/i', filePath, '/quiet', '/norestart', ...args];
        } else if (ext === '.exe') {
          command = filePath;
          execArgs = args;
        } else if (ext === '.bat' || ext === '.cmd') {
          command = 'cmd';
          execArgs = ['/c', filePath, ...args];
        } else if (ext === '.ps1') {
          command = 'powershell';
          execArgs = ['-ExecutionPolicy', 'Bypass', '-File', filePath, ...args];
        } else {
          command = filePath;
          execArgs = args;
        }
      } else {
        // Unix-like systems
        if (ext === '.sh') {
          command = '/bin/bash';
          execArgs = [filePath, ...args];
        } else if (ext === '.pkg' && this.platform === 'darwin') {
          command = 'installer';
          execArgs = ['-pkg', filePath, '-target', '/', ...args];
        } else if (ext === '.deb') {
          command = 'dpkg';
          execArgs = ['-i', filePath];
        } else if (ext === '.rpm') {
          command = 'rpm';
          execArgs = ['-i', filePath];
        } else {
          // Make executable and run directly
          try {
            fsSync.chmodSync(filePath, '755');
          } catch (e) {
            console.warn('[FileDistribution] Could not set executable permission:', e.message);
          }
          command = filePath;
          execArgs = args;
        }
      }

      if (!waitForExit) {
        // Spawn and detach
        const child = spawn(command, execArgs, {
          detached: true,
          stdio: 'ignore',
          shell
        });
        child.unref();
        resolve({ executed: true, detached: true, pid: child.pid });
        return;
      }

      // Execute and wait for completion
      const child = spawn(command, execArgs, { shell, timeout });
      
      let stdout = '';
      let stderr = '';

      if (child.stdout) {
        child.stdout.on('data', (data) => { stdout += data.toString(); });
      }
      if (child.stderr) {
        child.stderr.on('data', (data) => { stderr += data.toString(); });
      }

      child.on('close', (code) => {
        resolve({
          executed: true,
          exitCode: code,
          success: code === 0,
          stdout: stdout.substring(0, 5000), // Limit output size
          stderr: stderr.substring(0, 5000)
        });
      });

      child.on('error', (error) => {
        reject(new Error(`Execution failed: ${error.message}`));
      });
    });
  }

  /**
   * Resolve target path with variable substitution
   */
  resolveTargetPath(targetPath, fileName) {
    let resolved = targetPath;

    // Environment variable expansion
    resolved = resolved.replace(/%([^%]+)%/g, (_, varName) => process.env[varName] || '');
    resolved = resolved.replace(/\$\{([^}]+)\}/g, (_, varName) => process.env[varName] || '');
    resolved = resolved.replace(/\$([A-Z_]+)/g, (_, varName) => process.env[varName] || '');

    // Special path variables
    const specialPaths = {
      '{DESKTOP}': path.join(os.homedir(), 'Desktop'),
      '{DOCUMENTS}': path.join(os.homedir(), 'Documents'),
      '{DOWNLOADS}': path.join(os.homedir(), 'Downloads'),
      '{HOME}': os.homedir(),
      '{TEMP}': os.tmpdir(),
      '{APPDATA}': process.env.APPDATA || path.join(os.homedir(), '.config'),
      '{PROGRAMFILES}': process.env.PROGRAMFILES || '/usr/local',
      '{PROGRAMDATA}': process.env.PROGRAMDATA || '/var/lib'
    };

    for (const [placeholder, realPath] of Object.entries(specialPaths)) {
      resolved = resolved.replace(new RegExp(placeholder.replace(/[{}]/g, '\\$&'), 'gi'), realPath);
    }

    // If path doesn't include filename, append it
    if (!path.extname(resolved) && fileName) {
      resolved = path.join(resolved, fileName);
    }

    return path.resolve(resolved);
  }

  /**
   * Cancel an active download
   */
  async cancelDownload(downloadId) {
    const download = this.activeDownloads.get(downloadId);
    if (download) {
      // Note: Would need to track request objects to actually cancel HTTP requests
      this.activeDownloads.delete(downloadId);
      this.emit('downloadCancelled', { downloadId });
      return true;
    }
    return false;
  }

  /**
   * Get status of all downloads
   */
  getStatus() {
    return {
      active: Array.from(this.activeDownloads.entries()).map(([id, download]) => ({
        id,
        ...download
      })),
      completed: Array.from(this.completedDownloads.entries()).map(([id, result]) => ({
        id,
        ...result
      })),
      queueLength: this.downloadQueue.length
    };
  }

  /**
   * Clean up old completed records
   */
  cleanupCompletedRecords() {
    const maxRecords = 100;
    const maxAge = 24 * 60 * 60 * 1000; // 24 hours
    const now = Date.now();

    for (const [id, record] of this.completedDownloads) {
      if (new Date(record.completedAt).getTime() + maxAge < now) {
        this.completedDownloads.delete(id);
      }
    }

    // If still too many, remove oldest
    if (this.completedDownloads.size > maxRecords) {
      const sorted = [...this.completedDownloads.entries()]
        .sort((a, b) => new Date(a[1].completedAt) - new Date(b[1].completedAt));
      
      for (let i = 0; i < sorted.length - maxRecords; i++) {
        this.completedDownloads.delete(sorted[i][0]);
      }
    }
  }

  /**
   * Schedule a distribution for later
   */
  scheduleDistribution(distributionId, command, scheduleTime) {
    const now = Date.now();
    const scheduleDate = new Date(scheduleTime);
    const delay = scheduleDate.getTime() - now;

    if (delay <= 0) {
      // Execute immediately
      return this.handleDistribution(command);
    }

    console.log(`[FileDistribution] Scheduled distribution ${distributionId} for ${scheduleDate.toISOString()}`);

    const timeoutId = setTimeout(() => {
      this.handleDistribution(command);
      this.scheduledTasks.delete(distributionId);
    }, delay);

    this.scheduledTasks.set(distributionId, {
      timeoutId,
      scheduledFor: scheduleDate.toISOString(),
      command
    });

    this.emit('distributionScheduled', { distributionId, scheduledFor: scheduleDate.toISOString() });

    return { scheduled: true, scheduledFor: scheduleDate.toISOString() };
  }

  /**
   * Cancel a scheduled distribution
   */
  cancelScheduled(distributionId) {
    const task = this.scheduledTasks.get(distributionId);
    if (task) {
      clearTimeout(task.timeoutId);
      this.scheduledTasks.delete(distributionId);
      this.emit('distributionCancelled', { distributionId });
      return true;
    }
    return false;
  }

  /**
   * List files in a distribution directory
   */
  async listDistributionFiles(distributionId) {
    const dirPath = path.join(this.baseDownloadDir, distributionId);
    
    try {
      const files = await fs.readdir(dirPath);
      const fileDetails = [];

      for (const file of files) {
        const filePath = path.join(dirPath, file);
        const stats = await fs.stat(filePath);
        fileDetails.push({
          name: file,
          path: filePath,
          size: stats.size,
          modified: stats.mtime.toISOString()
        });
      }

      return fileDetails;
    } catch (error) {
      if (error.code === 'ENOENT') {
        return [];
      }
      throw error;
    }
  }

  /**
   * Delete distribution files
   */
  async deleteDistributionFiles(distributionId, deleteRecord = true) {
    const dirPath = path.join(this.baseDownloadDir, distributionId);
    
    try {
      await fs.rm(dirPath, { recursive: true, force: true });
      
      if (deleteRecord) {
        this.completedDownloads.delete(distributionId);
      }

      this.emit('distributionDeleted', { distributionId });
      return true;
    } catch (error) {
      console.error(`[FileDistribution] Failed to delete distribution ${distributionId}:`, error);
      return false;
    }
  }

  /**
   * Get storage usage
   */
  async getStorageUsage() {
    try {
      let totalSize = 0;
      let fileCount = 0;

      const walkDir = async (dir) => {
        try {
          const entries = await fs.readdir(dir, { withFileTypes: true });
          for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              await walkDir(fullPath);
            } else {
              const stats = await fs.stat(fullPath);
              totalSize += stats.size;
              fileCount++;
            }
          }
        } catch (e) {
          // Directory doesn't exist or inaccessible
        }
      };

      await walkDir(this.baseDownloadDir);

      return {
        totalBytes: totalSize,
        totalMB: Math.round(totalSize / 1024 / 1024 * 100) / 100,
        fileCount,
        basePath: this.baseDownloadDir
      };
    } catch (error) {
      console.error('[FileDistribution] Failed to get storage usage:', error);
      return { totalBytes: 0, totalMB: 0, fileCount: 0, basePath: this.baseDownloadDir };
    }
  }

  /**
   * Cleanup old files based on age
   */
  async cleanupOldFiles(maxAgeDays = 7) {
    const maxAge = maxAgeDays * 24 * 60 * 60 * 1000;
    const now = Date.now();
    let cleanedCount = 0;
    let cleanedSize = 0;

    try {
      const distributions = await fs.readdir(this.baseDownloadDir);

      for (const distId of distributions) {
        const distPath = path.join(this.baseDownloadDir, distId);
        const stats = await fs.stat(distPath);

        if (stats.mtime.getTime() + maxAge < now) {
          const usage = await this.getDirectorySize(distPath);
          await fs.rm(distPath, { recursive: true, force: true });
          cleanedCount++;
          cleanedSize += usage;
          console.log(`[FileDistribution] Cleaned up old distribution: ${distId}`);
        }
      }
    } catch (error) {
      console.error('[FileDistribution] Cleanup error:', error);
    }

    return { cleanedCount, cleanedBytes: cleanedSize };
  }

  /**
   * Get directory size
   */
  async getDirectorySize(dirPath) {
    let size = 0;
    
    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
          size += await this.getDirectorySize(fullPath);
        } else {
          const stats = await fs.stat(fullPath);
          size += stats.size;
        }
      }
    } catch (e) {
      // Ignore errors
    }

    return size;
  }
}

module.exports = new FileDistributionHandler();
