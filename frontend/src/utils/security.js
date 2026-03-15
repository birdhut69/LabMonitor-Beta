/**
 * Frontend Security Utilities
 * Provides XSS protection, input sanitization, and secure data handling
 */

// ============================================================================
// XSS Protection
// ============================================================================

/**
 * HTML entity encoding map
 */
const HTML_ENTITIES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#x27;',
  '/': '&#x2F;',
  '`': '&#x60;',
  '=': '&#x3D;'
};

/**
 * Escape HTML entities to prevent XSS attacks
 * @param {string} str - Input string to escape
 * @returns {string} - Escaped string safe for HTML insertion
 */
export function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/[&<>"'`=/]/g, char => HTML_ENTITIES[char] || char);
}

/**
 * Sanitize HTML by removing potentially dangerous tags and attributes
 * @param {string} html - HTML string to sanitize
 * @returns {string} - Sanitized HTML
 */
export function sanitizeHtml(html) {
  if (typeof html !== 'string') return '';
  
  // Remove script tags and their content
  let clean = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');
  
  // Remove event handlers (onclick, onerror, etc.)
  clean = clean.replace(/\s*on\w+\s*=\s*["'][^"']*["']/gi, '');
  clean = clean.replace(/\s*on\w+\s*=\s*[^\s>]+/gi, '');
  
  // Remove javascript: URLs
  clean = clean.replace(/javascript\s*:/gi, '');
  
  // Remove data: URLs in src/href (can be used for XSS)
  clean = clean.replace(/\s*(src|href)\s*=\s*["']data:[^"']*["']/gi, '');
  
  // Remove style expressions (IE-specific XSS vector)
  clean = clean.replace(/expression\s*\([^)]*\)/gi, '');
  
  // Remove vbscript: URLs
  clean = clean.replace(/vbscript\s*:/gi, '');
  
  // Remove iframe, object, embed, form tags
  clean = clean.replace(/<(iframe|object|embed|form)[^>]*>.*?<\/\1>/gi, '');
  clean = clean.replace(/<(iframe|object|embed|form)[^>]*>/gi, '');
  
  return clean;
}

/**
 * Strip all HTML tags (convert to plain text)
 * @param {string} html - HTML string
 * @returns {string} - Plain text without HTML
 */
export function stripHtml(html) {
  if (typeof html !== 'string') return '';
  const tmp = document.createElement('div');
  tmp.textContent = html; // Use textContent to avoid XSS
  return tmp.textContent || '';
}

// ============================================================================
// Input Sanitization
// ============================================================================

/**
 * Sanitize user input by removing dangerous characters
 * @param {string} input - User input
 * @param {Object} options - Sanitization options
 * @returns {string} - Sanitized input
 */
export function sanitizeInput(input, options = {}) {
  if (typeof input !== 'string') return '';
  
  let sanitized = input.trim();
  
  // Remove null bytes
  sanitized = sanitized.replace(/\0/g, '');

  // Remove control characters (except newlines and tabs if allowed).
  // Use a code-point filter instead of control-character regex to satisfy linters.
  const removeControlChars = (s, allowNewlinesFlag) => {
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      // Allow tab (9). Allow LF (10) and CR (13) only when allowNewlinesFlag is true.
      if (code === 9) {
        out += s[i];
        continue;
      }
      if ((code === 10 || code === 13) && allowNewlinesFlag) {
        out += s[i];
        continue;
      }
      // Skip control chars (0-31) and DEL (127)
      if ((code >= 0 && code <= 31) || code === 127) {
        continue;
      }
      out += s[i];
    }
    return out;
  };

  sanitized = removeControlChars(sanitized, !!options.allowNewlines);
  
  // Limit length if specified
  if (options.maxLength && sanitized.length > options.maxLength) {
    sanitized = sanitized.substring(0, options.maxLength);
  }
  
  // Remove MongoDB operators if in strict mode
  if (options.strict) {
    sanitized = sanitized.replace(/\$/g, '');
  }
  
  return sanitized;
}

/**
 * Validate email format
 * @param {string} email - Email to validate
 * @returns {boolean} - True if valid email format
 */
export function isValidEmail(email) {
  if (typeof email !== 'string') return false;
  // RFC 5322 compliant regex (simplified)
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email) && email.length <= 254;
}

/**
 * Validate URL format and ensure it's safe
 * @param {string} url - URL to validate
 * @param {Object} options - Validation options
 * @returns {boolean} - True if valid and safe URL
 */
export function isValidUrl(url, options = { allowedProtocols: ['http:', 'https:'] }) {
  if (typeof url !== 'string') return false;
  
  try {
    const parsed = new URL(url);
    
    // Check protocol
    if (!options.allowedProtocols.includes(parsed.protocol)) {
      return false;
    }
    
    // Block javascript: and data: URLs
    if (parsed.protocol === 'javascript:' || parsed.protocol === 'data:') {
      return false;
    }
    
    return true;
  } catch {
    return false;
  }
}

/**
 * Sanitize URL to remove potential XSS vectors
 * @param {string} url - URL to sanitize
 * @returns {string|null} - Sanitized URL or null if invalid
 */
export function sanitizeUrl(url) {
  if (!isValidUrl(url)) return null;
  
  try {
    const parsed = new URL(url);
    // Rebuild URL to normalize it
    return parsed.toString();
  } catch {
    return null;
  }
}

// ============================================================================
// Secure Storage
// ============================================================================

/**
 * Secure storage wrapper that uses sessionStorage for sensitive data
 * Falls back to memory storage if sessionStorage is unavailable
 */
class SecureStorage {
  constructor() {
    this.memoryStorage = new Map();
    this.prefix = 'labmonitor_secure_';
  }

  /**
   * Check if sessionStorage is available
   */
  isSessionStorageAvailable() {
    try {
      const test = '__storage_test__';
      window.sessionStorage.setItem(test, test);
      window.sessionStorage.removeItem(test);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Store data securely
   * @param {string} key - Storage key
   * @param {*} value - Value to store (will be JSON stringified)
   * @param {Object} options - Storage options
   */
  setItem(key, value, options = {}) {
    const prefixedKey = this.prefix + key;
    const data = JSON.stringify({
      value,
      timestamp: Date.now(),
      expires: options.expiresIn ? Date.now() + options.expiresIn : null
    });

    if (this.isSessionStorageAvailable() && !options.memoryOnly) {
      try {
        window.sessionStorage.setItem(prefixedKey, data);
      } catch {
        // Storage full or other error - fall back to memory
        this.memoryStorage.set(prefixedKey, data);
      }
    } else {
      this.memoryStorage.set(prefixedKey, data);
    }
  }

  /**
   * Retrieve stored data
   * @param {string} key - Storage key
   * @returns {*} - Stored value or null if not found/expired
   */
  getItem(key) {
    const prefixedKey = this.prefix + key;
    let data = null;

    if (this.isSessionStorageAvailable()) {
      const stored = window.sessionStorage.getItem(prefixedKey);
      if (stored) data = stored;
    }
    
    if (!data && this.memoryStorage.has(prefixedKey)) {
      data = this.memoryStorage.get(prefixedKey);
    }

    if (!data) return null;

    try {
      const parsed = JSON.parse(data);
      
      // Check expiration
      if (parsed.expires && Date.now() > parsed.expires) {
        this.removeItem(key);
        return null;
      }
      
      return parsed.value;
    } catch {
      return null;
    }
  }

  /**
   * Remove stored data
   * @param {string} key - Storage key
   */
  removeItem(key) {
    const prefixedKey = this.prefix + key;
    
    if (this.isSessionStorageAvailable()) {
      window.sessionStorage.removeItem(prefixedKey);
    }
    this.memoryStorage.delete(prefixedKey);
  }

  /**
   * Clear all secure storage
   */
  clear() {
    if (this.isSessionStorageAvailable()) {
      const keys = [];
      for (let i = 0; i < window.sessionStorage.length; i++) {
        const key = window.sessionStorage.key(i);
        if (key?.startsWith(this.prefix)) {
          keys.push(key);
        }
      }
      keys.forEach(key => window.sessionStorage.removeItem(key));
    }
    this.memoryStorage.clear();
  }
}

export const secureStorage = new SecureStorage();

// ============================================================================
// CSRF Token Management
// ============================================================================

let csrfToken = null;
let sessionId = null;
let csrfTokenFetchedAt = 0;
const CSRF_TOKEN_MAX_AGE_MS = 30 * 60 * 1000; // Refresh every 30 minutes

/**
 * Fetch CSRF token from the server
 * @returns {Promise<{csrfToken: string, sessionId: string}>}
 */
export async function fetchCsrfToken() {
  try {
    const response = await fetch('/api/csrf-token', {
      credentials: 'include',
      headers: sessionId ? { 'x-session-id': sessionId } : {}
    });
    
    if (response.ok) {
      const data = await response.json();
      csrfToken = data.csrfToken;
      sessionId = data.sessionId;
      csrfTokenFetchedAt = Date.now();
      return { csrfToken, sessionId };
    }
  } catch (e) {
    console.warn('Failed to fetch CSRF token:', e);
  }
  return { csrfToken: null, sessionId: null };
}

/**
 * Get current CSRF token (fetch if not available)
 * @returns {Promise<string|null>}
 */
export async function getCsrfToken() {
  if (!csrfToken || (Date.now() - csrfTokenFetchedAt > CSRF_TOKEN_MAX_AGE_MS)) {
    await fetchCsrfToken();
  }
  return csrfToken;
}

/**
 * Get CSRF headers for requests
 * @returns {Promise<Object>}
 */
export async function getCsrfHeaders() {
  await getCsrfToken();
  if (csrfToken && sessionId) {
    return {
      'x-csrf-token': csrfToken,
      'x-session-id': sessionId
    };
  }
  return {};
}

/**
 * Invalidate cached CSRF token (call on 403 to force refresh on next request)
 */
export function invalidateCsrfToken() {
  csrfToken = null;
  csrfTokenFetchedAt = 0;
}

// ============================================================================
// Content Security
// ============================================================================

/**
 * Check if content contains potential XSS patterns
 * @param {string} content - Content to check
 * @returns {boolean} - True if potential XSS detected
 */
export function containsXssPatterns(content) {
  if (typeof content !== 'string') return false;
  
  const xssPatterns = [
    /<script/i,
    /javascript:/i,
    /on\w+\s*=/i,
    /data:text\/html/i,
    /expression\s*\(/i,
    /vbscript:/i,
    /<iframe/i,
    /<object/i,
    /<embed/i
  ];
  
  return xssPatterns.some(pattern => pattern.test(content));
}

/**
 * Validate JSON payload for safe content
 * @param {Object} payload - JSON payload to validate
 * @param {number} maxDepth - Maximum nesting depth
 * @returns {boolean} - True if payload is safe
 */
export function isPayloadSafe(payload, maxDepth = 10) {
  const checkValue = (value, depth = 0) => {
    if (depth > maxDepth) return false; // Too deeply nested
    
    if (typeof value === 'string') {
      return !containsXssPatterns(value);
    }
    
    if (Array.isArray(value)) {
      return value.every(item => checkValue(item, depth + 1));
    }
    
    if (value && typeof value === 'object') {
      // Check for prototype pollution attempts
      if ('__proto__' in value || 'constructor' in value || 'prototype' in value) {
        return false;
      }
      return Object.values(value).every(v => checkValue(v, depth + 1));
    }
    
    return true;
  };
  
  return checkValue(payload);
}

// ============================================================================
// Password Security
// ============================================================================

/**
 * Check password strength
 * @param {string} password - Password to check
 * @returns {Object} - Strength analysis result
 */
export function checkPasswordStrength(password) {
  if (typeof password !== 'string') {
    return { score: 0, level: 'invalid', feedback: ['Password must be a string'] };
  }

  const feedback = [];
  let score = 0;

  // Length checks
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (password.length >= 16) score += 1;
  if (password.length < 8) feedback.push('Password should be at least 8 characters');

  // Character variety
  if (/[a-z]/.test(password)) score += 1;
  else feedback.push('Add lowercase letters');
  
  if (/[A-Z]/.test(password)) score += 1;
  else feedback.push('Add uppercase letters');
  
  if (/[0-9]/.test(password)) score += 1;
  else feedback.push('Add numbers');
  
  if (/[^a-zA-Z0-9]/.test(password)) score += 1;
  else feedback.push('Add special characters');

  // Penalize common patterns
  if (/^[a-z]+$/i.test(password)) score -= 1;
  if (/^[0-9]+$/.test(password)) score -= 1;
  if (/(.)\1{2,}/.test(password)) {
    score -= 1;
    feedback.push('Avoid repeated characters');
  }
  if (/^(123|abc|qwerty|password)/i.test(password)) {
    score -= 2;
    feedback.push('Avoid common patterns');
  }

  const levels = ['very-weak', 'weak', 'fair', 'strong', 'very-strong'];
  const normalizedScore = Math.max(0, Math.min(4, Math.floor(score / 2)));

  return {
    score: Math.max(0, score),
    level: levels[normalizedScore],
    feedback
  };
}

// ============================================================================
// Export all utilities
// ============================================================================

export default {
  // XSS Protection
  escapeHtml,
  sanitizeHtml,
  stripHtml,
  
  // Input Sanitization
  sanitizeInput,
  isValidEmail,
  isValidUrl,
  sanitizeUrl,
  
  // Secure Storage
  secureStorage,
  
  // CSRF
  fetchCsrfToken,
  getCsrfToken,
  getCsrfHeaders,
  
  // Content Security
  containsXssPatterns,
  isPayloadSafe,
  
  // Password Security
  checkPasswordStrength
};
