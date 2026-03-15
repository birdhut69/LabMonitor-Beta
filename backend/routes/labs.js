const express = require('express');
const router = express.Router();
const Lab = require('../models/Lab');
const Device = require('../models/Device');
const { protect, restrictTo } = require('../middleware/auth');
const logger = require('../utils/logger');

// All routes require authentication
router.use(protect);

// GET /api/labs - list labs; if none present, fall back to distinct device labs
router.get('/', async (req, res) => {
  try {
    const labs = await Lab.find().sort({ name: 1 }).lean();
    if (labs && labs.length > 0) {
      return res.json(labs);
    }
    // fallback to distinct device labs — normalize to lab-like objects
    // so the frontend always receives { _id, name, ... } shapes
    const distinct = await Device.distinct('lab');
    const fallbackLabs = distinct
      .filter(l => l)
      .map(name => ({
        _id: `auto_${name}`,
        name,
        description: '',
        location: '',
        capacity: 0,
        _isAutoDetected: true
      }));
    res.json(fallbackLabs);
  } catch (error) {
    logger.error({ error }, 'Error fetching labs');
    res.status(500).json({ error: 'Failed to fetch labs' });
  }
});

// POST /api/labs - create lab (admin only) (admin only)
router.post('/', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const { name, description, location, capacity } = req.body;
    if (!name) return res.status(400).json({ error: 'Name required' });
    
    // Add organization scoping
    const labData = { name, description, location, capacity };
    if (req.user.organizationId) {
      labData.organizationId = req.user.organizationId;
    }
    
    const lab = new Lab(labData);
    await lab.save();
    logger.info({ labId: lab._id, name }, 'Lab created');
    res.status(201).json(lab);
  } catch (error) {
    logger.error({ error }, 'Error creating lab');
    res.status(500).json({ error: 'Failed to create lab' });
  }
});

// GET /api/labs/:id - get single lab
router.get('/:id', async (req, res) => {
  try {
    const lab = await Lab.findById(req.params.id).lean();
    if (!lab) return res.status(404).json({ error: 'Lab not found' });
    
    // Optionally include device count
    const deviceCount = await Device.countDocuments({ lab: lab.name });
    lab.deviceCount = deviceCount;
    
    res.json(lab);
  } catch (error) {
    logger.error({ error }, 'Error fetching lab');
    res.status(500).json({ error: 'Failed to fetch lab' });
  }
});

// PUT /api/labs/:id - update lab (admin only) (admin only)
router.put('/:id', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const { name, description, location, capacity } = req.body;
    const update = {};
    if (name !== undefined) update.name = name;
    if (description !== undefined) update.description = description;
    if (location !== undefined) update.location = location;
    if (capacity !== undefined) update.capacity = capacity;
    const lab = await Lab.findByIdAndUpdate(req.params.id, update, { new: true });
    if (!lab) return res.status(404).json({ error: 'Lab not found' });
    logger.info({ labId: lab._id }, 'Lab updated');
    res.json(lab);
  } catch (error) {
    logger.error({ error }, 'Error updating lab');
    res.status(500).json({ error: 'Failed to update lab' });
  }
});

// DELETE /api/labs/:id - delete lab (admin only)
router.delete('/:id', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const lab = await Lab.findByIdAndDelete(req.params.id);
    if (!lab) return res.status(404).json({ error: 'Lab not found' });
    logger.info({ labId: req.params.id }, 'Lab deleted');
    res.json({ success: true });
  } catch (error) {
    logger.error({ error }, 'Error deleting lab');
    res.status(500).json({ error: 'Failed to delete lab' });
  }
});

// POST /api/labs/migrate/default - set a default lab for devices missing lab (admin only)
router.post('/migrate/default', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const { defaultLab = 'Default Lab' } = req.body;
    const result = await Device.updateMany({ $or: [{ lab: { $exists: false } }, { lab: null }, { lab: '' }] }, { $set: { lab: defaultLab } });
    logger.info({ matched: result.matchedCount || result.n || 0, modified: result.modifiedCount || result.nModified || 0 }, 'Lab migration completed');
    res.json({ success: true, matched: result.matchedCount || result.n || 0, modified: result.modifiedCount || result.nModified || 0 });
  } catch (error) {
    logger.error({ error }, 'Migration error');
    res.status(500).json({ error: 'Migration failed' });
  }
});

// POST /api/labs/:id/devices - assign devices to a lab
router.post('/:id/devices', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const { deviceIds } = req.body;
    if (!deviceIds || !Array.isArray(deviceIds)) {
      return res.status(400).json({ error: 'deviceIds array required' });
    }
    
    const lab = await Lab.findById(req.params.id).lean();
    if (!lab) return res.status(404).json({ error: 'Lab not found' });
    
    // Update all specified devices to this lab
    const result = await Device.updateMany(
      { _id: { $in: deviceIds } },
      { $set: { lab: lab.name } }
    );
    
    res.json({ 
      success: true, 
      labName: lab.name,
      assigned: result.modifiedCount || result.nModified || 0 
    });
  } catch (error) {
    logger.error('Error assigning devices to lab:', error);
    res.status(500).json({ error: 'Failed to assign devices' });
  }
});

// DELETE /api/labs/:id/devices - remove devices from a lab (set to default)
router.delete('/:id/devices', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const { deviceIds, targetLab = '' } = req.body;
    if (!deviceIds || !Array.isArray(deviceIds)) {
      return res.status(400).json({ error: 'deviceIds array required' });
    }
    
    const lab = await Lab.findById(req.params.id).lean();
    if (!lab) return res.status(404).json({ error: 'Lab not found' });
    
    // Remove devices from this lab (set to targetLab or empty)
    const result = await Device.updateMany(
      { _id: { $in: deviceIds }, lab: lab.name },
      { $set: { lab: targetLab } }
    );
    
    res.json({ 
      success: true, 
      removed: result.modifiedCount || result.nModified || 0 
    });
  } catch (error) {
    logger.error('Error removing devices from lab:', error);
    res.status(500).json({ error: 'Failed to remove devices' });
  }
});

// GET /api/labs/:id/devices - get devices in a lab
router.get('/:id/devices', async (req, res) => {
  try {
    const lab = await Lab.findById(req.params.id).lean();
    if (!lab) return res.status(404).json({ error: 'Lab not found' });
    
    const devices = await Device.find({ lab: lab.name })
      .select('name ip isOnline lastSeen assignedTo currentUser')
      .sort({ name: 1 })
      .lean();
    
    res.json({ labName: lab.name, devices });
  } catch (error) {
    logger.error('Error fetching lab devices:', error);
    res.status(500).json({ error: 'Failed to fetch devices' });
  }
});

module.exports = router;
