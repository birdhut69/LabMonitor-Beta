/**
 * LabMonitor Admin Master — Integration Smoke Test
 *
 * Verifies the full module graph loads without errors and
 * that key exports are present and functional.
 */

const path = require('path');
const fs = require('fs');

// We can't load main.js (requires Electron), but we can load all utilities
describe('Integration: Module loading', () => {
  test('logger module loads and exports correctly', () => {
    const logger = require('../src/main/logger');
    expect(logger.createLogger).toBeDefined();
    expect(logger.getRecentLogs).toBeDefined();
    expect(logger.captureChildLogs).toBeDefined();
    expect(logger.setLevel).toBeDefined();
    expect(logger.getLogDirectory).toBeDefined();
  });

  test('processManager module loads', () => {
    const PM = require('../src/main/processManager');
    expect(PM).toBeDefined();
    expect(PM.STATE).toBeDefined();
    expect(PM.DEFAULTS).toBeDefined();
    expect(PM.Service).toBeDefined();
    expect(PM.isPortAvailable).toBeDefined();
    expect(PM.findAvailablePort).toBeDefined();
  });

  test('healthMonitor module loads', () => {
    const HM = require('../src/main/healthMonitor');
    expect(HM).toBeDefined();
  });

  test('bootstrap module loads', () => {
    const bs = require('../src/main/bootstrap');
    expect(bs.runBootstrapChecks).toBeDefined();
    expect(bs.checkNode).toBeDefined();
    expect(bs.checkMongoDB).toBeDefined();
    expect(bs.checkPort).toBeDefined();
    expect(bs.getLanIp).toBeDefined();
    expect(bs.generateSecrets).toBeDefined();
    expect(bs.createInitialEnv).toBeDefined();
  });

  test('diagnostics module loads', () => {
    const diag = require('../src/main/diagnostics');
    expect(diag.exportDiagnostics).toBeDefined();
    expect(diag.scrubSecrets).toBeDefined();
  });

  test('agentDistributor module loads', () => {
    const AD = require('../src/main/agentDistributor');
    expect(AD).toBeDefined();
  });
});

describe('Integration: File structure', () => {
  const base = path.resolve(__dirname, '..');

  test('package.json exists and has correct main entry', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf-8'));
    expect(pkg.main).toBe('src/main/main.js');
    expect(pkg.name).toBe('icywall-lockstep');
  });

  test('renderer index.html exists', () => {
    const htmlPath = path.join(base, 'src', 'renderer', 'index.html');
    expect(fs.existsSync(htmlPath)).toBe(true);

    const content = fs.readFileSync(htmlPath, 'utf-8');
    expect(content).toContain('Icywall LockStep');
    // Inline scripts extracted to external renderer.js for CSP compliance
    expect(content).toContain('renderer.js');
    expect(content).toContain('renderer.css');
    // Verify no inline scripts remain (CSP hardening)
    expect(content).not.toMatch(/onclick\s*=/i);
    expect(content).not.toMatch(/onchange\s*=/i);
  });

  test('preload.js exists', () => {
    const preloadPath = path.join(base, 'src', 'main', 'preload.js');
    expect(fs.existsSync(preloadPath)).toBe(true);
  });

  test('jest.config.js exists', () => {
    expect(fs.existsSync(path.join(base, 'jest.config.js'))).toBe(true);
  });

  test('NSIS installer script exists', () => {
    expect(fs.existsSync(path.join(base, 'build', 'installer.nsh'))).toBe(true);
  });
});

describe('Integration: Security baseline', () => {
  test('preload uses contextBridge with strict IPC', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'preload.js'),
      'utf-8'
    );
    expect(src).toContain('contextBridge');
    expect(src).toContain('exposeInMainWorld');
    // contextIsolation is set in main.js BrowserWindow config
  });

  test('main process disables nodeIntegration', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'main.js'),
      'utf-8'
    );
    expect(src).toContain('nodeIntegration: false');
    expect(src).toContain('contextIsolation: true');
    expect(src).toContain('sandbox: true');
  });

  test('main process has CSP headers', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'main.js'),
      'utf-8'
    );
    expect(src).toContain('Content-Security-Policy');
  });

  test('main process prevents navigation to external URLs', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'main.js'),
      'utf-8'
    );
    expect(src).toContain('will-navigate');
    expect(src).toContain('setWindowOpenHandler');
  });

  test('diagnostics scrubs secrets before export', () => {
    const { scrubSecrets } = require('../src/main/diagnostics');
    const text = 'JWT_SECRET=my-secret-value\nPORT=4000';
    const scrubbed = scrubSecrets(text);
    expect(scrubbed).not.toContain('my-secret-value');
    expect(scrubbed).toContain('***REDACTED***');
  });

  test('open-external only allows http/https', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'main.js'),
      'utf-8'
    );
    // URL validation now delegated to ipcValidation.validateExternalUrl
    expect(src).toContain('validateExternalUrl');
  });

  test('processManager quotes spawn command for paths with spaces', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'processManager.js'),
      'utf-8'
    );
    // Ensures the spawn command is quoted when it contains spaces (Windows path fix)
    expect(src).toContain('this.command.includes(\' \')');
    expect(src).toContain('`"${this.command}"`');
  });

  test('serviceManager checks elevation before install', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'serviceManager.js'),
      'utf-8'
    );
    expect(src).toContain('isElevated');
    expect(src).toContain('net session');
  });

  test('serviceManager uses execFileSync for sc.exe (no shell quoting issues)', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'serviceManager.js'),
      'utf-8'
    );
    expect(src).toContain('execFileSync');
    expect(src).toContain('sc.exe');
  });

  test('ensureEnvFile generates SEED_ADMIN_PASSWORD for production', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'processManager.js'),
      'utf-8'
    );
    expect(src).toContain('SEED_ADMIN_PASSWORD');
    expect(src).toContain('SEED_ADMIN_USERNAME');
  });

  test('ensureEnvFile sets SERVE_FRONTEND_PROD=true', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'processManager.js'),
      'utf-8'
    );
    expect(src).toContain("SERVE_FRONTEND_PROD: 'true'");
  });

  test('ensureFrontendCopy targets frontend/dist for backend serving', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'processManager.js'),
      'utf-8'
    );
    // Frontend dist must be copied to the path the backend expects:
    // path.join(backendDir, '..', 'frontend', 'dist')
    expect(src).toContain("path.join(backendDir, '..', 'frontend', 'dist')");
  });

  test('ensureSfuDeps installs SFU dependencies at runtime if missing', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'processManager.js'),
      'utf-8'
    );
    expect(src).toContain('ensureSfuDeps');
    expect(src).toContain('sfuNodeModules');
    expect(src).toContain('install --omit=dev');
  });

  test('main.js strips X-Frame-Options for dashboard iframe', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'main.js'),
      'utf-8'
    );
    expect(src).toContain('x-frame-options');
    expect(src).toContain('frame-src http://127.0.0.1:*');
  });

  test('main.js applies CSP only to file:// URLs', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'src', 'main', 'main.js'),
      'utf-8'
    );
    // CSP should only be set on renderer pages, not on iframe backend responses
    expect(src).toContain("details.url.startsWith('file://')");
  });

  test('build-full.js installs SFU dependencies', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'scripts', 'build-full.js'),
      'utf-8'
    );
    expect(src).toContain('SFU dependencies');
    expect(src).toContain("path.join(BACKEND, 'sfu')");
  });
});
