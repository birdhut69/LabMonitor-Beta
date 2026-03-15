const setupMongo = require('./setupMongo');
const { WebSocket } = require('ws');
const request = require('supertest');
const { generateToken } = require('./helpers/testAuth');
const User = require('../models/User');
let appModule;
let serverInstance;
const mongoose = require('mongoose');
const Command = require('../models/Command');

beforeAll(async () => {
  await setupMongo.connect();
  appModule = require('../index');
});

afterAll(async () => {
  if (serverInstance && serverInstance.close) {
    await new Promise((resolve) => serverInstance.close(() => resolve()));
  }
  await setupMongo.closeDatabase();
}, 60000);

afterEach(async () => {
  await setupMongo.clearDatabase();
});

test('agent receives command and acknowledges; server marks command completed', async () => {
  // start server on ephemeral port
  serverInstance = appModule.server.listen(0);
  const port = serverInstance.address().port;
  const base = `http://localhost:${port}`;

  // create a test teacher user in DB (required by auth middleware)
  const teacherUser = await User.create({
    username: 'e2e_teacher',
    email: 'e2e_teacher@test.com',
    passwordHash: 'not-used',
    role: 'teacher',
    status: 'active'
  });

  // create enrollment token
  const enrollRes = await request(base).post('/api/devices/enroll').send({ requestedBy: 'e2e-test', ttlSeconds: 60 });
  expect(enrollRes.status).toBe(200);
  const enrollmentToken = enrollRes.body.enrollmentToken;

  // register device
  const regRes = await request(base).post('/api/devices/register').send({ deviceId: 'dev-e2e', name: 'E2E Device', platform: 'linux', version: '1.0', enrollmentToken });
  expect(regRes.status).toBe(200);
  const deviceId = regRes.body.deviceId;
  const deviceToken = regRes.body.deviceToken;

  // connect simulated agent via WebSocket
  const wsUrl = `ws://localhost:${port}/ws?deviceId=${deviceId}`;
  const ws = new WebSocket(wsUrl, { headers: { 'x-device-token': deviceToken } });

  // wait for connection open
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });

  // handle incoming command message
  let receivedCommand = null;
  ws.on('message', (msg) => {
    const data = JSON.parse(msg.toString());
    if (data.type === 'command') {
      receivedCommand = data;
      // send ack
      ws.send(JSON.stringify({ type: 'command_result', id: data.id, status: 'completed', result: { ok: true } }));
    }
  });

  // send a command via HTTP (requires teacher+ JWT auth — use real user ID)
  const teacherToken = generateToken({ id: teacherUser._id.toString(), userId: teacherUser._id.toString(), role: 'teacher' });
  const cmdRes = await request(base)
    .post(`/api/devices/${deviceId}/command`)
    .set('Authorization', `Bearer ${teacherToken}`)
    .send({ command: 'show_message', params: { message: 'hello' } });
  expect(cmdRes.status).toBe(200);
  const cmdId = cmdRes.body.command._id;

  // wait for ack handling and DB update (with some timeout)
  await new Promise((resolve, reject) => {
    const start = Date.now();
    const interval = setInterval(async () => {
      const cmd = await Command.findById(cmdId).lean();
      if (cmd && cmd.status === 'completed') {
        clearInterval(interval);
        resolve();
      }
      if (Date.now() - start > 5000) {
        clearInterval(interval);
        reject(new Error('Command not completed within timeout'));
      }
    }, 200);
  });

  expect(receivedCommand).toBeTruthy();
  ws.close();
});
