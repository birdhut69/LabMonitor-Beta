/**
 * Shell Utilities Module
 *
 * Provides cross-platform helpers for executing shell commands,
 * PowerShell scripts, and reading Windows registry values.
 *
 * Usage:
 *   const { executeCommand, executePowerShell, readRegistryValue } = require('./modules/shellUtils');
 */

'use strict';

const { exec } = require('child_process');

// Default logger — overridden via init(ctx) when an AgentContext is provided.
let _log = console.log;

/**
 * Initialise the module with an AgentContext (optional).
 * @param {Object} ctx - AgentContext with logToFile
 */
function init(ctx) {
  if (ctx && typeof ctx.logToFile === 'function') {
    _log = ctx.logToFile;
  }
}

/**
 * Execute a shell command and return stdout.
 * @param {string} command - Command string to execute
 * @param {Object} [options] - child_process.exec options overrides
 * @returns {Promise<string>} stdout
 */
function executeCommand(command, options = {}) {
  return new Promise((resolve, reject) => {
    const execOptions = {
      timeout: options.timeout || 30000,
      maxBuffer: options.maxBuffer || 5 * 1024 * 1024,
      windowsHide: options.windowsHide !== false,
      ...options,
    };
    exec(command, execOptions, (error, stdout, stderr) => {
      if (error) {
        _log(`Command error: ${error.message}`);
        reject(error);
        return;
      }
      if (stderr) {
        _log(`Command stderr: ${stderr}`);
      }
      resolve(stdout);
    });
  });
}

/**
 * Sanitize a string for safe use in a shell command argument.
 * Wraps in double quotes and escapes dangerous characters.
 * @param {string} value
 * @returns {string}
 */
function sanitizeShellArg(value) {
  if (typeof value !== 'string') return '""';
  // Remove null bytes, escape double quotes and backticks (PowerShell interpolation)
  return '"' + value.replace(/\0/g, '').replace(/["`$]/g, '\\$&') + '"';
}

/**
 * Run a PowerShell command (Windows-only convenience wrapper).
 * Uses -EncodedCommand (Base64) to prevent injection — the command is never
 * parsed by the shell as a string, so quotes/backticks/$ are harmless.
 * @param {string} psCommand - PowerShell command string
 * @returns {Promise<string>} stdout
 */
function executePowerShell(psCommand) {
  // Base64-encode the command as UTF-16LE (PowerShell -EncodedCommand format)
  const encoded = Buffer.from(psCommand, 'utf16le').toString('base64');
  return executeCommand(
    `powershell -NoProfile -EncodedCommand ${encoded}`,
    { timeout: 15000 },
  );
}

/**
 * Read a Windows registry value.
 * @param {string} keyPath - Full registry key path
 * @param {string} valueName - Value name to read
 * @returns {Promise<string|null>} The value or null if not found
 */
async function readRegistryValue(keyPath, valueName) {
  try {
    // Sanitize inputs to prevent command injection via reg query
    const safeKeyPath = sanitizeShellArg(keyPath);
    const safeValueName = sanitizeShellArg(valueName);
    const out = await executeCommand(
      `reg query ${safeKeyPath} /v ${safeValueName}`,
      { timeout: 5000 },
    );
    const pattern = new RegExp(
      `\\s+${valueName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+\\S+\\s+(0x[0-9a-fA-F]+|\\d+)`,
      'i',
    );
    const m = out.match(pattern);
    if (m && m[1]) return m[1];
    return out.trim();
  } catch (_err) {
    return null;
  }
}

/**
 * Validate a firewall rule name against a strict allowlist pattern.
 * Only allows alphanumeric chars, underscores, hyphens, and spaces.
 * @param {string} name - The rule name to validate
 * @returns {string|null} The sanitized name or null if invalid
 */
function validateFirewallRuleName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 128) return null;
  // Strip null bytes and check against strict pattern
  const cleaned = name.replace(/\0/g, '');
  if (!/^[a-zA-Z0-9_ -]+$/.test(cleaned)) return null;
  return cleaned;
}

/**
 * Validate a Windows registry DWORD value (integer 0-65535).
 * @param {*} value
 * @returns {number|null}
 */
function validateRegDword(value) {
  const num = parseInt(String(value), 10);
  if (isNaN(num) || num < 0 || num > 65535) return null;
  return num;
}

/**
 * Execute a command safely using execFile (no shell interpolation).
 * @param {string} command - The executable path
 * @param {string[]} args - Array of arguments
 * @param {Object} [options] - child_process.execFile options
 * @returns {Promise<string>} stdout
 */
function executeFileSafe(command, args = [], options = {}) {
  const { execFile } = require('child_process');
  return new Promise((resolve, reject) => {
    const execOptions = {
      timeout: options.timeout || 30000,
      maxBuffer: options.maxBuffer || 5 * 1024 * 1024,
      windowsHide: options.windowsHide !== false,
      ...options,
    };
    execFile(command, args, execOptions, (error, stdout, stderr) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(stdout || '');
    });
  });
}

module.exports = {
  init,
  executeCommand,
  executePowerShell,
  readRegistryValue,
  sanitizeShellArg,
  validateFirewallRuleName,
  validateRegDword,
  executeFileSafe,
};
