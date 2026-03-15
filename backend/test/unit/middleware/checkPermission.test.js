/**
 * checkPermission middleware tests
 * Verifies RBAC permission gate behaviour.
 */

const jwt = require('jsonwebtoken');

// Set NODE_ENV to something other than 'test' so the bypass is disabled
const origEnv = process.env.NODE_ENV;

let checkPermission;
let jwtSecret;

beforeAll(() => {
  // Force non-test mode so the real permission logic runs (use 'development' to avoid prod exit)
  process.env.NODE_ENV = 'development';
  jest.resetModules();
  checkPermission = require('../../../middleware/checkPermission');
  jwtSecret = require('../../../config').auth.jwtSecret;
});

afterAll(() => {
  process.env.NODE_ENV = origEnv;
});

const mockRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

describe('checkPermission middleware', () => {
  test('returns 403 when no authorization header', () => {
    const mw = checkPermission('analytics.view');
    const req = { headers: {} };
    const res = mockRes();
    const next = jest.fn();

    mw(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: 'permission_denied' });
    expect(next).not.toHaveBeenCalled();
  });

  test('returns 403 for invalid JWT', () => {
    const mw = checkPermission('analytics.view');
    const req = { headers: { authorization: 'Bearer invalid.token.here' } };
    const res = mockRes();
    const next = jest.fn();

    mw(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  test('returns 403 when role lacks permission', () => {
    const mw = checkPermission('settings.modify');
    const token = jwt.sign({ role: 'viewer', userId: '123' }, jwtSecret, { algorithm: 'HS256' });
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = mockRes();
    const next = jest.fn();

    mw(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  test('calls next() when role has permission', () => {
    const mw = checkPermission('analytics.view');
    const token = jwt.sign({ role: 'admin', userId: '123', username: 'admin' }, jwtSecret, { algorithm: 'HS256' });
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = mockRes();
    const next = jest.fn();

    mw(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user.role).toBe('admin');
    expect(req.user.id).toBe('123');
  });

  test('superadmin has all permissions', () => {
    const mw = checkPermission('settings.domain_hmac');
    const token = jwt.sign({ role: 'superadmin', userId: 's1' }, jwtSecret, { algorithm: 'HS256' });
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = mockRes();
    const next = jest.fn();

    mw(req, res, next);

    expect(next).toHaveBeenCalled();
  });

  test('admin token header bypasses JWT and grants superadmin', () => {
    const mw = checkPermission('settings.modify');
    process.env.ADMIN_TOKEN = 'secret-admin-key';
    const req = { headers: { 'x-admin-token': 'secret-admin-key' } };
    const res = mockRes();
    const next = jest.fn();

    mw(req, res, next);

    expect(next).toHaveBeenCalled();
    expect(req.user.role).toBe('superadmin');
    delete process.env.ADMIN_TOKEN;
  });

  test('wrong admin token is rejected', () => {
    const mw = checkPermission('settings.modify');
    process.env.ADMIN_TOKEN = 'secret-admin-key';
    const req = { headers: { 'x-admin-token': 'wrong-key' } };
    const res = mockRes();
    const next = jest.fn();

    mw(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
    delete process.env.ADMIN_TOKEN;
  });

  test('supports roles as array', () => {
    const mw = checkPermission('analytics.view');
    const token = jwt.sign({ roles: ['viewer', 'assistant'], userId: 'u1' }, jwtSecret, { algorithm: 'HS256' });
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = mockRes();
    const next = jest.fn();

    mw(req, res, next);

    expect(next).toHaveBeenCalled();
  });
});
