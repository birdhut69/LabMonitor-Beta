jest.setTimeout(5000);

describe('redisPubSub fallback', () => {
  let publishToDevice, emitter;

  beforeAll(() => {
    // Ensure REDIS_URL is not set for this test to exercise fallback
    delete process.env.REDIS_URL;
    // Require once at setup — avoid jest.resetModules() which causes mongoose
    // duplicate-instance errors when other test suites have already loaded models
    const mod = require('../utils/redisPubSub');
    publishToDevice = mod.publishToDevice;
    emitter = mod.emitter;
  });

  test('publishToDevice emits on local emitter when Redis is not configured', (done) => {
    const payload = { type: 'command', test: 'payload' };
    emitter.once('message', ({ deviceId, payload: p }) => {
      try {
        expect(deviceId).toBe('test-device-1');
        expect(p).toEqual(payload);
        done();
      } catch (err) {
        done(err);
      }
    });

    // Call publishToDevice which should fallback to emitter.emit when publisher is null
    publishToDevice('test-device-1', payload).catch(done);
  });
});
