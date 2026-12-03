#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

PORT=5173
PROTO="http"
if [ -f ".kerno-network.json" ] && command -v node >/dev/null 2>&1; then
  PORT=$(node -e "try{const c=JSON.parse(require('fs').readFileSync('.kerno-network.json','utf8'));console.log(c.port||5173)}catch{console.log(5173)}")
  PROTO=$(node -e "try{const c=JSON.parse(require('fs').readFileSync('.kerno-network.json','utf8'));console.log(c.httpsEnabled?'https':'http')}catch{console.log('http')}")
fi

echo "Stopping Kerno..."

# 1. Try graceful shutdown via the local Vite server endpoint
if command -v curl >/dev/null 2>&1; then
  curl -sk -X POST --max-time 2 "${PROTO}://127.0.0.1:${PORT}/__kerno_update/stop" >/dev/null 2>&1 || true
  sleep 0.5
fi

# 2. Stop PID recorded by Start Kerno.command if still alive
if [ -f ".kerno.pid" ]; then
  PID=$(cat ".kerno.pid" 2>/dev/null || true)
  if [ -n "${PID:-}" ] && kill -0 "$PID" 2>/dev/null; then
    pkill -TERM -P "$PID" 2>/dev/null || true
    kill -TERM "$PID" 2>/dev/null || true
    sleep 0.5
    kill -KILL "$PID" 2>/dev/null || true
  fi
  rm -f ".kerno.pid"
fi

# 3. Fallback: stop any process still listening on the Kerno port
if command -v lsof >/dev/null 2>&1; then
  PORT_PIDS=$(lsof -ti "tcp:${PORT}" 2>/dev/null || true)
  if [ -n "${PORT_PIDS:-}" ]; then
    echo "$PORT_PIDS" | xargs kill -TERM 2>/dev/null || true
  fi
fi

echo "Kerno stopped."
sleep 1
