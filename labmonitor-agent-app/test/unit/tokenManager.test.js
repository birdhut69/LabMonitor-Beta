/**
 * Tests for modules/tokenManager.js
 */

// Mock keytar before requiring tokenManager
jest.mock('keytar', () => ({
  setPassword: jest.fn().mockResolvedValue(undefined),
  getPassword: jest.fn().mockResolvedValue(null),
  deletePassword: jest.fn().mockResolvedValue(true),
}), { virtual: true });

const path = require('path');
const fs = require('fs');
const os = require('os');
const tokenManager = require('../../modules/tokenManager');

describe('tokenManager module', () => {
  let tmpDir;
  let mockStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-token-'));
    mockStore = {
      _data: {},
      get(key) { return this._data[key]; },
      set(key, val) { this._data[key] = val; },
      delete(key) { delete this._data[key]; },
    };
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {}
  });

  it('exports expected constants', () => {
    expect(tokenManager.KEYTAR_SERVICE).toBe('LabMonitorAgent');
  });

  it('isKeytarAvailable returns a boolean', () => {
    expect(typeof tokenManager.isKeytarAvailable()).toBe('boolean');
  });

  describe('with mocked app & store (no keytar)', () => {
    beforeEach(() => {
      // Force disable keytar via env
      process.env.DISABLE_KEYCHAIN = 'true';
      tokenManager.init(
        {
          store: mockStore,
          app: { getPath: () => tmpDir },
          logToFile: jest.fn(),
        },
        { getDeviceId: () => 'test-device' },
      );
    });

    afterEach(() => {
      delete process.env.DISABLE_KEYCHAIN;
    });

    it('saveToken stores in electron-store fallback', async () => {
      const ok = await tokenManager.saveToken('my-token-123');
      expect(ok).toBe(true);
      expect(mockStore._data.deviceToken).toBe('my-token-123');
    });

    it('saveToken writes device.token file', async () => {
      await tokenManager.saveToken('file-token');
      const fp = path.join(tmpDir, 'device.token');
      expect(fs.existsSync(fp)).toBe(true);
      expect(fs.readFileSync(fp, 'utf8')).toBe('file-token');
    });

    it('getToken retrieves from store', async () => {
      mockStore._data.deviceToken = 'stored-123';
      const t = await tokenManager.getToken();
      expect(t).toBe('stored-123');
    });

    it('getToken returns null when nothing stored', async () => {
      const t = await tokenManager.getToken();
      expect(t).toBeNull();
    });

    it('deleteStoredToken removes from store', async () => {
      mockStore._data.deviceToken = 'to-delete';
      await tokenManager.deleteStoredToken();
      expect(mockStore._data.deviceToken).toBeUndefined();
    });

    it('saveToken with null deletes the token', async () => {
      mockStore._data.deviceToken = 'existing';
      const ok = await tokenManager.saveToken(null);
      expect(ok).toBe(true);
      expect(mockStore._data.deviceToken).toBeUndefined();
    });
  });
});
