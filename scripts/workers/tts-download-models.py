#!/usr/bin/env python3
"""Download chatterbox-tts models directly to clean app/tts-models/ directories.
No HF cache structure — files go straight to app/tts-models/<model_key>/.
"""
import os, sys, json, time

HF_TOKEN = os.environ.get("HF_TOKEN", "")

REPOS = {
    "chatterbox-turbo": "ResembleAI/chatterbox-turbo",
    "chatterbox-flash": "ResembleAI/chatterbox-flash",
    "chatterbox-english": "ResembleAI/Chatterbox",
    "chatterbox-multilingual": "ResembleAI/Chatterbox-Multilingual",
    "chatterbox-multilingual-onnx": "onnx-community/chatterbox-multilingual-ONNX",
}

def report(progress, msg=""):
    print("__TTS_PROGRESS__" + json.dumps({"phase": "download", "progress": progress, "file": msg}))
    sys.stdout.flush()

if len(sys.argv) < 2:
    print("__TTS_RESULT__" + json.dumps({"ok": False, "error": "Usage: tts-download-models.py <model_key>"}))
    sys.exit(1)

model_key = sys.argv[1]
if model_key not in REPOS:
    print("__TTS_RESULT__" + json.dumps({"ok": False, "error": f"Unknown model: {model_key}. Choose from: {', '.join(REPOS.keys())}"}))
    sys.exit(1)

repo_id = REPOS[model_key]
base_dir = os.path.join(os.path.dirname(__file__), "..", "..", "app", "tts-models")
target_dir = os.path.join(base_dir, model_key)
os.makedirs(target_dir, exist_ok=True)

hf_kwargs = {"repo_id": repo_id}
if HF_TOKEN:
    hf_kwargs["token"] = HF_TOKEN

try:
    from huggingface_hub import snapshot_download, HfFileSystem

    # Check if model already exists with all files
    existing = [f for f in os.listdir(target_dir) if f != ".hfcache"]
    if existing:
        report(100, f"Model already in {target_dir}")
        print("__TTS_RESULT__" + json.dumps({"ok": True, "loaded": True, "model": model_key, "path": target_dir}))
        sys.exit(0)

    report(5, f"Listing files in {repo_id}...")
    fs = HfFileSystem()
    files = [f for f in fs.ls(repo_id, detail=True) if not f["name"].endswith((".gitattributes", "README.md"))]
    total_bytes = sum(f.get("size", 0) for f in files)
    report(10, f"Found {len(files)} files, {total_bytes/1024/1024:.0f} MB")

    report(20, "Downloading to clean directory...")
    snapshot_download(
        repo_id=repo_id,
        local_dir=target_dir,
        local_dir_use_symlinks=False,
        resume_download=True,
        ignore_patterns=[".gitattributes", "README.md"],
    )

    report(90, "Verifying download...")
    downloaded_bytes = sum(
        os.path.getsize(os.path.join(target_dir, f))
        for f in os.listdir(target_dir)
        if os.path.isfile(os.path.join(target_dir, f))
    )

    report(100, f"Complete: {downloaded_bytes/1024/1024:.0f} MB")
    print("__TTS_RESULT__" + json.dumps({"ok": True, "loaded": True, "model": model_key, "path": target_dir, "bytes": downloaded_bytes}))
    sys.stdout.flush()

except Exception as e:
    print("__TTS_RESULT__" + json.dumps({"ok": False, "error": str(e)}))
    sys.stdout.flush()
    sys.exit(1)
