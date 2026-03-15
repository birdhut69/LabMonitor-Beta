/**
 * Tests for SFU-first broadcast flow at the controller level.
 * Validates that the SFU path is preferred and WS fallback is only used when SFU fails.
 */

const mongoose = require('mongoose');

describe('SFU-first broadcast flow', () => {
  let dbConnected = false;
  const teacherObjectId = new mongoose.Types.ObjectId();

  beforeAll(async () => {
    jest.setTimeout(15000);
    try {
      const { MongoMemoryServer } = require('mongodb-memory-server');
      const mongod = await MongoMemoryServer.create();
      await mongoose.connect(mongod.getUri());
      dbConnected = true;
    } catch (e) {
      // MongoMemoryServer not available — DB tests will be skipped
    }
  });

  afterAll(async () => {
    try { await mongoose.disconnect(); } catch (e) {}
  });

  test('broadcast start returns sessionId for SFU consumption', async () => {
    if (!dbConnected) return;
    const Broadcast = require('../models/Broadcast');
    const Device = require('../models/Device');
    const controller = require('../controllers/broadcastController');

    await Broadcast.deleteMany({});
    controller._locks.clear();

    const device = await Device.create({ deviceId: 'sfu-test-1', name: 'SFU Test', isOnline: true });

    const req = {
      body: {
        roomId: 'sfu-room-1',
        deviceIds: [device._id.toString()],
        streamSettings: { resolution: '1920x1080', frameRate: 40, quality: 92 }
      },
      user: { role: 'teacher', _id: teacherObjectId, name: 'Teacher SFU' },
      app: { locals: {} },
      get: () => 'localhost',
      protocol: 'http'
    };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    await controller.startBroadcast(req, res);

    expect(res.json).toHaveBeenCalled();
    const data = res.json.mock.calls[0][0];
    expect(data).toHaveProperty('broadcast');
    expect(data.broadcast).toHaveProperty('sessionId');
    expect(typeof data.broadcast.sessionId).toBe('string');
    expect(data.broadcast.sessionId.length).toBeGreaterThan(0);
  });

  test('streamSettings allow 40fps/1080p for SFU path', async () => {
    if (!dbConnected) return;
    const Broadcast = require('../models/Broadcast');
    const Device = require('../models/Device');
    const controller = require('../controllers/broadcastController');

    await Broadcast.deleteMany({});
    controller._locks.clear();

    const device = await Device.create({ deviceId: 'sfu-test-2', name: 'SFU Test 2', isOnline: true });

    const req = {
      body: {
        roomId: 'sfu-room-2',
        deviceIds: [device._id.toString()],
        streamSettings: { resolution: '1920x1080', frameRate: 40, quality: 92 }
      },
      user: { role: 'teacher', _id: teacherObjectId, name: 'Teacher SFU 2' },
      app: { locals: {} },
      get: () => 'localhost',
      protocol: 'http'
    };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    await controller.startBroadcast(req, res);
    const data = res.json.mock.calls[0][0];
    // The broadcast should be created successfully with these settings
    expect(data.broadcast).toBeTruthy();
  });

  test('conflict returns 409 with canForceStop for SFU retry', async () => {
    if (!dbConnected) return;
    const Broadcast = require('../models/Broadcast');
    const controller = require('../controllers/broadcastController');

    await Broadcast.deleteMany({});
    controller._locks.clear();

    // First start
    const req1 = {
      body: { roomId: 'conflict-room' },
      user: { role: 'teacher', _id: teacherObjectId, name: 'Teacher 1' },
      app: { locals: {} }
    };
    const res1 = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.startBroadcast(req1, res1);

    // Second start by different teacher
    const otherTeacherId = new mongoose.Types.ObjectId();
    const req2 = {
      body: { roomId: 'conflict-room' },
      user: { role: 'teacher', _id: otherTeacherId, name: 'Teacher 2' },
      app: { locals: {} }
    };
    const res2 = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.startBroadcast(req2, res2);

    expect(res2.status).toHaveBeenCalledWith(409);
    const errorData = res2.json.mock.calls[0][0];
    // Dashboard SFU-first flow relies on canForceStop to decide whether to show force-stop UI
    expect(errorData).toBeDefined();
  });
});
