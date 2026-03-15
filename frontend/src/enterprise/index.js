/**
 * Enterprise Module Index
 * Exports all enterprise components for easy importing
 */

// Contexts
export { EnterpriseThemeProvider, useEnterpriseTheme } from '../contexts/EnterpriseThemeContext';

// Dashboard Components
export { default as EnterpriseDashboard } from '../components/enterprise/EnterpriseDashboard';
export { default as SystemHealthDashboard } from '../components/enterprise/SystemHealthDashboard';
export { default as FloorPlanDesigner } from '../components/enterprise/FloorPlanDesigner';
export { default as WebTerminal } from '../components/enterprise/WebTerminal';

// Routes — Enterprise route config for DashboardShell
export const EnterpriseRoutes = {
  floorPlans: { path: '/floor-plans', label: 'Floor Plans', feature: 'floor_plans' },
  systemHealth: { path: '/system-health', label: 'System Health', feature: 'health_monitoring' },
  terminal: { path: '/terminal', label: 'Web Terminal', feature: 'remote_terminal', adminOnly: true },
  enterprise: { path: '/enterprise', label: 'Enterprise Dashboard', feature: 'advanced_analytics' }
};
export const routeConfig = Object.values(EnterpriseRoutes);

// Feature flags for enterprise features
export const ENTERPRISE_FEATURES = {
  // Core features (always available)
  BASIC_MONITORING: 'basic_monitoring',
  SCREENSHOTS: 'screenshots',
  
  // Standard features
  REMOTE_COMMANDS: 'remote_commands',
  FILE_DISTRIBUTION: 'file_distribution',
  
  // Professional features
  BROADCASTS: 'broadcasts',
  ATTENDANCE: 'attendance',
  FLOOR_PLANS: 'floor_plans',
  HEALTH_MONITORING: 'health_monitoring',
  
  // Enterprise features
  CUSTOM_BRANDING: 'custom_branding',
  API_ACCESS: 'api_access',
  SSO: 'sso',
  AUDIT_LOGS: 'audit_logs',
  ADVANCED_ANALYTICS: 'advanced_analytics',
  EXAM_MODE: 'exam_mode',
  PERIPHERAL_CONTROL: 'peripheral_control',
  REMOTE_TERMINAL: 'remote_terminal'
};

// Plan definitions
export const PLANS = {
  FREE: {
    name: 'Free',
    features: [
      ENTERPRISE_FEATURES.BASIC_MONITORING,
      ENTERPRISE_FEATURES.SCREENSHOTS
    ],
    limits: {
      devices: 10,
      labs: 2,
      users: 5
    }
  },
  STARTER: {
    name: 'Starter',
    features: [
      ENTERPRISE_FEATURES.BASIC_MONITORING,
      ENTERPRISE_FEATURES.SCREENSHOTS,
      ENTERPRISE_FEATURES.REMOTE_COMMANDS,
      ENTERPRISE_FEATURES.FILE_DISTRIBUTION
    ],
    limits: {
      devices: 50,
      labs: 10,
      users: 20
    }
  },
  PROFESSIONAL: {
    name: 'Professional',
    features: [
      ENTERPRISE_FEATURES.BASIC_MONITORING,
      ENTERPRISE_FEATURES.SCREENSHOTS,
      ENTERPRISE_FEATURES.REMOTE_COMMANDS,
      ENTERPRISE_FEATURES.FILE_DISTRIBUTION,
      ENTERPRISE_FEATURES.BROADCASTS,
      ENTERPRISE_FEATURES.ATTENDANCE,
      ENTERPRISE_FEATURES.FLOOR_PLANS,
      ENTERPRISE_FEATURES.HEALTH_MONITORING
    ],
    limits: {
      devices: 200,
      labs: 50,
      users: 100
    }
  },
  ENTERPRISE: {
    name: 'Enterprise',
    features: Object.values(ENTERPRISE_FEATURES),
    limits: {
      devices: -1, // Unlimited
      labs: -1,
      users: -1
    }
  }
};

// Utility to check if a feature is available for a plan
export const hasFeature = (plan, feature) => {
  const planConfig = PLANS[plan?.toUpperCase()];
  if (!planConfig) return false;
  return planConfig.features.includes(feature);
};

// Utility to check if a limit is exceeded
export const checkLimit = (plan, resource, count) => {
  const planConfig = PLANS[plan?.toUpperCase()];
  if (!planConfig) return false;
  
  const limit = planConfig.limits[resource];
  if (limit === -1) return true; // Unlimited
  return count < limit;
};
