/**
 * DeviceService unit tests
 * Tests pure/static helper functions that don't require a database.
 */

const DeviceService = require('../../../services/deviceService');

describe('DeviceService.calculateHealthScore', () => {
  const baseDevice = (overrides = {}) => ({
    isOnline: true,
    lastSeen: new Date(),
    cpu: 30,
    memory: 40,
    diskUsage: 50,
    ...overrides,
  });

  test('returns 0 for null device', () => {
    expect(DeviceService.calculateHealthScore(null)).toBe(0);
  });

  test('returns 100 for healthy online device', () => {
    expect(DeviceService.calculateHealthScore(baseDevice())).toBe(100);
  });

  test('deducts 50 for offline device', () => {
    const score = DeviceService.calculateHealthScore(baseDevice({ isOnline: false }));
    expect(score).toBeLessThanOrEqual(50);
  });

  test('deducts for stale connection (> 5 minutes)', () => {
    const stale = baseDevice({ lastSeen: new Date(Date.now() - 6 * 60 * 1000) });
    const fresh = baseDevice();
    expect(DeviceService.calculateHealthScore(stale)).toBeLessThan(
      DeviceService.calculateHealthScore(fresh)
    );
  });

  test('deducts for high CPU (>90)', () => {
    const high = baseDevice({ cpu: 95 });
    const normal = baseDevice({ cpu: 30 });
    expect(DeviceService.calculateHealthScore(high)).toBeLessThan(
      DeviceService.calculateHealthScore(normal)
    );
  });

  test('deducts for high memory (>90)', () => {
    const high = baseDevice({ memory: 95 });
    const normal = baseDevice({ memory: 30 });
    expect(DeviceService.calculateHealthScore(high)).toBeLessThan(
      DeviceService.calculateHealthScore(normal)
    );
  });

  test('deducts for high disk usage (>95)', () => {
    const high = baseDevice({ diskUsage: 98 });
    const normal = baseDevice({ diskUsage: 50 });
    expect(DeviceService.calculateHealthScore(high)).toBeLessThan(
      DeviceService.calculateHealthScore(normal)
    );
  });

  test('never goes below 0', () => {
    const worst = baseDevice({
      isOnline: false,
      lastSeen: new Date(Date.now() - 60 * 60 * 1000),
      cpu: 100,
      memory: 100,
      diskUsage: 100,
    });
    expect(DeviceService.calculateHealthScore(worst)).toBeGreaterThanOrEqual(0);
  });

  test('never exceeds 100', () => {
    expect(DeviceService.calculateHealthScore(baseDevice())).toBeLessThanOrEqual(100);
  });
});

describe('DeviceService.getHealthStatus', () => {
  test.each([
    [100, 'excellent'],
    [90, 'excellent'],
    [89, 'good'],
    [75, 'good'],
    [74, 'fair'],
    [50, 'fair'],
    [49, 'poor'],
    [25, 'poor'],
    [24, 'critical'],
    [0, 'critical'],
  ])('score %d → %s', (score, expected) => {
    expect(DeviceService.getHealthStatus(score)).toBe(expected);
  });
});
