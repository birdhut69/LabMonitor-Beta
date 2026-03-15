// Centralized in-memory token store
let _token = null;

// On module load, migrate any legacy token from localStorage (once) and then remove it
try {
  const legacy = typeof localStorage !== 'undefined' ? localStorage.getItem('labmonitor_token') || localStorage.getItem('token') : null;
  if (legacy) {
    _token = legacy;
    try { localStorage.removeItem('labmonitor_token'); localStorage.removeItem('token'); } catch (e) { console.debug('Failed to remove legacy tokens from localStorage', e); }
  }
} catch (e) { console.debug('Error reading legacy token from localStorage', e); }

const setToken = (t) => {
  _token = t;
  try { window.dispatchEvent(new CustomEvent('labmonitor:token-change', { detail: { hasToken: !!t } })); } catch (_) {}
};
const getToken = () => _token;
const clearToken = () => {
  _token = null;
  try { window.dispatchEvent(new CustomEvent('labmonitor:token-change', { detail: { hasToken: false } })); } catch (_) {}
};

export default {
  setToken,
  getToken,
  clearToken
};
