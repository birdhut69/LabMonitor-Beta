/**
 * Audit Log Middleware Tests
 */

// Mock logger before requiring middleware
jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn()
}));

const auditLog = require('../../middleware/auditLog');
const AuditLog = require('../../models/AuditLog');
const testDb = require('../helpers/testDatabase');
const testAuth = require('../helpers/testAuth');

describe('Audit Log Middleware', () => {
  beforeAll(async () => {
    await testDb.connect();
  });
  
  afterAll(async () => {
    await testDb.disconnect();
  });
  
  beforeEach(async () => {
    await testDb.clearDatabase();
  });
  
  describe('Middleware functions', () => {
    it('should provide auditAuth middleware', () => {
      const middleware = auditLog.auditAuth('login');
      expect(middleware).toBeInstanceOf(Function);
    });
    
    it('should provide auditUserAction middleware', () => {
      const middleware = auditLog.auditUserAction('created');
      expect(middleware).toBeInstanceOf(Function);
    });
    
    it('should provide auditDeviceAction middleware', () => {
      const middleware = auditLog.auditCommand();
      expect(middleware).toBeInstanceOf(Function);
    });
    
    it('should provide auditSecurityEvent middleware', () => {
      const middleware = auditLog.auditSecurityEvent('rate_limit_exceeded');
      expect(middleware).toBeInstanceOf(Function);
    });
    
    it('should provide auditDataAccess middleware', () => {
      const middleware = auditLog.auditDataAccess('exported', 'users');
      expect(middleware).toBeInstanceOf(Function);
    });
  });
  
  describe('AuditLog Model Query methods', () => {
    it('should create audit log entries', async () => {
      const user = await testDb.createTestUser();
      
      const logEntry = await AuditLog.create({
        event: 'user.login',
        actor: { type: 'user', id: user._id },
        action: { method: 'POST', endpoint: '/api/auth/login', status: 200 }
      });
      
      expect(logEntry).toBeDefined();
      expect(logEntry.event).toBe('user.login');
    });
    
    it('should retrieve security events', async () => {
      await AuditLog.create([
        {
          event: 'security.rate_limit_exceeded',
          actor: { type: 'system' },
          action: { method: 'POST', endpoint: '/api/auth/login', status: 429 }
        },
        {
          event: 'security.unauthorized_access',
          actor: { type: 'user', id: '507f1f77bcf86cd799439011' },
          action: { method: 'GET', endpoint: '/api/admin/users', status: 403 }
        },
        {
          event: 'user.login',
          actor: { type: 'user', id: '507f1f77bcf86cd799439012' },
          action: { method: 'POST', endpoint: '/api/auth/login', status: 200 }
        }
      ]);
      
      const securityLogs = await AuditLog.getSecurityEvents();
      expect(securityLogs).toHaveLength(2);
      expect(securityLogs.every(log => log.event.startsWith('security.'))).toBe(true);
    });
    
    it('should get statistics', async () => {
      const user = await testDb.createTestUser();
      
      await AuditLog.create([
        { event: 'auth.login', actor: { type: 'user', id: user._id }, action: { status: 200 } },
        { event: 'auth.login', actor: { type: 'user', id: user._id }, action: { status: 401 } },
        { event: 'device.viewed', actor: { type: 'user', id: user._id }, action: { status: 200 } },
        { event: 'security.rate_limit_exceeded', actor: { type: 'system' }, action: { status: 429 } }
      ]);
      
      const stats = await AuditLog.getStatistics();
      
      expect(stats).toHaveProperty('totalEvents');
      expect(stats.totalEvents).toBe(4);
      expect(stats).toHaveProperty('byEvent');
      expect(stats.byEvent['auth.login']).toBe(2);
      expect(stats).toHaveProperty('byActor');
    });
  });
});
