@echo off
:: ============================================================================
:: icywall-open.bat — Open the Icywall LockStep Agent settings window
::
:: Usage (from any terminal or Run dialog):
::   icywall-open              → Open agent settings window
::   icywall-open --setup      → Open setup wizard (configure backend IP)
::   icywall-open --show       → Same as no args
::
:: The installer places this script in the agent installation directory and
:: adds that directory to the system PATH so you can run it from anywhere.
:: ============================================================================

setlocal EnableDelayedExpansion

:: ── Locate the agent EXE ──────────────────────────────────────────────────
set "AGENT_EXE="

:: 1) Check alongside this script (installed in the same directory)
set "SCRIPT_DIR=%~dp0"
if exist "%SCRIPT_DIR%Icywall LockStep Agent.exe" (
    set "AGENT_EXE=%SCRIPT_DIR%Icywall LockStep Agent.exe"
    goto :found
)

:: 2) Common installation paths
for %%P in (
    "%ProgramFiles%\Icywall LockStep Agent\Icywall LockStep Agent.exe"
    "%ProgramFiles(x86)%\Icywall LockStep Agent\Icywall LockStep Agent.exe"
    "C:\Program Files\Icywall LockStep Agent\Icywall LockStep Agent.exe"
    "C:\Icywall LockStep Agent\Icywall LockStep Agent.exe"
) do (
    if exist %%P (
        set "AGENT_EXE=%%~P"
        goto :found
    )
)

:: 3) Try registry lookup
for /f "tokens=2*" %%A in (
    'reg query "HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\IcywallLockStepAgent" /v InstallLocation 2^>nul'
) do (
    if exist "%%B\Icywall LockStep Agent.exe" (
        set "AGENT_EXE=%%B\Icywall LockStep Agent.exe"
        goto :found
    )
)

echo [icywall-open] ERROR: Could not find Icywall LockStep Agent.exe
echo Please reinstall the agent or run from the installation directory.
exit /b 1

:found
:: ── Build args ────────────────────────────────────────────────────────────
set "EXTRA_ARGS=--open-ui"
if /i "%~1"=="--setup"  set "EXTRA_ARGS=--open-ui --setup"
if /i "%~1"=="--show"   set "EXTRA_ARGS=--open-ui"

echo [icywall-open] Launching: "%AGENT_EXE%" %EXTRA_ARGS%
start "" "%AGENT_EXE%" %EXTRA_ARGS%

timeout /t 2 /nobreak >nul
exit /b 0


setlocal EnableDelayedExpansion

:: ── Locate the agent EXE ──────────────────────────────────────────────────
set "AGENT_EXE="

:: 1) Check alongside this script (installed in the same directory)
set "SCRIPT_DIR=%~dp0"
if exist "%SCRIPT_DIR%Icywall LockStep Agent.exe" (
    set "AGENT_EXE=%SCRIPT_DIR%Icywall LockStep Agent.exe"
    goto :found
)

:: 2) Common installation paths
for %%P in (
    "%ProgramFiles%\Icywall LockStep Agent\Icywall LockStep Agent.exe"
    "%ProgramFiles(x86)%\Icywall LockStep Agent\Icywall LockStep Agent.exe"
    "C:\Program Files\Icywall LockStep Agent\Icywall LockStep Agent.exe"
    "C:\Icywall LockStep Agent\Icywall LockStep Agent.exe"
) do (
    if exist %%P (
        set "AGENT_EXE=%%~P"
        goto :found
    )
)

:: 3) Try registry lookup
for /f "tokens=2*" %%A in (
    'reg query "HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall\IcywallLockStepAgent" /v InstallLocation 2^>nul'
) do (
    if exist "%%B\Icywall LockStep Agent.exe" (
        set "AGENT_EXE=%%B\Icywall LockStep Agent.exe"
        goto :found
    )
)

echo [icywall-open] ERROR: Could not find Icywall LockStep Agent.exe
echo Please reinstall the agent or run from the installation directory.
exit /b 1

:found
:: ── Launch the agent with --open-ui flag ─────────────────────────────────
:: --open-ui tells the running instance (via second-instance event) or a fresh
:: instance to show the settings/admin window instead of staying in the tray.

set "EXTRA_ARGS=--open-ui"
if /i "%~1"=="--setup" set "EXTRA_ARGS=--open-ui --setup"
if /i "%~1"=="--show"  set "EXTRA_ARGS=--open-ui"

echo [icywall-open] Launching: "%AGENT_EXE%" %EXTRA_ARGS%
start "" "%AGENT_EXE%" %EXTRA_ARGS%

:: Brief pause so the window has time to appear before the terminal closes
timeout /t 2 /nobreak >nul
exit /b 0
