; NSIS Installer Script - Icywall LockStep Agent
; Uses electron-builder macro hooks for proper lifecycle integration.
; customInit  → runs BEFORE file extraction (kills old processes)
; customInstall → runs AFTER file extraction (installs service)
; customUnInstall → runs during uninstall

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"

; Windows message constants for broadcasting PATH changes
!ifndef HWND_BROADCAST
  !define HWND_BROADCAST 0xFFFF
!endif
!ifndef WM_SETTINGCHANGE
  !define WM_SETTINGCHANGE 0x001A
!endif

; ============================================================================
; customInit — runs in .onInit, BEFORE any files are extracted or overwritten.
; This is the ONLY place to kill running processes and unlock files.
; ============================================================================
!macro customInit
  ; Stop the Windows service (releases EXE file handles)
  nsExec::ExecToLog 'sc stop "IcywallLockStepAgent"'
  Pop $0
  Sleep 1000

  ; Force-kill all agent processes by image name (with child tree)
  nsExec::ExecToLog 'taskkill /F /IM "Icywall LockStep Agent.exe" /T'
  Pop $0

  ; Wait for file handles to be fully released
  Sleep 2000

  ; Delete the old uninstaller EXE that gets locked during upgrades
  Delete "$INSTDIR\Uninstall Icywall LockStep Agent.exe"
  Delete "$INSTDIR\Uninstall.exe"

  ; Delete the service entry so sc create will succeed later
  nsExec::ExecToLog 'sc delete "IcywallLockStepAgent"'
  Pop $0
  Sleep 500
!macroend

; ============================================================================
; customInstall — runs AFTER all files have been extracted to $INSTDIR.
; Installs service, scheduled tasks, registry keys, shortcuts.
; ============================================================================
!macro customInstall
  ; Register uninstaller in Windows Add/Remove Programs
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\IcywallLockStepAgent" \
                   "DisplayName" "Icywall LockStep Agent"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\IcywallLockStepAgent" \
                   "UninstallString" "$INSTDIR\Uninstall Icywall LockStep Agent.exe"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\IcywallLockStepAgent" \
                   "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\IcywallLockStepAgent" \
                   "Publisher" "Icywall"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\IcywallLockStepAgent" \
                   "DisplayVersion" "1.3.1"
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\IcywallLockStepAgent" \
                     "NoModify" 1
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\IcywallLockStepAgent" \
                     "NoRepair" 1

  ; Import code-signing certificate if bundled
  IfFileExists "$INSTDIR\resources\icywall-codesign.cer" 0 skip_cert_import
    nsExec::ExecToLog 'certutil -addstore TrustedPublisher "$INSTDIR\resources\icywall-codesign.cer"'
    Pop $0
    nsExec::ExecToLog 'certutil -addstore Root "$INSTDIR\resources\icywall-codesign.cer"'
    Pop $0
  skip_cert_import:

  ; ── STEP 1: Install Windows Service (LOCAL SYSTEM — full permissions) ──
  nsExec::ExecToLog 'sc create "IcywallLockStepAgent" binPath= "\"$INSTDIR\Icywall LockStep Agent.exe\" --hidden --autostart --service" start= auto obj= "LocalSystem" DisplayName= "Icywall LockStep Agent"'
  Pop $0
  ${If} $0 == 0
    nsExec::ExecToLog 'sc description "IcywallLockStepAgent" "Icywall LockStep Agent - Lab monitoring and management service."'
    Pop $0
    nsExec::ExecToLog 'sc failure "IcywallLockStepAgent" reset= 86400 actions= restart/5000/restart/10000/restart/30000'
    Pop $0
    nsExec::ExecToLog 'sc failureflag "IcywallLockStepAgent" 1'
    Pop $0
    nsExec::ExecToLog 'sc config "IcywallLockStepAgent" type= interact type= own'
    Pop $0
    nsExec::ExecToLog 'sc start "IcywallLockStepAgent"'
    Pop $0

    CreateDirectory "$SMPROGRAMS\Icywall LockStep Agent"
    CreateShortcut "$SMPROGRAMS\Icywall LockStep Agent\Stop Service.lnk" "sc" "stop IcywallLockStepAgent" "" 0
    CreateShortcut "$SMPROGRAMS\Icywall LockStep Agent\Start Service.lnk" "sc" "start IcywallLockStepAgent" "" 0
  ${EndIf}

  ; ── STEP 2: Scheduled Tasks (fallback auto-start) ──
  ; NOTE: --service flag is included so these background instances do NOT hold the
  ; single-instance lock, allowing the user to open the UI via shortcut at any time.
  nsExec::ExecToLog 'schtasks /create /tn "LabMonitorAgent" /tr "\"$INSTDIR\Icywall LockStep Agent.exe\" --hidden --autostart --service" /sc onlogon /rl highest /f'
  Pop $0
  nsExec::ExecToLog 'schtasks /create /tn "LabMonitorAgentBoot" /tr "\"$INSTDIR\Icywall LockStep Agent.exe\" --hidden --autostart --service" /sc onstart /ru SYSTEM /rl highest /f'
  Pop $0

  ; ── STEP 3: Registry Run key (tertiary fallback) ──
  ; NOTE: --service flag keeps these background instances from blocking UI launch.
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "IcywallLockStepAgent" '"$INSTDIR\Icywall LockStep Agent.exe" --hidden --autostart --service'

  ; ── STEP 4: File permissions ──
  nsExec::ExecToLog 'icacls "$INSTDIR" /grant "SYSTEM:(OI)(CI)(F)" /T /Q'
  Pop $0
  nsExec::ExecToLog 'icacls "$INSTDIR" /grant "Administrators:(OI)(CI)(F)" /T /Q'
  Pop $0
  nsExec::ExecToLog 'icacls "$INSTDIR" /grant "Users:(OI)(CI)(RX)" /T /Q'
  Pop $0

  ; ── STEP 5: Shortcuts ──
  CreateShortcut "$DESKTOP\Icywall LockStep Agent.lnk" "$INSTDIR\Icywall LockStep Agent.exe" "--open-ui" "$INSTDIR\Icywall LockStep Agent.exe" 0
  CreateDirectory "$SMPROGRAMS\Icywall LockStep Agent"
  CreateShortcut "$SMPROGRAMS\Icywall LockStep Agent\Icywall LockStep Agent.lnk" "$INSTDIR\Icywall LockStep Agent.exe" "--open-ui" "$INSTDIR\Icywall LockStep Agent.exe" 0
  ; "Run Setup Wizard" shortcut — lets admin re-run configuration at any time
  CreateShortcut "$SMPROGRAMS\Icywall LockStep Agent\Run Setup Wizard.lnk" "$INSTDIR\Icywall LockStep Agent.exe" "--open-ui --setup" "$INSTDIR\Icywall LockStep Agent.exe" 0
  CreateShortcut "$SMPROGRAMS\Icywall LockStep Agent\Uninstall.lnk" "$INSTDIR\Uninstall Icywall LockStep Agent.exe" "" "$INSTDIR\Uninstall Icywall LockStep Agent.exe" 0

  ; ── STEP 6: Install icywall-open terminal command ──
  ; Copy the batch script so users can open the agent from any terminal.
  IfFileExists "$INSTDIR\resources\installer-scripts\icywall-open.bat" 0 skip_bat_copy
    CopyFiles "$INSTDIR\resources\installer-scripts\icywall-open.bat" "$INSTDIR\icywall-open.bat"
  skip_bat_copy:
  ; Also copy directly from the installer-scripts path that electron-builder packs
  IfFileExists "$INSTDIR\icywall-open.bat" +2 0
    IfFileExists "$INSTDIR\resources\installer-scripts\icywall-open.bat" 0 +2
      CopyFiles "$INSTDIR\resources\installer-scripts\icywall-open.bat" "$INSTDIR\icywall-open.bat"

  ; Add install directory to system PATH so `icywall-open` works from any terminal
  ; Read current PATH, append $INSTDIR if not already present
  ReadRegStr $0 HKLM "System\CurrentControlSet\Control\Session Manager\Environment" "Path"
  ${StrStr} $1 "$0" "$INSTDIR"
  ${If} $1 == ""
    WriteRegExpandStr HKLM "System\CurrentControlSet\Control\Session Manager\Environment" "Path" "$0;$INSTDIR"
    ; Broadcast WM_SETTINGCHANGE so running processes pick up the new PATH
    SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=1000
  ${EndIf}

  ; Create a Start Menu shortcut for the terminal command
  CreateShortcut "$SMPROGRAMS\Icywall LockStep Agent\Open Agent Settings.lnk" "$INSTDIR\icywall-open.bat" "" "$INSTDIR\Icywall LockStep Agent.exe" 0

  ; ── STEP 7: Write backend.json with server IP (zero-touch config) ────────
  ; Use a VBScript InputBox to ask for the backend server IP.
  ; If the user clicks Cancel or leaves blank, we skip and the Setup Wizard
  ; will open on first launch to let them configure it.

  ; Write the VBScript prompt to a temp file
  FileOpen $0 "$TEMP\icywall_get_ip.vbs" w
  FileWrite $0 'Dim ip : ip = InputBox("Enter the backend server IP address" & Chr(10) & Chr(10) & '
  FileWrite $0 '"Example:  192.168.1.100" & Chr(10) & Chr(10) & '
  FileWrite $0 '"(Leave blank to configure later via the Setup Wizard)" & Chr(10),'
  FileWrite $0 '"Icywall LockStep - Backend Server IP", "")'
  FileWrite $0 'If ip <> "" Then'
  FileWrite $0 '  Dim fso : Set fso = CreateObject("Scripting.FileSystemObject")'
  FileWrite $0 '  Dim f : Set f = fso.OpenTextFile("$TEMP\icywall_backend_ip.txt", 2, True)'
  FileWrite $0 '  f.Write ip'
  FileWrite $0 '  f.Close'
  FileWrite $0 'End If'
  FileClose $0

  ; Run the VBScript (shows the InputBox)
  nsExec::ExecToLog 'cscript //nologo "$TEMP\icywall_get_ip.vbs"'
  Pop $0

  ; Read the result
  ClearErrors
  FileOpen $0 "$TEMP\icywall_backend_ip.txt" r
  ${IfNot} ${Errors}
    FileRead $0 $2          ; $2 = IP entered by the user
    FileClose $0
    StrTrim $2 $2           ; strip whitespace/newlines
    Delete "$TEMP\icywall_backend_ip.txt"
  ${Else}
    StrCpy $2 ""            ; user cancelled or left blank
  ${EndIf}
  Delete "$TEMP\icywall_get_ip.vbs"

  ; If IP was provided, write config\backend.json so agent auto-connects without wizard
  ${If} $2 != ""
    ; Create the config directory
    CreateDirectory "$INSTDIR\config"
    ; Write backend.json using PowerShell (handles JSON escaping cleanly)
    nsExec::ExecToLog 'powershell -NoProfile -NonInteractive -Command "$cfg = [pscustomobject]@{ backendUrl = ''http://$2:4000''; sfuUrl = ''http://$2:4002''; labName = ''Computer Lab'' }; $cfg | ConvertTo-Json -Depth 3 | Set-Content ''$INSTDIR\config\backend.json'' -Encoding UTF8"'
    Pop $0
    ; Also write to ProgramData location as fallback
    CreateDirectory "$APPDATA\..\Local\LabMonitor"
    nsExec::ExecToLog 'powershell -NoProfile -NonInteractive -Command "$cfg = [pscustomobject]@{ backendUrl = ''http://$2:4000''; sfuUrl = ''http://$2:4002'' }; $cfg | ConvertTo-Json -Depth 3 | Set-Content ''$LOCALAPPDATA\LabMonitor\backend.json'' -Encoding UTF8"'
    Pop $0
  ${EndIf}

  ; ── STEP 8: Optional tshark install ──
  nsExec::ExecToLog 'where tshark'
  Pop $0
  ${If} $0 != 0
    IfFileExists "$INSTDIR\thirdparty\tshark\Wireshark-Installer.exe" 0 no_tshark_installer
      nsExec::ExecToLog '"$INSTDIR\thirdparty\tshark\Wireshark-Installer.exe" /S'
      Pop $1
      Goto tshark_installer_done
    no_tshark_installer:
    tshark_installer_done:
  ${EndIf}

  ; ── Final message ──
  ${If} $2 != ""
    MessageBox MB_OK|MB_ICONINFORMATION "Icywall LockStep Agent installed!$\r$\n$\r$\nBackend server configured: http://$2:4000$\r$\n$\r$\nThe agent will:$\r$\n• Start automatically when Windows boots$\r$\n• Connect to your backend server silently$\r$\n• Run in the system tray$\r$\n$\r$\nTo open settings:  icywall-open$\r$\nTo reconfigure:    icywall-open --setup$\r$\nKeyboard shortcut: Ctrl+Alt+Shift+L"
  ${Else}
    MessageBox MB_OK|MB_ICONINFORMATION "Icywall LockStep Agent installed!$\r$\n$\r$\nNo server IP was entered. The Setup Wizard will open on first launch to configure the backend connection.$\r$\n$\r$\nTo open settings now:  double-click the desktop shortcut$\r$\nTo run setup wizard:   Start Menu → Icywall LockStep Agent → Run Setup Wizard$\r$\nTerminal command:      icywall-open --setup"
  ${EndIf}
!macroend

; ============================================================================
; customUnInstall — runs during uninstallation.
; ============================================================================
!macro customUnInstall
  ; Stop and remove Windows Service
  nsExec::ExecToLog 'sc stop "IcywallLockStepAgent"'
  Pop $0
  Sleep 2000
  nsExec::ExecToLog 'sc delete "IcywallLockStepAgent"'
  Pop $0

  ; Kill any remaining processes
  nsExec::ExecToLog 'taskkill /F /IM "Icywall LockStep Agent.exe" /T'
  Pop $0

  ; Remove scheduled tasks
  nsExec::ExecToLog 'schtasks /delete /tn "LabMonitorAgent" /f'
  Pop $0
  nsExec::ExecToLog 'schtasks /delete /tn "LabMonitorAgentBoot" /f'
  Pop $0

  ; Remove auto-start registry keys
  DeleteRegValue HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "IcywallLockStepAgent"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "IcywallLockStepAgent"
  DeleteRegValue HKLM "Software\Microsoft\Windows\CurrentVersion\Run" "LabMonitorAgent"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "LabMonitorAgent"

  ; Remove IFEO blocks left by exam mode
  nsExec::ExecToLog 'reg delete "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\chrome.exe" /v Debugger /f 2>nul'
  Pop $0
  nsExec::ExecToLog 'reg delete "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\firefox.exe" /v Debugger /f 2>nul'
  Pop $0
  nsExec::ExecToLog 'reg delete "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\msedge.exe" /v Debugger /f 2>nul'
  Pop $0

  ; Re-enable Task Manager if disabled
  nsExec::ExecToLog 'reg delete "HKCU\Software\Microsoft\Windows\CurrentVersion\Policies\System" /v DisableTaskMgr /f 2>nul'
  Pop $0

  ; Remove firewall rules
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name=ExamModeBlock dir=out 2>nul'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name=ExamModeAllow dir=out 2>nul'
  Pop $0

  ; Flush DNS
  nsExec::ExecToLog 'ipconfig /flushdns'
  Pop $0

  ; Remove shortcuts
  Delete "$DESKTOP\Icywall LockStep Agent.lnk"
  RMDir /r "$SMPROGRAMS\Icywall LockStep Agent"

  ; Remove icywall-open PATH entry — strip $INSTDIR from system PATH
  ReadRegStr $0 HKLM "System\CurrentControlSet\Control\Session Manager\Environment" "Path"
  ; Remove ";$INSTDIR" or "$INSTDIR;" from PATH (handles both positions)
  ${un.StrRep} $1 "$0" ";$INSTDIR" ""
  ${un.StrRep} $2 "$1" "$INSTDIR;" ""
  WriteRegExpandStr HKLM "System\CurrentControlSet\Control\Session Manager\Environment" "Path" "$2"
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=1000

  ; Remove registry keys
  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\IcywallLockStepAgent"

  MessageBox MB_OK "Icywall LockStep Agent has been fully uninstalled.$\r$\nAll services, scheduled tasks, and auto-start entries have been removed."
!macroend
