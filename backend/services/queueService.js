const Queue = require('bull');
const { getClients } = require('../utils/redisPubSub');

// Centralized queue factory. Reuse Redis client if available, otherwise fall
// back to default Bull connection (which requires REDIS_URL env).

const createdQueues = new Map();

function getQueue(name, opts = {}) {
  if (createdQueues.has(name)) return createdQueues.get(name);
  const redisUrl = process.env.REDIS_URL || process.env.REDIS || null;
  const redisConfig = redisUrl ? { redis: { url: redisUrl } } : {};
  const q = new Queue(name, Object.assign({}, redisConfig, opts));
  createdQueues.set(name, q);
  return q;
}

async function closeAll() {
  const promises = [];
  for (const q of createdQueues.values()) {
    try {
      promises.push(q.close());
    } catch (e) {
      // best-effort
    }
  }
  await Promise.allSettled(promises);
  createdQueues.clear();
}

module.exports = { getQueue, closeAll };
