/**
 * Input Validation & Sanitization Module
 *
 * Pure utility functions for sanitising user input, validating payloads,
 * and normalising URLs. No external state — safe to import anywhere.
 *
 * Usage:
 *   const { sanitizeString, sanitizeObject, isValidSessionId, validateCommandResultPayload, normalizeUrl } = require('./modules/validation');
 */

'use strict';

const HTML_ESCAPE_MAP = {
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#x27;',
  '&': '&amp;',
};

/**
 * Sanitize a string by escaping HTML special characters and truncating.
 * @param {*} s - Input value
 * @param {number} [max=2000] - Maximum output length
 * @returns {*} Sanitized string (or original value if not a string)
 */
function sanitizeString(s, max = 2000) {
  if (typeof s !== 'string') return s;
  return s
    .replace(/[<>"'&]/g, (ch) => HTML_ESCAPE_MAP[ch])
    .substring(0, max);
}

/**
 * Recursively sanitize all string values inside an object/array.
 * @param {*} obj - Input object or array
 * @param {number} [depth=0] - Current recursion depth (max 6)
 * @returns {*} Sanitized clone
 */
function sanitizeObject(obj, depth = 0) {
  if (depth > 6 || obj === null || typeof obj !== 'object') return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const k in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    const v = obj[k];
    if (typeof v === 'string') out[k] = sanitizeString(v, 2000);
    else if (typeof v === 'object') out[k] = sanitizeObject(v, depth + 1);
    else out[k] = v;
  }
  return out;
}

/**
 * Check whether a value is a valid session identifier (non-empty string or number).
 * @param {*} val
 * @returns {boolean}
 */
function isValidSessionId(val) {
  return !!val && (typeof val === 'string' || typeof val === 'number');
}

/**
 * Validate a command-result payload before sending it to the backend.
 * @param {*} payload
 * @returns {{ valid: boolean, reason?: string }}
 */
function validateCommandResultPayload(payload) {
  if (!payload || typeof payload !== 'object')
    return { valid: false, reason: 'not_object' };
  if (!payload.id)
    return { valid: false, reason: 'missing_id' };
  if (!payload.status || typeof payload.status !== 'string')
    return { valid: false, reason: 'missing_status' };
  return { valid: true };
}

/**
 * Normalise a URL string — adds http:// scheme if missing and strips trailing slash.
 * @param {string} url
 * @returns {string}
 */
function normalizeUrl(url) {
  if (!url) return '';
  let u = url.trim();
  if (!/^https?:\/\//i.test(u)) {
    u = 'http://' + u;
  }
  if (u.endsWith('/')) u = u.slice(0, -1);
  return u;
}

module.exports = {
  sanitizeString,
  sanitizeObject,
  isValidSessionId,
  validateCommandResultPayload,
  normalizeUrl,
};
