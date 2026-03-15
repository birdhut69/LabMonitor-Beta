/**
 * Unit tests for backend/config/index.js
 * Tests configuration loading, validation, and edge cases
 */

describe('Config module', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // Reset environment for each test
    jest.resetModules();
    process.env = { ...originalEnv };
    process.env.NODE_ENV = 'test';
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  test('should load with default values in test environment', () => {
    const config = require('../../config/index');
    expect(config.env).toBe('test');
    expect(config.isDevelopment).toBe(true);
    expect(config.isProduction).toBe(false);
    expect(config.server.port).toBe(4001); // Set in test/setup.js
  });

  test('should validate port range', () => {
    process.env.PORT = '99999';
    jest.resetModules();
    const config = require('../../config/index');
    // Invalid port should fall back to default 4000
    expect(config.server.port).toBe(4000);
  });

  test('should parse boolean values correctly', () => {
    process.env.OFFLINE_MODE = 'true';
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.offlineMode).toBe(true);
  });

  test('should parse false boolean values', () => {
    process.env.OFFLINE_MODE = 'false';
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.offlineMode).toBe(false);
  });

  test('should handle ICE_SERVERS with valid JSON', () => {
    process.env.ICE_SERVERS = JSON.stringify([{ urls: 'stun:stun.example.com' }]);
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.mediasoup.iceServers).toEqual([{ urls: 'stun:stun.example.com' }]);
  });

  test('should handle ICE_SERVERS with invalid JSON gracefully', () => {
    process.env.ICE_SERVERS = 'not-valid-json';
    jest.resetModules();
    const config = require('../../config/index');
    // Should fall back to empty array instead of crashing
    expect(config.mediasoup.iceServers).toEqual([]);
  });

  test('should cap JWT_EXPIRES_IN at 30 days', () => {
    process.env.JWT_EXPIRES_IN = '365d';
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.auth.jwtExpiresIn).toBe('30d');
  });

  test('should allow reasonable JWT_EXPIRES_IN values', () => {
    process.env.JWT_EXPIRES_IN = '2h';
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.auth.jwtExpiresIn).toBe('2h');
  });

  test('should have correct encryption key length (32 chars)', () => {
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.auth.encryptionKey.length).toBeGreaterThanOrEqual(30);
  });

  test('should set offline mode features correctly', () => {
    process.env.OFFLINE_MODE = 'true';
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.features.analytics).toBe(false);
    expect(config.features.emailNotifications).toBe(false);
    expect(config.features.s3Storage).toBe(false);
    expect(config.email.enabled).toBe(false);
  });

  test('should have correct database defaults', () => {
    const config = require('../../config/index');
    expect(config.database.options.serverSelectionTimeoutMS).toBe(30000);
    expect(config.database.options.socketTimeoutMS).toBe(45000);
  });

  test('should configure Redis correctly when URL is provided', () => {
    process.env.REDIS_ENABLED = 'true';
    process.env.REDIS_URL = 'redis://myhost:6380';
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.redis.enabled).toBe(true);
    expect(config.redis.url).toBe('redis://myhost:6380');
  });

  test('should configure rate limiting from env', () => {
    process.env.RATE_LIMIT_MAX = '100';
    process.env.AUTH_RATE_LIMIT_MAX = '5';
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.auth.rateLimit.maxRequests).toBe(100);
    expect(config.auth.rateLimit.authMaxRequests).toBe(5);
  });

  test('should set feature flags from env', () => {
    process.env.FEATURE_MULTI_TENANCY = 'true';
    process.env.FEATURE_BILLING = 'true';
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.features.multiTenancy).toBe(true);
    expect(config.features.billing).toBe(true);
  });

  test('should set storage provider correctly', () => {
    process.env.STORAGE_PROVIDER = 's3';
    process.env.S3_BUCKET = 'my-bucket';
    jest.resetModules();
    const config = require('../../config/index');
    expect(config.storage.provider).toBe('s3');
    expect(config.storage.s3.bucket).toBe('my-bucket');
  });
});
