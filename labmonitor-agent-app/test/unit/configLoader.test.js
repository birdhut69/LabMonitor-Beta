/**
 * Tests for modules/configLoader.js
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { loadConfig, buildRuntimeConfig, DEFAULTS } = require('../../modules/configLoader');

describe('configLoader module', () => {
  describe('DEFAULTS', () => {
    it('has expected shape', () => {
      expect(DEFAULTS.URLS.BACKEND_URL).toBe('http://localhost:4000');
      expect(DEFAULTS.URLS.SFU_URL).toBe('http://localhost:4002');
      expect(DEFAULTS.AGENT.REPORT_INTERVAL).toBe(30000);
      expect(DEFAULTS.AGENT.COMMAND_POLL_INTERVAL).toBe(5000);
      expect(DEFAULTS.AGENT.RETRY_ATTEMPTS).toBe(3);
      expect(DEFAULTS.AGENT.RETRY_DELAY).toBe(2000);
      expect(DEFAULTS.AGENT.LOG_LEVEL).toBe('INFO');
    });
  });

  describe('loadConfig', () => {
    it('returns defaults when no config files exist', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-cfg-'));
      const config = loadConfig(path.join(tmpDir, 'subdir'));
      expect(config.URLS).toBeDefined();
      expect(config.AGENT).toBeDefined();
      expect(config.URLS.BACKEND_URL).toBe('http://localhost:4000');
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('loads labmonitor.config.js from parent of baseDir', () => {
      // The real workspace has labmonitor.config.js at repo root.
      // Using __dirname which is test/unit, config should be at ../../..
      const agentDir = path.resolve(__dirname, '..', '..');
      const config = loadConfig(agentDir);
      // Should merge defaults at minimum
      expect(config.AGENT).toBeDefined();
    });
  });

  describe('buildRuntimeConfig', () => {
    const mockStore = {
      _data: {},
      get(key) { return this._data[key]; },
      set(key, val) { this._data[key] = val; },
    };

    beforeEach(() => {
      mockStore._data = {};
    });

    it('uses defaults when store is empty', () => {
      const cfg = buildRuntimeConfig(mockStore, DEFAULTS);
      expect(cfg.backendUrl).toBe('http://localhost:4000');
      expect(cfg.sfuUrl).toBe('http://localhost:4002');
      expect(cfg.reportInterval).toBe(30000);
      expect(cfg.retryAttempts).toBe(3);
      expect(cfg.autoUpdate).toBe(true);
      expect(cfg.requestTimeout).toBe(15000);
    });

    it('prefers store.backendUrl over config', () => {
      mockStore._data.backendUrl = 'http://custom:5000';
      const cfg = buildRuntimeConfig(mockStore, DEFAULTS);
      expect(cfg.backendUrl).toBe('http://custom:5000');
    });

    it('prefers store.autoUpdate value when set to false', () => {
      mockStore._data.autoUpdate = false;
      const cfg = buildRuntimeConfig(mockStore, DEFAULTS);
      expect(cfg.autoUpdate).toBe(false);
    });

    it('handles null config gracefully', () => {
      const cfg = buildRuntimeConfig(mockStore, null);
      expect(cfg.backendUrl).toBe('http://localhost:4000');
      expect(cfg.reportInterval).toBe(30000);
    });
  });
});
