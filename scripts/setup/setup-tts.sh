#!/usr/bin/env bash
#
# Local AI Studio - Chatterbox TTS setup for Linux/macOS
# Creates a portable venv (with --copies for Ventoy compatibility)
# Uses portable Python from app/tools/python/ if available
#

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$(dirname "$SCRIPT_DIR")")"
APP_DIR="$ROOT_DIR/app"
RUNTIME_DIR="$APP_DIR/tts-runtime"
VENV_DIR="$RUNTIME_DIR/venv"

print_ok()   { echo "   OK   $1"; }
print_info() { echo "   >>   $1"; }
print_fail() { echo "   XX   $1"; }

echo ""
echo "  ============================================================"
echo "   Setting up Chatterbox TTS (instant voice cloning)"
echo "  ============================================================"
echo ""

mkdir -p "$RUNTIME_DIR" "$APP_DIR/tts-outputs" "$APP_DIR/tts-voices" "$APP_DIR/tts-cache" "$APP_DIR/tts-temp"

# Detect Python — portable bundled first, then system
PYTHON=""
PORTABLE_PY="$APP_DIR/tools/python/bin/python3"
if [[ -x "$PORTABLE_PY" ]]; then
  PYTHON="$PORTABLE_PY"
  echo "  Using bundled portable Python: $PORTABLE_PY"
fi

if [[ -z "$PYTHON" ]]; then
  for cmd in python3 python; do
    if command -v "$cmd" &>/dev/null; then
      version=$("$cmd" --version 2>&1 | grep -Eo '[0-9]+\.[0-9]+' | head -n1)
      major="${version%%.*}"
      minor="${version#*.}"
      if [ "$major" -gt 3 ] || { [ "$major" -eq 3 ] && [ "${minor%.*}" -ge 9 ]; }; then
        PYTHON="$cmd"
        break
      fi
    fi
  done
fi

if [ -z "$PYTHON" ]; then
  print_fail "Python 3.9+ is required. Run setup-python.sh first to bundle portable Python."
  exit 1
fi

echo "  Using: $($PYTHON --version)"

# Create virtual environment with --copies (Ventoy-safe, no symlinks)
# python -m venv still tries to create lib64 -> lib, bin/python3 -> python symlinks
# which fail on filesystems without symlink support (FAT32/exFAT Ventoy). Build the
# venv on a symlink-enabled temp dir (same machine) and transplant it with symlinks
# resolved, so the final venv on the Ventoy drive has zero symlinks.
if [ ! -f "$VENV_DIR/bin/python" ]; then
  print_info "Creating portable venv at $VENV_DIR (--copies)..."

  TRANSPLANT_DIR=""
  VENV_TMP=""
  mkdir -p "$(dirname "$VENV_DIR")"
  if "$PYTHON" -m venv --copies "$VENV_DIR" 2>/dev/null && [ -x "$VENV_DIR/bin/python" ]; then
    # Direct creation worked (filesystem supports symlinks, or venv skipped them).
    :
  else
    print_info "No symlink support on this filesystem; creating venv in temp and transplanting..."
    rm -rf "$VENV_DIR"
    VENV_TMP="$(mktemp -d "${TMPDIR:-/tmp}/tts-venv.XXXXXX")"
    if "$PYTHON" -m venv --copies "$VENV_TMP"; then
      TRANSPLANT_DIR="$VENV_TMP"
    else
      print_warn "venv creation failed even in temp; falling back to direct creation."
      "$PYTHON" -m venv --copies "$VENV_DIR"
    fi
  fi

  if [ -n "$TRANSPLANT_DIR" ] && [ -d "$TRANSPLANT_DIR" ]; then
    mkdir -p "$VENV_DIR"
    # Resolve internal symlinks (bin/python -> bin/python3.13, lib64 -> lib, ...)
    # into real files/dirs so the transplanted venv works on a symlink-less drive.
    cp -rL "$TRANSPLANT_DIR"/. "$VENV_DIR/" 2>/dev/null || cp -r "$TRANSPLANT_DIR"/. "$VENV_DIR/"
    rm -rf "$TRANSPLANT_DIR"
  fi

  if [ ! -x "$VENV_DIR/bin/python" ]; then
    print_fail "Failed to create the portable venv at $VENV_DIR."
    exit 1
  fi
fi

PIP="$VENV_DIR/bin/pip"
PYTHON_VENV="$VENV_DIR/bin/python"

print_info "Installing chatterbox-tts inside portable venv..."
"$PIP" install --upgrade chatterbox-tts torch torchaudio --extra-index-url https://download.pytorch.org/whl/cpu || {
  "$PIP" install --upgrade chatterbox-tts torch torchaudio --extra-index-url https://download.pytorch.org/whl/cpu --break-system-packages || {
    print_fail "pip install chatterbox-tts failed. See errors above."
    echo "  Retry manually: $PIP install chatterbox-tts torch torchaudio"
    exit 1
  }
}

# chatterbox's audio watermarker (perth) requires pkg_resources (setuptools<81)
# and breaks on setuptools>=81 / Python 3.13. Pin setuptools below 81 to keep it working.
"$PIP" install --quiet "setuptools<81" 2>/dev/null || true

print_ok "Chatterbox TTS runtime is ready."
echo ""
echo "  Virtual env : $VENV_DIR"
echo "  Python      : $PYTHON_VENV"
echo "  Models auto-download on first use via huggingface_hub."
echo ""

# ── Optional additional TTS engines ────────────────────────────────────────────
print_info "Installing optional TTS engines (Kokoro / F5-TTS / Zonos)..."
# Kokoro/misaki: install with --no-deps so their strict pins (e.g. numpy==1.26.4,
# a specific blis/thinc) cannot clobber the shared venv; then pull in the pieces
# we actually need. We skip spacy-curated-transformers on purpose (pure-Rust
# curated-tokenizers has no wheels for newer Python) - misaki works with trf=False.
if ! "$PYTHON_VENV" -c "import kokoro" 2>/dev/null; then
  "$PIP" install --quiet --no-deps kokoro 2>/dev/null && print_ok "kokoro (no-deps)"
fi
if ! "$PYTHON_VENV" -c "import misaki" 2>/dev/null; then
  "$PIP" install --quiet --no-deps misaki 2>/dev/null && print_ok "misaki (no-deps)"
fi
"$PIP" install --quiet num2words phonemizer 2>/dev/null || true
# spacy's compiled deps must come from wheels on py3.13+ (no sdist build tooling).
if ! "$PYTHON_VENV" -c "import spacy" 2>/dev/null; then
  "$PIP" install --quiet --only-binary=:all: spacy 2>/dev/null || true
fi
if ! "$PYTHON_VENV" -c "import f5_tts" 2>/dev/null; then
  "$PIP" install --quiet f5-tts 2>/dev/null || print_info "F5-TTS not installed (optional)."
fi
# Zonos is NOT published on PyPI (the 'zonos' package there is an unrelated stub);
# it must be installed from the official GitHub repo.
if ! "$PYTHON_VENV" -c "import zonos" 2>/dev/null; then
  "$PIP" install --quiet "git+https://github.com/Zyphra/Zonos@main" 2>/dev/null || print_info "Zonos not installed (optional; wheel build may fail on py3.13+)."
fi
# Upstream wheel omits the zonos/backbone/ subpackage (packages.find include=["zonos"]
# excludes it), so copy it in from a shallow clone of the same source.
if "$PYTHON_VENV" -c "import zonos" 2>/dev/null && ! "$PYTHON_VENV" -c "import zonos.backbone" 2>/dev/null; then
  ZONOS_TMP="$APP_DIR/tts-temp/zonos-backbone-fix"
  rm -rf "$ZONOS_TMP"
  git clone --depth 1 "https://github.com/Zyphra/Zonos" "$ZONOS_TMP" 2>/dev/null || true
  if [ -d "$ZONOS_TMP/zonos/backbone" ]; then
    SITE_DIR="$("$PYTHON_VENV" -c "import sysconfig; print(sysconfig.get_paths()['purelib'])")"
    cp -r "$ZONOS_TMP/zonos/backbone" "$SITE_DIR/zonos/" && print_ok "zonos/backbone copied (upstream wheel fix)"
  fi
  rm -rf "$ZONOS_TMP"
fi
# XTTS-v2 ships inside the coqui-tts package (from TTS.api import TTS). We keep it
# self-contained by letting the worker download weights into app/tts-models on
# first use. The CPML terms-of-service prompt is answered automatically via the
# COQUI_TOS_AGREED=1 env var, so the setup never blocks on an interactive prompt.
if ! "$PYTHON_VENV" -c "from TTS.api import TTS" 2>/dev/null; then
  "$PIP" install --quiet coqui-tts 2>/dev/null || print_info "XTTS (coqui-tts) not installed (optional)."
fi
print_ok "Optional engines: kokoro, f5-tts, zonos, xtts-v2"
echo ""
