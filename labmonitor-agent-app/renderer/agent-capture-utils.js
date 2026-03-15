// Helper to bind a capture loop to agent-driven FPS throttling
// Usage:
// const stop = bindCaptureLoop(async () => { /* capture/send frame */ }, { defaultFps: 15 });
// call stop() to cancel.

export function fpsToIntervalMs(fps) {
  if (!fps || !Number.isFinite(fps) || fps <= 0) return null;
  return Math.max(1000 / fps, 200);
}

export function bindCaptureLoop(captureFn, opts = {}) {
  const defaultFps = opts.defaultFps || 15;
  let currentFps = defaultFps;
  let intervalId = null;

  async function runOnce() {
    try {
      await captureFn();
    } catch (e) {
      console.error('captureFn error', e);
    }
  }

  function startInterval(ms) {
    if (intervalId) clearInterval(intervalId);
    intervalId = setInterval(runOnce, ms);
  }

  // start with default
  startInterval(Math.round(1000 / currentFps));

  function applyFps(fps) {
    if (fps === null) {
      // clear throttle -> restore default
      currentFps = defaultFps;
    } else {
      const n = Number(fps);
      if (Number.isFinite(n) && n > 0) currentFps = Math.max(1, Math.min(60, Math.floor(n)));
    }
    const ms = Math.max(Math.round(1000 / currentFps), 200);
    startInterval(ms);
    console.log('agent-capture-utils: applied fps', currentFps, 'interval(ms)', ms);
  }

  // Listen for renderer-level custom event (dispatched by broadcast.js)
  function onAgentFpsEvent(ev) {
    try {
      const cfg = ev && ev.detail ? ev.detail : window.agentCaptureConfig || null;
      if (!cfg) { applyFps(null); return; }
      applyFps(cfg.fps === null ? null : cfg.fps);
    } catch (e) { console.warn('agent-capture-utils event handler error', e); }
  }

  window.addEventListener('agent:capture-fps-changed', onAgentFpsEvent);

  // Also attempt to listen for direct IPC from preload if available
  try {
    if (window && window.electronAPI && typeof window.electronAPI.onSetCaptureFps === 'function') {
      window.electronAPI.onSetCaptureFps((payload) => {
        try { applyFps(payload && typeof payload.fps === 'number' ? payload.fps : null); } catch (e) {}
      });
    }
  } catch (e) {}

  return function stop() {
    try { if (intervalId) clearInterval(intervalId); } catch (e) {}
    try { window.removeEventListener('agent:capture-fps-changed', onAgentFpsEvent); } catch (e) {}
  };
}
