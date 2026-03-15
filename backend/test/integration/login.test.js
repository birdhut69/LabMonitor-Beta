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
  await User.create({ username: 'it_admin', passwordHash, role: 'admin' });

  // Require the app after DB is ready
  appModule = require('../../index');
});

afterAll(async () => {
  try { await mongoose.disconnect(); } catch (e) {}
  try { await mongoServer.stop(); } catch (e) {}
});

test('POST /api/login should authenticate seeded admin', async () => {
  const res = await request(appModule.app)
    .post('/api/login')
    .send({ username: 'it_admin', password: 'PES_AGENT_IT@2026' })
    .set('Accept', 'application/json');

  expect(res.statusCode).toBe(200);
  expect(res.body).toHaveProperty('token');
  // refreshToken is delivered as an HttpOnly cookie, not in the response body
  const cookies = res.headers['set-cookie'] || [];
  const hasRefreshCookie = cookies.some(c => c.startsWith('refreshToken='));
  expect(hasRefreshCookie).toBe(true);
  expect(res.body.username).toBe('it_admin');
});
