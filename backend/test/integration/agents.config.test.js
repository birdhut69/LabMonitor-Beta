const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

let appModule;
let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri();
  process.env.MONGODB_URI = uri;
  process.env.NODE_ENV = 'test';

  // connect mongoose
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 30000, socketTimeoutMS: 45000 });

  // Require the app after DB is ready
  appModule = require('../../index');
});

afterAll(async () => {
  try { await mongoose.disconnect(); } catch (e) {}
  try { await mongoServer.stop(); } catch (e) {}
});

test('GET /api/agents/self/config returns config for registered device token', async () => {
  const Device = require('../../models/Device');
  const DeviceToken = require('../../models/DeviceToken');

  const device = await Device.create({ name: 'test-device-1', ip: '127.0.0.1' });
  const tokenRow = await DeviceToken.create({ deviceId: device._id });

  const res = await request(appModule.app)
    .get('/api/agents/self/config')
    .set('x-device-token', tokenRow.token)
    .set('Accept', 'application/json');

  expect(res.statusCode).toBe(200);
  expect(res.body).toHaveProperty('success', true);
  expect(res.body).toHaveProperty('config');
  expect(typeof res.body.config.heartbeatInterval).toBe('number');
  expect(typeof res.body.config.screenshotInterval).toBe('number');
});

test('device exam settings can disable screen capture', async () => {
  const Device = require('../../models/Device');
  const DeviceToken = require('../../models/DeviceToken');

  const device = await Device.create({ name: 'test-device-2', ip: '127.0.0.2', examSettings: { preventScreenshots: true } });
  const tokenRow = await DeviceToken.create({ deviceId: device._id });

  const res = await request(appModule.app)
    .get('/api/agents/self/config')
    .set('x-device-token', tokenRow.token)
    .set('Accept', 'application/json');

  expect(res.statusCode).toBe(200);
  expect(res.body).toHaveProperty('success', true);
  expect(res.body).toHaveProperty('config');
  expect(res.body.config.enableScreenCapture).toBe(false);
});
