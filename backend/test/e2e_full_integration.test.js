const setupMongo = require('./setupMongo');
const { WebSocket } = require('ws');
const request = require('supertest');
const { generateToken } = require('./helpers/testAuth');
const User = require('../models/User');
const Screenshot = require('../models/Screenshot');
const Command = require('../models/Command');

let appModule;
let serverInstance;

beforeAll(async () => {
  await setupMongo.connect();
  appModule = require('../index');
});

afterAll(async () => {
  if (serverInstance && serverInstance.close) {
    // Wait for server to close cleanly before ending tests to avoid open handles
    await new Promise((resolve) => serverInstance.close(() => resolve()));
  }
  await setupMongo.closeDatabase();
}, 60000);

afterEach(async () => {
  await setupMongo.clearDatabase();
});

test('full integration: enroll/register, websocket screenshot, command delivery+ack', async () => {
  serverInstance = appModule.server.listen(0);
  const port = serverInstance.address().port;
  const base = `http://localhost:${port}`;

  // Create a test teacher user in DB (required by auth middleware)
  const teacherUser = await User.create({
    username: 'e2e_full_teacher',
    email: 'e2e_full_teacher@test.com',
    passwordHash: 'not-used',
    role: 'teacher',
    status: 'active'
  });

  // 1) Enroll
  const enrollRes = await request(base).post('/api/devices/enroll').send({ requestedBy: 'e2e-full', ttlSeconds: 60 });
  expect(enrollRes.status).toBe(200);
  const enrollmentToken = enrollRes.body.enrollmentToken;

  // 2) Register
  const regRes = await request(base).post('/api/devices/register').send({ deviceId: 'dev-full', name: 'Full E2E Device', platform: 'linux', version: '1.0', enrollmentToken });
  expect(regRes.status).toBe(200);
  const deviceId = regRes.body.deviceId;
  const deviceToken = regRes.body.deviceToken;

  // 3) Connect as simulated agent via WebSocket
  const wsUrl = `ws://localhost:${port}/ws?deviceId=${deviceId}`;
  const ws = new WebSocket(wsUrl, { headers: { 'x-device-token': deviceToken } });

  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });

  // Listen for server-sent command and send back command_result
  let receivedCommand = null;
  ws.on('message', (msg) => {
    try {
      const data = JSON.parse(msg.toString());
      if (data && data.type === 'command') {
        receivedCommand = data;
        // acknowledge immediately
        ws.send(JSON.stringify({ type: 'command_result', id: data.id, status: 'completed', result: { ok: true } }));
      }
    } catch (e) {
      // ignore non-json
    }
  });

  // 4) Send a screenshot payload (small base64 payload)
  const sample = Buffer.from('hello-world').toString('base64');
  ws.send(JSON.stringify({ type: 'screenshot', data: sample }));

  // Wait for Screenshot entry to appear
  await new Promise((resolve, reject) => {
    const start = Date.now();
    const iv = setInterval(async () => {
      try {
        const s = await Screenshot.findOne({ deviceId });
        if (s) {
          clearInterval(iv);
          resolve();
        }
        if (Date.now() - start > 5000) {
          clearInterval(iv);
          reject(new Error('Screenshot entry not created within timeout'));
        }
      } catch (err) { clearInterval(iv); reject(err); }
    }, 200);
  });

  // 5) Issue command via HTTP (requires teacher+ JWT auth) and expect it to be completed after device ack
  const teacherToken = generateToken({ id: teacherUser._id.toString(), userId: teacherUser._id.toString(), role: 'teacher' });
  const cmdRes = await request(base)
    .post(`/api/devices/${deviceId}/command`)
    .set('Authorization', `Bearer ${teacherToken}`)
    .send({ command: 'do_echo', params: { text: 'ping' } });
  expect(cmdRes.status).toBe(200);
  const cmdId = cmdRes.body.command._id;

  // Wait until command status becomes 'completed'
  await new Promise((resolve, reject) => {
    const start = Date.now();
    const iv = setInterval(async () => {
      try {
        const c = await Command.findById(cmdId).lean();
        if (c && c.status === 'completed') {
          clearInterval(iv);
          resolve();
        }
        if (Date.now() - start > 5000) {
          clearInterval(iv);
          reject(new Error('Command not completed within timeout'));
        }
      } catch (err) { clearInterval(iv); reject(err); }
    }, 200);
  });

  expect(receivedCommand).toBeTruthy();
  ws.close();
});
