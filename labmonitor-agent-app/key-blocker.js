// key-blocker.js
// Lightweight wrapper for global key hook using uiohook-napi with safe no-op fallback.
const { EventEmitter } = require('events');
let uiohook = null;
let enabled = false;
const emitter = new EventEmitter();

try {
  uiohook = require('uiohook-napi');
} catch (e) {
  try { uiohook = require('iohook'); } catch (e2) { uiohook = null; }
}

function safePrevent(e) {
  try { if (e && typeof e.preventDefault === 'function') e.preventDefault(); } catch (err) {}
}

let isLocked = false;

function onKeyEvent(event) {
  if (!isLocked) return;
  try {
    // normalize flags on different native modules
    const ctrlKey = !!(event.ctrlKey || event.ctrl || event.ctrlLeft || event.control);
    const shiftKey = !!(event.shiftKey || event.shift);
    const altKey = !!(event.altKey || event.alt);
    const metaKey = !!(event.metaKey || event.meta || event.super);
    // key identifier can be in several fields: keycode, rawcode, keychar
    const keycode = event.keycode || event.rawcode || event.keychar || event.key;

    // Block Alt+Tab (Tab)
    if (altKey && (keycode === 15 || String(keycode).toLowerCase().includes('tab'))) {
      return safePrevent(event);
    }
    // Block Alt+F4 (F4)
    if (altKey && (keycode === 62 || String(keycode).toLowerCase().includes('f4'))) {
      return safePrevent(event);
    }
    // Block Ctrl+Shift+Esc (Task Manager)
    if (ctrlKey && shiftKey && (keycode === 1 || String(keycode).toLowerCase().includes('esc') || String(keycode).toLowerCase().includes('escape'))) {
      return safePrevent(event);
    }
    // Block Command+Tab / Super+Tab
    if ((metaKey || ctrlKey) && (String(keycode).toLowerCase().includes('tab') || keycode === 15)) {
      return safePrevent(event);
    }
  } catch (err) {
    // swallow errors in the handler to avoid crashing the main process
    try { console.warn('key-blocker: error in onKeyEvent', err && err.message); } catch (e) {}
  }
}

function startHook() {
  if (!uiohook) {
    console.warn('key-blocker: native hook module not available');
    return;
  }
  try {
    // Remove previous listener to prevent accumulation on repeated start/stop cycles
    // remove listeners using whichever API is available
    if (typeof uiohook.off === 'function') {
      try { uiohook.off('keydown', onKeyEvent); } catch (err) {}
    }
    if (typeof uiohook.removeListener === 'function') {
      try { uiohook.removeListener('keydown', onKeyEvent); } catch (err) {}
    }
    if (typeof uiohook.unhook === 'function') {
      try { uiohook.unhook('keydown', onKeyEvent); } catch (err) {}
    }

    // attach listener with best-effort API
    if (typeof uiohook.on === 'function') {
      try { uiohook.on('keydown', onKeyEvent); } catch (err) { console.warn('key-blocker: uiohook.on failed', err && err.message); }
    } else if (typeof uiohook.addListener === 'function') {
      try { uiohook.addListener('keydown', onKeyEvent); } catch (err) { console.warn('key-blocker: addListener failed', err && err.message); }
    } else if (typeof uiohook.registerShortcut === 'function') {
      // register a generic shortcut that receives events
      try { uiohook.registerShortcut([], function(e) { try { onKeyEvent(e); } catch (_) {} }); } catch (err) { console.warn('key-blocker: registerShortcut failed', err && err.message); }
    } else {
      console.warn('key-blocker: native hook module API incompatible (no on/addListener/registerShortcut)');
    }

    // start/enable the hook if possible
    if (typeof uiohook.start === 'function') {
      try { uiohook.start(); } catch (err) { console.warn('key-blocker: start failed', err && err.message); }
    } else if (typeof uiohook.enable === 'function') {
      try { uiohook.enable(); } catch (err) { console.warn('key-blocker: enable failed', err && err.message); }
    }
  } catch (e) {
    console.warn('key-blocker: failed to start hook', e && e.message);
  }
}

function stopHook() {
  if (!uiohook) return;
  try {
    if (typeof uiohook.off === 'function') {
      try { uiohook.off('keydown', onKeyEvent); } catch (err) {}
    }
    if (typeof uiohook.removeListener === 'function') {
      try { uiohook.removeListener('keydown', onKeyEvent); } catch (err) {}
    }
    if (typeof uiohook.unhook === 'function') {
      try { uiohook.unhook('keydown', onKeyEvent); } catch (err) {}
    }
    if (typeof uiohook.unregisterShortcut === 'function') {
      try { uiohook.unregisterShortcut(); } catch (err) {}
    }
  } catch (e) {}
  try {
    if (typeof uiohook.stop === 'function') {
      try { uiohook.stop(); } catch (err) {}
    } else if (typeof uiohook.disable === 'function') {
      try { uiohook.disable(); } catch (err) {}
    }
  } catch (e) {}
}

function setLocked(v) {
  isLocked = !!v;
}

module.exports = { startHook, stopHook, setLocked };
