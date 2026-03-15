module.exports = {
  testEnvironment: 'node',
  testTimeout: 30000,
  
  // Coverage configuration - include all production source code
  collectCoverage: true,
  collectCoverageFrom: [
    'routes/**/*.js',
    'controllers/**/*.js',
    'services/**/*.js',
    'middleware/**/*.js',
    'models/**/*.js',
    'utils/**/*.js',
    'workers/**/*.js',
    'config/**/*.js',
    // Exclusions — non-production / generated code
    '!**/node_modules/**',
    '!**/test/**',
    '!**/coverage/**',
    '!**/logs/**',
    '!**/uploads/**',
    '!**/screenshots/**',
    '!jest.config.js',
    '!index.js',           // Entry point — tested via E2E
    '!**/public/**',
    '!**/sfu/**',          // Mediasoup SFU — separate test strategy
    '!**/dev/**',
    '!**/dev-scripts/**',
    '!**/scripts/**',
    '!**/deploy/**',
    '!**/dist/**',
    '!**/build/**',
    '!**/nginx/**',
    '!**/certs/**',
    '!**/mongodump-backup-*/**',
    '!migrate-mongo-config.js',
    '!migrations/**',      // DB migrations — not unit-testable
    '!ecosystem.config.js',

  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html', 'json-summary'],
  coverageThreshold: {
    // Baseline coverage after hardening (measured 2026-03).
    // Ratchet upward as more tests are added — never lower these thresholds.
    global: {
      branches: 10,
      functions: 10,
      lines: 15,
      statements: 15
    },
    // Per-file thresholds for well-tested core modules
    './utils/logger.js': { lines: 50, functions: 0 },
    './utils/encryption.js': { lines: 80, functions: 75 },
    './models/Device.js': { lines: 70, functions: 70 },
    './models/User.js': { lines: 65, functions: 30 },
  },
  
  // Test patterns
  testMatch: [
    '**/test/**/*.test.js',
    '**/test/**/*.spec.js'
  ],
  
  // Setup files
  setupFilesAfterEnv: ['<rootDir>/test/setup.js'],
  
  // Module paths
  moduleDirectories: ['node_modules', '<rootDir>'],
  
  // Jest 29+ handles node: protocol imports natively — no moduleNameMapper needed
  
  // Ignore patterns
  testPathIgnorePatterns: [
    '/node_modules/',
    '/coverage/',
    '/logs/',
    '/uploads/'
  ],
  
  // Verbose output
  verbose: true,
  
  // Clear mocks between tests\n  // restoreMocks implies clearMocks and resetMocks behavior\n  restoreMocks: true
};
