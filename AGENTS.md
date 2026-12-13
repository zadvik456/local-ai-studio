# Uncensored AI Studio — Agent Guide

## Entrypoints

- **Platform launchers**: `linux.sh`, `windows.bat` — auto-download dependencies, run `bootstrap.js`, then `serve.cjs`
- **Server**: `scripts/server/serve.cjs` (~9000 lines) — static file server + backend process manager
- **Frontend**: `app/frontend/` (Vite + React, builds to `app/dist/`)

### Launcher auto-detection

- `linux.sh` auto-detects the GPU vendor (via `lspci`/`nvidia-smi`/`rocminfo`) and passes matching setup flags so full GPU+CPU support installs without manual flags: AMD → `--max-perf` (ROCm image backend), NVIDIA → `--with-cuda` (CUDA image backend). It also pre-flight checks portable Node, portable Python, the TTS venv, image/llm/speech backends, and the frontend build before launching.
- `setup.sh` accepts `--with-cuda` to install the CUDA image backend non-interactively (used by the launcher on NVIDIA machines).
- `setup-llama.sh` / `setup.ps1` auto-detect GPU and pull the matching llama.cpp variant (CUDA/HIP/ROCm/SYCL/Vulkan/CPU).

## Monorepo layout

No root `package.json`. Each `app/` subdirectory is independent:

| Directory | Purpose |
|---|---|
| `app/frontend/` | Web UI (Vite + React 19, `npm run dev` / `npm run build`) |
| `app/tts-runtime/` | Python venv + chatterbox-tts for TTS (not Node.js) |
| `app/backend/` | Stable Diffusion binaries (`linux/`, `win/`) |
| `app/llm-backend/` | llama.cpp server binaries per platform+backend |
| `app/speech-backend/` | whisper.cpp binaries |
| `app/tools/` | Self-contained Node.js per platform |
| `scripts/setup/` | Platform-specific dependency installers |
| `scripts/workers/` | Child process workers (TTS, NPU, CoreML) |

## Commands (in `app/frontend/`)

- **Dev server**: `npm run dev` — port 1420, proxies `/txt2img`, `/img2img`, `/v1` → 8080, `/api` → 1422
- **Build**: `npm run build` — output to `../dist` (i.e. `app/dist/`)
- **Build backends from source**: `scripts/build/build_from_source.sh`

## Architecture

- **TTS** runs as a child Python process (`scripts/workers/tts-worker.py`) using chatterbox-tts. `kokoro-js` is an unused dependency in `app/tts-runtime/`. The TTS service (`scripts/server/services/tts.js`) spawns `tts-worker.py` via `scripts/server/serve.cjs:2476`.
- **Node modules are OS-specific**: `node_modules_linux`, `node_modules_mac`, `node_modules_windows` — launcher scripts handle symlink or directory swapping on first run to avoid native binding conflicts.
- **GPU backend auto-detection** in `serve.cjs` lines 60–102 (Windows: nvidia-smi → CUDA, fallback CPU/Vulkan; Linux: `SD_BACKEND` env var or auto-detect preferring Vulkan; macOS: Metal).
- **Mutually exclusive runtimes**: loading an image model while a text model is loaded (or vice versa) returns 409 via `assertNoOtherActiveRuntime` (line 344).
- **Ports**: frontend `1420`, image backend `8080`, LLM `10086`, speech `10088`, TTS `10089` (all overridable via env vars).
- **LLM model settings** persisted in `app/config/llm-model-settings.json` (per-file GPU layers, context size, KV-cache dtype).
- **LLM backend catalog** in `scripts/config/llm-backends.json` maps release `b9668` to platform-specific archive names.
- **Search module** (`scripts/search/core.js`) exports `comprehensiveWebSearch`, used by `serve.cjs`.
- **Image scraper** (`scripts/search/providers.js`): Openverse API → Bing HTML scrape → local Ventoy files. Results are NEVER persisted (React state only).
- **Empty streamed response fix**: in `doLlmChat` (line 8135), if llama.cpp returns non-streaming JSON instead of SSE, the server converts it to SSE events and destroys the backend connection.
- **CPU mode override guard** (line 5196): `!/GPU|CUDA|Vulkan|ROCm|HIP|SYCL|Metal/i.test(llmSettings.backendMode)` prevents GPU backends from being overwritten by CPU stderr output.
- **LLM backend mode strings** from `getAllLlmBackendCandidates()` (line 1933) use the pattern `"Auto (Vulkan/CPU)"`, `"Auto (CUDA/CPU)"`, etc. Runtime overrides (line 5191) update to `"Vulkan GPU"`, `"CUDA GPU"`, etc.
- **Vision models**: LLM `.gguf` files can have a matching `mmproj` projector file in the same directory for vision support.

## Portability (hard requirement)

- **ABSOLUTE RULE — NEVER store anything on the host system.** The machine is an
  ephemeral live-boot: anything written outside the Ventoy drive is wiped on the
  next boot (e.g. `/tmp`, the live system's `/home`, `C:\Users\...`, `~/` etc.).
  EVERY write — temp files, caches, downloads, DLL/PYD/dlopen artifacts, cookies,
  session state, logs — MUST live under the app tree on the Ventoy drive
  (`app/portable/*`, `app/cache/*`, `app/tts-temp`, etc.). Never call `os.tmpdir()`
  or write to `/tmp`/`%TEMP%`; always resolve through `PORTABLE_TMP`
  (`portableEnv` in serve.cjs) or an `app/`-based path. `serve.cjs` spawns every
  child with `portableEnv({...})` (TMPDIR/TMP/TEMP/HOME/XDG_*/PYTHONDONTWRITEBYTECODE
  → `app/portable/*`); launchers enforce the same. New code must follow this — a
  stray host write is always a bug, not a convenience.
- **Zero host-OS footprint.** The app must never write outside the Ventoy drive. HOME, TMP/TMPDIR/TEMP, XDG_CACHE_HOME/XDG_CONFIG_HOME/XDG_DATA_HOME, PYTHONUSERBASE, TORCH_HOME, CACHED_PATH_CACHE_ROOT are all redirected to `app/portable/*` by `linux.sh` / `windows.bat` (Windows also overrides USERPROFILE/APPDATA/LOCALAPPDATA).
- **serve.cjs enforces this too** (defense-in-depth, even when launched directly): `portableEnv()` (defined near `TTS_WORKER`, ~line 172) wraps `process.env` and points the same vars at `app/portable/*`. EVERY child-process spawn that builds its own env must use `portableEnv({...})` instead of `{ ...process.env, ... }`. Already applied to: TTS worker, whisper.cpp, OpenVINO NPU + download, llama.cpp (`spawnEnv`), image backend (`spawnEnv`), SD video (`spawnEnv`).
- Python bytecode caches are disabled via `PYTHONDONTWRITEBYTECODE=1` (never `__pycache__` on the host).
- HF model downloads go to `app/tts-models/hub` via `HF_HOME`/`HUGGINGFACE_HUB_CACHE`; do not introduce `cached_path` (writes to `~/.cache/cached_path`); use `hf_hub_download` instead.

## TTS progress & worker notes

- Worker protocol is JSON-per-line: `__TTS_READY__`, `__TTS_RESULT__{...}`, `__TTS_PROGRESS__{"phase","progress","file"}`. `progress()` helper at `tts-worker.py:940`.
- serve.cjs pipes `__TTS_PROGRESS__` into `ttsGenerationState`; `/api/tts/status` returns `generation`. Frontend `TextToSpeech.jsx` renders `status.generation.phase/progress`.
- **F5**: model ckpt resolved via `hf_hub_download` (NOT `cached_path`), empty `ref_text` falls back to `"Some call me nature, others call me mother nature."` instead of triggering whisper auto-transcription (`tts-worker.py:~541`).
- **XTTS** (`tts-worker.py:~359–560`): `_build_xtts(device)` builds/caches the TTS instance during the `start` command (heavy load → "Loading model…" progress); `_patch_coqui_download_progress` translates coqui's download tqdm into load progress; `_install_xtts_token_progress` injects a transformers `BaseStreamer` into `gpt.generate` (transformers 4.57 has no `callback` param, only `streamer`) for real 0→100 token progress; `_generate_xtts` passes `speed` (was silently ignored). Coqui downloads its XTTS weights on first use — `app/tts-models/xtts-v2/` empty = 1h silent "Generating" hang. Streamer class MUST be `class _Streamer(_TokenCounter, BaseStreamer)` (counter first wins MRO).
- TTS `start` AND `speak` payloads must both include `device` (sanitized via `sanitizeTtsDevice`).
- TTS model-load timeout is 300s (was 120s — large models like chatterbox-turbo take >2min to load from a USB drive); 10-min TTS speak timeout exists in serve.cjs.

## Crash-safety rules

- NEVER `throw` inside a `proc.on("error")` handler — the throw escapes into uncaughtException, `performGlobalCleanup()` kills every child and `process.exit(1)`s the whole app. Set state + log instead and let the ready-poll/waiter surface the failure. (Fixed for llama.cpp spawn; keep it that way.)
- `transcribeWavBuffer` has a timeout guard (`options.timeout`, default 600s) that kills whisper.cpp and rejects.
- `startBackendReadyPoll` now records a `backendError`/`backendLoadState` timeout instead of silently giving up.

## Video progress parsing (serve.cjs, SD video job)

- Do NOT match raw `/ (\d+)\s*\/\s*(\d+)/` — it false-positives on resolutions like `832/480`. Use the `STEP_LINE_RE` / `BARE_STEP_RE` (with ANSI strip + line buffering) and reject bare matches where `total <= 1024` and `cur < total`.


## Data directories

| Type | Directory |
|---|---|
| Image models | `app/models/` (`.safetensors`, `.gguf`, `.ckpt`; OpenVINO subdirs live here too) |
| LLM models | `app/llm-models/` (`.gguf`; optional `mmproj` for vision) |
| Speech models | `app/speech-models/` (`ggml-*.bin`) |
| TTS models | `app/tts-models/` (chatterbox PyTorch checkpoints) |
| Generated images | `app/outputs/` |
| Chat history | `app/chat-history/` |
| Speech transcriptions | `app/transcriptions/` |
| TTS outputs | `app/tts-outputs/` |
| Video outputs | `app/video-outputs/` |
| Portable env | `app/portable/` (HOME, TMP, XDG_*, PYTHONUSERBASE, TORCH_HOME, cached_path) |

## Page-cache warm loader (USB speed mitigation)

The app runs off a USB drive (~30 MB/s), so model loads are disk-bound. `scripts/server/services/warmloader.js` pre-reads model files into the OS page cache right before a backend spawns, so sd.cpp / llama.cpp read mmap + disk pages from RAM:

- `warmModelsBeforeBackend(files, onProgress)` (serve.cjs helper) runs **before** `spawn` in `startBackend()` and `startLlmWithBackend()`. It only reads what fits in `os.freemem() - 1.5 GiB` headroom (`WARM_HEADROOM_BYTES`), so a file bigger than free RAM is never double-read (warm + backend read).
- Progress is surfaced: image → `backendLoadState`, LLM → `llmSettings.loadProgress` (TextChat.jsx now renders a live progress bar). Warm progress intentionally shows 0–99% and never 100; the backend's own "ready" flips to 100.
- `isRecentlyWarm()` skips re-warming the same file within `FAST_RELOAD_WINDOW_MS` (90s), so switch/reload in-session is near-instant (page cache persists).
- `/api/llm/stop` and `/api/stop-backend` kick off a **background** pre-cache of the unloaded model via `warmInBackground()` (serialized on a shared `backgroundWarmChain`; never awaited; logs `[cache] ...`).
- Warm uses `fs.createReadStream` (sequential read → kernel readahead); there is no `posix_fadvise` in Node. Do NOT add `mmap` double-reads or `cached_path`.
- `warmBudgetForModel` exports RAM-budget logic; `formatBytes`/`humanSpeed` in this module are shadowed by serve.cjs's own `formatBytes` — do NOT re-import `formatBytes` into serve.cjs (Identifier redeclaration SyntaxError).

## Gotchas

- Edit `app/frontend/src/`, then rebuild or use dev server — `serve.cjs` serves `app/dist/`
- **Do not modify** `app/backend/`, `app/llm-backend/`, `app/speech-backend/` unless building from source (pre-compiled binaries downloaded by setup)
- Linux requires `glibc 2.38+` (Ubuntu 24.04+, Fedora 40+) for prebuilt binaries
- `serve.cjs` imports `../search/core` which lives outside `scripts/server/`
- To force a Vulkan device on Linux, set `SD_VULKAN_DEVICE=vulkan1` (or `vulkan0`/`vulkan2`)
- For AMD ROCm on Linux, use `./linux.sh --max-perf`
- For Intel NPU on Linux, use `./linux.sh --setup-openvino`

## Media search (scripts/search/providers.js)

- **`searchVideos` dispatches `_fn` by ARITY**: `fn.length >= 3` ⇒ `(source, q, limit)`, else `(q, limit)`. Most sources take `(source, q, limit)` (scrapeTube, searchBooru, fourchan, reddit, peertube, bing, ddg); API ones take `(q, limit)` (eporner, wikimedia, archiveorg, openverse, dailymotion, invidious, pixabay, instagram, facebook). Keep new providers on one of these two shapes or the query becomes `[object Object]` and they silently return [].
- Blank style box = REAL content. `isDrawnOrAnime()` (NOT_REAL_TAGS on `item.tags` + `ANIME_TITLE_RE` on title/url) is enforced in both merge loops whenever `!animeMode`; explicit anime/hentai/furry style opts out. Booru items must carry `tags: p.tags`.
- TUBE_SITES configs support a per-provider `timeout` (ms). Slow/CF-protected sites (xhamster/pornhub/redtube) use 12000 and just return [] here — blocked at the network (no output, no crash). Normal-mode story: YouTube = parallel invidious pool (live list from api.invidious.io), Dailymotion/Archive/Wikimedia/Openverse/Pixabay = API, Reddit/Facebook/Instagram are login-gated (best-effort, return [] gracefully).
- **`scrapeTube` must use `fetchHtmlLenient`, NOT `fetchHtml`.** Many tube sites (tube8, porn300, youjizz, tnaflix) serve real search pages under HTTP 404/5xx; strict `fetchHtml` rejects non-2xx so those sources silently blank. `fetchHtmlLenient` accepts any non-empty body, follows redirects, and sends age-gate bypass cookies (`hasVisited=1; age_verif=1; disclaimeraccepted=true; isAdult=1`) so first-visit interstitial cookies don't blank a source. Empty bodies/network failures still reject.
- Tube URL formats rot often — verify against live pages. Current (2025): tube8 → `/porn-video/{id}/`, porn300 → `/video/{slug}/`, jizzbunker → `/{id}/{slug}.html` (no more `/watch-`), tnaflix → `/{cat}/{slug}/video{id}`, porndig → `/videos/{id}/{slug}.html` (301 from `/search/{q}` → `/videos/s={q}`). Sites that render cards via JS (hclips, beeg, youjizz) yield no static links → return [] gracefully.
- xhamster serves video cards client-side: the static HTML contains `href="https://xhamster.com/videos/{slug}-{id}"` links but NO thumbnail `<img>` — expect `thumbnail:""` (film-icon fallback in the UI, never black). Full page (363KB) only loads on the redirect target `https://xhamster.com/search/{q}`.
- Infinite redirect loops (xvideosred: http↔https) and hard Cloudflare 403 (gotporn) can't be bypassed server-side — `fetchHtmlLenient` caps redirects at 4 and scrapeTube returns [] on empty-link pages, no crash.
- **scrapeTube title extraction**: prefer the matched anchor's own visible text (porndig links the real title to the video), then `<p class=title>`, `<img alt>`, `title=`. Filter `GENERIC_UI_TITLES` (age-gate "Verify your age" overlay alts/attrs near cards) and `TIMECODE_ONLY` (tnaflix cards' first anchor is the thumbnail whose body is the duration badge).
- Video thumbnails that fail direct hotlink are retried by the frontend (`CardThumb` in VideoGenerator.jsx) through `/api/video/proxy`, then drop to a film icon — never a black box.
