#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "========================================"
echo "  Installing Kerno (macOS)"
echo "========================================"
echo ""

source "tools/kerno-runtime.sh"
kerno_ensure_runtime

echo "Installing Kerno dependencies..."
"$KERN_RUNTIME/node_modules/.bin/pnpm" install

chmod +x "Start Kerno.command" "Stop Kerno.command" "Install Kerno.command" "Uninstall Kerno.command" 2>/dev/null || true

echo ""
echo "Kerno is installed!"
echo "Double-click 'Start Kerno.command' anytime to launch Kerno."
echo ""
read -r -p "Press Return to close..."
