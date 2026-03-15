const { FrameOptimizer } = require('../utils/frameOptimizer');

describe('FrameOptimizer', () => {
  let optimizer;

  beforeEach(() => {
    optimizer = new FrameOptimizer();
  });

  afterEach(() => {
    if (optimizer && typeof optimizer.destroy === 'function') optimizer.destroy();
  });

  describe('quality thresholds (SFU-first defaults)', () => {
    // Thresholds from frameOptimizer.js:
    // { maxStudents: 15, quality: 0.95, fps: 60 }
    // { maxStudents: 30, quality: 0.92, fps: 40 }
    // { maxStudents: 60, quality: 0.88, fps: 30 }
    // { maxStudents: 100, quality: 0.82, fps: 30 }
    // { maxStudents: 150, quality: 0.78, fps: 25 }
    // { maxStudents: 200, quality: 0.72, fps: 20 }
    // { maxStudents: Infinity, quality: 0.65, fps: 15 }

    test('small labs (≤15 students) get 60fps and 0.95 quality', () => {
      const settings = optimizer.getQualitySettings(10);
      expect(settings.fps).toBe(60);
      expect(settings.quality).toBe(0.95);
    });

    test('medium labs (≤30 students) get 40fps', () => {
      const settings = optimizer.getQualitySettings(25);
      expect(settings.fps).toBe(40);
      expect(settings.quality).toBe(0.92);
    });

    test('large labs (≤100 students) get 30fps', () => {
      const settings = optimizer.getQualitySettings(80);
      expect(settings.fps).toBe(30);
      expect(settings.quality).toBe(0.82);
    });

    test('very large labs (≤200 students) get 20fps', () => {
      const settings = optimizer.getQualitySettings(180);
      expect(settings.fps).toBe(20);
      expect(settings.quality).toBe(0.72);
    });

    test('massive labs (200+) get 15fps', () => {
      const settings = optimizer.getQualitySettings(300);
      expect(settings.fps).toBe(15);
      expect(settings.quality).toBe(0.65);
    });
  });

  describe('room lifecycle', () => {
    test('initRoom returns correct settings for student count', () => {
      const settings = optimizer.initRoom('room-1', 12);
      expect(settings.fps).toBe(60); // ≤15 threshold
      expect(settings.quality).toBe(0.95);
    });

    test('updateRoomStudentCount adjusts quality', () => {
      optimizer.initRoom('room-2', 5);
      const updated = optimizer.updateRoomStudentCount('room-2', 50);
      expect(updated.fps).toBe(30); // 30 < 50 ≤ 60 threshold
      expect(updated.quality).toBe(0.88);
    });

    test('shouldSendFrame respects rate limiting', () => {
      optimizer.initRoom('room-3', 10);
      // First frame always allowed
      expect(optimizer.shouldSendFrame('room-3')).toBe(true);
      // Immediate second frame should be rejected (too fast for 60fps ≈ 16.7ms interval)
      expect(optimizer.shouldSendFrame('room-3')).toBe(false);
    });
  });

  describe('metrics', () => {
    test('getMetrics returns stats object', () => {
      const metrics = optimizer.getMetrics();
      expect(metrics).toHaveProperty('framesProcessed');
      expect(metrics).toHaveProperty('framesSkipped');
      expect(metrics).toHaveProperty('bytesOriginal');
    });
  });
});
