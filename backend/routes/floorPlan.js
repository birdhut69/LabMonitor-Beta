/**
 * Floor Plan API Routes
 * Endpoints for lab floor plan management with drag-drop device positioning
 */

const express = require('express');
const router = express.Router();
const { body, param, validationResult } = require('express-validator');
const { authenticate, requireMinRole } = require('../middleware/auth');
const { requireOrganization } = require('../middleware/organization');
const LabFloorPlan = require('../models/LabFloorPlan');
const Device = require('../models/Device');
const logger = require('../utils/logger');

// All routes require authentication and organization context
router.use(authenticate);
router.use(requireOrganization);

/**
 * GET /api/floorplans
 * List all floor plans for the organization
 */
router.get('/', async (req, res) => {
  try {
    const { labId, isPublished } = req.query;
    const query = { organizationId: req.organization._id };

    if (labId) query.labId = labId;
    if (isPublished !== undefined) query.isPublished = isPublished === 'true';

    const floorPlans = await LabFloorPlan.find(query)
      .populate('labId', 'name')
      .populate('createdBy', 'username')
      .select('-devicePlacements -staticElements') // Exclude heavy data for list
      .sort({ updatedAt: -1 })
      .lean();

    res.json({
      success: true,
      data: floorPlans
    });
  } catch (error) {
    logger.error('Error fetching floor plans:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch floor plans' });
  }
});

/**
 * GET /api/floorplans/:id
 * Get a specific floor plan with all details
 */
router.get('/:id', [
  param('id').isMongoId()
], async (req, res) => {
  try {
    const floorPlan = await LabFloorPlan.findOne({
      _id: req.params.id,
      organizationId: req.organization._id
    })
      .populate('labId', 'name description capacity')
      .populate('createdBy', 'username email')
      .populate('lastModifiedBy', 'username email')
      .populate('devicePlacements.deviceId', 'name deviceId isOnline status');

    if (!floorPlan) {
      return res.status(404).json({ success: false, error: 'Floor plan not found' });
    }

    res.json({
      success: true,
      data: floorPlan
    });
  } catch (error) {
    logger.error('Error fetching floor plan:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch floor plan' });
  }
});

/**
 * GET /api/floorplans/lab/:labId
 * Get floor plan for a specific lab
 */
router.get('/lab/:labId', [
  param('labId').isMongoId()
], async (req, res) => {
  try {
    const floorPlan = await LabFloorPlan.findOne({
      labId: req.params.labId,
      organizationId: req.organization._id
    })
      .populate('labId', 'name description capacity')
      .populate('devicePlacements.deviceId', 'name deviceId isOnline status');

    if (!floorPlan) {
      return res.status(404).json({ success: false, error: 'Floor plan not found for this lab' });
    }

    // Get device positions with current status
    const positionsWithStatus = await floorPlan.getDevicePositionsWithStatus();

    res.json({
      success: true,
      data: {
        ...floorPlan.toObject(),
        devicePositionsWithStatus: positionsWithStatus
      }
    });
  } catch (error) {
    logger.error('Error fetching lab floor plan:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch floor plan' });
  }
});

/**
 * POST /api/floorplans
 * Create a new floor plan
 */
router.post('/', [
  requireMinRole('admin'),
  body('name').notEmpty().trim(),
  body('labId').isMongoId(),
  body('canvas.width').optional().isInt({ min: 400, max: 4000 }),
  body('canvas.height').optional().isInt({ min: 300, max: 3000 })
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    // Check if floor plan already exists for this lab
    const existing = await LabFloorPlan.findOne({
      labId: req.body.labId,
      organizationId: req.organization._id
    });

    if (existing) {
      return res.status(400).json({
        success: false,
        error: 'Floor plan already exists for this lab',
        existingId: existing._id
      });
    }

    const floorPlan = new LabFloorPlan({
      ...req.body,
      organizationId: req.organization._id,
      createdBy: req.user._id,
      lastModifiedBy: req.user._id
    });

    await floorPlan.save();

    res.status(201).json({
      success: true,
      data: floorPlan
    });
  } catch (error) {
    logger.error('Error creating floor plan:', error);
    res.status(500).json({ success: false, error: 'Failed to create floor plan' });
  }
});

/**
 * PUT /api/floorplans/:id
 * Update floor plan settings (not device placements)
 */
router.put('/:id', [
  requireMinRole('admin'),
  param('id').isMongoId()
], async (req, res) => {
  try {
    const floorPlan = await LabFloorPlan.findOne({
      _id: req.params.id,
      organizationId: req.organization._id
    });

    if (!floorPlan) {
      return res.status(404).json({ success: false, error: 'Floor plan not found' });
    }

    const allowedFields = ['name', 'canvas', 'backgroundImage', 'gridSettings', 'viewSettings', 'isPublished'];
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        floorPlan[field] = req.body[field];
      }
    }

    floorPlan.lastModifiedBy = req.user._id;
    floorPlan.version += 1;

    await floorPlan.save();

    res.json({
      success: true,
      data: floorPlan
    });
  } catch (error) {
    logger.error('Error updating floor plan:', error);
    res.status(500).json({ success: false, error: 'Failed to update floor plan' });
  }
});

/**
 * PUT /api/floorplans/:id/devices
 * Update device placements (drag-drop save)
 */
router.put('/:id/devices', [
  requireMinRole('admin'),
  param('id').isMongoId(),
  body('devicePlacements').isArray()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const floorPlan = await LabFloorPlan.findOne({
      _id: req.params.id,
      organizationId: req.organization._id
    });

    if (!floorPlan) {
      return res.status(404).json({ success: false, error: 'Floor plan not found' });
    }

    // Validate device placements
    const validPlacements = [];
    for (const placement of req.body.devicePlacements) {
      // Verify device exists and belongs to this lab
      const device = await Device.findOne({
        _id: placement.deviceId,
        lab: floorPlan.labId,
        organizationId: req.organization._id
      }).select('_id');

      if (device) {
        validPlacements.push({
          deviceId: device._id,
          x: Math.round(placement.x),
          y: Math.round(placement.y),
          rotation: placement.rotation || 0,
          scale: placement.scale || 1,
          label: placement.label || null,
          zIndex: placement.zIndex || 0
        });
      }
    }

    floorPlan.devicePlacements = validPlacements;
    floorPlan.lastModifiedBy = req.user._id;
    floorPlan.version += 1;

    await floorPlan.save();

    res.json({
      success: true,
      data: {
        devicePlacements: floorPlan.devicePlacements,
        version: floorPlan.version
      }
    });
  } catch (error) {
    logger.error('Error updating device placements:', error);
    res.status(500).json({ success: false, error: 'Failed to update device placements' });
  }
});

/**
 * PUT /api/floorplans/:id/device/:deviceId
 * Update single device placement
 */
router.put('/:id/device/:deviceId', [
  requireMinRole('admin'),
  param('id').isMongoId(),
  param('deviceId').isMongoId(),
  body('x').isNumeric(),
  body('y').isNumeric()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const floorPlan = await LabFloorPlan.findOne({
      _id: req.params.id,
      organizationId: req.organization._id
    });

    if (!floorPlan) {
      return res.status(404).json({ success: false, error: 'Floor plan not found' });
    }

    // Find existing placement or create new
    const placementIndex = floorPlan.devicePlacements.findIndex(
      p => p.deviceId.toString() === req.params.deviceId
    );

    const placementData = {
      deviceId: req.params.deviceId,
      x: Math.round(req.body.x),
      y: Math.round(req.body.y),
      rotation: req.body.rotation || 0,
      scale: req.body.scale || 1,
      label: req.body.label || null,
      zIndex: req.body.zIndex || 0
    };

    if (placementIndex >= 0) {
      floorPlan.devicePlacements[placementIndex] = placementData;
    } else {
      floorPlan.devicePlacements.push(placementData);
    }

    floorPlan.lastModifiedBy = req.user._id;
    await floorPlan.save();

    res.json({
      success: true,
      data: placementData
    });
  } catch (error) {
    logger.error('Error updating device placement:', error);
    res.status(500).json({ success: false, error: 'Failed to update device placement' });
  }
});

/**
 * DELETE /api/floorplans/:id/device/:deviceId
 * Remove device from floor plan
 */
router.delete('/:id/device/:deviceId', [
  requireMinRole('admin'),
  param('id').isMongoId(),
  param('deviceId').isMongoId()
], async (req, res) => {
  try {
    const floorPlan = await LabFloorPlan.findOne({
      _id: req.params.id,
      organizationId: req.organization._id
    });

    if (!floorPlan) {
      return res.status(404).json({ success: false, error: 'Floor plan not found' });
    }

    floorPlan.devicePlacements = floorPlan.devicePlacements.filter(
      p => p.deviceId.toString() !== req.params.deviceId
    );

    floorPlan.lastModifiedBy = req.user._id;
    await floorPlan.save();

    res.json({
      success: true,
      message: 'Device removed from floor plan'
    });
  } catch (error) {
    logger.error('Error removing device from floor plan:', error);
    res.status(500).json({ success: false, error: 'Failed to remove device' });
  }
});

/**
 * PUT /api/floorplans/:id/static-elements
 * Update static elements (desks, walls, etc.)
 */
router.put('/:id/static-elements', [
  requireMinRole('admin'),
  param('id').isMongoId(),
  body('staticElements').isArray()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const floorPlan = await LabFloorPlan.findOne({
      _id: req.params.id,
      organizationId: req.organization._id
    });

    if (!floorPlan) {
      return res.status(404).json({ success: false, error: 'Floor plan not found' });
    }

    floorPlan.staticElements = req.body.staticElements;
    floorPlan.lastModifiedBy = req.user._id;
    floorPlan.version += 1;

    await floorPlan.save();

    res.json({
      success: true,
      data: {
        staticElements: floorPlan.staticElements,
        version: floorPlan.version
      }
    });
  } catch (error) {
    logger.error('Error updating static elements:', error);
    res.status(500).json({ success: false, error: 'Failed to update static elements' });
  }
});

/**
 * PUT /api/floorplans/:id/zones
 * Update floor plan zones
 */
router.put('/:id/zones', [
  requireMinRole('admin'),
  param('id').isMongoId(),
  body('zones').isArray()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const floorPlan = await LabFloorPlan.findOne({
      _id: req.params.id,
      organizationId: req.organization._id
    });

    if (!floorPlan) {
      return res.status(404).json({ success: false, error: 'Floor plan not found' });
    }

    floorPlan.zones = req.body.zones;
    floorPlan.lastModifiedBy = req.user._id;

    await floorPlan.save();

    res.json({
      success: true,
      data: { zones: floorPlan.zones }
    });
  } catch (error) {
    logger.error('Error updating zones:', error);
    res.status(500).json({ success: false, error: 'Failed to update zones' });
  }
});

/**
 * POST /api/floorplans/:id/auto-arrange
 * Auto-arrange devices in a grid layout
 */
router.post('/:id/auto-arrange', [
  requireMinRole('admin'),
  param('id').isMongoId(),
  body('rows').optional().isInt({ min: 1, max: 20 }),
  body('columns').optional().isInt({ min: 1, max: 20 }),
  body('spacing').optional().isInt({ min: 20, max: 200 })
], async (req, res) => {
  try {
    const floorPlan = await LabFloorPlan.findOne({
      _id: req.params.id,
      organizationId: req.organization._id
    }).populate('labId');

    if (!floorPlan) {
      return res.status(404).json({ success: false, error: 'Floor plan not found' });
    }

    // Get all devices in this lab
    const devices = await Device.find({
      lab: floorPlan.labId._id,
      organizationId: req.organization._id
    }).select('_id name').sort({ name: 1 });

    const { rows = 5, columns = 6, spacing = 100 } = req.body;
    const startX = 100;
    const startY = 100;

    const placements = devices.map((device, index) => {
      const row = Math.floor(index / columns);
      const col = index % columns;
      return {
        deviceId: device._id,
        x: startX + (col * spacing),
        y: startY + (row * spacing),
        rotation: 0,
        scale: 1,
        zIndex: 0
      };
    });

    floorPlan.devicePlacements = placements;
    floorPlan.lastModifiedBy = req.user._id;
    floorPlan.version += 1;

    await floorPlan.save();

    res.json({
      success: true,
      data: {
        devicePlacements: floorPlan.devicePlacements,
        totalDevices: devices.length
      }
    });
  } catch (error) {
    logger.error('Error auto-arranging devices:', error);
    res.status(500).json({ success: false, error: 'Failed to auto-arrange devices' });
  }
});

/**
 * DELETE /api/floorplans/:id
 * Delete a floor plan
 */
router.delete('/:id', [
  requireMinRole('admin'),
  param('id').isMongoId()
], async (req, res) => {
  try {
    const result = await LabFloorPlan.deleteOne({
      _id: req.params.id,
      organizationId: req.organization._id
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, error: 'Floor plan not found' });
    }

    res.json({
      success: true,
      message: 'Floor plan deleted'
    });
  } catch (error) {
    logger.error('Error deleting floor plan:', error);
    res.status(500).json({ success: false, error: 'Failed to delete floor plan' });
  }
});

module.exports = router;
