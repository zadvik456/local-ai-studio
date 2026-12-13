#!/usr/bin/env bash
#
# Downloads portable Python from astral-sh/python-build-standalone
# Fully static, no system dependencies. Extracts to app/tools/python/
#

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$(dirname "$SCRIPT_DIR")")"
APP_DIR="$ROOT_DIR/app"
TOOLS_DIR="$APP_DIR/tools"
PYTHON_DIR="$TOOLS_DIR/python"
PLATFORM="$(uname -s)"
ARCH="$(uname -m)"

print_ok()   { echo "   OK   $1"; }
print_info() { echo "   >>   $1"; }
print_fail() { echo "   XX   $1"; }

# Determine target triple and archive name
TAG="20260623"
BASE_URL="https://github.com/astral-sh/python-build-standalone/releases/download/$TAG"
# NOTE: keep in sync with the TTS venv ABI. The TTS site-packages are compiled
# for this exact CPython version (see app/tts-runtime/venv/pyvenv.cfg).
PY_VERSION="3.13.14"

case "$PLATFORM" in
  Linux)
    if [[ "$ARCH" == "x86_64" ]]; then
      TRIPLE="x86_64-unknown-linux-gnu"
    elif [[ "$ARCH" == "aarch64" ]]; then
      TRIPLE="aarch64-unknown-linux-gnu"
    else
      print_fail "Unsupported Linux architecture: $ARCH"
      exit 1
    fi
    ;;
  Darwin)
    if [[ "$ARCH" == "arm64" ]]; then
      TRIPLE="aarch64-apple-darwin"
    elif [[ "$ARCH" == "x86_64" ]]; then
      TRIPLE="x86_64-apple-darwin"
    else
      print_fail "Unsupported macOS architecture: $ARCH"
      exit 1
    fi
    ;;
  *)
    print_fail "Unsupported platform: $PLATFORM"
    exit 1
    ;;
esac

ARCHIVE="cpython-${PY_VERSION}+${TAG}-${TRIPLE}-install_only.tar.gz"
URL="$BASE_URL/$ARCHIVE"

# Check if Python already exists and works
PYTHON_BIN="$PYTHON_DIR/bin/python3"
if [[ -x "$PYTHON_BIN" ]]; then
  VERSION=$("$PYTHON_BIN" --version 2>&1)
  print_ok "Portable Python already ready: $VERSION"
  exit 0
fi

echo ""
echo "  ============================================================"
echo "   Downloading portable Python $PY_VERSION ($TRIPLE)"
echo "  ============================================================"
echo ""

mkdir -p "$TOOLS_DIR"

# Download
TAR_PATH="$TOOLS_DIR/$ARCHIVE"
if [[ ! -f "$TAR_PATH" ]]; then
  print_info "Downloading ($URL)..."
  curl -fSL --progress-bar "$URL" -o "$TAR_PATH" || {
    print_fail "Download failed: $URL"
    rm -f "$TAR_PATH"
    exit 1
  }
  print_ok "Downloaded $(stat -c%s "$TAR_PATH" 2>/dev/null | awk '{printf "%.0f MB", $1/1048576}')"
fi

# Extract
print_info "Extracting to $PYTHON_DIR..."
mkdir -p "$PYTHON_DIR"
tar -xzf "$TAR_PATH" -C "$PYTHON_DIR" --strip-components=1 || {
  print_fail "Extraction failed"
  rm -rf "$PYTHON_DIR"
  exit 1
}
rm -f "$TAR_PATH"

if [[ ! -x "$PYTHON_BIN" ]]; then
  chmod +x "$PYTHON_BIN" 2>/dev/null || true
fi

if [[ -x "$PYTHON_BIN" ]]; then
  VERSION=$("$PYTHON_BIN" --version 2>&1)
  print_ok "Portable Python ready: $VERSION"
  print_info "Location: $PYTHON_BIN"
else
  print_fail "Python binary not found at $PYTHON_BIN"
  exit 1
fi
