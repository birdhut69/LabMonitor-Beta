const pino = require('pino');
const os = require('os');

const isWindows = os.platform() === 'win32';

// Strip emoji/unicode symbols that corrupt Windows CMD/PowerShell output
function stripEmoji(str) {
  if (typeof str !== 'string') return str;
  return str.replace(/[\u{1F300}-\u{1F9FF}\u{2600}-\u{27BF}\u{2B50}\u{FE0F}\u{200D}\u{2705}\u{274C}\u{26A0}\u{2139}\u{1F680}\u{1F4CA}\u{1F4BA}\u{1F512}\u{1F50C}\u{1F4FA}\u{1F6E1}]/gu, '[*]');
}

const pinoOptions = {
  level: process.env.LOG_LEVEL || 'info',
  timestamp: pino.stdTimeFunctions.isoTime
};

// On Windows, add a custom formatter to strip emojis from log messages
if (isWindows) {
  pinoOptions.formatters = {
    log(obj) {
      const result = { ...obj };
      if (typeof result.msg === 'string') result.msg = stripEmoji(result.msg);
      return result;
    }
  };
}

const logger = pino(pinoOptions);

module.exports = logger;
