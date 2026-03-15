# Building Windows and Linux installers (local VMs)

This document explains how to build the Windows and Linux installers locally inside your prepared VMs.

Prerequisites
- Node.js (v16/18 recommended) and `npm` installed in the VM
- `git` and repository checked out inside the VM
- For Windows builds: use a Windows VM (you said you already have one). For Linux builds: use your Kali VM.
- Ensure `labmonitor-agent-app/build/` contains the icon files (`icon.png` / `logo.ico` / `icon.ico`).

Windows (PowerShell)

1. Open PowerShell in the VM and navigate to the project folder containing `labmonitor-agent-app`.

```powershell
cd 'C:\path\to\labmonitor-agent-app'
npm ci
# Build Windows installer (NSIS by default)
npm run build:win
```

2. Output artifacts will be in `labmonitor-agent-app\\dist\\` (NSIS installer, portable, or zip depending on `package.json` configuration).

Notes for Windows:
- If you want portable (no installer) set `--config.win.target=portable` or run `npm run build:win-portable`.
- Code signing on Windows requires a code signing certificate; unsigned installers are usable for testing.

Linux (Kali)

1. Open a terminal in your Kali VM and navigate to the project folder.

```bash
cd /path/to/labmonitor-agent-app
npm ci
# Build Linux artifacts (AppImage, deb, rpm depending on package.json targets)
npm run build:linux
```

2. Output artifacts will be in `labmonitor-agent-app/dist/`.

Notes for Linux:
- Building AppImage or deb may require extra tooling on some distros; GitHub Actions uses a prepared runner and typically works without additions.

Using GitHub Actions (recommended for cross-platform builds)

- I added a workflow at `.github/workflows/build-electron.yml` which builds Windows on `windows-latest` and Linux on `ubuntu-latest` and uploads the build artifacts.
- To run it: push your branch and trigger the workflow via the Actions tab (or run it manually with `workflow_dispatch`).

If you want, I can:
- Prepare a PR and trigger the workflow for you (I cannot run Actions from here without pushing). 
- Help debug any build errors you encounter in your VM — paste the logs and I'll triage.
