#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "========================================"
echo "  Uninstall Kerno (macOS)"
echo "========================================"
echo ""
echo "This will stop Kerno and remove installed packages and local caches"
echo "(node_modules, .kerno-runtime, dist, .vite, .kerno-network.json, .kerno-lan-cert.json)."
echo "Your saved CAD documents in your browser/folder will NOT be touched."
echo ""
read -r -p "Continue? [y/N] " REPLY
case "$REPLY" in
  [yY]|[yY][eE][sS]) ;;
  *)
    echo "Uninstall cancelled."
    read -r -p "Press Return to close..."
    exit 0
    ;;
esac

if [ -x "./Stop Kerno.command" ]; then
  ./"Stop Kerno.command" || true
fi

rm -rf node_modules .kerno-runtime dist .vite .kerno.pid .kerno-network.json .kerno-lan-cert.json

echo ""
echo "Kerno packages and local config have been removed."
echo "You can now delete this folder to finish uninstalling."
echo ""
read -r -p "Press Return to close..."
