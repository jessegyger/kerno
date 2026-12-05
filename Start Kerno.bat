@echo off
setlocal
cd /d "%~dp0"
title Kerno Local Server

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\kerno-runtime.ps1"
if errorlevel 1 (
  echo ERROR: Could not set up Node.js and pnpm. Check your internet connection.
  pause
  exit /b 1
)

if exist ".kerno-runtime\node\node.exe" set "PATH=%CD%\.kerno-runtime\node;%PATH%"
set "PATH=%CD%\.kerno-runtime\node_modules\.bin;%PATH%"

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
