@echo off
setlocal
cd /d "%~dp0"

echo ========================================
echo   Installing Kerno (Windows)
echo ========================================
echo.

echo Checking and setting up the local Node.js and pnpm runtimes...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\kerno-runtime.ps1"
if errorlevel 1 (
  echo.
  echo ERROR: Runtime setup failed. Check your internet connection and try again.
  pause
  exit /b 1
)

if exist ".kerno-runtime\node\node.exe" set "PATH=%CD%\.kerno-runtime\node;%PATH%"
set "PATH=%CD%\.kerno-runtime\node_modules\.bin;%PATH%"

echo Installing Kerno dependencies...
call pnpm install
if errorlevel 1 (
  echo.
  echo ERROR: Dependency installation failed.
  pause
  exit /b 1
)

echo.
echo Kerno is installed!
echo Double-click "Start Kerno.bat" anytime to launch Kerno.
echo.
pause
