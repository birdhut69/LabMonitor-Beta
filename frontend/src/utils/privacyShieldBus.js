const listeners = new Set();

export const privacyShield = {
  activate:   () => listeners.forEach(fn => fn('activate')),
  deactivate: () => listeners.forEach(fn => fn('deactivate')),
  toggle:     () => listeners.forEach(fn => fn('toggle')),
  _subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
};

export default privacyShield;
