/**
 * LabMonitor Admin Master — Diagnostics Unit Tests
 */

const { scrubSecrets } = require('../src/main/diagnostics');

describe('Diagnostics', () => {
  test('scrubSecrets redacts JWT_SECRET', () => {
    const input = 'JWT_SECRET=abc123supersecret\nPORT=4000';
    const output = scrubSecrets(input);
    expect(output).toContain('JWT_SECRET=***REDACTED***');
    expect(output).toContain('PORT=4000');
    expect(output).not.toContain('abc123supersecret');
  });

  test('scrubSecrets redacts SESSION_SECRET', () => {
    const input = 'SESSION_SECRET=mysessionsecret';
    const output = scrubSecrets(input);
    expect(output).toContain('***REDACTED***');
    expect(output).not.toContain('mysessionsecret');
  });

  test('scrubSecrets redacts JWT tokens', () => {
    const token = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const input = `Authorization: Bearer ${token}`;
    const output = scrubSecrets(input);
    expect(output).toContain('***JWT_REDACTED***');
    expect(output).not.toContain(token);
  });

  test('scrubSecrets preserves non-secret content', () => {
    const input = 'PORT=4000\nNODE_ENV=production\nHOST=0.0.0.0';
    const output = scrubSecrets(input);
    expect(output).toBe(input);
  });
});
