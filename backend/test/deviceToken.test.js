const setupMongo = require('./setupMongo');
const DeviceToken = require('../models/DeviceToken');

beforeAll(async () => {
  await setupMongo.connect();
});

afterAll(async () => {
  await setupMongo.closeDatabase();
});

afterEach(async () => {
  await setupMongo.clearDatabase();
});

test('create device token and enforce uniqueness', async () => {
  const t1 = await DeviceToken.create({ deviceId: null });
  expect(t1.token).toBeTruthy();

  // create another with explicit token to test unique constraint
  const custom = 'fixed-token-123';
  const t2 = await DeviceToken.create({ deviceId: null, token: custom });
  expect(t2.token).toBe(custom);

  // trying to create duplicate token should throw
  let threw = false;
  try {
    await DeviceToken.create({ deviceId: null, token: custom });
  } catch (e) {
    threw = true;
  }
  expect(threw).toBe(true);
});
