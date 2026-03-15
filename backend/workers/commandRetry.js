const Command = require('../models/Command');
const { publishToDevice } = require('../utils/redisPubSub');
const logger = require('../utils/logger');
const metrics = require('../utils/metrics');

const POLL_INTERVAL_MS = parseInt(process.env.CMD_RETRY_POLL_MS || '5000');
const MAX_RETRIES = parseInt(process.env.CMD_MAX_RETRIES || '3');

let timer = null;

async function processDueCommands() {
  try {
    const now = new Date();
    // Find pending commands that are due for retry (nextRetryAt == null for fresh ones are skipped here)
    const due = await Command.find({ status: 'pending', nextRetryAt: { $lte: now }, attempts: { $lt: MAX_RETRIES } }).limit(50).exec();
    for (const cmd of due) {
      try {
        cmd.attempts = (cmd.attempts || 0) + 1;
        // exponential backoff: base 2^attempts * 5s
        const backoff = Math.pow(2, cmd.attempts) * 5000;
        cmd.nextRetryAt = new Date(Date.now() + backoff);
        await cmd.save();
        // republish
        const payload = { type: 'command', id: cmd._id, command: cmd.command, params: cmd.params, createdAt: cmd.createdAt };
        publishToDevice(String(cmd.deviceId), payload);
        metrics.commandsPublished.inc();
        logger.info({ cmdId: cmd._id, attempts: cmd.attempts }, 'Republished command for retry');
      } catch (err) {
        logger.error({ err }, 'Error processing due command');
      }
    }
  } catch (err) {
    logger.error({ err }, 'Error scanning due commands');
  }
}

function start() {
  if (timer) return;
  timer = setInterval(processDueCommands, POLL_INTERVAL_MS);
  logger.info('Command retry worker started');
}

function stop() {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  logger.info('Command retry worker stopped');
}

module.exports = { start, stop };
