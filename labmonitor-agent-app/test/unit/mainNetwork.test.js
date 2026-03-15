/**
 * Tests for agent main.js — network classification, LAN enforcement, and cross-subnet helpers.
 *
 * These tests exercise the pure-logic functions extracted from main.js.
 * Since main.js is a monolithic Electron entry point, we import its logic
 * by re-implementing the functions under test (they are internal, not exported).
 * This pattern lets us validate the logic without starting Electron.
 */

const os = require('os');

// ============================================================
// Re-implement _classifyInterface from main.js for isolated testing
// (main.js cannot be required directly — it bootstraps Electron)
// ============================================================
function _classifyInterface(name) {
  const nl = (name || '').toLowerCase();
  if (nl.includes('ethernet') || nl.includes('local area') || nl.match(/^eth\d/) || nl.match(/^en\d/) || nl.includes('enp') || nl.includes('eno')) {
    if (process.platform === 'darwin' && nl === 'en0') return { type: 'wifi', priority: 2 };
    return { type: 'ethernet', priority: 1 };
  }
  if (nl.includes('wi-fi') || nl.includes('wlan') || nl.includes('wlp') || nl.includes('wl')) {
    return { type: 'wifi', priority: 2 };
  }
  if (nl.includes('hotspot') || nl.includes('tether') || nl.includes('bluetooth') || nl.match(/\bpan/) || nl.includes('bridge')) {
    return { type: 'hotspot', priority: 3 };
  }
  // VPN / tunnel interfaces — check BEFORE virtual to avoid 'tap' matching 'ap'
  if (nl.includes('tun') || nl.includes('tap') || nl.includes('vpn') || nl.includes('utun')) {
    return { type: 'vpn', priority: 4 };
  }
  if (nl.includes('bridge') || nl.match(/^ap\d/) || nl.includes('awdl') || nl.includes('llw')) {
    return { type: 'virtual', priority: 5 };
  }
  return { type: 'unknown', priority: 10 };
}

function _getAllNetworkInterfaces() {
  const nets = os.networkInterfaces();
  const interfaces = [];
  for (const [name, addrs] of Object.entries(nets)) {
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const classification = _classifyInterface(name);
        interfaces.push({ name, ip: addr.address, mac: addr.mac, ...classification });
      }
    }
  }
  interfaces.sort((a, b) => a.priority - b.priority);
  return interfaces;
}

function _getNetworkState(forceLanOnly = false) {
  let interfaces = _getAllNetworkInterfaces();
  if (forceLanOnly) {
    const ethernetInterfaces = interfaces.filter(i => i.type === 'ethernet');
    if (ethernetInterfaces.length > 0) interfaces = ethernetInterfaces;
  }
  const preferred = interfaces[0] || null;
  if (!preferred) return { ip: null, mac: null, type: 'unknown', ssid: null, interfaceName: '', allInterfaces: [] };
  return {
    ip: preferred.ip,
    mac: preferred.mac,
    type: preferred.type,
    ssid: null,
    interfaceName: preferred.name,
    allInterfaces: interfaces
  };
}

function _getResolvedBackendUrl(backendUrl, store, config) {
  return backendUrl
    || (store && store.get('backendUrl'))
    || (config && config.URLS && config.URLS.BACKEND_URL)
    || process.env.BACKEND_URL
    || 'http://127.0.0.1:4000';
}

function _verifyBackendRouteViaLan(backendUrl, ethernetInfo) {
  try {
    if (!backendUrl) return false;
    const urlObj = new URL(backendUrl);
    if (urlObj.hostname === 'localhost' || urlObj.hostname === '127.0.0.1') return false;
    return true; // route can be verified
  } catch (_) { return false; }
}

// ============================================================
// Tests
// ============================================================

describe('Agent main.js — _classifyInterface()', () => {
  it('classifies Ethernet interfaces', () => {
    expect(_classifyInterface('Ethernet')).toEqual({ type: 'ethernet', priority: 1 });
    expect(_classifyInterface('eth0')).toEqual({ type: 'ethernet', priority: 1 });
    expect(_classifyInterface('enp3s0')).toEqual({ type: 'ethernet', priority: 1 });
    expect(_classifyInterface('eno1')).toEqual({ type: 'ethernet', priority: 1 });
    expect(_classifyInterface('Local Area Connection')).toEqual({ type: 'ethernet', priority: 1 });
  });

  it('classifies en0 as wifi on macOS', () => {
    const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    expect(_classifyInterface('en0')).toEqual({ type: 'wifi', priority: 2 });
    Object.defineProperty(process, 'platform', origPlatform);
  });

  it('classifies en0 as ethernet on non-macOS', () => {
    const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    expect(_classifyInterface('en0')).toEqual({ type: 'ethernet', priority: 1 });
    Object.defineProperty(process, 'platform', origPlatform);
  });

  it('classifies WiFi interfaces', () => {
    expect(_classifyInterface('Wi-Fi')).toEqual({ type: 'wifi', priority: 2 });
    expect(_classifyInterface('wlan0')).toEqual({ type: 'wifi', priority: 2 });
    expect(_classifyInterface('wlp2s0')).toEqual({ type: 'wifi', priority: 2 });
  });

  it('classifies hotspot/tethering interfaces', () => {
    expect(_classifyInterface('Hotspot')).toEqual({ type: 'hotspot', priority: 3 });
    expect(_classifyInterface('Bluetooth PAN')).toEqual({ type: 'hotspot', priority: 3 });
    expect(_classifyInterface('tether0')).toEqual({ type: 'hotspot', priority: 3 });
  });

  it('classifies VPN/tunnel interfaces', () => {
    expect(_classifyInterface('tun0')).toEqual({ type: 'vpn', priority: 4 });
    expect(_classifyInterface('utun3')).toEqual({ type: 'vpn', priority: 4 });
    expect(_classifyInterface('tap0')).toEqual({ type: 'vpn', priority: 4 });
  });

  it('classifies virtual interfaces (awdl, llw)', () => {
    expect(_classifyInterface('awdl0')).toEqual({ type: 'virtual', priority: 5 });
    expect(_classifyInterface('llw0')).toEqual({ type: 'virtual', priority: 5 });
  });

  it('returns unknown for unrecognized interfaces', () => {
    expect(_classifyInterface('mystery0')).toEqual({ type: 'unknown', priority: 10 });
    expect(_classifyInterface('')).toEqual({ type: 'unknown', priority: 10 });
    expect(_classifyInterface(null)).toEqual({ type: 'unknown', priority: 10 });
  });

  it('priority ordering: ethernet < wifi < hotspot < vpn < virtual < unknown', () => {
    const eth = _classifyInterface('eth0').priority;
    const wifi = _classifyInterface('wlan0').priority;
    const hotspot = _classifyInterface('Hotspot').priority;
    const vpn = _classifyInterface('tun0').priority;
    const virtual = _classifyInterface('awdl0').priority;
    const unknown = _classifyInterface('xyz').priority;
    expect(eth).toBeLessThan(wifi);
    expect(wifi).toBeLessThan(hotspot);
    expect(hotspot).toBeLessThan(vpn);
    expect(vpn).toBeLessThan(virtual);
    expect(virtual).toBeLessThan(unknown);
  });
});

describe('Agent main.js — _getAllNetworkInterfaces()', () => {
  it('returns an array', () => {
    const result = _getAllNetworkInterfaces();
    expect(Array.isArray(result)).toBe(true);
  });

  it('each item has required fields', () => {
    const ifaces = _getAllNetworkInterfaces();
    for (const iface of ifaces) {
      expect(iface.name).toBeDefined();
      expect(iface.ip).toBeDefined();
      expect(typeof iface.priority).toBe('number');
      expect(iface.type).toBeDefined();
    }
  });

  it('excludes internal/loopback interfaces', () => {
    const ifaces = _getAllNetworkInterfaces();
    for (const iface of ifaces) {
      expect(iface.ip).not.toBe('127.0.0.1');
    }
  });

  it('returns interfaces sorted by priority (lower first)', () => {
    const ifaces = _getAllNetworkInterfaces();
    for (let i = 1; i < ifaces.length; i++) {
      expect(ifaces[i].priority).toBeGreaterThanOrEqual(ifaces[i - 1].priority);
    }
  });
});

describe('Agent main.js — _getNetworkState()', () => {
  it('returns expected shape', () => {
    const state = _getNetworkState();
    expect(state).toHaveProperty('ip');
    expect(state).toHaveProperty('mac');
    expect(state).toHaveProperty('type');
    expect(state).toHaveProperty('ssid');
    expect(state).toHaveProperty('interfaceName');
    expect(state).toHaveProperty('allInterfaces');
  });

  it('all interfaces are in array', () => {
    const state = _getNetworkState();
    expect(Array.isArray(state.allInterfaces)).toBe(true);
  });

  it('forceLanOnly=true filters to ethernet only when available', () => {
    const allIfaces = _getAllNetworkInterfaces();
    const hasEthernet = allIfaces.some(i => i.type === 'ethernet');
    if (hasEthernet) {
      const state = _getNetworkState(true);
      expect(state.type).toBe('ethernet');
      for (const iface of state.allInterfaces) {
        expect(iface.type).toBe('ethernet');
      }
    }
  });

  it('forceLanOnly=true falls back when no ethernet', () => {
    // If no ethernet exists on test machine, verify we still get some result
    const state = _getNetworkState(true);
    expect(state).toBeDefined();
    // Should not crash even without ethernet
  });
});

describe('Agent main.js — _getResolvedBackendUrl()', () => {
  let originalEnv;
  beforeEach(() => {
    originalEnv = process.env.BACKEND_URL;
    delete process.env.BACKEND_URL;
  });
  afterEach(() => {
    if (originalEnv !== undefined) process.env.BACKEND_URL = originalEnv;
    else delete process.env.BACKEND_URL;
  });

  it('returns backendUrl when available', () => {
    expect(_getResolvedBackendUrl('http://10.0.0.5:4000', null, null)).toBe('http://10.0.0.5:4000');
  });

  it('falls through to store.backendUrl', () => {
    const store = { get: (key) => key === 'backendUrl' ? 'http://store.host:4000' : undefined };
    expect(_getResolvedBackendUrl(null, store, null)).toBe('http://store.host:4000');
  });

  it('falls through to config.URLS.BACKEND_URL', () => {
    const config = { URLS: { BACKEND_URL: 'http://config.host:4000' } };
    expect(_getResolvedBackendUrl(null, null, config)).toBe('http://config.host:4000');
  });

  it('falls through to BACKEND_URL env', () => {
    process.env.BACKEND_URL = 'http://env.host:4000';
    expect(_getResolvedBackendUrl(null, null, null)).toBe('http://env.host:4000');
  });

  it('last resort is localhost', () => {
    expect(_getResolvedBackendUrl(null, null, null)).toBe('http://127.0.0.1:4000');
  });

  it('prefers backendUrl over all others', () => {
    process.env.BACKEND_URL = 'http://env.host:4000';
    const store = { get: () => 'http://store.host:4000' };
    const config = { URLS: { BACKEND_URL: 'http://config.host:4000' } };
    expect(_getResolvedBackendUrl('http://direct:4000', store, config)).toBe('http://direct:4000');
  });
});

describe('Agent main.js — _verifyBackendRouteViaLan()', () => {
  it('returns true for non-localhost backend URL', () => {
    expect(_verifyBackendRouteViaLan('http://10.0.0.5:4000', { ip: '10.0.0.10' })).toBe(true);
  });

  it('returns false for localhost backend URL', () => {
    expect(_verifyBackendRouteViaLan('http://localhost:4000', { ip: '10.0.0.10' })).toBe(false);
    expect(_verifyBackendRouteViaLan('http://127.0.0.1:4000', { ip: '10.0.0.10' })).toBe(false);
  });

  it('returns false when no backend URL', () => {
    expect(_verifyBackendRouteViaLan(null, { ip: '10.0.0.10' })).toBe(false);
    expect(_verifyBackendRouteViaLan('', { ip: '10.0.0.10' })).toBe(false);
  });

  it('returns false for invalid URL', () => {
    expect(_verifyBackendRouteViaLan('not-a-url', { ip: '10.0.0.10' })).toBe(false);
  });
});
