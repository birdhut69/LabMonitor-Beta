/**
 * Tests for middleware/validation.js
 *
 * Uses supertest-like approach: run express-validator chains manually via
 * a tiny Express app to validate that each chain accepts / rejects correctly.
 */
const express = require('express');
const request = require('supertest');
const {
  validateLogin,
  validateRegister,
  validateDeviceId,
  validateCommand,
  validatePagination,
  validateMFAVerify,
  sanitizeInput,
  handleValidationErrors,
} = require('../../middleware/validation');

/** Build a tiny Express app with a route protected by the given validator chain */
function buildApp(method, path, validators) {
  const app = express();
  app.use(express.json());
  app[method](path, ...validators, (_req, res) => res.json({ success: true }));
  return app;
}

describe('validation middleware', () => {
  // ---- validateLogin ----
  describe('validateLogin', () => {
    const app = buildApp('post', '/login', validateLogin);

    it('accepts valid login with username', async () => {
      const res = await request(app)
        .post('/login')
        .send({ username: 'admin', password: 'pass123' });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    it('accepts valid login with email', async () => {
      const res = await request(app)
        .post('/login')
        .send({ email: 'a@b.com', password: 'pass123' });
      expect(res.status).toBe(200);
    });

    it('rejects login without username and email', async () => {
      const res = await request(app)
        .post('/login')
        .send({ password: 'pass123' });
      expect(res.status).toBe(400);
    });

    it('rejects login without password', async () => {
      const res = await request(app)
        .post('/login')
        .send({ username: 'admin' });
      expect(res.status).toBe(400);
    });
  });

  // ---- validateRegister ----
  describe('validateRegister', () => {
    const app = buildApp('post', '/register', validateRegister);

    it('accepts valid registration', async () => {
      const res = await request(app)
        .post('/register')
        .send({ username: 'newuser', password: 'StrongPass1234' });
      expect(res.status).toBe(200);
    });

    it('rejects short username', async () => {
      const res = await request(app)
        .post('/register')
        .send({ username: 'ab', password: 'StrongPass1234' });
      expect(res.status).toBe(400);
    });

    it('rejects weak password (no uppercase)', async () => {
      const res = await request(app)
        .post('/register')
        .send({ username: 'newuser', password: 'weakpassword1' });
      expect(res.status).toBe(400);
    });

    it('rejects short password', async () => {
      const res = await request(app)
        .post('/register')
        .send({ username: 'newuser', password: 'Short1' });
      expect(res.status).toBe(400);
    });
  });

  // ---- validateDeviceId ----
  describe('validateDeviceId', () => {
    const app = buildApp('get', '/device/:deviceId', validateDeviceId);

    it('accepts valid Mongo ObjectId', async () => {
      const res = await request(app).get('/device/507f1f77bcf86cd799439011');
      expect(res.status).toBe(200);
    });

    it('rejects invalid device ID', async () => {
      const res = await request(app).get('/device/not-a-mongo-id');
      expect(res.status).toBe(400);
    });
  });

  // ---- validateCommand ----
  describe('validateCommand', () => {
    const app = buildApp('post', '/command', validateCommand);

    it('accepts valid command', async () => {
      const res = await request(app)
        .post('/command')
        .send({ deviceId: '507f1f77bcf86cd799439011', type: 'lock' });
      expect(res.status).toBe(200);
    });

    it('rejects invalid command type', async () => {
      const res = await request(app)
        .post('/command')
        .send({ deviceId: '507f1f77bcf86cd799439011', type: 'format_disk' });
      expect(res.status).toBe(400);
    });

    it('rejects missing deviceId', async () => {
      const res = await request(app)
        .post('/command')
        .send({ type: 'lock' });
      expect(res.status).toBe(400);
    });
  });

  // ---- validatePagination ----
  describe('validatePagination', () => {
    const app = buildApp('get', '/items', validatePagination);

    it('accepts valid pagination params', async () => {
      const res = await request(app).get('/items?page=2&limit=20&sortOrder=asc');
      expect(res.status).toBe(200);
    });

    it('rejects page=0', async () => {
      const res = await request(app).get('/items?page=0');
      expect(res.status).toBe(400);
    });

    it('rejects limit > 100', async () => {
      const res = await request(app).get('/items?limit=101');
      expect(res.status).toBe(400);
    });

    it('accepts missing pagination (all optional)', async () => {
      const res = await request(app).get('/items');
      expect(res.status).toBe(200);
    });
  });

  // ---- validateMFAVerify ----
  describe('validateMFAVerify', () => {
    const app = buildApp('post', '/mfa', validateMFAVerify);

    it('accepts 6-digit numeric token', async () => {
      const res = await request(app).post('/mfa').send({ token: '123456' });
      expect(res.status).toBe(200);
    });

    it('rejects non-numeric token', async () => {
      const res = await request(app).post('/mfa').send({ token: 'abcdef' });
      expect(res.status).toBe(400);
    });

    it('rejects token with wrong length', async () => {
      const res = await request(app).post('/mfa').send({ token: '12345' });
      expect(res.status).toBe(400);
    });
  });

  // ---- sanitizeInput ----
  describe('sanitizeInput', () => {
    it('removes $ operators from body keys', () => {
      const req = { body: { $gt: 1, name: 'ok' }, query: {}, params: {} };
      const next = jest.fn();
      sanitizeInput(req, {}, next);
      expect(req.body.$gt).toBeUndefined();
      expect(req.body.name).toBe('ok');
      expect(next).toHaveBeenCalled();
    });

    it('removes $ and . from string values', () => {
      const req = { body: { input: '$ne.injection' }, query: {}, params: {} };
      const next = jest.fn();
      sanitizeInput(req, {}, next);
      expect(req.body.input).toBe('neinjection');
      expect(next).toHaveBeenCalled();
    });
  });
});
