/**
 * LabMonitor Admin Master — Bootstrap Unit Tests
 */

const net = require('net');

const {
  checkNode,
  checkPort,
  getLanIp,
  getNetworkInterfaces,
  generateSecrets,
  checkNpm,
  getInstallGuidance,
} = require('../src/main/bootstrap');

describe('Bootstrap checks', () => {
  test('checkNode returns ok for current runtime', () => {
    const result = checkNode();
    expect(result.ok).toBe(true);
    expect(result.version).toMatch(/^v\d+/);
  });

  test('checkPort returns true for available port', async () => {
    const available = await checkPort(59400);
    expect(available).toBe(true);
  });

  test('checkPort returns false for occupied port', async () => {
    const server = net.createServer();
    await new Promise(r => server.listen(59401, r));

    const available = await checkPort(59401);
    expect(available).toBe(false);

    server.close();
  });

  test('getNetworkInterfaces returns array', () => {
    const ifaces = getNetworkInterfaces();
    expect(Array.isArray(ifaces)).toBe(true);
    // Each should have ip, name, mac
    for (const iface of ifaces) {
      expect(iface).toHaveProperty('ip');
      expect(iface).toHaveProperty('name');
    }
  });

  test('getLanIp returns a string', () => {
    const ip = getLanIp();
    expect(typeof ip).toBe('string');
    expect(ip.length).toBeGreaterThan(0);
  });

  test('generateSecrets returns unique secrets', () => {
    const s1 = generateSecrets();
    const s2 = generateSecrets();

    expect(s1.jwtSecret).toBeTruthy();
    expect(s1.sessionSecret).toBeTruthy();
    expect(s1.encryptionKey).toBeTruthy();

    // Should be unique each call
    expect(s1.jwtSecret).not.toBe(s2.jwtSecret);
  });
});

describe('npm check', () => {
  test('checkNpm returns { ok, version } shape', async () => {
    const result = await checkNpm();
    expect(result).toHaveProperty('ok');
    expect(typeof result.ok).toBe('boolean');
    if (result.ok) {
      expect(result.version).toMatch(/^\d+\.\d+/);
    } else {
      expect(result.version).toBeNull();
    }
  });

  test('checkNpm detects npm in current environment', async () => {
    // npm should be available since we're running tests with Node/npm
    const result = await checkNpm();
    expect(result.ok).toBe(true);
    expect(result.version).toBeTruthy();
  });
});

describe('Install guidance', () => {
  test('getInstallGuidance returns guidance for all prerequisites', () => {
    const guidance = getInstallGuidance();
    expect(guidance).toHaveProperty('nodejs');
    expect(guidance).toHaveProperty('mongodb');
    expect(guidance).toHaveProperty('redis');
  });

  test('each guidance entry has name, downloadUrl, instructions', () => {
    const guidance = getInstallGuidance();
    for (const [key, entry] of Object.entries(guidance)) {
      expect(entry).toHaveProperty('name');
      expect(entry).toHaveProperty('downloadUrl');
      expect(entry).toHaveProperty('instructions');
      expect(Array.isArray(entry.instructions)).toBe(true);
      expect(entry.instructions.length).toBeGreaterThan(0);
      expect(entry).toHaveProperty('required');
      expect(typeof entry.required).toBe('boolean');
    }
  });

  test('nodejs and mongodb are marked as required', () => {
    const guidance = getInstallGuidance();
    expect(guidance.nodejs.required).toBe(true);
    expect(guidance.mongodb.required).toBe(true);
  });

  test('redis is marked as optional', () => {
    const guidance = getInstallGuidance();
    expect(guidance.redis.required).toBe(false);
  });
});
