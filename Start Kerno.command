#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

source "tools/kerno-runtime.sh"
kerno_ensure_runtime

PORT=5173
PROTO="http"
if [ -f ".kerno-network.json" ] && command -v node >/dev/null 2>&1; then
  PORT=$(node -e "try{const c=JSON.parse(require('fs').readFileSync('.kerno-network.json','utf8'));console.log(c.port||5173)}catch{console.log(5173)}")
  PROTO=$(node -e "try{const c=JSON.parse(require('fs').readFileSync('.kerno-network.json','utf8'));console.log(c.httpsEnabled?'https':'http')}catch{console.log('http')}")
fi

# If already running, just open the browser to the existing instance
if [ -f ".kerno.pid" ]; then
  OLD_PID=$(cat ".kerno.pid" 2>/dev/null || true)
  if [ -n "${OLD_PID:-}" ] && kill -0 "$OLD_PID" 2>/dev/null; then
    echo "Kerno is already running (PID $OLD_PID). Opening browser..."
    open "${PROTO}://localhost:${PORT}"
    exit 0
  fi
  rm -f ".kerno.pid"
fi

if [ ! -d "node_modules" ]; then
  echo "First run detected — installing dependencies..."
  "$KERN_RUNTIME/node_modules/.bin/pnpm" install
fi

cleanup() {
  rm -f ".kerno.pid"
}
trap cleanup EXIT INT TERM

echo "========================================"
echo "  Starting Kerno at ${PROTO}://localhost:${PORT}"
echo "  (Double-click 'Stop Kerno.command' or press Ctrl+C to stop)"
echo "========================================"
echo ""

echo $$ > ".kerno.pid"
"$KERN_RUNTIME/node_modules/.bin/pnpm" run start
