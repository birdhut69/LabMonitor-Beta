// Build an absolute WebSocket URL for the backend, falling back to same-origin.
export default function buildWsUrl(path) {
  // Normalize path (ensure it begins with /)
  let p = path || '';

  // If a full websocket URL is provided, return it unchanged
  if (p.startsWith('ws://') || p.startsWith('wss://')) {
    return p;
  }

  // Ensure non-empty path begins with '/'
  if (p && !p.startsWith('/')) p = '/' + p;

  // Preferred from Vite env var or injected global config (access via window to satisfy linter)
  try {
    const viteUrl = import.meta.env.VITE_WS_URL;
    const globalCfgUrl = (typeof window !== 'undefined' && window.__LABMONITOR_CONFIG__ && window.__LABMONITOR_CONFIG__.WS_URL) || null;
    const envUrl = viteUrl || globalCfgUrl;
    if (envUrl) return envUrl.replace(/\/$/, '') + p;
  } catch (e) {
    // ignore
  }

  // Fallback to same-origin converted to ws(s)
  try {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.hostname}${window.location.port ? ':' + window.location.port : ''}${p}`;
  } catch (e) {
    // As last resort, return relative path (may be proxied)
    return p;
  }
}
