@echo off
setlocal
cd /d "%~dp0"

echo ========================================
echo   Installing Kerno (Windows)
echo ========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js is not installed.
  echo Please install Node.js LTS from https://nodejs.org and run this again.
  echo.
  pause
  exit /b 1
)

where pnpm >nul 2>nul
if errorlevel 1 (
  echo pnpm not found -- enabling via corepack...
  where corepack >nul 2>nul
  if not errorlevel 1 (
    call corepack enable >nul 2>nul
    call corepack prepare pnpm@latest --activate >nul 2>nul
  )
)

where pnpm >nul 2>nul
if errorlevel 1 (
  echo Installing pnpm via npm...
  call npm install -g pnpm
)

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
