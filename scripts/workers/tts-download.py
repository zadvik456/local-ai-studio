#!/usr/bin/env python3
"""Pre-download chatterbox-tts model weights via HuggingFace Hub with progress reporting.

Sets HF_HOME to app/tts-models/ so models land in the user-visible TTS models folder.
Protocol: prints __TTS_PROGRESS__ lines to stdout, __TTS_RESULT__ on completion.
"""
import sys, os, json, time
import torch

model_key = sys.argv[1] if len(sys.argv) > 1 else "chatterbox-turbo"
cache_dir = sys.argv[2] if len(sys.argv) > 2 else os.environ.get("HF_HOME", "")
device = sys.argv[3] if len(sys.argv) > 3 else "cpu"

# Map model_key to chatterbox model class
MODEL_MAP = {
    "chatterbox-turbo": {"cls": "ChatterboxTurboTTS", "module": "chatterbox.tts_turbo", "name": "Chatterbox Turbo 350M", "repo": "ResembleAI/chatterbox-turbo"},
    "chatterbox-flash": {"cls": "ChatterboxTurboTTS", "module": "chatterbox.tts_turbo", "name": "Chatterbox Flash", "repo": "ResembleAI/chatterbox-flash"},
    "chatterbox-english": {"cls": "ChatterboxTTS", "module": "chatterbox.tts", "name": "Chatterbox English 500M", "repo": "ResembleAI/Chatterbox"},
    "chatterbox-multilingual": {"cls": "ChatterboxMultilingualTTS", "module": "chatterbox.mtl_tts", "name": "Chatterbox Multilingual 500M", "repo": "ResembleAI/Chatterbox-Multilingual"},
}

if model_key not in MODEL_MAP:
    print("__TTS_RESULT__" + json.dumps({"ok": False, "error": f"Unknown model '{model_key}'. Supported: {', '.join(MODEL_MAP.keys())}"}))
    sys.exit(1)

info = MODEL_MAP[model_key]

# Set HF_HOME to cache_dir so models land in app/tts-models/
if cache_dir:
    os.environ["HF_HOME"] = cache_dir
    os.environ["HUGGINGFACE_HUB_CACHE"] = os.path.join(cache_dir, "hub")
    os.makedirs(cache_dir, exist_ok=True)
    os.makedirs(os.path.join(cache_dir, "hub"), exist_ok=True)

def report(progress, msg=""):
    print("__TTS_PROGRESS__" + json.dumps({"phase": "download", "progress": progress, "file": msg}))
    sys.stdout.flush()

try:
    report(0, f"Starting download of {info['name']}...")

    cls_name = info["cls"]
    mod_name = info["module"]
    module = __import__(mod_name, fromlist=[cls_name])
    Cls = getattr(module, cls_name)

    # Multilingual expects a torch.device, others a string
    if cls_name == "ChatterboxMultilingualTTS":
        load_device = torch.device(device) if isinstance(device, str) else device
    else:
        load_device = str(device)

    report(10, "Downloading model from Hugging Face Hub...")

    # Track files in HF cache before and after to report sizes
    hub_dir = os.path.join(cache_dir, "hub") if cache_dir else None
    before_files = set()
    if hub_dir and os.path.exists(hub_dir):
        for root, dirs, files in os.walk(hub_dir):
            for f in files:
                before_files.add(os.path.join(root, f))

    # Turbo and Flash share the same class; the class hardcodes the turbo repo ID.
    # For flash we temporarily swap the repo ID so the correct weights are fetched.
    if model_key == "chatterbox-flash" and cls_name == "ChatterboxTurboTTS":
        import chatterbox.tts_turbo as tts_turbo_mod
        original_repo_id = getattr(tts_turbo_mod, "REPO_ID", None)
        tts_turbo_mod.REPO_ID = info.get("repo") or "ResembleAI/chatterbox-flash"
        try:
            model = Cls.from_pretrained(load_device)
        finally:
            if original_repo_id is not None:
                tts_turbo_mod.REPO_ID = original_repo_id
    else:
        model = Cls.from_pretrained(load_device)

    try:
        model = model.to("cpu")
    except Exception as e:
        report(50, f"Could not move model to CPU: {e}")

    report(80, "Model downloaded. Saving...")

    # Count new files in HF cache
    total_bytes = 0
    if hub_dir:
        for root, dirs, files in os.walk(hub_dir):
            for f in files:
                fp = os.path.join(root, f)
                if fp not in before_files:
                    total_bytes += os.path.getsize(fp)

    del model
    import gc
    gc.collect()

    report(100, "Download complete")
    print("__TTS_RESULT__" + json.dumps({"ok": True, "loaded": True, "model": model_key, "bytes": total_bytes}))
    sys.stdout.flush()
    sys.exit(0)

except Exception as e:
    print("__TTS_RESULT__" + json.dumps({"ok": False, "error": str(e)}))
    sys.stdout.flush()
    sys.exit(1)
