/**
 * Updates Module
 * 
 * Handles Electron auto-updater setup and IPC channels for
 * triggering/checking updates from the renderer process.
 * 
 * @module modules/updates
 */

let autoUpdater = null;

/**
 * Initialize the updates module.
 * @param {Object} ctx - AgentContext
 */
function init(ctx) {
  try {
    const { autoUpdater: updater } = require('electron-updater');
    autoUpdater = updater;

    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('update-available', (info) => {
      ctx.logToFile(`Update available: ${info.version}`);
      if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
        ctx.mainWindow.webContents.send('update-available', info);
      }
    });

    autoUpdater.on('update-not-available', () => {
      ctx.logToFile('No update available');
      if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
        ctx.mainWindow.webContents.send('update-not-available');
      }
    });

    autoUpdater.on('download-progress', (progress) => {
      if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
        ctx.mainWindow.webContents.send('update-download-progress', progress);
      }
    });

    autoUpdater.on('update-downloaded', (info) => {
      ctx.logToFile(`Update downloaded: ${info.version}`);
      // SHA256 verification: check downloaded files if hashes available
      try {
        const crypto = require('crypto');
        const path = require('path');
        const fs = require('fs');
        const cacheDir = autoUpdater.app ? autoUpdater.app.getPath('userData') : '';
        if (info.files && info.files.length > 0 && info.sha256) {
          const filePath = path.join(cacheDir, 'pending', info.files[0].url.split('/').pop());
          if (fs.existsSync(filePath)) {
            const actual = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
            if (actual.toLowerCase() !== info.sha256.toLowerCase()) {
              ctx.logToFile(`⚠️ Update SHA256 mismatch! Expected: ${info.sha256}, Got: ${actual}`);
            } else {
              ctx.logToFile('✅ Update SHA256 verified');
            }
          }
        }
      } catch (e) {
        ctx.logToFile(`Update hash verification skipped: ${e?.message || e}`);
      }
      if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
        ctx.mainWindow.webContents.send('update-downloaded', info);
      }
    });

    autoUpdater.on('error', (err) => {
      ctx.logToFile(`Update error: ${err?.message || err}`);
    });

    // Register IPC handlers
    registerIpcHandlers(ctx);

    ctx.logToFile('Updates module initialized');
  } catch (e) {
    ctx.logToFile(`Updates module init failed (electron-updater not available): ${e?.message || e}`);
  }
}

function registerIpcHandlers(ctx) {
  if (!ctx.ipcMain) return;

  // Guard: avoid duplicate handler registration if main.js already registered 'check-updates'
  try {
    ctx.ipcMain.handle('check-updates', async () => {
      if (!autoUpdater) return { error: 'Auto-updater not available' };
      try {
        const result = await autoUpdater.checkForUpdates();
        return { success: true, version: result?.updateInfo?.version || null };
      } catch (err) {
        return { error: err?.message || 'Check failed' };
      }
    });

    ctx.ipcMain.handle('download-update', async () => {
      if (!autoUpdater) return { error: 'Auto-updater not available' };
      try {
        await autoUpdater.downloadUpdate();
        return { success: true };
      } catch (err) {
        return { error: err?.message || 'Download failed' };
      }
    });

    ctx.ipcMain.handle('install-update', () => {
      if (!autoUpdater) return { error: 'Auto-updater not available' };
      autoUpdater.quitAndInstall(false, true);
      return { success: true };
    });
  } catch (e) {
    // Handlers may already be registered by main.js — skip silently
    ctx.logToFile && ctx.logToFile(`Updates: IPC handler registration skipped (already registered): ${e?.message || e}`);
  }
}

/**
 * Manually trigger an update check.
 * @returns {Promise<Object|null>}
 */
async function checkForUpdates() {
  if (!autoUpdater) return null;
  return autoUpdater.checkForUpdates();
}

module.exports = {
  init,
  checkForUpdates,
};
