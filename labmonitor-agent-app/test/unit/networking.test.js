/**
 * Tests for modules/networking.js
 */

jest.mock('axios', () => {
  const mockInstance = {
    get: jest.fn(),
    post: jest.fn(),
    defaults: { headers: {} },
  };
  const create = jest.fn(() => ({
    ...mockInstance,
    defaults: { headers: {} },
    get: mockInstance.get,
    post: mockInstance.post,
  }));
  return { create, __mockInstance: mockInstance };
});

const networking = require('../../modules/networking');
const axios = require('axios');

describe('networking module', () => {
  let mockStore;

  beforeEach(() => {
    jest.clearAllMocks();
    mockStore = {
      _data: {},
      get(key, def) {
        return this._data[key] !== undefined ? this._data[key] : def;
      },
      set(key, val) { this._data[key] = val; },
      delete(key) { delete this._data[key]; },
    };
    networking.init(
      { store: mockStore, logToFile: jest.fn() },
      {
        CONFIG: { requestTimeout: 10000 },
        getDeviceId: () => 'dev-1',
        getDeviceToken: () => 'tok-1',
        getBackendUrl: () => 'http://localhost:4000',
      },
    );
  });

  describe('normalizeUrl', () => {
    it('adds http:// when missing', () => {
      expect(networking.normalizeUrl('example.com')).toBe('http://example.com');
    });

    it('strips trailing slash', () => {
      expect(networking.normalizeUrl('http://example.com/')).toBe('http://example.com');
    });

    it('preserves https', () => {
      expect(networking.normalizeUrl('https://secure.com')).toBe('https://secure.com');
    });

    it('returns empty string for falsy input', () => {
      expect(networking.normalizeUrl('')).toBe('');
      expect(networking.normalizeUrl(null)).toBe('');
      expect(networking.normalizeUrl(undefined)).toBe('');
    });
  });

  describe('createAxiosClient', () => {
    it('creates an axios instance with correct baseURL', () => {
      networking.createAxiosClient('http://localhost:4000');
      expect(axios.create).toHaveBeenCalledWith(
        expect.objectContaining({
          baseURL: 'http://localhost:4000',
          timeout: 10000,
        }),
      );
    });

    it('uses default timeout when CONFIG not set', () => {
      networking.init({ store: mockStore, logToFile: jest.fn() }, { CONFIG: {} });
      networking.createAxiosClient('http://localhost:4000');
      expect(axios.create).toHaveBeenCalledWith(
        expect.objectContaining({ timeout: 15000 }),
      );
    });
  });

  describe('testBackendUrl', () => {
    it('returns true when /api/health responds 200', async () => {
      axios.__mockInstance.get.mockResolvedValue({ status: 200 });
      const result = await networking.testBackendUrl('http://localhost:4000');
      expect(result).toBe(true);
    });

    it('returns false on error', async () => {
      axios.__mockInstance.get.mockRejectedValue(new Error('ECONNREFUSED'));
      const result = await networking.testBackendUrl('http://bad-host:9999');
      expect(result).toBe(false);
    });

    it('returns false for empty url', async () => {
      const result = await networking.testBackendUrl('');
      expect(result).toBe(false);
    });
  });

  describe('reportAgentEvent', () => {
    it('posts event to device status endpoint', async () => {
      axios.__mockInstance.post.mockResolvedValue({ status: 200 });
      const result = await networking.reportAgentEvent('agent-started', { version: '1.0' });
      expect(result).toBe(true);
      expect(axios.__mockInstance.post).toHaveBeenCalledWith(
        '/api/devices/dev-1/status',
        expect.objectContaining({ agentEvent: 'agent-started' }),
      );
    });
  });

  describe('performEnrollment', () => {
    it('enrolls and returns deviceId', async () => {
      mockStore._data.backendUrl = 'http://localhost:4000';
      axios.__mockInstance.post.mockResolvedValue({
        data: { token: 'new-tok', deviceId: 'new-dev-1' },
      });
      const result = await networking.performEnrollment('Test PC');
      expect(result).toEqual({ deviceId: 'new-dev-1' });
      expect(mockStore._data.deviceId).toBe('new-dev-1');
    });

    it('throws on invalid response', async () => {
      mockStore._data.backendUrl = 'http://localhost:4000';
      axios.__mockInstance.post.mockResolvedValue({ data: {} });
      await expect(networking.performEnrollment('Test PC')).rejects.toThrow(
        'Invalid enroll response',
      );
    });
  });
});
