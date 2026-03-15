/**
 * Escape Regex Utility
 * Prevents ReDoS (Regular Expression Denial of Service) attacks
 * by escaping special regex characters in user input
 */

/**
 * Escape special regex characters in a string
 * @param {string} str - The string to escape
 * @returns {string} - Escaped string safe for use in RegExp
 */
function escapeRegex(str) {
  if (typeof str !== 'string') {
    return '';
  }
  // Escape all special regex characters: . * + ? ^ $ { } ( ) | [ ] \
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Create a safe regex pattern from user input
 * @param {string} pattern - User input pattern
 * @param {string} flags - Regex flags (default: 'i' for case-insensitive)
 * @returns {RegExp} - Safe RegExp object
 */
function safeRegex(pattern, flags = 'i') {
  const escaped = escapeRegex(pattern);
  return new RegExp(escaped, flags);
}

/**
 * Create a MongoDB-compatible regex query from user input
 * @param {string} pattern - User input pattern
 * @param {Object} options - Options
 * @param {boolean} options.startsWith - Match from start
 * @param {boolean} options.endsWith - Match at end
 * @param {boolean} options.exact - Exact match
 * @param {string} options.flags - Regex flags
 * @returns {Object} - MongoDB regex query object
 */
function mongoRegex(pattern, options = {}) {
  const { startsWith = false, endsWith = false, exact = false, flags = 'i' } = options;
  
  let escaped = escapeRegex(pattern);
  
  if (exact) {
    escaped = `^${escaped}$`;
  } else if (startsWith && endsWith) {
    escaped = `^${escaped}$`;
  } else if (startsWith) {
    escaped = `^${escaped}`;
  } else if (endsWith) {
    escaped = `${escaped}$`;
  }
  
  return { $regex: escaped, $options: flags };
}

module.exports = {
  escapeRegex,
  safeRegex,
  mongoRegex
};
