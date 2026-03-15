/**
 * Tests for modules/shellUtils.js
 */
const { executeCommand, executePowerShell, readRegistryValue, init } = require('../../modules/shellUtils');

describe('shellUtils module', () => {
  describe('executeCommand', () => {
    it('executes a basic command and returns stdout', async () => {
      const result = await executeCommand('echo hello');
      expect(result.trim()).toBe('hello');
    });

    it('rejects on invalid command', async () => {
      await expect(
        executeCommand('this_command_does_not_exist_xyz_123', { timeout: 3000 }),
      ).rejects.toThrow();
    });

    it('respects timeout option', async () => {
      // sleep 10 should be killed by timeout
      await expect(
        executeCommand('sleep 10', { timeout: 500 }),
      ).rejects.toThrow();
    }, 5000);

    it('captures stderr without rejecting', async () => {
      // echo to stderr but exit 0
      const result = await executeCommand('echo ok && echo warn >&2');
      expect(result).toContain('ok');
    });
  });

  describe('init', () => {
    it('accepts a context with logToFile', () => {
      const logFn = jest.fn();
      init({ logToFile: logFn });
      // No error = success
    });

    it('handles null context gracefully', () => {
      expect(() => init(null)).not.toThrow();
    });
  });

  // readRegistryValue is Windows-only; test structure only on non-Windows
  describe('readRegistryValue', () => {
    it('returns null when reg command fails (non-Windows)', async () => {
      if (process.platform === 'win32') return; // skip on Windows
      const result = await readRegistryValue('HKLM\\Test', 'TestValue');
      expect(result).toBeNull();
    });
  });
});
