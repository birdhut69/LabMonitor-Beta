import re

# Read original file from disk
with open('main.js.bak2', 'r') as f:
    lines = f.readlines()

# Read the new distribute_file handler code from the VS Code buffer saved version
# We need to extract it and inject it into the backup
# Old code: lines 9106-9183 (1-indexed), so indices 9105-9182
# New code replaces old code

new_distribute_file_code = '''      case 'distribute_file':
        // Teacher file distribution — download file using axios (same pattern as practical_distribute_file)
        logToFile(`\\u{1F4C2} distribute_file: distributionId=${params.distributionId}, file=${params.fileName}`);
        try {
          const _distOs = require('os');
          const _distFsP = require('fs').promises;
          const _distPath = require('path');

          // Build download URL — use relative fileUrl + agent's backendUrl (like practicals)
          const _distBase = _getResolvedBackendUrl();
          const _distFileUrl = params.fileUrl || `/api/distributions/download/${params.distributionId}`;

          // Determine target directory
          const _distIsWindows = process.platform === 'win32';
          let _distTargetDir;
          if (params.destination && params.destination.path && params.destination.path !== '{DOWNLOADS}') {
            _distTargetDir = params.destination.path;
          } else {
            _distTargetDir = _distIsWindows
              ? _distPath.join(process.env.ProgramData || 'C:\\\\ProgramData', 'LabMonitor', 'Distributed_Files')
              : _distPath.join(_distOs.homedir(), 'LabMonitor', 'Distributed_Files');
          }
          await _distFsP.mkdir(_distTargetDir, { recursive: true });

          // Download file using axios (proven pattern from handlePracticalFileDownload)
          const _distAllowInsecure = store.get('allowInsecureTLS', false);
          const _distClient = createAxiosClient(_distBase, _distAllowInsecure);
          const _distToken = deviceToken || await getToken();
          if (_distToken) _distClient.defaults.headers['x-device-token'] = _distToken;

          const _distResponse = await _distClient.get(_distFileUrl, { responseType: 'arraybuffer', timeout: 120000 });
          const _distDestFile = _distPath.join(_distTargetDir, params.fileName || 'distributed_file');
          await _distFsP.writeFile(_distDestFile, Buffer.from(_distResponse.data));
          logToFile(`\\u2705 distribute_file saved to: ${_distDestFile} (${_distResponse.data.byteLength} bytes)`);

          // Auto-extract if ZIP (like practicals)
          const _distExt = _distPath.extname(_distDestFile).toLowerCase();
          if (_distExt === '.zip') {
            try {
              const { execFile: _distExecFile } = require('child_process');
              const { promisify: _distPromisify } = require('util');
              const _distExecAsync = _distPromisify(_distExecFile);
              if (_distIsWindows) {
                await _distExecAsync('powershell', [
                  '-NoProfile', '-Command',
                  `Expand-Archive -Path '${_distDestFile}' -DestinationPath '${_distTargetDir}' -Force`
                ], { timeout: 60000 });
              } else {
                await _distExecAsync('unzip', ['-o', _distDestFile, '-d', _distTargetDir], { timeout: 60000 });
              }
              logToFile(`\\u{1F4E6} distribute_file: extracted zip to: ${_distTargetDir}`);
            } catch (_extractErr) {
              logToFile(`\\u26A0\\uFE0F distribute_file: auto-extract failed (file still available): ${_extractErr.message}`);
            }
          }

          // Execute after transfer if configured
          if (params.destination && params.destination.execute) {
            try {
              const { execFile: _execFile2 } = require('child_process');
              _execFile2(_distDestFile, params.destination.executeArgs || [], { timeout: 30000 }, (err) => {
                if (err) logToFile(`distribute_file: execute after transfer failed: ${err.message}`);
              });
            } catch (_) {}
          }

          // Send success ack to backend
          try {
            const _distAckClient = createAxiosClient(_distBase, _distAllowInsecure);
            const _distAckToken = deviceToken || await getToken();
            if (_distAckToken) _distAckClient.defaults.headers['x-device-token'] = _distAckToken;
            await _distAckClient.post('/api/distributions/webhook/ack', {
              distributionId: params.distributionId,
              deviceId: deviceId,
              success: true,
              error: null
            });
            logToFile('distribute_file: success ack sent to backend');
          } catch (ackErr) {
            logToFile('distribute_file: failed to send ack: ' + String(ackErr));
          }

          // Show notification
          try {
            const { Notification: _DistNotification } = require('electron');
            if (_DistNotification.isSupported()) {
              new _DistNotification({
                title: 'File Received',
                body: `File "${params.fileName}" has been downloaded to ${_distTargetDir}`
              }).show();
            }
          } catch (_) {}

        } catch (distErr) {
          logToFile(`distribute_file error: ${distErr.message}`);
          // Send failure ack
          try {
            const _failBase = _getResolvedBackendUrl();
            const _failClient = createAxiosClient(_failBase, store.get('allowInsecureTLS', false));
            const _failToken = deviceToken || await getToken();
            if (_failToken) _failClient.defaults.headers['x-device-token'] = _failToken;
            await _failClient.post('/api/distributions/webhook/ack', {
              distributionId: params.distributionId,
              deviceId: deviceId,
              success: false,
              error: distErr.message
            });
          } catch (_) {}
        }
        break;

'''

# Replace old distribute_file case (lines 9106-9183) with new code
new_lines = lines[:9105] + [new_distribute_file_code] + lines[9183:]

# Join and apply sudo -n fix
content = ''.join(new_lines)
content = re.sub(r'sudo (?!-n )', 'sudo -n ', content)

with open('main.js.new', 'w') as f:
    f.write(content)

# Verify
with open('main.js.new', 'r') as f:
    result = f.read()

print('sudo -n count:', result.count('sudo -n'))
print('FileDistributionHandler count:', result.count('FileDistributionHandler'))
print('createAxiosClient in distribute_file:', 'createAxiosClient(_distBase' in result)
print('Done')
