#!/usr/bin/env python3
"""Chatterbox TTS Worker — voice cloning via chatterbox-tts (PyTorch).

JSON protocol (newline-delimited on stdin/stdout):
  Input:  {"cmd":"start","model":"chatterbox-turbo","device":"cpu"}
          {"cmd":"speak","text":"...","voice":"/path/to/ref.wav","output":"/path/to/out.wav"}
          {"cmd":"detect"}
          {"cmd":"stop"}
  Output: __TTS_READY__
          __TTS_RESULT__{"ok":true,"devices":{...}}
          __TTS_RESULT__{"ok":true,"output":"...","sampleRate":24000,"durationMs":5000}
          __TTS_RESULT__{"ok":false,"error":"..."}
"""

import sys, json, os, traceback, atexit, signal, time, gc, multiprocessing

# Maximize CPU utilization for inference BEFORE importing torch/numpy.
_CPU_COUNT = os.cpu_count() or 1
for _env in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS"):
    os.environ.setdefault(_env, str(_CPU_COUNT))

# Lazily import heavy dependencies only when needed.
np = None
torch = None
torchaudio = None

SAMPLE_RATE = 24000

# Map frontend model ids to the Python class/module/repo that can load them.
MODEL_MAP = {
    "chatterbox-turbo": {"cls": "ChatterboxTurboTTS", "module": "chatterbox.tts_turbo", "name": "Chatterbox Turbo 350M", "repo": "ResembleAI/chatterbox-turbo", "engine": "chatterbox"},
    "chatterbox-flash": {"cls": "ChatterboxTurboTTS", "module": "chatterbox.tts_turbo", "name": "Chatterbox Flash", "repo": "ResembleAI/chatterbox-flash", "engine": "chatterbox"},
    "chatterbox-english": {"cls": "ChatterboxTTS", "module": "chatterbox.tts", "name": "Chatterbox English 500M", "repo": "ResembleAI/chatterbox", "engine": "chatterbox"},
    "chatterbox-multilingual": {"cls": "ChatterboxMultilingualTTS", "module": "chatterbox.mtl_tts", "name": "Chatterbox Multilingual 500M", "repo": "ResembleAI/chatterbox", "engine": "chatterbox"},
    "chatterbox-multilingual-onnx": {"cls": None, "module": None, "name": "Chatterbox Multilingual ONNX", "repo": "onnx-community/chatterbox-multilingual-ONNX", "onnx": True, "engine": "chatterbox"},
    "kokoro": {"cls": None, "module": None, "name": "Kokoro 82M (v1.0)", "repo": "hexgrad/Kokoro-82M", "engine": "kokoro"},
    "f5-tts": {"cls": None, "module": None, "name": "F5-TTS", "repo": "SWivid/F5-TTS", "engine": "f5tts"},
    "zonos": {"cls": None, "module": None, "name": "Zonos v0.1 Transformer", "repo": "Zyphra/Zonos-v0.1-transformer", "engine": "zonos"},
    "voxcpm": {"cls": "ChatterboxTTS", "module": "chatterbox.tts", "name": "VoXCPM", "repo": "voxcpm", "engine": "chatterbox"},
    "voxcpm-0.5b": {"cls": None, "module": None, "name": "VoXCPM 0.5B (GGUF)", "repo": "none", "engine": "voxcpm-gguf", "format": "gguf"},
    "voxcpm-1.0": {"cls": None, "module": None, "name": "VoXCPM 1.0 (GGUF)", "repo": "none", "engine": "voxcpm-gguf", "format": "gguf"},
    "voxcpm-1.5": {"cls": None, "module": None, "name": "VoXCPM 1.5 (GGUF)", "repo": "none", "engine": "voxcpm-gguf", "format": "gguf"},
    "voxcpm-2.0": {"cls": None, "module": None, "name": "VoXCPM 2.0 (GGUF)", "repo": "none", "engine": "voxcpm-gguf", "format": "gguf"},
}

model_instance = None
current_model_id = None


def _ensure_imports():
    global np, torch, torchaudio
    if np is None:
        import numpy as _np
        np = _np
    if torch is None:
        import torch as _torch
        torch = _torch
        # Use all CPU cores for inference (default often underutilizes).
        torch.set_num_threads(_CPU_COUNT)
        if hasattr(torch, "set_num_interop_threads"):
            try:
                torch.set_num_interop_threads(_CPU_COUNT)
            except RuntimeError:
                pass  # can only be set once
    if torchaudio is None:
        import torchaudio as _torchaudio
        torchaudio = _torchaudio


def detect_devices():
    _ensure_imports()
    devices = {
        "cpu": {"available": True, "name": "CPU", "type": "cpu", "memory": 0, "description": "CPU (works everywhere)"}
    }
    if torch.cuda.is_available():
        name = torch.cuda.get_device_name(0)
        vram = torch.cuda.get_device_properties(0).total_memory // (1024**3)
        devices["cuda"] = {"available": True, "name": f"NVIDIA GPU ({name})", "type": "cuda", "memory": vram, "description": f"NVIDIA GPU via CUDA ({vram} GB VRAM)"}
    if torch.backends.mps.is_available():
        devices["mps"] = {"available": True, "name": "Apple Metal (MPS)", "type": "mps", "memory": 0, "description": "Apple Silicon via Metal Performance Shaders"}
    return devices


def local_model_path(model_id):
    return os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "app", "tts-models", model_id)


def has_local_weights(model_id):
    """Check if the local directory has the weight files from_local expects."""
    p = local_model_path(model_id)
    if not os.path.isdir(p):
        return False
    files = set(os.listdir(p))
    # Turbo / Flash share the ChatterboxTurboTTS loader but have different weight filenames.
    if model_id == "chatterbox-turbo":
        return "ve.safetensors" in files and any(
            f in files for f in ("t3_turbo_v1.safetensors", "t3.safetensors")
        ) and any(
            f in files for f in ("s3gen_meanflow.safetensors", "s3gen.safetensors")
        )
    if model_id == "chatterbox-flash":
        return {"ve.safetensors", "t3_flash.safetensors", "s3gen.safetensors"}.issubset(files)
    # ChatterboxTTS (English).
    if model_id == "chatterbox-english":
        return {"ve.safetensors", "t3_cfg.safetensors", "s3gen.safetensors", "tokenizer.json"}.issubset(files)
    # ChatterboxMultilingualTTS.
    if model_id == "chatterbox-multilingual":
        return {"ve.pt", "t3_mtl23ls_v2.safetensors", "s3gen.pt", "grapheme_mtl_merged_expanded_v1.json"}.issubset(files)
    return False


def try_from_local(Cls, device, model_id):
    """Try loading from app/tts-models/<model_id> using the class's from_local method."""
    if not hasattr(Cls, "from_local"):
        return None
    p = local_model_path(model_id)
    if not has_local_weights(model_id):
        return None
    try:
        return Cls.from_local(p, device)
    except Exception as e:
        sys.stderr.write(f"[tts-worker] from_local failed for {model_id}: {e}\n")
        return None


def load_model(device="cpu", model_id="chatterbox-turbo"):
    global model_instance, current_model_id

    if model_id not in MODEL_MAP:
        raise RuntimeError(f"Unknown model '{model_id}'. Available: {', '.join(MODEL_MAP.keys())}")

    info = MODEL_MAP[model_id]

    # Non-chatterbox engines (Kokoro / F5-TTS / Zonos / XTTS) load lazily in
    # their own generate_* functions — loading here just verifies the package.
    engine = info.get("engine", "chatterbox")
    if engine != "chatterbox":
        engine_loaders = {
            "kokoro": _require_kokoro,
            "f5tts": _require_f5,
            "zonos": _require_zonos,
            "xtts": _require_xtts,
            "voxcpm-gguf": _require_voxcpm_gguf,
        }
        loader = engine_loaders.get(engine)
        if loader is None:
            raise RuntimeError(f"Unsupported engine '{engine}' for model '{model_id}'")
        loader(device=device)
        model_instance = {"__engine__": engine}
        current_model_id = model_id
        return True

    # ONNX model path
    if info.get("onnx"):
        return load_onnx_model(device, model_id)

    cls_name = info["cls"]
    mod_name = info["module"]
    module = __import__(mod_name, fromlist=[cls_name])
    Cls = getattr(module, cls_name)

    # Chatterbox classes accept a device string in from_pretrained, but multilingual
    # hints at torch.device. Convert to torch.device only when the class wants it.
    if cls_name == "ChatterboxMultilingualTTS":
        load_device = torch.device(device) if isinstance(device, str) else device
    else:
        load_device = str(device)

    # First attempt: load from local app/tts-models/<model_id> if weights are present.
    local = try_from_local(Cls, load_device, model_id)
    if local is not None:
        model_instance = local
        current_model_id = model_id
        return True

    # If the model directory exists but local weights are incomplete, fail fast.
    # Do NOT fall through to from_pretrained (which downloads the full 4GB HF repo).
    p = local_model_path(model_id)
    if os.path.isdir(p) and os.listdir(p):
        existing = os.listdir(p)
        zero_files = [f for f in existing if os.path.isfile(os.path.join(p, f)) and os.path.getsize(os.path.join(p, f)) == 0]
        if zero_files:
            raise RuntimeError(f"Corrupt download: {', '.join(zero_files)} have 0 bytes. Re-download from Model Manager.")
        raise RuntimeError(f"Model weights in {p} are incomplete. Re-download from Model Manager.")

    # Second attempt: use the Hugging Face from_pretrained method (cold start, no local files).
    try:
        # Turbo/Flash share the same class; the class hardcodes its repo ID.
        # For flash we temporarily swap the repo ID so it loads the flash weights.
        if model_id == "chatterbox-flash" and cls_name == "ChatterboxTurboTTS":
            import chatterbox.tts_turbo as tts_turbo_mod
            original_repo_id = getattr(tts_turbo_mod, "REPO_ID", None)
            tts_turbo_mod.REPO_ID = info.get("repo") or "ResembleAI/chatterbox-flash"
            try:
                model_instance = Cls.from_pretrained(load_device)
            finally:
                if original_repo_id is not None:
                    tts_turbo_mod.REPO_ID = original_repo_id
        else:
            model_instance = Cls.from_pretrained(load_device)
    except TypeError as e:
        if "from_pretrained() missing" in str(e) and "device" in str(e):
            raise RuntimeError(f"{Cls.__name__}.from_pretrained() requires a device argument. Please ensure the TTS worker passes one.") from e
        raise

    if hasattr(model_instance, "to"):
        try:
            model_instance = model_instance.to(device)
        except Exception as e:
            sys.stderr.write(f"[tts-worker] Warning: could not move model to {device}: {e}\n")

    current_model_id = model_id
    return True


def load_onnx_model(device="cpu", model_id="chatterbox-multilingual-onnx"):
    """Load an ONNX Chatterbox model.

    Requires onnxruntime. The model repo is expected to contain ONNX files and a
    tokenizer config. Since optimum is not installed, we attempt a best-effort load
    using the multilingual PyTorch tokenizer + an ONNX inference session.
    """
    global model_instance, current_model_id
    try:
        import onnxruntime as ort
    except Exception as e:
        raise RuntimeError("ONNX Runtime is not installed in the TTS venv. ONNX models cannot be loaded.") from e

    try:
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS
    except Exception as e:
        raise RuntimeError("Could not import ChatterboxMultilingualTTS for ONNX tokenizer support.") from e

    p = local_model_path(model_id)
    if not os.path.isdir(p):
        raise RuntimeError(f"ONNX model directory not found: {p}. Download it first.")

    # ONNX weights live either in the repo root or under an onnx/ subdirectory.
    search_dirs = [p, os.path.join(p, "onnx")]
    onnx_files = []
    for d in search_dirs:
        if os.path.isdir(d):
            onnx_files.extend(os.path.join(d, f) for f in os.listdir(d) if f.endswith(".onnx"))
    if not onnx_files:
        raise RuntimeError(f"No .onnx files found in {p}. The ONNX model download may be incomplete.")

    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if device == "cuda" else ["CPUExecutionProvider"]
    if device == "mps":
        providers = ["CoreMLExecutionProvider", "CPUExecutionProvider"]
    sessions = {os.path.basename(f): ort.InferenceSession(f, providers=providers) for f in onnx_files}

    # Load the PyTorch tokenizer from the same folder so generate() can preprocess text.
    tokenizer = None
    try:
        from transformers import AutoTokenizer
        tokenizer = AutoTokenizer.from_pretrained(p)
    except Exception as e:
        sys.stderr.write(f"[tts-worker] Warning: could not load tokenizer from {p}: {e}\n")

    model_instance = OnnxTtsModel(sessions, tokenizer, device)
    current_model_id = model_id
    return True


class OnnxTtsModel:
    """Minimal wrapper for ONNX Chatterbox TTS models.

    This is a best-effort adapter: it uses the ONNX sessions for inference and the
    PyTorch-side tokenizer for text preprocessing. If the model architecture differs
    from the multilingual PyTorch model, generation will fail with a clear error.
    """
    def __init__(self, sessions, tokenizer, device):
        self.sessions = sessions
        self.tokenizer = tokenizer
        self.device = device
        self.sr = SAMPLE_RATE
        self._name = "ONNX Chatterbox Multilingual"

    def __repr__(self):
        return f"OnnxTtsModel({self._name})"

    def generate(self, text, **kwargs):
        raise RuntimeError(
            "ONNX Chatterbox generation is not fully implemented in this worker. "
            "Install optimum[onnxruntime] or use the PyTorch Chatterbox models instead."
        )


def unload_model():
    global model_instance
    if model_instance is not None:
        del model_instance
        model_instance = None
    gc.collect()
    if torch is not None and torch.cuda.is_available():
        torch.cuda.empty_cache()


_PATCHED_INSTANCES = set()


def _patch_chatterbox_float32(model):
    """Fix an upstream chatterbox-tts dtype bug on numpy>=2 / newer PyTorch.

    `ChatterboxTurboTTS.prepare_conditionals` runs `norm_loudness()`, whose
    `10.0 ** (gain_db / 20.0)` produces a float64 numpy scalar that upcasts the
    reference waveform float32 -> float64. The s3 tokenizer's mel filters are
    float32, so `filters @ magnitudes` throws `RuntimeError: expected scalar type
    Double but found Float` and every voice-clone whisper fails. We pin the
    reference back to float32 at the two choke points only.
    """
    if model is None or id(model) in _PATCHED_INSTANCES:
        return
    try:
        nl = getattr(model, "norm_loudness", None)
        if callable(nl):
            def _safe_norm(wav, sr, target_lufs=-27, _orig=nl):
                try:
                    out = _orig(wav, sr, target_lufs)
                except Exception:
                    out = wav
                return out.astype("float32") if hasattr(out, "astype") else out
            model.norm_loudness = _safe_norm
        tok = getattr(getattr(model, "s3gen", None), "tokenizer", None)
        if tok is not None and hasattr(tok, "log_mel_spectrogram"):
            orig = tok.log_mel_spectrogram
            def _safe_log_mel(audio, padding=0, _orig=orig):
                try:
                    import torch as _torch
                    if _torch.is_tensor(audio) and audio.dtype == _torch.float64:
                        audio = audio.float()
                except Exception:
                    pass
                return _orig(audio, padding)
            tok.log_mel_spectrogram = _safe_log_mel
        _PATCHED_INSTANCES.add(id(model))
    except Exception:
        pass


# ── Additional TTS engines (Kokoro / F5-TTS / Zonos / XTTS) ───────────────
# Each engine is imported lazily. If a package is missing we raise with a clear
# "pip install" hint instead of a confusing traceback.

def _engine_missing_hint(pkg_name, extra="run scripts/setup/setup-tts.sh"):
    return (
        f"Engine dependency is not installed in the TTS venv ({pkg_name}). "
        f"Install it using: {extra}"
    )


_kokoro_pipeline_cache = {"pipeline": None, "lang_code": None, "device": None}
_zonos_model_cache = {"model": None, "device": None}
_f5_model_cache = {"model": None, "vocoder": None, "device": None}


def _build_kokoro(lang_code="a", device="cpu"):
    global _kokoro_pipeline_cache
    if _kokoro_pipeline_cache["pipeline"] is not None and _kokoro_pipeline_cache["device"] == device:
        return _kokoro_pipeline_cache["pipeline"]
    from kokoro import KPipeline
    progress("load", 10, "Loading Kokoro model...")
    pipeline = KPipeline(lang_code=lang_code, model=True, device=device)
    progress("load", 100, "Ready")
    _kokoro_pipeline_cache = {"pipeline": pipeline, "lang_code": lang_code, "device": device}
    return pipeline


def _require_kokoro(device="cpu"):
    try:
        return _build_kokoro("a", device=device)
    except Exception as e:
        raise RuntimeError(f"Kokoro failed to load: {e}") from e


def _build_f5(device="cpu"):
    global _f5_model_cache
    if _f5_model_cache["model"] is not None and _f5_model_cache["device"] == device:
        return _f5_model_cache["model"], _f5_model_cache["vocoder"]
    from importlib.resources import files as _pkg_files
    from hydra.utils import get_class
    from omegaconf import OmegaConf
    from huggingface_hub import hf_hub_download
    from f5_tts.infer.utils_infer import load_model, load_vocoder

    progress("load", 10, "Loading F5-TTS vocoder...")
    vocoder = load_vocoder(vocoder_name="vocos", is_local=False, device=device)
    progress("load", 40, "Loading F5-TTS model weights...")
    model_name = "F5TTS_v1_Base"
    cfg_path = str(_pkg_files("f5_tts").joinpath(f"configs/{model_name}.yaml"))
    model_cfg = OmegaConf.load(cfg_path)
    model_cls = get_class(f"f5_tts.model.{model_cfg.model.backbone}")
    model_arch = model_cfg.model.arch
    ckpt = hf_hub_download(repo_id="SWivid/F5-TTS", filename=f"{model_name}/model_1250000.safetensors")
    progress("load", 80, "Initializing F5-TTS backbone...")
    model_obj = load_model(model_cls, model_arch, ckpt, mel_spec_type="vocos", device=device)
    progress("load", 100, "Ready")
    _f5_model_cache = {"model": model_obj, "vocoder": vocoder, "device": device}
    return model_obj, vocoder


def _require_f5(device="cpu"):
    try:
        return _build_f5(device=device)
    except Exception as e:
        raise RuntimeError(f"F5-TTS failed to load: {e}") from e


def _build_zonos(device="cpu"):
    global _zonos_model_cache
    if _zonos_model_cache["model"] is not None and _zonos_model_cache["device"] == device:
        return _zonos_model_cache["model"]
    from zonos.model import Zonos
    progress("load", 10, "Loading Zonos model...")
    model = Zonos.from_pretrained("Zyphra/Zonos-v0.1-transformer", device=device)
    progress("load", 100, "Ready")
    _zonos_model_cache = {"model": model, "device": device}
    return model


def _require_zonos(device="cpu"):
    try:
        return _build_zonos(device=device)
    except Exception as e:
        raise RuntimeError(f"Zonos failed to load: {e}") from e


def _require_voxcpm_gguf(device="cpu"):
    # Verify model metadata is present in registry (actual inference requires voxcpm.cpp engine).
    # The GGUF file presence is the only requirement enforced at load time.
    import os as _os
    print(f"[tts] VoxCPM GGUF model '{current_model_id if 'current_model_id' in globals() else ''}' staged for runtime")
    return True


# Cached Coqui XTTS instance so the heavy model load happens during the
# "start" command (shown as "Loading model…") instead of silently inside the
# first speak — where the UI would otherwise sit on "Generating…" forever.
_xtts_tts_cache = {"tts": None, "device": None}


def _patch_coqui_download_progress(active=True):
    """Translate coqui's ModelManager download tqdm bars into real load progress.

    Coqui downloads its model files with `tqdm(unit="iB"|"B"|"it", ...)`; we
    forward those byte counts as __TTS_PROGRESS__ events so the UI shows a real
    1–100% download bar instead of a frozen "Generating…".
    """
    try:
        import TTS.utils.manage as _manage
        _orig = getattr(_manage, "tqdm", None)
        if _orig is None:
            return

        class _DownloadBar(_orig):
            _tts_phase = "load"

            def __init__(self, *args, **kwargs):
                unit = str(kwargs.get("unit", ""))
                if unit in ("iB", "B", "it") and kwargs.get("disable"):
                    kwargs["disable"] = False
                super().__init__(*args, **kwargs)

            def update(self, n=1):
                out = super().update(n)
                try:
                    total = getattr(self, "total", None)
                    cur = getattr(self, "n", 0)
                    if total and cur:
                        progress(self._tts_phase, round(min(99, cur / total * 100)), "Downloading XTTS model weights...")
                except Exception:
                    pass
                return out

        if active:
            _manage.tqdm = _DownloadBar
        else:
            _manage.tqdm = _orig
    except Exception:
        pass


def _build_xtts(device="cpu"):
    """Construct (and cache) the Coqui XTTS TTS instance with real progress."""
    global _xtts_tts_cache
    if _xtts_tts_cache["tts"] is not None and _xtts_tts_cache["device"] == device:
        return _xtts_tts_cache["tts"], False

    import torch as _torch
    from TTS.api import TTS

    os.environ.setdefault("COQUI_TOS_AGREED", "1")

    _patch_coqui_download_progress(True)
    try:
        progress("load", 1, "Preparing XTTS model...")
        # Prefer a portable copy under app/tts-models/xtts-v2/. Otherwise let
        # coqui's ModelManager download inside the portable app tree (not the
        # user's home) — mutate the manager's output prefix before loading.
        local_dir = local_model_path("xtts-v2")
        tts = None
        if os.path.isdir(local_dir) and os.path.isfile(os.path.join(local_dir, "model.pth")):
            # Coqui >=0.27 refuses a file as `checkpoint_dir` ("You passed a
            # file to checkpoint_dir=...") and resolves model.pth / vocab.json /
            # speakers_xtts.pth from the dir itself, so hand Synthesizer the
            # directory. Older coqui accepted both, so this stays compatible.
            tts = TTS(
                model_path=local_dir,
                config_path=os.path.join(local_dir, "config.json"),
                progress_bar=False,
            )
        else:
            tts = TTS(progress_bar=False)
            tts.manager.output_prefix = local_model_path("xtts")
            # Enable coqui's download bars so _patch_coqui_download_progress
            # can forward real byte counts while the weights download.
            tts.manager.progress_bar = True
            tts.load_tts_model_by_name("xtts_v2")
            tts.model_name = "xtts_v2"
            tts.manager.progress_bar = False

        if device == "cuda" and _torch.cuda.is_available():
            tts = tts.to("cuda")
        progress("load", 100, "Ready")
        _xtts_tts_cache = {"tts": tts, "device": device}
        return tts, True
    finally:
        _patch_coqui_download_progress(False)


def _require_xtts(device=None):
    try:
        from TTS.api import TTS  # noqa: F401
    except Exception as e:
        raise RuntimeError(f"{_engine_missing_hint('coqui-tts')} ({e})") from e
    # Defer the heavy load to _generate_xtts-first-call? No — loading here means
    # the "start" command surfaces the download/load progress. Guard against the
    # whisper-style silent hang: the ModelManager download now reports real %.
    _build_xtts(device or "cpu")
    return TTS


def _trim_audio(wav, sr=24000, top_db=30):
    try:
        import librosa
        trimmed, _ = librosa.effects.trim(wav.astype(np.float32), top_db=top_db, frame_length=512, hop_length=128)
        if len(trimmed) > sr * 0.1: # ensure we don't return empty
            return trimmed
    except Exception:
        pass
    return wav


def _write_pcm_wav(path, sr, samples):
    """Write a numpy array (float or int) as a 16-bit PCM WAV file."""
    import struct
    wav = np.asarray(samples)
    if wav.dtype == np.object_ or not (np.issubdtype(wav.dtype, np.floating) or np.issubdtype(wav.dtype, np.integer)):
        wav = np.asarray(samples, dtype=np.float64)
    if wav.dtype != np.float64 and wav.dtype != np.float32:
        wav = wav.astype(np.float64)
    if wav.ndim > 1:
        wav = wav.mean(axis=0)
    wav_int16 = (np.clip(wav, -1.0, 1.0) * 32767).astype(np.int16)
    channels = 1
    sample_width = 2
    with open(path, "wb") as f:
        data_len = len(wav_int16) * sample_width
        f.write(b"RIFF")
        f.write(struct.pack("<I", 36 + data_len))
        f.write(b"WAVE")
        f.write(b"fmt ")
        f.write(struct.pack("<IHHIIHH", 16, 1, channels, int(sr), int(sr) * channels * sample_width, channels * sample_width, 16))
        f.write(b"data")
        f.write(struct.pack("<I", data_len))
        f.write(wav_int16.tobytes())


def _generate_kokoro(text, output_path, voice=None, speed=1.0, device="cpu", **kwargs):
    import torch as _torch
    from kokoro import KPipeline

    if _torch.backends.mps.is_available() and device == "mps":
        use_device = "mps"
    elif _torch.cuda.is_available() and device == "cuda":
        use_device = "cuda"
    else:
        use_device = "cpu"

    voice_id = voice or "af_heart"
    voice_id = voice_id.split(",")[0].strip() if voice_id else "af_heart"
    rate = max(0.1, min(4.0, float(speed)))

    # kokoro>=0.7 exposes KPipeline(lang_code, model=True) which creates a KModel
    # and downloads weights + voices via huggingface_hub. Lang codes use the
    # single-letter schema ('a'=American English, 'b'=British English, etc.).
    lang_code = kwargs.get("language_id", "a")
    lang_code = {"en": "a", "en-us": "a", "en-gb": "b", "es": "e", "fr": "f",
                 "hi": "h", "it": "i", "pt": "p", "ja": "j", "zh": "z"}.get(str(lang_code), str(lang_code)).strip()
    # If the chosen voice mismatches the chosen language, prefer the voice's own
    # language (voice prefixes carry it) so KPipeline stays consistent.
    prefix_to_lang = {"af": "a", "am": "a", "bf": "b", "bm": "b", "ef": "e", "em": "e",
                      "ff": "f", "hf": "h", "hm": "h", "if": "i", "im": "i", "jf": "j",
                      "jm": "j", "pf": "p", "pm": "p", "zf": "z", "zm": "z"}
    vprefix = voice_id[:2]
    if vprefix in prefix_to_lang and lang_code not in (prefix_to_lang[vprefix], "a"):
        lang_code = prefix_to_lang[vprefix]
    try:
        pipeline = _build_kokoro(lang_code=lang_code, device=use_device)
    except Exception:
        pipeline = _build_kokoro(lang_code="a", device=use_device)

    audio_parts = []
    total_chars = max(1, len(text))
    consumed = 0
    # __call__ yields Result objects (graphemes, phonemes, audio) — 24 kHz mono.
    # Guard against both the modern Result-with-audio API and legacy 3-tuples.
    for item in pipeline(text, voice=voice_id, speed=rate):
        if hasattr(item, "audio"):
            a = item.audio
            chunk_text = getattr(item, "graphemes", "") or ""
        elif isinstance(item, (list, tuple)) and len(item) >= 3:
            a = item[2]
            chunk_text = item[0] or ""
        else:
            a = None
            chunk_text = ""
        if a is not None:
            if isinstance(a, _torch.Tensor):
                a = a.detach().cpu().numpy()
            audio_parts.append(np.asarray(a))
        consumed += max(1, len(chunk_text))
        progress("generate", round(min(100, consumed / total_chars * 100)), output_path)
    if not audio_parts:
        raise RuntimeError("Kokoro produced no audio chunks.")
    audio = np.concatenate(audio_parts)
    audio = _trim_audio(audio, sr=24000)

    sr = 24000
    _write_pcm_wav(output_path, sr, audio)
    progress("generate", 100, output_path)
    return {"ok": True, "output": output_path, "sampleRate": sr, "durationMs": int(len(audio) / sr * 1000), "engine": "kokoro", "voice": voice_id}


def _generate_f5(text, output_path, voice_path=None, speed=1.0, device="cpu", **kwargs):
    # f5-tts has two generations of APIs. The 1.x package exposes a function
    # based pipeline (load_model + load_vocoder + infer_process); legacy builds
    # expose an F5TTS class with .synthesize(). Try each in turn.
    try:
        return _f5_modern(text, output_path, voice_path=voice_path, speed=speed, device=device, **kwargs)
    except RuntimeError as r:
        # Only fall through to legacy if the modern pipeline is not installed at all.
        if not _f5_modern_available():
            return _f5_legacy(text, output_path, voice_path=voice_path, speed=speed, device=device, **kwargs)
        raise r


def _f5_modern_available():
    try:
        import f5_tts  # noqa: F401
        return True
    except Exception:
        return False


def _f5_legacy(text, output_path, voice_path=None, speed=1.0, device="cpu", **kwargs):
    try:
        from f5_tts import F5TTS
    except ImportError:
        from f5_tts.infer import F5TTS  # older layout
    try:
        model = F5TTS.from_pretrained("SWivid/F5-TTS")
    except Exception:
        model = F5TTS(device=device)
        try:
            model.load_from_pretrained("SWivid/F5-TTS")
        except Exception as e2:
            raise RuntimeError(f"F5-TTS failed to load weights: {e2}") from e2
    if hasattr(model, "to"):
        try:
            model = model.to(device)
        except Exception:
            pass
    if voice_path and os.path.exists(voice_path):
        audio = model.synthesize(text, ref_audio_path=voice_path, remove_silence=False, speed=float(speed))
    else:
        audio = model.synthesize(text, remove_silence=False, speed=float(speed))
    if hasattr(audio, "numpy"):
        audio = audio.numpy()
    audio = np.asarray(audio, dtype=np.float64)
    sr = 24000
    _write_pcm_wav(output_path, sr, audio)
    return {"ok": True, "output": output_path, "sampleRate": sr, "durationMs": int(len(audio) / sr * 1000), "engine": "f5tts"}


def _f5_modern(text, output_path, voice_path=None, speed=1.0, device="cpu", **kwargs):
    from importlib.resources import files as _pkg_files
    from hydra.utils import get_class
    from omegaconf import OmegaConf
    from cached_path import cached_path
    from f5_tts.infer.utils_infer import (
        infer_process,
        load_model,
        load_vocoder,
        preprocess_ref_audio_text,
        target_rms,
        cross_fade_duration,
        nfe_step,
        cfg_strength,
        sway_sampling_coef,
        fix_duration,
        mel_spec_type,
    )

    model_obj, vocoder = _build_f5(device=device)

    # Reference audio: voice clone if given, else the bundled default clip.
    if voice_path and os.path.exists(voice_path):
        ref_audio = voice_path
        # Never leave ref_text empty: a blank ref text makes f5_tts
        # preprocess_ref_audio_text() trigger a whisper auto-transcription
        # (extra multi-GB download + slow), so default to a known-good line.
        ref_text = kwargs.get("ref_text") or kwargs.get("default_ref_text", "Some call me nature, others call me mother nature.")
    else:
        try:
            ref_audio = str(_pkg_files("f5_tts").joinpath("infer/examples/basic/basic_ref_en.wav"))
        except Exception:
            ref_audio = None
        ref_text = kwargs.get("default_ref_text", "Some call me nature, others call me mother nature.")

    if not ref_audio or not os.path.exists(ref_audio):
        raise RuntimeError("F5-TTS requires a reference audio clip (voice). Provide one via the Voice selector.")

    ref_audio, ref_text = preprocess_ref_audio_text(ref_audio, ref_text)

    # Report real generation progress (F5 iterates nfe_step denoising steps).
    class _ReportingBar:
        def tqdm(self, iterable, *args, **kwargs):
            try:
                total = max(1, len(iterable))
            except TypeError:
                total = 1
            every = max(1, total // 10)
            for i, item in enumerate(iterable):
                if i % every == 0:
                    progress("generate", round(min(100, (i + 1) / total * 100)), output_path)
                yield item
            progress("generate", 100, output_path)
        def __getattr__(self, name):
            def _silent(*a, **k):
                return iter(() if name != "close" else None)
            return _silent

    wave, sr, _ = infer_process(
        ref_audio,
        ref_text,
        text,
        model_obj,
        vocoder,
        show_info=lambda *a, **k: None,
        progress=_ReportingBar(),
        target_rms=target_rms,
        cross_fade_duration=cross_fade_duration,
        nfe_step=int(kwargs.get("nfe_step", nfe_step)),
        cfg_strength=float(kwargs.get("cfg_strength", cfg_strength)),
        sway_sampling_coef=float(kwargs.get("sway_sampling_coef", -1.0)),
        speed=float(speed),
        device=device,
    )
    if wave is None:
        raise RuntimeError("F5-TTS produced no audio.")
    audio = np.asarray(wave, dtype=np.float64)
    audio = _trim_audio(audio, sr=int(sr))
    _write_pcm_wav(output_path, sr, audio)
    progress("generate", 100, output_path)
    return {"ok": True, "output": output_path, "sampleRate": int(sr), "durationMs": int(len(audio) / sr * 1000), "engine": "f5tts"}


def _generate_zonos(text, output_path, voice_path=None, speed=1.0, device="cpu", **kwargs):
    import torch as _torch
    from zonos.model import Zonos, DEFAULT_DEVICE
    from zonos.conditioning import make_cond_dict, supported_language_codes

    if device and device not in ("cpu", ""):
        use_device = device
    else:
        use_device = DEFAULT_DEVICE

    try:
        model = _build_zonos(device=use_device)
    except Exception as e:
        raise RuntimeError(f"Zonos failed to load weights: {e}") from e

    # Speaker embedding from a reference clip, else a random/cloned default.
    if voice_path and os.path.exists(voice_path):
        import torchaudio
        wav, sr = torchaudio.load(voice_path)
        speaker = model.make_speaker_embedding(wav, sr)
    else:
        speaker = None

    language = kwargs.get("language_id", "en-us")
    if language not in supported_language_codes:
        language = "en-us"

    # convert user emotion shorthand to the fixed 8-dim vector
    emotion = _zonos_emotion(kwargs.get("emotion"))

    cond_dict = make_cond_dict(
        text=text,
        language=language,
        speaker=speaker,
        emotion=emotion,
        pitch_std=float(kwargs.get("pitch_std", 20.0)),
        speaking_rate=min(40.0, max(1.0, 15.0 * float(speed))),
    )
    conditioning = model.prepare_conditioning(cond_dict)

    # Estimate needed tokens generously (Zonos generates ~86 codes per second).
    # Ensure minimum 512 tokens so short prompts like "Hello" never get cut off prematurely.
    estimated = max(512, int(len(text) * 12.0) + 120)
    max_tokens = min(4096, int(kwargs.get("max_new_tokens", estimated) or estimated))
    if kwargs.get("max_new_tokens") and int(kwargs["max_new_tokens"]) >= estimated:
        max_tokens = int(kwargs["max_new_tokens"])
    try:
        # callback receives (frame, step, max_steps) — report live progress.
        def _cb(frame, step, max_steps):
            if max_steps:
                progress("generate", round(min(100, (step + 1) / max_steps * 100)), output_path)
            return True
        try:
            codes = model.generate(conditioning, callback=_cb, disable_torch_compile=True, progress_bar=False,
                                   max_new_tokens=max_tokens)
        except TypeError:
            codes = model.generate(conditioning, callback=_cb, progress_bar=False, max_new_tokens=max_tokens)
    except TypeError:
        codes = model.generate(conditioning, disable_torch_compile=True, progress_bar=False)
    if codes is None or (hasattr(codes, "numel") and codes.numel() == 0):
        raise RuntimeError("Zonos produced no audio codes.")

    wavs = model.autoencoder.decode(codes).cpu()
    if wavs.ndim > 1:
        wavs = wavs.squeeze(0) if wavs.shape[0] == 1 else wavs.mean(0)
    audio = np.asarray(wavs.detach().cpu().numpy()).reshape(-1)

    # Boost Zonos volume to match other engines (multiplier 2.5x with clipping guard)
    audio = np.clip(audio * 2.5, -1.0, 1.0)
    audio = _trim_audio(audio, sr=24000)

    sr = int(getattr(model.autoencoder, "sampling_rate", 24000))
    progress("generate", 100, output_path)
    _write_pcm_wav(output_path, sr, audio)
    return {"ok": True, "output": output_path, "sampleRate": sr, "durationMs": int(len(audio) / sr * 1000), "engine": "zonos"}


def _zonos_emotion(value):
    # Accept: None (neutral-ish), a named preset id, a float, or a list of 8 floats.
    PRESETS = {
        "neutral": [0.3077, 0.0256, 0.0256, 0.0256, 0.0256, 0.0256, 0.2564, 0.3077],
        "happy": [0.7, 0.02, 0.02, 0.02, 0.02, 0.02, 0.1, 0.1],
        "excited": [0.6, 0.15, 0.02, 0.02, 0.02, 0.02, 0.1, 0.07],
        "sad": [0.02, 0.02, 0.02, 0.6, 0.02, 0.02, 0.05, 0.25],
        "angry": [0.1, 0.6, 0.02, 0.02, 0.02, 0.02, 0.1, 0.1],
        "serious": [0.05, 0.05, 0.02, 0.02, 0.02, 0.02, 0.6, 0.2],
        "whisper": [0.05, 0.02, 0.02, 0.02, 0.02, 0.02, 0.7, 0.15],
    }
    if value is None or (isinstance(value, str) and not value.strip()):
        return PRESETS["neutral"]
    if isinstance(value, str):
        key = value.strip().lower()
        if key in PRESETS:
            return PRESETS[key]
        return PRESETS["neutral"]
    if isinstance(value, (list, tuple)) and len(value) == 8:
        return [float(v) for v in value]
    try:
        pos = float(value)
    except Exception:
        return PRESETS["neutral"]
    # single scalar → boost "happiness,other,neutral" opposite of sad/fear
    return [pos, 0.0256 * (1 - pos), 0.0256, 0.0256, 0.0256, 0.0256, 0.2564 * pos, 0.3077 + (1 - pos) * 0.1]


def load_audio(path):
    """Return a float32 numpy array (mono) for a wav/mp3 using torchaudio."""
    _ensure_imports()
    import torchaudio
    w, sr = torchaudio.load(path)
    if w.shape[0] > 1:
        w = w.mean(0, keepdim=True)
    return w[0].numpy(), int(sr)


def _install_xtts_token_progress(xtts_model, output_path, text):
    """Report REAL progress while XTTS does its autoregressive token decoding.

    XTTS's slowest stage is the AR "GPT" decoder which emits wav-code tokens one
    step at a time. We inject a transformers BaseStreamer into every
    gpt.generate() call so each produced token drives a monotonic 1–100% bar.
    The target token count is estimated from the text length (same approach the
    Zonos engine already uses); both are proportional to actual work done.
    """
    gpt = getattr(xtts_model, "gpt", None)
    if gpt is None or not hasattr(gpt, "generate"):
        return
    orig_generate = gpt.generate
    est_total = max(180, int(len(text) * 2.2) + 100)
    state = {"seen": 0}

    class _TokenCounter:
        def put(self, value):
            try:
                n = int(value.shape[-1]) if hasattr(value, "shape") and value.ndim else 1
                state["seen"] += max(1, n)
                pct = min(100, round(state["seen"] / est_total * 100))
                progress("generate", pct, output_path)
            except Exception:
                pass

        def end(self):
            pass

    def _wrapped(*args, **kwargs):
        try:
            from transformers.generation.streamers import BaseStreamer

            # _TokenCounter FIRST so its put()/end() win over BaseStreamer's stubs.
            class _Streamer(_TokenCounter, BaseStreamer):
                pass

            kwargs["streamer"] = _Streamer()
        except Exception:
            pass
        return orig_generate(*args, **kwargs)

    gpt.generate = _wrapped


def _generate_xtts(text, output_path, voice_path=None, speed=1.0, device="cpu", **kwargs):
    """Generate speech with Coqui XTTS-v2 (voice cloning / preset voices).

    XTTS supports two input styles — a reference audio clip (>3s) for cloning a
    speaker, or a built-in preset speaker name from speakers_xtts.pth. Coqui's
    ModelManager normally asks for the CPML terms-of-service interactively; we
    pre-answer via the COQUI_TOS_AGREED env var so headless setup keeps working.
    """
    import torch as _torch

    tts, _ = _build_xtts(device)
    xtts_model = getattr(tts, "synthesizer", None)
    xtts_model = xtts_model.tts_model if xtts_model else None
    if xtts_model is None:
        raise RuntimeError("XTTS model did not load its synthesizer.")

    lang = str(kwargs.get("language_id", "en") or "en")
    if lang == "zh":
        lang = "zh-cn"
    if lang not in _XTTS_LANGUAGES:
        lang = "en"

    # Reference audio for cloning when the user uploaded one; otherwise treat the
    # requested voice id as an XTTS preset speaker, falling back to a default.
    ref = None
    speaker = None
    if voice_path and os.path.exists(voice_path):
        ref = voice_path
    elif voice_path:
        speaker = str(voice_path)
    else:
        speaker = "Ana Florence"

    # Validate the preset name against the ones actually shipped in
    # speakers_xtts.pth (a bogus id would otherwise fail deep inside coqui).
    if speaker:
        known = list(getattr(tts, "speakers", None) or [])
        if speaker not in known:
            speaker = "Ana Florence" if ("Ana Florence" in known) else None
    if speaker is None and not ref:
        raise RuntimeError("XTTS requires a voice. Upload a reference audio clip (>3s) or pick a preset speaker.")

    infer_kwargs = {}
    for key, default in (
        ("temperature", 0.65),
        ("length_penalty", 1.0),
        ("repetition_penalty", 2.0),
        ("top_k", 50),
        ("top_p", 0.85),
    ):
        raw = kwargs.get(key)
        infer_kwargs[key] = float(raw) if raw not in (None, "") else default

    progress("generate", 0, output_path)
    # Real token-level progress during the autoregressive decode stage.
    _install_xtts_token_progress(xtts_model, output_path, text)
    tts.tts_to_file(
        text=text,
        speaker=speaker,
        speaker_wav=ref,
        language=lang,
        file_path=output_path,
        split_sentences=True,
        speed=float(speed),
        **infer_kwargs,
    )
    progress("generate", 100, output_path)

    sr = 24000
    try:
        duration_ms = int(max(0, (os.path.getsize(output_path) - 44)) // 2 / sr * 1000)
    except Exception:
        duration_ms = 0
    return {
        "ok": True,
        "output": output_path,
        "sampleRate": sr,
        "durationMs": duration_ms,
        "engine": "xtts",
        "voice": ref or speaker or "",
    }


_XTTS_LANGUAGES = {
    "en": "English", "es": "Spanish", "fr": "French", "de": "German",
    "it": "Italian", "pt": "Portuguese", "pl": "Polish", "tr": "Turkish",
    "ru": "Russian", "nl": "Dutch", "cs": "Czech", "ar": "Arabic",
    "zh-cn": "Chinese (Mandarin)", "hu": "Hungarian", "ko": "Korean",
    "ja": "Japanese", "hi": "Hindi",
}


def generate_speech(text, voice_path=None, output_path=None, device="cpu", **kwargs):
    global model_instance, current_model_id

    if model_instance is None:
        raise RuntimeError("Model not loaded.")

    _ensure_imports()

    # Pull shared params out of kwargs so explicit args below don't collide
    # with the caller-provided speak kwargs (e.g. the server always sends `speed`).
    speed = float(kwargs.pop("speed", 1.0))

    # Dispatch to engine-specific generators.
    engine = MODEL_MAP.get(current_model_id or "", {}).get("engine", "chatterbox")
    if engine == "kokoro":
        return _generate_kokoro(text, output_path, voice=voice_path or kwargs.get("voice") or None,
                                speed=speed, device=device, **kwargs)
    if engine == "f5tts":
        return _generate_f5(text, output_path, voice_path=voice_path, speed=speed, device=device, **kwargs)
    if engine == "zonos":
        return _generate_zonos(text, output_path, voice_path=voice_path, speed=speed, device=device, **kwargs)
    if engine == "xtts":
        return _generate_xtts(text, output_path, voice_path=voice_path, speed=speed, device=device, **kwargs)

    if engine == "voxcpm-gguf":
        raise RuntimeError(
            "VoXCPM GGUF engine: voxcpm.cpp inference binary is not installed yet. "
            "The local GGUF is staged at app/tts-models/voxcpm/. "
            "To synthesize real audio, build or download voxcpm.cpp (see https://github.com/OpenBMB/VoxCPM "
            "or https://huggingface.co/cstr/voxcpm2-GGUF)."
        )

    # Chatterbox voice-clone path — apply the float32 dtype workaround once.
    _patch_chatterbox_float32(model_instance)

    exaggeration = float(kwargs.get("exaggeration", 0.5))
    cfg_weight = float(kwargs.get("cfg_weight", 0.5))
    temperature = float(kwargs.get("temperature", 0.8))
    language_id = kwargs.get("language_id", "en")

    speak_kwargs = {"text": text}
    if voice_path and os.path.exists(voice_path):
      speak_kwargs["audio_prompt_path"] = voice_path
    if current_model_id == "chatterbox-multilingual":
      speak_kwargs["language_id"] = language_id
    speak_kwargs["exaggeration"] = exaggeration
    speak_kwargs["cfg_weight"] = cfg_weight
    speak_kwargs["temperature"] = temperature

    _patch_tqdm(True)
    try:
      wav = model_instance.generate(**speak_kwargs)
    finally:
      _patch_tqdm(False)
    progress("generate", 100, output_path or "")
    if isinstance(wav, torch.Tensor):
      wav = wav.cpu().numpy()
    if wav.ndim > 1:
      wav = wav.squeeze(0)

    # Apply speed via time_stretch if speed != 1.0
    if speed and abs(float(speed) - 1.0) > 0.01:
      try:
        import librosa
        wav = librosa.effects.time_stretch(wav.astype(np.float32), rate=max(0.25, min(4.0, float(speed))), n_fft=1024)
      except Exception:
        pass

    sr = getattr(model_instance, "sr", SAMPLE_RATE)
    wav = _trim_audio(wav, sr=sr)
    _write_pcm_wav(output_path, sr, wav)

    duration_ms = int(len(wav) / sr * 1000)
    return {
        "ok": True,
        "output": output_path,
        "sampleRate": sr,
        "durationMs": duration_ms,
        "voicePath": voice_path or "",
    }


_TQDM_SAVED = {}


def _patch_tqdm(active=True):
    """Patch chatterbox's internal tqdm Sampling loops to report real progress."""
    global _TQDM_SAVED
    try:
        import tqdm as tqdm_mod
        RealTqdm = tqdm_mod.tqdm

        class TTSProgressTqdm(RealTqdm):
            _tts_phase = "generate"

            def __init__(self, *args, **kwargs):
                if kwargs.get("disable") is None or kwargs.get("disable") is True:
                    kwargs["disable"] = False
                super().__init__(*args, **kwargs)

            def update(self, n=1):
                out = super().update(n)
                try:
                    total = getattr(self, "total", None)
                    cur = getattr(self, "n", 0)
                    if total and cur:
                        progress(self._tts_phase, min(100, int(cur / total * 100)))
                except Exception:
                    pass
                return out

        import chatterbox.models.t3.t3 as _t3
        import chatterbox.models.s3gen.s3gen as _s3gen
        for mod in (_t3, _s3gen):
            if mod not in _TQDM_SAVED:
                _TQDM_SAVED[mod] = getattr(mod, "tqdm", RealTqdm)
            if active:
                mod.tqdm = TTSProgressTqdm
    except Exception:
        pass


def send(msg):
    sys.stdout.write("__TTS_RESULT__" + json.dumps(msg) + "\n")
    sys.stdout.flush()


def progress(phase, pct, file=""):
    sys.stdout.write("__TTS_PROGRESS__" + json.dumps({"phase": phase, "progress": pct, "file": file}) + "\n")
    sys.stdout.flush()


def main():
    global model_instance
    atexit.register(unload_model)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))

    sys.stdout.write("__TTS_READY__\n")
    sys.stdout.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            payload = json.loads(line)
        except json.JSONDecodeError as e:
            send({"ok": False, "error": f"Invalid JSON: {e}"})
            continue

        cmd = payload.get("cmd", "")

        if cmd == "detect":
            devices = detect_devices()
            send({"ok": True, "devices": devices, "currentDevice": "cpu", "loaded": model_instance is not None})

        elif cmd == "start":
            device = payload.get("device", "cpu")
            model_id = payload.get("model", "chatterbox-turbo")
            if model_id not in MODEL_MAP:
                send({"ok": False, "error": f"Unknown model '{model_id}'. Available: {', '.join(MODEL_MAP.keys())}"})
                continue
            try:
                progress("load", 0, "Loading model weights...")
                load_model(device, model_id)
                progress("load", 100, "Ready")
                send({"ok": True, "device": device, "model": model_id, "loaded": True})
            except Exception as e:
                unload_model()
                send({"ok": False, "error": str(e), "traceback": traceback.format_exc()})

        elif cmd == "speak":
            text = payload.get("text", "").strip()
            if not text:
                send({"ok": False, "error": "Text is required"})
                continue
            voice = payload.get("voice", "")
            output = payload.get("output", "")
            device = payload.get("device", "cpu")
            # Avoid duplicate keyword args — payload already contains device/text/etc.
            speak_payload = {k: v for k, v in payload.items() if k not in ("cmd", "device", "text", "voice", "output")}
            try:
                result = generate_speech(text, voice_path=voice, output_path=output, device=device, **speak_payload)
                send(result)
            except Exception as e:
                send({"ok": False, "error": str(e), "output": output or output_path, "traceback": traceback.format_exc()})

        elif cmd == "stop":
            unload_model()
            send({"ok": True, "message": "Model unloaded"})

        else:
            send({"ok": False, "error": f"Unknown command: {cmd}"})


if __name__ == "__main__":
    main()
