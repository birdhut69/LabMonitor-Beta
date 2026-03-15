/**
 * Organization Theme Routes
 * API endpoints for managing organization branding and theming
 */

const express = require('express');
const router = express.Router();
const { protect, restrictTo } = require('../middleware/auth');
const OrganizationTheme = require('../models/OrganizationTheme');
const logger = require('../utils/logger');

// All routes require authentication
router.use(protect);

// GET /api/organization-theme - Get current organization's theme
router.get('/', async (req, res) => {
  try {
    const organizationId = req.user.organizationId;
    
    if (!organizationId) {
      // Return default theme if no organization
      return res.json({ 
        success: true, 
        data: OrganizationTheme.getDefaultTheme ? OrganizationTheme.getDefaultTheme() : {}
      });
    }
    
    const theme = await OrganizationTheme.getOrCreate(organizationId);
    res.json({ success: true, data: theme });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch organization theme');
    res.status(500).json({ success: false, error: 'Failed to fetch theme' });
  }
});

// PUT /api/organization-theme - Update organization theme
router.put('/', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const organizationId = req.user.organizationId;
    
    if (!organizationId && req.user.role !== 'superadmin') {
      return res.status(400).json({ 
        success: false, 
        error: 'Organization context required' 
      });
    }
    
    const updates = req.body;
    const theme = await OrganizationTheme.findOneAndUpdate(
      { organizationId },
      { $set: updates },
      { new: true, upsert: true }
    );
    
    logger.info({ organizationId }, 'Organization theme updated');
    res.json({ success: true, data: theme });
  } catch (error) {
    logger.error({ error }, 'Failed to update theme');
    res.status(500).json({ success: false, error: 'Failed to update theme' });
  }
});

// PUT /api/organization-theme/colors - Update color scheme
router.put('/colors', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const organizationId = req.user.organizationId;
    const { primaryColor, secondaryColor, accentColor, backgroundColor, textColor } = req.body;
    
    const theme = await OrganizationTheme.findOneAndUpdate(
      { organizationId },
      { 
        $set: { 
          'colors.primary': primaryColor,
          'colors.secondary': secondaryColor,
          'colors.accent': accentColor,
          'colors.background': backgroundColor,
          'colors.text': textColor
        } 
      },
      { new: true, upsert: true }
    );
    
    res.json({ success: true, data: theme });
  } catch (error) {
    logger.error({ error }, 'Failed to update colors');
    res.status(500).json({ success: false, error: 'Failed to update colors' });
  }
});

// PUT /api/organization-theme/logo - Update logo
router.put('/logo', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const organizationId = req.user.organizationId;
    const { logoUrl, logoAlt, faviconUrl } = req.body;
    
    const theme = await OrganizationTheme.findOneAndUpdate(
      { organizationId },
      { 
        $set: { 
          'branding.logoUrl': logoUrl,
          'branding.logoAlt': logoAlt,
          'branding.faviconUrl': faviconUrl
        } 
      },
      { new: true, upsert: true }
    );
    
    res.json({ success: true, data: theme });
  } catch (error) {
    logger.error({ error }, 'Failed to update logo');
    res.status(500).json({ success: false, error: 'Failed to update logo' });
  }
});

// PUT /api/organization-theme/fonts - Update typography
router.put('/fonts', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const organizationId = req.user.organizationId;
    const { primaryFont, secondaryFont, fontSize } = req.body;
    
    const theme = await OrganizationTheme.findOneAndUpdate(
      { organizationId },
      { 
        $set: { 
          'typography.primaryFont': primaryFont,
          'typography.secondaryFont': secondaryFont,
          'typography.fontSize': fontSize
        } 
      },
      { new: true, upsert: true }
    );
    
    res.json({ success: true, data: theme });
  } catch (error) {
    logger.error({ error }, 'Failed to update fonts');
    res.status(500).json({ success: false, error: 'Failed to update fonts' });
  }
});

// POST /api/organization-theme/reset - Reset to default theme
router.post('/reset', restrictTo('admin', 'superadmin'), async (req, res) => {
  try {
    const organizationId = req.user.organizationId;
    
    await OrganizationTheme.deleteOne({ organizationId });
    const theme = await OrganizationTheme.getOrCreate(organizationId);
    
    logger.info({ organizationId }, 'Organization theme reset to default');
    res.json({ success: true, data: theme });
  } catch (error) {
    logger.error({ error }, 'Failed to reset theme');
    res.status(500).json({ success: false, error: 'Failed to reset theme' });
  }
});

// GET /api/organization-theme/preview - Get theme preview (public, for login page)
router.get('/preview/:slug', async (req, res) => {
  try {
    // This endpoint is for public theme preview on login pages
    // It returns minimal theme data without authentication
    const { slug } = req.params;
    
    // Find organization by slug and get its theme
    const Organization = require('../models/Organization');
    const org = await Organization.findOne({ slug }).lean();
    
    if (!org) {
      return res.json({ success: true, data: null });
    }
    
    const theme = await OrganizationTheme.findOne({ organizationId: org._id }).lean();
    
    // Return only public theme properties
    const publicTheme = theme ? {
      colors: theme.colors,
      branding: theme.branding,
      typography: theme.typography
    } : null;
    
    res.json({ success: true, data: publicTheme });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch theme preview');
    res.status(500).json({ success: false, error: 'Failed to fetch preview' });
  }
});

module.exports = router;
