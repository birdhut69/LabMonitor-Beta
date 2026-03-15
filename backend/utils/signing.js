const crypto = require('crypto');

/**
 * Create a deterministic string from an object for signing.
 * Uses JSON.stringify with stable key ordering.
 */
function canonicalString(obj) {
  if (!obj || typeof obj !== 'object') return String(obj);
  const keys = Object.keys(obj).sort();
  const parts = [];
  for (const k of keys) {
    const v = obj[k];
    if (v && typeof v === 'object') {
      parts.push(`${k}:${canonicalString(v)}`);
    } else {
      parts.push(`${k}:${String(v)}`);
    }
  }
  return `{${parts.join(',')}}`;
}

/**
 * Sign a payload object using HMAC-SHA256 and return hex signature.
 * If key is falsy returns null.
 */
function signPayload(payload, key) {
  if (!key) return null;
  const ts = Date.now();
  // include timestamp in a canonical object to avoid replay
  const toSign = { ts, payload };
  const s = canonicalString(toSign);
  const h = crypto.createHmac('sha256', key).update(s, 'utf8').digest('hex');
  return { signature: h, ts };
}

/**
 * Verify a signature produced by signPayload.
 * Returns true if valid, false otherwise.
 */
function verifySignature(payload, signature, ts, key, maxAgeMs = 5 * 60 * 1000) {
  if (!key) return false;
  if (!signature || !ts) return false;
  const now = Date.now();
  if (Math.abs(now - Number(ts)) > maxAgeMs) return false;
  const toSign = { ts: Number(ts), payload };
  const s = canonicalString(toSign);
  const expected = crypto.createHmac('sha256', key).update(s, 'utf8').digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'));
}

module.exports = { canonicalString, signPayload, verifySignature };
