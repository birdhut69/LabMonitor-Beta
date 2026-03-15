@echo off

REM Stop the service
sc stop "LabMonitorAgent"
sc delete "LabMonitorAgent"

REM Kill any running agent processes
taskkill /F /IM "LabMonitorAgent.exe" /T

REM Remove the application
REM The path might need adjustment. Assuming it's in Program Files.
rmdir /s /q "%ProgramFiles%\LabMonitorAgent"

REM Remove skip_signature marker if present
if exist "%ProgramData%\LabMonitor\skip_signature" (
	echo Removing %ProgramData%\LabMonitor\skip_signature
	del /F /Q "%ProgramData%\LabMonitor\skip_signature" >nul 2>&1 || echo Failed to remove skip_signature
)

echo "LabMonitor Agent uninstalled."