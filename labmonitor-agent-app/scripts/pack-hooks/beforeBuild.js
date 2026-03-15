/**
 * beforeBuild hook for electron-builder
 *
 * Handles native module setup for cross-platform builds.
 * When building for Windows from macOS we cannot compile native modules
 * from source via node-gyp. Instead we:
 *   1. Use prebuilt binaries shipped by packages (node-pty, uiohook-napi)
 *   2. Skip modules that have no prebuilts and no cross-compile support (robotjs)
 *   3. keytar is already handled by @electron/rebuild's prebuild-install fallback
 *
 * Usage: referenced in package.json build.beforeBuild
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

module.exports = async function beforeBuild(context) {
  const platform = context.platform.name;  // 'mac', 'windows', 'linux'
  const arch = context.arch;               // 'x64', 'arm64', etc.
  const projectDir = path.resolve(__dirname, '..', '..');

  console.log(`\n[beforeBuild] platform=${platform} arch=${arch}`);
  console.log(`[beforeBuild] projectDir=${projectDir}`);

  const isCrossBuild = (process.platform === 'darwin' && platform === 'windows') ||
                       (process.platform === 'darwin' && platform === 'linux') ||
                       (process.platform === 'win32' && platform !== 'windows') ||
                       (process.platform === 'linux' && platform !== 'linux');

  if (!isCrossBuild) {
    console.log('[beforeBuild] Native build — letting electron-builder handle rebuild');
    return;   // Let normal npmRebuild handle it
  }

  console.log('[beforeBuild] Cross-platform build detected — handling native modules manually');

  // For node-pty: prebuilt binaries are already in node_modules/node-pty/prebuilds/
  // electron-builder will package them correctly since the package uses prebuild-install at runtime
  const nodePtyPrebuilds = path.join(projectDir, 'node_modules', 'node-pty', 'prebuilds');
  const targetPlatform = platform === 'windows' ? 'win32' : platform === 'mac' ? 'darwin' : 'linux';
  const prebuildDir = path.join(nodePtyPrebuilds, `${targetPlatform}-${arch}`);

  if (fs.existsSync(prebuildDir)) {
    console.log(`[beforeBuild] node-pty prebuilts found: ${prebuildDir}`);
  } else {
    console.warn(`[beforeBuild] WARNING: node-pty prebuilts missing for ${targetPlatform}-${arch}`);
  }

  // uiohook-napi: same pattern
  const uiohookPrebuilds = path.join(projectDir, 'node_modules', 'uiohook-napi', 'prebuilds');
  const uiohookDir = path.join(uiohookPrebuilds, `${targetPlatform}-${arch}`);
  if (fs.existsSync(uiohookDir)) {
    console.log(`[beforeBuild] uiohook-napi prebuilts found: ${uiohookDir}`);
  } else {
    console.warn(`[beforeBuild] WARNING: uiohook-napi prebuilts missing for ${targetPlatform}-${arch}`);
  }

  // robotjs: no prebuilts for modern Electron — will be unavailable at runtime (gracefully handled)
  console.log('[beforeBuild] robotjs: no prebuilts for cross-build — will be unavailable at runtime (fallback in code)');

  // keytar: check if we already have a win x64 binary from previous rebuild
  const keytarBuild = path.join(projectDir, 'node_modules', 'keytar', 'build', 'Release', 'keytar.node');
  if (fs.existsSync(keytarBuild)) {
    try {
      const fileInfo = execSync(`file "${keytarBuild}"`, { encoding: 'utf-8' }).trim();
      console.log(`[beforeBuild] keytar binary: ${fileInfo}`);

      // Verify it matches target platform
      if (platform === 'windows' && !fileInfo.includes('PE32')) {
        console.warn('[beforeBuild] WARNING: keytar.node is not a Windows binary');
        console.warn('[beforeBuild] Run: npx electron-rebuild -f -w keytar --arch=x64 --platform=win32');
      }
    } catch (e) {
      console.log('[beforeBuild] keytar binary exists but could not verify format');
    }
  } else {
    console.warn('[beforeBuild] WARNING: keytar.node not found — credential storage will be unavailable');
  }

  console.log('[beforeBuild] Cross-platform native module check complete\n');
};
