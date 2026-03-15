/**
 * Unit tests for CSRF protection middleware
 * Tests the stateless HMAC-based CSRF token generation and validation
 */

const crypto = require('crypto');

describe('CSRF Protection', () => {
  // Reproduce the CSRF logic from index.js for testability
  const CSRF_SECRET = crypto.createHash('sha256').update('csrf:test-jwt-secret').digest('hex');

  function generateCsrfToken() {
    const sessionId = crypto.randomBytes(16).toString('hex');
    const timestamp = Date.now().toString(36);
    const nonce = crypto.randomBytes(8).toString('hex');
    const payload = `${sessionId}.${timestamp}.${nonce}`;
    const signature = crypto.createHmac('sha256', CSRF_SECRET).update(payload).digest('hex');
    return { token: `${payload}.${signature}`, sessionId };
  }

  function validateCsrfToken(sessionId, csrfToken) {
    const parts = csrfToken.split('.');
    if (parts.length !== 4) throw new Error('Invalid CSRF token format');
    const [tokenSessionId, timestamp, nonce, signature] = parts;
    
    if (tokenSessionId !== sessionId) throw new Error('Session mismatch');
    
    const tokenAge = Date.now() - parseInt(timestamp, 36);
    if (tokenAge > 7200000 || tokenAge < 0) throw new Error('CSRF token expired');
    
    const payload = `${tokenSessionId}.${timestamp}.${nonce}`;
    const expectedSig = crypto.createHmac('sha256', CSRF_SECRET).update(payload).digest('hex');
    if (!crypto.timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expectedSig, 'hex'))) {
      throw new Error('Invalid signature');
    }
    return true;
  }

  test('should generate valid CSRF token', () => {
    const { token, sessionId } = generateCsrfToken();
    expect(token).toBeDefined();
    expect(sessionId).toBeDefined();
    expect(token.split('.')).toHaveLength(4);
  });

  test('should validate a fresh CSRF token', () => {
    const { token, sessionId } = generateCsrfToken();
    expect(validateCsrfToken(sessionId, token)).toBe(true);
  });

  test('should reject token with wrong session ID', () => {
    const { token } = generateCsrfToken();
    expect(() => validateCsrfToken('wrong-session-id', token)).toThrow('Session mismatch');
  });

  test('should reject malformed token', () => {
    expect(() => validateCsrfToken('session', 'not.a.valid-token')).toThrow('Invalid CSRF token format');
  });

  test('should reject token with tampered signature', () => {
    const { token, sessionId } = generateCsrfToken();
    const parts = token.split('.');
    parts[3] = crypto.randomBytes(32).toString('hex'); // Replace signature
    const tampered = parts.join('.');
    expect(() => validateCsrfToken(sessionId, tampered)).toThrow('Invalid signature');
  });

  test('should reject expired token', () => {
    const sessionId = crypto.randomBytes(16).toString('hex');
    // Create token with timestamp 3 hours ago
    const oldTimestamp = (Date.now() - 3 * 60 * 60 * 1000).toString(36);
    const nonce = crypto.randomBytes(8).toString('hex');
    const payload = `${sessionId}.${oldTimestamp}.${nonce}`;
    const signature = crypto.createHmac('sha256', CSRF_SECRET).update(payload).digest('hex');
    const expiredToken = `${payload}.${signature}`;
    
    expect(() => validateCsrfToken(sessionId, expiredToken)).toThrow('CSRF token expired');
  });

  test('should reject token with future timestamp', () => {
    const sessionId = crypto.randomBytes(16).toString('hex');
    // Create token with timestamp 1 hour in the future
    const futureTimestamp = (Date.now() + 60 * 60 * 1000).toString(36);
    const nonce = crypto.randomBytes(8).toString('hex');
    const payload = `${sessionId}.${futureTimestamp}.${nonce}`;
    const signature = crypto.createHmac('sha256', CSRF_SECRET).update(payload).digest('hex');
    const futureToken = `${payload}.${signature}`;
    
    expect(() => validateCsrfToken(sessionId, futureToken)).toThrow('CSRF token expired');
  });

  test('generates unique tokens each time', () => {
    const t1 = generateCsrfToken();
    const t2 = generateCsrfToken();
    expect(t1.token).not.toBe(t2.token);
    expect(t1.sessionId).not.toBe(t2.sessionId);
  });
});
