#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

echo "╔══════════════════════════════════════════════════════════════╗"
echo "║  Chatterbox TTS Setup — Instant Voice Cloning               ║"
echo "╚══════════════════════════════════════════════════════════════╝"

# Detect Python
PYTHON=""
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

if [ -z "$PYTHON" ]; then
  echo "  Python 3.9+ is required for Chatterbox TTS."
  echo "  Install Python 3.9+ from https://www.python.org/downloads/"
  exit 1
fi

echo "  Using: $($PYTHON --version)"

# Create virtual environment — portable inside the app dir (Ventoy-safe, --copies).
VENV_DIR="$ROOT/app/tts-runtime/venv"
if [ ! -f "$VENV_DIR/bin/activate" ]; then
  echo ""
  echo "  Creating Python virtual environment in $VENV_DIR..."
  $PYTHON -m venv --copies "$VENV_DIR"
else
  echo ""
  echo "  Using existing virtual environment at $VENV_DIR..."
fi
PIP="$VENV_DIR/bin/pip"
PYTHON_VENV="$VENV_DIR/bin/python"

# Create dirs
mkdir -p "$ROOT/app/tts-outputs" "$ROOT/app/tts-voices" "$ROOT/app/tts-cache" "$ROOT/app/tts-temp" "$ROOT/app/tts-models"

# Install PyTorch with CUDA/ROCm detection
echo ""
echo "  Installing PyTorch (detecting GPU hardware)..."
if $PYTHON_VENV -c "import torch; torch.cuda.is_available()" 2>/dev/null; then
  echo "  CUDA/ROCm already available — torch is installed."
else
  echo "  Installing PyTorch CPU-only (no CUDA/ROCm detected)..."
  $PIP install torch torchaudio --index-url https://download.pytorch.org/whl/cpu
fi

# Install Chatterbox TTS
echo ""
echo "  Installing Chatterbox TTS (Turbo)..."
$PIP install chatterbox-tts soundfile

# Install additional optional deps for NPU/Intel GPU
echo ""
echo "  Checking optional hardware backends..."
if $PYTHON_VENV -c "import torch; print(hasattr(torch, 'xpu') and torch.xpu.is_available())" 2>/dev/null | grep -q True; then
  echo "  Intel XPU detected — installing Intel extension..."
  $PIP install intel-extension-for-pytorch
fi

echo ""
echo "  Chatterbox TTS setup complete."
echo "  Virtual environment: $VENV_DIR/bin/python"
echo "  Start TTS from the Web UI (select Chatterbox TTS model, choose device)."
echo ""
echo "  For GPU acceleration, install the appropriate PyTorch version:"
echo "    NVIDIA GPU: pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu118"
echo "    AMD GPU:    pip install torch torchaudio --index-url https://download.pytorch.org/whl/rocm5.6"
echo "    Intel GPU:  pip install torch torchaudio intel-extension-for-pytorch"
