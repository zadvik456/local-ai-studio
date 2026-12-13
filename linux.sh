#!/usr/bin/env bash
#
# Uncensored AI Studio - Linux Launcher
# Double-click or run: ./linux.sh
# Use --max-perf to enable ROCm backend downloads on Linux first setup.
#

set -euo pipefail

# Read a single key from /dev/tty. Enter/Y/y = yes (0), Esc/N/n = no (1).
confirm_or_abort() {
  local prompt="${1:-  Press Enter to proceed, Esc to cancel}"
  printf "\n%s " "$prompt"
  while true; do
    local key
    IFS= read -s -n1 key </dev/tty 2>/dev/null || { printf "\n"; return 0; }
    if [[ -z "$key" || "$key" == $'\n' ]]; then
      printf "\n"
      return 0
    fi
    if [[ "$key" == $'\e' ]]; then
      printf "\n  Cancelled.\n"
      return 1
    fi
    local lower="${key,,}"
    if [[ "$lower" == "y" ]]; then
      printf "\n"
      return 0
    fi
    if [[ "$lower" == "n" ]]; then
      printf "\n  Cancelled.\n"
      return 1
    fi
  done
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$SCRIPT_DIR/app"
PLATFORM="$(uname -s)"

if [[ "$PLATFORM" != "Linux" ]]; then
  echo "[ERROR] This script is for Linux only. Please run ./mac.sh on macOS." >&2
  exit 1
fi

# ── Host environment, app-owned data ─────────────────────────────────────────
# HOME and the XDG/app dirs stay at their real host values so the agent gets a
# real shell and real desktop apps (browser profiles, editors, keyring, …)
# instead of a sandbox below the drive. Only temp files are kept on the Ventoy
# drive, and every model/output path is resolved through the app's own DIRS.
PORTABLE_DIR="$APP_DIR/portable"
export TMPDIR="$PORTABLE_DIR/tmp"
export TMP="$PORTABLE_DIR/tmp"
export TEMP="$PORTABLE_DIR/tmp"
export PYTHONDONTWRITEBYTECODE=1
mkdir -p "$PORTABLE_DIR/tmp"

NODE_DIR="$APP_DIR/tools/node-linux"
NODE_BIN="$NODE_DIR/bin/node"
BACKEND_PATH="$APP_DIR/backend/linux/vulkan/sd-vulkan"
CPU_BACKEND_PATH="$APP_DIR/backend/linux/cpu/sd-cpu"
PLATFORM_LABEL="Linux"

# ── GPU detection (nvidia / amd / intel / "")────────────┐
# Used to auto-install the matching image backend so the
# launcher supports full GPU+CPU without manual flags.
detect_gpu_vendor() {
  if command -v lspci >/dev/null 2>&1; then
    local pci
    pci="$(lspci -nn 2>/dev/null | grep -iE "vga|3d|display" || true)"
    if echo "$pci" | grep -qiE "10de|nvidia"; then echo "nvidia"; return; fi
    if echo "$pci" | grep -qiE "1002|radeon|advanc"; then echo "amd"; return; fi
    if echo "$pci" | grep -qiE "8086"; then echo "intel"; return; fi
  fi
  if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1; then
    echo "nvidia"; return
  fi
  if command -v rocminfo >/dev/null 2>&1 && rocminfo >/dev/null 2>&1; then
    echo "amd"; return
  fi
  echo ""
}
GPU_VENDOR="$(detect_gpu_vendor)"

DIST_INDEX="$APP_DIR/dist/index.html"
SETUP_SCRIPT="$SCRIPT_DIR/scripts/setup/setup.sh"
SERVE_SCRIPT="$SCRIPT_DIR/scripts/server/serve.cjs"

FRONTEND_PORT="${FRONTEND_PORT:-1420}"
LLM_PORT="${LLM_PORT:-10086}"
SETUP_REASON=""
SETUP_MODE="Repair"
MAX_PERF_FLAG=""
SETUP_OPENVINO=0

# Parse args
for arg in "$@"; do
  case "$arg" in
    --max-perf)
      MAX_PERF_FLAG="--max-perf"
      ;;
    --setup-openvino)
      SETUP_OPENVINO=1
      ;;
    *)
      echo "[ERROR] Unknown option: $arg" >&2
      echo "Usage: ./linux.sh [--max-perf] [--setup-openvino]" >&2
      exit 1
      ;;
  esac
done

# If an AMD GPU is present and the user did not pass --max-perf explicitly,
# auto-enable ROCm backend downloads so the launcher "just works" on AMD.
if [[ "$GPU_VENDOR" == "amd" && -z "$MAX_PERF_FLAG" ]]; then
  MAX_PERF_FLAG="--max-perf"
fi
# Also auto-install the CUDA image backend on NVIDIA machines.
CUDA_AUTO_FLAG=""
if [[ "$GPU_VENDOR" == "nvidia" ]]; then
  CUDA_AUTO_FLAG="--with-cuda"
fi

if [[ $SETUP_OPENVINO -eq 1 ]]; then
  bash "$SCRIPT_DIR/scripts/setup/setup-openvino-npu.sh"
fi

# ── Setup node_modules to avoid OS conflicts ────────────────────────────────
FRONTEND_NODE_MODULES="$APP_DIR/frontend/node_modules"
LINUX_NODE_MODULES="$APP_DIR/frontend/node_modules_linux"
ACTIVE_OS_FILE="$APP_DIR/frontend/.active_modules_os"

# Attempt to create a test symlink to check if filesystem supports symlinks
USE_SYMLINKS=true
TEST_LINK="$APP_DIR/frontend/.test_symlink"
rm -f "$TEST_LINK"
if ln -s "node_modules_linux" "$TEST_LINK" 2>/dev/null; then
  rm -f "$TEST_LINK"
else
  USE_SYMLINKS=false
fi

if [ "$USE_SYMLINKS" = true ]; then
  if [[ -d "$FRONTEND_NODE_MODULES" && ! -L "$FRONTEND_NODE_MODULES" ]]; then
    echo "  >> Migrating existing node_modules to node_modules_linux..."
    rm -rf "$LINUX_NODE_MODULES"
    mv "$FRONTEND_NODE_MODULES" "$LINUX_NODE_MODULES"
  fi
  rm -f "$FRONTEND_NODE_MODULES"
  mkdir -p "$LINUX_NODE_MODULES"
  ln -sf "node_modules_linux" "$FRONTEND_NODE_MODULES"
else
  # Fallback: Filesystem does not support symlinks (e.g. FAT32/exFAT)
  echo "  >> Filesystem does not support symlinks. Using directory swapping fallback..."
  
  if [[ -L "$FRONTEND_NODE_MODULES" || -f "$FRONTEND_NODE_MODULES" ]]; then
    rm -f "$FRONTEND_NODE_MODULES"
  fi
  
  PREV_OS=""
  if [[ -f "$ACTIVE_OS_FILE" ]]; then
    PREV_OS=$(cat "$ACTIVE_OS_FILE")
  fi
  
  if [[ -d "$FRONTEND_NODE_MODULES" && "$PREV_OS" != "linux" ]]; then
    if [[ -n "$PREV_OS" ]]; then
      echo "  >> Swapping out node_modules to node_modules_$PREV_OS..."
      rm -rf "$APP_DIR/frontend/node_modules_$PREV_OS"
      mv "$FRONTEND_NODE_MODULES" "$APP_DIR/frontend/node_modules_$PREV_OS"
    else
      echo "  >> Saving node_modules as node_modules_windows..."
      rm -rf "$APP_DIR/frontend/node_modules_windows"
      mv "$FRONTEND_NODE_MODULES" "$APP_DIR/frontend/node_modules_windows"
    fi
  fi
  
  if [[ -d "$LINUX_NODE_MODULES" && ! -d "$FRONTEND_NODE_MODULES" ]]; then
    echo "  >> Swapping in node_modules_linux..."
    mv "$LINUX_NODE_MODULES" "$FRONTEND_NODE_MODULES"
  elif [[ ! -d "$FRONTEND_NODE_MODULES" ]]; then
    mkdir -p "$FRONTEND_NODE_MODULES"
  fi
  
  echo "linux" > "$ACTIVE_OS_FILE"
fi

# ── First-time setup check ─────────────────────────────────────────────────
if [[ ! -d "$NODE_DIR" ]]; then
  SETUP_MODE="First-Time Setup"
fi

if [[ ! -x "$NODE_BIN" ]]; then
  SETUP_REASON="Portable Node.js for Linux is missing."
fi

if [[ ! -f "$DIST_INDEX" ]]; then
  SETUP_REASON="Frontend build is missing."
fi

# At minimum we need CPU or Vulkan backend on Linux, and both CLI and server binaries must be executable
CPU_SERVER_PATH="$APP_DIR/backend/linux/cpu/sd-server-cpu"
VULKAN_SERVER_PATH="$APP_DIR/backend/linux/vulkan/sd-server-vulkan"
LLM_CUDA_PATH="$APP_DIR/llm-backend/linux/cuda/llama-server"
LLM_ROCM_PATH="$APP_DIR/llm-backend/linux/rocm/llama-server"
LLM_SYCL_PATH="$APP_DIR/llm-backend/linux/sycl/llama-server"
LLM_VULKAN_PATH="$APP_DIR/llm-backend/linux/vulkan/llama-server"
LLM_CPU_PATH="$APP_DIR/llm-backend/linux/cpu/llama-server"
SPEECH_BACKEND_PATH="$APP_DIR/speech-backend/linux/cpu/whisper-cli"
AUDIO_TTS_BACKEND_PATH="$APP_DIR/tts-runtime/audio-backend/linux/audiocpp_server"
PORTABLE_PYTHON="$APP_DIR/tools/python/bin/python3"
TTS_WORKER_PATH="$SCRIPT_DIR/scripts/workers/tts-worker.py"
TTS_VENV_PY="$APP_DIR/tts-runtime/venv/bin/python"
TTS_VENV_SENTINEL="$APP_DIR/tts-runtime/venv/bin/python"
if [[ ! -x "$CPU_BACKEND_PATH" || ! -x "$CPU_SERVER_PATH" ]] && [[ ! -x "$BACKEND_PATH" || ! -x "$VULKAN_SERVER_PATH" ]]; then
  SETUP_REASON="Linux backend binaries are missing or not executable."
fi
if [[ ! -x "$LLM_CUDA_PATH" && ! -x "$LLM_ROCM_PATH" && ! -x "$LLM_SYCL_PATH" && ! -x "$LLM_VULKAN_PATH" && ! -x "$LLM_CPU_PATH" ]]; then
  SETUP_REASON="Linux llama.cpp text backend is missing or not executable."
fi
if [[ ! -x "$SPEECH_BACKEND_PATH" ]]; then
  SETUP_REASON="Linux whisper.cpp speech backend is missing or not executable."
fi
if [[ ! -x "$PORTABLE_PYTHON" ]]; then
  SETUP_REASON="Portable Python for Linux is missing."
fi
# Auto-setup for TTS GGUF runtimes (audio.cpp) — not (previously, sadly) ez-vcm chatterbox TTS worker
if [[ ! -x "$AUDIO_TTS_BACKEND_PATH" ]]; then
  # No longer a critical error that blocks launch; user can install via UI.
  echo "  [warning] audio.cpp TTS backend not found. TTS features will be disabled."
fi

if [[ -n "$SETUP_REASON" ]]; then
  echo ""
  echo "  ============================================================"
  echo "   UNCENSORED AI STUDIO      |  $PLATFORM_LABEL $SETUP_MODE"
  echo "  ============================================================"
  echo ""
  if [[ "$SETUP_MODE" == "First-Time Setup" ]]; then
    echo "  This looks like your first run on Linux. Setting up automatically..."
  else
    echo "  Uncensored AI Studio needs a quick repair before launch."
  fi
  echo "  Reason: $SETUP_REASON"
  echo "  Models are not downloaded during setup. Download or import them in the app."
  echo ""
  if ! confirm_or_abort "  Press Enter to proceed with setup, Esc/N to cancel."; then
    echo "  Setup aborted."
    exit 1
  fi

  # Clear any existing frontend and backend server processes
  if command -v lsof >/dev/null 2>&1; then
    lsof -t -i:"${FRONTEND_PORT}" -i:8080 -i:"${LLM_PORT}" | xargs kill -9 >/dev/null 2>&1 || true
  elif command -v fuser >/dev/null 2>&1; then
    fuser -k "${FRONTEND_PORT}/tcp" >/dev/null 2>&1 || true
    fuser -k "8080/tcp" >/dev/null 2>&1 || true
    fuser -k "${LLM_PORT}/tcp" >/dev/null 2>&1 || true
  fi

  if ! bash "$SETUP_SCRIPT" $MAX_PERF_FLAG $CUDA_AUTO_FLAG; then
    echo ""
    echo "  [ERROR] Setup failed. Please check the output above."
    confirm_or_abort "  Press Enter to close." || true
    exit 1
  fi
fi

# ── Launch ─────────────────────────────────────────────────────────────────
clear 2>/dev/null || true
echo ""
echo "  ============================================================"
echo "   UNCENSORED AI STUDIO      |  Launching..."
echo "  ============================================================"
echo ""

# Clear frontend and backend ports
if command -v lsof >/dev/null 2>&1; then
  lsof -t -i:"${FRONTEND_PORT}" -i:8080 -i:"${LLM_PORT}" | xargs kill -9 >/dev/null 2>&1 || true
elif command -v fuser >/dev/null 2>&1; then
  fuser -k "${FRONTEND_PORT}/tcp" >/dev/null 2>&1 || true
  fuser -k "8080/tcp" >/dev/null 2>&1 || true
  fuser -k "${LLM_PORT}/tcp" >/dev/null 2>&1 || true
fi

# Start the server
echo "  Starting Uncensored AI Studio..."
export PATH="$NODE_DIR/bin:$PATH"
export FRONTEND_PORT="$FRONTEND_PORT"

# Run Bootstrap
"$NODE_BIN" "$SCRIPT_DIR/scripts/bootstrap.js"

# Run server in background and capture PID
"$NODE_BIN" "$SERVE_SCRIPT" &
SERVER_PID=$!

# Wait for server to be ready
sleep 2

# ── Start public tunnel (localtunnel) — disabled by user request ──────────────
TUNNEL_PID=""
PUBLIC_URL=""
if false; then  # Tunnel disabled
  TUNNEL_URL_FILE="$APP_DIR/portable/tmp/tunnel.url"
  TUNNEL_PID_FILE="$APP_DIR/portable/tmp/tunnel.pid"
  NPM_CACHE_DIR="$PORTABLE_DIR/npm-cache"
  mkdir -p "$APP_DIR/portable/tmp" "$NPM_CACHE_DIR"

  # Fix root-owned files in npm cache (causes EPERM on symlink creation)
  if [ -d "$NPM_CACHE_DIR" ]; then
    find "$NPM_CACHE_DIR" -user root 2>/dev/null | head -500 | xargs chown -f "$(id -u):$(id -g)" 2>/dev/null || true
  fi

  # If the npx cache dir itself is broken, wipe it so npx can recreate cleanly
  NPX_DIR="$NPM_CACHE_DIR/_npx"
  if [ -d "$NPX_DIR" ] && ! touch "$NPX_DIR/.test_write" 2>/dev/null; then
    rm -rf "$NPX_DIR" 2>/dev/null || true
  fi
  rm -f "$NPX_DIR/.test_write" 2>/dev/null || true

  rm -f "$TUNNEL_URL_FILE" "$TUNNEL_PID_FILE"

  SUBDOMAIN="${TUNNEL_SUBDOMAIN:-localaistudio}"
  PUBLIC_URL="https://${SUBDOMAIN}.loca.lt"

  # Use full paths to the portable node/npm/npx — never rely on system ones
  PORTABLE_NPX="$NODE_DIR/bin/npx"
  PORTABLE_NPM="$NODE_DIR/bin/npm"
  PORTABLE_LT="$NODE_DIR/bin/lt"

  # Choose the launcher: prefer npx, fall back to global install
  LT_CMD=""
  if "$PORTABLE_NPX" --yes localtunnel --version >/dev/null 2>&1; then
    LT_CMD="$PORTABLE_NPX --yes localtunnel"
  else
    echo "  [tunnel] npx localtunnel broken, installing globally..."
    "$PORTABLE_NPM" install -g localtunnel 2>&1 && LT_CMD="$PORTABLE_LT"
  fi

  if [ -n "$LT_CMD" ]; then
    # Retry up to 3 times — localtunnel free servers are flaky
    TUNNEL_OK=0
    for ATTEMPT in 1 2 3; do
      echo "  [tunnel] Starting tunnel (attempt $ATTEMPT)..."
      $LT_CMD --port "$FRONTEND_PORT" --subdomain "$SUBDOMAIN" &
      TUNNEL_PID=$!
      echo "$TUNNEL_PID" > "$TUNNEL_PID_FILE"
      sleep 5

      if kill -0 "$TUNNEL_PID" 2>/dev/null; then
        sleep 3
        if kill -0 "$TUNNEL_PID" 2>/dev/null; then
          TUNNEL_OK=1
          break
        fi
      fi
      echo "  [tunnel] Attempt $ATTEMPT failed, retrying..."
      kill "$TUNNEL_PID" 2>/dev/null || true
      wait "$TUNNEL_PID" 2>/dev/null || true
      rm -f "$TUNNEL_PID_FILE"
      sleep 2
    done

    if [[ "$TUNNEL_OK" -eq 1 ]]; then
      echo "$PUBLIC_URL" > "$TUNNEL_URL_FILE"
    else
      echo "  [tunnel] All tunnel attempts failed. Tunnel unavailable."
      TUNNEL_PID=""
      PUBLIC_URL=""
    fi
  else
    echo "  [tunnel] Could not run localtunnel (npx or global install failed)."
    echo "  [tunnel] Try: sudo chown -R $(id -u):$(id -g) \"$NPM_CACHE_DIR\""
    TUNNEL_PID=""
    PUBLIC_URL=""
  fi
fi

# Open browser
if command -v xdg-open >/dev/null 2>&1; then
  echo "  Opening browser at http://localhost:${FRONTEND_PORT}"
  xdg-open "http://localhost:${FRONTEND_PORT}" >/dev/null 2>&1 &
else
  echo "  Open your browser to: http://localhost:${FRONTEND_PORT}"
fi

echo ""
echo "  ============================================================"
echo "   Running!"
echo "   Web UI:     http://localhost:${FRONTEND_PORT}"
if [[ -n "$PUBLIC_URL" ]]; then
echo "   Public URL: ${PUBLIC_URL}"
fi
echo "   GPU API:    Auto-selected by the app (starts at 8080)"
echo "   Text API:   Starts when a GGUF model is loaded (port ${LLM_PORT})"
echo "   Speech:     Managed locally by the app"
echo "   TTS:        Managed locally by the app"
if [[ -n "$PUBLIC_URL" ]]; then
echo ""
echo "   PIN (internet access): 845358"
echo "   Change PIN at: Settings > Security & PIN Access"
fi
echo ""
echo "   Press Ctrl+C in this window to stop all services."
echo "  ============================================================"
echo ""
echo "  DONE. Setup and backend check are complete."
echo "  To get models: open Model Manager -> download a model, or paste a Hugging Face URL."
echo "  The TTS library also offers F5/Habibi, VoxCPM, Kokoro and more."
echo ""

# Cleanup on exit
cleanup() {
  echo ""
  echo "  Shutting down..."
  if [[ -n "$TUNNEL_PID" ]] && kill -0 "$TUNNEL_PID" 2>/dev/null; then
    kill -TERM "$TUNNEL_PID" 2>/dev/null || true
  fi
  if kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    kill -TERM "$SERVER_PID" >/dev/null 2>&1 || true
    sleep 1
    kill -KILL "$SERVER_PID" >/dev/null 2>&1 || true
  fi
  rm -f "$APP_DIR/portable/tmp/tunnel.pid" "$APP_DIR/portable/tmp/tunnel.url" 2>/dev/null
  echo "  Done. Goodbye!"
  exit 0
}
trap cleanup SIGINT SIGTERM

# Keep script alive
wait "$SERVER_PID" || true
cleanup
