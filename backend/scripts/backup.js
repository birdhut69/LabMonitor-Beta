/**
 * MongoDB Backup Script
 * Automated backup with retention policy
 */

const { exec } = require('child_process');
const { promisify } = require('util');
const fs = require('fs').promises;
const path = require('path');
const config = require('../config');

const execAsync = promisify(exec);

// Backup configuration
const BACKUP_DIR = process.env.BACKUP_DIR || './backups';
const RETENTION_DAYS = parseInt(process.env.BACKUP_RETENTION_DAYS) || 30;
const MONGODB_URI = config.database.uri;

/**
 * Create a MongoDB backup using mongodump
 */
async function createBackup() {
  try {
    console.log('🔄 Starting MongoDB backup...');
    
    // Create backup directory if it doesn't exist
    await fs.mkdir(BACKUP_DIR, { recursive: true });
    
    // Generate backup filename with timestamp
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupName = `backup-${timestamp}`;
    const backupPath = path.join(BACKUP_DIR, backupName);
    
    // Parse MongoDB URI for database name
    const dbName = MONGODB_URI.split('/').pop().split('?')[0];
    
    // Execute mongodump
    const command = `mongodump --uri="${MONGODB_URI}" --out="${backupPath}" --gzip`;
    
    console.log(`📦 Creating backup: ${backupName}`);
    await execAsync(command);
    
    // Get backup size (cross-platform: use Node.js fs instead of Unix `du`)
    let size = 'unknown';
    try {
      const getDirSize = async (dir) => {
        let total = 0;
        const entries = await fsp.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            total += await getDirSize(fullPath);
          } else {
            const stat = await fsp.stat(fullPath);
            total += stat.size;
          }
        }
        return total;
      };
      const fsp = require('fs').promises;
      const totalBytes = await getDirSize(backupPath);
      if (totalBytes >= 1024 * 1024 * 1024) size = (totalBytes / (1024 * 1024 * 1024)).toFixed(1) + 'G';
      else if (totalBytes >= 1024 * 1024) size = (totalBytes / (1024 * 1024)).toFixed(1) + 'M';
      else if (totalBytes >= 1024) size = (totalBytes / 1024).toFixed(0) + 'K';
      else size = totalBytes + 'B';
    } catch (e) {
      console.warn('Could not calculate backup size:', e.message);
    }
    
    console.log(`✅ Backup completed successfully: ${backupName} (${size})`);
    
    // Create metadata file
    const metadata = {
      timestamp: new Date().toISOString(),
      database: dbName,
      size: size,
      path: backupPath,
      mongoVersion: await getMongoVersion()
    };
    
    await fs.writeFile(
      path.join(backupPath, 'metadata.json'),
      JSON.stringify(metadata, null, 2)
    );
    
    return {
      success: true,
      backup: backupName,
      path: backupPath,
      size
    };
  } catch (error) {
    console.error('❌ Backup failed:', error.message);
    throw error;
  }
}

/**
 * Restore a MongoDB backup using mongorestore
 */
async function restoreBackup(backupName) {
  try {
    console.log(`🔄 Restoring backup: ${backupName}...`);
    
    const backupPath = path.join(BACKUP_DIR, backupName);
    
    // Check if backup exists
    try {
      await fs.access(backupPath);
    } catch (error) {
      throw new Error(`Backup not found: ${backupName}`);
    }
    
    // Parse MongoDB URI for database name
    const dbName = MONGODB_URI.split('/').pop().split('?')[0];
    const dbBackupPath = path.join(backupPath, dbName);
    
    // Execute mongorestore (with --drop to replace existing data)
    const command = `mongorestore --uri="${MONGODB_URI}" --gzip --drop "${dbBackupPath}"`;
    
    console.log('📥 Restoring database...');
    await execAsync(command);
    
    console.log(`✅ Restore completed successfully: ${backupName}`);
    
    return {
      success: true,
      backup: backupName
    };
  } catch (error) {
    console.error('❌ Restore failed:', error.message);
    throw error;
  }
}

/**
 * List all available backups
 */
async function listBackups() {
  try {
    const files = await fs.readdir(BACKUP_DIR);
    
    const backups = [];
    
    for (const file of files) {
      if (file.startsWith('backup-')) {
        const backupPath = path.join(BACKUP_DIR, file);
        const metadataPath = path.join(backupPath, 'metadata.json');
        
        try {
          const metadata = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
          backups.push({
            name: file,
            ...metadata
          });
        } catch (error) {
          // No metadata, get basic info
          const stats = await fs.stat(backupPath);
          backups.push({
            name: file,
            timestamp: stats.mtime.toISOString(),
            path: backupPath
          });
        }
      }
    }
    
    // Sort by timestamp (newest first)
    backups.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    
    return backups;
  } catch (error) {
    console.error('❌ Failed to list backups:', error.message);
    return [];
  }
}

/**
 * Clean up old backups according to retention policy
 */
async function cleanupOldBackups() {
  try {
    console.log('🧹 Cleaning up old backups...');
    
    const backups = await listBackups();
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - RETENTION_DAYS);
    
    let deletedCount = 0;
    
    for (const backup of backups) {
      const backupDate = new Date(backup.timestamp);
      
      if (backupDate < cutoffDate) {
        console.log(`🗑️  Deleting old backup: ${backup.name} (${backup.timestamp})`);
        const backupPath = path.join(BACKUP_DIR, backup.name);
        await fs.rm(backupPath, { recursive: true, force: true });
        deletedCount++;
      }
    }
    
    if (deletedCount > 0) {
      console.log(`✅ Cleaned up ${deletedCount} old backup(s)`);
    } else {
      console.log('✅ No old backups to clean up');
    }
    
    return {
      success: true,
      deletedCount
    };
  } catch (error) {
    console.error('❌ Cleanup failed:', error.message);
    throw error;
  }
}

/**
 * Get MongoDB version
 */
async function getMongoVersion() {
  try {
    const { stdout } = await execAsync('mongod --version');
    const match = stdout.match(/db version v([\d.]+)/);
    return match ? match[1] : 'unknown';
  } catch (error) {
    return 'unknown';
  }
}

/**
 * Verify backup integrity
 */
async function verifyBackup(backupName) {
  try {
    const backupPath = path.join(BACKUP_DIR, backupName);
    
    // Check if backup directory exists and is not empty
    const files = await fs.readdir(backupPath);
    
    if (files.length === 0) {
      return {
        valid: false,
        error: 'Backup directory is empty'
      };
    }
    
    // Check for metadata
    const metadataPath = path.join(backupPath, 'metadata.json');
    try {
      await fs.access(metadataPath);
    } catch (error) {
      return {
        valid: false,
        error: 'Missing metadata file'
      };
    }
    
    return {
      valid: true,
      backup: backupName
    };
  } catch (error) {
    return {
      valid: false,
      error: error.message
    };
  }
}

// CLI mode
if (require.main === module) {
  const command = process.argv[2];
  
  (async () => {
    try {
      switch (command) {
        case 'create':
          await createBackup();
          break;
          
        case 'restore':
          const backupName = process.argv[3];
          if (!backupName) {
            console.error('❌ Please provide backup name');
            process.exit(1);
          }
          await restoreBackup(backupName);
          break;
          
        case 'list':
          const backups = await listBackups();
          console.log('\n📋 Available backups:');
          backups.forEach(backup => {
            console.log(`  - ${backup.name} (${backup.timestamp})${backup.size ? ` - ${backup.size}` : ''}`);
          });
          console.log('');
          break;
          
        case 'cleanup':
          await cleanupOldBackups();
          break;
          
        case 'verify':
          const verifyBackupName = process.argv[3];
          if (!verifyBackupName) {
            console.error('❌ Please provide backup name');
            process.exit(1);
          }
          const result = await verifyBackup(verifyBackupName);
          if (result.valid) {
            console.log(`✅ Backup is valid: ${verifyBackupName}`);
          } else {
            console.error(`❌ Backup is invalid: ${result.error}`);
            process.exit(1);
          }
          break;
          
        default:
          console.log('Usage:');
          console.log('  node backup.js create          - Create a new backup');
          console.log('  node backup.js restore <name>  - Restore a backup');
          console.log('  node backup.js list            - List all backups');
          console.log('  node backup.js cleanup         - Remove old backups');
          console.log('  node backup.js verify <name>   - Verify backup integrity');
      }
    } catch (error) {
      console.error('❌ Error:', error.message);
      process.exit(1);
    }
  })();
}

module.exports = {
  createBackup,
  restoreBackup,
  listBackups,
  cleanupOldBackups,
  verifyBackup
};
