/**
 * LabMonitor Admin Master — Preload Bridge Unit Tests
 *
 * Validates the IPC channel allowlists are correctly configured.
 * Cannot test actual contextBridge in Node, so we test the channel lists.
 */

const fs = require('fs');
const path = require('path');

describe('Preload bridge', () => {
  let preloadSource;

  beforeAll(() => {
    preloadSource = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'preload.js'),
      'utf-8'
    );
  });

  test('has INVOKE_CHANNELS defined', () => {
    expect(preloadSource).toContain('INVOKE_CHANNELS');
  });

  test('has ON_CHANNELS defined', () => {
    expect(preloadSource).toContain('ON_CHANNELS');
  });

  test('includes essential invoke channels', () => {
    const essential = [
      'services:status',
      'services:start-all',
      'services:stop-all',
      'services:restart',
      'health:get',
      'bootstrap:check',
      'setup:install-deps',
      'setup:install-guidance',
      'logs:recent',
      'diagnostics:export',
      'app:version',
      'app:quit',
    ];
    for (const ch of essential) {
      expect(preloadSource).toContain(`'${ch}'`);
    }
  });

  test('includes essential on channels', () => {
    const essential = [
      'services:state-change',
      'health:update',
      'log:entry',
    ];
    for (const ch of essential) {
      expect(preloadSource).toContain(`'${ch}'`);
    }
  });

  test('uses contextIsolation pattern', () => {
    expect(preloadSource).toContain('contextBridge');
    expect(preloadSource).toContain('exposeInMainWorld');
  });

  test('rejects unknown channels', () => {
    // The preload rejects channels not in INVOKE_CHANNELS
    expect(preloadSource).toContain('IPC channel not allowed');
  });
});
