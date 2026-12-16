#  Uncensored AI Studio

<p align="center">
  <strong>A premium, zero-configuration local AI studio and offline GUI for Stable Diffusion (Image Generation), LLMs (Chat), Whisper (Speech-to-Text), and Kokoro (Text-to-Speech). Powered by hardware-accelerated GPU and NPU execution on Windows, Linux, and macOS.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Offline-100%25-green?style=for-the-badge&logo=offline" alt="100% Offline" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20Linux%20%7C%20macOS-blue?style=for-the-badge" alt="Platforms" />
  <img src="https://img.shields.io/badge/License-MIT-orange?style=for-the-badge" alt="License" />
</p>

<p align="center">
  📦 <strong>Source code and releases:</strong> <a href="https://github.com/zadvik456/local-ai-studio">https://github.com/zadvik456/local-ai-studio</a>
</p>

<p align="center">
  🎥 <strong>Watch the Setup & Demo Video:</strong> <a href="https://youtu.be/qvamkqmLPn8">https://youtu.be/qvamkqmLPn8</a>
</p>

<p align="center">
  <a href="https://youtu.be/qvamkqmLPn8">
    <img src="https://img.youtube.com/vi/qvamkqmLPn8/maxresdefault.jpg" alt="Uncensored AI Studio Video Tutorial" width="800" style="border-radius: 8px;" />
  </a>
</p>

---


## 📖 Table of Contents
* [Clone the Repository](#clone-the-repository)
* [What is Uncensored AI Studio?](#what-is-uncensored-ai-studio)
* [Key Features](#key-features)
* [Workspace & Engine Architecture](#workspace-architecture)
* [Supported Models](#supported-models)
* [Folder Architecture](#folder-architecture)
* [Getting Started](#getting-started)
  * [Windows Setup](#windows-setup)
  * [Linux Setup](#linux-setup)
  * [macOS Setup](#macos-setup)
* [Hardware Compatibility & Acceleration](#hardware-compatibility-acceleration)
* [Troubleshooting & FAQ](#troubleshooting-faq)
* [Building From Source](#building-from-source)
* [Licensing](#licensing)

---

## <a id="clone-the-repository"></a>📦 Clone the Repository

```bash
git clone https://github.com/zadvik456/local-ai-studio.git
cd local-ai-studio
```

That folder is the whole app. Models, backends and outputs stay inside it. The repository is [github.com/zadvik456/local-ai-studio](https://github.com/zadvik456/local-ai-studio). Put problems and model requests in its Issues tab.

---

## <a id="what-is-uncensored-ai-studio"></a>📖 What is Uncensored AI Studio?

**Uncensored AI Studio** is a completely offline, zero-setup, self-contained AI studio for Windows, Linux, and macOS. Unlike cloud-based AI systems, it runs entirely on your own hardware with no censorship, tracking, subscriptions, or login requirements.

It unifies four major local AI capabilities into one high-performance desktop interface:
1. **🎨 Image Generation (Stable Diffusion):** Generate and edit high-quality images offline using `.safetensors`, `.gguf`, or `.ckpt` model weights.
2. **💬 Text Chat (LLMs):** Converse privately with open-source language models (GGUF format) powered by official, high-performance `llama.cpp` backends.
3. **🎙️ Speech-to-Text (Whisper):** Transcribe voice recordings and speech to text in real-time with an integrated `whisper.cpp` engine.
4. **🗣️ Text-to-Speech (Kokoro TTS):** Convert text outputs into highly natural, lifelike vocal audio offline using the `Kokoro-82M` ONNX model.

---

## <a id="key-features"></a>🌟 Key Features

*   **100% Offline & Private:** Run inferences locally. No internet, telemetry, cloud logging, or API keys required.
*   **Zero-Install Portability:** Entire runtime (Node.js, models, GPU backends) is self-contained. Zero global system environment changes.
*   **Auto-Configured Acceleration:** Auto-detects hardware specs to load CUDA (Nvidia), ROCm (AMD), Vulkan (Intel/AMD/NVIDIA), Metal (macOS), or OpenVINO (Intel NPU) backends.
*   **Integrated Model Manager:** Paste Hugging Face URLs to download weights directly, or drag-and-drop local weights to import them.
*   **Live Performance Monitor:** Track CPU, RAM, GPU, and VRAM utilization in real-time directly inside the web UI.
*   **Local Output Gallery:** Saves generated images side-by-side with prompt parameters and metadata JSON files.
*   **Full sd.cpp Sampling Control:** Pick any sampler (21 methods, `euler` to `lms`) and any scheduler (`auto`, `karras`, `exponential`, `beta` and more), set CLIP skip and distilled guidance, on both the image and the video generator.
*   **LoRA Multi-Select in the Model Manager:** All LoRA files live in `app/lora-image-models/`. Tick several of them and set a weight for each in **Model Manager → Image → LoRA image models**. The app adds `<lora:name:weight>` tags to the prompt for the image and the video generator.
*   **One Downloads Popup:** Every download shows in one place: image, text, speech and voice models. Each line shows the file name, percent, size sent, speed and time left.
*   **Import Progress:** A model import shows its file name, percent, MB/GB copied and speed, and the new file appears in the list when it is done.
*   **Context Bar in Text Chat:** A bar above the chat shows how much of the model context window is used, as a percent and as tokens.
*   **DeepThink and Web Search:** Both switches sit in the chat box and show on or off. DeepThink works with thinking models and with models that have no thinking switch. Web search runs on the message and on an attached file.
*   **Any File Size in Chat:** Attach a small or a 1 GB file. Pictures are scaled down before they are sent, and the start of a long text file is used so the chat always answers.
*   **Image and Video Scraper:** Search many web sources at once, filter by normal or uncensored, open a full-screen viewer, keep an image as a reference, or save a video into the history strip. The server proxies hotlink-protected files.
*   **Negative Prompt and Add to Last Image:** Keep unwanted content out of the image, and edit the last result with a short extra prompt.
*   **One-Click Backend Updates:** **Settings → Backend Updates** checks llama.cpp, stable-diffusion.cpp, audio.cpp and whisper.cpp, downloads the build that matches your system, swaps it in and keeps a backup. A source-only release is reported as "no matching build" and nothing is touched.
*   **Checked Voice Models:** Before a TTS GGUF is imported or loaded, the app reads its header. A package that audio.cpp cannot load is refused with a plain reason instead of a crash.
*   **Video Script Pack:** `VIDEO-SCRIPT.md` holds a ready-to-record script, titles, thumbnail idea, description, tags and a guide that keeps the video from looking AI-made.

---

## <a id="workspace-architecture"></a>⚙️ Workspace & Engine Architecture

To avoid exhausting system RAM or VRAM, text and image engines are mutually exclusive by default. You can switch between workspaces inside the UI:

*   **Image Generation Workspace:** Uses a dedicated `stable-diffusion.cpp` backend node. Model weights are stored in `app/models/`.
*   **Text Chat Workspace:** Uses a portable `llama.cpp` server backend. Model weights (.gguf) are stored in `app/llm-models/`. A small Qwen2.5 Coder starter model can be downloaded directly from the Text Chat panel.
*   **Speech Worker (Whisper):** Runs a localized `whisper-cli` process to convert your vocal input to text.
*   **Audio Output (Kokoro TTS):** Utilizes `kokoro-js` locally on the server side to read responses in natural voices.

---

## <a id="supported-models"></a>Supported Models

The app is designed around single-file local models that can be loaded directly by the bundled backend engines.

### Image generation

| Model type | Supported | Put files in | Notes |
| :--- | :--- | :--- | :--- |
| Stable Diffusion 1.5 checkpoints | Yes | `app/models/` | Best compatibility. Use `.safetensors` or `.ckpt` files. |
| SDXL checkpoints | Yes | `app/models/` | Supported as single-file checkpoints. Requires more RAM/VRAM than SD 1.5. |
| Single-file SD/SDXL GGUF checkpoints | Limited | `app/models/` | Only complete single-file checkpoints are supported. |
| OpenVINO image model folders | Intel NPU only | `app/openvino-models/` | Download from the Model Manager after running the OpenVINO setup. |
| CoreML image models | Apple Silicon only | `app/models/` | Requires macOS on Apple Silicon and the CoreML setup path. |
| Flux, HiDream, Hunyuan, Wan, Qwen Image, Z-Image workflows | No | N/A | These usually require separate diffusion, VAE, and text encoder files and are not one-click checkpoint loads in this app. |
| LoRA files | Yes | `app/lora-image-models/` | Not loaded as a model. Tick them in **Model Manager → Image → LoRA image models**. The app adds `<lora:name:weight>` to the prompt. |
| ControlNet, VAE-only, text-encoder-only, or diffusion-only files | No | N/A | These are companion files, not standalone image models. |

Known-good image models available from the Model Manager:

| Name | Filename | Type | Approx. size | Recommended use |
| :--- | :--- | :--- | :--- | :--- |
| Juggernaut XL v9 Lightning | `Juggernaut_RunDiffusionPhoto2_Lightning_4Steps.safetensors` | SDXL | 6.6 GB | High-quality photorealism on mid/high tier machines. |
| DreamShaper XL Lightning | `DreamShaperXL_Lightning.safetensors` | SDXL | 6.6 GB | General SDXL images, fantasy, renders, and illustration. |
| DreamShaper 8 | `DreamShaper_8_pruned.safetensors` | SD 1.5 | 2.1 GB | Faster, lower-memory image generation. |
| CyberRealistic V8 | `CyberRealistic_V8_FP16.safetensors` | SD 1.5 | 2.0 GB | Realistic SD 1.5 images and lower-memory systems. |
| Rev Animated | `rev-animated-v1-2-2.safetensors` | SD 1.5 | 2.0 GB | Stylized/anime SD 1.5 images. |
| LCM DreamShaper OpenVINO | `OpenVINO/LCM_Dreamshaper_v7-fp16-ov` | OpenVINO | 2.7 GB | Intel Core Ultra NPU test model. |

### Text, speech, and TTS

| Workspace | Supported model files | Put files in | Notes |
| :--- | :--- | :--- | :--- |
| Text Chat | `.gguf` llama.cpp models | `app/llm-models/` | Use single-file GGUF chat/instruct models. Vision models may also require a matching `mmproj` file. |
| Speech-to-Text | whisper.cpp `.bin` models | `app/speech-models/` | Use Whisper GGML/whisper.cpp model files. |
| Text-to-Speech | audio.cpp GGUF voices (VibeVoice, Kokoro, VoxCPM, Chatterbox, ZONOS and more) | `app/tts-models/` | Install from the TTS model library, or import a `.gguf` file. Use the Q8_0 or BF16 package when one exists (see the troubleshooting note below). |

### Advanced generation options

Both generators send the same options to `stable-diffusion.cpp`:

| Option | Values | Where |
| :--- | :--- | :--- |
| Sampler | 21 methods: `euler`, `euler_a`, `heun`, `dpm2`, `dpm++2s_a`, `dpm++2m`, `dpm++2mv2`, `ipndm`, `ipndm_v`, `lcm`, `ddim_trailing`, `tcd`, `res_multistep`, `res_2s`, `er_sde`, `euler_cfg_pp`, `euler_a_cfg_pp`, `euler_ge`, `dpm++2m_sde`, `dpm++2m_sde_bt`, `lms` | Sampling Options |
| Scheduler | `auto`, `discrete`, `karras`, `exponential`, `ays`, `gits`, `sgm_uniform`, `simple`, `smoothstep`, `kl_optimal`, `lcm`, `bong_tangent`, `ltx2`, `logit_normal`, `flux2`, `flux`, `beta`, `llada_image` | Sampling Options |
| CLIP skip | 1 to 12 | Sampling Options |
| Guidance | 0 to 30 (`0` = model default) | Sampling Options |
| LoRA | Any `.safetensors`, `.pt`, `.pth`, `.bin` or `.gguf` file in `app/lora-image-models/` (subfolders are read too) | Model Manager → Image → LoRA image models |

A sampler or CLIP skip change restarts the image backend one time. Scheduler and guidance changes do the same. The video generator passes them to each job.

> [!NOTE]
> Linux release binaries are built for Ubuntu 24.04-era systems and require `glibc 2.38+` plus `GLIBCXX_3.4.32+`. On older Ubuntu/Debian VMs, a model such as CyberRealistic may be valid but the backend can still fail before loading it. Upgrade the VM OS or build the backend from source.

---

## <a id="folder-architecture"></a>📁 Folder Architecture

```
local-ai-studio/
├── windows.bat                # Windows Launcher (Double-click entrypoint)
├── linux.sh                   # Linux Launcher (Terminal entrypoint)
├── mac.sh                     # macOS Launcher (Terminal entrypoint)
├── LICENSE                    # MIT Open Source License
├── .gitignore                 # Excludes models and output images from version control
├── README.md                  # Detailed system documentation
├── VIDEO-SCRIPT.md            # Script, titles and recording guide for a demo video
├── scripts/
│   ├── setup/                 # Platform setup and backend installers
│   ├── reset/                 # Clean install & environment repair
│   ├── server/                # UI web server and backend lifecycle manager
│   ├── workers/               # Local worker processes
│   ├── build/                 # Optional source build helpers
│   └── config/                # Runtime configuration catalogs
└── app/
    ├── frontend/              # UI source code (Vite + React)
    ├── models/                # Place image weights here (.safetensors, .gguf, .ckpt)
    ├── lora-image-models/     # Place LoRA files here (picked in Model Manager)
    ├── llm-models/            # Place text GGUF weights here
    └── outputs/               # Saved images and parameters metadata
```

---

## <a id="getting-started"></a>🚀 Getting Started

Ensure you have a modern web browser installed. Follow the quick guide below for your platform:

### Windows Setup

1. **Launch:** Double-click **`windows.bat`**.
   > [!NOTE]
   > On the first run, the script will automatically download a portable Node.js runtime and configure pre-compiled GPU/CPU backend binaries.
2. **Add Models:** Drop `.safetensors`, `.gguf`, or `.ckpt` weights into `app/models/` (or download them via the **Model Manager** tab in the UI).
3. **Generate:** Open `http://localhost:1420` in your browser, select your model, and write a prompt.

### Linux Setup

1. **Make executable:** Open a terminal in the project folder and make the script executable:
   ```bash
   chmod +x linux.sh
   ```
2. **Launch:** Run **`./linux.sh`**.
   - **NVIDIA GPU Users:** You will be prompted to set up the high-performance **CUDA** backend (downloads prebuilt or automatically compiles from source as a fallback).
   - **AMD Radeon Performance:** Run with **`./linux.sh --max-perf`** to add the ROCm backend (~1.3 GB download).
   - **Intel Core Ultra NPU:** Run with **`./linux.sh --setup-openvino`** to configure Intel NPU support (requires Intel Linux NPU driver).
3. **Add Models:** Drop your weights into `app/models/` or download them via the **Model Manager** tab.
4. **Generate:** Open `http://localhost:1420` in your browser.

### macOS Setup

1. **Make executable:** Open a terminal in the project folder and make the script executable:
   ```bash
   chmod +x mac.sh
   ```
2. **Launch:** Run **`./mac.sh`**.
   > [!IMPORTANT]
   > The prebuilt macOS backend is optimized for **Apple Silicon (M1 or newer)** and uses **Metal** GPU acceleration. *(macOS Intel hardware is completely unsupported)*.
3. **Add Models:** Drop your weights into `app/models/` or download them via the **Model Manager** tab.
4. **Generate:** Open `http://localhost:1420` in your browser.

---

## <a id="hardware-compatibility-acceleration"></a>🖥️ Hardware Compatibility & Acceleration

### Windows

| GPU Vendor | Tech | Status | Notes |
| :--- | :--- | :--- | :--- |
| **Nvidia** | CUDA | ✅ Native | Maps `sd-cuda.exe` with Nvidia SDK 12 optimizations. |
| **AMD Radeon** | Vulkan | ✅ Native | Maps `sd-vulkan.exe` with Vulkan API acceleration. |
| **Intel Arc** | Vulkan | ✅ Native | Maps `sd-vulkan.exe` for Intel hardware. |
| **Integrated / None** | CPU | ⚠️ Fallback | Runs on logical CPU threads (slow). |

### Linux

| GPU Vendor | Primary | Fallback | Notes |
| :--- | :--- | :--- | :--- |
| **NVIDIA** | CUDA / Vulkan | Vulkan / CPU | Auto-detects NVIDIA. Prompt-driven CUDA setup downloads prebuilt or compiles from source. Falls back to Vulkan for GTX. |
| **AMD Radeon** | ROCm | Vulkan | ROCm provides best AMD performance when host ROCm drivers are available. |
| **Intel Arc / integrated** | Vulkan | CPU | Cross-vendor Vulkan support. |
| **Intel Core Ultra NPU** | OpenVINO NPU | CPU | Requires the Intel Linux NPU driver, kernel 6.6+, Python 3, and `./linux.sh --setup-openvino`. |
| **Integrated / None** | CPU | — | Runs on logical CPU threads (slow). |

### macOS

| Hardware | Primary | Fallback | Notes |
| :--- | :--- | :--- | :--- |
| **Apple Silicon (M1 or newer)** | Metal | CPU | Uses the official Darwin arm64 stable-diffusion.cpp backend. |

> [!IMPORTANT]
> **System Requirements & Notes:**
> - **64-bit Windows 10 or Windows 11** is required for the portable Node.js 22 runtime used by the Windows launcher.
> - **glibc 2.38 or newer** is required for the prebuilt Linux backends (Ubuntu 24.04, Fedora 40+, etc.). The setup script will warn you if your glibc is older.
> - **Linux OpenVINO NPU:** Intel Core Ultra, x86_64 Linux, kernel 6.6+, a working `/dev/accel/accel0` device, Python 3 with `venv`, and the Intel Linux NPU driver are required.

---

## <a id="troubleshooting-faq"></a>🛠️ Troubleshooting & FAQ

<details>
  <summary><strong> Reset Environment: If a build fails or you want to clear dependencies</strong></summary>
  <p>Run <code>scripts/reset/reset.ps1</code> (Windows) or <code>scripts/reset/reset.sh</code> (Linux/macOS). This will clear temporary compilation and package caches to repair your environment. <em>(Note: This preserves your model weights and generated output images).</em></p>
</details>

<details>
  <summary><strong> Linux backends fail to start with <code>GLIBC_2.38 not found</code></strong></summary>
  <p>The prebuilt binaries require glibc 2.38+ (e.g. Ubuntu 24.04). If your distribution uses an older glibc version, you can upgrade your operating system or compile the backend from source (see the <a href="#building-from-source">Building From Source</a> guide below).</p>
</details>

<details>
  <summary><strong> Port Conflicts: Default port address already busy</strong></summary>
  <p>The web user interface runs on port <code>1420</code> by default. The GPU backend manager attempts to bind to port <code>8080</code> first, then automatically detects and falls back to a free system port if <code>8080</code> is already occupied.</p>
</details>

<details>
  <summary><strong> Linux ROCm not loading for AMD Radeon GPUs</strong></summary>
  <p>Ensure your AMD GPU hardware and host kernel are fully compatible with ROCm 7.13. If ROCm fails to initialize correctly, the application will automatically fall back to Vulkan acceleration.</p>
</details>

<details>
  <summary><strong> Linux uses the integrated GPU instead of the discrete GPU</strong></summary>
  <p>On dual-GPU Linux systems, Vulkan device order can put the integrated Intel GPU at <code>vulkan0</code> and the discrete AMD/NVIDIA GPU at <code>vulkan1</code>. The launcher now tries to prefer a discrete Vulkan device when <code>vulkaninfo --summary</code> is available. To force a device manually, start the app with <code>SD_VULKAN_DEVICE=vulkan1 ./linux.sh</code> or use another index such as <code>vulkan0</code>/<code>vulkan2</code>.</p>
</details>

<details>
  <summary><strong> Windows exits with code <code>3221225781</code> (0xC0000135)</strong></summary>
  <p>This code means Windows could not locate a required backend DLL:</p>
  <ul>
    <li><strong>For AMD/Intel Vulkan:</strong> Update your GPU driver to one with full Vulkan runtime support, then rerun the setup script to restore <code>app/backend/win/vulkan/</code>.</li>
    <li><strong>For NVIDIA CUDA:</strong> Install or update your NVIDIA graphics driver, then rerun the setup script to restore the CUDA runtime DLLs.</li>
  </ul>
</details>

<details>
  <summary><strong> TTS error: <code>quantized tensor byte size mismatch: model.acoustic_tokenizer.decoder.upsample_layers.2.0.convtr.convtr.weight</code></strong></summary>
  <p>The voice file is built wrong, not your machine. VibeVoice needs its convolution weights in a 16-bit layout, and some community packages (for example <code>vibevoice-1.5b-q4-ios.gguf</code>) store them as <code>Q4_K</code>. No audio.cpp build can load that file. Delete it and install <strong>VibeVoice 1.5B Q8_0</strong> (about 3.2 GB) from the TTS model library. The app now checks a voice file before import and before load, and shows this reason instead of the raw error.</p>
</details>

<details>
  <summary><strong> Backend update says "no matching build" for whisper.cpp</strong></summary>
  <p>The latest whisper.cpp release ships source only, with no prebuilt binary for your system. Nothing is downloaded and the installed build keeps working. This is not an error. Use <strong>Check versions only</strong> to confirm the version numbers without downloading anything.</p>
</details>

<details>
  <summary><strong> Generation shows "server is not responding or crashed"</strong></summary>
  <p>This indicates that the local backend engine process terminated. Check your launch terminal (where you executed <code>windows.bat</code>, <code>./linux.sh</code>, or <code>./mac.sh</code>) for the exact console error. Common causes include glibc version mismatches, missing Vulkan drivers, or system out-of-memory (OOM) issues.</p>
</details>

---

## <a id="building-from-source"></a>🔨 Building From Source

The setup script (`scripts/setup/setup.sh`) now automates building and setting up the CUDA backend from source when selected. If you want to manually build all backends (CPU, Vulkan, and CUDA) at once, you can run the included `scripts/build/build_from_source.sh` script.

For macOS, the included `scripts/build/build_from_source.sh` builds the Metal backend and copies it to `app/backend/mac/sd`.

### Requirements
- `git`, `cmake`, `make` (or `ninja`), and a C++17 compiler (`g++` / `clang++`).
- For **CUDA**: the NVIDIA CUDA toolkit (`nvcc`) must be on your `PATH`.
- For **Vulkan**: the Vulkan SDK / loader and a compatible driver.
- For **ROCm**: AMD ROCm development libraries.
- For **macOS Metal**: Apple Command Line Tools or Xcode.

### Build commands

```bash
# 1. Clone upstream
git clone https://github.com/leejet/stable-diffusion.cpp.git
cd stable-diffusion.cpp
mkdir build && cd build

# 2. Configure for your backend (pick ONE)
# CPU only
cmake .. -DSD_BUILD_SHARED_LIBS=ON -DCMAKE_BUILD_TYPE=Release

# CUDA
cmake .. -DSD_CUDA=ON -DSD_BUILD_SHARED_LIBS=ON -DCMAKE_BUILD_TYPE=Release

# Vulkan
cmake .. -DSD_VULKAN=ON -DSD_BUILD_SHARED_LIBS=ON -DCMAKE_BUILD_TYPE=Release

# ROCm
cmake .. -DSD_HIPBLAS=ON -DSD_BUILD_SHARED_LIBS=ON -DCMAKE_BUILD_TYPE=Release

# macOS Metal
cmake .. -DSD_METAL=ON -DSD_BUILD_SHARED_LIBS=ON -DCMAKE_BUILD_TYPE=Release

# 3. Build
cmake --build . --config Release -j$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu)

# 4. Copy the binaries into this project
cp bin/sd* /path/to/local-ai-studio/app/backend/linux/<backend>/
```

After copying, rename the server binary to match what `scripts/server/serve.cjs` expects:
- Vulkan: `sd` → `sd-vulkan`
- ROCm: `sd` → `sd-rocm`

Then restart the app with `./linux.sh` (Linux) or `./mac.sh` (macOS).

---

## <a id="licensing"></a>📝 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file. Bundles [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) (MIT License). Model weights are subject to their respective creators' licenses.

---

## Benchmarks

Measured on the development machine (AMD Ryzen 7 PRO 7840HS, Radeon 780M, 13 GB RAM, models on a USB drive):

| Task | Model | Backend | Result |
|---|---|---|---|
| Image, 512x512, 20 steps | CyberRealistic V9 FP16 | CPU | about 3 min 54 s |
| Image, 512x512, 20 steps | CyberRealistic V9 FP16 | Vulkan | under 1 min (GPU backend) |
| Text chat | Gemma 2 2B Q4_K_M | CPU | streaming answer in a few seconds |
| TTS, 35 characters | VoxCPM 0.5B Q8_0 | CPU | 80.7 s |
| Model load, image | CyberRealistic V9 FP16 (2.0 GB) | Vulkan | under 2 s |
| Model load, text | Gemma 2 2B (1.6 GB) | CPU | a few seconds |

These are examples, not promises. Speed depends on the CPU, GPU, disk and model size.

## Tests in this version

Run on Linux, Vulkan backend, on 13 December 2026:

| Test | Result |
|---|---|
| `POST /api/image/scraper` with query `cat` | `ok: true`, 4 real image URLs in 10.7 s |
| `POST /api/video/scraper` with query `cat` | `ok: true`, Wikimedia video results in 21 s |
| `GET /api/image/sources` | 34 sources |
| `GET /api/video/sources` | 76 sources |
| Save and read scraper settings | Settings stored in `app/config/scraper-settings.json` |
| `GET /api/video/proxy` on a hotlink-protected image | HTTP 200, 58 KB JPEG |
| `POST /api/image/web-sample` | Reference image returned in 10.5 s |
| Image with `dpm++2m`, scheduler `karras`, CLIP skip 2 | 512x512 PNG in 79 s, correct result |
| LoRA tag for a missing file | Generation still succeeds |

A full video generation was not run here because no video model is installed on the test machine.

### Scraper API

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/image/scraper` | POST | Search images. Body: `query`, `count`, `type`, `category`, `uncensored`. |
| `/api/image/sources` | GET | Image source list and category counts. |
| `/api/image/web-sample` | POST | Download web reference images for a prompt. |
| `/api/image-scraper-settings` | GET/POST | Enable or disable image providers, set weights, add custom providers. |
| `/api/video/scraper` | POST | Search videos. |
| `/api/video/sources` | GET | Video source list. |
| `/api/video-scraper-settings` | GET/POST | Same settings for video providers. |
| `/api/video/resolve` | GET | Turn a page or embed link into a direct video file URL. |
| `/api/video/proxy` | GET | Fetch an image or video with the right Referer, so hotlink protection does not block it. |
| `/api/video/save-scraped` | POST | Download a scraped video into `app/video-outputs/`. |
| `/api/loras` | GET | List LoRA files for the multi-select lists. |

## Credits

Local AI Studio is a front end and launcher around these open projects:

- [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) for image and video generation
- [llama.cpp](https://github.com/ggml-org/llama.cpp) for text chat and vision projectors
- [whisper.cpp](https://github.com/ggerganov/whisper.cpp) for speech transcription
- [audio.cpp](https://github.com/0xShug0/audio.cpp) for GGUF text to speech (VoxCPM, Kokoro, PocketTTS, F5/Habibi, ZONOS, Chatterbox and more)
- [VoxCPM](https://github.com/OpenBMB/VoxCPM), [F5-TTS](https://github.com/SWivid/F5-TTS), [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) and the other model authors
- [Hugging Face](https://huggingface.co) for model hosting
- [React](https://react.dev), [Vite](https://vite.dev) and [Lucide](https://lucide.dev) for the user interface
- Intel OpenVINO and all GPU driver projects that make local inference possible

Thank you to every model author and maintainer whose work this studio uses.

## Hardware support

Both launchers detect the machine before they start:

- NVIDIA GPU -> CUDA image backend and CUDA llama.cpp build
- AMD GPU -> ROCm image backend where available, Vulkan fallback
- Intel GPU -> Vulkan
- Intel NPU -> OpenVINO worker (optional setup flag)
- No GPU -> CPU backends for image, text and speech

The launchers check the backend folders (`app/backend`, `app/llm-backend`, `app/speech-backend`, `app/tts-runtime`). If a folder is missing, they run the setup script and install the matching backends. At the end they print `DONE` and the local URL. Open Model Manager to download models, or use the Hugging Face search in each tab.
