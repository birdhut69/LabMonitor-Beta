const express = require('express');
const router = express.Router();
const sfu = require('../services/sfuLoadBalancer');
const { protect, restrictTo } = require('../middleware/auth');
const logger = require('../utils/logger');

// All routes require authentication (SFU management is admin-only)
router.use(protect);
router.use(restrictTo('admin', 'superadmin'));

// POST /api/sfu/register
router.post('/register', async (req, res) => {
  try {
    const { instanceId, url, load = 0, meta = {} } = req.body;
    if (!instanceId || !url) return res.status(400).json({ error: 'missing_instanceId_or_url' });
    await sfu.registerInstance(instanceId, { url, load, meta });
    logger.info({ instanceId, url }, 'SFU instance registered');
    return res.json({ success: true });
  } catch (err) {
    logger.error({ error: err }, 'SFU register error');
    res.status(500).json({ error: 'register_failed' });
  }
});

// POST /api/sfu/deregister
router.post('/deregister', async (req, res) => {
  try {
    const { instanceId } = req.body;
    if (!instanceId) return res.status(400).json({ error: 'missing_instanceId' });
    await sfu.deregisterInstance(instanceId);
    logger.info({ instanceId }, 'SFU instance deregistered');
    return res.json({ success: true });
  } catch (err) {
    logger.error({ error: err }, 'SFU deregister error');
    res.status(500).json({ error: 'deregister_failed' });
  }
});

// GET /api/sfu/instances
router.get('/instances', async (req, res) => {
  try {
    const list = await sfu.listInstances();
    res.json({ success: true, instances: list });
  } catch (err) {
    logger.error({ error: err }, 'SFU list error');
    res.status(500).json({ error: 'list_failed' });
  }
});

// GET /api/sfu/assign - choose best SFU for a new broadcast
router.get('/assign', async (req, res) => {
  try {
    const best = await sfu.findBestInstance();
    if (!best) return res.status(503).json({ error: 'no_sfu_available' });
    res.json({ success: true, instance: best });
  } catch (err) {
    logger.error({ error: err }, 'SFU assign error');
    res.status(500).json({ error: 'assign_failed' });
  }
});

module.exports = router;
