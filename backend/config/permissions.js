// Basic RBAC permissions and role -> permission mapping
// Keep this file small and explicit; use it from middleware/checkPermission

const ALL_PERMISSIONS = [
  'analytics.view',
  'reports.view',
  'activity.view',
  'device.enroll',
  'device.token.rotate',
  'device.token.revoke',
  'device.unassign',
  'settings.modify',
  'settings.packet_capture',
  'settings.domain_hmac',
  'jobs.view',
  'jobs.manage'
];

const ROLE_PERMISSIONS = {
  superadmin: ALL_PERMISSIONS,
  admin: [
    'analytics.view',
    'reports.view',
    'activity.view',
    'device.enroll',
    'device.token.rotate',
    'device.token.revoke',
    'device.unassign',
    'settings.modify',
    'settings.packet_capture',
    'settings.domain_hmac',
    'jobs.view',
    'jobs.manage'
  ],
  teacher: [
    'analytics.view',
    'reports.view',
    'activity.view',
    'jobs.view'
  ],
  assistant: [
    'analytics.view',
    'reports.view',
    'activity.view'
  ],
  // Legacy roles for backward compatibility
  operator: [
    'device.enroll',
    'device.token.rotate',
    'device.token.revoke',
    'device.unassign'
  ],
  viewer: [
    'analytics.view',
    'reports.view'
  ]
};

function roleHasPermission(role, permission) {
  if (!role) return false;
  if (Array.isArray(role)) {
    return role.some(r => roleHasPermission(r, permission));
  }
  const perms = ROLE_PERMISSIONS[role];
  if (!perms) return false;
  return perms.includes(permission) || perms.includes('*');
}

module.exports = { ALL_PERMISSIONS, ROLE_PERMISSIONS, roleHasPermission };
