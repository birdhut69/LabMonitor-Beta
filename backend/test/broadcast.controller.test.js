const mongoose = require('mongoose');
const Broadcast = require('../models/Broadcast');
const controller = require('../controllers/broadcastController');

describe('BroadcastController', () => {
  let dbConnected = false;
  const teacherObjectId = new mongoose.Types.ObjectId();
  const otherTeacherId = new mongoose.Types.ObjectId();

  beforeAll(async () => {
    jest.setTimeout(20000);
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

  beforeEach(async () => {
    if (dbConnected) {
      await Broadcast.deleteMany({});
    }
    controller._locks.clear();
  });

  test('only teacher can start', async () => {
    const req = { body: { roomId: 'r1' }, user: { role: 'student' }, app: { locals: {} } };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.startBroadcast(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  test('acquires lock and creates broadcast', async () => {
    if (!dbConnected) return; // skip if no in-memory DB
    // Create test devices so the controller can find them
    const Device = require('../models/Device');
    const d1 = await Device.create({ deviceId: 'bc-dev-1', name: 'Test 1', isOnline: true });
    const req = { body: { roomId: 'r2', deviceIds: [d1._id.toString()] }, user: { role: 'teacher', _id: teacherObjectId, name: 'Test Teacher' }, app: { locals: {} }, get: () => 'localhost', protocol: 'http' };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.startBroadcast(req, res);
    // Controller returns 200 via res.json (no explicit status)
    expect(res.json).toHaveBeenCalled();
    const args = res.json.mock.calls[0][0];
    expect(args).toHaveProperty('broadcast');
    expect(args.broadcast).toHaveProperty('sessionId');
  });

  test('concurrent starts return 409', async () => {
    const req1 = { body: { roomId: 'r3' }, user: { role: 'teacher', _id: teacherObjectId, name: 'Teacher 1' }, app: { locals: {} } };
    const res1 = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.startBroadcast(req1, res1);

    const req2 = { body: { roomId: 'r3' }, user: { role: 'teacher', _id: otherTeacherId, name: 'Teacher 2' }, app: { locals: {} } };
    const res2 = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.startBroadcast(req2, res2);
    expect(res2.status).toHaveBeenCalledWith(409);
  });

  test('stop requires ownership', async () => {
    if (!dbConnected) return; // skip if no in-memory DB
    // Create a device for the broadcast
    const Device = require('../models/Device');
    const d2 = await Device.create({ deviceId: 'bc-dev-2', name: 'Test 2', isOnline: true });
    const reqStart = { body: { roomId: 'r4', deviceIds: [d2._id.toString()] }, user: { role: 'teacher', _id: teacherObjectId, name: 'Owner Teacher' }, app: { locals: {} }, get: () => 'localhost', protocol: 'http' };
    const resStart = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.startBroadcast(reqStart, resStart);
    const sessionId = resStart.json.mock.calls[0]?.[0]?.broadcast?.sessionId;

    // stopBroadcast without sessionId falls back to finding by teacherId — different teacher gets 404
    const reqStop = { body: { roomId: 'r4' }, user: { role: 'teacher', _id: otherTeacherId }, app: { locals: {} } };
    const resStop = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.stopBroadcast(reqStop, resStop);
    expect(resStop.status).toHaveBeenCalledWith(404);
  });
});
const broadcastControllerNew = require('../controllers/broadcastController');

describe('Broadcast Controller (basic)', () => {
  beforeAll(() => {
    // Mock Device.find for this test group only
    jest.spyOn(require('../models/Device'), 'find').mockReturnValue([]);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });
  test('startBroadcast rejects non-teacher/non-admin', async () => {
    const req = { body: {}, user: { role: 'student' } };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await broadcastControllerNew.startBroadcast(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalled();
  });

  test('lock prevents concurrent start for same room', async () => {
    // First start will attempt to lock; we simulate missing devices to stop earlier
    const req1 = { body: { deviceIds: ['d1'], roomId: 'room-1' }, user: { role: 'teacher', _id: 't1', email: 't@e' } };
    const res1 = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    // Second start should get 409 due to lock
    const req2 = { body: { deviceIds: ['d2'], roomId: 'room-1' }, user: { role: 'teacher', _id: 't2' } };
    const res2 = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    // Call first (it will early-return 404 for devices, but will also acquire lock)
    await broadcastControllerNew.startBroadcast(req1, res1);

    // Call second, expect 409
    await broadcastControllerNew.startBroadcast(req2, res2);
    expect(res2.status).toHaveBeenCalledWith(409);
  });
});
