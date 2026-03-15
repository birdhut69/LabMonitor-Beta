import re
with open('main.js', 'r') as f:
    content = f.read()
old = r"ipcMain\.on\('broadcast-ended'.*?\n\}\);"
new = '''ipcMain.on('broadcast-ended', (event, data) => {
  try {
    const reason = (data && data.reason) || 'unknown';
    logToFile(`📴 Broadcast ended from renderer, reason: ${reason}`);
    stopBroadcast();
    if (reason === 'pin-exit') {
      _exitedViaPIN = true;
      logToFile('User exited broadcast with correct PIN - blocking auto-reconnect');
    } else {
      currentBroadcastSession = null;
    }
  } catch (e) {
    logToFile('Error handling broadcast-ended IPC: ' + String(e));
  }
});'''
content = re.sub(old, new, content, flags=re.DOTALL)
with open('main.js', 'w') as f:
    f.write(content)
print("Done")
