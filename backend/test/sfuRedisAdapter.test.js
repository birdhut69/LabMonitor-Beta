// Skip when mediasoup is not installed (lives in sfu/node_modules)
let canLoadSfu = true;
try { require.resolve('mediasoup'); } catch (_) { canLoadSfu = false; }

if (!canLoadSfu) {
  test.skip('SFU adapter test skipped — mediasoup not installed', () => {});
} else {

jest.mock('@socket.io/redis-adapter', () => ({ createAdapter: jest.fn(() => ({})) }));

// Mock redis createClient so maybeConfigureRedisAdapter can run without a real redis
jest.mock('redis', () => ({
  createClient: jest.fn(() => {
    const events = {};
    return {
      isOpen: true,
      connect: jest.fn(() => Promise.resolve()),
      duplicate: jest.fn(() => ({ isOpen: true, connect: jest.fn(() => Promise.resolve()) })),
      on: jest.fn((ev, cb) => { events[ev] = cb; }),
      emitEvent: (ev) => { if (events[ev]) events[ev](); }
    };
  })
}));

// Reset modules to ensure the server module picks up the mocked redis implementation
beforeEach(() => {
  jest.resetModules();
});

test('SFU attempts adapter configuration when redis:connected emitted and metrics incremented', async () => {
  // Load redisPubSub so we can emit events
  const redisPubSub = require('../utils/redisPubSub');

  // Spy on the maybeConfigureRedisAdapter function by importing the sfu module after mocking
  const sfu = require('../sfu/server');

  // Require metrics after loading the sfu module so both share the same module instance
  const metrics = require('../utils/metrics');

  // Spy on the adapter reconnect counter's inc() method directly — this is more robust
  // than reading the prom-client registry in unit tests where registries/modules can be reloaded.
  const incSpy = jest.spyOn(metrics.adapterReconnectsTotal, 'inc');

  // Emit the event to simulate Redis becoming available
  redisPubSub.emitter.emit('redis:connected');

  // wait/poll for the spy to be called (handle async ordering/race)
  const waitForSpy = async (timeout = 2000, interval = 50) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (incSpy.mock.calls.length && incSpy.mock.calls.length > 0) return true;
       
      await new Promise(r => setTimeout(r, interval));
    }
    return false;
  };

  const called = await waitForSpy();
  expect(called).toBeTruthy();
  // cleanup: close the server to free port for other tests
  try {
    if (sfu && sfu.server && typeof sfu.server.close === 'function') {
      sfu.server.close();
    }
    if (sfu && sfu.io && typeof sfu.io.close === 'function') {
      sfu.io.close();
    }
  } catch (e) {}
});

} // end canLoadSfu guard
