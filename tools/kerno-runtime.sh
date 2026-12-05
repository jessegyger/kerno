#!/usr/bin/env bash
set -euo pipefail

KERN_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
KERN_RUNTIME="$KERN_ROOT/.kerno-runtime"
KERN_PNPM_VERSION="12.18.0"

kerno_ensure_runtime() {
  local node_bin="" node_version="" node_major="" npm_bin=""

  if command -v node >/dev/null 2>&1; then
    node_bin=$(command -v node)
    node_version=$(node -p 'process.versions.node')
    node_major=${node_version%%.*}
    if [ "$node_major" -ge 22 ] && command -v npm >/dev/null 2>&1; then
      npm_bin=$(command -v npm)
    fi
  fi

  if [ -z "$npm_bin" ]; then
    if [ -x "$KERN_RUNTIME/node/bin/node" ] && [ -x "$KERN_RUNTIME/node/bin/npm" ]; then
      node_bin="$KERN_RUNTIME/node/bin/node"
      node_version=$("$node_bin" -p 'process.versions.node')
      node_major=${node_version%%.*}
      if [ "$node_major" -ge 22 ]; then
        npm_bin="$KERN_RUNTIME/node/bin/npm"
      fi
    fi
  fi

  if [ -z "$npm_bin" ]; then
    local arch platform version archive temp_dir checksums expected actual
    case "$(uname -s)" in
      Darwin) platform="darwin" ;;
      *) echo "ERROR: Automatic runtime setup is supported on macOS only." >&2; return 1 ;;
    esac
    case "$(uname -m)" in
      arm64|aarch64) arch="arm64" ;;
      x86_64) arch="x64" ;;
      *) echo "ERROR: Unsupported Mac architecture: $(uname -m)" >&2; return 1 ;;
    esac

    command -v curl >/dev/null 2>&1 || { echo "ERROR: curl is required to download Node.js." >&2; return 1; }
    command -v shasum >/dev/null 2>&1 || { echo "ERROR: shasum is required to verify the Node.js download." >&2; return 1; }
    mkdir -p "$KERN_RUNTIME"
    temp_dir=$(mktemp -d "${TMPDIR:-/tmp}/kerno-runtime.XXXXXX")
    trap 'rm -rf "$temp_dir"' RETURN

    echo "Finding the latest Node.js 22 release..."
    curl -fsSL https://nodejs.org/dist/index.json -o "$temp_dir/index.json"
    version=$(grep -o -m 1 '"version":"v22\.[^"]*"' "$temp_dir/index.json" | cut -d '"' -f 4)
    if [ -z "$version" ]; then
      echo "ERROR: Could not find a Node.js 22 release." >&2
      return 1
    fi

    archive="node-${version}-${platform}-${arch}.tar.xz"
    echo "Downloading Node.js ${version} for macOS ${arch}..."
    curl -fsSL "https://nodejs.org/dist/${version}/${archive}" -o "$temp_dir/$archive"
    curl -fsSL "https://nodejs.org/dist/${version}/SHASUMS256.txt" -o "$temp_dir/SHASUMS256.txt"
    expected=$(grep "  ${archive}\$" "$temp_dir/SHASUMS256.txt" | cut -d ' ' -f 1)
    actual=$(shasum -a 256 "$temp_dir/$archive" | cut -d ' ' -f 1)
    if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then
      echo "ERROR: Node.js archive checksum verification failed." >&2
      return 1
    fi

    rm -rf "$KERN_RUNTIME/node"
    mkdir -p "$KERN_RUNTIME/node"
    tar -xJf "$temp_dir/$archive" -C "$KERN_RUNTIME/node" --strip-components=1
    node_bin="$KERN_RUNTIME/node/bin/node"
    npm_bin="$KERN_RUNTIME/node/bin/npm"
  fi

  export PATH="$(dirname "$node_bin"):$KERN_RUNTIME/node_modules/.bin:$PATH"
  if [ ! -x "$KERN_RUNTIME/node_modules/.bin/pnpm" ] || \
      [ "$("$KERN_RUNTIME/node_modules/.bin/pnpm" --version 2>/dev/null || true)" != "$KERN_PNPM_VERSION" ]; then
    echo "Installing pnpm ${KERN_PNPM_VERSION} locally..."
    "$npm_bin" install --prefix "$KERN_RUNTIME" --no-save --no-audit --no-fund "pnpm@${KERN_PNPM_VERSION}"
  fi

  if [ "$("$KERN_RUNTIME/node_modules/.bin/pnpm" --version)" != "$KERN_PNPM_VERSION" ]; then
    echo "ERROR: Could not set up pnpm ${KERN_PNPM_VERSION}." >&2
    return 1
  fi
}
