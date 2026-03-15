/**
 * Organization Theme API Routes
 * Endpoints for white-label branding and theme management
 */

const express = require('express');
const router = express.Router();
const { body, param, validationResult } = require('express-validator');
const { authenticate, requireRole } = require('../middleware/auth');
const { requireOrganization } = require('../middleware/organization');
const OrganizationTheme = require('../models/OrganizationTheme');
const logger = require('../utils/logger');
const multer = require('multer');
const path = require('path');
const fs = require('fs').promises;

// Configure multer for logo uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 }, // 2MB max
  fileFilter: (req, file, cb) => {
    const allowedTypes = ['image/png', 'image/jpeg', 'image/svg+xml', 'image/x-icon'];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only PNG, JPEG, SVG, and ICO are allowed.'));
    }
  }
});

// All routes require authentication and organization context
router.use(authenticate);
router.use(requireOrganization);

/**
 * GET /api/theme
 * Get the current organization theme
 */
router.get('/', async (req, res) => {
  try {
    let theme = await OrganizationTheme.findOne({
      organizationId: req.organization._id,
      isActive: true
    });

    // If no theme exists, return default theme structure
    if (!theme) {
      theme = {
        isDefault: true,
        colors: {
          primary: '#1976d2',
          secondary: '#dc004e',
          success: '#4caf50',
          warning: '#ff9800',
          error: '#f44336',
          info: '#2196f3',
          background: '#ffffff',
          surface: '#f5f5f5',
          text: {
            primary: '#212121',
            secondary: '#757575',
            disabled: '#9e9e9e'
          }
        },
        typography: {
          fontFamily: '"Roboto", "Helvetica", "Arial", sans-serif',
          fontSize: { base: 14 }
        }
      };
    }

    res.json({
      success: true,
      data: theme
    });
  } catch (error) {
    logger.error('Error fetching theme:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch theme' });
  }
});

/**
 * GET /api/theme/css
 * Get theme as CSS variables for frontend injection
 */
router.get('/css', async (req, res) => {
  try {
    const theme = await OrganizationTheme.findOne({
      organizationId: req.organization._id,
      isActive: true
    });

    if (!theme) {
      return res.status(404).json({ success: false, error: 'No custom theme configured' });
    }

    const cssVariables = theme.toCssVariables();

    res.setHeader('Content-Type', 'text/css');
    res.send(`:root {\n${cssVariables}\n}`);
  } catch (error) {
    logger.error('Error generating CSS:', error);
    res.status(500).json({ success: false, error: 'Failed to generate CSS' });
  }
});

/**
 * GET /api/theme/mui
 * Get theme as MUI theme object for React
 */
router.get('/mui', async (req, res) => {
  try {
    const theme = await OrganizationTheme.findOne({
      organizationId: req.organization._id,
      isActive: true
    });

    if (!theme) {
      return res.json({
        success: true,
        data: null, // Use default MUI theme
        isDefault: true
      });
    }

    const muiTheme = theme.toMuiTheme();

    res.json({
      success: true,
      data: muiTheme,
      isDefault: false
    });
  } catch (error) {
    logger.error('Error generating MUI theme:', error);
    res.status(500).json({ success: false, error: 'Failed to generate MUI theme' });
  }
});

/**
 * POST /api/theme
 * Create or update organization theme
 */
router.post('/', [
  requireRole('admin', 'superadmin'),
  body('name').optional().trim(),
  body('colors').optional().isObject(),
  body('typography').optional().isObject(),
  body('layout').optional().isObject()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    let theme = await OrganizationTheme.findOne({
      organizationId: req.organization._id
    });

    if (theme) {
      // Update existing theme
      const updateFields = ['name', 'colors', 'typography', 'layout', 'sidebar', 'header', 'darkMode', 'customCss'];
      for (const field of updateFields) {
        if (req.body[field] !== undefined) {
          if (typeof req.body[field] === 'object' && !Array.isArray(req.body[field])) {
            // Deep merge for nested objects
            theme[field] = { ...theme[field]?.toObject?.() || theme[field], ...req.body[field] };
          } else {
            theme[field] = req.body[field];
          }
        }
      }
      theme.lastModifiedBy = req.user._id;
    } else {
      // Create new theme
      theme = new OrganizationTheme({
        ...req.body,
        organizationId: req.organization._id,
        createdBy: req.user._id,
        lastModifiedBy: req.user._id
      });
    }

    await theme.save();

    res.json({
      success: true,
      data: theme
    });
  } catch (error) {
    logger.error('Error saving theme:', error);
    res.status(500).json({ success: false, error: 'Failed to save theme' });
  }
});

/**
 * PUT /api/theme/colors
 * Update only color scheme
 */
router.put('/colors', [
  requireRole('admin', 'superadmin'),
  body('colors').isObject()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    const theme = await OrganizationTheme.findOneAndUpdate(
      { organizationId: req.organization._id },
      {
        $set: { colors: req.body.colors, lastModifiedBy: req.user._id }
      },
      { new: true, upsert: true }
    );

    res.json({
      success: true,
      data: { colors: theme.colors }
    });
  } catch (error) {
    logger.error('Error updating colors:', error);
    res.status(500).json({ success: false, error: 'Failed to update colors' });
  }
});

/**
 * POST /api/theme/logo
 * Upload organization logo
 */
router.post('/logo', [
  requireRole('admin', 'superadmin'),
  upload.single('logo')
], async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'No file uploaded' });
  }

  try {
    const logoData = {
      data: req.file.buffer,
      contentType: req.file.mimetype,
      filename: req.file.originalname
    };

    const theme = await OrganizationTheme.findOneAndUpdate(
      { organizationId: req.organization._id },
      {
        $set: { logo: logoData, lastModifiedBy: req.user._id }
      },
      { new: true, upsert: true }
    );

    res.json({
      success: true,
      message: 'Logo uploaded successfully',
      data: {
        filename: logoData.filename,
        contentType: logoData.contentType,
        size: logoData.data.length
      }
    });
  } catch (error) {
    logger.error('Error uploading logo:', error);
    res.status(500).json({ success: false, error: 'Failed to upload logo' });
  }
});

/**
 * GET /api/theme/logo
 * Get organization logo
 */
router.get('/logo', async (req, res) => {
  try {
    const theme = await OrganizationTheme.findOne({
      organizationId: req.organization._id
    }).select('logo');

    if (!theme || !theme.logo || !theme.logo.data) {
      return res.status(404).json({ success: false, error: 'No logo configured' });
    }

    res.setHeader('Content-Type', theme.logo.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400'); // Cache for 1 day
    res.send(theme.logo.data);
  } catch (error) {
    logger.error('Error fetching logo:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch logo' });
  }
});

/**
 * DELETE /api/theme/logo
 * Remove organization logo
 */
router.delete('/logo', [
  requireRole('admin', 'superadmin')
], async (req, res) => {
  try {
    await OrganizationTheme.findOneAndUpdate(
      { organizationId: req.organization._id },
      { $unset: { logo: 1 }, $set: { lastModifiedBy: req.user._id } }
    );

    res.json({
      success: true,
      message: 'Logo removed'
    });
  } catch (error) {
    logger.error('Error removing logo:', error);
    res.status(500).json({ success: false, error: 'Failed to remove logo' });
  }
});

/**
 * POST /api/theme/favicon
 * Upload favicon
 */
router.post('/favicon', [
  requireRole('admin', 'superadmin'),
  upload.single('favicon')
], async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'No file uploaded' });
  }

  try {
    const faviconData = {
      data: req.file.buffer,
      contentType: req.file.mimetype,
      filename: req.file.originalname
    };

    await OrganizationTheme.findOneAndUpdate(
      { organizationId: req.organization._id },
      {
        $set: { favicon: faviconData, lastModifiedBy: req.user._id }
      },
      { upsert: true }
    );

    res.json({
      success: true,
      message: 'Favicon uploaded successfully'
    });
  } catch (error) {
    logger.error('Error uploading favicon:', error);
    res.status(500).json({ success: false, error: 'Failed to upload favicon' });
  }
});

/**
 * GET /api/theme/favicon
 * Get organization favicon
 */
router.get('/favicon', async (req, res) => {
  try {
    const theme = await OrganizationTheme.findOne({
      organizationId: req.organization._id
    }).select('favicon');

    if (!theme || !theme.favicon || !theme.favicon.data) {
      return res.status(404).json({ success: false, error: 'No favicon configured' });
    }

    res.setHeader('Content-Type', theme.favicon.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(theme.favicon.data);
  } catch (error) {
    logger.error('Error fetching favicon:', error);
    res.status(500).json({ success: false, error: 'Failed to fetch favicon' });
  }
});

/**
 * PUT /api/theme/custom-css
 * Update custom CSS
 */
router.put('/custom-css', [
  requireRole('admin', 'superadmin'),
  body('customCss').isString()
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ success: false, errors: errors.array() });
  }

  try {
    // Basic CSS validation (check for obvious issues)
    const css = req.body.customCss;
    if (css.includes('<script') || css.includes('javascript:')) {
      return res.status(400).json({ success: false, error: 'Invalid CSS: scripts not allowed' });
    }

    await OrganizationTheme.findOneAndUpdate(
      { organizationId: req.organization._id },
      {
        $set: { customCss: css, lastModifiedBy: req.user._id }
      },
      { upsert: true }
    );

    res.json({
      success: true,
      message: 'Custom CSS updated'
    });
  } catch (error) {
    logger.error('Error updating custom CSS:', error);
    res.status(500).json({ success: false, error: 'Failed to update custom CSS' });
  }
});

/**
 * POST /api/theme/reset
 * Reset theme to defaults
 */
router.post('/reset', [
  requireRole('admin', 'superadmin')
], async (req, res) => {
  try {
    await OrganizationTheme.deleteOne({
      organizationId: req.organization._id
    });

    res.json({
      success: true,
      message: 'Theme reset to defaults'
    });
  } catch (error) {
    logger.error('Error resetting theme:', error);
    res.status(500).json({ success: false, error: 'Failed to reset theme' });
  }
});

/**
 * POST /api/theme/preview
 * Generate a preview of theme changes without saving
 */
router.post('/preview', [
  requireRole('admin', 'superadmin'),
  body('colors').optional().isObject()
], async (req, res) => {
  try {
    // Create a temporary theme object for preview
    const previewTheme = new OrganizationTheme({
      ...req.body,
      organizationId: req.organization._id
    });

    const cssVariables = previewTheme.toCssVariables();
    const muiTheme = previewTheme.toMuiTheme();

    res.json({
      success: true,
      data: {
        cssVariables: `:root {\n${cssVariables}\n}`,
        muiTheme,
        preview: true
      }
    });
  } catch (error) {
    logger.error('Error generating preview:', error);
    res.status(500).json({ success: false, error: 'Failed to generate preview' });
  }
});

module.exports = router;
