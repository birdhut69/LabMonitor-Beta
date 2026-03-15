/**
 * Exam Mode Utilities
 * 
 * Pure functions and constants for exam mode app blocking.
 * Extracted from main.js to enable isolated unit testing.
 * 
 * NOTE: main.js retains its own copies of these for now (to avoid a risky refactor
 *       of a 12 000+ line file). This module is the canonical source of truth for
 *       tests, and main.js should be gradually migrated to import from here.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Map of common display names → actual executable names on Windows
// Synced with main.js DISPLAY_NAME_TO_EXE
// ─────────────────────────────────────────────────────────────────────────────
const DISPLAY_NAME_TO_EXE = {
  // Browsers
  'chrome': ['chrome.exe'],
  'google chrome': ['chrome.exe'],
  'firefox': ['firefox.exe'],
  'mozilla firefox': ['firefox.exe'],
  'msedge': ['msedge.exe'],
  'microsoft edge': ['msedge.exe'],
  'edge': ['msedge.exe'],
  'opera': ['opera.exe', 'launcher.exe'],
  'brave': ['brave.exe'],
  'brave browser': ['brave.exe'],
  'vivaldi': ['vivaldi.exe'],
  'internet explorer': ['iexplore.exe'],
  'safari': ['safari.exe'],
  'arc': ['arc.exe'],
  // Communication
  'discord': ['discord.exe', 'update.exe'],
  'telegram': ['telegram.exe'],
  'telegram desktop': ['telegram.exe'],
  'whatsapp': ['whatsapp.exe'],
  'slack': ['slack.exe'],
  'microsoft teams': ['teams.exe', 'ms-teams.exe'],
  'teams': ['teams.exe', 'ms-teams.exe'],
  'zoom': ['zoom.exe'],
  'zoom.us': ['zoom.exe'],
  'skype': ['skype.exe'],
  // Media
  'spotify': ['spotify.exe'],
  'vlc': ['vlc.exe'],
  'vlc media player': ['vlc.exe'],
  'itunes': ['itunes.exe'],
  // Editors & IDEs
  'visual studio code': ['code.exe'],
  'vs code': ['code.exe'],
  'vscode': ['code.exe'],
  'code': ['code.exe'],
  'notepad++': ['notepad++.exe'],
  'sublime text': ['sublime_text.exe', 'subl.exe'],
  'atom': ['atom.exe'],
  'intellij idea': ['idea64.exe', 'idea.exe'],
  'pycharm': ['pycharm64.exe', 'pycharm.exe'],
  'webstorm': ['webstorm64.exe', 'webstorm.exe'],
  'android studio': ['studio64.exe', 'studio.exe'],
  // System / Productivity
  'task manager': ['taskmgr.exe'],
  'command prompt': ['cmd.exe'],
  'powershell': ['powershell.exe', 'pwsh.exe'],
  'windows terminal': ['windowsterminal.exe', 'wt.exe'],
  'file explorer': ['explorer.exe'],
  'calculator': ['calculator.exe', 'calc.exe'],
  'paint': ['mspaint.exe'],
  'snipping tool': ['snippingtool.exe', 'screenclippinghost.exe'],
  'notepad': ['notepad.exe'],
  // Office
  'word': ['winword.exe'],
  'microsoft word': ['winword.exe'],
  'excel': ['excel.exe'],
  'microsoft excel': ['excel.exe'],
  'powerpoint': ['powerpnt.exe'],
  'microsoft powerpoint': ['powerpnt.exe'],
  'outlook': ['outlook.exe'],
  'onenote': ['onenote.exe'],
  // Dev tools
  'postman': ['postman.exe'],
  'docker desktop': ['docker.exe'],
  'github desktop': ['githubdesktop.exe'],
  // Gaming
  'steam': ['steam.exe', 'steamwebhelper.exe'],
  'epic games': ['epicgameslauncher.exe', 'epicgames.exe'],
  'epic games launcher': ['epicgameslauncher.exe'],
  'roblox': ['robloxplayerbeta.exe', 'robloxplayerlauncher.exe'],
  'minecraft': ['minecraft.exe', 'javaw.exe'],
  'valorant': ['valorant.exe', 'valorant-win64-shipping.exe'],
  'fortnite': ['fortniteclient-win64-shipping.exe'],
  'league of legends': ['leagueclient.exe', 'league of legends.exe'],
  // Misc
  'obs studio': ['obs64.exe', 'obs.exe'],
  'obs': ['obs64.exe', 'obs.exe'],
  'photos': ['microsoft.photos.exe'],
  // Torrent / File sharing
  'qbittorrent': ['qbittorrent.exe'],
  'utorrent': ['utorrent.exe'],
  'bittorrent': ['bittorrent.exe'],
  'dropbox': ['dropbox.exe'],
  'onedrive': ['onedrive.exe'],
  'google drive': ['googledrivesync.exe', 'googledrivefshost.exe'],
  // Misc productivity
  'notion': ['notion.exe'],
  'obsidian': ['obsidian.exe'],
  'anydesk': ['anydesk.exe'],
  'teamviewer': ['teamviewer.exe'],
  'putty': ['putty.exe'],
  'winscp': ['winscp.exe'],
  'filezilla': ['filezilla.exe'],
  '7-zip': ['7zfm.exe', '7zg.exe', '7z.exe'],
  'winrar': ['winrar.exe'],
  'bluestacks': ['bluestacks.exe', 'hd-player.exe'],
};

// ─────────────────────────────────────────────────────────────────────────────
// Critical system executables that must NEVER be IFEO-blocked
// All entries MUST have .exe suffix since resolveBlockedExeNames always returns .exe names
// IMPORTANT: Includes shell/command tools the agent uses to enforce restrictions.
// Synced with main.js IFEO_NEVER_BLOCK
// ─────────────────────────────────────────────────────────────────────────────
const IFEO_NEVER_BLOCK = new Set([
  // OS kernel / session infrastructure
  'explorer.exe', 'csrss.exe', 'svchost.exe', 'services.exe',
  'lsass.exe', 'smss.exe', 'winlogon.exe', 'wininit.exe',
  'dwm.exe', 'conhost.exe', 'sihost.exe', 'ctfmon.exe',
  'fontdrvhost.exe', 'audiodg.exe', 'spoolsv.exe',
  'searchindexer.exe', 'searchui.exe', 'runtimebroker.exe',
  'dllhost.exe', 'system.exe', 'registry.exe', 'idle.exe',
  'taskhostw.exe', 'shellexperiencehost.exe', 'textinputhost.exe',
  'applicationframehost.exe', 'startmenuexperiencehost.exe',
  // Our own agent processes
  'labmonitor-agent.exe', 'electron.exe', 'node.exe',
  // Shell / CLI tools the agent depends on — MUST NOT be blocked
  'cmd.exe', 'powershell.exe', 'pwsh.exe',
  'reg.exe', 'netsh.exe', 'taskkill.exe', 'tasklist.exe',
  'net.exe', 'net1.exe', 'sc.exe',
  'wmic.exe', 'ipconfig.exe', 'ping.exe',
  'msiexec.exe', 'rundll32.exe', 'regsvr32.exe',
  // Windows security & defender
  'msmpeng.exe', 'securityhealthservice.exe', 'securityhealthsystray.exe',
  'smartscreen.exe', 'mrt.exe',
  // Windows Update
  'wuauclt.exe', 'tiworker.exe', 'trustedinstaller.exe',
]);

// ─────────────────────────────────────────────────────────────────────────────
// Apps that should NEVER be killed by the enforcement watchdog
// Uses EXACT match for short names (≤3 chars) and substring match for longer names
// Synced with main.js ALWAYS_VISIBLE
// ─────────────────────────────────────────────────────────────────────────────
const ALWAYS_VISIBLE = [
  // Our agent
  'labmonitor', 'lockstep', 'electron',
  // macOS essentials
  'finder', 'dock', 'systemuiserver', 'talagent', 'loginwindow',
  'windowmanager', 'windowserver', 'spotlight', 'notificationcenter',
  'controlcenter', 'airplayuiagent', 'coreservicesuiagent',
  'universalcontrol', 'textinputmenuagent', 'screencapturekit',
  // Windows essentials — kernel/session
  'explorer', 'desktop window manager', 'dwm', 'csrss', 'winlogon',
  'lsass', 'services', 'svchost', 'conhost', 'sihost', 'taskhostw',
  'shellexperiencehost', 'startmenuexperiencehost', 'searchui',
  'runtimebroker', 'applicationframehost', 'textinputhost',
  // Windows essentials — agent dependencies (shell/CLI)
  'cmd', 'powershell', 'pwsh', 'reg', 'netsh', 'taskkill', 'tasklist',
  'net', 'net1', 'sc', 'wmic', 'ipconfig', 'ping',
  // Windows essentials — UI infrastructure
  'ctfmon', 'fontdrvhost', 'audiodg', 'searchindexer', 'dllhost',
  'wininit', 'smss', 'wmiprvse', 'spoolsv', 'lsaiso',
  'securityhealthservice', 'securityhealthsystray', 'msmpeng',
  'smartscreen', 'searchhost', 'widgets',
  'msiexec', 'rundll32', 'regsvr32', 'trustedinstaller',
  // Linux essentials
  'gnome-shell', 'plasmashell', 'xfce4-panel', 'cinnamon',
  'nautilus', 'dolphin', 'thunar',
];

/**
 * Normalize a name for matching (stripped, lowered, no .exe/.app suffix).
 * @param {string} name
 * @returns {string}
 */
function normalizeAppName(name) {
  return String(name).toLowerCase().replace(/\.exe$/i, '').replace(/\.app$/i, '').trim();
}

/**
 * Resolve a list of app display names into actual Windows .exe filenames.
 * Returns a de-duplicated array of exe names (all lowercase, with .exe suffix).
 *
 * @param {string[]} appNames - Display names or exe names to resolve
 * @returns {string[]}
 */
function resolveBlockedExeNames(appNames) {
  const exes = new Set();
  for (const name of appNames) {
    const lower = String(name).toLowerCase().trim();
    // If name already looks like an exe, add directly
    if (lower.endsWith('.exe')) {
      exes.add(lower);
      continue;
    }
    // Lookup in display name map
    const mapped = DISPLAY_NAME_TO_EXE[lower];
    if (mapped) {
      for (const e of mapped) exes.add(e.toLowerCase());
    }
    // Also add name.exe as fallback (process name often matches)
    const normalized = lower.replace(/[^a-z0-9_.-]/g, '');
    if (normalized) {
      exes.add(normalized.endsWith('.exe') ? normalized : normalized + '.exe');
    }
  }
  return [...exes];
}

/**
 * Check if an exe name is in the IFEO never-block set.
 * @param {string} exe
 * @returns {boolean}
 */
function isIFEOProtected(exe) {
  return IFEO_NEVER_BLOCK.has(String(exe).toLowerCase());
}

/**
 * Filter out IFEO-protected exes from a list.
 * @param {string[]} exeNames
 * @returns {string[]} Only safe-to-block exes
 */
function filterIFEOSafe(exeNames) {
  return exeNames.filter(exe => !IFEO_NEVER_BLOCK.has(exe.toLowerCase()));
}

/**
 * Check if an app name matches the ALWAYS_VISIBLE safelist.
 * Uses EXACT match for short entries (≤3 chars like 'cmd', 'reg', 'net', 'dwm', 'sc')
 * and one-directional substring match for longer entries to avoid false positives.
 * @param {string} appName - normalized (lowercased) app name
 * @returns {boolean}
 */
function isAlwaysVisible(appName) {
  const lower = String(appName).toLowerCase();
  for (const safe of ALWAYS_VISIBLE) {
    if (safe.length <= 3) {
      // Exact match for short names to avoid false positives
      if (lower === safe) return true;
    } else {
      // Substring match — only check if appName contains the safe name
      if (lower.includes(safe)) return true;
    }
  }
  return false;
}

/**
 * Parse tasklist CSV output into process name array (lowercase, without .exe).
 * Supports both basic (`tasklist /FO CSV /NH`) and verbose (`tasklist /FO CSV /NH /V`) output.
 * @param {string} stdout - Output from tasklist
 * @param {boolean} [verbose=false] - If true, returns objects { name, windowTitle }
 * @returns {string[]|Array<{name: string, windowTitle: string}>}
 */
function parseTasklistOutput(stdout, verbose = false) {
  if (!stdout) return [];
  const procs = verbose ? [] : new Set();
  const seen = verbose ? new Set() : null;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    // Parse CSV fields handling quoted values with commas
    const fields = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        fields.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current) fields.push(current.trim());
    
    if (fields.length === 0) continue;
    const name = fields[0].toLowerCase().replace(/\.exe$/i, '');
    if (!name) continue;
    
    if (verbose) {
      // Verbose format: "Name","PID","Session","Session#","Mem","Status","Username","CPU","WindowTitle"
      const windowTitle = fields.length >= 9 ? fields[8] : '';
      const key = `${name}|${windowTitle}`;
      if (!seen.has(key)) {
        seen.add(key);
        procs.push({ name, windowTitle: windowTitle || '' });
      }
    } else {
      procs.add(name);
    }
  }
  return verbose ? procs : [...procs];
}

module.exports = {
  DISPLAY_NAME_TO_EXE,
  IFEO_NEVER_BLOCK,
  ALWAYS_VISIBLE,
  normalizeAppName,
  resolveBlockedExeNames,
  isIFEOProtected,
  filterIFEOSafe,
  isAlwaysVisible,
  parseTasklistOutput,
};
