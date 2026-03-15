# Admin App - Port Management & Service Recovery

## Overview

The Icywall LockStep Admin App (`admin-master-app/`) includes **built-in port conflict detection and automatic recovery**. When starting backend or SFU services, if the required ports are already in use, the admin app will:

1. ✅ Detect port conflicts
2. ✅ Automatically kill existing processes  
3. ✅ Verify port is freed
4. ✅ Start the service on the desired port
5. ✅ Keep services running with automatic restart on crash

## How It Works

### Port Conflict Detection Flow

**File**: [`admin-master-app/src/main/processManager.js`](admin-master-app/src/main/processManager.js)

```javascript
// Lines 397-425: Service.start() method
async start() {
  // 1. Check if port is available
  const available = await isPortAvailable(this.port);
  
  if (!available) {
    log.warn(`[${this.name}] Port ${this.port} in use — killing existing process`);
    
    // 2. Kill the process using that port
    const killed = await killProcessOnPort(this.port);
    
    if (killed) {
      // 3. Verify port is now free
      const nowFree = await isPortAvailable(this.port);
      if (!nowFree) {
        log.error(`Port still in use after kill`);
        return;
      }
      log.info(`Port freed successfully`);
    }
  }
  
  // 4. Proceed with service spawn
  this._spawn();
}
```

### Port Detection Methods

#### **Windows** (netstat)
```javascript
// Uses: netstat -ano | findstr ":PORT"
// Finds LISTENING lines and extracts the PID
netstat -ano | findstr ":4000"
// TCP    0.0.0.0:4000    0.0.0.0:0    LISTENING    12345
```

#### **macOS/Linux** (lsof)
```javascript
// Uses: lsof -ti :PORT
// Returns the PID directly
lsof -ti :4000
// 12345
```

### Kill Mechanism

```javascript
// Force kill the process (SIGKILL)
process.kill(pid, 'SIGKILL');

// Wait 1 second for OS to release the port
await new Promise((r) => setTimeout(r, 1000));
```

## Default Ports

| Service | Port | Purpose | Config |
|---------|------|---------|--------|
| **Backend** | 4000 | Express HTTP API | `DEFAULTS.BACKEND_PORT` |
| **SFU** | 4002 | Mediasoup broadcast | `DEFAULTS.SFU_PORT` |
| **RTC** | 10000-10100 | WebRTC media ports | SFU config |

**File**: [admin-master-app/src/main/processManager.js:43-50](admin-master-app/src/main/processManager.js#L43-L50)

```javascript
const DEFAULTS = {
  BACKEND_PORT: 4000,
  SFU_PORT: 4002,
  MAX_RESTART_ATTEMPTS: 10,
  INITIAL_BACKOFF_MS: 1000,
  MAX_BACKOFF_MS: 60000,
  STARTUP_GRACE_MS: 30000,
};
```

## Service Recovery

### Exponential Backoff Restart Strategy

When a service crashes, the admin app restarts it with exponential backoff:

```
Attempt 1: Wait 1s
Attempt 2: Wait 2s
Attempt 3: Wait 4s
...up to...
Attempt N: Wait up to 60s
```

**Max attempts**: 10 restart cycles

**File**: [admin-master-app/src/main/processManager.js:470-500](admin-master-app/src/main/processManager.js#L470-L500)

### Service States

```
┌─────────┬──────────┬─────────┬────────────┐
│ STOPPED │ STARTING │ RUNNING │ DEGRADED   │
└────┬────┴──────────┴────┬────┴──────┬─────┘
     │                   │           │
     │                   ▼           │
     │              (crash)          │
     │                   │           │
     │                   ▼           │
     └──► CRASH ◄──► RECOVERING ◄──┘
           │  ▲
           │  │
           └──┘ (retry with backoff)
```

## Log Output Examples

### Successful Auto-Recovery

```log
[2026-03-12T19:48:07.762Z] [INFO] [ProcessManager] [Backend] stopped → starting
[2026-03-12T19:48:07.762Z] [INFO] [ProcessManager] [Backend] Spawning on port 4000
[2026-03-12T19:48:08.144Z] [WARN] [Backend] ⚠️  WARNINGS: SFU_URL not configured
[2026-03-12T19:48:08.272Z] [WARN] [ProcessManager] [Backend] Exited { code: 1, restarts: 0 }
[2026-03-12T19:48:08.279Z] [INFO] [ProcessManager] [Backend] crash → recovering
[2026-03-12T19:48:08.279Z] [INFO] [ProcessManager] [Backend] Restarting in 1000ms (attempt 1)
[2026-03-12T19:48:09.285Z] [INFO] [ProcessManager] [Backend] recovering → starting
```

### Port Conflict Detection

```log
[2026-03-12T19:48:15.000Z] [WARN] [ProcessManager] [Backend] Port 4000 in use — killing existing process
[2026-03-12T19:48:15.050Z] [INFO] [ProcessManager] Killing PID 12345 occupying port 4000
[2026-03-12T19:48:15.200Z] [INFO] [ProcessManager] [Backend] Port 4000 freed successfully
[2026-03-12T19:48:15.300Z] [INFO] [ProcessManager] [Backend] Spawning on port 4000
```

## Implementation Details in Admin App

### Key Methods (ProcessManager)

#### `isPortAvailable(port)` - Line 170
```javascript
function isPortAvailable(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => { srv.close(); resolve(true); });
    srv.listen(port, '0.0.0.0');
  });
}
```

#### `killProcessOnPort(port)` - Line 193
```javascript
async function killProcessOnPort(port) {
  try {
    let pid;
    if (process.platform === 'win32') {
      const out = execSync(`netstat -ano | findstr ":${port}"`);
      // Parse LISTENING line to extract PID
      pid = parseInt(parts[parts.length - 1], 10);
    } else {
      const out = execSync(`lsof -ti :${port}`);
      pid = parseInt(out.split('\n')[0], 10);
    }
    
    if (!pid) return false;
    
    process.kill(pid, 'SIGKILL');
    await new Promise((r) => setTimeout(r, 1000)); // Wait for port release
    return true;
  } catch {
    return false;
  }
}
```

#### `Service.start()` - Line 397
```javascript
async start() {
  // Check and clear port if needed
  const available = await isPortAvailable(this.port);
  if (!available) {
    const killed = await killProcessOnPort(this.port);
    if (!killed) {
      // Fail gracefully
      this._setState(STATE.STOPPED);
      return;
    }
  }
  
  // Spawn the process
  this._spawn();
}
```

## Testing Port Conflict Resolution

### Manual Test: Verify Port Conflict Handling

```bash
# 1. Start the admin app (which starts backend on port 4000)
cd admin-master-app
npm start

# 2. In another terminal, occupy port 4000
node -e "require('http').createServer().listen(4000)"

# 3. Kill the backend from admin app (e.g., via UI)
# 4. Admin app should:
#    - Detect port 4000 is in use
#    - Kill the manual node process
#    - Start backend successfully on port 4000
```

### Logs to Expect

```
[ProcessManager] [Backend] Port 4000 in use — killing existing process
[ProcessManager] Killing PID <PID> occupying port 4000
[ProcessManager] [Backend] Port 4000 freed successfully
[ProcessManager] [Backend] Spawning on port 4000
[Backend] LabMonitor backend running on 0.0.0.0:4000
```

## Health Monitoring Integration

The admin app also runs a **HealthMonitor** that polls services every 5 seconds:

**File**: [`admin-master-app/src/main/healthMonitor.js`](admin-master-app/src/main/healthMonitor.js)

- Checks HTTP endpoints: `/health`, `/health/ready`, `/health/live`
- Detects hangs, crashes, or degraded state
- Triggers automatic recovery if needed
- Reports status to renderer (UI)

## Troubleshooting

### "Port still in use after kill"

**Cause**: Process didn't respond to SIGKILL or OS is slow releasing port

**Resolution**:
1. Check for zombie processes: `ps aux | grep node`
2. Manually kill stubborn processes: `sudo kill -9 <PID>`
3. Check port with: `netstat -tunap | grep 4000` (Linux) or `netstat -ano | findstr :4000` (Windows)
4. Restart admin app

### "No available port found in range"

**Cause**: Multiple services crashing repeatedly, all fallback ports occupied

**Resolution**:
1. Increase port range in `processManager.js`
2. Or manually free ports and restart admin app

## Security Implications

### Port Exposure
- Backend (4000): Accessible on LAN for agent connections
- SFU (4002): Accessible for broadcast streaming
- Admin (Electron): Local-only window

### CORS Protection
All cross-origin requests validated via `ALLOWED_ORIGINS` env var

### Firewall Recommendations

**Production Deployment**:
- Restrict port 4000 to Lab Network only
- Use VPN or reverse proxy for external access
- Backend should NOT be exposed to the internet
- Use HTTPS with properly signed certificates

## Environment Variables

The admin app auto-generates critical env vars in `backend/.env`:

```bash
NODE_ENV=production
PORT=4000
SFU_PORT=4002
JWT_SECRET=<random 48-byte hex>
SESSION_SECRET=<random 32-byte hex>
MONGODB_URI=mongodb://localhost:27017/labmonitor
ALLOWED_ORIGINS=http://localhost:4000,http://127.0.0.1:4000,http://192.168.1.3:4000
```

**File**: [admin-master-app/src/main/processManager.js:260-310](admin-master-app/src/main/processManager.js#L260-L310)

## Summary

| Feature | Status | Details |
|---------|--------|---------|
| **Port Conflict Detection** | ✅ Implemented | Auto-detects in-use ports |
| **Automatic Kill** | ✅ Implemented | Kills blocking processes |
| **Service Restart** | ✅ Implemented | Exponential backoff, max 10 attempts |
| **Health Monitoring** | ✅ Implemented | 5-second polling, auto-recovery |
| **Port Fallback** | ✅ Available | `findAvailablePort()` method |
| **Cross-Platform** | ✅ Supported | Windows (netstat), macOS/Linux (lsof) |
| **Logs** | ✅ Detailed | Full tracing of port conflicts & kills |

The admin app is **production-ready** for port management with zero manual intervention required.
