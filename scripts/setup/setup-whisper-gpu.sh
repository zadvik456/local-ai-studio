#!/usr/bin/env bash
#
# Builds whisper.cpp with GPU acceleration into app/speech-backend/.
# - Vulkan  : universal GPU backend (AMD, Intel, NVIDIA, older GPUs) - always built on Linux
# - CUDA    : NVIDIA-only, built when an NVIDIA GPU is detected (or --with-cuda is passed)
# - Metal   : macOS Apple Silicon
# Falls back cleanly to CPU-only if build tools are missing.
#
# Usage: bash scripts/setup/setup-whisper-gpu.sh [--with-cuda]
#

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(dirname "$(dirname "$SCRIPT_DIR")")"
APP_DIR="$ROOT_DIR/app"
TOOLS_DIR="$APP_DIR/tools"
PLATFORM="$(uname -s)"
ARCH="$(uname -m)"

WITH_CUDA=0
for arg in "$@"; do
  case "$arg" in
    --with-cuda) WITH_CUDA=1 ;;
  esac
done

print_ok()   { echo "   OK   $1"; }
print_info() { echo "   >>   $1"; }
print_warn() { echo "   !!   $1"; }
print_fail() { echo "   XX   $1"; }

has_command() { command -v "$1" >/dev/null 2>&1; }

has_nvidia_gpu() {
  if has_command nvidia-smi && nvidia-smi >/dev/null 2>&1; then return 0; fi
  if [[ -d /sys/bus/pci/devices ]] && grep -Ril "0x10de" /sys/bus/pci/devices/*/vendor >/dev/null 2>&1; then return 0; fi
  return 1
}

has_amd_gpu() {
  if has_command rocminfo && rocminfo >/dev/null 2>&1; then return 0; fi
  if [[ -d /sys/bus/pci/devices ]] && grep -Ril "0x1002" /sys/bus/pci/devices/*/vendor >/dev/null 2>&1; then return 0; fi
  return 1
}

build_whisper() {
  local variant="$1" dest="$2" cuda_flag="$3" vulkan_flag="$4"
  if [[ -x "$dest/whisper-cli" ]]; then
    print_ok "whisper.cpp $variant backend already ready: $dest"
    return 0
  fi
  if ! has_command cmake || ! has_command make; then
    print_warn "cmake/make not available; cannot build whisper.cpp $variant backend."
    return 1
  fi

  local src="$TOOLS_DIR/whisper-cpp-src"
  if [[ ! -f "$src/CMakeLists.txt" ]]; then
    print_info "Cloning whisper.cpp source into $src..."
    rm -rf "$src"
    mkdir -p "$TOOLS_DIR"
    git clone --depth 1 https://github.com/ggml-org/whisper.cpp.git "$src" || {
      print_fail "Failed to clone whisper.cpp."
      return 1
    }
  fi

  local build_dir="$TOOLS_DIR/whisper-$variant-build"
  print_info "Configuring whisper.cpp ($variant)..."
  cmake -S "$src" -B "$build_dir" \
    -DGGML_VULKAN="$vulkan_flag" \
    -DGGML_VULKAN_RUN_TESTS=OFF \
    -DGGML_CUDA="$cuda_flag" \
    -DGGML_HIP=OFF \
    -DBUILD_SHARED_LIBS=OFF \
    -DCMAKE_BUILD_TYPE=Release || {
    print_warn "cmake configure failed for $variant (missing compiler/vulkan SDK?). Skipping."
    return 1
  }

  print_info "Building whisper.cpp ($variant)..."
  local jobs
  jobs="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)"
  cmake --build "$build_dir" --config Release -j"$jobs" || {
    print_warn "whisper.cpp $variant build failed. Skipping."
    return 1
  }

  mkdir -p "$dest"
  cp "$build_dir/bin/whisper-cli" "$dest/whisper-cli"
  cp "$build_dir/bin/whisper-server" "$dest/whisper-server"
  chmod +x "$dest/whisper-cli" "$dest/whisper-server"
  print_ok "whisper.cpp $variant backend built and installed: $dest"
  return 0
}

if [[ "$PLATFORM" == "Linux" ]]; then
  if [[ "$ARCH" == "aarch64" || "$ARCH" == "arm64" ]]; then
    print_info "arm64 Linux detected; Vulkan whisper build not available for this arch."
    exit 0
  fi
  # Vulkan backend: universal GPU (AMD/Intel/NVIDIA). Requires cmake + Vulkan SDK headers.
  if has_command cmake && [[ -f /usr/include/vulkan/vulkan.h ]]; then
    build_whisper "vulkan" "$APP_DIR/speech-backend/linux/vulkan" "OFF" "ON"
  else
    print_warn "Vulkan SDK headers (/usr/include/vulkan/vulkan.h) not found. Vulkan whisper backend skipped; CPU-only will be used."
  fi
  # NVIDIA CUDA backend (optional, only when NVIDIA GPU present / --with-cuda passed).
  if [[ $WITH_CUDA -eq 1 ]] || has_nvidia_gpu; then
    build_whisper "cuda" "$APP_DIR/speech-backend/linux/cuda" "ON" "OFF"
  fi
elif [[ "$PLATFORM" == "Darwin" ]]; then
  print_info "macOS uses the Metal backend via Homebrew-installed whisper.cpp; no build needed."
else
  print_fail "Unsupported platform: $PLATFORM"
  exit 1
fi

exit 0