/**
 * Global Shortcut Registry Module
 *
 * Manages Electron globalShortcut registrations per-feature so that
 * different features (broadcast, mcq, exam, failsafe) can register and
 * unregister shortcuts independently without clobbering each other.
 *
 * Usage:
 *   const shortcuts = require('./modules/shortcuts');
 *   shortcuts.init(ctx);                               // pass AgentContext
 *   shortcuts.registerFor('exam', 'Alt+F4', handler);  // register
 *   shortcuts.unregisterFor('exam');                    // unregister all for feature
 */

'use strict';

/** @type {Map<string, Set<string>>} feature → Set<accelerator> */
const _registry = new Map();

/** @type {Electron.GlobalShortcut | null} */
let _globalShortcut = null;

let _log = console.warn;

/**
 * Initialise the module with an AgentContext.
 * @param {Object} ctx - AgentContext with globalShortcut and logToFile
 */
function init(ctx) {
  if (ctx && ctx.globalShortcut) {
    _globalShortcut = ctx.globalShortcut;
  }
  if (ctx && typeof ctx.logToFile === 'function') {
    _log = ctx.logToFile;
  }
}

/**
 * Register a keyboard shortcut for a specific feature.
 * @param {string} feature - Owner feature name (e.g. 'broadcast', 'exam')
 * @param {string} accelerator - Electron accelerator string
 * @param {Function} callback - Handler function
 */
function registerFor(feature, accelerator, callback) {
  if (!_globalShortcut) {
    _log(`shortcuts: globalShortcut not available, cannot register ${accelerator} for ${feature}`);
    return;
  }
  if (!_registry.has(feature)) _registry.set(feature, new Set());
  _registry.get(feature).add(accelerator);
  try {
    if (_globalShortcut.isRegistered(accelerator)) {
      _globalShortcut.unregister(accelerator);
    }
    _globalShortcut.register(accelerator, callback);
  } catch (e) {
    _log(`Failed to register shortcut ${accelerator} for ${feature}: ${e.message}`);
  }
}

/**
 * Unregister all shortcuts owned by a specific feature.
 * @param {string} feature - Owner feature name
 */
function unregisterFor(feature) {
  const accs = _registry.get(feature);
  if (!accs) return;
  for (const acc of accs) {
    try {
      if (_globalShortcut) _globalShortcut.unregister(acc);
    } catch (_) {}
  }
  _registry.delete(feature);
}

/**
 * Unregister all shortcuts across all features.
 */
function unregisterAll() {
  for (const [feature] of _registry) {
    unregisterFor(feature);
  }
}

/**
 * Get the set of accelerators registered for a feature.
 * @param {string} feature
 * @returns {Set<string>|undefined}
 */
function getRegisteredFor(feature) {
  return _registry.get(feature);
}

module.exports = {
  init,
  registerFor,
  unregisterFor,
  unregisterAll,
  getRegisteredFor,
  // Expose internal registry for testing
  _registry,
};
