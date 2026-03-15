/**
 * Security Hardening Regression Tests
 * 
 * Verifies that critical security fixes remain in place.
 * These tests are intentionally self-contained and read source code
 * to detect regressions without requiring a running server.
 */

const fs = require('fs');
const path = require('path');

const ROUTES_DIR = path.join(__dirname, '../../routes');
const UTILS_DIR = path.join(__dirname, '../../utils');

function readRoute(name) {
  return fs.readFileSync(path.join(ROUTES_DIR, name), 'utf8');
}

describe('Security Hardening Regression Tests', () => {

  describe('Error Message Leakage Prevention', () => {
    const routeFiles = [
      'storage.js',
      'fileDistribution.js',
      'terminal.js',
      'dataRetention.js',
      'attendance.js',
      'billing.js',
      'logs.js',
    ];

    test.each(routeFiles)('%s should not leak error.message in 500 responses', (file) => {
      const src = readRoute(file);
      // Match patterns like: res.status(500).json({ ... error.message ... })
      // or res.status(500).json({ ... err.message ... })
      const leakPattern = /res\.status\(5\d\d\)\.json\(\{[^}]*(?:error|err)\.message[^}]*\}\)/g;
      const matches = src.match(leakPattern) || [];
      expect(matches).toEqual([]);
    });

    test('billing.js should not leak error.message in webhook error response', () => {
      const src = readRoute('billing.js');
      expect(src).not.toContain('`Webhook Error: ${error.message}`');
    });
  });

  describe('ReDoS Prevention', () => {
    test('logs.js should use escapeRegex for search queries', () => {
      const src = readRoute('logs.js');
      expect(src).toContain("require('../utils/escapeRegex')");
      // Should not have raw search in $regex
      expect(src).not.toMatch(/\$regex:\s*search\b/);
    });
  });

  describe('SSE Subscriber Caps', () => {
    test('settings.js should have MAX_SSE_SUBSCRIBERS constant', () => {
      const src = readRoute('settings.js');
      expect(src).toMatch(/MAX_SSE_SUBSCRIBERS\s*=\s*\d+/);
      expect(src).toContain('sseSubscribers.size >= MAX_SSE_SUBSCRIBERS');
    });

    test('dashboard.js should have MAX_SSE_SUBSCRIBERS constant', () => {
      const src = readRoute('dashboard.js');
      expect(src).toMatch(/MAX_SSE_SUBSCRIBERS/);
      expect(src).toContain('sseSubscribers.size >= MAX_SSE_SUBSCRIBERS');
    });

    test('mcqTests.js should have MAX_MCQ_SSE_SUBSCRIBERS_PER_TEST constant', () => {
      const src = readRoute('mcqTests.js');
      expect(src).toMatch(/MAX_MCQ_SSE_SUBSCRIBERS_PER_TEST\s*=\s*\d+/);
    });
  });

  describe('Query Limit Caps', () => {
    test('logs.js should cap query limits', () => {
      const src = readRoute('logs.js');
      expect(src).toMatch(/MAX_LOG_LIMIT\s*=\s*\d+/);
      expect(src).toContain('Math.min');
    });
  });

  describe('Dashboard SSE Authentication', () => {
    test('dashboard.js SSE stream should require JWT authentication', () => {
      const src = readRoute('dashboard.js');
      // Should have jwt.verify in the stream handler
      expect(src).toContain('jwt.verify');
      expect(src).toContain("req.query.token");
    });
  });

  describe('CORS Hardening', () => {
    test('index.js should gate Origin:null behind non-production or LAN_TESTING', () => {
      const src = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
      // Should NOT have unconditional origin === 'null' acceptance
      expect(src).not.toMatch(/origin\s*===\s*'null'\)\s*\{?\s*\n?\s*return\s+cb\(null,\s*true\)/);
      // Should have a guard
      expect(src).toMatch(/origin\s*===\s*'null'.*!isProduction/);
    });

    test('index.js should gate private IP CORS behind LAN_TESTING in production', () => {
      const src = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
      expect(src).toContain('allowLanCors');
      expect(src).toMatch(/LAN_TESTING.*'true'/);
    });
  });

  describe('Refresh Token Security', () => {
    test('auth.js should implement reuse detection with family revocation', () => {
      const src = readRoute('auth.js');
      expect(src).toContain('revokeFamily');
      expect(src).toContain('doc.revoked');
      expect(src).toContain('doc.family');
    });
  });

  describe('Graceful Shutdown', () => {
    test('index.js should call screenshotWSS.destroy() in gracefulShutdown', () => {
      const src = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
      expect(src).toContain('screenshotWSS.destroy');
    });

    test('index.js should stop broadcastWebSocketServer in gracefulShutdown', () => {
      const src = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
      expect(src).toContain('broadcastWebSocketServer.stop');
    });

    test('index.js should stop background workers in gracefulShutdown', () => {
      const src = fs.readFileSync(path.join(__dirname, '../../index.js'), 'utf8');
      expect(src).toContain('sessionCleaner.stop');
      expect(src).toContain('screenshotCleanup');
      expect(src).toContain('commandRetry');
    });
  });

  describe('WebSocket Timer Cleanup', () => {
    test('websocket-server.js batcher stats interval should have .unref()', () => {
      const src = fs.readFileSync(path.join(__dirname, '../../websocket-server.js'), 'utf8');
      // The batcher stats interval should have .unref() to not prevent exit
      expect(src).toMatch(/batcherStatsInterval.*\.unref\(\)/s);
    });
  });

  describe('safeError middleware', () => {
    test('should strip message key from 5xx responses', () => {
      const src = fs.readFileSync(path.join(UTILS_DIR, 'safeError.js'), 'utf8');
      expect(src).toMatch(/SENSITIVE_KEYS.*message/);
    });
  });

  describe('Password Security', () => {
    test('User model toJSON should not expose passwordHash', () => {
      const src = fs.readFileSync(path.join(__dirname, '../../models/User.js'), 'utf8');
      expect(src).toMatch(/delete.*passwordHash|passwordHash.*delete/);
    });

    test('seedAdmin should require SEED_ADMIN_PASSWORD in production', () => {
      const src = fs.readFileSync(path.join(UTILS_DIR, 'seedAdmin.js'), 'utf8');
      expect(src).toContain('SEED_ADMIN_PASSWORD');
      expect(src).toContain('production');
    });
  });

  describe('escapeRegex utility', () => {
    const { escapeRegex } = require('../../utils/escapeRegex');

    test('should escape regex special characters', () => {
      const input = 'test.*()+?[]{}|\\^$';
      const escaped = escapeRegex(input);
      expect(escaped).not.toContain('.*');
      // Should be safe to use in RegExp
      expect(() => new RegExp(escaped)).not.toThrow();
    });

    test('should handle empty string', () => {
      expect(escapeRegex('')).toBe('');
    });

    test('should handle normal strings unchanged', () => {
      expect(escapeRegex('hello world')).toBe('hello world');
    });
  });
});
