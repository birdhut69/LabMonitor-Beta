/**
 * ExamService unit tests
 *
 * Tests exam mode enable/disable, bulk operations, config validation,
 * timer expiration, and statistics — using mongodb-memory-server.
 */

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

let mongoServer;
let ExamService;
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

  // Mock metrics (CommandService needs them)
  jest.mock('../../../utils/metrics', () => ({
    commandsPublished: { inc: jest.fn() },
    commandsCompleted: { inc: jest.fn() },
    commandsFailed: { inc: jest.fn() },
  }));

  // Mock auditLogService
  jest.mock('../../../services/auditLogService', () => ({
    log: jest.fn(),
  }));

  ExamService = require('../../../services/ExamService');
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

afterEach(async () => {
  await Command.deleteMany({});
  await Device.deleteMany({});
});

// ─────────────────────────────────────────────────────────────────────────────
// Helper to create a test device
// ─────────────────────────────────────────────────────────────────────────────
async function createDevice(overrides = {}) {
  return Device.create({
    deviceId: `device-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    name: 'Test PC',
    ip: '192.168.1.100',
    isOnline: true,
    lastSeen: new Date(),
    ...overrides,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// enableExamMode
// ─────────────────────────────────────────────────────────────────────────────
describe('ExamService.enableExamMode', () => {
  test('enables exam mode on a device', async () => {
    const device = await createDevice();
    const result = await ExamService.enableExamMode(device._id, {
      examName: 'Math Final',
      blockInternet: true,
      blockUSB: true,
      blockApplications: ['Chrome', 'Firefox'],
    });

    expect(result.examMode).toBe(true);
    expect(result.examName).toBe('Math Final');
    expect(result.examSettings.blockInternet).toBe(true);
    expect(result.examSettings.blockUSB).toBe(true);
    expect(result.examSettings.blockApplications).toEqual(['Chrome', 'Firefox']);
  });

  test('sets default exam settings when not provided', async () => {
    const device = await createDevice();
    const result = await ExamService.enableExamMode(device._id, {});

    // All boolean settings should default to true (examConfig.x !== false)
    expect(result.examSettings.blockInternet).toBe(true);
    expect(result.examSettings.blockUSB).toBe(true);
    expect(result.examSettings.blockPrinting).toBe(true);
    expect(result.examSettings.lockScreens).toBe(true);
    expect(result.examSettings.preventLogout).toBe(true);
    expect(result.examSettings.disableTaskManager).toBe(true);
    expect(result.examSettings.disableAltTab).toBe(true);
    expect(result.examSettings.monitorScreens).toBe(true);
    expect(result.examSettings.blockApplications).toEqual([]);
  });

  test('sets examStartTime to current time', async () => {
    const before = new Date();
    const device = await createDevice();
    const result = await ExamService.enableExamMode(device._id, {});
    const after = new Date();

    expect(result.examStartTime.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(result.examStartTime.getTime()).toBeLessThanOrEqual(after.getTime());
  });

  test('throws error if device not found', async () => {
    const fakeId = new mongoose.Types.ObjectId();
    await expect(ExamService.enableExamMode(fakeId, {}))
      .rejects.toThrow('Device not found');
  });

  test('throws error if exam mode already enabled', async () => {
    const device = await createDevice({ examMode: true });
    await expect(ExamService.enableExamMode(device._id, {}))
      .rejects.toThrow('Exam mode already enabled');
  });

  test('creates a start_exam_mode command', async () => {
    const device = await createDevice();
    await ExamService.enableExamMode(device._id, {
      examName: 'Test Exam',
      blockApplications: ['Notepad'],
    });

    const commands = await Command.find({ deviceId: device._id });
    const examCmd = commands.find(c => c.command === 'start_exam_mode');
    expect(examCmd).toBeDefined();
    expect(examCmd.params.examName).toBe('Test Exam');
    expect(examCmd.params.blockApplications).toEqual(['Notepad']);
  });

  test('blockApplications array is preserved in exam settings', async () => {
    const device = await createDevice();
    const apps = ['Chrome', 'Firefox', 'Discord', 'Spotify', 'Visual Studio Code'];
    const result = await ExamService.enableExamMode(device._id, {
      blockApplications: apps,
    });

    expect(result.examSettings.blockApplications).toEqual(apps);
  });

  test('handles explicit false settings', async () => {
    const device = await createDevice();
    const result = await ExamService.enableExamMode(device._id, {
      blockInternet: false,
      blockUSB: false,
      blockPrinting: false,
    });

    expect(result.examSettings.blockInternet).toBe(false);
    expect(result.examSettings.blockUSB).toBe(false);
    expect(result.examSettings.blockPrinting).toBe(false);
    // Others should still default to true
    expect(result.examSettings.lockScreens).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// disableExamMode
// ─────────────────────────────────────────────────────────────────────────────
describe('ExamService.disableExamMode', () => {
  test('disables exam mode on a device', async () => {
    const device = await createDevice({ examMode: true, examName: 'Test', examStartTime: new Date() });
    const result = await ExamService.disableExamMode(device._id);

    expect(result.examMode).toBe(false);
    expect(result.examName).toBeNull();
  });

  test('sends stop_exam_mode command', async () => {
    const device = await createDevice({ examMode: true, examName: 'Test', examStartTime: new Date() });
    await ExamService.disableExamMode(device._id);

    const commands = await Command.find({ deviceId: device._id });
    const stopCmd = commands.find(c => c.command === 'stop_exam_mode');
    expect(stopCmd).toBeDefined();
  });

  test('succeeds silently if exam mode already disabled', async () => {
    const device = await createDevice({ examMode: false });
    const result = await ExamService.disableExamMode(device._id);
    expect(result).toBeDefined();
    expect(result.examMode).toBe(false);
  });

  test('throws error if device not found', async () => {
    const fakeId = new mongoose.Types.ObjectId();
    await expect(ExamService.disableExamMode(fakeId))
      .rejects.toThrow('Device not found');
  });

  test('clears exam settings on disable', async () => {
    const device = await createDevice({
      examMode: true,
      examName: 'Test',
      examStartTime: new Date(),
      examSettings: { blockInternet: true, blockApplications: ['Chrome'] },
    });
    const result = await ExamService.disableExamMode(device._id);

    expect(result.examSettings).toBeDefined();
    // examSettings should be empty after disable
    expect(result.examSettings.blockApplications || []).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Bulk operations
// ─────────────────────────────────────────────────────────────────────────────
describe('ExamService.enableExamModeForMultiple', () => {
  test('enables exam mode on multiple devices', async () => {
    const d1 = await createDevice({ name: 'PC-1' });
    const d2 = await createDevice({ name: 'PC-2' });
    const d3 = await createDevice({ name: 'PC-3' });

    const result = await ExamService.enableExamModeForMultiple(
      [d1._id, d2._id, d3._id],
      { examName: 'Bulk Exam', blockApplications: ['Discord'] },
      'admin-user'
    );

    expect(result.success).toHaveLength(3);
    expect(result.failed).toHaveLength(0);
  });

  test('reports failures for non-existent devices', async () => {
    const d1 = await createDevice({ name: 'PC-1' });
    const fakeId = new mongoose.Types.ObjectId();

    const result = await ExamService.enableExamModeForMultiple(
      [d1._id, fakeId],
      { examName: 'Test' },
      'admin'
    );

    expect(result.success).toHaveLength(1);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].deviceId).toEqual(fakeId);
  });

  test('handles empty device list', async () => {
    const result = await ExamService.enableExamModeForMultiple([], {});
    expect(result.success).toHaveLength(0);
    expect(result.failed).toHaveLength(0);
  });
});

describe('ExamService.disableExamModeForMultiple', () => {
  test('disables exam mode on multiple devices', async () => {
    const d1 = await createDevice({ name: 'PC-1', examMode: true, examName: 'E1', examStartTime: new Date() });
    const d2 = await createDevice({ name: 'PC-2', examMode: true, examName: 'E2', examStartTime: new Date() });

    const result = await ExamService.disableExamModeForMultiple(
      [d1._id, d2._id],
      'admin'
    );

    expect(result.success).toHaveLength(2);
    expect(result.failed).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// validateExamConfig
// ─────────────────────────────────────────────────────────────────────────────
describe('ExamService.validateExamConfig', () => {
  test('valid config with only name', () => {
    const result = ExamService.validateExamConfig({ examName: 'Final Exam' });
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  test('invalid examName type', () => {
    const result = ExamService.validateExamConfig({ examName: 123 });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('examName must be a string');
  });

  test('empty examName string', () => {
    const result = ExamService.validateExamConfig({ examName: '   ' });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('examName cannot be empty');
  });

  test('negative examDuration', () => {
    const result = ExamService.validateExamConfig({ examDuration: -5 });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('examDuration must be a positive number');
  });

  test('zero examDuration gives warning', () => {
    const result = ExamService.validateExamConfig({ examDuration: 0 });
    expect(result.valid).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  test('non-array blockApplications', () => {
    const result = ExamService.validateExamConfig({ blockApplications: 'Chrome' });
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('blockApplications must be an array');
  });

  test('both blockApplications and allowApplications set gives warning', () => {
    const result = ExamService.validateExamConfig({
      blockApplications: ['Chrome'],
      allowApplications: ['Notepad'],
    });
    expect(result.valid).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  test('valid full config', () => {
    const result = ExamService.validateExamConfig({
      examName: 'Math Final',
      examDuration: 60,
      blockApplications: ['Chrome', 'Firefox', 'Discord'],
      allowApplications: [],
    });
    expect(result.valid).toBe(true);
    expect(result.errors).toHaveLength(0);
  });

  test('empty config is valid', () => {
    const result = ExamService.validateExamConfig({});
    expect(result.valid).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// getDevicesInExamMode
// ─────────────────────────────────────────────────────────────────────────────
describe('ExamService.getDevicesInExamMode', () => {
  test('returns only devices in exam mode', async () => {
    await createDevice({ name: 'PC-1', examMode: true, examName: 'Test', examStartTime: new Date() });
    await createDevice({ name: 'PC-2', examMode: false });
    await createDevice({ name: 'PC-3', examMode: true, examName: 'Test2', examStartTime: new Date() });

    const result = await ExamService.getDevicesInExamMode();
    expect(result).toHaveLength(2);
  });

  test('returns empty array when no exams active', async () => {
    await createDevice({ name: 'PC-1', examMode: false });
    const result = await ExamService.getDevicesInExamMode();
    expect(result).toEqual([]);
  });

  test('calculates exam duration', async () => {
    const startTime = new Date(Date.now() - 30 * 60 * 1000); // 30 minutes ago
    await createDevice({
      name: 'PC-1',
      examMode: true,
      examName: 'Test',
      examStartTime: startTime,
    });

    const result = await ExamService.getDevicesInExamMode();
    expect(result[0].examDuration).toBeGreaterThanOrEqual(29);
    expect(result[0].examDuration).toBeLessThanOrEqual(31);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// autoDisableExpiredExams
// ─────────────────────────────────────────────────────────────────────────────
describe('ExamService.autoDisableExpiredExams', () => {
  test('disables exams that have exceeded their duration', async () => {
    // Exam started 65 minutes ago with 60-minute duration
    await createDevice({
      name: 'PC-1',
      examMode: true,
      examName: 'Expired Exam',
      examStartTime: new Date(Date.now() - 65 * 60 * 1000),
      examSettings: { examDuration: 60, blockApplications: ['Chrome'] },
    });

    const count = await ExamService.autoDisableExpiredExams();
    expect(count).toBe(1);

    // Verify the device's exam mode was disabled
    const devices = await Device.find({ examMode: true });
    expect(devices).toHaveLength(0);
  });

  test('does NOT disable exams still within duration', async () => {
    await createDevice({
      name: 'PC-1',
      examMode: true,
      examName: 'Active Exam',
      examStartTime: new Date(Date.now() - 30 * 60 * 1000), // 30 min ago
      examSettings: { examDuration: 60 }, // 60 min duration
    });

    const count = await ExamService.autoDisableExpiredExams();
    expect(count).toBe(0);
  });

  test('does NOT disable exams with duration=0 (infinite)', async () => {
    await createDevice({
      name: 'PC-1',
      examMode: true,
      examName: 'Infinite Exam',
      examStartTime: new Date(Date.now() - 300 * 60 * 1000), // 5 hours ago
      examSettings: { examDuration: 0 },
    });

    const count = await ExamService.autoDisableExpiredExams();
    expect(count).toBe(0);
  });

  test('handles concurrent invocations via guard', async () => {
    await createDevice({
      name: 'PC-1',
      examMode: true,
      examName: 'Test',
      examStartTime: new Date(Date.now() - 120 * 60 * 1000),
      examSettings: { examDuration: 60 },
    });

    // Simulate concurrent calls
    const [r1, r2] = await Promise.all([
      ExamService.autoDisableExpiredExams(),
      ExamService.autoDisableExpiredExams(),
    ]);

    // One should succeed, one should be skipped (return 0)
    expect(r1 + r2).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// getStatistics  
// ─────────────────────────────────────────────────────────────────────────────
describe('ExamService.getStatistics', () => {
  test('returns correct statistics', async () => {
    await createDevice({ name: 'PC-1', examMode: true, examName: 'E1', examStartTime: new Date() });
    await createDevice({ name: 'PC-2', examMode: true, examName: 'E2', examStartTime: new Date() });
    await createDevice({ name: 'PC-3', examMode: false });

    const stats = await ExamService.getStatistics();
    expect(stats.totalDevices).toBe(3);
    expect(stats.activeExams).toBe(2);
    expect(parseFloat(stats.percentage)).toBeCloseTo(66.67, 0);
  });

  test('handles no devices', async () => {
    const stats = await ExamService.getStatistics();
    expect(stats.totalDevices).toBe(0);
    expect(stats.activeExams).toBe(0);
    expect(parseFloat(stats.percentage)).toBe(0);
  });
});
