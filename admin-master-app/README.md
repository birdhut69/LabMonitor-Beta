# LabMonitor Admin Master

A production-ready Windows desktop app that packages and orchestrates the entire LabMonitor stack — **frontend dashboard, backend API, SFU broadcast server** — in a single installer with zero manual terminal steps.

## Architecture

```
┌─────────────────────────────────────────────────────────┐
│                 Electron Main Process                   │
│                                                         │
│  ┌──────────────────┐  ┌──────────────────────────────┐ │
│  │  ProcessManager   │  │      HealthMonitor           │ │
│  │                   │  │  polls /health every 10s     │ │
│  │  ┌─────────────┐  │  │  → degrades after 3 misses  │ │
│  │  │ Backend     │  │  │  → recovers after 2 passes  │ │
│  │  │ :4000       │  │  └──────────────────────────────┘ │
│  │  │ child proc  │  │                                   │
│  │  └─────────────┘  │  ┌──────────────────────────────┐ │
│  │  ┌─────────────┐  │  │     AgentDistributor         │ │
│  │  │ SFU         │  │  │  serves installers on :4010  │ │
│  │  │ :4002       │  │  │  QR code generation          │ │
│  │  │ child proc  │  │  └──────────────────────────────┘ │
│  │  └─────────────┘  │                                   │
│  └──────────────────┘  ┌──────────────────────────────┐   │
│                        │       Bootstrap              │   │
│  ┌──────────────┐      │  Node/MongoDB/port detection │   │
│  │ Tray Icon    │      │  .env auto-generation        │   │
│  │ context menu │      │  admin seed                  │   │
│  └──────────────┘      └──────────────────────────────┘   │
│                                                           │
│  ┌─────────────────────────────────────────────────────┐  │
│  │                BrowserWindow (sandbox)               │  │
│  │  contextIsolation: true │ nodeIntegration: false     │  │
│  │  CSP headers │ navigation-restricted                 │  │
│  │                                                       │  │
│  │  ┌─────────────────────────────────────────────────┐  │  │
│  │  │               Renderer (index.html)             │  │  │
│  │  │  System Status │ Dashboard │ Logs │ Agent Setup │  │  │
│  │  │  Setup Wizard (first-run overlay)               │  │  │
│  │  └────────────────── IPC bridge ──────────────────┘  │  │
│  └─────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────┘
```

## Quick Start (Development)

```bash
cd admin-master-app

# Install dependencies
npm install

# Run in development mode
npm run dev

# Run tests
npm test
```

## First-Run Setup Flow

1. **Launch** → App detects first run (no `setupComplete` in electron-store)
2. **Setup Wizard opens** → Checks prerequisites:
   - Node.js ≥ 18 ✓
   - MongoDB connectivity ✓ / ✗
   - Port 4000 & 4002 availability
   - LAN network interfaces
3. **Configure** → Lab name, ports, MongoDB URI
4. **Start** → Auto-generates `.env` with cryptographic secrets, installs backend deps if needed, starts backend + SFU, seeds admin user
5. **Dashboard** → Redirects to System Status panel

## File Structure

```
admin-master-app/
├── package.json              # Electron + electron-builder config
├── jest.config.js            # Test configuration
├── build/
│   └── installer.nsh         # NSIS Windows Firewall rules
├── src/
│   ├── main/
│   │   ├── main.js           # Electron entry: window, tray, IPC, lifecycle
│   │   ├── preload.js        # Strict IPC allowlist bridge
│   │   ├── processManager.js # Child process orchestration + state machine
│   │   ├── healthMonitor.js  # Polling /health endpoints
│   │   ├── bootstrap.js      # First-run checks, .env generation, seeding
│   │   ├── agentDistributor.js # HTTP server for agent installer + QR
│   │   ├── diagnostics.js    # ZIP export with secret scrubbing
│   │   └── logger.js         # Structured logging + ring buffer
│   ├── renderer/
│   │   └── index.html        # Full admin UI (status, logs, wizard, agents)
│   └── assets/               # Icons (place icon.png/icon.ico here)
└── test/
    ├── processManager.test.js # Port utils, state machine, backoff
    ├── healthMonitor.test.js  # Monitor lifecycle, event emission
    ├── bootstrap.test.js      # Prereq checks, secret generation
    ├── logger.test.js         # Ring buffer, level filtering
    ├── diagnostics.test.js    # Secret scrubbing
    ├── preload.test.js        # Channel allowlist validation
    └── integration.test.js    # Module loading, file structure, security
```

## Security Baseline

| Feature | Implementation |
|---------|---------------|
| Context Isolation | `contextIsolation: true` in BrowserWindow |
| Sandbox | `sandbox: true` — renderer cannot access Node |
| Node Integration | `nodeIntegration: false` |
| IPC Allowlist | Only 19 invoke + 4 event channels exposed |
| CSP Headers | Set via `session.webRequest.onHeadersReceived` |
| Navigation Guard | `will-navigate` blocks external URLs |
| New Window Block | `setWindowOpenHandler` → deny + openExternal |
| Secret Scrubbing | Diagnostics export redacts JWT, keys, tokens |
| Secure Storage | `electron-store` for config (OS-level encryption) |
| Open External | Only allows `http://` and `https://` URLs |
| Single Instance | `app.requestSingleInstanceLock()` |
| V8 Heap Cap | `--max-old-space-size=512` prevents memory bloat |

## Service Management

### State Machine

```
stopped → starting → running ↔ degraded
                ↓          ↓
              crash → recovering → starting (with exponential backoff)
                              ↓
                       stopped (after MAX_RESTART_ATTEMPTS)
```

- **Backoff**: 1s → 2s → 4s → 8s → ... → 60s max
- **Max restarts**: 10 before giving up
- **Startup grace**: 8 seconds before first health check
- **Health polling**: 10s (normal), 3s (when degraded)
- **Port fallback**: Auto-finds next available port if configured port is occupied

### Controls

- **Start All** — starts backend then SFU
- **Stop All** — kills process trees via `tree-kill`
- **Restart** — stop + reset counter + start
- Per-service restart buttons in the UI

## Agent Distribution

- Serves agent installer files on port **4010**
- Generates QR codes pointing to `http://<LAN_IP>:4000`
- Landing page lists available downloads (`.exe`, `.msi`, `.dmg`, `.AppImage`)
- Place built agent installers in `labmonitor-agent-app/release/`

## Packaging

### Build Modes

#### 1. Full-Pack Build (Recommended for Deployment)

Produces a **completely self-contained installer**. The target Windows machine needs **only MongoDB** — no Node.js, npm, or build tools required.

```bash
# NSIS installer (recommended)
npm run build:full

# Portable executable (single .exe, no install needed)
npm run build:full:portable
```

**What it does** (automated 6-step pipeline):
1. Installs backend production dependencies (`npm ci --omit=dev`)
2. Installs frontend dependencies (`npm ci`)
3. Builds frontend dashboard (`vite build`)
4. Copies frontend dist into admin-master-app
5. Installs admin-master-app dependencies
6. Runs electron-builder → produces installer in `release/`

**On the target admin machine:**
- Double-click the installer → it deploys everything
- The app uses Electron's bundled Node.js to run backend + SFU
- No `npm install`, no `vite build`, no terminal needed
- Only prerequisite: **MongoDB** (setup wizard shows download link)

**Environment overrides:**
```bash
SKIP_BACKEND_DEPS=1 npm run build:full    # Skip backend npm install if already done
SKIP_FRONTEND_BUILD=1 npm run build:full  # Skip frontend build if dist/ exists
```

#### 2. Development Build (for testing)

```bash
# Build frontend first (copies dist into admin-master-app)
npm run build:frontend

# Pack (unpacked dir for testing)
npm run pack

# Build NSIS installer
npm run dist:win

# Build portable executable
npm run dist:portable
```

### NSIS Installer Features

- Per-machine install (requires admin)
- Custom install directory
- Auto-creates Windows Firewall rules:
  - TCP 4000 (Backend API)
  - TCP 4002 (SFU)
  - TCP 4010 (Agent Distribution)
  - UDP 10000-10100 (SFU RTC media)
- Firewall rules auto-removed on uninstall
- Desktop + Start Menu shortcuts
- Run after install option

## Logging & Diagnostics

### Logging
- Structured JSON logs with daily rotation (7-day retention)
- Ring buffer (2000 entries) for real-time log viewing in UI
- Child process stdout/stderr captured and tagged by component
- Log levels: error, warn, info, debug

### Diagnostics Export
Creates a ZIP containing:
- `system-info.json` — OS, CPU, memory, network interfaces
- `service-status.json` — current service states
- `health-status.json` — last health check results
- `recent-logs.json` — ring buffer contents
- `logs/*.log` — log files (secrets scrubbed)
- `backend-env-scrubbed.txt` — .env with secrets redacted
- `backend-package.json` — version info

## Troubleshooting

| Issue | Solution |
|-------|----------|
| "Port 4000 in use" | ProcessManager auto-finds next port. Or stop the conflicting process. |
| "MongoDB NOT AVAILABLE" | Install MongoDB and ensure `mongod` is running on port 27017. |
| Backend shows "degraded" | Check logs for connection errors. May be MongoDB down. |
| SFU won't start | Ensure ports 10000-10100 UDP are not blocked by firewall. |
| Max restarts reached | Service stopped after 10 crashes. Check logs, fix issue, click Start All. |
| White screen in Dashboard tab | Backend may still be starting. Wait 10s and refresh. |
| Agent QR code empty | Agent distributor needs port 4010 available. |

## Testing

```bash
# All tests
npm test

# With coverage
npx jest --coverage

# Single test file
npx jest test/processManager.test.js
```

**Test suite**: 54 tests across 7 files covering:
- Port utilities (availability, fallback, exhaustion)
- Service state machine transitions
- Exponential backoff calculation
- Health monitor lifecycle
- Bootstrap prerequisite checks
- Logger ring buffer and filtering
- Secret scrubbing in diagnostics
- IPC channel allowlist validation
- Module loading integration
- File structure verification
- Security baseline assertions
