#!/bin/bash
# Build portable_uncensored_studio.zip
# Usage: ./scripts/packaging/make-zip.sh [output-path]
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$SCRIPT_DIR"

OUTPUT="${1:-$SCRIPT_DIR/portable_uncensored_studio.zip}"
BUILD_DIR=$(mktemp -d)
echo "Building portable package in $BUILD_DIR"
echo "Output: $OUTPUT"

# Create directory structure
mkdir -p "$BUILD_DIR/UncensoredLocalStudio"
DEST="$BUILD_DIR/UncensoredLocalStudio"

# === Core scripts ===
mkdir -p "$DEST/scripts/server"
cp -v scripts/server/serve.cjs "$DEST/scripts/server/"
cp -v scripts/server/*.json "$DEST/scripts/server/" 2>/dev/null || true

mkdir -p "$DEST/scripts/workers"
cp -v scripts/workers/tts-worker.py "$DEST/scripts/workers/"
cp -v scripts/workers/tts-embed-worker.mjs "$DEST/scripts/workers/"

# === Startup script ===
cp -v start.sh "$DEST/"

# === Frontend (prebuilt) ===
mkdir -p "$DEST/app/dist"
cp -rv app/dist/* "$DEST/app/dist/"

# === TTS voices (built-in) ===
mkdir -p "$DEST/app/tts-voices"
cp -rv app/tts-voices/*.bin "$DEST/app/tts-voices/" 2>/dev/null || true

mkdir -p "$DEST/app/tts-runtime"
# Chatterbox TTS — downloads models via huggingface_hub on first run

# === TTS model cache (Chatterbox) ===
if [ -d "app/tts-cache" ]; then
  mkdir -p "$DEST/app/tts-cache"
  cp -rv app/tts-cache/models--* "$DEST/app/tts-cache/" 2>/dev/null || true
fi

# === TTS config ===
cp -v app/tts-cache/*.json "$DEST/app/tts-cache/" 2>/dev/null || true

# === SD Backend binaries (all platforms) ===
for platform in linux windows darwin; do
  if [ -d "app/backend/$platform" ]; then
    mkdir -p "$DEST/app/backend/$platform"
    cp -rv "app/backend/$platform/"* "$DEST/app/backend/$platform/"
  fi
done

# === LLM backend ===
if [ -d "app/llm-backend" ]; then
  mkdir -p "$DEST/app/llm-backend"
  cp -rv app/llm-backend/* "$DEST/app/llm-backend/" 2>/dev/null || true
fi

# === Speech backend ===
if [ -d "app/speech-backend" ]; then
  mkdir -p "$DEST/app/speech-backend"
  cp -rv app/speech-backend/* "$DEST/app/speech-backend/" 2>/dev/null || true
fi

# === Config ===
mkdir -p "$DEST/app/config"
cp -v app/config/*.json "$DEST/app/config/" 2>/dev/null || true

# === Tools (portable Node.js) ===
if [ -d "app/tools" ]; then
  mkdir -p "$DEST/app/tools"
  cp -rv app/tools/* "$DEST/app/tools/" 2>/dev/null || true
fi

# === Model downloader script ===
cat > "$DEST/download-models.sh" << 'DLSHEOF'
#!/bin/bash
# Post-extraction model downloader
# Run this after unzipping to download large models (SD, video)
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

echo "Downloading models for Uncensored Local Studio..."
echo "This may take a while (10+ GB total)."
echo ""

# SD base model (required for image gen)
if [ ! -f "app/models/sd-base/model.safetensors" ]; then
  echo "[1/5] SD 1.5 base model (4.5 GB)..."
  mkdir -p app/models/sd-base
  if command -v huggingface-cli &>/dev/null; then
    huggingface-cli download runwayml/stable-diffusion-v1-5 \
      --local-dir app/models/sd-base \
      --filename v1-5-pruned-emaonly.safetensors
  else
    echo "  WARNING: huggingface-cli not found. Install it:"
    echo "  pip install huggingface_hub"
    echo "  Manual download: https://huggingface.co/runwayml/stable-diffusion-v1-5"
  fi
fi

# SDXL model (optional, better quality)
if [ ! -d "app/models/sdxl-base" ]; then
  echo "[2/5] SDXL base model (optional, 6.9 GB)..."
  mkdir -p app/models/sdxl-base
  if command -v huggingface-cli &>/dev/null; then
    huggingface-cli download stabilityai/stable-diffusion-xl-base-1.0 \
      --local-dir app/models/sdxl-base
  else
    echo "  Skipped (huggingface-cli not found)"
  fi
fi

# VAEs
if [ ! -f "app/models/vae/vae-ft-mse-840000-ema-pruned.safetensors" ]; then
  echo "[3/5] VAE models..."
  mkdir -p app/models/vae
  curl -L -o app/models/vae/vae-ft-mse-840000-ema-pruned.safetensors \
    https://huggingface.co/stabilityai/sd-vae-ft-mse-original/resolve/main/vae-ft-mse-840000-ema-pruned.safetensors
fi

# Video models
if [ ! -d "app/video-models" ]; then
  echo "[4/5] Video generation models..."
  mkdir -p app/video-models
  echo "  See README for video model sources"
fi

# TTS runtime (Chatterbox)
if [ ! -d "app/tts-runtime" ]; then
  echo "[5/5] Creating TTS runtime directory..."
  mkdir -p app/tts-runtime/node_modules
fi

echo ""
echo "Done! Run ./start.sh to launch the studio."
DLSHEOF
chmod +x "$DEST/download-models.sh"

# === README ===
cat > "$DEST/README.txt" << 'EOF'
═══════════════════════════════════════════════
 Uncensored Local Studio - Portable Edition
═══════════════════════════════════════════════

SYSTEM REQUIREMENTS
- OS: Linux, Windows (WSL2), macOS
- RAM: 8 GB minimum (16 GB+ recommended)
- Disk: 2 GB (base) / 20 GB+ (with all models)
- GPU: Optional (NVIDIA CUDA, AMD ROCm, Apple Metal, Intel/NPU)
- Works on CPU-only with 16 GB RAM!

QUICK START
1. Run models downloader (one-time):
     ./download-models.sh
   (Or download models manually - see below)

2. Start the server:
     ./start.sh
   (Auto-detects your GPU and configures accordingly)

3. Open browser to http://localhost:1420

FEATURES
- Text-to-Speech (Kokoro + custom voice uploads)
- Image Generation (SD 1.5 / SDXL with CPU/GPU)
- Video Generation (with any backend)
- LLM Chat (local models)
- Speech-to-Text (Whisper)

CUSTOM VOICE UPLOAD
1. Upload any audio file (mp3, wav, mp4, ogg, flac, webm)
2. Or upload a Kokoro .bin embedding file directly
3. Your voice will appear in the TTS dropdown

HARDWARE ACCELERATION
The startup script auto-detects:
- NVIDIA → CUDA backend
- AMD (with ROCm) → ROCm backend
- Intel/iGPU → Vulkan backend
- No GPU → CPU backend

CPU/HARDWARE CONFIGURATION
Edit environment variables before starting:
  SD_USE_GPU=false        # Force CPU mode
  SD_THREADS=4            # CPU threads
  SD_VAE_ON_CPU=true      # Run VAE on CPU
  TTS_DEVICE=cpu          # TTS on CPU

BACKEND BINARIES INCLUDED
- Linux: sd.cpp (CPU + Vulkan versions)
- Windows: sd.cpp (CPU + CUDA versions)
- macOS: metal backend
- More: see app/backend/

SUPPORT
- Report issues: https://github.com/anomalyco/opencode/issues
EOF

# Now create the ZIP
echo ""
echo "Creating zip archive (this may take a while)..."
echo ""

cd "$BUILD_DIR"

# Exclude node_modules from zip (too large, will be re-downloaded)
zip -r -9 "$OUTPUT" "UncensoredLocalStudio" \
  -x "UncensoredLocalStudio/app/tts-runtime/node_modules/*" \
  -x "UncensoredLocalStudio/app/backend/**/sd" \
  -x "UncensoredLocalStudio/app/backend/**/*.exe" \
  -x "UncensoredLocalStudio/app/models/*" \
  -x "UncensoredLocalStudio/app/video-models/*" \
  -x "UncensoredLocalStudio/app/tts-outputs/*" \
  -x "UncensoredLocalStudio/app/transcriptions/*" \
  -x "UncensoredLocalStudio/app/chat-history/*" \
  -x "UncensoredLocalStudio/app/cache/*" \
  2>&1

echo ""
ZIP_SIZE=$(du -h "$OUTPUT" | cut -f1)
echo "✅ Package created: $OUTPUT"
echo "   Size: $ZIP_SIZE"
echo "   To use: unzip $OUTPUT && cd UncensoredLocalStudio && ./download-models.sh && ./start.sh"

cd "$SCRIPT_DIR"
rm -rf "$BUILD_DIR"
