// Minimal logger used by routes. If you have a preferred logger, replace this file.
const util = require('util');

const formatArgs = (level, args) => {
  const time = new Date().toISOString();
  const rest = Array.from(args).map(a => (typeof a === 'string' ? a : util.inspect(a, { depth: 3 }))).join(' ');
  return `${time} ${level} ${rest}`;
};

module.exports = {
  info: function () {
    console.log(formatArgs('[INFO]', arguments));
  },
  warn: function () {
    console.warn(formatArgs('[WARN]', arguments));
  },
  error: function () {
    console.error(formatArgs('[ERROR]', arguments));
  },
  debug: function () {
    if (process.env.DEBUG) {
      console.debug(formatArgs('[DEBUG]', arguments));
    }
  }
};
