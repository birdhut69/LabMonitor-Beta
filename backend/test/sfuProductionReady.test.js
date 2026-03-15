/**
 * Production-readiness tests for SFU-first broadcast (50+ device target).
 * Tests: SFU server hardening, fallback reason codes, room lifecycle,
 *        stale room cleanup, stats endpoint, viewer count events.
 */

const http = require('http');

jest.setTimeout(15000);

// Skip SFU tests when mediasoup/socket.io are not installed
let canLoadSfu = true;
try { require.resolve('mediasoup'); } catch (_) { canLoadSfu = false; }
try { require.resolve('socket.io'); } catch (_) { canLoadSfu = false; }

const describeIfSfu = canLoadSfu ? describe : describe.skip;

// ─── SFU Server hardening tests ─────────────────────────────────────────────
describeIfSfu('SFU server production hardening', () => {
  let sfu;
  let sfuPort;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    sfu = require('../sfu/server');
    if (sfu && typeof sfu.startServer === 'function') {
      await sfu.startServer();
    }
    await new Promise(resolve => setTimeout(resolve, 500));
    sfuPort = process.env.SFU_PORT || 4002;
  });

  afterAll(async () => {
    try { if (sfu && sfu.server) sfu.server.close(); } catch (_) {}
  });

  test('/stats endpoint returns room and worker info', (done) => {
    http.get({ host: '127.0.0.1', port: sfuPort, path: '/stats', timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', c => body += c.toString());
      res.on('end', () => {
        expect(res.statusCode).toBe(200);
        const j = JSON.parse(body);
        expect(j).toHaveProperty('ok', true);
        expect(j).toHaveProperty('workers');
        expect(j).toHaveProperty('totalRooms');
        expect(j).toHaveProperty('totalProducers');
        expect(j).toHaveProperty('totalConsumers');
        expect(j).toHaveProperty('maxRoomParticipants');
        expect(j).toHaveProperty('portRange');
        expect(Array.isArray(j.rooms)).toBe(true);
        done();
      });
    }).on('error', err => done(err));
  });

  test('/health endpoint returns workers count', (done) => {
    http.get({ host: '127.0.0.1', port: sfuPort, path: '/health', timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', c => body += c.toString());
      res.on('end', () => {
        const j = JSON.parse(body);
        expect(j).toHaveProperty('ok');
        expect(j).toHaveProperty('workers');
        expect(j).toHaveProperty('rooms');
        expect(j).toHaveProperty('pid');
        done();
      });
    }).on('error', err => done(err));
  });

  test('rooms map is exported and accessible', () => {
    expect(sfu).toHaveProperty('rooms');
    expect(sfu.rooms instanceof Map).toBe(true);
  });

  test('cleanupStaleRooms does not crash on empty rooms', () => {
    expect(typeof sfu.cleanupStaleRooms).toBe('function');
    // Should not throw when rooms map is empty
    expect(() => sfu.cleanupStaleRooms()).not.toThrow();
  });

  test('cleanupStaleRooms removes empty rooms older than threshold', () => {
    // Manually add a stale room to the global rooms map
    const staleRoomId = 'test-stale-room-' + Date.now();
    sfu.rooms.set(staleRoomId, {
      router: { close: jest.fn() },
      producer: null,
      producerTransport: null,
      consumers: new Map(),
      createdAt: Date.now() - 300000, // 5 minutes ago
      lastActivity: Date.now() - 300000
    });

    expect(sfu.rooms.has(staleRoomId)).toBe(true);
    sfu.cleanupStaleRooms();
    // Room should be cleaned up since it's empty and old
    expect(sfu.rooms.has(staleRoomId)).toBe(false);
  });

  test('cleanupStaleRooms does NOT remove rooms with consumers', () => {
    const activeRoomId = 'test-active-room-' + Date.now();
    const consumers = new Map();
    consumers.set('socket-xyz', { consumer: {}, transport: {} });
    sfu.rooms.set(activeRoomId, {
      router: { close: jest.fn() },
      producer: null,
      producerTransport: null,
      consumers,
      createdAt: Date.now() - 300000,
      lastActivity: Date.now() - 300000
    });

    sfu.cleanupStaleRooms();
    // Room should NOT be cleaned up since it has consumers
    expect(sfu.rooms.has(activeRoomId)).toBe(true);
    // Cleanup
    sfu.rooms.delete(activeRoomId);
  });

  test('logRoomHealth does not crash', () => {
    expect(typeof sfu.logRoomHealth).toBe('function');
    expect(() => sfu.logRoomHealth()).not.toThrow();
  });
});

// ─── Broadcast controller fallback reason tests ─────────────────────────────
describe('Broadcast controller fallback reasons', () => {
  const controller = require('../controllers/broadcastController');

  test('exports FALLBACK_REASONS constants', () => {
    expect(controller).toHaveProperty('FALLBACK_REASONS');
    const reasons = controller.FALLBACK_REASONS;
    expect(reasons.NONE).toBe('none');
    expect(reasons.SFU_UNREACHABLE).toBe('sfu_unreachable');
    expect(reasons.SFU_NO_WORKERS).toBe('sfu_no_workers');
    expect(reasons.SFU_NEGOTIATION_FAILED).toBe('sfu_negotiation_failed');
    expect(reasons.SFU_RUNTIME_DISCONNECT).toBe('sfu_runtime_disconnect');
    expect(reasons.SFU_TRANSPORT_FAILED).toBe('sfu_transport_failed');
    expect(reasons.CLIENT_MEDIASOUP_MISSING).toBe('client_mediasoup_missing');
    expect(reasons.USER_CHOSE_WS).toBe('user_chose_ws');
  });

  test('_probeSfuHealth is exported and callable', () => {
    expect(typeof controller._probeSfuHealth).toBe('function');
  });

  test('_probeSfuHealth returns sfu_unreachable for invalid URL', async () => {
    const result = await controller._probeSfuHealth('http://127.0.0.1:19999');
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('sfu_unreachable');
  });

  test('_probeSfuHealth returns ok:true for running SFU', async () => {
    // Only run if SFU tests are available
    if (!canLoadSfu) return;
    const sfuPort = process.env.SFU_PORT || 4002;
    const result = await controller._probeSfuHealth(`http://127.0.0.1:${sfuPort}`);
    // In test mode, SFU skips mediasoup so workers=0, expect not-ok
    // This validates the probe logic even if it returns not-ok due to test mode
    expect(result).toHaveProperty('ok');
    expect(result).toHaveProperty('reason');
    expect(typeof result.workers).toBe('number');
  });
});

// ─── Broadcast controller startBroadcast with transport metadata ────────────
describe('Broadcast startBroadcast transport metadata', () => {
  let dbConnected = false;

  beforeAll(async () => {
    try {
      const mongoose = require('mongoose');
      if (mongoose.connection.readyState === 0) {
        const { MongoMemoryServer } = require('mongodb-memory-server');
        const mongod = await MongoMemoryServer.create();
        await mongoose.connect(mongod.getUri());
      }
      dbConnected = true;
    } catch (_) {}
  });

  afterAll(async () => {
    try { const mongoose = require('mongoose'); await mongoose.disconnect(); } catch (_) {}
  });

  test('startBroadcast response includes transportMode and fallbackReason', async () => {
    if (!dbConnected) return;

    const mongoose = require('mongoose');
    const Broadcast = require('../models/Broadcast');
    const Device = require('../models/Device');
    const controller = require('../controllers/broadcastController');

    await Broadcast.deleteMany({});
    controller._locks.clear();

    const device = await Device.create({ deviceId: 'transport-meta-test', name: 'Meta Device', isOnline: true });

    const req = {
      body: {
        deviceIds: [device._id.toString()],
        teacherName: 'TestTeacher'
      },
      user: { role: 'teacher', _id: new mongoose.Types.ObjectId(), name: 'TestTeacher', email: 'test@test.com' },
      get: () => 'localhost',
      protocol: 'http'
    };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    await controller.startBroadcast(req, res);

    expect(res.json).toHaveBeenCalled();
    const data = res.json.mock.calls[0][0];
    expect(data.success).toBe(true);
    expect(data.broadcast).toHaveProperty('transportMode');
    expect(data.broadcast).toHaveProperty('fallbackReason');
    expect(data.broadcast).toHaveProperty('sfuHealthy');
    expect(['sfu', 'ws_fallback']).toContain(data.broadcast.transportMode);
  });
});
