# LabMonitor Agent — Environment Variables Reference

All environment variables recognised by the Electron agent.  
Variables prefixed `AGENT_*`, `LABMONITOR_*`, `SFU_*`, `BACKEND_*`, or `DEVICE_*` are agent-specific.  
OS-level variables (`COMSPEC`, `SHELL`, etc.) are standard platform values read for path resolution.

---

## 1. Core / Runtime

| Variable | Default | Required | Description |
|---|---|---|---|
| `NODE_ENV` | _(none)_ | No | `development` or `production`. In production: security checks abort on failure, DevTools are blocked, debugger detection is enforced, auto-updater is enabled, and kiosk broadcast windows apply full security. In development: failures are logged but the process continues. |

## 2. Networking & Backend Connection

| Variable | Default | Required | Description |
|---|---|---|---|
| `BACKEND_URL` | `http://127.0.0.1:4000` | No | Primary backend API URL for registration, heartbeats, command polling, and broadcast checks. Falls back to stored/config/auto-discovered values. |
| `BACKEND_WS_URL` | Same as `BACKEND_URL` (http→ws) | No | Override WebSocket URL independently of the REST API URL. Converted to `ws://` or `wss://` automatically. |
| `SFU_URL` | Derived from backend URL, port `4002` | No | Mediasoup SFU server URL for consuming teacher broadcast streams. |
| `ADMIN_IP` | _(from system config)_ | No | IP address of the admin/teacher machine. Populated from system-level config (`/etc/labmonitor/config.json` or `%ProgramData%\LabMonitor\config.json`) if not set. |
| `LAB_NAME` | _(from system config)_ | No | Lab name this agent belongs to. Populated from installer config if not set. |

## 3. Device Identity & Authentication

| Variable | Default | Required | Description |
|---|---|---|---|
| `DEVICE_ID` | Falls back to `COMPUTERNAME` → `os.hostname()` | No | Explicit device identifier used when registering with the backend WebSocket. |
| `COMPUTERNAME` | _(OS-provided on Windows)_ | No | Windows machine name; fallback device ID. |
| `DEVICE_TOKEN` | _(none)_ | No | Pre-provisioned authentication token. If set, bypasses file/keychain token lookup. |
| `SESSION_SECRET` | `'dev-insecure-session-secret-change-in-production'` | **Yes (prod)** | Shared secret used to derive a legacy SHA-256 WebSocket token when no persisted device token is available. Must match the backend's `SESSION_SECRET`. |
| `DISABLE_KEYCHAIN` | `'false'` | No | When `'true'`, disables OS keychain (keytar) for token storage and falls back to `electron-store` file-based persistence. |

## 4. Timing & Intervals

| Variable | Default | Required | Description |
|---|---|---|---|
| `AGENT_HEARTBEAT_INTERVAL_MS` | `5000` (5 s) | No | Interval for sending IPC heartbeats to the watchdog process and writing the heartbeat file. |
| `AGENT_HEARTBEAT_JITTER_MS` | `2000` (2 s) | No | Random jitter added to each heartbeat cycle to prevent agent synchronisation storms. |
| `AGENT_COMMAND_POLL_INTERVAL_MS` | `5000` | No | Override the command-polling interval (ms). Controls how often the agent fetches pending commands from the backend. |
| `COMMAND_MAX_AGE_MS` | `300000` (5 min) | No | Maximum age of a command before it is considered stale and discarded. |
| `AGENT_REQUEST_TIMEOUT` | `15000` (15 s) | No | HTTP request timeout for backend API calls (registration, heartbeat, command ack, etc.). |

## 5. Security & Signatures

| Variable | Default | Required | Description |
|---|---|---|---|
| `AGENT_SIGNING_KEY` | _(none — from config)_ | **Yes (prod)** | HMAC-SHA256 key used to verify signatures on incoming command payloads. Must match the backend's `AGENT_SIGNING_KEY`. |
| `AGENT_SIGNATURE_MAX_AGE_MS` | `300000` (5 min) | No | Maximum age (ms) of a signed command before its signature is rejected as expired. |
| `LABMONITOR_SKIP_SIGNATURE_ENFORCEMENT` | _(none)_ | No | When `'true'` **and not in production/packaged builds**, skips command signature verification. For beta/CI builds only. |
| `LABMONITOR_CRITICAL_PROCESS` | _(none)_ | No | When `'true'` (Windows only), sets the agent process to RealTime priority, making it extremely difficult to kill. Use with caution. |

## 6. SFU / Broadcast

| Variable | Default | Required | Description |
|---|---|---|---|
| `SFU_FALLBACK_TIMEOUT_MS` | `15000` (15 s) | No | Time to wait for SFU connection before starting probe/fallback sequence. |
| `SFU_PROBE_ATTEMPTS` | `2` | No | Number of additional SFU probe attempts after the initial fallback timeout expires. |
| `SFU_PROBE_INTERVAL_MS` | `2000` (2 s) | No | Delay between successive SFU probe attempts. |
| `AGENT_AUTO_JOIN` | `false` | No | When `'true'`, the agent automatically joins detected broadcasts. Otherwise the persisted user setting `autoJoinBroadcast` is respected. |

## 7. Debugging & Development

| Variable | Default | Required | Description |
|---|---|---|---|
| `AGENT_DEBUG_NO_KIOSK` | _(none)_ | No | When `'1'` or `'true'`, disables kiosk/fullscreen mode on the broadcast window so developers can inspect it. |
| `AGENT_DEBUG_DEVTOOLS` | _(none)_ | No | When `'1'`, opens DevTools on the broadcast window for debugging. |
| `DISABLE_INPUT_BLOCKING` | _(none)_ | No | When `'true'`, disables global input-blocking (Escape shortcut, mouse nudging) to avoid interference during local testing. |

## 8. State & File System

| Variable | Default | Required | Description |
|---|---|---|---|
| `LABMONITOR_STATE_DIR` | `~/.labmonitor` | No | Directory for the watchdog heartbeat file and other ephemeral state. |
| `AGENT_PLATFORM` | `process.platform` | No | Override the reported platform string sent during device registration (e.g. for cross-platform testing). |

## 9. OS-Level Path Variables (read-only, platform-provided)

| Variable | Default | Used For |
|---|---|---|
| `ProgramData` | `C:\ProgramData` | Locating installer-provisioned `config.json` on Windows. |
| `COMSPEC` | `cmd.exe` | Windows default command interpreter for PTY terminal sessions. |
| `SHELL` | `/bin/bash` | Unix/macOS default shell for PTY terminal sessions. |
| `APPDATA` | `~/.config` (non-Windows) | Resolves `{APPDATA}` placeholder in file distribution target paths. |
| `PROGRAMFILES` | `/usr/local` (non-Windows) | Resolves `{PROGRAMFILES}` placeholder in file distribution target paths. |
| `PROGRAMDATA` | `/var/lib` (non-Windows) | Resolves `{PROGRAMDATA}` placeholder in file distribution target paths. |

---

**Total: 33 environment variables** (27 distinct agent-specific + 6 OS-level).

### Minimal Production `.env` Example

```bash
NODE_ENV=production
BACKEND_URL=https://labmonitor.school.edu
SESSION_SECRET=<32+ char secret matching backend>
AGENT_SIGNING_KEY=<HMAC key matching backend>
```

### Development `.env` Example

```bash
NODE_ENV=development
BACKEND_URL=http://localhost:4000
DISABLE_KEYCHAIN=true
AGENT_DEBUG_NO_KIOSK=1
AGENT_DEBUG_DEVTOOLS=1
DISABLE_INPUT_BLOCKING=true
```
