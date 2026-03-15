// Lightweight heuristic to normalize process/executable names to friendly application names
// Returns a short, user-facing application name for UI/exports.
function normalizeAppName(raw) {
  if (!raw) return null;
  try {
    let s = String(raw).trim();
    if (!s) return null;
    // If it's a full path, get the base name
    const lastSlash = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    if (lastSlash !== -1) s = s.slice(lastSlash + 1);
    // Remove common extensions
    s = s.replace(/\.exe$/i, '').replace(/\.bat$/i, '').replace(/\.cmd$/i, '').replace(/\.app$/i, '');
    const low = s.toLowerCase();

    // Common mappings
    const map = [
      [/^(chrome|google-chrome|chrome-wrapper|chrome-browser)/, 'Chrome'],
      [/^(msedge|microsoft-edge|edge)/, 'Microsoft Edge'],
      [/^(firefox)/, 'Firefox'],
      [/^(safari)/, 'Safari'],
      [/^(telegram|telegram-desktop)/, 'Telegram'],
      [/^(slack)/, 'Slack'],
      [/^(teams|msteams|microsoft-teams)/, 'Microsoft Teams'],
      [/^(zoom|zoom.us|zoomlauncher)/, 'Zoom'],
      [/^(skype)/, 'Skype'],
      [/^(discord)/, 'Discord'],
      [/^(outlook)/, 'Outlook'],
      [/^(word|winword)/, 'Microsoft Word'],
      [/^(excel)/, 'Microsoft Excel'],
      [/^(powerpnt|powerpoint)/, 'PowerPoint'],
      [/^(code|vscode|visualstudio|visual-studio-code)/, 'VS Code'],
      [/^(notepad|notepadqq|gedit)/, 'Text Editor'],
      [/^(cmd|command|commandprompt)/, 'Command Prompt'],
      [/^(conhost)/, 'Console Host'],
      [/^(powershell|pwsh)/, 'PowerShell'],
      [/^(explorer|file-explorer|nautilus|finder)/, 'File Explorer'],
      [/^(chrome|chrome-native)/, 'Chrome']
    ];

    for (const [re, name] of map) {
      if (re.test(low)) return name;
    }

    // Fallback: strip numbers, long hashes and return a prettified token
    const pretty = s
      .replace(/[-_\.]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    // if it looks like a hash or single letter, return null
    if (/^[0-9a-f]{8,}$/i.test(pretty.replace(/\s+/g, ''))) return null;
    return pretty.length > 40 ? pretty.slice(0, 40) + '…' : pretty;
  } catch (e) {
    return null;
  }
}

module.exports = { normalizeAppName };
