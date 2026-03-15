/**
 * File Distribution Route - Unit Tests
 * Verifies role checks use valid roles (admin, assistant) and not 'technician'.
 */

const fs = require('fs');
const path = require('path');

describe('FileDistribution Route - Role Checks', () => {
  let routeSource;

  beforeAll(() => {
    const filePath = path.resolve(__dirname, '../../../routes/fileDistribution.js');
    routeSource = fs.readFileSync(filePath, 'utf8');
  });

  test('should NOT reference "technician" role anywhere', () => {
    // The technician role was removed — only admin, assistant, teacher, superadmin exist
    expect(routeSource).not.toMatch(/['"]technician['"]/);
  });

  test('should use "assistant" role in requireRole calls', () => {
    // After the fix, all requireRole calls should use 'assistant' not 'technician'
    const requireRoleMatches = routeSource.match(/requireRole\([^)]+\)/g) || [];
    expect(requireRoleMatches.length).toBeGreaterThan(0);

    const rolesWithAssistant = requireRoleMatches.filter(m => m.includes("'assistant'"));
    // At least 4 endpoints should have assistant role
    expect(rolesWithAssistant.length).toBeGreaterThanOrEqual(4);
  });

  test('all requireRole calls should only reference valid User model roles', () => {
    const validRoles = ['superadmin', 'admin', 'teacher', 'assistant'];
    const requireRoleMatches = routeSource.match(/requireRole\([^)]+\)/g) || [];

    for (const call of requireRoleMatches) {
      // Extract quoted strings from the call
      const rolesInCall = call.match(/'([^']+)'/g)?.map(r => r.replace(/'/g, '')) || [];
      for (const role of rolesInCall) {
        expect(validRoles).toContain(role);
      }
    }
  });
});
