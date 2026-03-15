@echo off
echo ============================================
echo   Delete Built EXE Files Only
echo ============================================
echo.

cd /d "%~dp0"

if exist "dist" (
    echo Deleting dist folder...
    rmdir /s /q "dist"
    echo.
    echo [OK] All EXE files deleted!
) else (
    echo [INFO] No dist folder found - nothing to delete.
)

echo.
pause
