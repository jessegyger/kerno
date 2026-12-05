@echo off
setlocal
cd /d "%~dp0"

echo ========================================
echo   Uninstall Kerno (Windows)
echo ========================================
echo.
echo This will stop Kerno and remove installed packages and local caches
echo (node_modules, .kerno-runtime, dist, .vite, .kerno-network.json, .kerno-lan-cert.json).
echo Your saved CAD documents will NOT be touched.
echo.
set /p REPLY=Continue? [y/N] 
if /I not "%REPLY%"=="y" if /I not "%REPLY%"=="yes" (
  echo Uninstall cancelled.
  pause
  exit /b 0
)

if exist "Stop Kerno.bat" call "Stop Kerno.bat"

if exist "node_modules" rmdir /s /q "node_modules"
if exist ".kerno-runtime" rmdir /s /q ".kerno-runtime"
if exist "dist" rmdir /s /q "dist"
if exist ".vite" rmdir /s /q ".vite"
if exist ".kerno.pid" del /f /q ".kerno.pid"
if exist ".kerno-network.json" del /f /q ".kerno-network.json"
if exist ".kerno-lan-cert.json" del /f /q ".kerno-lan-cert.json"

echo.
echo Kerno packages and local config have been removed.
echo You can now delete this folder to finish uninstalling.
echo.
pause
