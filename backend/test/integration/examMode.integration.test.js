/**
 * Exam Mode Integration Test
 *
 * Tests the full HTTP API flow for exam mode:
 *   POST /api/exam/toggle  - Enable/disable exam mode
 *   GET  /api/exam/status   - Current exam status
 *   GET  /api/exam/statistics - Exam statistics
 *
 * Uses mongodb-memory-server + supertest against the real Express app.
 */

const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const bcrypt = require('bcryptjs');

let app;
let mongoServer;
let authToken;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri();
  process.env.MONGODB_URI = uri;
  process.env.NODE_ENV = 'test';

  await mongoose.connect(uri);

  // Create a test admin user
  const User = require('../../models/User');
  const passwordHash = await bcrypt.hash('TestPass123!', 8);
  await User.create({
    username: 'exam_admin',
    passwordHash,
    role: 'admin',
  });

  // Require the app after DB
  const appModule = require('../../index');
  app = appModule.app;

  // Login to get auth token
  const loginRes = await request(app)
    .post('/api/login')
    .send({ username: 'exam_admin', password: 'TestPass123!' })
    .set('Accept', 'application/json');

  authToken = loginRes.body.token;
});

afterAll(async () => {
  try { await mongoose.disconnect(); } catch (_) {}
  try { await mongoServer.stop(); } catch (_) {}
});

afterEach(async () => {
  // Clean up devices between tests
  const Device = require('../../models/Device');
  const Command = require('../../models/Command');
  await Device.deleteMany({});
  await Command.deleteMany({});
});

// Helper: create devices
async function createDevices(count = 3) {
  const Device = require('../../models/Device');
  const devices = [];
  for (let i = 0; i < count; i++) {
    devices.push(await Device.create({
      deviceId: `exam-test-${i}-${Date.now()}`,
      name: `PC-${i + 1}`,
      ip: `192.168.1.${100 + i}`,
      isOnline: true,
      lastSeen: new Date(),
    }));
  }
  return devices;
}

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/exam/toggle
// ─────────────────────────────────────────────────────────────────────────────
describe('POST /api/exam/toggle', () => {
  test('enables exam mode on all devices', async () => {
    await createDevices(3);

    const res = await request(app)
      .post('/api/exam/toggle')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        enabled: true,
        examName: 'Integration Test Exam',
        settings: {
          blockInternet: true,
          blockUSB: true,
          blockApplications: ['Chrome', 'Firefox', 'Discord'],
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.examModeEnabled).toBe(true);
    expect(res.body.data.results.success).toHaveLength(3);
    expect(res.body.data.results.failed).toHaveLength(0);
  });

  test('disables exam mode on all devices', async () => {
    await createDevices(2);
    // First enable
    await request(app)
      .post('/api/exam/toggle')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ enabled: true, examName: 'Temp Exam' });

    // Then disable
    const res = await request(app)
      .post('/api/exam/toggle')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ enabled: false });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.examModeEnabled).toBe(false);
  });

  test('returns 400 when no devices exist', async () => {
    const res = await request(app)
      .post('/api/exam/toggle')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ enabled: true, examName: 'No Devices' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('requires authentication', async () => {
    const res = await request(app)
      .post('/api/exam/toggle')
      .send({ enabled: true, examName: 'No Auth' });

    expect(res.status).toBe(401);
  });

  test('passes blockApplications through to command', async () => {
    await createDevices(1);

    await request(app)
      .post('/api/exam/toggle')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        enabled: true,
        examName: 'App Block Test',
        settings: {
          blockApplications: ['Chrome', 'Notepad++', 'Steam'],
        },
      });

    // Verify the command was created with correct blockApplications
    const Command = require('../../models/Command');
    const cmds = await Command.find({ command: 'start_exam_mode' });
    expect(cmds).toHaveLength(1);
    expect(cmds[0].params.blockApplications).toEqual(['Chrome', 'Notepad++', 'Steam']);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/exam/status
// ─────────────────────────────────────────────────────────────────────────────
describe('GET /api/exam/status', () => {
  test('returns status when no exam is active', async () => {
    await createDevices(2);

    const res = await request(app)
      .get('/api/exam/status')
      .set('Authorization', `Bearer ${authToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status.examModeEnabled).toBe(false);
    expect(res.body.data.status.devices).toHaveLength(0);
  });

  test('returns active exam status', async () => {
    await createDevices(3);

    // Enable exam
    await request(app)
      .post('/api/exam/toggle')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        enabled: true,
        examName: 'Status Test',
        settings: { blockApplications: ['Chrome'] },
      });

    const res = await request(app)
      .get('/api/exam/status')
      .set('Authorization', `Bearer ${authToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.status.examModeEnabled).toBe(true);
    expect(res.body.data.status.examName).toBe('Status Test');
    expect(res.body.data.status.devices).toHaveLength(3);
  });

  test('requires authentication', async () => {
    const res = await request(app).get('/api/exam/status');
    expect(res.status).toBe(401);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/exam/statistics
// ─────────────────────────────────────────────────────────────────────────────
describe('GET /api/exam/statistics', () => {
  test('returns correct statistics', async () => {
    await createDevices(4);

    // Enable exam on all 4
    await request(app)
      .post('/api/exam/toggle')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ enabled: true, examName: 'Stats Exam' });

    const res = await request(app)
      .get('/api/exam/statistics')
      .set('Authorization', `Bearer ${authToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.stats.totalDevices).toBe(4);
    expect(res.body.data.stats.examModeDevices).toBe(4);
  });

  test('requires authentication', async () => {
    const res = await request(app).get('/api/exam/statistics');
    expect(res.status).toBe(401);
  });
});
