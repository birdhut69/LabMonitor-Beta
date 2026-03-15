/**
 * Broadcast Controller - Unit Tests
 * Verifies dead stubs were removed and proper implementations exist.
 */

const path = require('path');

describe('Broadcast Controller - Stub Removal', () => {
  test('broadcastController.js should NOT export createTeacherSession', () => {
    const controller = require('../../../controllers/broadcastController');
    // createTeacherSession was a dead 501 stub and should be removed
    expect(controller.createTeacherSession).toBeUndefined();
  });

  test('broadcastController.js should export statusBroadcast', () => {
    const controller = require('../../../controllers/broadcastController');
    expect(typeof controller.statusBroadcast).toBe('function');
  });

  test('broadcastController.js statusBroadcast should be an alias for getActiveBroadcast', () => {
    const controller = require('../../../controllers/broadcastController');
    expect(controller.statusBroadcast).toBe(controller.getActiveBroadcast);
  });

  test('broadcastController.js should export debugListBroadcasts', () => {
    const controller = require('../../../controllers/broadcastController');
    expect(typeof controller.debugListBroadcasts).toBe('function');
  });
});

describe('SFU Adapter - Implementation', () => {
  let adapter;

  beforeAll(() => {
    adapter = require('../../../sfu/adapter-broadcast');
  });

  test('should export registerSfuInstance function', () => {
    expect(typeof adapter.registerSfuInstance).toBe('function');
  });

  test('should export isAvailable function', () => {
    expect(typeof adapter.isAvailable).toBe('function');
  });

  test('should export acceptPublisher function', () => {
    expect(typeof adapter.acceptPublisher).toBe('function');
  });

  test('should export getRoomStatus function', () => {
    expect(typeof adapter.getRoomStatus).toBe('function');
  });

  test('should export closeRoom function', () => {
    expect(typeof adapter.closeRoom).toBe('function');
  });

  test('isAvailable should return boolean', () => {
    const result = adapter.isAvailable();
    expect(typeof result).toBe('boolean');
  });

  test('getRoomStatus for non-existent room should return null or empty', () => {
    const result = adapter.getRoomStatus('nonexistent-room');
    expect(result === null || (typeof result === 'object' && !result.producerId)).toBe(true);
  });
});
