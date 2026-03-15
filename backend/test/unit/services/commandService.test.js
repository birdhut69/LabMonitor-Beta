/**
 * CommandService unit tests
 * Tests command validation logic (SUPPORTED_COMMANDS) and service methods using mongodb-memory-server.
 */

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

let mongoServer;
let CommandService;
let Device;
let Command;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri();
  await mongoose.connect(uri);

  // Load models
  Device = require('../../../models/Device');
  Command = require('../../../models/Command');
  require('../../../models/Log');

  // Mock redisPubSub to avoid actual Redis usage
  jest.mock('../../../utils/redisPubSub', () => ({
    publishToDevice: jest.fn(),
    isReady: () => false,
  }));

  // Mock metrics
  jest.mock('../../../utils/metrics', () => ({
    commandsPublished: { inc: jest.fn() },
    commandsCompleted: { inc: jest.fn() },
    commandsFailed: { inc: jest.fn() },
  }));

  // Mock auditLogService
  jest.mock('../../../services/auditLogService', () => ({
    log: jest.fn(),
  }));

  CommandService = require('../../../services/CommandService');
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

afterEach(async () => {
  await Command.deleteMany({});
  await Device.deleteMany({});
});

describe('CommandService.SUPPORTED_COMMANDS', () => {
  test('includes core device control commands', () => {
    const cmds = CommandService.constructor.SUPPORTED_COMMANDS;
    expect(cmds).toContain('lock');
    expect(cmds).toContain('shutdown');
    expect(cmds).toContain('reboot');
    expect(cmds).toContain('show_message');
  });

  test('includes MCQ commands', () => {
    const cmds = CommandService.constructor.SUPPORTED_COMMANDS;
    expect(cmds).toContain('start_mcq_test');
    expect(cmds).toContain('stop_mcq_test');
  });

  test('includes broadcast commands', () => {
    const cmds = CommandService.constructor.SUPPORTED_COMMANDS;
    expect(cmds).toContain('START_BROADCAST');
    expect(cmds).toContain('STOP_BROADCAST');
  });

  test('has at least 20 supported commands', () => {
    expect(CommandService.constructor.SUPPORTED_COMMANDS.length).toBeGreaterThanOrEqual(20);
  });
});

describe('CommandService.sendCommand', () => {
  let deviceId;

  beforeEach(async () => {
    const device = await Device.create({
      deviceId: 'test-device-001',
      name: 'Test PC',
      ip: '192.168.1.100',
      isOnline: true,
      lastSeen: new Date(),
    });
    deviceId = device._id;
  });

  test('creates a command for a valid device and command type', async () => {
    const result = await CommandService.sendCommand(deviceId, 'lock', {}, 'user1');
    expect(result).toBeDefined();
    expect(result.command).toBe('lock');
    expect(result.status).toBe('pending');
    expect(result.deviceId.toString()).toBe(deviceId.toString());
  });

  test('rejects unsupported command type', async () => {
    await expect(
      CommandService.sendCommand(deviceId, 'fly_to_moon', {})
    ).rejects.toThrow(/Unsupported command/);
  });

  test('rejects command for non-existent device', async () => {
    const fakeId = new mongoose.Types.ObjectId();
    await expect(
      CommandService.sendCommand(fakeId, 'lock', {})
    ).rejects.toThrow(/Device not found/);
  });

  test('is case-insensitive for command type', async () => {
    const result = await CommandService.sendCommand(deviceId, 'LOCK', {});
    expect(result.command).toBe('LOCK');
  });
});

describe('CommandService.markCompleted', () => {
  test('marks a pending command as completed', async () => {
    const device = await Device.create({
      deviceId: 'comp-dev',
      name: 'D',
      ip: '10.0.0.1',
      isOnline: true,
      lastSeen: new Date(),
    });
    const cmd = await Command.create({
      deviceId: device._id,
      command: 'lock',
      status: 'pending',
    });

    const result = await CommandService.markCompleted(cmd._id, { ok: true });
    expect(result.status).toBe('completed');
    expect(result.completedAt).toBeDefined();
  });

  test('throws for non-existent command', async () => {
    await expect(
      CommandService.markCompleted(new mongoose.Types.ObjectId())
    ).rejects.toThrow(/Command not found/);
  });
});

describe('CommandService.markFailed', () => {
  test('marks a command as failed with error message', async () => {
    const device = await Device.create({
      deviceId: 'fail-dev',
      name: 'D2',
      ip: '10.0.0.2',
      isOnline: true,
      lastSeen: new Date(),
    });
    const cmd = await Command.create({
      deviceId: device._id,
      command: 'shutdown',
      status: 'pending',
    });

    const result = await CommandService.markFailed(cmd._id, 'Timeout');
    expect(result.status).toBe('failed');
    expect(result.params.error).toBe('Timeout');
  });
});

describe('CommandService.cancelCommand', () => {
  test('cancels a pending command (even without params)', async () => {
    const device = await Device.create({
      deviceId: 'cancel-dev',
      name: 'D3',
      ip: '10.0.0.3',
      isOnline: true,
      lastSeen: new Date(),
    });
    // Intentionally omit params to verify the guard
    const cmd = await Command.create({
      deviceId: device._id,
      command: 'lock',
      status: 'pending',
    });

    const result = await CommandService.cancelCommand(cmd._id);
    expect(result.status).toBe('failed');
    expect(result.params.error).toBe('Cancelled by user');
  });

  test('rejects cancelling a completed command', async () => {
    const device = await Device.create({
      deviceId: 'done-dev',
      name: 'D4',
      ip: '10.0.0.4',
      isOnline: true,
      lastSeen: new Date(),
    });
    const cmd = await Command.create({
      deviceId: device._id,
      command: 'lock',
      status: 'completed',
      params: {},
    });

    await expect(
      CommandService.cancelCommand(cmd._id)
    ).rejects.toThrow(/Cannot cancel completed command/);
  });
});

describe('CommandService.getStatistics', () => {
  test('returns statistics for all commands', async () => {
    const device = await Device.create({
      deviceId: 'stat-dev',
      name: 'StatPC',
      ip: '10.0.0.5',
      isOnline: true,
      lastSeen: new Date(),
    });

    await Command.create([
      { deviceId: device._id, command: 'lock', status: 'completed' },
      { deviceId: device._id, command: 'shutdown', status: 'completed' },
      { deviceId: device._id, command: 'reboot', status: 'failed' },
      { deviceId: device._id, command: 'lock', status: 'pending' },
    ]);

    const stats = await CommandService.getStatistics();
    expect(stats.total).toBe(4);
    expect(stats.completed).toBe(2);
    expect(stats.failed).toBe(1);
    expect(stats.pending).toBe(1);
    expect(parseFloat(stats.successRate)).toBeCloseTo(50);
  });
});
