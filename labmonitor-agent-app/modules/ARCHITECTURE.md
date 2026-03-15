/**
 * Agent Module Architecture
 * 
 * This file documents the module split plan for main.js (8,713 lines).
 * Migration is progressive — modules are extracted one at a time and
 * wired back into main.js via the shared AgentContext.
 * 
 * ## Current Module Status
 * 
 * | Module              | Status      | Lines | Notes |
 * |---------------------|-------------|-------|-------|
 * | modules/index.js    | ✅ Created  |   ~30 | Barrel export + AgentContext factory |
 * | modules/security.js | ✅ Created  |  ~120 | CSP, devtools blocking, navigation guards, debugger detection, path validation |
 * | modules/updates.js  | ✅ Created  |   ~80 | Auto-updater setup & IPC handlers |
 * | modules/monitoring.js | ✅ Created | ~100 | CPU/memory/disk/network data gathering |
 * | modules/commands.js | ⬜ Planned  | ~2500 | Command dispatch, process kill/block, screenshot, lock, shutdown |
 * | modules/broadcast.js| ⬜ Planned  |  ~800 | Screen sharing, SFU proxy, broadcast IPC |
 * | modules/networking.js| ⬜ Planned |  ~500 | Socket connect/reconnect, heartbeat, enrollment |
 * | modules/examMode.js | ⬜ Planned  |  ~900 | Exam mode start/stop, timer, restrictions |
 * | modules/mcqTests.js | ⬜ Planned  |  ~400 | MCQ test IPC handlers and state |
 * | modules/practical.js| ⬜ Planned  |  ~300 | Practical exam platform helpers |
 * | modules/windows.js  | ⬜ Planned  |  ~600 | BrowserWindow creation, tray, setup wizard |
 * | modules/config.js   | ⬜ Planned  |  ~500 | Config loading, electron-store, service install |
 * | modules/adminAuth.js| ⬜ Planned  |  ~250 | Admin login, session management, remote stop |
 * 
 * ## Migration Pattern
 * 
 * 1. Create module file in modules/ with `init(ctx)` entry point
 * 2. Move functions from main.js into the module
 * 3. Replace references in main.js with `require('./modules/xxx')`
 * 4. Wire up in main.js: `xxxModule.init(agentContext)`
 * 5. Test the agent manually (Electron doesn't have automated test infra yet)
 * 
 * ## Shared State (AgentContext)
 * 
 * All modules receive an `agentContext` object with:
 * - app, BrowserWindow, ipcMain, dialog, shell, session (Electron APIs)
 * - mainWindow, setupWizardWindow (window references)
 * - config, store (configuration)
 * - socketService (networking)
 * - logToFile (logging utility)
 * - Various shared flags (isConnected, examModeActive, etc.)
 */
