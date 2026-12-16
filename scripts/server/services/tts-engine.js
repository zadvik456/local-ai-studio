"use strict";

// TTS engine: audio.cpp GGUF models (voxcpm and friends) + the Python
// chatterbox/XTTS worker. Also owns model downloads and GGUF validation.

const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");
const { spawn, spawnSync } = require("child_process");

const {
  DIRS, APP, portableEnv, formatBytes, statSize, exists, listDir, hasGgufMagic,
} = require("./env");
const { gpuVendor } = require("./hardware");
const { inspectGguf } = require("./gguf-compat");

const AUDIOCPP = path.join(DIRS.ttsRuntime, "audiocpp_cli");

// audio.cpp ships one self-contained build per compute backend. The CPU build is
// bundled with the app; Vulkan/CUDA builds are downloaded on demand into their
// own folder so the CPU runtime keeps working even when a GPU build is broken.
const AUDIO_VERSION = "v0.9.7";
const AUDIO_RELEASE = `https://github.com/0xShug0/audio.cpp/releases/download/${AUDIO_VERSION}`;
const RUNTIME_BACKENDS = {
  cpu: {
    id: "cpu",
    label: "CPU",
    dir: DIRS.ttsRuntime,
    vendors: [],
    // The CPU archive carries both audiocpp_cli and the audiocpp_server the TTS
    // engine talks to. Without it a GGUF model cannot load at all.
    assets: {
      linux: `${AUDIO_RELEASE}/audio-${AUDIO_VERSION}-bin-ubuntu-x64-cpu.tar.gz`,
      win32: `${AUDIO_RELEASE}/audio-${AUDIO_VERSION}-bin-windows-x64-cpu.zip`,
    },
    downloadSize: 68312820,
  },
  vulkan: {
    id: "vulkan",
    label: "Vulkan GPU",
    dir: path.join(DIRS.ttsRuntime, "vulkan"),
    vendors: ["amd", "intel", "nvidia"],
    assets: {
      linux: `${AUDIO_RELEASE}/audio-${AUDIO_VERSION}-bin-ubuntu-x64-vulkan-portable.tar.gz`,
      win32: `${AUDIO_RELEASE}/audio-${AUDIO_VERSION}-bin-windows-x64-vulkan-portable.zip`,
    },
    downloadSize: 77051422,
  },
  cuda: {
    id: "cuda",
    label: "CUDA GPU",
    dir: path.join(DIRS.ttsRuntime, "cuda"),
    vendors: ["nvidia"],
    assets: {
      linux: `${AUDIO_RELEASE}/audio-${AUDIO_VERSION}-bin-ubuntu-x64-cuda12.8-colab.tar.gz`,
      win32: `${AUDIO_RELEASE}/audio-${AUDIO_VERSION}-bin-windows-x64-cuda12.4.zip`,
    },
    downloadSize: 228182886,
  },
};
const VENV_PY = path.join(DIRS.ttsRuntime, "venv", "bin", "python");
const WORKER = path.join(DIRS.scripts, "workers", "tts-worker.py");

const HF_REPO = "audio-cpp/audio.cpp-gguf";
const HF_BASE = `https://huggingface.co/${HF_REPO}/resolve/main`;

const GGUF_CATALOG = [
  {
    id: "voxcpm-0.5b-q8_0-audiovae-f16.gguf",
    name: "VoxCPM 0.5B (GGUF, Q8_0 + F16 audio VAE)",
    filename: "voxcpm-0.5b-q8_0-audiovae-f16.gguf",
    family: "voxcpm1",
    repoPath: "VoxCPM1-GGUF/voxcpm-0.5b-q8_0-audiovae-f16.gguf",
    format: "GGUF",
    size: "~1 GB",
    notes: "Recommended VoxCPM 1 build: Q8_0 core with an F16 audio VAE.",
    voiceCloning: true,
    recommended: true,
    task: ["tts", "clone"],
    modes: ["offline"],
    language: "multi",
  },
  {
    id: "kokoro-82m-q8_0.gguf",
    name: "Kokoro 82M (GGUF, Q8_0)",
    filename: "kokoro-82m-q8_0.gguf",
    family: "kokoro_tts",
    repoPath: "Kokoro-82M-GGUF/kokoro-82m-q8_0.gguf",
    format: "GGUF",
    size: "~181 MB",
    notes: "Tiny, extremely fast preset-voice TTS. Great for long narration on low-memory systems.",
    voiceCloning: false,
    recommended: false,
    task: ["tts"],
    modes: ["offline"],
    language: "multi",
  },
  {
    id: "chatterbox-turbo-q8_0.gguf",
    name: "Chatterbox Turbo (GGUF, Q8_0)",
    filename: "chatterbox-turbo-q8_0.gguf",
    family: "chatterbox_turbo",
    repoPath: "Chatterbox-Turbo-GGUF/chatterbox-turbo-q8_0.gguf",
    format: "GGUF",
    size: "~667 MB",
    notes: "Expressive voice-cloning TTS by Resemble AI. Upload a short clip and clone the voice.",
    voiceCloning: true,
    recommended: false,
    task: ["tts", "clone"],
    modes: ["offline"],
    language: "en",
  },
  {
    id: "pocket-tts-english-q8_0.gguf",
    name: "PocketTTS English (GGUF, Q8_0)",
    filename: "pocket-tts-english-q8_0.gguf",
    family: "pocket_tts",
    repoPath: "PocketTTS-GGUF/english/pocket-tts-english-q8_0.gguf",
    format: "GGUF",
    size: "~122 MB",
    notes: "Compact English TTS with reference-clip voice cloning and streaming support.",
    voiceCloning: true,
    recommended: false,
    task: ["tts", "clone"],
    modes: ["offline", "streaming"],
    language: "en",
  },
  {
    id: "piper-en-us-lessac-medium-orig.gguf",
    name: "Piper en_US Lessac Medium (GGUF)",
    filename: "piper-en-us-lessac-medium-orig.gguf",
    family: "piper_tts",
    repoPath: "Piper-TTS-GGUF/piper-en-us-lessac-medium-orig.gguf",
    format: "GGUF",
    size: "~60 MB",
    notes: "Classic fast Piper voice. Smallest download, good for quick previews and narration.",
    voiceCloning: false,
    recommended: false,
    task: ["tts"],
    modes: ["offline"],
    language: "en",
  },
  {
    id: "supertonic-3-q8_0.gguf",
    name: "Supertonic 3 (GGUF, Q8_0)",
    filename: "supertonic-3-q8_0.gguf",
    family: "supertonic",
    repoPath: "Supertonic-3-GGUF/supertonic-3-q8_0.gguf",
    format: "GGUF",
    size: "~433 MB",
    notes: "Fast multilingual TTS with a small memory footprint and stable long-form output.",
    voiceCloning: false,
    recommended: false,
    task: ["tts"],
    modes: ["offline"],
    language: "multi",
  },
  {
    id: "qwen3-tts-12hz-0.6b-base-q8_0.gguf",
    name: "Qwen3 TTS 0.6B Base (GGUF, Q8_0)",
    filename: "qwen3-tts-12hz-0.6b-base-q8_0.gguf",
    family: "qwen3_tts",
    repoPath: "Qwen3-TTS-12Hz-0.6B-Base-GGUF/qwen3-tts-12hz-0.6b-base-q8_0.gguf",
    format: "GGUF",
    size: "~1.9 GB",
    notes: "Multilingual Qwen3 TTS with zero-shot cloning and reference-transcript control.",
    voiceCloning: true,
    recommended: false,
    task: ["tts", "clone"],
    modes: ["offline"],
    language: "multi",
  },
  {
    id: "voxcpm2-q8_0.gguf",
    name: "VoxCPM2 (GGUF, Q8_0)",
    filename: "voxcpm2-q8_0.gguf",
    family: "voxcpm2",
    repoPath: "VoxCPM2-GGUF/voxcpm2-q8_0.gguf",
    format: "GGUF",
    size: "~2.8 GB",
    notes: "Larger VoxCPM2 build with stronger cloning and multilingual prosody.",
    voiceCloning: true,
    recommended: false,
    task: ["tts", "clone"],
    modes: ["offline", "streaming"],
    language: "multi",
  },
];

// Every catalog entry resolves to its Hugging Face file.
for (const entry of GGUF_CATALOG) {
  entry.url = `${HF_BASE}/${entry.repoPath}`;
  entry.pageUrl = `https://huggingface.co/${HF_REPO}`;
}

// audio.cpp's own Hugging Face repo only publishes a subset of the families the
// engine supports, so GLM-TTS, F5-TTS and ZONOS never showed up in Model
// Manager. These packages are published elsewhere on Hugging Face and are built
// for audio.cpp (same GGUF family ids), so merging them lists every supported
// family without touching the engine.
const EXTERNAL_CATALOG = [
  {
    id: "glm-tts-q8_0.gguf",
    name: "GLM-TTS Multilingual (GGUF, Q8_0)",
    filename: "GLM-TTS_Q8.gguf",
    family: "glm_tts",
    repo: "mirek190/audio.cpp",
    repoPath: "Text to audio (TTS)/GLM-TTS_Q8.gguf",
    format: "GGUF",
    size: "~5.1 GB",
    sizeBytes: 5143800000,
    notes: "GLM-TTS: Chinese + English zero-shot TTS with voice cloning (Llama + Whisper-VQ + Flow/DiT + HiFT).",
    voiceCloning: true,
    recommended: false,
    task: ["tts", "clone"],
    modes: ["offline"],
    language: "zh",
  },
  {
    id: "habibi-unified",
    name: "Habibi-TTS Unified (F5-TTS, Arabic multi-dialect GGUF)",
    filename: "habibi-unified",
    family: "f5_tts",
    package: {
      repo: "trklou/audio.cpp",
      targetDir: "Habibi-TTS-Unified",
      packageId: "habibi_unified",
      stripPrefix: "habibi-unified",
      files: ["habibi-unified/habibi-unified-orig.gguf", "habibi-unified/vocab.txt"],
    },
    format: "GGUF",
    size: "~1.4 GB",
    sizeBytes: 1403189792,
    notes: "F5-TTS family checkpoint (Habibi-TTS, SWivid) converted for the audio.cpp runtime: zero-shot voice cloning, Arabic multi-dialect. Needs the vocos_mel_24khz vocoder package.",
    voiceCloning: true,
    recommended: true,
    task: ["tts", "clone"],
    modes: ["offline"],
    language: "multi",
  },
  {
    id: "zonos3-mini-ptq",
    name: "ZONOS3-Mini (GGUF pack, Q4_0/Q8_0)",
    filename: "zonos3-mini-ptq",
    family: "zonos3",
    package: {
      repo: "Zyphra/ZONOS3-Mini",
      targetDir: "ZONOS3-Mini-GGUF",
      packageId: "zonos3_mini_ptq",
      stripPrefix: "gguf",
      files: ["gguf/backbone-ptq.gguf", "gguf/zac-keep2.gguf", "gguf/spk-encoder.gguf"],
    },
    format: "GGUF",
    size: "~1.2 GB",
    sizeBytes: 1161000000,
    notes: "Zyphra ZONOS3-Mini: 9-language TTS with speaker embeddings and reference-clip cloning.",
    voiceCloning: true,
    recommended: false,
    task: ["tts", "clone"],
    modes: ["offline", "streaming"],
    language: "multi",
  },
  // F5-TTS from other repositories. The cstr/f5-tts-GGUF build is converted
  // for CrispASR ("packed GGUF namespace does not exist: transformer" in
  // audio.cpp), so the working packages come from trklou/audio.cpp.
  {
    id: "habibi-egy",
    name: "Habibi-TTS Egyptian (F5-TTS GGUF)",
    filename: "habibi-egy",
    family: "f5_tts",
    package: {
      repo: "trklou/audio.cpp",
      targetDir: "habibi-egy",
      packageId: "habibi_egy",
      stripPrefix: "habibi-egy",
      files: ["habibi-egy/habibi-egy-orig.gguf"],
    },
    format: "GGUF",
    size: "~1.4 GB",
    sizeBytes: 1400000000,
    notes: "F5-TTS Habibi Egyptian dialect checkpoint, packaged for audio.cpp.",
    voiceCloning: true,
    recommended: false,
    task: ["tts", "clone"],
    modes: ["offline"],
    language: "ar",
  },
  {
    id: "habibi-msa",
    name: "Habibi-TTS Modern Standard Arabic (F5-TTS GGUF)",
    filename: "habibi-msa",
    family: "f5_tts",
    package: {
      repo: "trklou/audio.cpp",
      targetDir: "habibi-msa",
      packageId: "habibi_msa",
      stripPrefix: "habibi-msa",
      files: ["habibi-msa/habibi-msa-orig.gguf"],
    },
    format: "GGUF",
    size: "~1.4 GB",
    sizeBytes: 1400000000,
    notes: "F5-TTS Habibi Modern Standard Arabic checkpoint, packaged for audio.cpp.",
    voiceCloning: true,
    recommended: false,
    task: ["tts", "clone"],
    modes: ["offline"],
    language: "ar",
  },
  {
    id: "habibi-alg",
    name: "Habibi-TTS Algerian (F5-TTS GGUF)",
    filename: "habibi-alg",
    family: "f5_tts",
    package: {
      repo: "trklou/audio.cpp",
      targetDir: "habibi-alg",
      packageId: "habibi_alg",
      stripPrefix: "habibi-alg",
      files: ["habibi-alg/habibi-alg-orig.gguf"],
    },
    format: "GGUF",
    size: "~1.4 GB",
    sizeBytes: 1400000000,
    notes: "F5-TTS Habibi Algerian dialect checkpoint, packaged for audio.cpp.",
    voiceCloning: true,
    recommended: false,
    task: ["tts", "clone"],
    modes: ["offline"],
    language: "ar",
  },
  {
    id: "vocos-mel-24khz",
    name: "Vocos mel 24kHz vocoder (GGUF)",
    filename: "vocos-mel-24khz",
    family: "f5_tts",
    package: {
      repo: "trklou/audio.cpp",
      targetDir: "vocos-mel-24khz",
      packageId: "vocos_mel_24khz",
      stripPrefix: "vocos-mel-24khz",
      files: ["vocos-mel-24khz/vocos-mel-24khz-orig.gguf"],
    },
    format: "GGUF",
    size: "~100 MB",
    sizeBytes: 100000000,
    notes: "Standalone Vocos vocoder GGUF. Required for F5-TTS / Habibi synthesis when the vocoder is not bundled in the checkpoint.",
    // A vocoder is a helper file, not a speaking model: it cannot be loaded as
    // a TTS model by itself ("does not even load").
    helper: true,
    voiceCloning: false,
    recommended: false,
    task: ["tts"],
    modes: ["offline"],
    language: "multi",
  },
  {
    id: "zonos2-q8_0",
    name: "ZONOS2 (GGUF pack, Q8_0)",
    filename: "zonos2-q8_0",
    family: "zonos2",
    package: {
      repo: "Zyphra/ZONOS2-GGUF",
      targetDir: "ZONOS2-GGUF",
      packageId: "zonos2_q8_0",
      stripPrefix: "",
      files: ["zonos2-q8_0.gguf", "spk-encoder.gguf", "dac.gguf"],
    },
    format: "GGUF",
    size: "~8.5 GB",
    sizeBytes: 5196000000,
    notes: "Zyphra ZONOS2: multilingual TTS with speaker embeddings and reference-clip cloning.",
    voiceCloning: true,
    recommended: false,
    task: ["tts", "clone"],
    modes: ["offline", "streaming"],
    language: "multi",
  },
];

for (const entry of EXTERNAL_CATALOG) {
  if (entry.package) {
    const first = entry.package.files[0];
    entry.url = `https://huggingface.co/${entry.package.repo}/resolve/main/${first.split("/").map(encodeURIComponent).join("/")}`;
    entry.pageUrl = `https://huggingface.co/${entry.package.repo}`;
  } else {
    entry.url = `https://huggingface.co/${entry.repo}/resolve/main/${entry.repoPath.split("/").map(encodeURIComponent).join("/")}`;
    entry.pageUrl = `https://huggingface.co/${entry.repo}`;
  }
}

// Friendly labels for the files the community repositories publish. Chatterbox
// ships one multilingual GGUF (the engine's T3 multilingual tensors are inside
// it) and the Turbo build is the fast "Flash" model, so searching for either
// name finds them.
const FILE_LABELS = {
  "chatterbox-q8_0.gguf": "Chatterbox Multilingual (Q8_0)",
  "chatterbox-f16.gguf": "Chatterbox Multilingual (F16)",
  "chatterbox-turbo-q8_0.gguf": "Chatterbox Turbo — Flash (Q8_0)",
};

// Extra search terms for names users type but the file name does not contain.
const FILE_NOTES = {
  "chatterbox-turbo-q8_0.gguf": "Chatterbox Flash — the fast Turbo build: expressive zero-shot voice cloning in a small, quick model.",
  "chatterbox-q8_0.gguf": "Chatterbox Multilingual — expressive zero-shot voice cloning across 19 languages.",
  "chatterbox-f16.gguf": "Chatterbox Multilingual — expressive zero-shot voice cloning across 19 languages.",
};

// The official Kokoro v1.0 preset voice set. These are the voices the model
// itself ships with, so the panel offers exactly them (no cloning UI) whenever
// a kokoro_tts model is selected.
const KOKORO_VOICES = [
  "af_heart", "af_alloy", "af_aoede", "af_bella", "af_jessica", "af_kore",
  "af_nicole", "af_nova", "af_river", "af_sarah", "af_sky",
  "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael",
  "am_onyx", "am_puck", "am_santa",
  "bf_alice", "bf_emma", "bf_isabella", "bf_lily",
  "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
].map((id) => {
  const lang = id.startsWith("a") ? "en-us" : "en-gb";
  const gender = id[1] === "f" ? "Female" : "Male";
  const label = id.slice(3).replace(/^./, (c) => c.toUpperCase());
  return { id, name: `${label} (${id})`, language: lang, gender };
});

// Family capabilities the audio.cpp engine exposes. Preset-voice families show
// their built-in voice set and hide cloning; cloning families accept a reference
// clip plus its transcript.
const FAMILY_PROFILES = {
  kokoro_tts: { family: "kokoro_tts", label: "Kokoro", task: ["tts"], voiceCloning: false, voices: KOKORO_VOICES, supportsReferenceText: false },
  piper_tts: { family: "piper_tts", label: "Piper", task: ["tts"], voiceCloning: false, voices: [], supportsReferenceText: false },
  supertonic: { family: "supertonic", label: "Supertonic", task: ["tts"], voiceCloning: false, voices: [], supportsReferenceText: false },
  oute_tts: { family: "oute_tts", label: "OuteTTS", task: ["tts"], voiceCloning: false, voices: [], supportsReferenceText: false },
  plapre: { family: "plapre", label: "Plapre", task: ["tts"], voiceCloning: false, voices: [], supportsReferenceText: false },
  voxcpm1: { family: "voxcpm1", label: "VoxCPM1", task: ["tts", "clone"], voiceCloning: true, voices: [], supportsReferenceText: true },
  voxcpm2: { family: "voxcpm2", label: "VoxCPM2", task: ["tts", "clone"], voiceCloning: true, voices: [], supportsReferenceText: true },
  chatterbox: { family: "chatterbox", label: "Chatterbox Multilingual", task: ["tts", "clone"], voiceCloning: true, voices: [], supportsReferenceText: true },
  chatterbox_turbo: { family: "chatterbox_turbo", label: "Chatterbox Turbo (Flash)", task: ["tts", "clone"], voiceCloning: true, voices: [], supportsReferenceText: true },
  f5_tts: { family: "f5_tts", label: "F5-TTS", task: ["tts", "clone"], voiceCloning: true, voices: [], supportsReferenceText: true },
  glm_tts: { family: "glm_tts", label: "GLM-TTS", task: ["tts", "clone"], voiceCloning: true, voices: [], supportsReferenceText: true },
  // ZONOS rejects a reference_text request option, so the panel must not show it.
  zonos2: { family: "zonos2", label: "ZONOS2", task: ["tts", "clone"], voiceCloning: true, voices: [], supportsReferenceText: false },
  zonos3: { family: "zonos3", label: "ZONOS3-Mini", task: ["tts", "clone"], voiceCloning: true, voices: [], supportsReferenceText: false },
  neutts: { family: "neutts", label: "NeuTTS", task: ["tts"], voiceCloning: false, voices: [], supportsReferenceText: false },
  vibevoice: { family: "vibevoice", label: "VibeVoice", task: ["tts", "clone"], voiceCloning: true, voices: [], supportsReferenceText: true },
  pocket_tts: { family: "pocket_tts", label: "PocketTTS", task: ["tts", "clone"], voiceCloning: true, voices: [], supportsReferenceText: true },
  qwen3_tts: { family: "qwen3_tts", label: "Qwen3 TTS", task: ["tts", "clone"], voiceCloning: true, voices: [], supportsReferenceText: true },
};

// Families published by audio.cpp that may not be in the offline seed catalog or
// installed yet. They are still selectable in Model Manager's manual mapping.
const EXTRA_FAMILIES = [
  "chatterbox", "chatterbox_turbo", "chatterbox_flash", "chatterbox_multilingual",
  "f5_tts", "zonos", "cosyvoice3", "fish_audio", "fish_drama3", "index_tts2",
  "glm_tts", "firered_audio", "fireredtts3", "omnivoice", "vibevoice", "qwen3_tts",
  "moss_tts_local", "moss_tts_nano", "sanotts", "dots_tts", "dramabox",
  "confucius4_tts", "breeze_tts", "echo_tts", "gradium_phonon", "higgs_audio_tts",
  "irodori_tts", "kugelaudio", "lfm2_audio", "lfm3_audio", "magpie_tts", "maya1",
  "minimax_h3", "ming3_audio", "ming3_tts", "neutts", "oute_tts", "plapre",
  "vieneu_v3_turbo", "voxtral_tts",
];

// Manual family/task choices made in Model Manager. audio.cpp only needs the
// family id when it cannot infer one from the GGUF metadata, so this table is
// the memory that keeps a hand-picked family across reloads and restarts.
const MODEL_MAPPING_FILE = path.join(DIRS.config, "tts-model-families.json");

function readModelMappings() {
  try {
    return JSON.parse(fs.readFileSync(MODEL_MAPPING_FILE, "utf8")) || {};
  } catch (_) {
    return {};
  }
}

function modelMapping(filename) {
  const name = path.basename(String(filename || ""));
  return name ? (readModelMappings()[name] || null) : null;
}

function saveModelMapping(input = {}) {
  const name = path.basename(String(input.filename || input.model || "").trim());
  if (!name) throw new Error("A model filename is required.");
  const family = String(input.family || "").trim();
  if (!family || family === "auto") throw new Error("Pick a model family to save.");
  const task = (Array.isArray(input.task) ? input.task : String(input.task || "")
    .split(","))
    .map((value) => String(value).trim())
    .filter(Boolean);
  const tasks = task.length ? task : (FAMILY_PROFILES[family]?.task || ["tts"]);
  const profile = FAMILY_PROFILES[family];
  const voiceCloning = input.voiceCloning != null
    ? Boolean(input.voiceCloning)
    : profile
      ? profile.voiceCloning
      : tasks.includes("clone");
  const mappings = readModelMappings();
  mappings[name] = { family, task: tasks, voiceCloning, savedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(MODEL_MAPPING_FILE), { recursive: true });
  fs.writeFileSync(MODEL_MAPPING_FILE, JSON.stringify(mappings, null, 2), "utf8");
  return { filename: name, ...mappings[name] };
}

// Everything the panel needs to know about one model: its audio.cpp family, the
// tasks it performs, whether it can clone, and which built-in voices it has.
function modelFeatures(filename) {
  const name = path.basename(String(filename || ""));
  if (!name) return null;
  const saved = modelMapping(name) || {};
  const seed = catalogModels().find((m) => m.filename === name) || GGUF_CATALOG.find((m) => m.filename === name);
  const detectedFamily = seed?.family || guessFamily(name);
  const family = saved.family || detectedFamily || "auto";
  const profile = FAMILY_PROFILES[family] || null;
  const voiceCloning = saved.voiceCloning != null
    ? Boolean(saved.voiceCloning)
    : profile
      ? profile.voiceCloning
      : seed?.voiceCloning === false
        ? false
        : seed?.voiceCloning === true
          ? true
          : false;
  const task = saved.task || profile?.task || seed?.task || ["tts"];
  return {
    family,
    label: profile?.label || family,
    engine: "audiocpp",
    detectedFamily,
    manual: Boolean(saved.family),
    task,
    voiceCloning,
    presetVoices: !voiceCloning,
    voices: profile?.voices || [],
    supportsReferenceText: profile ? profile.supportsReferenceText !== false : voiceCloning,
  };
}

function familyLabel(family) {
  return FAMILY_PROFILES[family]?.label
    || String(family || "")
      .replace(/_/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .replace(/\bTts\b/g, "TTS")
      .replace(/\bGlm\b/g, "GLM")
      .replace(/\bLfm(\d)/g, "LFM$1");
}

// Families offered by the Model Manager override selector: everything the
// catalog knows, everything already installed, plus the curated profiles.
function listFamilies() {
  const seen = new Map();
  const add = (family, extra = {}) => {
    if (!family || family === "auto" || seen.has(family)) return;
    const profile = FAMILY_PROFILES[family] || null;
    const lower = family.toLowerCase();
    const voiceCloning = profile
      ? profile.voiceCloning
      : PRESET_VOICE_PATTERN.test(lower)
        ? false
        : true;
    seen.set(family, {
      family,
      label: profile?.label || familyLabel(family),
      task: profile?.task || (voiceCloning ? ["tts", "clone"] : ["tts"]),
      voiceCloning,
      voices: profile?.voices || [],
      ...extra,
    });
  };
  for (const profile of Object.values(FAMILY_PROFILES)) add(profile.family);
  for (const family of EXTRA_FAMILIES) add(family);
  for (const model of catalogModels()) {
    if (!(model.task || []).includes("tts")) continue;
    add(model.family, { task: model.task, voiceCloning: model.voiceCloning === true });
  }
  for (const item of modelGgufFiles()) add(guessFamily(path.basename(item.file)));
  return [...seen.values()].sort((a, b) => a.label.localeCompare(b.label));
}

// The catalog above is only a fast offline seed. The real library is the whole
// audio-cpp/audio.cpp-gguf repo, fetched once and cached so every GGUF package
// (TTS, ASR, separation, ...) is installable and downloads straight from HF.
let repoCatalog = { at: 0, models: [], error: "" };

const ASR_PATTERN = /(whisper|asr|transcri|canary|citrinet|kroko|gigaam|granite-speech|haas|dettato|parakeet|higgs-audio-v3-stt|cohere|voxtral|nemotron-asr|kyutai)/i;
const AUDIO_TOOL_PATTERN = /(demucs|roformer|separat|audio-sr|audiosr|apollo|universr|pulsevad|ast-audioset|ced-|fireredvad|vad-|bark|musicgen|ace-step|heartmula|controlfoley|audio-class)/i;
const PRESET_VOICE_PATTERN = /(kokoro|piper|kitten|supertonic|oute|plapre)/i;
const CLONING_PATTERN = /(chatterbox|voxcpm|cosyvoice|fish|index|f5|zonos|qwen3-tts|higgs|kugel|irodori|neutts|dots|maya|ming|minimax|dramabox|confucius|breeze|gradium|magpie|vibevoice|omnivoice|vieneu|pocket|dramabox|zonos|inflect|moss)/i;

function prettyFileLabel(filename) {
  return String(filename || "")
    .replace(/\.gguf$/i, "")
    .replace(/-+/g, " ")
    // Keep quant underscores (Q8_0), only uppercase the token.
    .replace(/\b(q\d[_a-z0-9]*|f16|f32|bf16|iq\d[_a-z0-9]*|tq\d[_a-z0-9]*)\b/gi, (m) => m.toUpperCase())
    .replace(/\s+/g, " ")
    .trim();
}

function catalogEntryFromFile(file) {
  const repoPath = file.rfilename;
  const filename = path.basename(repoPath);
  const dir = repoPath.includes("/") ? repoPath.split("/")[0] : "audio.cpp";
  const familyLabel = dir.replace(/-GGUF$/i, "");
  // audio.cpp needs its own family id (kokoro_tts, piper_tts, voxcpm1, …). The
  // Hugging Face folder name alone would produce kokoro_82m, which the engine
  // rejects, so map it through the same filename rules used for loading.
  const slug = familyLabel.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "audio";
  const guessed = guessFamily(dir);
  const family = guessed !== "auto" ? guessed : slug;
  const lower = repoPath.toLowerCase();
  const isAsr = ASR_PATTERN.test(lower);
  const isTool = !isAsr && AUDIO_TOOL_PATTERN.test(lower);
  const cloning = !isAsr && !isTool && CLONING_PATTERN.test(lower) && !PRESET_VOICE_PATTERN.test(lower);
  let tasks = ["tts"];
  if (isAsr) tasks = ["asr"];
  else if (isTool) tasks = ["gen"];
  else if (cloning) tasks = ["tts", "clone"];
  const sizeBytes = Number(file.size) || 0;
  return {
    id: repoPath,
    name: FILE_LABELS[filename] || `${familyLabel} — ${prettyFileLabel(filename)}`,
    filename,
    family,
    repoPath,
    format: "GGUF",
    sizeBytes,
    size: sizeBytes ? formatBytes(sizeBytes) : "Unknown",
    notes: FILE_NOTES[filename] || (isAsr
      ? "audio.cpp speech recognition / transcription package (use it to transcribe reference clips)."
      : isTool
        ? "audio.cpp audio generation / separation / analysis package."
        : cloning
          ? "audio.cpp GGUF voice model with zero-shot voice cloning from a reference clip."
          : "audio.cpp GGUF text-to-speech voice model with built-in preset voices."),
    voiceCloning: cloning,
    recommended: false,
    task: tasks,
    modes: ["offline"],
    language: "multi",
    url: `${HF_BASE}/${repoPath}`,
    pageUrl: `https://huggingface.co/${HF_REPO}/tree/main/${dir}`,
  };
}

async function fetchRepoCatalog(force = false) {
  const TTL = 10 * 60 * 1000;
  if (!force && repoCatalog.models.length && Date.now() - repoCatalog.at < TTL) {
    return repoCatalog.models;
  }
  try {
    const res = await fetch(`https://huggingface.co/api/models/${HF_REPO}?blobs=true`, {
      headers: { "User-Agent": "UncensoredAIStudio/1.0" },
    });
    if (!res.ok) throw new Error(`Hugging Face returned HTTP ${res.status}`);
    const data = await res.json();
    const files = (Array.isArray(data.siblings) ? data.siblings : [])
      .filter((entry) => /\.gguf$/i.test(entry.rfilename));
    const models = files.map(catalogEntryFromFile);
    if (models.length) {
      repoCatalog = { at: Date.now(), models, error: "" };
    }
  } catch (err) {
    repoCatalog.error = err.message || String(err);
  }
  return repoCatalog.models.length ? repoCatalog.models : GGUF_CATALOG;
}

function catalogModels() {
  const base = repoCatalog.models.length ? repoCatalog.models : GGUF_CATALOG;
  const seen = new Set(base.map((m) => m.id));
  return [...base, ...EXTERNAL_CATALOG.filter((m) => !seen.has(m.id))];
}

const downloadState = new Map();

const state = {
  ready: false,
  running: false,
  loading: false,
  model: "",
  family: "",
  engine: "",       // "audiocpp" | "python"
  error: "",
  device: "cpu",
  generation: null,
  logs: [],
  proc: null,
};

function log(line) {
  const text = String(line || "").replace(/\x1b\[[0-9;]*m/g, "").trimEnd();
  if (!text) return;
  state.logs.push(text);
  if (state.logs.length > 300) state.logs.shift();
}

function cpuRuntimeInstalled() {
  return Boolean(findServerBinary(DIRS.ttsRuntime)) || exists(AUDIOCPP);
}

function runtimeInstalled() {
  return cpuRuntimeInstalled() || exists(VENV_PY);
}

// Every model lives in its own folder: app/tts-models/<model>/<model>.gguf.
// Older installs kept single GGUF files loose next to the folders, so the first
// listing moves each file into its own folder. Multi-file packages already have
// one folder and are left alone.
let foldersMigrated = false;
// F5-TTS / Habibi read a vocab.txt that must sit next to the GGUF. Downloads
// and imports of a single file do not carry it, so copy the shared one.
function ensureF5Vocab(folder, name) {
  if (!/f5|habibi/i.test(String(name || ""))) return;
  const target = path.join(folder, "vocab.txt");
  if (exists(target)) return;
  const candidates = [
    path.join(DIRS.ttsModels, "vocab.txt"),
    path.join(DIRS.ttsModels, "Habibi-TTS-Unified", "vocab.txt"),
  ];
  for (const source of candidates) {
    if (!exists(source)) continue;
    try { fs.copyFileSync(source, target); } catch (_) {}
    return;
  }
}

function ensureModelFolders() {
  if (foldersMigrated) return;
  foldersMigrated = true;
  for (const entry of listDir(DIRS.ttsModels)) {
    if (!entry.isFile() || !/\.gguf$/i.test(entry.name)) continue;
    const source = path.join(DIRS.ttsModels, entry.name);
    const folder = path.join(DIRS.ttsModels, entry.name.replace(/\.gguf$/i, ""));
    const target = path.join(folder, entry.name);
    try {
      if (exists(target)) {
        fs.unlinkSync(source);
        continue;
      }
      fs.mkdirSync(folder, { recursive: true });
      fs.renameSync(source, target);
      log(`[tts] moved ${entry.name} into ${path.basename(folder)}/`);
    } catch (err) {
      log(`[tts] could not move ${entry.name} into its folder: ${err.message}`);
    }
  }
  for (const entry of listDir(DIRS.ttsModels)) {
    if (entry.isDirectory()) ensureF5Vocab(path.join(DIRS.ttsModels, entry.name), entry.name);
  }
}

// Every GGUF model on disk, whether it still sits loose or inside its folder.
function modelGgufFiles() {
  const files = [];
  for (const entry of listDir(DIRS.ttsModels)) {
    if (entry.isFile() && /\.gguf$/i.test(entry.name)) {
      files.push({ file: path.join(DIRS.ttsModels, entry.name), dir: "" });
      continue;
    }
    if (!entry.isDirectory()) continue;
    const dir = path.join(DIRS.ttsModels, entry.name);
    for (const name of ggufFilesIn(dir)) files.push({ file: path.join(dir, name), dir });
  }
  return files;
}

function quarantineInvalid() {
  // The old downloader wrote a JSON manifest into the .gguf path, producing a
  // 3 KB "model" that audiocpp rejects with "invalid magic characters".
  const quarantine = path.join(DIRS.ttsCache, "quarantine");
  try { fs.mkdirSync(quarantine, { recursive: true }); } catch (_) {}
  for (const item of modelGgufFiles()) {
    if (hasGgufMagic(item.file)) continue;
    try {
      fs.renameSync(item.file, path.join(quarantine, `${Date.now()}-${path.basename(item.file)}`));
      log(`[tts] quarantined invalid model file ${path.basename(item.file)}`);
    } catch (_) {}
  }
}

function fileStatus(file) {
  const sizeBytes = statSize(file);
  const magic = hasGgufMagic(file);
  return {
    sizeBytes,
    actualSize: formatBytes(sizeBytes),
    valid: magic,
    invalid: !magic,
    invalidReason: !magic
      ? "File is not a GGUF model (stub or interrupted download). Re-download it."
      : "",
  };
}

// cstr/f5-tts-GGUF publishes a CrispASR conversion that has no `transformer`
// tensor namespace, so audio.cpp loads it and then fails on the first word.
// Say that in plain words instead of a raw engine error.
const CRISPASR_F5 = /^f5-tts-v1-base-f16\.gguf$/i;
function assertPlayable(modelPath) {
  if (!CRISPASR_F5.test(path.basename(modelPath || ""))) return;
  throw new Error(
    "This F5-TTS file was converted for CrispASR, not audio.cpp, so it cannot make speech here. " +
    "Delete it and download Habibi-TTS (F5-TTS) from the TTS library."
  );
}

function listModels() {
  ensureModelFolders();
  quarantineInvalid();
  const installed = [];
  for (const item of modelGgufFiles()) {
    const full = item.file;
    const entry = { name: path.basename(full) };
    // A folder with two or more GGUF files is a package and is listed below.
    if (item.dir && ggufFilesIn(item.dir).length > 1) continue;
    const status = fileStatus(full);
    const catalog = catalogModels().find((m) => m.filename === entry.name);
    // Vocoders / helper packages never appear as speaking models.
    if (catalog?.helper || /vocos/i.test(entry.name)) continue;
    const features = modelFeatures(entry.name);
    installed.push({
      ...(catalog || {}),
      id: entry.name,
      filename: entry.name,
      name: catalog?.name || entry.name,
      family: features.family,
      detectedFamily: features.detectedFamily,
      manualFamily: features.manual,
      features,
      format: "GGUF",
      size: status.actualSize,
      localSize: status.actualSize,
      sizeBytes: status.sizeBytes,
      packagePath: item.dir || "",
      installed: status.valid,
      pending: false,
      custom: !catalog,
      voiceCloning: features.voiceCloning,
      invalid: status.invalid,
      invalidReason: status.invalidReason,
      url: catalog ? `${HF_BASE}/${catalog.repoPath}` : "",
      pageUrl: catalog?.pageUrl || `https://huggingface.co/${HF_REPO}`,
      task: features.task,
      modes: ["offline"],
    });
  }

  // Multi-file packages (ZONOS3-Mini, ZONOS2) are folders of GGUF files;
  // audio.cpp loads the folder, so show them as installed models too.
  const packages = [];
  for (const entry of listDir(DIRS.ttsModels)) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(DIRS.ttsModels, entry.name);
    const ggufs = ggufFilesIn(dir);
    // One GGUF in a folder is a normal single-file model (listed above).
    if (ggufs.length < 2) continue;
    const catalog = catalogModels().find((m) => m.package && (m.package.targetDir === entry.name || m.id === entry.name || m.filename === entry.name));
    if (catalog?.helper || /vocos/i.test(entry.name)) continue;
    const features = modelFeatures(catalog?.filename || entry.name);
    const total = dirSize(dir);
    packages.push({
      ...(catalog || {}),
      id: catalog?.filename || entry.name,
      filename: catalog?.filename || entry.name,
      name: catalog?.name || entry.name,
      family: catalog?.family || features.family,
      features,
      format: "GGUF",
      size: formatBytes(total),
      localSize: formatBytes(total),
      sizeBytes: total,
      installed: catalog?.package
        ? ggufs.length >= catalog.package.files.filter((file) => /\.gguf$/i.test(file)).length
        : true,
      pending: false,
      custom: !catalog,
      packagePath: dir,
      voiceCloning: features.voiceCloning,
      task: features.task,
      modes: ["offline"],
      url: catalog?.url || "",
      pageUrl: catalog?.pageUrl || "",
    });
  }

  const knownFiles = new Set([...installed.map((i) => i.filename), ...packages.map((p) => p.filename)]);
  const missing = catalogModels()
    .filter((m) => !knownFiles.has(m.filename))
    .map((m) => ({
      ...m,
      helper: Boolean(m.helper),
      installed: false,
      pending: false,
      sizeBytes: m.sizeBytes || 0,
      localSize: "",
      url: `${HF_BASE}/${m.repoPath}`,
      pageUrl: m.pageUrl || `https://huggingface.co/${HF_REPO}`,
    }));

  // Python chatterbox models live as JSON manifests in the same folder.
  const python = [];
  for (const entry of listDir(DIRS.ttsModels)) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) continue;
    python.push({
      id: entry.name,
      filename: entry.name,
      name: entry.name.replace(/\.json$/i, ""),
      format: "PyTorch",
      family: "chatterbox",
      installed: true,
      sizeBytes: statSize(path.join(DIRS.ttsModels, entry.name)),
      localSize: formatBytes(statSize(path.join(DIRS.ttsModels, entry.name))),
      task: ["tts", "clone"],
      modes: ["offline"],
    });
  }

  return [...installed, ...packages, ...missing, ...python];
}

function guessFamily(name) {
  const n = name.toLowerCase();
  if (n.includes("zonos3")) return "zonos3";
  if (n.includes("zonos")) return "zonos2";
  if (n.includes("glm") && n.includes("tts")) return "glm_tts";
  if (n.includes("f5-tts") || n.includes("f5_tts") || n.includes("habibi")) return "f5_tts";
  if (n.includes("neutts")) return "neutts";
  if (n.includes("vibevoice") && n.includes("asr")) return "vibevoice_asr";
  if (n.includes("vibevoice")) return "vibevoice";
  if (n.includes("voxcpm2")) return "voxcpm2";
  if (n.includes("voxcpm")) return "voxcpm1";
  if (n.includes("kokoro")) return "kokoro_tts";
  if (n.includes("pocket-tts") || n.includes("pocket_tts") || n.includes("pockettts")) return "pocket_tts";
  if (n.includes("piper")) return "piper_tts";
  if (n.includes("supertonic")) return "supertonic";
  if (n.includes("qwen") && n.includes("tts")) return "qwen3_tts";
  if (n.includes("qwen")) return "qwen3-tts";
  if (n.includes("chatterbox_turbo") || n.includes("chatterbox-turbo")) return "chatterbox_turbo";
  if (n.includes("chatter")) return "chatterbox";
  return "auto";
}

// audio.cpp needs its own family id (kokoro_tts, voxcpm1, chatterbox_turbo…).
// A saved manual mapping wins, then the catalog/GGUF filename, and only then an
// explicit request value.
function resolveFamily(modelName, requested) {
  const filename = path.basename(String(modelName || ""));
  // A hand-picked family in Model Manager always wins over detection.
  const saved = modelMapping(filename);
  if (saved?.family) return saved.family;
  const seed = catalogModels().find((m) => m.filename === filename || m.id === filename || (m.package && m.package.targetDir === filename));
  if (seed?.family) return seed.family;
  const guessed = guessFamily(filename);
  if (guessed !== "auto") return guessed;
  const asked = requested && requested !== "auto" ? String(requested) : "";
  return asked || "auto";
}

function ggufFilesIn(dir) {
  try {
    return fs.readdirSync(dir).filter((file) => /\.gguf$/i.test(file));
  } catch (_) {
    return [];
  }
}

function dirSize(dir) {
  let total = 0;
  for (const file of ggufFilesIn(dir)) total += statSize(path.join(dir, file));
  return total;
}

// A model path is a .gguf file, or a folder for the multi-file packages
// (ZONOS2/ZONOS3 packs), which audio.cpp loads from its folder.
function isGgufModel(modelPath) {
  if (!modelPath) return false;
  try {
    if (fs.statSync(modelPath).isDirectory()) return ggufFilesIn(modelPath).length > 0;
  } catch (_) {
    return false;
  }
  return hasGgufMagic(modelPath);
}

// audio.cpp identifies a model by the id in its config, which is the basename
// of the path it was handed (the package folder for ZONOS2/ZONOS3 packs). A
// package_id may also be accepted by newer builds, so both are matched when
// waiting for a load instead of assuming one of them.
function audioModelIds(modelPath) {
  const base = path.basename(modelPath);
  const ids = [base];
  try {
    if (fs.statSync(modelPath).isDirectory()) {
      const entry = catalogModels().find((m) => m.package && (m.package.targetDir === base || m.id === base || m.filename === base));
      if (entry?.package?.packageId) ids.push(entry.package.packageId);
    }
  } catch (_) {}
  return [...new Set(ids.filter(Boolean))];
}

// The id the UI knows a model by: a package loads from its folder, but the
// Model Manager and TTS page list it under the catalog filename
// ("zonos3-mini-ptq"), so report that instead of the folder basename.
function modelDisplayName(modelPath) {
  const base = path.basename(String(modelPath || ""));
  try {
    if (fs.statSync(modelPath).isDirectory()) {
      const entry = catalogModels().find((m) => m.package && (m.package.targetDir === base || m.id === base || m.filename === base));
      if (entry?.filename) return entry.filename;
    }
  } catch (_) {}
  return base;
}

function resolveModelPath(name) {
  ensureModelFolders();
  const raw = String(name || "");
  if (!raw) return "";
  const base = path.basename(raw);
  if (path.isAbsolute(raw) && exists(raw) && isGgufModel(raw)) return raw;
  const direct = path.join(DIRS.ttsModels, base);
  if (exists(direct) && isGgufModel(direct)) return direct;
  // Multi-file packages load from their folder, not from a single file.
  const entry = catalogModels().find((m) => m.package && (m.id === base || m.filename === base || m.package.targetDir === base));
  if (entry?.package) {
    const dir = path.join(DIRS.ttsModels, entry.package.targetDir);
    if (ggufFilesIn(dir).length) return dir;
  }
  const folder = path.join(DIRS.ttsModels, base);
  if (ggufFilesIn(folder).length) return folder;
  // One level down: package folders that contain a single GGUF plus sidecars
  // (e.g. Habibi-TTS/Unified/habibi-unified-orig.gguf).
  for (const entry of listDir(DIRS.ttsModels)) {
    if (!entry.isDirectory()) continue;
    const nested = path.join(DIRS.ttsModels, entry.name, base);
    if (exists(nested) && isGgufModel(nested)) return nested;
    for (const file of ggufFilesIn(path.join(DIRS.ttsModels, entry.name))) {
      if (file === base) return path.join(DIRS.ttsModels, entry.name, file);
    }
  }
  return "";
}

// ── voices ──────────────────────────────────────────────────────────────────
// Two fixed folders keep voices organised:
//   app/tts-voices/tts-default-voices/<family>/<model>/<clip>.wav  (shipped / per model)
//   app/tts-voices/tts-cloned-voices/<clip>.wav                    (user uploads)
// Every cloning model gets a neutral default reference clip, so "default voice"
// always works instead of failing with "requires a session voice".
const VOICE_AUDIO_RE = /\.(wav|aiff?c?|au|snd|dsf|dff|raw|pcm|flac|alac|m4a|m4b|ape|wv|wma|tta|shn|mp3|aac|ogg|oga|opus|mpc|ra|ram|gsm|adx|atrac|aa3|oma|mp2|spx|aa|aax|mid|midi|cda|bin)$/i;
const DEFAULT_VOICE_TEXT = "Hello. This is the default voice sample for this text to speech model.";
// Families that accept reference_text next to voice_ref. ZONOS rejects it, so
// sending the field there fails the whole request.
const FAMILY_ACCEPTS_REF_TEXT = new Set([
  "f5_tts", "pocket_tts", "voxcpm1", "voxcpm2", "chatterbox", "chatterbox_turbo",
  "glm_tts", "qwen3_tts", "cosyvoice3", "fish_audio", "index_tts2",
]);

// The .txt next to a voice clip is its reference transcript. Keep it in sync
// with what the user typed, so selecting the voice later fills the panel again.
function saveVoiceTranscript(file, text) {
  if (!file) return false;
  try {
    const target = file.replace(/\.[^.]+$/, ".txt");
    const value = String(text || "").trim();
    if (value) fs.writeFileSync(target, `${value}\n`, "utf8");
    else if (exists(target)) fs.unlinkSync(target);
    return true;
  } catch (err) {
    log(`[tts] could not save reference text for ${path.basename(file)}: ${err.message}`);
    return false;
  }
}

// Find a voice clip by filename, in the cloned folder or a model's own folder.
function findVoicePath(name) {
  const base = path.basename(String(name || ""));
  if (!base) return "";
  const cloned = path.join(DIRS.ttsClonedVoices, base);
  if (exists(cloned)) return cloned;
  for (const entry of listDir(DIRS.ttsDefaultVoices)) {
    if (!entry.isDirectory()) continue;
    for (const model of listDir(path.join(DIRS.ttsDefaultVoices, entry.name))) {
      if (!model.isDirectory()) continue;
      const candidate = path.join(DIRS.ttsDefaultVoices, entry.name, model.name, base);
      if (exists(candidate)) return candidate;
    }
  }
  return "";
}

function voiceModelDir(family, model) {
  const base = path.basename(String(model || "")).replace(/\.gguf$/i, "").replace(/[^\w.-]+/g, "_");
  return path.join(DIRS.ttsDefaultVoices, family || "shared", base || "shared");
}

// Old uploads lived as loose files in app/tts-voices. Move them into the cloned
// folder once, so the two folders stay the only real locations.
function migrateVoices() {
  for (const entry of listDir(DIRS.ttsVoices)) {
    if (!entry.isFile() || !VOICE_AUDIO_RE.test(entry.name)) continue;
    const from = path.join(DIRS.ttsVoices, entry.name);
    const to = path.join(DIRS.ttsClonedVoices, entry.name);
    try { if (!exists(to)) fs.renameSync(from, to); } catch (_) {}
  }
}

function transcriptFor(file) {
  const textFile = file.replace(/\.[^.]+$/, ".txt");
  try {
    if (fs.existsSync(textFile)) return fs.readFileSync(textFile, "utf8").trim();
  } catch (_) {}
  return "";
}

// Copy the shared neutral clip into this model's default-voice folder.
function defaultVoiceFile(family, model) {
  const dir = voiceModelDir(family, model);
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { return ""; }
  const own = listDir(dir).find((entry) => entry.isFile() && /\.(wav|mp3|flac|ogg)$/i.test(entry.name));
  if (own) return path.join(dir, own.name);
  const sharedDir = path.join(DIRS.ttsDefaultVoices, "shared");
  let shared = listDir(sharedDir).find((entry) => entry.isFile() && /\.(wav|mp3|flac|ogg)$/i.test(entry.name));
  if (!shared) {
    // First run: adopt any clip that was already uploaded as the neutral voice.
    const seeded = listDir(DIRS.ttsClonedVoices).find((entry) => entry.isFile() && /\.wav$/i.test(entry.name));
    if (seeded) { try { fs.copyFileSync(path.join(DIRS.ttsClonedVoices, seeded.name), path.join(sharedDir, "default.wav")); } catch (_) {} }
    shared = listDir(sharedDir).find((entry) => entry.isFile() && /\.wav$/i.test(entry.name));
  }
  if (!shared) return "";
  const target = path.join(dir, "default.wav");
  try {
    fs.copyFileSync(path.join(sharedDir, shared.name), target);
    fs.writeFileSync(path.join(dir, "default.txt"), `${DEFAULT_VOICE_TEXT}\n`, "utf8");
  } catch (_) { return path.join(sharedDir, shared.name); }
  return target;
}

// Give a freshly downloaded model its own default-voice folder:
// app/tts-voices/tts-default-voices/<family>/<model>/default.wav
// So "Default voice" works on the first generate, with no extra step.
function provisionVoice(modelPath) {
  if (!modelPath) return "";
  try {
    ensureF5Vocab(path.dirname(modelPath), path.basename(path.dirname(modelPath)));
    const family = resolveFamily(modelPath) || "shared";
    const name = modelDisplayName(modelPath) || path.basename(modelPath);
    if (modelFeatures(name)?.voiceCloning === false) return "";
    const file = defaultVoiceFile(family, name);
    if (file) log(`[tts] default voice ready: ${path.relative(DIRS.ttsVoices, file)}`);
    return file;
  } catch (err) {
    log(`[tts] could not create the default-voice folder: ${err.message}`);
    return "";
  }
}

// Two groups for the panel: the model's own default voices and the user's
// cloned clips. Preset-voice families (Kokoro, Piper, …) only have defaults.
function listVoices(modelName) {
  migrateVoices();
  const name = String(modelName || state.model || "");
  const features = name ? modelFeatures(name) : null;
  const family = features?.family || "";
  const cloning = features ? Boolean(features.voiceCloning) : true;
  const defaults = [];
  const cloned = [];

  if (features && !cloning) {
    for (const voice of features.voices || []) {
      defaults.push({
        id: voice.id,
        filename: "",
        name: voice.name || voice.id,
        language: voice.language || "multi",
        gender: voice.gender || "Preset",
        kind: "preset",
        builtin: true,
      });
    }
    if (!defaults.length) {
      defaults.push({ id: "default", filename: "", name: "Model default voice", kind: "preset", builtin: true });
    }
  } else if (family) {
    const file = defaultVoiceFile(family, name);
    if (file) {
      defaults.push({
        id: "default",
        filename: path.basename(file),
        path: file,
        name: "Default voice",
        language: family === "f5_tts" ? "en" : "multi",
        gender: "Neutral",
        kind: "reference",
        builtin: true,
        isAudio: true,
        referenceText: transcriptFor(file),
        url: `/tts-voices/${path.relative(DIRS.ttsVoices, file).split(path.sep).map(encodeURIComponent).join("/")}`,
      });
    } else {
      defaults.push({ id: "default", filename: "", name: "Model default voice", kind: "default", builtin: true });
    }
    // Extra reference clips shipped inside the model's folder.
    for (const entry of listDir(voiceModelDir(family, name))) {
      if (!entry.isFile() || !/\.(wav|mp3|flac|ogg)$/i.test(entry.name)) continue;
      if (entry.name === "default.wav") continue;
      defaults.push({
        id: entry.name,
        filename: entry.name,
        path: path.join(voiceModelDir(family, name), entry.name),
        name: entry.name.replace(/\.[^.]+$/, ""),
        language: "multi",
        gender: "Preset",
        kind: "reference",
        builtin: true,
        isAudio: true,
        referenceText: transcriptFor(path.join(voiceModelDir(family, name), entry.name)),
      });
    }
  }

  for (const entry of listDir(DIRS.ttsClonedVoices)) {
    if (!entry.isFile() || !VOICE_AUDIO_RE.test(entry.name)) continue;
    cloned.push({
      id: entry.name,
      filename: entry.name,
      path: path.join(DIRS.ttsClonedVoices, entry.name),
      name: entry.name.replace(/\.[^.]+$/, ""),
      sizeBytes: statSize(path.join(DIRS.ttsClonedVoices, entry.name)),
      kind: "clone",
      builtin: false,
      isAudio: /\.(wav|mp3|flac|ogg)$/i.test(entry.name),
      referenceText: transcriptFor(path.join(DIRS.ttsClonedVoices, entry.name)),
      url: `/tts-voices/tts-cloned-voices/${encodeURIComponent(entry.name)}`,
    });
  }

  return { defaults, cloned, family, cloning };
}

// VoxCPM's AudioVAE encoder reserves 240000 samples (about 15 s at 16 kHz).
// A longer reference clip makes audio.cpp fail with "AudioVAE encoder sample
// capacity exceeded", so a cached 13-second mono copy is sent instead.
const REFERENCE_MAX_SECONDS = 13;
function prepareReferenceAudio(file, family) {
  if (!file || !/^voxcpm/i.test(String(family || ""))) return file;
  try {
    const ffmpeg = require("./audio-convert").findFfmpeg();
    if (!ffmpeg) return file;
    const stat = fs.statSync(file);
    const dir = path.join(DIRS.ttsCache, "reference");
    fs.mkdirSync(dir, { recursive: true });
    const stem = path.basename(file).replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_");
    const out = path.join(dir, `${stem}-${Math.round(stat.mtimeMs)}-voxcpm.wav`);
    if (exists(out)) return out;
    const result = spawnSync(ffmpeg, [
      "-hide_banner", "-nostdin", "-y", "-i", file,
      "-t", String(REFERENCE_MAX_SECONDS),
      "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", out,
    ], { windowsHide: true, timeout: 120000 });
    if (result.status === 0 && exists(out)) return out;
  } catch (err) {
    log(`[tts] could not shorten the reference clip: ${err.message}`);
  }
  return file;
}

// Pick the voice file/metadata for one request.
function resolveVoice(features, family, modelName, options, baseBody) {
  const requested = String(options.voice || "").trim();
  if (!features || !features.voiceCloning) {
    const fallback = features?.voices?.[0]?.id || "af_heart";
    baseBody.voice = requested && requested !== "default" ? requested : fallback;
    return;
  }
  let file = "";
  if (requested && requested !== "default") {
    const direct = path.join(DIRS.ttsClonedVoices, path.basename(requested));
    if (exists(direct)) file = direct;
    if (!file) {
      for (const entry of listDir(DIRS.ttsClonedVoices)) {
        if (entry.isFile() && entry.name === path.basename(requested)) file = path.join(DIRS.ttsClonedVoices, entry.name);
      }
    }
    if (!file) {
      const shipped = path.join(voiceModelDir(family, modelName), path.basename(requested));
      if (exists(shipped)) file = shipped;
    }
  }
  if (!file) file = defaultVoiceFile(family, modelName);
  if (!file || !exists(file)) return;
  baseBody.voice_ref = prepareReferenceAudio(file, family);
  if (FAMILY_ACCEPTS_REF_TEXT.has(family)) {
    const supplied = String(options.referenceText || "").trim();
    // Typed text is the voice's memory: save it next to the clip so choosing
    // this voice again fills the field with it.
    if (supplied) saveVoiceTranscript(file, supplied);
    baseBody.reference_text = (supplied || transcriptFor(file) || DEFAULT_VOICE_TEXT).slice(0, 1000);
  }
}

function listOutputs() {
  const outputs = [];
  for (const entry of listDir(DIRS.ttsOutputs)) {
    if (!entry.isFile() || !/\.(wav|mp3|ogg|flac)$/i.test(entry.name)) continue;
    const full = path.join(DIRS.ttsOutputs, entry.name);
    let stat = null;
    try { stat = fs.statSync(full); } catch (_) {}
    outputs.push({
      filename: entry.name,
      url: `/tts-outputs/${encodeURIComponent(entry.name)}`,
      sizeBytes: stat ? stat.size : 0,
      size: formatBytes(stat ? stat.size : 0),
      createdAt: stat ? stat.mtime.toISOString() : null,
    });
  }
  outputs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  return outputs;
}

// ── python worker (chatterbox / XTTS) ───────────────────────────────────────
function ensureWorker() {
  if (state.proc) return Promise.resolve({ ok: true });
  if (!exists(VENV_PY)) return Promise.resolve({ ok: false, error: "TTS Python runtime is not installed (app/tts-runtime/venv)." });
  if (!exists(WORKER)) return Promise.resolve({ ok: false, error: "TTS worker script is missing." });

  return new Promise((resolve) => {
    const env = portableEnv({
      HF_HOME: path.join(DIRS.ttsModels, "hub"),
      HUGGINGFACE_HUB_CACHE: path.join(DIRS.ttsModels, "hub"),
      TTS_TEMP_DIR: path.join(DIRS.ttsCache, "temp"),
    });
    const child = spawn(VENV_PY, [WORKER], { env, stdio: ["pipe", "pipe", "pipe"] });
    state.proc = child;
    let buffer = "";
    let settled = false;
    const settle = (value) => { if (!settled) { settled = true; resolve(value); } };

    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (line === "__TTS_READY__") { settle({ ok: true }); continue; }
        if (line.startsWith("__TTS_PROGRESS__")) {
          try {
            const p = JSON.parse(line.slice(16));
            state.generation = { phase: p.phase || "generate", progress: Number(p.progress) || 0, file: p.file || "" };
            state.loading = (p.phase || "").toLowerCase() === "load";
          } catch (_) {}
          continue;
        }
        if (line.startsWith("__TTS_RESULT__")) {
          try {
            const r = JSON.parse(line.slice(14));
            if (r.ok === false) state.error = r.error || "TTS worker error";
            if (r.ok !== false && r.output) state.lastOutput = r.output;
            for (const waiter of pendingResults.splice(0)) waiter(r);
          } catch (_) {}
          continue;
        }
        log(line);
      }
    });
    child.stderr.on("data", (c) => log(c.toString()));
    child.on("error", (err) => {
      state.error = `TTS worker failed: ${err.message}`;
      state.proc = null;
      settle({ ok: false, error: state.error });
    });
    child.on("exit", (code) => {
      state.proc = null;
      state.ready = false;
      state.running = false;
      if (code !== 0 && !state.error) state.error = `TTS worker exited (code ${code}).`;
      settle({ ok: false, error: state.error || "TTS worker exited." });
    });
    setTimeout(() => settle({ ok: false, error: "TTS worker did not start in time." }), 30000);
  });
}

const pendingResults = [];
function workerCommand(payload, timeoutMs = 600000) {
  return new Promise((resolve, reject) => {
    if (!state.proc) return reject(new Error("TTS worker is not running."));
    const waiter = (result) => { clearTimeout(timer); resolve(result); };
    pendingResults.push(waiter);
    const timer = setTimeout(() => {
      const index = pendingResults.indexOf(waiter);
      if (index >= 0) pendingResults.splice(index, 1);
      reject(new Error("TTS request timed out."));
    }, timeoutMs);
    try {
      state.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

// ── audio.cpp GGUF synthesis ────────────────────────────────────────────────
function sanitizeBackend(device) {
  const value = String(device || "cpu").toLowerCase();
  if (value.includes("cuda") || value.includes("nvidia")) return "cuda";
  if (value.includes("vulkan")) return "vulkan";
  if (value.includes("hip") || value.includes("rocm")) return "hip";
  if (value.includes("metal")) return "metal";
  return "cpu";
}

// Recursively collect the folders that hold shared libraries so a GPU build can
// start from anywhere on the Ventoy drive.
function runtimeLibDirs(dir, depth = 0) {
  const found = [];
  if (!dir || depth > 2) return found;
  try {
    let hasLib = false;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      if (/\.(so|dll|dylib)(\.[0-9.]+)?$/i.test(entry.name)) hasLib = true;
    }
    if (hasLib) found.push(dir);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (/^(tools|model_specs|models|share|docs|cache)$/i.test(entry.name)) continue;
      found.push(...runtimeLibDirs(path.join(dir, entry.name), depth + 1));
    }
  } catch (_) {}
  return found;
}

function runtimeEnv(dir) {
  const libs = runtimeLibDirs(dir);
  const extra = [];
  if (process.platform === "win32") {
    extra.push({
      PATH: [...libs, dir, process.env.PATH || ""].filter(Boolean).join(";"),
    });
  } else {
    extra.push({
      LD_LIBRARY_PATH: [...libs, dir, process.env.LD_LIBRARY_PATH || ""].filter(Boolean).join(":"),
    });
  }
  return portableEnv(Object.assign({}, ...extra));
}

function findBinary(dir, depth = 0) {
  if (!dir || depth > 3 || !exists(dir)) return "";
  const names = process.platform === "win32"
    ? ["audiocpp_server.exe", "audiocpp_server", "audiocpp_cli.exe", "audiocpp_cli"]
    : ["audiocpp_server", "audiocpp_cli"];
  const candidates = [dir, path.join(dir, "bin"), path.join(dir, "build", "bin")];
  for (const base of candidates) {
    for (const name of names) {
      const bin = path.join(base, name);
      if (exists(bin)) return bin;
    }
  }
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (/^(tools|model_specs|models|share|docs|cache)$/i.test(entry.name)) continue;
      const found = findBinary(path.join(dir, entry.name), depth + 1);
      if (found) return found;
    }
  } catch (_) {}
  return "";
}

function backendRuntime(backend) {
  const id = sanitizeBackend(backend);
  const spec = RUNTIME_BACKENDS[id] || RUNTIME_BACKENDS.cpu;
  const bin = id === "cpu" ? (exists(AUDIOCPP) ? AUDIOCPP : "") : findBinary(spec.dir);
  return {
    id,
    label: spec.label,
    bin,
    dir: bin ? path.dirname(bin) : spec.dir,
    installed: Boolean(bin),
    env: runtimeEnv(bin ? path.dirname(bin) : spec.dir),
  };
}

// ── persistent audio.cpp server ─────────────────────────────────────────────
// Spawning audiocpp_cli for every generation re-read the GGUF from disk each
// time (the "Loading model..." pause after pressing Generate). The server build
// keeps the weights resident, so the model is loaded once in start() and every
// generation is a single HTTP call.
const AUDIO_SERVER_PORT = Number(process.env.AUDIO_CPP_PORT) || 10091;
const audioServer = {
  proc: null,
  backend: "",
  port: AUDIO_SERVER_PORT,
  external: false,
  // Path of the model that is really resident now. A request for any other
  // model unloads this one first, so the audio always matches the UI.
  modelPath: "",
  lines: [],
};

// Measured generation speed per model, used to turn the resident server's
// opaque generate step into a smooth 0-100% bar (audio.cpp has no per-step
// HTTP progress for offline models).
const synthTimings = new Map();
let activeSynth = null;

// The server streams its load keys over stdout when started with
// --load-progress 1; mirror them into the generation state so the UI animates
// through the real weight-upload progress instead of jumping 0 -> 100.
function applyAudioLogProgress(text) {
  const upload = text.match(/upload_progress\s+([\d.]+)\s*$/);
  if (upload && state.loading) {
    const ratio = Math.max(0, Math.min(1, Number(upload[1]) || 0));
    const progress = Math.round(5 + ratio * 90);
    const current = state.generation?.phase === "load" ? (state.generation.progress || 0) : 0;
    state.generation = { phase: "load", progress: Math.max(current, progress), file: "" };
    return;
  }
  const phase = text.match(/runtime\.load\.phase\s+(\w+)/);
  if (phase && state.loading) {
    const done = /loaded|ready/i.test(phase[1]);
    const current = state.generation?.phase === "load" ? (state.generation.progress || 0) : 0;
    state.generation = { phase: "load", progress: done ? Math.max(current, 96) : Math.max(current, 8), file: "" };
    return;
  }
  const wall = text.match(/session\.wall_ms\s+([\d.]+)/);
  if (wall && activeSynth) {
    const ms = Number(wall[1]) || 0;
    if (ms > 0) synthTimings.set(activeSynth.model, { ms, chars: Math.max(1, activeSynth.chars) });
  }
}

function findServerBinary(dir, depth = 0) {
  if (!dir || depth > 3 || !exists(dir)) return "";
  const names = process.platform === "win32"
    ? ["audiocpp_server.exe", "audiocpp_server"]
    : ["audiocpp_server"];
  const candidates = [dir, path.join(dir, "bin"), path.join(dir, "build", "bin")];
  for (const base of candidates) {
    for (const name of names) {
      const bin = path.join(base, name);
      if (exists(bin)) return bin;
    }
  }
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (/^(tools|model_specs|models|share|docs|cache)$/i.test(entry.name)) continue;
      const found = findServerBinary(path.join(dir, entry.name), depth + 1);
      if (found) return found;
    }
  } catch (_) {}
  return "";
}

// The server only exists for CPU/Vulkan/CUDA builds; HIP/Metal selections fall
// back to the CPU build instead of spawning it with an unsupported backend id.
function audioServerBackend(device) {
  const id = sanitizeBackend(device);
  if (id === "cpu") return { id: "cpu", bin: findServerBinary(DIRS.ttsRuntime) };
  const spec = RUNTIME_BACKENDS[id];
  if (!spec) return { id: "cpu", bin: findServerBinary(DIRS.ttsRuntime) };
  const bin = findServerBinary(spec.dir);
  return bin ? { id, bin } : { id: "cpu", bin: findServerBinary(DIRS.ttsRuntime) };
}

function audioRequest(method, pathname, body, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : JSON.stringify(body);
    const req = http.request({
      host: "127.0.0.1",
      port: audioServer.port,
      path: pathname,
      method,
      agent: false,
      headers: payload
        ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
        : {},
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const buffer = Buffer.concat(chunks);
        resolve({ status: res.statusCode || 0, headers: res.headers, buffer, text: buffer.toString("utf8") });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`audio.cpp server did not answer ${pathname} within ${Math.round(timeoutMs / 1000)}s`)));
    if (payload) req.end(payload); else req.end();
  });
}

async function audioServerHealthy(timeoutMs = 1500) {
  try {
    const res = await audioRequest("GET", "/health", null, timeoutMs);
    return res.status === 200;
  } catch (_) {
    return false;
  }
}

// Check whether a model is already loaded in the resident audio.cpp server.
// Used when reusing an existing server so we do not reload the model on every
// Generate (the "loading model" pause the user saw when the model was preloaded).
async function audioServerIsModelLoaded(modelNames) {
  const ids = Array.isArray(modelNames) ? modelNames : [modelNames];
  try {
    const res = await audioRequest("GET", "/v1/models", null, 15000);
    if (res.status !== 200) return false;
    const list = (JSON.parse(res.text || "{}").data) || [];
    return Boolean(list.find((item) => ids.includes(item.id) && item.loaded));
  } catch (_) {
    return false;
  }
}

function audioError(res) {
  try {
    const parsed = JSON.parse(res.text || "{}");
    return parsed?.error?.message || parsed?.error || parsed?.message || res.text.trim().slice(0, 400);
  } catch (_) {
    return (res.text || `HTTP ${res.status}`).trim().slice(0, 400);
  }
}

function audioServerTail(count = 6) {
  return audioServer.lines.slice(-count).join(" ").slice(0, 600);
}

async function audioServerSetRoot() {
  try {
    await audioRequest("POST", "/v1/ui/models-root", { path: DIRS.ttsModels }, 15000);
  } catch (err) {
    log(`[tts] could not set audio.cpp models root: ${err.message}`);
  }
}

// audio.cpp reads its startup models and lazy_load switch from server.json.
// lazy_load: false means the configured model is loaded as soon as the server
// boots, so "Load" no longer waits for a first request to warm the weights.
// Locate the standalone Vocos vocoder that F5-TTS needs. The package installs
// to <tts-models>/vocos-mel-24khz/; early downloads also left flat copies next
// to the checkpoints, so check both before giving up.
function findVocosFile() {
  const candidates = [
    path.join(DIRS.ttsModels, "vocos-mel-24khz", "vocos-mel-24khz-orig.gguf"),
    path.join(DIRS.ttsModels, "vocos-mel-24khz-orig", "vocos-mel-24khz-orig.gguf"),
    path.join(DIRS.ttsModels, "vocos-mel-24khz-orig.gguf"),
    path.join(DIRS.ttsModels, "vocos.safetensors"),
  ];
  for (const file of candidates) {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) return file;
    } catch (_) {}
  }
  return "";
}

function writeAudioServerConfig(device, model) {
  const config = {
    host: "127.0.0.1",
    port: audioServer.port,
    backend: device,
    lazy_load: false,
    max_loaded_models: 2,
    ui: true,
    ui_management: true,
    models: [],
  };
  if (model && model.path) {
    const modelPath = model.path;
    const entry = fs.statSync(modelPath).isDirectory()
      ? catalogModels().find((m) => m.package && (m.package.targetDir === path.basename(modelPath) || m.id === path.basename(modelPath) || m.filename === path.basename(modelPath)))
      : null;
    const modelEntry = {
      id: path.basename(modelPath),
      family: model.family && model.family !== "auto" ? model.family : guessFamily(path.basename(modelPath)),
      task: "tts",
      mode: "offline",
    };
    // audio.cpp's config loader requires `path` on every model entry. A
    // packed package directory (2+ GGUF files) is rejected as a path, so the
    // entry points at its primary file and carries the package_id.
    const dirGgufs = fs.statSync(modelPath).isDirectory()
      ? fs.readdirSync(modelPath).filter((f) => f.toLowerCase().endsWith(".gguf"))
      : [];
    if (fs.statSync(modelPath).isDirectory()) {
      const primary = dirGgufs.find((f) => /backbone/i.test(f)) || dirGgufs[0];
      modelEntry.path = primary ? path.join(modelPath, primary) : modelPath;
    } else {
      modelEntry.path = modelPath;
    }
    // A folder with one GGUF is a normal single-file model; only real multi-file
    // packs (ZONOS2/ZONOS3) carry a package_id, and audio.cpp rejects a request
    // that sends both path and package_id.
    if (entry?.package?.packageId && dirGgufs.length > 1) {
      modelEntry.package_id = entry.package.packageId;
    }
    // F5-TTS needs a Vocos vocoder. Detect the family from the resolved value
    // or the filename so an explicit "f5_tts" pick from Model Manager is not
    // the only path that gets the session option.
    const entryFamily = modelEntry.family || "";
    const isF5 = entryFamily === "f5_tts" || /f5[-_]?tts|habibi/i.test(path.basename(modelPath));
    if (isF5) {
      const vocosFile = findVocosFile();
      if (vocosFile) {
        modelEntry.family = "f5_tts";
        modelEntry.session_options = {
          "f5_tts.vocos_path": vocosFile,
          // CPU builds clamp the graph pool; 960 frames covers short clips
          // without exhausting the RAM graph ("RAM graph capacity exceeded").
          "f5_tts.frame_budget": Number(process.env.UAIS_F5_FRAME_BUDGET) || 960,
        };
        log(`[tts] F5-TTS vocos vocoder: ${vocosFile}`);
      } else {
        log("[tts] F5-TTS vocos vocoder is missing. Install the vocos_mel_24khz package in Model Manager.");
      }
    }
    config.models.push(modelEntry);
  }
  const file = path.join(DIRS.ttsRuntime, "server.json");
  try {
    fs.writeFileSync(file, JSON.stringify(config, null, 2));
  } catch (err) {
    log(`[tts] could not write ${file}: ${err.message}`);
    return "";
  }
  return file;
}

async function audioServerWaitModel(name, timeoutMs = 600000) {
  const ids = Array.isArray(name) ? name : [name];
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await audioRequest("GET", "/v1/models", null, 15000);
      if (res.status === 200) {
        const list = (JSON.parse(res.text || "{}").data) || [];
        const entry = list.find((item) => ids.includes(item.id) && item.loaded);
        if (entry) return entry;
      }
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`audio.cpp did not finish loading ${ids[0]}. ${audioServerTail()}`);
}

async function startAudioServer(device = "cpu", model = null) {
  const target = audioServerBackend(device);
  if (!target.bin) {
    return {
      ok: false,
      error: "audio.cpp server binary is missing (app/tts-runtime/audiocpp_server). Reinstall the audio.cpp runtime.",
    };
  }
  if (await audioServerHealthy()) {
    // One speaking model stays resident. If the requested model differs from
    // the loaded one, unload it first: otherwise the old voice answers while
    // the UI shows the new model ("the output does not match the UI").
    const wantedPath = model && model.path ? path.resolve(model.path) : "";
    const loadedPath = audioServer.modelPath ? path.resolve(audioServer.modelPath) : "";
    if (wantedPath && loadedPath && wantedPath !== loadedPath) {
      log(`[tts] switching model: unloading ${path.basename(loadedPath)}`);
      await stopAudioServer(true);
    } else if (audioServer.proc || audioServer.external) {
      // The server is already running — check whether the requested model is
      // already loaded so we do not reload it on every Generate (the "loading
      // model" pause after pressing Generate when the model was already loaded).
      const modelIds = model && model.path ? audioModelIds(model.path) : [];
      const alreadyLoaded = modelIds.length ? await audioServerIsModelLoaded(modelIds) : false;
      return {
        ok: true,
        running: true,
        port: audioServer.port,
        backend: audioServer.backend || target.id,
        reused: true,
        preloaded: alreadyLoaded ? modelIds : "",
      };
    } else if (!wantedPath || !loadedPath) {
      // Something already listens on the port (an older server, or one the user
      // started by hand): reuse it instead of fighting over the port.
      audioServer.external = true;
      audioServer.backend = target.id;
      log(`[tts] reusing audio.cpp server already listening on ${audioServer.port}`);
      await audioServerSetRoot();
      const modelIds = model && model.path ? audioModelIds(model.path) : [];
      const alreadyLoaded = modelIds.length ? await audioServerIsModelLoaded(modelIds) : false;
      return {
        ok: true,
        running: true,
        port: audioServer.port,
        backend: target.id,
        reused: true,
        preloaded: alreadyLoaded ? modelIds : "",
      };
    }
  }

  await stopAudioServer(true);
  audioServer.lines = [];
  audioServer.external = false;
  audioServer.modelPath = "";
  const dir = path.dirname(target.bin);
  const configFile = writeAudioServerConfig(target.id, model);
  const args = [
    "--ui",
    "--host", "127.0.0.1",
    "--port", String(audioServer.port),
    "--backend", target.id,
    "--ui-management",
    "--max-loaded-models", "1",
    "--log",
    "--load-progress", "1",
  ];
  if (configFile) args.unshift("--config", configFile);
  log(`[tts] starting audio.cpp server: ${target.bin} ${args.join(" ")}`);
  const proc = spawn(target.bin, args, { cwd: dir, env: runtimeEnv(dir), stdio: ["ignore", "pipe", "pipe"] });
  audioServer.proc = proc;
  audioServer.backend = target.id;

  const attach = (stream) => {
    if (!stream) return;
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) {
        const text = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
        if (!text) continue;
        audioServer.lines.push(text);
        if (audioServer.lines.length > 200) audioServer.lines.shift();
        log(`[audio.cpp] ${text.slice(0, 300)}`);
        applyAudioLogProgress(text);
      }
    });
  };
  attach(proc.stdout);
  attach(proc.stderr);
  proc.on("error", (err) => {
    log(`[tts] audio.cpp server failed to start: ${err.message}`);
    if (audioServer.proc === proc) audioServer.proc = null;
  });
  proc.on("exit", (code) => {
    if (audioServer.proc === proc) {
      audioServer.proc = null;
      if (code !== 0 && code !== null) log(`[tts] audio.cpp server exited (code ${code}): ${audioServerTail()}`);
    }
  });

  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      audioServer.proc = null;
      return { ok: false, error: `audio.cpp server exited (code ${proc.exitCode}). ${audioServerTail() || "No output."}` };
    }
    if (await audioServerHealthy()) {
      await audioServerSetRoot();
      return {
        ok: true,
        running: true,
        port: audioServer.port,
        backend: target.id,
        preloaded: model && model.path ? audioModelIds(model.path) : "",
      };
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  try { proc.kill("SIGTERM"); } catch (_) {}
  audioServer.proc = null;
  return { ok: false, error: `audio.cpp server did not become ready on port ${audioServer.port}. ${audioServerTail()}` };
}

async function stopAudioServer(quiet = false) {
  const proc = audioServer.proc;
  audioServer.proc = null;
  audioServer.external = false;
  audioServer.backend = "";
  audioServer.modelPath = "";
  if (proc) {
    try { proc.kill("SIGTERM"); } catch (_) {}
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    if (proc.exitCode === null) { try { proc.kill("SIGKILL"); } catch (_) {} }
    // Give the OS a moment to release the port before a restart binds it.
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!quiet) log("[tts] audio.cpp server stopped");
  return { ok: true };
}

async function audioServerStatus() {
  const target = audioServerBackend(audioServer.backend || "cpu");
  const running = await audioServerHealthy();
  return {
    running,
    port: audioServer.port,
    backend: audioServer.backend || (running ? target.id : ""),
    available: Boolean(target.bin),
    owned: Boolean(audioServer.proc),
    logs: audioServer.lines.slice(-30),
  };
}

async function audioServerLoadModel(modelPath, family) {
  audioServer.modelPath = "";
  const name = path.basename(modelPath);
  // audio.cpp's /v1/models/load needs `id` plus exactly one of `path` or
  // `package_id`; sending neither fails with "missing required json key: path"
  // and sending both fails with "send either path or package_id, not both".
  // Multi-file packages (ZONOS2/ZONOS3) are loaded by package_id, single GGUF
  // files by their absolute path.
  const body = { id: name, family };
  if (fs.statSync(modelPath).isDirectory()) {
    const ggufs = fs.readdirSync(modelPath).filter((f) => f.toLowerCase().endsWith(".gguf"));
    if (ggufs.length > 1) {
      const entry = catalogModels().find((m) => m.package && (m.package.targetDir === name || m.id === name || m.filename === name));
      const packageId = entry?.package?.packageId || name.replace(/-/g, "_");
      body.package_id = packageId;
    } else {
      // Habibi-style folder: one GGUF plus sidecars. audio.cpp does not know
      // every package id, so load the file itself by path.
      const primary = ggufs.find((f) => /backbone/i.test(f)) || ggufs[0];
      if (primary) body.path = path.join(modelPath, primary);
      else body.path = modelPath;
    }
  } else {
    body.path = modelPath;
  }
  // F5-TTS needs a Vocos vocoder. If the vocos package is downloaded, point at it.
  if (family === "f5_tts" || /f5[-_]?tts|habibi/i.test(name)) {
    body.family = "f5_tts";
    const vocosFile = findVocosFile();
    if (vocosFile) {
      body.session_options = {
        "f5_tts.vocos_path": vocosFile,
        "f5_tts.frame_budget": Number(process.env.UAIS_F5_FRAME_BUDGET) || 960,
      };
    }
  }
  const res = await audioRequest("POST", "/v1/models/load", body, 600000);
  if (res.status >= 300) throw new Error(`audio.cpp could not load ${name}: ${audioError(res)}`);
  audioServer.modelPath = modelPath;
  log(`[tts] audio.cpp server loaded ${name} (${family})`);
  return { ok: true, model: name, family };
}

function backendSupported(id) {
  const spec = RUNTIME_BACKENDS[id];
  if (!spec || id === "cpu") return true;
  const vendor = gpuVendor();
  if (!vendor) return false;
  return spec.vendors.includes(vendor);
}

function listBackends() {
  return Object.values(RUNTIME_BACKENDS).map((spec) => {
    const runtime = backendRuntime(spec.id);
    const supported = backendSupported(spec.id);
    const asset = spec.assets[process.platform === "win32" ? "win32" : "linux"] || "";
    return {
      id: spec.id,
      label: spec.label,
      installed: runtime.installed,
      supported,
      available: runtime.installed && supported,
      version: AUDIO_VERSION,
      downloadSize: spec.downloadSize,
      downloadSizeLabel: spec.downloadSize ? formatBytes(spec.downloadSize) : "bundled",
      url: asset,
      reason: supported ? "" : (spec.id === "cuda" ? "No NVIDIA GPU detected" : "No compatible GPU detected"),
      bin: runtime.bin,
    };
  });
}

// Device list consumed by the Text-to-Speech device selector.
function audioDevices() {
  const vendor = gpuVendor();
  const cpu = require("os").cpus()?.[0]?.model || "CPU";
  const devices = {
    cpu: { available: cpuRuntimeInstalled(), installed: cpuRuntimeInstalled(), description: `CPU · ${cpu}` },
  };
  for (const spec of Object.values(RUNTIME_BACKENDS)) {
    if (spec.id === "cpu") continue;
    const runtime = backendRuntime(spec.id);
    const supported = vendor ? spec.vendors.includes(vendor) : false;
    devices[spec.id] = {
      available: runtime.installed && supported,
      installed: runtime.installed,
      supported,
      description: runtime.installed
        ? `${spec.label}${supported ? "" : " (no compatible GPU)"}`
        : `${spec.label} (not installed)`,
    };
  }
  return devices;
}

// ── GPU backend installer ──────────────────────────────────────────────────
const backendState = new Map();
function backendProgress(id) {
  return backendState.get(String(id || "")) || null;
}

function downloadFile(url, target, onProgress, redirects = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { "User-Agent": "UncensoredAIStudio/1.0" } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects > 6) return reject(new Error("Too many redirects"));
        return resolve(downloadFile(new URL(res.headers.location, url).toString(), target, onProgress, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Download failed (HTTP ${res.statusCode})`));
      }
      const total = Number(res.headers["content-length"]) || 0;
      const out = fs.createWriteStream(target);
      let received = 0;
      res.on("data", (chunk) => {
        received += chunk.length;
        if (onProgress) onProgress(received, total || received);
      });
      res.pipe(out);
      out.on("finish", () => out.close(() => resolve({ sizeBytes: received })));
      out.on("error", reject);
    }).on("error", reject);
  });
}

function extractArchive(archive, dest) {
  return new Promise((resolve, reject) => {
    const isZip = /\.zip$/i.test(archive);
    const command = isZip ? "powershell" : "tar";
    const args = isZip
      ? ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${dest}' -Force`]
      : ["-xzf", archive, "-C", dest];
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env: portableEnv() });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (err) => reject(new Error(`Could not extract the archive: ${err.message}`)));
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Extraction failed (code ${code}): ${stderr.trim().slice(-300)}`));
    });
  });
}

function installBackend(backend) {
  const id = sanitizeBackend(backend);
  const spec = RUNTIME_BACKENDS[id];
  if (!spec) return { ok: false, error: `Unknown audio backend: ${backend}` };
  const url = spec.assets[process.platform === "win32" ? "win32" : "linux"];
  if (!url) return { ok: false, error: `No ${spec.label} build is published for ${process.platform}.` };
  const current = backendState.get(id);
  if (current && (current.status === "downloading" || current.status === "extracting")) {
    return { ok: false, error: `${spec.label} is already installing.` };
  }

  const entry = {
    id,
    status: "downloading",
    progress: 0,
    downloadedBytes: 0,
    totalBytes: spec.downloadSize || 0,
    error: "",
    label: spec.label,
  };
  backendState.set(id, entry);

  (async () => {
    try {
      fs.mkdirSync(spec.dir, { recursive: true });
      const archive = path.join(DIRS.ttsCache, path.basename(new URL(url).pathname));
      log(`[tts] downloading ${spec.label} runtime from ${url}`);
      await downloadFile(url, archive, (received, total) => {
        entry.downloadedBytes = received;
        entry.totalBytes = total;
        entry.progress = total ? Math.min(99, Math.round((received / total) * 100)) : 0;
      });
      entry.status = "extracting";
      entry.progress = 99;
      log(`[tts] extracting ${path.basename(archive)} into ${spec.dir}`);
      await extractArchive(archive, spec.dir);
      try { fs.unlinkSync(archive); } catch (_) {}

      const bin = findBinary(spec.dir);
      if (!bin) throw new Error("The archive did not contain the audio.cpp server or CLI binary.");
      try { fs.chmodSync(bin, 0o755); } catch (_) {}

      const check = spawnSync(bin, ["--version"], {
        cwd: path.dirname(bin), env: runtimeEnv(path.dirname(bin)), encoding: "utf8", timeout: 20000,
      });
      const output = `${check.stdout || ""}${check.stderr || ""}`;
      if (!/audio\.cpp/i.test(output)) {
        throw new Error(output.trim().slice(-300) || "The downloaded audio.cpp binary failed to start.");
      }
      const backendsLine = (output.match(/backends:\s*(.+)/i) || [])[1] || "";
      entry.status = "complete";
      entry.progress = 100;
      entry.bin = bin;
      entry.version = (output.match(/audio\.cpp[^\n]*/) || [""])[0].trim();
      entry.enabledBackends = backendsLine.trim();
      log(`[tts] ${spec.label} runtime installed (${entry.version}; backends: ${entry.enabledBackends || "?"})`);
    } catch (err) {
      entry.status = "error";
      entry.error = err.message;
      log(`[tts] ${spec.label} install failed: ${err.message}`);
    }
  })();

  return { ok: true, started: true, backend: id, label: spec.label };
}

// Synthesize through the resident audio.cpp server. The model stays loaded
// between calls, so only the first clip after start() waits for weights.
let progressTimer = null;

// Long narration is split at sentence boundaries and synthesised in pieces:
// audio.cpp keeps each request in RAM, so one 10.000-character request is slow
// and can run out of memory. Pieces are concatenated back into one WAV.
const SYNTH_CHUNK_CHARS = 700;

function splitTextForSynthesis(text, limit = SYNTH_CHUNK_CHARS) {
  const clean = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const parts = [];
  for (const para of clean.split(/\n{2,}/)) {
    const sentences = para.match(/[^.!?\u2026\n]+[.!?\u2026]*[\s]*/g) || [para];
    let buf = "";
    for (const sentence of sentences) {
      if (sentence.length > limit) {
        if (buf.trim()) { parts.push(buf.trim()); buf = ""; }
        for (let i = 0; i < sentence.length; i += limit) {
          const piece = sentence.slice(i, i + limit).trim();
          if (piece) parts.push(piece);
        }
        continue;
      }
      if ((buf + sentence).length > limit && buf.trim()) {
        parts.push(buf.trim());
        buf = "";
      }
      buf += sentence;
    }
    if (buf.trim()) parts.push(buf.trim());
  }
  return parts.filter(Boolean);
}

function wavParts(buffer) {
  if (!buffer || buffer.length < 44) return null;
  if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") return null;
  let offset = 12;
  let fmt = null;
  let data = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = Math.min(buffer.length, start + size);
    if (id === "fmt ") fmt = buffer.subarray(start, end);
    if (id === "data") data = buffer.subarray(start, end);
    offset = start + size + (size % 2);
  }
  return fmt && data ? { fmt, data } : null;
}

function concatWavBuffers(buffers) {
  const valid = (buffers || []).filter(Boolean);
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];
  const parsed = valid.map(wavParts).filter(Boolean);
  if (parsed.length !== valid.length) return valid[0];
  let fmt = parsed[0].fmt;
  if (fmt.length % 2) fmt = Buffer.concat([fmt, Buffer.from([0])]);
  const total = parsed.reduce((sum, part) => sum + part.data.length, 0);
  const head = Buffer.alloc(12);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(4 + 8 + fmt.length + 8 + total, 4);
  head.write("WAVE", 8, "ascii");
  const fmtHeader = Buffer.alloc(8);
  fmtHeader.write("fmt ", 0, "ascii");
  fmtHeader.writeUInt32LE(fmt.length, 4);
  const dataHeader = Buffer.alloc(8);
  dataHeader.write("data", 0, "ascii");
  dataHeader.writeUInt32LE(total, 4);
  return Buffer.concat([head, fmtHeader, fmt, dataHeader, ...parsed.map((part) => part.data)]);
}

async function synthGguf(options) {
  const modelPath = resolveModelPath(options.model);
  if (!modelPath) throw new Error(`TTS model not found: ${options.model || "(none)"}`);
  assertPlayable(modelPath);
  if (!isGgufModel(modelPath)) {
    throw new Error(
      `${path.basename(modelPath)} is not a valid GGUF model (it is a stub or a partial download). ` +
      "Delete it in Model Manager and download the model again."
    );
  }
  const compat = inspectGguf(modelPath);
  if (!compat.ok) throw new Error(compat.error);

  const family = resolveFamily(modelPath, options.family);
  const started = await startAudioServer(options.backend || options.device || state.device || "cpu", {
    path: modelPath,
    family,
  });
  if (!started.ok) throw new Error(started.error);
  state.device = started.backend || state.device;

  state.loading = true;
  state.error = "";
  try {
    state.generation = { phase: "load", progress: 0, file: "" };
    if (started.preloaded) await audioServerWaitModel(started.preloaded);
    else await audioServerLoadModel(modelPath, family === "auto" ? undefined : family);
    audioServer.modelPath = modelPath;

    const fullText = String(options.text || "");
    const chunks = splitTextForSynthesis(fullText);
    const chars = Math.max(1, fullText.length);
    const modelKey = path.basename(modelPath);
    activeSynth = { model: modelKey, chars };
    const previous = synthTimings.get(modelKey);
    const perChar = previous && previous.ms ? Math.max(45, previous.ms / Math.max(1, previous.chars)) : 230;
    const expectedMs = Math.max(2500, chars * perChar + 1200) * (options.voiceRef ? 1.5 : 1);
    const generateStart = Date.now();
    let progress = 5;
    let doneChars = 0;
    state.generation = { phase: "generate", progress, file: "", chunk: 1, chunks: chunks.length };
    progressTimer = setInterval(() => {
      const elapsed = Date.now() - generateStart;
      const next = Math.min(96, Math.round(5 + 92 * (1 - Math.exp(-2.6 * (elapsed / expectedMs)))));
      if (next > progress) {
        progress = next;
        state.generation = { phase: "generate", progress, file: "", chunk: state.generation?.chunk || 1, chunks: chunks.length };
      }
    }, 250);

    // Options that are the same for every chunk; only `input` changes.
    const baseBody = { model: modelKey, response_format: "wav" };
    // One resolver for every family: preset engines get a voice id, cloning
    // engines get a reference clip (their chosen clone, or the model's bundled
    // default voice). reference_text is only sent where audio.cpp accepts it.
    const features = modelFeatures(modelKey);
    // Use the name the panel knows the model by, so the default-voice folder is
    // the same one listVoices() read from (a package's folder differs).
    resolveVoice(features, family, modelDisplayName(modelPath), {
      voice: options.voice || options.voiceRef,
      referenceText: options.referenceText,
    }, baseBody);
    if (options.seed != null && Number(options.seed) >= 0) baseBody.seed = Number(options.seed);
    if (options.numInferenceSteps) baseBody.num_inference_steps = Number(options.numInferenceSteps);
    if (options.guidanceScale) baseBody.guidance_scale = Number(options.guidanceScale);
    if (options.temperature) baseBody.temperature = Number(options.temperature);
    if (options.topP) baseBody.top_p = Number(options.topP);
    if (options.repetitionPenalty) baseBody.repetition_penalty = Number(options.repetitionPenalty);
    if (options.doSample != null) baseBody.do_sample = Boolean(options.doSample);

    const clips = [];
    for (let index = 0; index < chunks.length; index += 1) {
      state.generation = { phase: "generate", progress, file: "", chunk: index + 1, chunks: chunks.length };
      const res = await audioRequest("POST", "/v1/audio/speech", { ...baseBody, input: chunks[index] }, 1800000);
      if (res.status !== 200 || !res.buffer || res.buffer.length < 512) {
        throw new Error(`audio.cpp generation failed (part ${index + 1}/${chunks.length}): ${audioError(res) || "no audio returned"}`);
      }
      clips.push(res.buffer);
      doneChars += chunks[index].length;
      progress = Math.max(progress, Math.min(96, Math.round(96 * (doneChars / chars))));
      state.generation = { phase: "generate", progress, file: "", chunk: index + 1, chunks: chunks.length };
    }
    const audio = concatWavBuffers(clips);
    if (!audio) throw new Error("audio.cpp returned no audio.");

    const outFile = `tts-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.wav`;
    const outPath = path.join(DIRS.ttsOutputs, outFile);
    fs.writeFileSync(outPath, audio);
    const elapsedMs = Date.now() - generateStart;
    synthTimings.set(modelKey, { ms: elapsedMs, chars });
    if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
    activeSynth = null;
    state.generation = { phase: "complete", progress: 100, file: outFile };
    return {
      ok: true,
      audioFile: outFile,
      file: outPath,
      modelName: modelDisplayName(modelPath),
      durationMs: elapsedMs,
      chunks: chunks.length,
    };
  } catch (err) {
    state.error = err.message;
    throw err;
  } finally {
    if (progressTimer) { clearInterval(progressTimer); progressTimer = null; }
    activeSynth = null;
    state.loading = false;
  }
}

// ── downloads ───────────────────────────────────────────────────────────────
// Download one URL to a local file, following Hugging Face's CDN redirects.
function downloadToFile(url, dest, onBytes) {
  return new Promise((resolve) => {
    const follow = (currentUrl, redirects = 0) => {
      if (redirects > 6) return resolve({ ok: false, error: "Too many redirects" });
      https.get(currentUrl, { headers: { "User-Agent": "UncensoredAIStudio/1.0" } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          return follow(new URL(res.headers.location, currentUrl).toString(), redirects + 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return resolve({ ok: false, error: `Download failed (HTTP ${res.statusCode})` });
        }
        const out = fs.createWriteStream(dest);
        res.on("data", (chunk) => { if (onBytes) onBytes(chunk.length); });
        res.pipe(out);
        out.on("finish", () => out.close(() => resolve({ ok: true, sizeBytes: statSize(dest) })));
        out.on("error", (err) => resolve({ ok: false, error: err.message }));
      }).on("error", (err) => resolve({ ok: false, error: err.message }));
    };
    follow(url);
  });
}

function packageRelPath(pkg, repoPath) {
  let rel = String(repoPath || "");
  const prefix = String(pkg.stripPrefix || "").replace(/\/+$/, "");
  if (prefix && rel.startsWith(`${prefix}/`)) rel = rel.slice(prefix.length + 1);
  return rel;
}

// ZONOS2/ZONOS3 are several GGUF files in one folder that audio.cpp loads as
// a whole, so download every file into app/tts-models/<target_directory>.
function downloadPackage(entry) {
  const pkg = entry.package;
  const key = entry.filename || entry.id || pkg.targetDir;
  const dir = path.join(DIRS.ttsModels, pkg.targetDir);
  const totalBytes = entry.sizeBytes || 0;
  const files = pkg.files || [];
  const record = {
    filename: key, status: "downloading", downloadedBytes: 0, totalBytes,
    progress: 0, speed: 0, eta: null, error: "",
  };
  downloadState.set(key, record);

  return new Promise((resolve) => {
    (async () => {
      try {
        fs.mkdirSync(dir, { recursive: true });
        let step = 0;
        for (const repoPath of files) {
          const target = path.join(dir, packageRelPath(pkg, repoPath));
          fs.mkdirSync(path.dirname(target), { recursive: true });
          const fileUrl = `https://huggingface.co/${pkg.repo}/resolve/main/${repoPath.split("/").map(encodeURIComponent).join("/")}`;
          log(`[tts] downloading ${pkg.repo}/${repoPath}`);
          let fileBytes = 0;
          const result = await downloadToFile(fileUrl, `${target}.part`, (bytes) => {
            fileBytes += bytes;
            record.downloadedBytes += bytes;
            const share = totalBytes
              ? Math.min(0.99, record.downloadedBytes / totalBytes)
              : Math.min(0.99, (step + Math.min(0.95, fileBytes / Math.max(fileBytes + 1048576, 1))) / Math.max(1, files.length));
            record.progress = Math.max(record.progress, Math.round(share * 100));
          });
          if (!result.ok) throw new Error(result.error);
          if (!hasGgufMagic(`${target}.part`)) {
            try { fs.unlinkSync(`${target}.part`); } catch (_) {}
            throw new Error(`${path.basename(target)} is not a GGUF model (bad URL or error page).`);
          }
          fs.renameSync(`${target}.part`, target);
          step += 1;
        }
        record.status = "complete";
        record.progress = 100;
        record.sizeBytes = dirSize(dir);
        log(`[tts] package ${pkg.targetDir} is ready (${formatBytes(record.sizeBytes)})`);
        provisionVoice(dir);
        resolve({ ok: true, filename: key, packagePath: dir, sizeBytes: record.sizeBytes, model: { filename: key, packagePath: dir, installed: true } });
      } catch (err) {
        record.status = "error";
        record.error = err.message || String(err);
        resolve({ ok: false, error: record.error });
      }
    })();
  });
}

function downloadProgress(filename) {
  return downloadState.get(filename) || null;
}

function activeDownload() {
  for (const entry of downloadState.values()) {
    if (entry.status === "downloading") return entry;
  }
  return null;
}

// Every download this engine knows about, newest state first. Used by the
// shared Downloads popup, which lists image, text and voice downloads together.
function downloadList() {
  return Array.from(downloadState.values()).map((entry) => ({
    id: entry.filename,
    filename: entry.filename,
    kind: "tts",
    status: entry.status,
    progress: Number(entry.progress) || 0,
    speedBytes: Number(entry.speed) || 0,
    eta: Number(entry.eta) || 0,
    totalBytes: Number(entry.totalBytes) || 0,
    downloadedBytes: Number(entry.downloadedBytes) || 0,
    error: entry.error || "",
  }));
}

// One connection, no resume. Used for small files and when the server does not
// support range requests.
function downloadSequential(url, filename) {
  const rawUrl = String(url || "").trim();
  const rawName = String(filename || "").trim();
  // Multi-file packs (ZONOS2/ZONOS3) download every GGUF into their folder.
  const requested = catalogModels().find((m) => m.package && (m.id === rawName || m.filename === rawName || m.url === rawUrl));
  if (requested) return downloadPackage(requested);
  const name = path.basename(rawName || decodeURIComponent(rawUrl.split("/").pop() || ""));
  if (!/^https?:\/\//i.test(String(url || ""))) {
    return Promise.resolve({ ok: false, error: "A direct https:// model URL is required." });
  }
  if (!/\.gguf$/i.test(name)) {
    return Promise.resolve({ ok: false, error: "TTS GGUF downloads must end in .gguf." });
  }
  // Each model gets its own folder: app/tts-models/<model>/<model>.gguf
  const folder = path.join(DIRS.ttsModels, name.replace(/\.gguf$/i, ""));
  fs.mkdirSync(folder, { recursive: true });
  const target = path.join(folder, name);
  const part = `${target}.part`;
  const entry = {
    filename: name, status: "downloading", downloadedBytes: 0, totalBytes: 0,
    progress: 0, speed: 0, eta: null, error: "",
  };
  downloadState.set(name, entry);

  return new Promise((resolve) => {
    const follow = (currentUrl, redirects = 0) => {
      if (redirects > 5) {
        entry.status = "error";
        entry.error = "Too many redirects";
        resolve({ ok: false, error: entry.error });
        return;
      }
      https.get(currentUrl, { headers: { "User-Agent": "UncensoredAIStudio/1.0" } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          follow(new URL(res.headers.location, currentUrl).toString(), redirects + 1);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          entry.status = "error";
          entry.error = `Download failed (HTTP ${res.statusCode})`;
          resolve({ ok: false, error: entry.error });
          return;
        }
        entry.totalBytes = Number(res.headers["content-length"]) || 0;
        const out = fs.createWriteStream(part);
        let lastTick = Date.now();
        let lastBytes = 0;
        res.on("data", (chunk) => {
          entry.downloadedBytes += chunk.length;
          const now = Date.now();
          if (now - lastTick > 400) {
            const speed = (entry.downloadedBytes - lastBytes) / ((now - lastTick) / 1000);
            entry.speed = speed;
            entry.progress = entry.totalBytes ? Math.round((entry.downloadedBytes / entry.totalBytes) * 100) : 0;
            entry.eta = speed > 0 && entry.totalBytes
              ? Math.round((entry.totalBytes - entry.downloadedBytes) / speed)
              : null;
            lastTick = now;
            lastBytes = entry.downloadedBytes;
          }
        });
        res.pipe(out);
        out.on("finish", () => {
          out.close(() => {
            if (!hasGgufMagic(part)) {
              try { fs.unlinkSync(part); } catch (_) {}
              entry.status = "error";
              entry.error = "Downloaded file is not a GGUF model (bad URL or error page).";
              resolve({ ok: false, error: entry.error });
              return;
            }
            try { fs.renameSync(part, target); } catch (err) {
              entry.status = "error";
              entry.error = err.message;
              resolve({ ok: false, error: err.message });
              return;
            }
            entry.status = "complete";
            entry.progress = 100;
            entry.sizeBytes = statSize(target);
            ensureF5Vocab(folder, name);
            provisionVoice(target);
            resolve({ ok: true, filename: name, sizeBytes: entry.sizeBytes, model: { filename: name, installed: true } });
          });
        });
        out.on("error", (err) => {
          entry.status = "error";
          entry.error = err.message;
          resolve({ ok: false, error: err.message });
        });
      }).on("error", (err) => {
        entry.status = "error";
        entry.error = err.message;
        resolve({ ok: false, error: err.message });
      });
    };
    follow(String(url));
  });
}

// ── background, resumable, multi-connection downloads ───────────────────────
// Hugging Face limits one connection to roughly 100 KB/s on a slow link, so a
// 1.8 GB GGUF takes hours on one socket. Four range connections run about four
// times faster, and each part file is kept so a stopped download resumes.
const DOWNLOAD_THREADS = 4;
const PARALLEL_MIN_BYTES = 16 * 1024 * 1024;

function requestOnce(url, headers = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { "User-Agent": "UncensoredAIStudio/1.0", ...headers } }, resolve)
      .on("error", reject);
  });
}

// Follow the redirect chain and read the real file size. A one byte range
// request tells us whether the CDN honours ranges (needed for parallel parts).
async function probeRemote(url) {
  let current = String(url);
  for (let i = 0; i < 8; i++) {
    const res = await requestOnce(current, { Range: "bytes=0-0" });
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      res.resume();
      current = new URL(res.headers.location, current).toString();
      continue;
    }
    res.resume();
    const match = /\/(\d+)\s*$/.exec(String(res.headers["content-range"] || ""));
    const totalBytes = match ? Number(match[1]) : Number(res.headers["content-length"]) || 0;
    return { url: current, totalBytes, ranges: res.statusCode === 206 && totalBytes > 0 };
  }
  throw new Error("Too many redirects");
}

// Download one byte range into `file`, appending after the bytes already there.
// Drops and early closes are retried from the current file size.
function downloadRange(url, file, start, end, onBytes, retries = 6) {
  return new Promise((resolve) => {
    const attempt = (tries) => {
      let have = 0;
      try { have = fs.statSync(file).size; } catch (_) {}
      const expect = end - start + 1;
      if (have >= expect) return resolve({ ok: true });
      const from = start + have;
      const out = fs.createWriteStream(file, { flags: "a" });
      const retry = (reason) => {
        out.end(() => {
          if (tries >= retries) return resolve({ ok: false, error: `${reason} (after ${tries} retries)` });
          setTimeout(() => attempt(tries + 1), 1000 * (tries + 1));
        });
      };
      const req = https.get(url, { headers: { "User-Agent": "UncensoredAIStudio/1.0", Range: `bytes=${from}-${end}` } }, (res) => {
        if (res.statusCode !== 206 && res.statusCode !== 200) {
          res.resume();
          return retry(`Download failed (HTTP ${res.statusCode})`);
        }
        res.on("data", (chunk) => {
          onBytes(chunk.length);
          if (!out.write(chunk)) { res.pause(); out.once("drain", () => res.resume()); }
        });
        res.on("end", () => {
          out.end(() => {
            let size = 0;
            try { size = fs.statSync(file).size; } catch (_) {}
            if (size >= expect) return resolve({ ok: true });
            if (tries >= retries) return resolve({ ok: false, error: `Connection closed early (${size}/${expect} bytes)` });
            setTimeout(() => attempt(tries + 1), 1000 * (tries + 1));
          });
        });
        res.on("error", (err) => retry(err.message || "connection error"));
      });
      req.on("error", (err) => retry(err.message || "connection error"));
      req.setTimeout(120000, () => req.destroy(new Error("no data for 2 minutes")));
    };
    attempt(0);
  });
}

function concatFiles(parts, target) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(target);
    out.on("error", reject);
    out.on("finish", resolve);
    let index = 0;
    const next = () => {
      if (index >= parts.length) return out.end();
      const input = fs.createReadStream(parts[index++]);
      input.on("error", reject);
      input.on("end", next);
      input.pipe(out, { end: false });
    };
    next();
  });
}

async function downloadParallel(entry, url, folder, name) {
  const probe = await probeRemote(url);
  if (!probe.ranges || probe.totalBytes < PARALLEL_MIN_BYTES) return null;

  const target = path.join(folder, name);
  const stem = `${target}.part`;
  entry.totalBytes = probe.totalBytes;

  const ranges = [];
  for (let i = 0; i < DOWNLOAD_THREADS; i++) {
    const start = Math.floor((probe.totalBytes * i) / DOWNLOAD_THREADS);
    const end = Math.floor((probe.totalBytes * (i + 1)) / DOWNLOAD_THREADS) - 1;
    if (end < start) continue;
    const file = `${stem}.c${i}`;
    let have = 0;
    try { have = fs.statSync(file).size; } catch (_) {}
    const expect = end - start + 1;
    if (have > expect) { try { fs.truncateSync(file, expect); } catch (_) {} have = expect; }
    entry.downloadedBytes += have;
    ranges.push({ file, start: start + have, end });
  }

  const startedAt = Date.now();
  let lastTick = startedAt;
  let lastBytes = entry.downloadedBytes;
  const onBytes = (bytes) => {
    entry.downloadedBytes += bytes;
    const now = Date.now();
    if (now - lastTick < 500) return;
    const speed = ((entry.downloadedBytes - lastBytes) * 1000) / (now - lastTick);
    entry.speed = speed;
    entry.progress = entry.totalBytes ? Math.min(99, Math.round((entry.downloadedBytes / entry.totalBytes) * 100)) : 0;
    entry.eta = speed > 0 ? Math.round((entry.totalBytes - entry.downloadedBytes) / speed) : null;
    lastTick = now;
    lastBytes = entry.downloadedBytes;
  };

  log(`[tts] multi-connection download: ${name} (${formatBytes(probe.totalBytes)}, ${DOWNLOAD_THREADS} connections)`);
  const results = await Promise.all(ranges.map((range) => downloadRange(probe.url, range.file, range.start, range.end, onBytes)));
  const failed = results.find((result) => !result.ok);
  if (failed) return { ok: false, error: failed.error };

  // Never assemble or delete part files unless every part is really complete:
  // a second job for the same file used to reuse and then delete these files.
  for (const range of ranges) {
    const expect = range.end - range.start + 1;
    const have = statSize(range.file);
    if (have < expect) {
      return { ok: false, error: `Part file is short (${formatBytes(have)} of ${formatBytes(expect)}). Press download again to resume.` };
    }
  }

  const part = `${target}.assembling`;
  try { fs.unlinkSync(part); } catch (_) {}
  await concatFiles(ranges.map((range) => range.file), part);
  const size = statSize(part);
  if (entry.totalBytes && size !== entry.totalBytes) {
    try { fs.unlinkSync(part); } catch (_) {}
    return { ok: false, error: `Downloaded ${formatBytes(size)} of ${formatBytes(entry.totalBytes)}. Press download again to resume.` };
  }
  if (!hasGgufMagic(part)) {
    try { fs.unlinkSync(part); } catch (_) {}
    return { ok: false, error: "Downloaded file is not a GGUF model (bad URL or error page)." };
  }
  fs.renameSync(part, target);
  // The finished file is in place, so the part files may go now.
  for (const range of ranges) { try { fs.unlinkSync(range.file); } catch (_) {} }
  entry.status = "complete";
  entry.progress = 100;
  entry.sizeBytes = size;
  entry.speed = 0;
  entry.eta = 0;
  log(`[tts] downloaded ${name} (${formatBytes(size)})`);
  ensureF5Vocab(folder, name);
  provisionVoice(target);
  return { ok: true, filename: name, sizeBytes: size, model: { filename: name, installed: true } };
}

// Names with a download running right now. A read-only status check is not
// enough (two clicks could pass it), so this Set is the real lock.
const inflight = new Set();

function downloadModel(url, filename) {
  const rawUrl = String(url || "").trim();
  const rawName = String(filename || "").trim();
  const requested = catalogModels().find((m) => m.package && (m.id === rawName || m.filename === rawName || m.url === rawUrl));
  if (requested) return downloadPackage(requested);
  const name = path.basename(rawName || decodeURIComponent(String(rawUrl.split("?")[0]).split("/").pop() || ""));
  if (!/^https?:\/\//i.test(rawUrl)) {
    return Promise.resolve({ ok: false, error: "A direct https:// model URL is required." });
  }
  if (!/\.gguf$/i.test(name)) {
    return Promise.resolve({ ok: false, error: "TTS GGUF downloads must end in .gguf." });
  }
  if (inflight.has(name)) {
    return Promise.resolve({ ok: true, filename: name, started: true, already: true });
  }
  inflight.add(name);
  const folder = path.join(DIRS.ttsModels, name.replace(/\.gguf$/i, ""));
  fs.mkdirSync(folder, { recursive: true });
  const entry = {
    filename: name, status: "downloading", downloadedBytes: 0, totalBytes: 0,
    progress: 0, speed: 0, eta: null, error: "",
  };
  downloadState.set(name, entry);

  return (async () => {
    try {
      try {
        const result = await downloadParallel(entry, rawUrl, folder, name);
        if (result) {
          if (!result.ok) { entry.status = "error"; entry.error = result.error || "Download failed."; }
          return result;
        }
      } catch (err) {
        log(`[tts] multi-connection download failed: ${err.message || err}; using one connection`);
      }
      return await downloadSequential(rawUrl, name);
    } finally {
      inflight.delete(name);
    }
  })();
}

// Start a download in the background and answer at once, so the panel's
// progress bar starts moving instead of waiting for a 2 GB file.
function startModelDownload(url, filename) {
  const rawUrl = String(url || "").trim();
  const rawName = String(filename || "").trim();
  const found = catalogModels().find((m) => m.package && (m.id === rawName || m.filename === rawName || m.url === rawUrl));
  const key = found ? (found.filename || found.id || found.package.targetDir) : path.basename(rawName || rawUrl.split("?")[0].split("/").pop() || "");
  const current = key ? downloadState.get(key) : null;
  if (current && current.status === "downloading") {
    return { ok: true, filename: key, started: true, already: true, message: "This download is already running." };
  }
  if (!found) {
    if (!/^https?:\/\//i.test(rawUrl)) return { ok: false, error: "A direct https:// model URL is required." };
    if (!/\.gguf$/i.test(key)) return { ok: false, error: "TTS GGUF downloads must end in .gguf." };
  }
  downloadModel(rawUrl, key).catch((err) => {
    log(`[tts] download error: ${err.message || err}`);
    const record = downloadState.get(key);
    if (record) { record.status = "error"; record.error = err.message || String(err); }
  });
  return { ok: true, filename: key, started: true, message: `Downloading ${key}.` };
}

// Delete a model by its UI name, its file name or its folder name. The whole
// model folder goes away so a single-file model leaves no empty folder behind.
function deleteModel(name) {
  ensureModelFolders();
  const target = resolveModelPath(String(name || ""));
  if (!target || !exists(target)) throw new Error("TTS model not found");
  const display = modelDisplayName(target);
  const base = path.basename(target);
  if (state.model && [display, base, String(name)].includes(state.model)) stop();
  let isDir = false;
  try { isDir = fs.statSync(target).isDirectory(); } catch (_) {}
  const folder = isDir ? target : path.dirname(target);
  if (path.resolve(folder) !== path.resolve(DIRS.ttsModels)) {
    fs.rmSync(folder, { recursive: true, force: true });
  } else {
    fs.rmSync(target, { force: true });
  }
  log(`[tts] deleted model ${display}`);
  return { ok: true, deleted: display };
}

async function start(options = {}) {
  const modelName = String(options.model || "");
  const modelPath = resolveModelPath(modelName);
  const isGguf = /\.gguf$/i.test(modelName);
  state.error = "";

  if (isGguf || isGgufModel(modelPath)) {
    if (!modelPath) return { ok: false, error: `TTS model not found: ${modelName}` };
    try { assertPlayable(modelPath); } catch (err) { return { ok: false, error: err.message }; }
    if (catalogModels().find((m) => m.helper && (m.filename === path.basename(modelPath) || m.id === path.basename(modelPath)))) {
      return { ok: false, error: `${path.basename(modelPath)} is a vocoder helper, not a speaking model. Load Habibi-TTS or another TTS model instead.` };
    }
    if (!isGgufModel(modelPath)) {
      return {
        ok: false,
        error: `${path.basename(modelPath)} is not a valid GGUF model (stub or partial download). Delete it in Model Manager and download it again.`,
      };
    }
    const compat = inspectGguf(modelPath);
    if (!compat.ok) {
      state.error = compat.error;
      return { ok: false, error: compat.error };
    }
    // Remember the family this load was started with. That is the "it saves it"
    // memory for models audio.cpp cannot identify on its own.
    if (options.family && options.family !== "auto") {
      try {
        saveModelMapping({
          filename: path.basename(modelPath),
          family: options.family,
          task: options.task,
        });
      } catch (err) {
        log(`[tts] could not save family mapping: ${err.message}`);
      }
    }
    const family = resolveFamily(modelPath, options.family);
    state.engine = "audiocpp";
    // Report the id the picker used, so the TTS page sees the model as loaded
    // after Model Manager loaded it (a package's folder name differs from its
    // catalog filename).
    state.model = modelDisplayName(modelPath);
    state.family = family;
    state.loading = true;
    state.ready = false;
    state.generation = { phase: "load", progress: 0, file: "" };

    // Start the resident server and load the weights now, so the first Generate
    // is as fast as every later one (it used to load the GGUF per generation).
    // The model is also written into server.json with lazy_load: false, so the
    // server boots straight into it instead of waiting for the first request.
    const started = await startAudioServer(options.device || options.backend || "cpu", { path: modelPath, family });
    if (!started.ok) {
      state.loading = false;
      state.generation = null;
      state.error = started.error;
      return { ok: false, error: started.error };
    }
    try {
      if (started.preloaded) await audioServerWaitModel(started.preloaded);
      else await audioServerLoadModel(modelPath, family === "auto" ? undefined : family);
    } catch (err) {
      state.loading = false;
      state.generation = null;
      state.error = err.message;
      return { ok: false, error: err.message };
    }
    audioServer.modelPath = modelPath;
    state.device = started.backend || "cpu";
    state.ready = true;
    state.running = true;
    state.loading = false;
    state.generation = null;
    return { ok: true, message: `Loaded ${state.model}`, engine: state.engine, settings: settingsSnapshot() };
  }

  const started = await ensureWorker();
  if (!started.ok) return started;
  state.engine = "python";
  state.ready = true;
  state.running = true;
  state.loading = true;
  state.generation = { phase: "load", progress: 0, file: "" };
  const result = await workerCommand({
    cmd: "start",
    model: modelName || "chatterbox-turbo",
    device: sanitizeBackend(options.device),
  }, 320000);
  state.loading = false;
  if (result.ok === false) {
    state.error = result.error || "Failed to load TTS model.";
    return { ok: false, error: state.error };
  }
  state.model = result.model || modelName;
  state.device = result.device || "cpu";
  state.family = "chatterbox";
  return { ok: true, message: `Loaded ${state.model}`, engine: state.engine, settings: settingsSnapshot() };
}

function stop() {
  if (state.engine === "python" && state.proc) {
    try { state.proc.stdin.write(`${JSON.stringify({ cmd: "stop" })}\n`); } catch (_) {}
    try { state.proc.kill("SIGTERM"); } catch (_) {}
    state.proc = null;
  }
  if (state.engine === "audiocpp" || audioServer.proc || audioServer.external) {
    stopAudioServer().catch(() => {});
  }
  state.ready = false;
  state.running = false;
  state.loading = false;
  state.model = "";
  state.engine = "";
  state.generation = null;
  return { ok: true, message: "TTS stopped." };
}

function settingsSnapshot() {
  return {
    model: state.model,
    family: state.family,
    device: state.device,
    engine: state.engine,
  };
}

// Percent plus real bytes while a model loads, for the Model Manager loader.
function loadInfo() {
  const name = state.model || "";
  let totalBytes = 0;
  if (name) {
    try {
      const modelPath = resolveModelPath(name);
      if (modelPath) {
        totalBytes = fs.statSync(modelPath).isDirectory()
          ? dirSize(modelPath)
          : statSize(modelPath);
      }
    } catch (_) {}
  }
  const phase = state.generation?.phase || "";
  const progress = state.loading
    ? Math.max(0, Math.min(99, Math.round(phase === "load" ? (state.generation?.progress || 0) : (state.generation?.progress || 0))))
    : 0;
  return {
    active: Boolean(state.loading),
    progress,
    phase: state.loading ? (phase === "load" ? "Loading model weights" : (phase || "Loading model")) : "",
    model: name,
    totalBytes,
    loadedBytes: totalBytes ? Math.round((totalBytes * progress) / 100) : 0,
  };
}

function status() {
  const models = listModels();
  const current = state.model ? modelFeatures(state.model) : null;
  const engineFeatures = current
    ? {
      family: current.family,
      engine: state.engine,
      activeModel: state.model,
      task: current.task,
      voiceCloning: current.voiceCloning,
      presetVoices: current.presetVoices,
      customVoice: current.voiceCloning,
      voices: current.voices,
      languages: [],
      emotions: [],
      params: [],
      supportsReferenceText: current.supportsReferenceText,
    }
    : {
      family: state.family,
      engine: state.engine,
      voiceCloning: true,
      voices: [],
      supportsSpeed: state.engine === "python",
      supportsReferenceText: true,
    };
  return {
    ok: true,
    ready: state.ready,
    running: state.running,
    loading: state.loading,
    loadingInfo: loadInfo(),
    runtimeInstalled: runtimeInstalled(),
    error: state.error,
    model: state.model,
    engine: state.engine,
    settings: settingsSnapshot(),
    generation: state.generation,
    voices: (() => { const groups = listVoices(state.model); return [...groups.defaults, ...groups.cloned]; })(),
    voiceGroups: listVoices(state.model),
    devices: audioDevices(),
    backends: listBackends(),
    backendOptions: {
      cpu: exists(AUDIOCPP),
      vulkan: backendRuntime("vulkan").installed,
      cuda: backendRuntime("cuda").installed,
    },
    engineFeatures,
    models,
    logs: state.logs.slice(-40),
  };
}

async function speak(text, options = {}) {
  if (!String(text || "").trim()) throw new Error("Text is required.");
  const model = options.model || state.model;
  const isGguf = /\.gguf$/i.test(String(model || ""));
  if (isGguf || state.engine === "audiocpp") {
    const result = await synthGguf({ ...options, model, text });
    // synthGguf starts the resident audio server, so the engine really is ready
    // even when "Load model" was never pressed; report that to the UI.
    state.ready = true;
    state.running = true;
    state.engine = "audiocpp";
    state.model = modelDisplayName(resolveModelPath(String(model)) || String(model));
    // The WAV is already on disk and the response carries it, so the UI can
    // show the output immediately. Publish a short "complete" state for the
    // full 100% bar, then clear it instead of leaving a stale "generating".
    state.generation = { phase: "complete", progress: 100, file: result.audioFile };
    setTimeout(() => {
      if (state.generation && state.generation.phase === "complete") state.generation = null;
    }, 1200);
    return result;
  }
  const started = await ensureWorker();
  if (!started.ok) throw new Error(started.error);
  const stamp = `tts-${Date.now()}.wav`;
  const outPath = path.join(DIRS.ttsOutputs, stamp);
  const result = await workerCommand({
    cmd: "speak",
    text,
    voice: options.voice ? path.join(DIRS.ttsVoices, path.basename(String(options.voice))) : "",
    output: outPath,
    device: sanitizeBackend(options.device),
    speed: options.speed,
    language: options.language,
    exaggeration: options.exaggeration,
    cfg_weight: options.cfg_weight,
    temperature: options.temperature,
    ref_text: options.referenceText || options.ref_text,
    nfe_step: options.nfe_step,
    cfg_strength: options.cfg_strength,
    sway_sampling_coef: options.sway_sampling_coef,
    pitch_std: options.pitch_std,
    max_new_tokens: options.max_new_tokens,
  });
  state.generation = null;
  if (result.ok === false) throw new Error(result.error || "TTS generation failed.");
  return {
    ok: true,
    audioFile: path.basename(result.output || stamp),
    file: result.output || outPath,
    durationMs: result.durationMs || null,
    sampleRate: result.sampleRate || null,
  };
}

module.exports = {
  state,
  listModels,
  listVoices,
  resolveVoice,
  listOutputs,
  start,
  stop,
  status,
  speak,
  downloadModel,
  startModelDownload,
  deleteModel,
  saveVoiceTranscript,
  findVoicePath,
  provisionVoice,
  downloadProgress,
  activeDownload,
  downloadList,
  fetchRepoCatalog,
  catalogModels,
  runtimeInstalled,
  listBackends,
  installBackend,
  backendProgress,
  audioDevices,
  backendRuntime,
  guessFamily,
  listFamilies,
  modelFeatures,
  modelMapping,
  saveModelMapping,
  startAudioServer,
  stopAudioServer,
  audioServerStatus,
  audioServerLoadModel,
  GGUF_CATALOG,
};
