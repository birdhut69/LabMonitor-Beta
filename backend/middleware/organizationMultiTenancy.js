/**
 * Organization Multi-Tenancy Middleware
 * Provides complete data isolation and access control for multi-tenant deployments
 * Supports organization hierarchies, resource quotas, and cross-org permissions
 */

const mongoose = require('mongoose');
const logger = require('../utils/logger');

/**
 * Extract organization context from request
 */
const extractOrganizationContext = async (req, res, next) => {
  try {
    // Organization can come from:
    // 1. JWT token (user's organization)
    // 2. Request header (X-Organization-ID)
    // 3. Query parameter (for admin cross-org access)
    // 4. Subdomain (org.labmonitor.com)

    let organizationId = null;
    let organizationSlug = null;

    // From JWT (set by authenticate middleware)
    if (req.user?.organizationId) {
      organizationId = req.user.organizationId;
    }

    // From header (for API keys or cross-org access)
    const headerOrg = req.headers['x-organization-id'];
    if (headerOrg) {
      // Verify user has permission to access this org
      if (req.user?.role === 'superadmin' || req.user?.crossOrgAccess?.includes(headerOrg)) {
        organizationId = headerOrg;
      } else if (!organizationId) {
        return res.status(403).json({
          success: false,
          error: 'Not authorized to access this organization'
        });
      }
    }

    // From subdomain
    const host = req.hostname || req.headers.host;
    if (host) {
      const subdomain = extractSubdomain(host);
      if (subdomain && subdomain !== 'www' && subdomain !== 'api') {
        organizationSlug = subdomain;
      }
    }

    // Resolve organization
    if (organizationSlug && !organizationId) {
      const Organization = mongoose.model('Organization');
      const org = await Organization.findOne({ slug: organizationSlug }).lean();
      if (org) {
        organizationId = org._id;
      }
    }

    // Set context
    req.organizationId = organizationId ? 
      (mongoose.Types.ObjectId.isValid(organizationId) ? 
        new mongoose.Types.ObjectId(organizationId) : organizationId) 
      : null;
    req.organizationContext = {
      id: req.organizationId,
      slug: organizationSlug,
      resolved: !!req.organizationId
    };

    next();
  } catch (error) {
    logger.error('Organization context extraction failed:', error);
    next(error);
  }
};

/**
 * Require organization context (fail if not present)
 */
const requireOrganization = (req, res, next) => {
  if (!req.organizationId) {
    return res.status(400).json({
      success: false,
      error: 'Organization context required'
    });
  }
  next();
};

/**
 * Add organization filter to all queries
 * This is a mongoose plugin that automatically filters by organization
 */
const organizationScopePlugin = (schema, options = {}) => {
  const { fieldName = 'organizationId', excludeFields = [] } = options;

  // Add organization field if not present
  if (!schema.paths[fieldName]) {
    schema.add({
      [fieldName]: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Organization',
        index: true
      }
    });
  }

  // Pre-find hooks to add organization filter
  const addOrgFilter = function() {
    const orgId = this.getQuery()?._organizationScope;
    if (orgId) {
      this.where({ [fieldName]: orgId });
    }
  };

  schema.pre('find', addOrgFilter);
  schema.pre('findOne', addOrgFilter);
  schema.pre('findOneAndUpdate', addOrgFilter);
  schema.pre('findOneAndDelete', addOrgFilter);
  schema.pre('countDocuments', addOrgFilter);
  schema.pre('count', addOrgFilter);

  // Pre-save hook to set organization
  schema.pre('save', function(next) {
    if (this._organizationScope && !this[fieldName]) {
      this[fieldName] = this._organizationScope;
    }
    next();
  });

  // Helper method to scope queries
  schema.statics.scopeToOrganization = function(orgId) {
    return this.find().setQuery({ _organizationScope: orgId });
  };
};

/**
 * Scoped query builder
 * Creates queries that are automatically filtered by organization
 */
class ScopedQuery {
  constructor(model, organizationId) {
    this.model = model;
    this.organizationId = organizationId;
  }

  find(conditions = {}) {
    return this.model.find({
      ...conditions,
      organizationId: this.organizationId
    });
  }

  findOne(conditions = {}) {
    return this.model.findOne({
      ...conditions,
      organizationId: this.organizationId
    });
  }

  findById(id) {
    return this.model.findOne({
      _id: id,
      organizationId: this.organizationId
    });
  }

  create(data) {
    return this.model.create({
      ...data,
      organizationId: this.organizationId
    });
  }

  updateOne(conditions, update, options = {}) {
    return this.model.updateOne(
      { ...conditions, organizationId: this.organizationId },
      update,
      options
    );
  }

  updateMany(conditions, update, options = {}) {
    return this.model.updateMany(
      { ...conditions, organizationId: this.organizationId },
      update,
      options
    );
  }

  deleteOne(conditions) {
    return this.model.deleteOne({
      ...conditions,
      organizationId: this.organizationId
    });
  }

  deleteMany(conditions = {}) {
    return this.model.deleteMany({
      ...conditions,
      organizationId: this.organizationId
    });
  }

  countDocuments(conditions = {}) {
    return this.model.countDocuments({
      ...conditions,
      organizationId: this.organizationId
    });
  }

  aggregate(pipeline = []) {
    return this.model.aggregate([
      { $match: { organizationId: this.organizationId } },
      ...pipeline
    ]);
  }
}

/**
 * Create scoped query helper middleware
 */
const addScopedQueries = (req, res, next) => {
  if (!req.organizationId) {
    req.scopedQuery = (model) => model; // No scoping if no org
    return next();
  }

  req.scopedQuery = (model) => new ScopedQuery(model, req.organizationId);
  next();
};

/**
 * Organization resource quota enforcement
 */
const enforceResourceQuota = (resourceType) => {
  return async (req, res, next) => {
    if (!req.organizationId) {
      return next();
    }

    try {
      const Organization = mongoose.model('Organization');
      const org = await Organization.findById(req.organizationId)
        .select('plan quotas usage')
        .lean();

      if (!org) {
        return res.status(404).json({
          success: false,
          error: 'Organization not found'
        });
      }

      // Get quota limits based on plan
      const quotaLimits = getQuotaLimits(org.plan);
      const resourceQuota = quotaLimits[resourceType];

      if (!resourceQuota) {
        return next(); // No quota for this resource
      }

      // Get current usage
      const currentUsage = org.usage?.[resourceType] || 0;

      if (currentUsage >= resourceQuota) {
        return res.status(429).json({
          success: false,
          error: `${resourceType} quota exceeded`,
          quota: resourceQuota,
          used: currentUsage
        });
      }

      // Attach quota info to request
      req.resourceQuota = {
        type: resourceType,
        limit: resourceQuota,
        used: currentUsage,
        remaining: resourceQuota - currentUsage
      };

      next();
    } catch (error) {
      logger.error('Quota enforcement failed:', error);
      next(error);
    }
  };
};

/**
 * Update resource usage after successful operation
 */
const updateResourceUsage = async (organizationId, resourceType, delta = 1) => {
  try {
    const Organization = mongoose.model('Organization');
    await Organization.updateOne(
      { _id: organizationId },
      { $inc: { [`usage.${resourceType}`]: delta } }
    );
  } catch (error) {
    logger.error('Failed to update resource usage:', error);
  }
};

/**
 * Get quota limits based on plan
 */
const getQuotaLimits = (plan) => {
  const plans = {
    free: {
      devices: 10,
      labs: 2,
      users: 5,
      screenshots: 1000,
      storageGb: 1,
      broadcasts: 0
    },
    starter: {
      devices: 50,
      labs: 10,
      users: 20,
      screenshots: 10000,
      storageGb: 10,
      broadcasts: 5
    },
    professional: {
      devices: 200,
      labs: 50,
      users: 100,
      screenshots: 100000,
      storageGb: 50,
      broadcasts: 20
    },
    enterprise: {
      devices: -1, // Unlimited
      labs: -1,
      users: -1,
      screenshots: -1,
      storageGb: 500,
      broadcasts: -1
    }
  };

  return plans[plan] || plans.free;
};

/**
 * Check organization access for a specific resource
 */
const checkOrganizationAccess = (resourceModel) => {
  return async (req, res, next) => {
    const resourceId = req.params.id;
    
    if (!resourceId || !req.organizationId) {
      return next();
    }

    try {
      const Model = mongoose.model(resourceModel);
      const resource = await Model.findById(resourceId)
        .select('organizationId')
        .lean();

      if (!resource) {
        return res.status(404).json({
          success: false,
          error: `${resourceModel} not found`
        });
      }

      // Check if resource belongs to user's organization
      const resourceOrgId = resource.organizationId?.toString();
      const userOrgId = req.organizationId.toString();

      if (resourceOrgId && resourceOrgId !== userOrgId) {
        // Check for superadmin or cross-org access
        if (req.user?.role !== 'superadmin' && 
            !req.user?.crossOrgAccess?.includes(resourceOrgId)) {
          return res.status(403).json({
            success: false,
            error: 'Access denied: resource belongs to different organization'
          });
        }
      }

      next();
    } catch (error) {
      logger.error('Organization access check failed:', error);
      next(error);
    }
  };
};

/**
 * Organization hierarchy validation
 * For parent-child organization relationships
 */
const validateOrganizationHierarchy = async (req, res, next) => {
  if (!req.organizationId) {
    return next();
  }

  try {
    const Organization = mongoose.model('Organization');
    const org = await Organization.findById(req.organizationId)
      .select('parentId children')
      .lean();

    if (!org) {
      return res.status(404).json({
        success: false,
        error: 'Organization not found'
      });
    }

    // Build hierarchy context
    req.organizationHierarchy = {
      current: req.organizationId,
      parent: org.parentId,
      children: org.children || [],
      isRoot: !org.parentId
    };

    // Get all accessible organizations (current + children if admin)
    const accessibleOrgs = [req.organizationId];
    
    if (req.user?.role === 'admin' && org.children?.length > 0) {
      accessibleOrgs.push(...org.children);
    }

    req.accessibleOrganizations = accessibleOrgs;

    next();
  } catch (error) {
    logger.error('Hierarchy validation failed:', error);
    next(error);
  }
};

/**
 * Cross-organization data aggregation
 * For parent organizations to see child data
 */
const aggregateAcrossOrganizations = async (Model, orgIds, pipeline) => {
  return Model.aggregate([
    { $match: { organizationId: { $in: orgIds.map(id => new mongoose.Types.ObjectId(id)) } } },
    ...pipeline
  ]);
};

/**
 * Organization isolation validator
 * Ensures no data leakage between organizations
 */
const validateDataIsolation = (req, res, next) => {
  // Check that response data doesn't contain other org's data
  const originalJson = res.json.bind(res);
  
  res.json = function(data) {
    if (req.organizationId && data && typeof data === 'object') {
      // Sanitize response
      const sanitized = sanitizeOrganizationData(data, req.organizationId);
      return originalJson(sanitized);
    }
    return originalJson(data);
  };

  next();
};

/**
 * Sanitize data to remove cross-org references
 */
const sanitizeOrganizationData = (data, currentOrgId) => {
  if (Array.isArray(data)) {
    return data.filter(item => {
      if (item.organizationId) {
        return item.organizationId.toString() === currentOrgId.toString();
      }
      return true;
    });
  }

  if (data && typeof data === 'object') {
    // Handle common response structures
    if (data.data && Array.isArray(data.data)) {
      data.data = sanitizeOrganizationData(data.data, currentOrgId);
    }
    if (data.devices && Array.isArray(data.devices)) {
      data.devices = sanitizeOrganizationData(data.devices, currentOrgId);
    }
    if (data.users && Array.isArray(data.users)) {
      data.users = sanitizeOrganizationData(data.users, currentOrgId);
    }
  }

  return data;
};

/**
 * Extract subdomain from host
 */
const extractSubdomain = (host) => {
  if (!host) return null;
  
  // Remove port
  const hostname = host.split(':')[0];
  
  // Split by dots
  const parts = hostname.split('.');
  
  // If we have 3+ parts (subdomain.domain.tld), return subdomain
  if (parts.length >= 3 && !parts[0].match(/^\d+$/)) { // Not IP address
    return parts[0];
  }
  
  return null;
};

/**
 * Organization feature flag check
 */
const requireFeature = (featureName) => {
  return async (req, res, next) => {
    if (!req.organizationId) {
      return res.status(400).json({
        success: false,
        error: 'Organization context required'
      });
    }

    try {
      const Organization = mongoose.model('Organization');
      const org = await Organization.findById(req.organizationId)
        .select('features plan')
        .lean();

      if (!org) {
        return res.status(404).json({
          success: false,
          error: 'Organization not found'
        });
      }

      // Check if feature is enabled
      const features = org.features || {};
      const planFeatures = getPlanFeatures(org.plan);

      if (!features[featureName] && !planFeatures.includes(featureName)) {
        return res.status(403).json({
          success: false,
          error: `Feature '${featureName}' is not available for your organization`
        });
      }

      next();
    } catch (error) {
      logger.error('Feature check failed:', error);
      next(error);
    }
  };
};

/**
 * Get features available for a plan
 */
const getPlanFeatures = (plan) => {
  const planFeatures = {
    free: ['basic_monitoring', 'screenshots'],
    starter: ['basic_monitoring', 'screenshots', 'remote_commands', 'file_distribution'],
    professional: [
      'basic_monitoring', 'screenshots', 'remote_commands', 'file_distribution',
      'broadcasts', 'attendance', 'floor_plans', 'health_monitoring'
    ],
    enterprise: [
      'basic_monitoring', 'screenshots', 'remote_commands', 'file_distribution',
      'broadcasts', 'attendance', 'floor_plans', 'health_monitoring',
      'custom_branding', 'api_access', 'sso', 'audit_logs', 'advanced_analytics',
      'exam_mode', 'peripheral_control', 'remote_terminal'
    ]
  };

  return planFeatures[plan] || planFeatures.free;
};

module.exports = {
  extractOrganizationContext,
  requireOrganization,
  organizationScopePlugin,
  ScopedQuery,
  addScopedQueries,
  enforceResourceQuota,
  updateResourceUsage,
  getQuotaLimits,
  checkOrganizationAccess,
  validateOrganizationHierarchy,
  aggregateAcrossOrganizations,
  validateDataIsolation,
  extractSubdomain,
  requireFeature,
  getPlanFeatures
};
