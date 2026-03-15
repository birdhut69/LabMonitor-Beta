/**
 * Global test setup
 * Runs before all tests
 */

// Suppress console output during tests unless DEBUG is set
if (!process.env.DEBUG) {
  global.console = {
    ...console,
    log: jest.fn(),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn() // Keep errors visible
  };
}

// Set test environment variables
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-do-not-use-in-production';
process.env.SESSION_SECRET = 'test-session-secret-do-not-use-in-production';
process.env.ENCRYPTION_KEY = 'test-encryption-key-32-chars!xz';
process.env.MONGODB_URI = 'mongodb://localhost:27017/labmonitor-test';
process.env.PORT = '4001';
process.env.REDIS_ENABLED = 'false';
process.env.EMAIL_ENABLED = 'false';
process.env.MONITORING_ENABLED = 'false';

// Global test timeout
jest.setTimeout(30000);

// Mock prom-client to avoid ELDHISTOGRAM native-module errors in test env.
// The metrics module is loaded transitively by index.js and various services.
jest.mock('prom-client', () => {
  const noopGauge = { inc: jest.fn(), dec: jest.fn(), set: jest.fn(), labels: jest.fn().mockReturnThis() };
  const noopCounter = { inc: jest.fn(), labels: jest.fn().mockReturnThis() };
  const noopHistogram = { observe: jest.fn(), labels: jest.fn().mockReturnThis(), startTimer: jest.fn(() => jest.fn()) };
  return {
    collectDefaultMetrics: jest.fn(),
    register: { metrics: jest.fn().mockResolvedValue(''), contentType: 'text/plain', clear: jest.fn(), getSingleMetric: jest.fn() },
    Gauge: jest.fn(() => ({ ...noopGauge })),
    Counter: jest.fn(() => ({ ...noopCounter })),
    Histogram: jest.fn(() => ({ ...noopHistogram })),
    Summary: jest.fn(() => ({ observe: jest.fn(), labels: jest.fn().mockReturnThis() })),
  };
});

// NOTE: mongoose is NOT globally mocked. Integration / e2e tests use real
// mongoose via MongoMemoryServer (test/setupMongo.js). If a pure unit test
// needs a mock, it should add jest.mock('mongoose', ...) at its own file level.

// Global test utilities
global.testUtils = {
  /**
   * Generate a random test email
   */
  randomEmail: () => `test-${Date.now()}-${Math.random().toString(36).substring(7)}@example.com`,
  
  /**
   * Generate a random username
   */
  randomUsername: () => `testuser_${Date.now()}_${Math.random().toString(36).substring(7)}`,
  
  /**
   * Generate a random device ID
   */
  randomDeviceId: () => `device-${Date.now()}-${Math.random().toString(36).substring(7)}`,
  
  /**
   * Sleep/delay for testing async operations
   */
  sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
  
  /**
   * Mock request object
   */
  mockReq: (overrides = {}) => ({
    body: {},
    params: {},
    query: {},
    headers: {},
    user: null,
    ...overrides
  }),
  
  /**
   * Mock response object
   */
  mockRes: () => {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    res.send = jest.fn().mockReturnValue(res);
    res.sendStatus = jest.fn().mockReturnValue(res);
    res.set = jest.fn().mockReturnValue(res);
    return res;
  },
  
  /**
   * Mock next function
   */
  mockNext: () => jest.fn()
};

// Clean up after all tests
afterAll(async () => {
  // Give time for async operations to complete
  await new Promise(resolve => setTimeout(resolve, 500));
});
