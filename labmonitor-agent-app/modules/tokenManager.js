/**
 * Token Manager Module
 *
 * Manages secure storage, retrieval, and deletion of device authentication
 * tokens using the OS keychain (via keytar) with electron-store fallback.
 * Also writes tokens to a file for SocketService compatibility.
 *
 * Usage:
 *   const tokenManager = require('./modules/tokenManager');
 *   tokenManager.init(ctx);
 *   await tokenManager.saveToken(token);
 *   const t = await tokenManager.getToken();
 */

'use strict';

const fs = require('fs');
const path = require('path');

const KEYTAR_SERVICE = 'LabMonitorAgent';

// --- State (initialised via init) ---
let _keytar = null;
let _keytarAvailable = false;
let _store = null;
let _app = null;
let _log = console.log;

// Device-id accessor — set during init, updated externally
let _getDeviceId = () => null;

/**
 * Initialise the token manager.
 * @param {Object} ctx - AgentContext
 * @param {Object} [opts]
 * @param {Function} [opts.getDeviceId] - Function returning current deviceId
 */
function init(ctx, opts = {}) {
  if (ctx) {
    _store = ctx.store || null;
    _app = ctx.app || null;
    if (typeof ctx.logToFile === 'function') _log = ctx.logToFile;
  }
  if (opts.getDeviceId) _getDeviceId = opts.getDeviceId;

  // Attempt to load keytar
  const disableKeychain =
    (process.env.DISABLE_KEYCHAIN || '').toLowerCase() === 'true';
  if (!disableKeychain) {
    try {
      _keytar = require('keytar');
      _keytarAvailable = true;
      console.log('keytar available: secure token storage enabled');
    } catch (_err) {
      _keytarAvailable = false;
      console.log(
        'keytar not available; falling back to safeStorage/electron-store for token persistence',
      );
    }
  } else {
    _keytarAvailable = false;
    console.log(
      'DISABLE_KEYCHAIN=true -> skipping keytar; using safeStorage/electron-store for token persistence',
    );
  }

  // Warn in production
  try {
    if (
      process.env.NODE_ENV === 'production' &&
      !disableKeychain &&
      !_keytarAvailable
    ) {
      const msg =
        'WARNING: OS keychain (keytar) is not available. Using electron-store for token persistence. This is less secure but functional for lab deployments.';
      console.warn(msg);
      try { _log(msg); } catch (_) {}
    }
  } catch (_) {}
}

/**
 * Resolve the keytar account identifier.
 */
function _account() {
  return _getDeviceId() || (_store && _store.get('deviceId')) || 'device-token';
}

/**
 * Get the user-data directory token file path.
 */
function _tokenFilePath() {
  try {
    return path.join(_app.getPath('userData'), 'device.token');
  } catch (_) {
    return null;
  }
}

/**
 * Store token in electron-store with safeStorage encryption if available.
 */
function _safeStoreSet(token) {
  if (!_store) return;
  try {
    const { safeStorage } = require('electron');
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(token);
      _store.set('deviceTokenEncrypted', encrypted.toString('base64'));
      _store.delete('deviceToken');
      return;
    }
  } catch (_) {}
  _store.set('deviceToken', token);
}

/**
 * Retrieve token from electron-store, decrypting with safeStorage if available.
 */
function _safeStoreGet() {
  if (!_store) return null;
  try {
    const encrypted = _store.get('deviceTokenEncrypted');
    if (encrypted) {
      const { safeStorage } = require('electron');
      if (safeStorage && safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
      }
    }
  } catch (_) {}
  return _store.get('deviceToken') || null;
}

/**
 * Persist a device token securely.
 * @param {string|null} token - Token to save, or null/falsy to delete
 * @returns {Promise<boolean>}
 */
async function saveToken(token) {
  try {
    const account = _account();

    if (!token) {
      // Delete existing token
      try {
        if (
          _keytarAvailable &&
          _keytar &&
          typeof _keytar.deletePassword === 'function'
        ) {
          await _keytar.deletePassword(KEYTAR_SERVICE, account);
        }
      } catch (_) {}
      try { _store && _store.delete('deviceToken'); _store && _store.delete('deviceTokenEncrypted'); } catch (_) {}
      try {
        const fp = _tokenFilePath();
        if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch (_) {}
      return true;
    }

    if (
      _keytarAvailable &&
      _keytar &&
      typeof _keytar.setPassword === 'function'
    ) {
      await _keytar.setPassword(KEYTAR_SERVICE, account, token);
      try { _store && _store.delete('deviceToken'); _store && _store.delete('deviceTokenEncrypted'); } catch (_) {}
    } else {
      _safeStoreSet(token);
    }

    // Always write file so SocketService can read it
    try {
      const fp = _tokenFilePath();
      if (fp) fs.writeFileSync(fp, token, 'utf8');
    } catch (e) {
      _log(
        'saveToken: failed to write device.token file: ' +
          (e && e.message ? e.message : String(e)),
      );
    }
    return true;
  } catch (err) {
    _log(
      'saveToken error: ' + (err && err.message ? err.message : String(err)),
    );
    try { _safeStoreSet(token); } catch (_) {}
    try {
      const fp = _tokenFilePath();
      if (fp) fs.writeFileSync(fp, token, 'utf8');
    } catch (_) {}
    return false;
  }
}

/**
 * Retrieve the stored device token.
 * @returns {Promise<string|null>}
 */
async function getToken() {
  try {
    const account = _account();
    if (
      _keytarAvailable &&
      _keytar &&
      typeof _keytar.getPassword === 'function'
    ) {
      const t = await _keytar.getPassword(KEYTAR_SERVICE, account);
      if (t) return t;
      return _safeStoreGet();
    }
    return _safeStoreGet();
  } catch (err) {
    _log(
      'getToken error: ' + (err && err.message ? err.message : String(err)),
    );
    return _safeStoreGet();
  }
}

/**
 * Securely delete the stored token from all storage backends.
 * @returns {Promise<void>}
 */
async function deleteStoredToken() {
  try {
    const account = _account();
    if (
      _keytarAvailable &&
      _keytar &&
      typeof _keytar.deletePassword === 'function'
    ) {
      try { await _keytar.deletePassword(KEYTAR_SERVICE, account); } catch (_) {}
    }
    try { _store && _store.delete('deviceToken'); } catch (_) {}
  } catch (e) {
    _log(
      'deleteStoredToken error: ' + (e && e.message ? e.message : String(e)),
    );
  }
}

/**
 * Migrate a plaintext token from electron-store to keychain.
 * @returns {Promise<void>}
 */
async function migrateTokenToKeychain() {
  try {
    if (!_keytarAvailable || !_keytar) return;
    const account = _account();
    const existing = await _keytar.getPassword(KEYTAR_SERVICE, account);
    const stored = _store && _store.get('deviceToken');
    if (!existing && stored) {
      await _keytar.setPassword(KEYTAR_SERVICE, account, stored);
      try { _store && _store.delete('deviceToken'); } catch (_) {}
      _log('Migrated existing deviceToken into OS keychain');
    }
  } catch (err) {
    _log(
      'migrateTokenToKeychain error: ' +
        (err && err.message ? err.message : String(err)),
    );
  }
}

/**
 * Whether keytar (OS keychain) is available.
 * @returns {boolean}
 */
function isKeytarAvailable() {
  return _keytarAvailable;
}

module.exports = {
  init,
  saveToken,
  getToken,
  deleteStoredToken,
  migrateTokenToKeychain,
  isKeytarAvailable,
  KEYTAR_SERVICE,
};
