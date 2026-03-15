@echo off
echo ============================================
echo   LabMonitor Agent - Complete Cleanup
echo ============================================
echo.
echo This will delete:
echo   - All built EXE files (dist folder)
echo   - All installed dependencies (node_modules)
echo   - Temporary build files
echo.

set /p confirm="Are you sure you want to delete everything? (y/n): "
if /i not "%confirm%"=="y" (
    echo Cancelled.
    pause
    exit /b 0
)

cd /d "%~dp0"

echo.
echo [1/4] Deleting dist folder...
if exist "dist" (
    rmdir /s /q "dist"
    echo [OK] dist folder deleted
) else (
    echo [SKIP] dist folder not found
)

echo.
echo [2/4] Deleting node_modules...
if exist "node_modules" (
    rmdir /s /q "node_modules"
    echo [OK] node_modules deleted
) else (
    echo [SKIP] node_modules not found
)

echo.
echo [3/4] Deleting build cache...
if exist ".cache" rmdir /s /q ".cache"
if exist "release" rmdir /s /q "release"
echo [OK] Cache cleaned

echo.
echo [4/4] Deleting temporary files...
del /q *.log 2>nul
del /q package-lock.json 2>nul
echo [OK] Temp files cleaned

echo.
echo ============================================
echo   CLEANUP COMPLETE!
echo ============================================
echo.
echo The agent has been completely removed.
echo.
echo To rebuild, run:
echo   build-windows-exe.bat     (portable)
echo   build-windows-installer.bat (full installer)
echo.

pause
