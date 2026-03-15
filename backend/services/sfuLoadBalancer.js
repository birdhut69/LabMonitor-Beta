const { createClient } = require('redis');
const config = require('../config');
const logger = require('../utils/logger');

async function getRedisClient() {
  const url = process.env.REDIS_URL || config.redis.url;
  if (!url) return null;
  const client = createClient({ url });
  client.on('error', (e) => logger.warn('SFU Redis client error', e));
  await client.connect();
  return client;
}

async function listInstances() {
  const client = await getRedisClient();
  if (!client) return [];
  try {
    const map = await client.hGetAll('sfu:instances');
    const out = Object.keys(map).map(k => ({ id: k, ...JSON.parse(map[k]) }));
    return out;
  } finally {
    await client.disconnect();
  }
}

async function registerInstance(instanceId, info = {}) {
  const client = await getRedisClient();
  if (!client) throw new Error('Redis not configured');
  const payload = Object.assign({}, info, { lastSeen: Date.now() });
  await client.hSet('sfu:instances', instanceId, JSON.stringify(payload));
  // Set heartbeat key so we can expire stale entries (TTL 60s)
  await client.set(`sfu:alive:${instanceId}`, '1', { EX: 60 });
  await client.disconnect();
}

async function deregisterInstance(instanceId) {
  const client = await getRedisClient();
  if (!client) return;
  await client.hDel('sfu:instances', instanceId);
  await client.del(`sfu:alive:${instanceId}`);
  await client.disconnect();
}

async function findBestInstance() {
  const instances = await listInstances();
  if (!instances || instances.length === 0) return null;
  // pick lowest load; default load 0
  instances.sort((a, b) => (a.load || 0) - (b.load || 0));
  return instances[0];
}

module.exports = { listInstances, registerInstance, deregisterInstance, findBestInstance };
