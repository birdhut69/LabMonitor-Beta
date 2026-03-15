/**
 * Organization Middleware
 * Ensures requests have proper organization context for multi-tenancy
 */

const Organization = require('../models/Organization');
const logger = require('../utils/logger');

/**
 * Middleware to ensure organization context is present
 * Extracts organization from authenticated user or organization header
 */
const requireOrganization = async (req, res, next) => {
  try {
    // Check if organization is already set (from auth middleware)
    if (req.organization) {
      return next();
    }

    // Try to get organization from authenticated user
    if (req.user && req.user.organizationId) {
      const organization = await Organization.findById(req.user.organizationId)
        .select('_id name settings status')
        .lean();

      if (!organization) {
        return res.status(403).json({
          success: false,
          error: 'Organization not found or access denied'
        });
      }

      if (organization.status === 'suspended') {
        return res.status(403).json({
          success: false,
          error: 'Organization is suspended'
        });
      }

      req.organization = organization;
      return next();
    }

    // Try to get from header (for API key access)
    const orgHeader = req.headers['x-organization-id'];
    if (orgHeader) {
      const organization = await Organization.findById(orgHeader)
        .select('_id name settings status')
        .lean();

      if (!organization) {
        return res.status(403).json({
          success: false,
          error: 'Invalid organization ID'
        });
      }

      if (organization.status === 'suspended') {
        return res.status(403).json({
          success: false,
          error: 'Organization is suspended'
        });
      }

      req.organization = organization;
      return next();
    }

    // For superadmin users, check if they want to operate on a specific org
    if (req.user && req.user.role === 'superadmin') {
      // Superadmins can optionally specify org, or operate globally
      if (req.query.organizationId) {
        const organization = await Organization.findById(req.query.organizationId)
          .select('_id name settings status')
          .lean();

        if (organization) {
          req.organization = organization;
          return next();
        }
      }

      // Allow superadmin to proceed without org context
      // Routes should handle this case if they need org-specific data
      req.organization = null;
      return next();
    }

    // No organization context available
    return res.status(403).json({
      success: false,
      error: 'Organization context required'
    });

  } catch (error) {
    logger.error('Organization middleware error:', error);
    return res.status(500).json({
      success: false,
      error: 'Failed to resolve organization context'
    });
  }
};

/**
 * Optional organization context
 * Sets organization if available but doesn't fail if missing
 */
const optionalOrganization = async (req, res, next) => {
  try {
    if (req.organization) {
      return next();
    }

    if (req.user && req.user.organizationId) {
      const organization = await Organization.findById(req.user.organizationId)
        .select('_id name settings status')
        .lean();

      if (organization && organization.status !== 'suspended') {
        req.organization = organization;
      }
    }

    next();
  } catch (error) {
    logger.error('Optional organization middleware error:', error);
    next();
  }
};

/**
 * Require specific organization role
 */
const requireOrgRole = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Authentication required' });
    }

    // Superadmins bypass org role checks
    if (req.user.role === 'superadmin') {
      return next();
    }

    // Check if user has required role within organization
    const userOrgRole = req.user.organizationRole || req.user.role;
    if (!roles.includes(userOrgRole)) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient organization permissions'
      });
    }

    next();
  };
};

module.exports = {
  requireOrganization,
  optionalOrganization,
  requireOrgRole
};
