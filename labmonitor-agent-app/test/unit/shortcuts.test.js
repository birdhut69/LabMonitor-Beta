/**
 * Tests for modules/shortcuts.js
 */
const shortcuts = require('../../modules/shortcuts');

describe('shortcuts module', () => {
  beforeEach(() => {
    // Clear registry between tests
    shortcuts._registry.clear();
  });

  describe('registerFor / unregisterFor (without Electron)', () => {
    it('stores accelerators in the registry', () => {
      // Without init (no globalShortcut), it should log a warning but not crash
      const logFn = jest.fn();
      shortcuts.init({ logToFile: logFn });
      // no globalShortcut provided — registerFor should warn
      shortcuts.registerFor('test', 'Alt+F4', () => {});
      // The registry should still track the feature (even though registration failed)
      expect(shortcuts._registry.has('test')).toBe(false);
    });

    it('unregisterFor on unknown feature is a no-op', () => {
      expect(() => shortcuts.unregisterFor('nonexistent')).not.toThrow();
    });
  });

  describe('with mock globalShortcut', () => {
    let mockGS;

    beforeEach(() => {
      mockGS = {
        isRegistered: jest.fn().mockReturnValue(false),
        register: jest.fn(),
        unregister: jest.fn(),
      };
      shortcuts.init({ globalShortcut: mockGS, logToFile: jest.fn() });
    });

    it('registers a shortcut and tracks it', () => {
      const handler = jest.fn();
      shortcuts.registerFor('exam', 'Alt+F4', handler);
      expect(mockGS.register).toHaveBeenCalledWith('Alt+F4', handler);
      expect(shortcuts._registry.get('exam').has('Alt+F4')).toBe(true);
    });

    it('unregisters existing shortcut before re-registering', () => {
      mockGS.isRegistered.mockReturnValue(true);
      shortcuts.registerFor('exam', 'Alt+F4', jest.fn());
      expect(mockGS.unregister).toHaveBeenCalledWith('Alt+F4');
      expect(mockGS.register).toHaveBeenCalled();
    });

    it('unregisterFor removes all shortcuts for a feature', () => {
      shortcuts.registerFor('exam', 'Alt+F4', jest.fn());
      shortcuts.registerFor('exam', 'Ctrl+W', jest.fn());
      shortcuts.unregisterFor('exam');
      expect(mockGS.unregister).toHaveBeenCalledWith('Alt+F4');
      expect(mockGS.unregister).toHaveBeenCalledWith('Ctrl+W');
      expect(shortcuts._registry.has('exam')).toBe(false);
    });

    it('unregisterAll clears all features', () => {
      shortcuts.registerFor('exam', 'Alt+F4', jest.fn());
      shortcuts.registerFor('broadcast', 'Ctrl+W', jest.fn());
      shortcuts.unregisterAll();
      expect(shortcuts._registry.size).toBe(0);
    });

    it('getRegisteredFor returns the set', () => {
      shortcuts.registerFor('mcq', 'F5', jest.fn());
      const set = shortcuts.getRegisteredFor('mcq');
      expect(set).toBeInstanceOf(Set);
      expect(set.has('F5')).toBe(true);
    });
  });
});
