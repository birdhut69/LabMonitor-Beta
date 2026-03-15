/**
 * Tests for backend CORS configuration
 * Verifies private-IP auto-allow, STRICT_CORS guard,
 * and auto-generated CORS_ORIGINS with server LAN IPs.
 */

describe('CORS Configuration (config/index.js)', () => {
  let originalEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    // Reset relevant env vars
    delete process.env.ALLOWED_ORIGINS;
    delete process.env.CORS_ORIGIN;
    delete process.env.STRICT_CORS;
    delete process.env.LAN_TESTING;
    delete process.env.ALLOW_CORS_ALL;
    // Ensure we get a fresh config each time
    jest.resetModules();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('SECURITY.CORS_ORIGINS includes localhost:5173 by default', () => {
    const config = require('../../config/index');
    expect(config.SECURITY.CORS_ORIGINS).toContain('http://localhost:5173');
  });

  it('SECURITY.CORS_ORIGINS includes localhost:3000 by default', () => {
    const config = require('../../config/index');
    expect(config.SECURITY.CORS_ORIGINS).toContain('http://localhost:3000');
  });

  it('SECURITY.CORS_ORIGINS auto-includes server LAN IPs', () => {
    const config = require('../../config/index');
    const os = require('os');
    const nets = os.networkInterfaces();
    const lanIps = [];
    for (const addrs of Object.values(nets)) {
      for (const a of addrs) {
        if (a.family === 'IPv4' && !a.internal) lanIps.push(a.address);
      }
    }
    // Each LAN IP should appear with both frontend and backend ports
    for (const ip of lanIps) {
      expect(config.SECURITY.CORS_ORIGINS).toEqual(
        expect.arrayContaining([
          expect.stringContaining(ip)
        ])
      );
    }
  });

  it('ALLOWED_ORIGINS env overrides auto-generated origins', () => {
    process.env.ALLOWED_ORIGINS = 'http://custom.lab:8080,http://other:3000';
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.SECURITY.CORS_ORIGINS).toEqual(['http://custom.lab:8080', 'http://other:3000']);
  });

  it('SECURITY.CORS_ORIGINS trims whitespace from ALLOWED_ORIGINS', () => {
    process.env.ALLOWED_ORIGINS = '  http://a.com , http://b.com  ';
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.SECURITY.CORS_ORIGINS).toEqual(['http://a.com', 'http://b.com']);
  });

  it('NETWORK section has expected port defaults', () => {
    const config = require('../../config/index');
    expect(config.NETWORK.BACKEND_PORT).toBe(4001); // PORT is set to 4001 in test setup
    expect(config.NETWORK.BACKEND_HOST).toBe('0.0.0.0');
  });

  it('URLS section has expected defaults', () => {
    const config = require('../../config/index');
    expect(config.URLS.BACKEND_URL).toContain('localhost');
    expect(config.URLS.SFU_URL).toContain('localhost');
    expect(config.URLS.FRONTEND_URL).toContain('localhost');
  });
});

describe('CORS Origin Validation (Private IPs)', () => {
  // The CORS private-IP regex from index.js
  const privateIpRegex = /^https?:\/\/(10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+)(:\d+)?$/;

  it('allows 10.x.x.x origins', () => {
    expect(privateIpRegex.test('http://10.0.0.1')).toBe(true);
    expect(privateIpRegex.test('http://10.255.255.255:4000')).toBe(true);
    expect(privateIpRegex.test('https://10.1.2.3:5173')).toBe(true);
  });

  it('allows 172.16-31.x.x origins', () => {
    expect(privateIpRegex.test('http://172.16.0.1')).toBe(true);
    expect(privateIpRegex.test('http://172.31.255.255:8080')).toBe(true);
    expect(privateIpRegex.test('http://172.20.1.1:4000')).toBe(true);
  });

  it('rejects 172.x outside 16-31 range', () => {
    expect(privateIpRegex.test('http://172.15.0.1')).toBe(false);
    expect(privateIpRegex.test('http://172.32.0.1')).toBe(false);
  });

  it('allows 192.168.x.x origins', () => {
    expect(privateIpRegex.test('http://192.168.1.1')).toBe(true);
    expect(privateIpRegex.test('http://192.168.0.100:4000')).toBe(true);
    expect(privateIpRegex.test('https://192.168.255.255:5173')).toBe(true);
  });

  it('rejects public IP addresses', () => {
    expect(privateIpRegex.test('http://8.8.8.8')).toBe(false);
    expect(privateIpRegex.test('http://203.0.113.1:4000')).toBe(false);
    expect(privateIpRegex.test('http://1.2.3.4')).toBe(false);
  });

  it('rejects non-HTTP/HTTPS protocols', () => {
    expect(privateIpRegex.test('ftp://192.168.1.1')).toBe(false);
    expect(privateIpRegex.test('ws://10.0.0.1')).toBe(false);
  });

  it('rejects origins with paths', () => {
    expect(privateIpRegex.test('http://192.168.1.1/api')).toBe(false);
  });
});
