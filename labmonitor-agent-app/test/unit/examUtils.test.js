/**
 * Exam Mode Utilities — Unit Tests
 *
 * Tests the pure-function helpers used by exam mode app blocking:
 *   - DISPLAY_NAME_TO_EXE mapping
 *   - resolveBlockedExeNames()
 *   - IFEO never-block safety list
 *   - ALWAYS_VISIBLE safelist
 *   - normalizeAppName()
 *   - parseTasklistOutput()
 */

const {
  DISPLAY_NAME_TO_EXE,
  IFEO_NEVER_BLOCK,
  ALWAYS_VISIBLE,
  normalizeAppName,
  resolveBlockedExeNames,
  isIFEOProtected,
  filterIFEOSafe,
  isAlwaysVisible,
  parseTasklistOutput,
} = require('../../modules/examUtils');

// ─────────────────────────────────────────────────────────────────────────────
// resolveBlockedExeNames
// ─────────────────────────────────────────────────────────────────────────────
describe('resolveBlockedExeNames', () => {
  it('maps a known display name to its exe(s)', () => {
    const result = resolveBlockedExeNames(['Google Chrome']);
    expect(result).toContain('chrome.exe');
  });

  it('maps case-insensitively', () => {
    const result = resolveBlockedExeNames(['GOOGLE CHROME']);
    expect(result).toContain('chrome.exe');
  });

  it('passes through names that already end in .exe', () => {
    const result = resolveBlockedExeNames(['myapp.exe']);
    expect(result).toContain('myapp.exe');
  });

  it('adds fallback name.exe for unknown display names', () => {
    const result = resolveBlockedExeNames(['SomeRandomApp']);
    expect(result).toContain('somerandomapp.exe');
  });

  it('returns both mapped exes AND the fallback for known names', () => {
    // "discord" maps to ['discord.exe', 'update.exe']
    // Fallback adds 'discord.exe' (deduped)
    const result = resolveBlockedExeNames(['Discord']);
    expect(result).toContain('discord.exe');
    expect(result).toContain('update.exe');
  });

  it('de-duplicates results', () => {
    const result = resolveBlockedExeNames(['chrome.exe', 'Google Chrome', 'Chrome']);
    const chromeCount = result.filter(e => e === 'chrome.exe').length;
    expect(chromeCount).toBe(1);
  });

  it('handles empty array', () => {
    expect(resolveBlockedExeNames([])).toEqual([]);
  });

  it('handles multiple different apps', () => {
    const result = resolveBlockedExeNames(['Firefox', 'Spotify', 'Notepad']);
    expect(result).toContain('firefox.exe');
    expect(result).toContain('spotify.exe');
    expect(result).toContain('notepad.exe');
  });

  it('handles apps with special characters in name', () => {
    const result = resolveBlockedExeNames(['Notepad++']);
    expect(result).toContain('notepad++.exe');
  });

  it('strips invalid characters from fallback exe name', () => {
    // Characters like spaces/slashes are stripped for fallback
    const result = resolveBlockedExeNames(['My Cool App']);
    expect(result).toContain('mycoolapp.exe');
  });

  it('handles whitespace-padded names', () => {
    const result = resolveBlockedExeNames(['  Chrome  ']);
    expect(result).toContain('chrome.exe');
  });

  it('maps IDEs correctly', () => {
    const result = resolveBlockedExeNames(['Visual Studio Code']);
    expect(result).toContain('code.exe');
  });

  it('maps Office apps correctly', () => {
    const result = resolveBlockedExeNames(['Microsoft Word', 'Excel', 'PowerPoint']);
    expect(result).toContain('winword.exe');
    expect(result).toContain('excel.exe');
    expect(result).toContain('powerpnt.exe');
  });

  it('maps communication apps correctly', () => {
    const result = resolveBlockedExeNames(['Teams', 'Slack', 'Zoom']);
    expect(result).toContain('teams.exe');
    expect(result).toContain('ms-teams.exe');
    expect(result).toContain('slack.exe');
    expect(result).toContain('zoom.exe');
  });

  it('maps browser variants correctly', () => {
    const result = resolveBlockedExeNames(['Edge', 'Microsoft Edge']);
    expect(result).toContain('msedge.exe');
    // Should be deduped
    const count = result.filter(e => e === 'msedge.exe').length;
    expect(count).toBe(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DISPLAY_NAME_TO_EXE map integrity
// ─────────────────────────────────────────────────────────────────────────────
describe('DISPLAY_NAME_TO_EXE', () => {
  it('all keys are lowercase', () => {
    for (const key of Object.keys(DISPLAY_NAME_TO_EXE)) {
      expect(key).toBe(key.toLowerCase());
    }
  });

  it('all values are arrays of strings ending in .exe', () => {
    for (const [key, val] of Object.entries(DISPLAY_NAME_TO_EXE)) {
      expect(Array.isArray(val)).toBe(true);
      for (const exe of val) {
        expect(typeof exe).toBe('string');
        expect(exe.endsWith('.exe')).toBe(true);
      }
    }
  });

  it('contains major browsers', () => {
    expect(DISPLAY_NAME_TO_EXE['chrome']).toBeDefined();
    expect(DISPLAY_NAME_TO_EXE['firefox']).toBeDefined();
    expect(DISPLAY_NAME_TO_EXE['edge'] || DISPLAY_NAME_TO_EXE['microsoft edge']).toBeDefined();
  });

  it('contains no duplicate entries within a single value array', () => {
    for (const [key, val] of Object.entries(DISPLAY_NAME_TO_EXE)) {
      const unique = new Set(val.map(v => v.toLowerCase()));
      expect(unique.size).toBe(val.length);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// IFEO Never-Block Safety
// ─────────────────────────────────────────────────────────────────────────────
describe('IFEO_NEVER_BLOCK', () => {
  it('protects explorer.exe', () => {
    expect(IFEO_NEVER_BLOCK.has('explorer.exe')).toBe(true);
  });

  it('protects critical system processes', () => {
    const critical = ['csrss.exe', 'svchost.exe', 'lsass.exe', 'winlogon.exe', 'services.exe'];
    for (const proc of critical) {
      expect(IFEO_NEVER_BLOCK.has(proc)).toBe(true);
    }
  });

  it('protects the labmonitor agent itself', () => {
    expect(IFEO_NEVER_BLOCK.has('labmonitor-agent.exe')).toBe(true);
    expect(IFEO_NEVER_BLOCK.has('electron.exe')).toBe(true);
    expect(IFEO_NEVER_BLOCK.has('node.exe')).toBe(true);
  });

  it('does NOT protect user apps like Chrome or Firefox', () => {
    expect(IFEO_NEVER_BLOCK.has('chrome.exe')).toBe(false);
    expect(IFEO_NEVER_BLOCK.has('firefox.exe')).toBe(false);
    expect(IFEO_NEVER_BLOCK.has('notepad.exe')).toBe(false);
  });

  // Bug fix: all entries must have .exe suffix to match _resolveBlockedExeNames output
  it('all entries have .exe suffix', () => {
    for (const entry of IFEO_NEVER_BLOCK) {
      expect(entry).toMatch(/\.exe$/);
    }
  });

  // Bug fix: ensure system-adjacent processes that could be resolved from display names are covered
  it('protects additional Windows shell components', () => {
    expect(IFEO_NEVER_BLOCK.has('taskhostw.exe')).toBe(true);
    expect(IFEO_NEVER_BLOCK.has('shellexperiencehost.exe')).toBe(true);
    expect(IFEO_NEVER_BLOCK.has('applicationframehost.exe')).toBe(true);
  });
});

describe('isIFEOProtected', () => {
  it('returns true for protected exes', () => {
    expect(isIFEOProtected('explorer.exe')).toBe(true);
    expect(isIFEOProtected('EXPLORER.EXE')).toBe(true); // case insensitive
  });

  it('returns false for non-protected exes', () => {
    expect(isIFEOProtected('chrome.exe')).toBe(false);
  });
});

describe('filterIFEOSafe', () => {
  it('removes protected exes from the list', () => {
    const input = ['chrome.exe', 'explorer.exe', 'firefox.exe', 'svchost.exe'];
    const result = filterIFEOSafe(input);
    expect(result).toContain('chrome.exe');
    expect(result).toContain('firefox.exe');
    expect(result).not.toContain('explorer.exe');
    expect(result).not.toContain('svchost.exe');
  });

  it('returns empty array if all are protected', () => {
    expect(filterIFEOSafe(['explorer.exe', 'csrss.exe'])).toEqual([]);
  });

  it('returns full array if none are protected', () => {
    const input = ['chrome.exe', 'discord.exe'];
    expect(filterIFEOSafe(input)).toEqual(input);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ALWAYS_VISIBLE safelist
// ─────────────────────────────────────────────────────────────────────────────
describe('ALWAYS_VISIBLE', () => {
  it('includes labmonitor agent', () => {
    expect(ALWAYS_VISIBLE).toContain('labmonitor');
    expect(ALWAYS_VISIBLE).toContain('electron');
  });

  it('includes Windows essentials', () => {
    expect(ALWAYS_VISIBLE).toContain('explorer');
    expect(ALWAYS_VISIBLE).toContain('dwm');
    expect(ALWAYS_VISIBLE).toContain('svchost');
  });

  it('includes macOS essentials', () => {
    expect(ALWAYS_VISIBLE).toContain('finder');
    expect(ALWAYS_VISIBLE).toContain('dock');
  });

  it('includes Linux essentials', () => {
    expect(ALWAYS_VISIBLE).toContain('gnome-shell');
  });
});

describe('isAlwaysVisible', () => {
  it('returns true for safe apps', () => {
    expect(isAlwaysVisible('explorer')).toBe(true);
    expect(isAlwaysVisible('finder')).toBe(true);
    expect(isAlwaysVisible('labmonitor-agent')).toBe(true);
  });

  it('returns false for user apps', () => {
    expect(isAlwaysVisible('chrome')).toBe(false);
    expect(isAlwaysVisible('discord')).toBe(false);
    expect(isAlwaysVisible('spotify')).toBe(false);
  });

  it('matches substring (e.g. "Desktop Window Manager" contains "dwm" is partial → no match, but "desktop window manager" → yes)', () => {
    // "desktop window manager" is in ALWAYS_VISIBLE
    expect(isAlwaysVisible('desktop window manager')).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// normalizeAppName
// ─────────────────────────────────────────────────────────────────────────────
describe('normalizeAppName', () => {
  it('lowercases the name', () => {
    expect(normalizeAppName('Google Chrome')).toBe('google chrome');
  });

  it('strips .exe suffix', () => {
    expect(normalizeAppName('chrome.exe')).toBe('chrome');
    expect(normalizeAppName('Chrome.EXE')).toBe('chrome');
  });

  it('strips .app suffix', () => {
    expect(normalizeAppName('Safari.app')).toBe('safari');
  });

  it('trims whitespace', () => {
    expect(normalizeAppName('  Firefox  ')).toBe('firefox');
  });

  it('handles non-string input', () => {
    expect(normalizeAppName(123)).toBe('123');
    expect(normalizeAppName(null)).toBe('null');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// parseTasklistOutput
// ─────────────────────────────────────────────────────────────────────────────
describe('parseTasklistOutput', () => {
  it('parses typical tasklist CSV output', () => {
    const output = [
      '"System Idle Process","0","Services","0","8 K"',
      '"System","4","Services","0","148 K"',
      '"chrome.exe","1234","Console","1","150,000 K"',
      '"firefox.exe","5678","Console","1","200,000 K"',
      '"svchost.exe","900","Services","0","20,000 K"',
    ].join('\r\n');

    const result = parseTasklistOutput(output);
    expect(result).toContain('chrome');
    expect(result).toContain('firefox');
    expect(result).toContain('svchost');
    expect(result).toContain('system idle process');
    expect(result).toContain('system');
  });

  it('returns empty array for null/empty input', () => {
    expect(parseTasklistOutput(null)).toEqual([]);
    expect(parseTasklistOutput('')).toEqual([]);
    expect(parseTasklistOutput(undefined)).toEqual([]);
  });

  it('strips .exe suffix from process names', () => {
    const output = '"notepad.exe","1111","Console","1","10,000 K"';
    const result = parseTasklistOutput(output);
    expect(result).toContain('notepad');
    expect(result).not.toContain('notepad.exe');
  });

  it('de-duplicates processes with same name', () => {
    const output = [
      '"svchost.exe","100","Services","0","5,000 K"',
      '"svchost.exe","200","Services","0","8,000 K"',
      '"svchost.exe","300","Services","0","3,000 K"',
    ].join('\r\n');

    const result = parseTasklistOutput(output);
    const count = result.filter(p => p === 'svchost').length;
    expect(count).toBe(1);
  });

  it('handles lines with extra commas in fields', () => {
    const output = '"chrome.exe","1234","Console","1","1,234,567 K"';
    const result = parseTasklistOutput(output);
    expect(result).toContain('chrome');
  });

  it('ignores blank lines', () => {
    const output = '"chrome.exe","1","Console","1","100 K"\r\n\r\n"firefox.exe","2","Console","1","200 K"\r\n';
    const result = parseTasklistOutput(output);
    expect(result).toHaveLength(2);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Integration: resolveBlockedExeNames + IFEO safety
// ─────────────────────────────────────────────────────────────────────────────
describe('resolveBlockedExeNames + IFEO safety integration', () => {
  it('blocking "File Explorer" resolves to explorer.exe which is IFEO-protected', () => {
    const resolved = resolveBlockedExeNames(['File Explorer']);
    expect(resolved).toContain('explorer.exe');
    // But IFEO safety should catch it
    const safe = filterIFEOSafe(resolved);
    expect(safe).not.toContain('explorer.exe');
  });

  it('blocking "Task Manager" resolves to taskmgr.exe which is NOT IFEO-protected', () => {
    const resolved = resolveBlockedExeNames(['Task Manager']);
    expect(resolved).toContain('taskmgr.exe');
    const safe = filterIFEOSafe(resolved);
    expect(safe).toContain('taskmgr.exe');
  });

  it('blocking common apps produces no IFEO-protected exes after filtering', () => {
    const apps = ['Chrome', 'Firefox', 'Discord', 'Spotify', 'Notepad++', 'Visual Studio Code'];
    const resolved = resolveBlockedExeNames(apps);
    const safe = filterIFEOSafe(resolved);
    for (const exe of safe) {
      expect(IFEO_NEVER_BLOCK.has(exe)).toBe(false);
    }
  });

  it('resolved exe list does not include ALWAYS_VISIBLE system processes when blocking user apps', () => {
    const apps = ['Chrome', 'Firefox', 'Steam'];
    const resolved = resolveBlockedExeNames(apps);
    // None of the resolved names should be in ALWAYS_VISIBLE (partial match excluded)
    for (const exe of resolved) {
      const norm = exe.replace(/\.exe$/, '');
      // explorer, svchost, etc. should not appear
      if (['explorer', 'svchost', 'csrss', 'dwm', 'services'].includes(norm)) {
        fail(`Resolved exe list contains system process: ${exe}`);
      }
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Edge cases & robustness
// ─────────────────────────────────────────────────────────────────────────────
describe('Edge cases', () => {
  it('resolveBlockedExeNames handles numeric input gracefully', () => {
    // Should not throw
    const result = resolveBlockedExeNames([123, 'Chrome']);
    expect(result).toContain('chrome.exe');
    expect(result).toContain('123.exe');
  });

  it('resolveBlockedExeNames handles empty string entries', () => {
    const result = resolveBlockedExeNames(['', 'Chrome', '  ']);
    expect(result).toContain('chrome.exe');
    // Empty strings should not produce entries (after trim, normalized is empty)
  });

  it('normalizeAppName handles double .exe suffix', () => {
    expect(normalizeAppName('test.exe.exe')).toBe('test.exe');
  });

  it('DISPLAY_NAME_TO_EXE covers all major browser variants', () => {
    const browsers = ['chrome', 'google chrome', 'firefox', 'mozilla firefox',
      'edge', 'microsoft edge', 'opera', 'brave', 'vivaldi', 'safari'];
    for (const b of browsers) {
      expect(DISPLAY_NAME_TO_EXE[b]).toBeDefined();
      expect(DISPLAY_NAME_TO_EXE[b].length).toBeGreaterThan(0);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// IFEO safety scan regex (Bug fix: must match exactly "nul", not "null"/"nullsoft")
// ─────────────────────────────────────────────────────────────────────────────
describe('IFEO safety scan regex', () => {
  // This tests that the regex used in stopExamModeWindows/cleanupExamModeOnStartup
  // correctly distinguishes our "nul" sentinel from other values containing "nul"
  const IFEO_NUL_REGEX = /REG_SZ\s+nul\s*$/i;

  it('matches our sentinel value: REG_SZ    nul', () => {
    expect(IFEO_NUL_REGEX.test('    Debugger    REG_SZ    nul')).toBe(true);
  });

  it('matches with trailing whitespace', () => {
    expect(IFEO_NUL_REGEX.test('    Debugger    REG_SZ    nul   ')).toBe(true);
  });

  it('matches case-insensitively', () => {
    expect(IFEO_NUL_REGEX.test('    Debugger    REG_SZ    NUL')).toBe(true);
  });

  it('does NOT match "null" (legitimate value)', () => {
    expect(IFEO_NUL_REGEX.test('    Debugger    REG_SZ    null')).toBe(false);
  });

  it('does NOT match "C:\\nullsoft\\winamp\\debugger.exe"', () => {
    expect(IFEO_NUL_REGEX.test('    Debugger    REG_SZ    C:\\nullsoft\\winamp\\debugger.exe')).toBe(false);
  });

  it('does NOT match "C:\\Program Files\\vsjitdebugger.exe"', () => {
    expect(IFEO_NUL_REGEX.test('    Debugger    REG_SZ    C:\\Program Files\\vsjitdebugger.exe')).toBe(false);
  });

  it('does NOT match empty debugger value', () => {
    expect(IFEO_NUL_REGEX.test('    Debugger    REG_SZ    ')).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Bug fix: IFEO_NEVER_BLOCK must catch all resolved names from protected entries
// ─────────────────────────────────────────────────────────────────────────────
describe('resolveBlockedExeNames + IFEO_NEVER_BLOCK consistency', () => {
  it('system.exe matches IFEO_NEVER_BLOCK (Bug fix: had "system" without .exe)', () => {
    // If someone tries to block "System", it resolves to "system.exe"
    // IFEO_NEVER_BLOCK must contain "system.exe" to prevent this
    expect(IFEO_NEVER_BLOCK.has('system.exe')).toBe(true);
  });

  it('registry.exe matches IFEO_NEVER_BLOCK', () => {
    expect(IFEO_NEVER_BLOCK.has('registry.exe')).toBe(true);
  });

  it('idle.exe matches IFEO_NEVER_BLOCK', () => {
    expect(IFEO_NEVER_BLOCK.has('idle.exe')).toBe(true);
  });
});
