const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const bcrypt = require('bcryptjs');

let appModule;
let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri();
  process.env.MONGODB_URI = uri;
  process.env.NODE_ENV = 'test';

  // connect mongoose
  await mongoose.connect(uri, { useNewUrlParser: true, useUnifiedTopology: true });

  // Create a test user
  const User = require('../../models/User');
  const passwordHash = await bcrypt.hash('PES_AGENT_IT@2026', 8);
  await User.create({ username: 'it_admin_refresh', passwordHash, role: 'admin' });

  // Require the app after DB is ready
  appModule = require('../../index');
});

afterAll(async () => {
  try { await mongoose.disconnect(); } catch (e) {}
  try { await mongoServer.stop(); } catch (e) {}
});

test('POST /api/auth/refresh should rotate refresh token and return new access token', async () => {
  const agent = request.agent(appModule.app);

  // login to receive refresh cookie
  const loginRes = await agent
    .post('/api/login')
    .send({ username: 'it_admin_refresh', password: 'PES_AGENT_IT@2026' })
    .set('Accept', 'application/json');

  expect(loginRes.statusCode).toBe(200);
  expect(loginRes.body).toHaveProperty('token');
  // refreshToken is delivered as an HttpOnly cookie, not in the response body
  const loginCookies = loginRes.headers['set-cookie'] || [];
  expect(loginCookies.some(c => c.startsWith('refreshToken='))).toBe(true);

  // call refresh using cookie (agent preserves cookies)
  const refreshRes = await agent
    .post('/api/auth/refresh')
    .send()
    .set('Accept', 'application/json');

  expect(refreshRes.statusCode).toBe(200);
  expect(refreshRes.body).toHaveProperty('token');
  expect(refreshRes.body).toHaveProperty('refreshToken');
  // token should be a non-empty string
  expect(typeof refreshRes.body.token).toBe('string');
  expect(refreshRes.body.token.length).toBeGreaterThan(10);
  expect(typeof refreshRes.body.refreshToken).toBe('string');
  expect(refreshRes.body.refreshToken.length).toBeGreaterThan(10);
});
