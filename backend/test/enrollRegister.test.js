const setupMongo = require('./setupMongo');
const request = require('supertest');

let app;

beforeAll(async () => {
  await setupMongo.connect();
  // lazy-load app after DB is ready
  const mod = require('../index');
  app = mod.app || mod;
});

afterAll(async () => {
  await setupMongo.closeDatabase();
});

afterEach(async () => {
  await setupMongo.clearDatabase();
});

test('enroll then register consumes enrollment token and returns device token', async () => {
  // create enrollment token
  const enrollRes = await request(app)
    .post('/api/devices/enroll')
    .send({ requestedBy: 'test-suite', ttlSeconds: 60 });

  expect(enrollRes.status).toBe(200);
  expect(enrollRes.body.enrollmentToken).toBeTruthy();

  const enrollmentToken = enrollRes.body.enrollmentToken;

  // register device with enrollment token
  const regRes = await request(app)
    .post('/api/devices/register')
    .send({ deviceId: 'dev-1', name: 'Test Device', platform: 'linux', version: '1.0', enrollmentToken });

  expect(regRes.status).toBe(200);
  expect(regRes.body.deviceId).toBeTruthy();
  expect(regRes.body.deviceToken).toBeTruthy();

  // second registration with same enrollment token should fail (token consumed)
  const regRes2 = await request(app)
    .post('/api/devices/register')
    .send({ deviceId: 'dev-2', name: 'Test Device 2', enrollmentToken });

  expect(regRes2.status).toBe(401);
});
