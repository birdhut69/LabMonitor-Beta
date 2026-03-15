LabMonitor Agent — Windows Build & Service Testing

This document describes how to build the Windows installer and test the "Install Service" / "Remove Service" UI features.

Prerequisites (on Windows machine or Windows CI runner):
- Node.js 18+ (LTS recommended)
- yarn or npm
- Python & Visual Studio Build Tools (for native modules like keytar/sharp) — see README for dependency build hints
- electron-builder prerequisites: wine is NOT required if building on native Windows

Quick build (on Windows):

1. Install dependencies

```powershell
cd \path\to\labmonitor-agent-app
npm ci
```

2. (Optional) Rebuild native modules

```powershell
npx electron-rebuild -f -w keytar
```

3. Build installer (NSIS) — requires admin to create installer but not to run

```powershell
npm run build:win
```

4. Run installer on a target Windows machine (right-click → Run as administrator). During install choose "Install as Windows Service" if prompted.

Manual UI test (development):

If you want to test the UI-driven install/uninstall flow without building the installer, run the app in development mode on Windows and use the Settings → Service section.

1. Start the app in dev mode

```powershell
cd \path\to\labmonitor-agent-app
npm install
npm start
```

2. Open the App UI and unlock Settings (admin password may be required)
3. In Settings → Service:
   - Click "Install Service" to run the packaged `installService()` flow. The renderer sends `install-service` IPC to main.
   - Click "Remove Service" to run the packaged `uninstallService()` flow.

Notes and caveats:
- The actual service installation on Windows uses multiple strategies in `main.js`:
  - Preferred: create a scheduled task + registry startup entry (robust across user sessions)
  - The NSIS installer script (`scripts/installer-windows.nsi`) will also create an `sc` service during installation if selected.
  - The node-windows approach was removed in favor of the cross-platform install paths that write scheduled tasks / registry entries so the app can be installed both via installer and UI.
- Building the NSIS installer with `electron-builder` will include `node_modules` as configured in `package.json`.
- To test on a VM, use a fresh Windows 10/11 VM, copy the installer and run as admin.

Troubleshooting:
- If service install fails due to permissions, ensure the installer or the user action is run elevated.
- If scheduled task exists but doesn't start the app, check Task Scheduler history and the `start-agent.bat` created in the user's AppData folder.
- If packaged app can't find a native module at runtime, ensure `npm ci` and `npx electron-rebuild` were run on the target platform prior to packaging.

If you'd like, I can prepare a Windows GitHub Actions workflow to build the NSIS installer in CI and run basic smoke checks on the produced artifact.
