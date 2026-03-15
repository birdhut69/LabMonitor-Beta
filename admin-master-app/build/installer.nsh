; NSIS Custom Installer Script for Icywall LockStep
; This file is included by electron-builder during NSIS packaging

!macro customHeader
  !system "echo 'Building Icywall LockStep installer...'"
!macroend

!macro preInit
  ; Admin privileges handled by electron-builder (requestedExecutionLevel in package.json)
!macroend

!macro customInit
  ; Check if another instance of the installer is already running
  System::Call 'kernel32::CreateMutex(i 0, i 0, t "IcywallLockStepInstaller") ?e'
  Pop $R0
  StrCmp $R0 0 +3
    MessageBox MB_OK|MB_ICONEXCLAMATION "The Icywall LockStep installer is already running."
    Abort
!macroend

!macro customInstall
  ; Install Visual C++ Redistributable (required for mediasoup-worker.exe)
  ; Check if VC++ Runtime is already installed by looking for vcruntime140.dll
  IfFileExists "$SYSDIR\vcruntime140.dll" vcredist_done
    ; Try to install bundled VC++ Redistributable silently
    IfFileExists "$INSTDIR\resources\portable\vc_redist.x64.exe" 0 vcredist_done
      DetailPrint "Installing Visual C++ Redistributable..."
      nsExec::ExecToLog '"$INSTDIR\resources\portable\vc_redist.x64.exe" /install /quiet /norestart'
  vcredist_done:

  ; Create firewall rules for backend and SFU ports
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Icywall LockStep Backend" dir=in action=allow protocol=TCP localport=4000'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Icywall LockStep SFU" dir=in action=allow protocol=TCP localport=4002'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="Icywall LockStep Agent Server" dir=in action=allow protocol=TCP localport=4010'

  ; Write install path to registry for agent discovery
  WriteRegStr HKLM "SOFTWARE\Icywall\LockStep" "InstallPath" "$INSTDIR"
  WriteRegStr HKLM "SOFTWARE\Icywall\LockStep" "Version" "${VERSION}"
!macroend

!macro customUnInstall
  ; Remove firewall rules
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Icywall LockStep Backend"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Icywall LockStep SFU"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="Icywall LockStep Agent Server"'

  ; Remove registry entries
  DeleteRegKey HKLM "SOFTWARE\Icywall\LockStep"

  ; Stop and remove Windows services if installed
  nsExec::ExecToLog 'sc stop LabMonitorBackend'
  nsExec::ExecToLog 'sc stop LabMonitorSFU'
  nsExec::ExecToLog 'sc delete LabMonitorBackend'
  nsExec::ExecToLog 'sc delete LabMonitorSFU'
!macroend
