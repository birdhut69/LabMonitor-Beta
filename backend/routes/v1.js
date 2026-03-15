/**
 * API v1 Router
 * Consolidates all route mounts under a single versioned router.
 *
 * Mounted in index.js at:
 *   /api/v1  — canonical versioned prefix
 *   /api     — backward-compatible alias (deprecated; will be removed in v2)
 */

const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const checkPermission = require('../middleware/checkPermission');
const { extractOrganizationContext, addScopedQueries } = require('../middleware/organizationMultiTenancy');
const logger = require('../utils/logger');
const config = require('../config');

// ──────────────────────────────────────────────────────────────────────────────
// Multi-tenancy: extract org context + attach scoped query helper on ALL routes
// NOTE: extractOrganizationContext runs before per-route auth middleware, so
// req.user?.organizationId will only be available for routes that apply auth
// middleware. Org context is re-checked after auth in the middleware itself for
// subdomain/header-based resolution. For JWT-based org resolution, individual
// routes that need it should call extractOrganizationContext again after auth.
// ──────────────────────────────────────────────────────────────────────────────
router.use(extractOrganizationContext);
router.use(addScopedQueries);

// ──────────────────────────────────────────────────────────────────────────────
// Authentication & Password Reset
// ──────────────────────────────────────────────────────────────────────────────
router.use('/password-reset', require('./passwordReset'));
router.use('/auth', require('./auth'));

try { router.use('/enroll', require('./enroll')); }
catch (e) { logger.warn('Enroll routes not mounted:', e?.message ?? e); }

try { router.use('/enrollment', require('./enrollment')); }
catch (e) { logger.warn('Enterprise enrollment routes not mounted:', e?.message ?? e); }

// ──────────────────────────────────────────────────────────────────────────────
// Multi-tenancy & Organizations
// ──────────────────────────────────────────────────────────────────────────────
router.use('/organizations', require('./organizations'));

// ──────────────────────────────────────────────────────────────────────────────
// Core Resources
// ──────────────────────────────────────────────────────────────────────────────
router.use('/devices', require('./devices'));

try { router.use('/devices', require('./tamper')); }
catch (e) { logger.warn('Tamper detection routes not mounted:', e?.message ?? e); }

router.use('/labs', require('./labs'));
router.use('/exam', require('./exam'));
router.use('/logs', require('./logs'));
router.use('/settings', require('./settings'));
router.use('/screen-viewing', require('./screen-viewing'));

// Broadcast
try {
  const { requireAuth } = require('../middleware/jwtAuth');
  const BroadcastController = require('../controllers/broadcastController');
  // Teacher+ can force-stop stale broadcasts
  const requireTeacherRole = (req, res, next) => {
    const role = req.user?.role;
    if (role === 'teacher' || role === 'admin' || role === 'superadmin') return next();
    return res.status(403).json({ error: 'Teacher role required' });
  };
  router.post('/broadcast/force-stop-all', requireAuth, requireTeacherRole, BroadcastController.forceStopAllBroadcasts);
} catch (e) {
  logger.warn('Could not mount explicit force-stop-all route:', e?.message ?? e);
}
router.use('/broadcast', require('./broadcast'));

// Users (mounted at /users/ and root / for backward compatibility)
const usersRouter = require('./users');
router.use('/users', usersRouter);
router.use('/', usersRouter);

// ──────────────────────────────────────────────────────────────────────────────
// Analytics & Reports (admin-only)
// ──────────────────────────────────────────────────────────────────────────────
router.use('/analytics/public', protect, require('./analyticsPublic'));
router.use('/analytics', checkPermission('analytics.view'), require('./analytics'));
router.use('/reports', checkPermission('reports.view'), require('./reports'));
router.use('/activity', checkPermission('activity.view'), require('./activity'));

try { router.use('/v2/dashboard', checkPermission('analytics.view'), require('./dashboard')); }
catch (e) { logger.warn('Dashboard v2 routes not mounted:', e?.message ?? e); }

// ──────────────────────────────────────────────────────────────────────────────
// Auth Features
// ──────────────────────────────────────────────────────────────────────────────
try { router.use('/mfa', require('./mfa')); }
catch (e) { logger.warn('MFA routes disabled (missing speakeasy/qrcode):', e?.message ?? e); }

try { router.use('/dev', require('./devtools')); }
catch (e) { /* optional dev endpoints */ }

// ──────────────────────────────────────────────────────────────────────────────
// Security, Config & Agents
// ──────────────────────────────────────────────────────────────────────────────
router.use('/security', require('./security'));
router.use('/config', require('./config'));

try { router.use('/agents', require('./agents')); }
catch (e) { logger.warn('Agent routes not mounted:', e?.message ?? e); }

// ──────────────────────────────────────────────────────────────────────────────
// Media & Infrastructure
// ──────────────────────────────────────────────────────────────────────────────
router.use('/storage', require('./storage'));
router.use('/sfu', require('./sfu'));
router.use('/mcq-tests', require('./mcqTests'));

try { router.use('/sessions', require('./sessions')); }
catch (e) { logger.warn('Sessions routes not mounted:', e?.message ?? e); }

// ──────────────────────────────────────────────────────────────────────────────
// Enterprise V1.0 Routes (gated by feature flags — disabled by default)
// ──────────────────────────────────────────────────────────────────────────────
try { router.use('/attendance', require('./attendance')); }
catch (e) { logger.warn('Attendance routes not mounted:', e?.message ?? e); }

try { router.use('/class-schedule', require('./classSchedule')); }
catch (e) { logger.warn('Class schedule routes not mounted:', e?.message ?? e); }

if (config.features.billing) {
  try { router.use('/billing', require('./billing')); }
  catch (e) { logger.warn('Billing routes not mounted:', e?.message ?? e); }
} else {
  logger.info('Billing routes disabled (set FEATURE_BILLING=true to enable)');
}

try { router.use('/health', require('./systemHealth')); }
catch (e) { logger.warn('System health routes not mounted:', e?.message ?? e); }

if (config.features.floorPlans) {
  try { router.use('/floorplans', require('./floorPlan')); }
  catch (e) { logger.warn('Floor plan routes not mounted:', e?.message ?? e); }
}

if (config.features.organizationTheme) {
  try { router.use('/theme', require('./theme')); }
  catch (e) { logger.warn('Theme routes not mounted:', e?.message ?? e); }
}

try { router.use('/distributions', require('./fileDistribution')); }
catch (e) { logger.warn('File distribution routes not mounted:', e?.message ?? e); }

if (config.features.dataRetention) {
  try { router.use('/retention', require('./dataRetention')); }
  catch (e) { logger.warn('Data retention routes not mounted:', e?.message ?? e); }
}

if (config.features.peripheralAudit) {
  try { router.use('/peripherals', require('./peripherals')); }
  catch (e) { logger.warn('Peripheral audit routes not mounted:', e?.message ?? e); }
}

if (config.features.webTerminal) {
  try { router.use('/terminal', require('./terminal')); }
  catch (e) { logger.warn('Web terminal routes not mounted:', e?.message ?? e); }
}

try { router.use('/notifications', require('./notifications')); }
catch (e) { logger.warn('Notification routes not mounted:', e?.message ?? e); }

if (config.features.organizationTheme) {
  try { router.use('/organization-theme', require('./organizationTheme')); }
  catch (e) { logger.warn('Organization theme routes not mounted:', e?.message ?? e); }
}

if (config.features.peripheralAudit) {
  try { router.use('/peripheral-audit', require('./peripheralAudit')); }
  catch (e) { logger.warn('Peripheral audit log routes not mounted:', e?.message ?? e); }
}

// Performance monitoring (needs WebSocket wiring — handled in index.js)
const performanceRoutes = require('./performance');
router.use('/performance', performanceRoutes);

module.exports = router;
module.exports.performanceRoutes = performanceRoutes;
