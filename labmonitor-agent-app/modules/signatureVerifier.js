/**
 * Signature Verification Module
 *
 * Verifies HMAC-SHA256 signatures on incoming command payloads.
 * The signing key must match the server-side `agent.signingKey`
 * (env AGENT_SIGNING_KEY).
 *
 * Usage:
 *   const { verifySignatureForPayload, init } = require('./modules/signatureVerifier');
 *   init(ctx);
 *   const ok = verifySignatureForPayload(payload, sig, ts);
 */

'use strict';

const crypto = require('crypto');

let _signingKey = null;
let _maxAgeMs = 300000; // 5 minutes default
let _log = console.log;

/**
 * Initialise from AgentContext and loaded config.
 * @param {Object} ctx - AgentContext
 * @param {Object} [opts]
 * @param {string} [opts.signingKey]
 * @param {number} [opts.maxAgeMs]
 */
function init(ctx, opts = {}) {
  if (ctx && typeof ctx.logToFile === 'function') _log = ctx.logToFile;

  const config = (ctx && ctx.config) || {};
  const agentCfg = config.AGENT || {};

  _signingKey =
    opts.signingKey ||
    process.env.AGENT_SIGNING_KEY ||
    agentCfg.signingKey ||
    agentCfg.SIGNING_KEY ||
    null;

  _maxAgeMs = parseInt(
    opts.maxAgeMs ||
      process.env.AGENT_SIGNATURE_MAX_AGE_MS ||
      agentCfg.signatureMaxAgeMs ||
      agentCfg.SIGNATURE_MAX_AGE_MS ||
      '300000',
    10,
  );
}

/**
 * Convert an object to a canonical string for signing.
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
 * Verify an HMAC-SHA256 signature for a command payload.
 * @param {Object} payload - The command payload
 * @param {string} signature - The hex signature string
 * @param {number|string} ts - Timestamp used during signing
 * @param {string} [key] - Override signing key (uses configured key by default)
 * @param {number} [maxAgeMs] - Override max age (uses configured value by default)
 * @returns {boolean}
 */
function verifySignatureForPayload(payload, signature, ts, key, maxAgeMs) {
  try {
    const k = key || _signingKey;
    if (!k) return false;
    if (!signature || !ts) return false;
    const now = Date.now();
    const allowed =
      typeof maxAgeMs === 'number' && maxAgeMs > 0 ? maxAgeMs : _maxAgeMs;
    if (Math.abs(now - Number(ts)) > allowed) return false;

    const toSign = { ts: Number(ts), payload };
    const s = canonicalString(toSign);
    const expected = crypto
      .createHmac('sha256', k)
      .update(s, 'utf8')
      .digest('hex');
    return crypto.timingSafeEqual(
      Buffer.from(expected, 'hex'),
      Buffer.from(signature, 'hex'),
    );
  } catch (e) {
    _log(
      'Signature verification error: ' +
        (e && e.message ? e.message : String(e)),
    );
    return false;
  }
}

module.exports = {
  init,
  verifySignatureForPayload,
  canonicalString,
};
