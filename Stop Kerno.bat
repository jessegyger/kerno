@echo off
setlocal
cd /d "%~dp0"

set PORT=5173
set PROTO=http
if exist ".kerno-network.json" (
  for /f "usebackq delims=" %%P in (`node -e "try{const c=JSON.parse(require('fs').readFileSync('.kerno-network.json','utf8'));console.log(c.port||5173)}catch{console.log(5173)}" 2^>nul`) do set PORT=%%P
  for /f "usebackq delims=" %%S in (`node -e "try{const c=JSON.parse(require('fs').readFileSync('.kerno-network.json','utf8'));console.log(c.httpsEnabled?'https':'http')}catch{console.log('http')}" 2^>nul`) do set PROTO=%%S
)

echo Stopping Kerno on port %PORT%...

where curl >nul 2>nul
if not errorlevel 1 (
  curl -sk -X POST --max-time 2 "%PROTO%://127.0.0.1:%PORT%/__kerno_update/stop" >nul 2>nul
  timeout /t 1 /nobreak >nul
)

for /f "tokens=5" %%A in ('netstat -ano ^| findstr /R /C:":%PORT% .*LISTENING"') do (
  taskkill /PID %%A /T /F >nul 2>nul
)

if exist ".kerno.pid" del /f /q ".kerno.pid" >nul 2>nul

echo Kerno stopped.
timeout /t 2 /nobreak >nul
