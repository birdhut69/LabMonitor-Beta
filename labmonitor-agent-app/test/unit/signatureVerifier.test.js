/**
 * Tests for modules/signatureVerifier.js
 */
const crypto = require('crypto');
const { init, verifySignatureForPayload, canonicalString } = require('../../modules/signatureVerifier');

describe('signatureVerifier module', () => {
  const SECRET = 'test-secret-key-abc123';

  beforeAll(() => {
    init({ logToFile: jest.fn() }, { signingKey: SECRET, maxAgeMs: 60000 });
  });

  describe('canonicalString', () => {
    it('sorts keys deterministically', () => {
      const a = canonicalString({ z: 1, a: 2 });
      const b = canonicalString({ a: 2, z: 1 });
      expect(a).toBe(b);
    });

    it('handles nested objects', () => {
      const result = canonicalString({ outer: { b: 2, a: 1 } });
      expect(result).toContain('a:1');
      expect(result).toContain('b:2');
    });

    it('handles non-object input', () => {
      expect(canonicalString('hello')).toBe('hello');
      expect(canonicalString(42)).toBe('42');
      expect(canonicalString(null)).toBe('null');
    });
  });

  describe('verifySignatureForPayload', () => {
    /** Helper: produce a valid signature for a given payload+timestamp */
    function sign(payload, ts, key = SECRET) {
      const toSign = { ts: Number(ts), payload };
      const s = canonicalString(toSign);
      return crypto.createHmac('sha256', key).update(s, 'utf8').digest('hex');
    }

    it('returns true for a valid signature', () => {
      const ts = Date.now();
      const payload = { type: 'shutdown', targets: ['dev-1'] };
      const sig = sign(payload, ts);
      expect(verifySignatureForPayload(payload, sig, ts)).toBe(true);
    });

    it('returns false for a tampered payload', () => {
      const ts = Date.now();
      const payload = { type: 'shutdown', targets: ['dev-1'] };
      const sig = sign(payload, ts);
      const tampered = { type: 'shutdown', targets: ['dev-hacked'] };
      expect(verifySignatureForPayload(tampered, sig, ts)).toBe(false);
    });

    it('returns false for an expired timestamp', () => {
      const ts = Date.now() - 120000; // 2 minutes ago
      const payload = { type: 'test' };
      const sig = sign(payload, ts);
      // Use maxAgeMs=30000 to make it expired
      expect(verifySignatureForPayload(payload, sig, ts, SECRET, 30000)).toBe(false);
    });

    it('returns false when no signing key configured', () => {
      const ts = Date.now();
      const payload = { type: 'test' };
      const sig = sign(payload, ts);
      // Pass null key override — since module was init'd with a key,
      // we call with explicit null to simulate no key scenario
      expect(verifySignatureForPayload(payload, sig, ts, null, 60000)).toBe(true);
      // Now test with a freshly inited verifier with no key
      init({ logToFile: jest.fn() }, { signingKey: null });
      expect(verifySignatureForPayload(payload, sig, ts)).toBe(false);
      // Restore for subsequent tests
      init({ logToFile: jest.fn() }, { signingKey: SECRET, maxAgeMs: 60000 });
    });

    it('returns false for missing signature', () => {
      expect(verifySignatureForPayload({ a: 1 }, null, Date.now())).toBe(false);
    });

    it('returns false for missing timestamp', () => {
      expect(verifySignatureForPayload({ a: 1 }, 'aabbcc', null)).toBe(false);
    });

    it('returns false for wrong key', () => {
      const ts = Date.now();
      const payload = { type: 'test' };
      const sig = sign(payload, ts, 'wrong-key');
      expect(verifySignatureForPayload(payload, sig, ts)).toBe(false);
    });
  });
});
