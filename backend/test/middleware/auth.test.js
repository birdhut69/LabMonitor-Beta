/**
 * Authentication Middleware Tests
 */

const testDb = require('../helpers/testDatabase');
const testAuth = require('../helpers/testAuth');
const authMiddleware = require('../../middleware/auth');

describe('Authentication Middleware', () => {
  beforeAll(async () => {
    await testDb.connect();
  });
  
  afterAll(async () => {
    await testDb.disconnect();
  });
  
  beforeEach(async () => {
    await testDb.clearDatabase();
  });
  
  describe('protect middleware', () => {
    it('should allow requests with valid JWT token', async () => {
      const user = await testDb.createTestUser();
      const token = testAuth.generateToken({
        id: user._id.toString(),
        username: user.username,
        email: user.email,
        role: user.role
      });
      
      const req = global.testUtils.mockReq({
        headers: { authorization: `Bearer ${token}` }
      });
      const res = global.testUtils.mockRes();
      const next = global.testUtils.mockNext();
      
      await authMiddleware.protect(req, res, next);
      
      expect(next).toHaveBeenCalled();
      expect(req.user).toBeDefined();
      expect(req.user.id).toBe(user._id.toString());
      expect(req.user.role).toBe(user.role);
    });
    
    it('should reject requests without authorization header', async () => {
      const req = global.testUtils.mockReq();
      const res = global.testUtils.mockRes();
      const next = global.testUtils.mockNext();
      
      await authMiddleware.protect(req, res, next);
      
      expect(next).toHaveBeenCalledWith(expect.objectContaining({
        statusCode: 401,
        message: expect.stringContaining('token')
      }));
      expect(req.user).toBeUndefined();
    });
    
    it('should reject requests with invalid token format', async () => {
      const req = global.testUtils.mockReq({
        headers: { authorization: 'InvalidFormat token123' }
      });
      const res = global.testUtils.mockRes();
      const next = global.testUtils.mockNext();
      
      await authMiddleware.protect(req, res, next);
      
      expect(next).toHaveBeenCalledWith(expect.objectContaining({
        statusCode: 401
      }));
    });
    
    it('should reject requests with expired token', async () => {
      const user = await testDb.createTestUser();
      const token = testAuth.generateExpiredToken({
        id: user._id.toString(),
        username: user.username
      });
      
      const req = global.testUtils.mockReq({
        headers: { authorization: `Bearer ${token}` }
      });
      const res = global.testUtils.mockRes();
      const next = global.testUtils.mockNext();
      
      await authMiddleware.protect(req, res, next);
      
      expect(next).toHaveBeenCalledWith(expect.objectContaining({
        statusCode: 401
      }));
    });
    
    it('should reject requests with token for non-existent user', async () => {
      const token = testAuth.generateToken({
        id: '507f1f77bcf86cd799439011', // Valid ObjectId but non-existent
        username: 'nonexistent'
      });
      
      const req = global.testUtils.mockReq({
        headers: { authorization: `Bearer ${token}` }
      });
      const res = global.testUtils.mockRes();
      const next = global.testUtils.mockNext();
      
      await authMiddleware.protect(req, res, next);
      
      expect(next).toHaveBeenCalledWith(expect.objectContaining({
        statusCode: 401
      }));
    });
  });
  
  describe('restrictTo middleware', () => {
    it('should allow users with required role', async () => {
      const user = await testDb.createTestUser({ role: 'admin' });
      const token = testAuth.generateAdminToken({
        id: user._id.toString()
      });
      
      const req = global.testUtils.mockReq({
        headers: { authorization: `Bearer ${token}` }
      });
      req.user = { id: user._id.toString(), role: 'admin' };
      
      const res = global.testUtils.mockRes();
      const next = global.testUtils.mockNext();
      
      authMiddleware.restrictTo('admin', 'superadmin')(req, res, next);
      
      expect(next).toHaveBeenCalledWith();
    });
    
    it('should reject users without required role', async () => {
      const user = await testDb.createTestUser({ role: 'assistant' });
      const req = global.testUtils.mockReq();
      req.user = { id: user._id.toString(), role: 'assistant' };
      
      const res = global.testUtils.mockRes();
      const next = global.testUtils.mockNext();
      
      authMiddleware.restrictTo('admin', 'superadmin')(req, res, next);
      
      expect(next).toHaveBeenCalledWith(expect.objectContaining({
        statusCode: 403,
        message: expect.stringContaining('permission')
      }));
    });
    
    it('should reject requests without user object', async () => {
      const req = global.testUtils.mockReq();
      const res = global.testUtils.mockRes();
      const next = global.testUtils.mockNext();
      
      authMiddleware.restrictTo('admin')(req, res, next);
      
      expect(next).toHaveBeenCalledWith(expect.objectContaining({
        statusCode: 401
      }));
    });
  });
  
  describe('deviceAuth middleware', () => {
    it('should allow requests with valid device token', async () => {
      const device = await testDb.createTestDevice();
      
      // Create a proper DeviceToken record (the correct auth path)
      const DeviceToken = require('../../models/DeviceToken');
      const tokenRow = await DeviceToken.create({ deviceId: device._id, token: 'test-device-token-' + Date.now() });
      
      const req = global.testUtils.mockReq({
        headers: { 'x-device-token': tokenRow.token }
      });
      const res = global.testUtils.mockRes();
      const next = global.testUtils.mockNext();
      
      await authMiddleware.deviceAuth(req, res, next);
      
      expect(next).toHaveBeenCalled();
      expect(req.device).toBeDefined();
      expect(String(req.device.deviceId)).toBe(String(device._id));
    });
    
    it('should reject requests without device token', async () => {
      const req = global.testUtils.mockReq();
      const res = global.testUtils.mockRes();
      const next = global.testUtils.mockNext();
      
      await authMiddleware.deviceAuth(req, res, next);
      
      expect(next).toHaveBeenCalledWith(expect.objectContaining({
        statusCode: 401
      }));
    });
    
    it('should reject requests with invalid device token', async () => {
      const req = global.testUtils.mockReq({
        headers: { 'x-device-token': 'invalid-token-12345' }
      });
      const res = global.testUtils.mockRes();
      const next = global.testUtils.mockNext();
      
      await authMiddleware.deviceAuth(req, res, next);
      
      expect(next).toHaveBeenCalledWith(expect.objectContaining({
        statusCode: 401
      }));
    });
  });
});
