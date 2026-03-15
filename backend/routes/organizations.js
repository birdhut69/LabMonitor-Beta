const express = require('express');
const router = express.Router();
const Organization = require('../models/Organization');
const User = require('../models/User');
const { requireAuth, requireSuperAdmin } = require('../middleware/jwtAuth');
const { body, validationResult } = require('express-validator');
const logger = require('../utils/logger');

/**
 * @route POST /api/organizations
 * @desc Create new organization (Super Admin only)
 * @access Private (SuperAdmin)
 */
router.post('/',
  requireSuperAdmin,
  [
    body('name').trim().notEmpty().withMessage('Organization name is required'),
    body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
    body('ownerEmail').optional().isEmail().normalizeEmail(),
    body('tier').optional().isIn(['free', 'starter', 'professional', 'enterprise'])
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, errors: errors.array() });
    }

    try {
      const { name, email, ownerEmail, tier, domain, phone, address, metadata } = req.body;

      // Find or create owner
      let owner = req.user._id;
      if (ownerEmail && ownerEmail !== req.user.email) {
        const ownerUser = await User.findOne({ email: ownerEmail.toLowerCase() });
        if (!ownerUser) {
          return res.status(404).json({
            success: false,
            error: 'Owner user not found'
          });
        }
        owner = ownerUser._id;
      }

      // Create organization
      const organization = new Organization({
        name,
        email: email.toLowerCase(),
        owner,
        domain,
        phone,
        address,
        metadata,
        subscription: {
          tier: tier || 'free',
          status: 'trialing'
        }
      });

      await organization.save();

      logger.info({ organizationId: organization._id, name }, 'Organization created');

      res.status(201).json({
        success: true,
        message: 'Organization created successfully',
        organization
      });
    } catch (error) {
      logger.error({ error }, 'Failed to create organization');
      res.status(500).json({
        success: false,
        error: 'Failed to create organization',
        message: error.message
      });
    }
  }
);

/**
 * @route GET /api/organizations
 * @desc Get all organizations (Super Admin only)
 * @access Private (SuperAdmin)
 */
router.get('/', requireSuperAdmin, async (req, res) => {
  try {
    const { status, tier, page = 1, limit = 20 } = req.query;

    const query = {};
    if (status) query.status = status;
    if (tier) query['subscription.tier'] = tier;

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const [organizations, total] = await Promise.all([
      Organization.find(query)
        .populate('owner', 'username email')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit)),
      Organization.countDocuments(query)
    ]);

    res.json({
      success: true,
      data: organizations,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit))
      }
    });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch organizations');
    res.status(500).json({
      success: false,
      error: 'Failed to fetch organizations'
    });
  }
});

/**
 * @route GET /api/organizations/:id
 * @desc Get organization by ID
 * @access Private (Owner or SuperAdmin)
 */
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const organization = await Organization.findById(req.params.id)
      .populate('owner', 'username email role');

    if (!organization) {
      return res.status(404).json({
        success: false,
        error: 'Organization not found'
      });
    }

    // Check authorization
    if (req.user.role !== 'superadmin' && organization.owner._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        error: 'Access denied'
      });
    }

    res.json({
      success: true,
      data: organization
    });
  } catch (error) {
    logger.error({ error, organizationId: req.params.id }, 'Failed to fetch organization');
    res.status(500).json({
      success: false,
      error: 'Failed to fetch organization'
    });
  }
});

/**
 * @route PUT /api/organizations/:id
 * @desc Update organization
 * @access Private (Owner or SuperAdmin)
 */
router.put('/:id', requireAuth, async (req, res) => {
  try {
    const organization = await Organization.findById(req.params.id);

    if (!organization) {
      return res.status(404).json({
        success: false,
        error: 'Organization not found'
      });
    }

    // Check authorization
    if (req.user.role !== 'superadmin' && organization.owner.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        error: 'Access denied'
      });
    }

    const allowedUpdates = [
      'name', 'email', 'phone', 'website', 'address', 
      'settings', 'branding', 'metadata'
    ];

    // Only superadmin can update subscription and limits
    if (req.user.role === 'superadmin') {
      allowedUpdates.push('subscription', 'limits', 'features', 'status');
    }

    // Update fields
    allowedUpdates.forEach(field => {
      if (req.body[field] !== undefined) {
        if (typeof req.body[field] === 'object' && !Array.isArray(req.body[field])) {
          organization[field] = { ...organization[field], ...req.body[field] };
        } else {
          organization[field] = req.body[field];
        }
      }
    });

    await organization.save();

    logger.info({ organizationId: organization._id }, 'Organization updated');

    res.json({
      success: true,
      message: 'Organization updated successfully',
      organization
    });
  } catch (error) {
    logger.error({ error, organizationId: req.params.id }, 'Failed to update organization');
    res.status(500).json({
      success: false,
      error: 'Failed to update organization',
      message: error.message
    });
  }
});

/**
 * @route DELETE /api/organizations/:id
 * @desc Delete organization (soft delete)
 * @access Private (SuperAdmin only)
 */
router.delete('/:id', requireSuperAdmin, async (req, res) => {
  try {
    const organization = await Organization.findById(req.params.id);

    if (!organization) {
      return res.status(404).json({
        success: false,
        error: 'Organization not found'
      });
    }

    // Soft delete
    organization.status = 'deleted';
    organization.deletedAt = new Date();
    await organization.save();

    logger.info({ organizationId: organization._id }, 'Organization deleted');

    res.json({
      success: true,
      message: 'Organization deleted successfully'
    });
  } catch (error) {
    logger.error({ error, organizationId: req.params.id }, 'Failed to delete organization');
    res.status(500).json({
      success: false,
      error: 'Failed to delete organization'
    });
  }
});

/**
 * @route GET /api/organizations/:id/usage
 * @desc Get organization usage statistics
 * @access Private (Owner or SuperAdmin)
 */
router.get('/:id/usage', requireAuth, async (req, res) => {
  try {
    const organization = await Organization.findById(req.params.id);

    if (!organization) {
      return res.status(404).json({
        success: false,
        error: 'Organization not found'
      });
    }

    // Check authorization
    if (req.user.role !== 'superadmin' && organization.owner.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        error: 'Access denied'
      });
    }

    const usageData = {
      limits: organization.limits,
      usage: organization.usage,
      percentages: {
        devices: organization.deviceUsagePercent,
        users: organization.limits.maxUsers > 0 
          ? Math.round((organization.usage.currentUsers / organization.limits.maxUsers) * 100) 
          : 0,
        labs: organization.limits.maxLabs > 0 
          ? Math.round((organization.usage.currentLabs / organization.limits.maxLabs) * 100) 
          : 0,
        broadcastHours: organization.limits.maxBroadcastHours > 0 
          ? Math.round((organization.usage.broadcastHoursThisMonth / organization.limits.maxBroadcastHours) * 100) 
          : 0,
        storage: organization.limits.maxStorageGB > 0 
          ? Math.round((organization.usage.storageUsedGB / organization.limits.maxStorageGB) * 100) 
          : 0
      },
      warnings: []
    };

    // Add warnings for high usage
    if (usageData.percentages.devices >= 90) {
      usageData.warnings.push('Device limit almost reached');
    }
    if (usageData.percentages.storage >= 90) {
      usageData.warnings.push('Storage limit almost reached');
    }

    res.json({
      success: true,
      data: usageData
    });
  } catch (error) {
    logger.error({ error, organizationId: req.params.id }, 'Failed to fetch usage');
    res.status(500).json({
      success: false,
      error: 'Failed to fetch usage statistics'
    });
  }
});

/**
 * @route GET /api/organizations/expiring-trials
 * @desc Get organizations with expiring trials (SuperAdmin only)
 * @access Private (SuperAdmin)
 */
router.get('/admin/expiring-trials', requireSuperAdmin, async (req, res) => {
  try {
    const { days = 7 } = req.query;
    
    const expiringOrgs = await Organization.findExpiringTrials(parseInt(days))
      .populate('owner', 'username email');

    res.json({
      success: true,
      data: expiringOrgs,
      count: expiringOrgs.length
    });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch expiring trials');
    res.status(500).json({
      success: false,
      error: 'Failed to fetch expiring trials'
    });
  }
});

module.exports = router;
