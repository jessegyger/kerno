@echo off
setlocal
cd /d "%~dp0"
title Kerno Local Server

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js is not installed. Run "Install Kerno.bat" first.
  pause
  exit /b 1
)

where pnpm >nul 2>nul
if errorlevel 1 (
  echo ERROR: pnpm is not installed. Run "Install Kerno.bat" first.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo First run detected -- installing dependencies...
  call pnpm install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

echo ========================================
echo   Starting Kerno...
echo   (Double-click "Stop Kerno.bat" or press Ctrl+C to stop)
echo ========================================
echo.

call pnpm run start
