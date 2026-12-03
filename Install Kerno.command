#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "========================================"
echo "  Installing Kerno (macOS)"
echo "========================================"
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is not installed."
  echo "Please install Node.js LTS from https://nodejs.org and run this again."
  echo ""
  read -r -p "Press Return to close..."
  exit 1
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm not found — enabling via corepack..."
  if command -v corepack >/dev/null 2>&1; then
    corepack enable || true
    corepack prepare pnpm@latest --activate || true
  fi
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "Installing pnpm via npm..."
  npm install -g pnpm
fi

echo "Installing Kerno dependencies..."
pnpm install

chmod +x "Start Kerno.command" "Stop Kerno.command" "Install Kerno.command" "Uninstall Kerno.command" 2>/dev/null || true

echo ""
echo "Kerno is installed!"
echo "Double-click 'Start Kerno.command' anytime to launch Kerno."
echo ""
read -r -p "Press Return to close..."
