"use strict";

// Routes the restored upstream serve.cjs never mounted: the whole TTS surface,
// and the TTS endpoints.
//
// Every /api/tts endpoint lives here and is served by the audio.cpp GGUF engine
// in services/tts-engine — status, models, start/stop, speak, catalog, voices,
// outputs and model download/import/delete. serve.cjs no longer answers any of
// them, so the panel can never fall back to the old Kokoro manifests.

const path = require("path");
const fs = require("fs");
const { pipeline } = require("stream");

const { DIRS, exists, sendJson, fail, formatBytes, hasGgufMagic } = require("../services/env");
const tts = require("../services/tts-engine");
const audioConvert = require("../services/audio-convert");
const { inspectGguf } = require("../services/gguf-compat");

const ROUTES = [];

// Returned by a handler that wants the request to continue to serve.cjs (used
// by /api/download-progress, which is shared with the image/LLM/speech models).
const PASS = Symbol("pass");

// A handler returns the JSON body to send (200) or throws httpError(). Returning
// PASS hands the request back to serve.cjs.
function route(method, pathname, handler) {
  ROUTES.push({ method, pathname, handler });
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function ensure(result, status = 400) {
  if (result && result.ok === false) throw httpError(status, result.error || "Request failed.");
  return result;
}

function readRaw(req, limit = 512 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(httpError(413, "Upload is too large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const raw = await readRaw(req, 32 * 1024 * 1024);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString("utf8")); } catch (_) { return {}; }
}

// ── TTS (audio.cpp GGUF engine) ─────────────────────────────────────────────
route("GET", "/api/tts/status", () => tts.status());
route("GET", "/api/tts/models", () => {
  const groups = tts.listVoices();
  return { ok: true, models: tts.listModels(), voices: [...groups.defaults, ...groups.cloned], voiceGroups: groups };
});
route("GET", "/api/tts/families", () => ({ ok: true, families: tts.listFamilies() }));
route("POST", "/api/tts/model-mapping", async (req) => ({
  ok: true,
  mapping: tts.saveModelMapping(await readJson(req)),
}));
route("POST", "/api/tts/start", async (req) => ensure(await tts.start(await readJson(req))));
route("POST", "/api/tts/stop", () => tts.stop());

// One synthesis path for the panel and any API client: both endpoints hand the
// clip to the resident audio.cpp server (it starts on demand).
async function speakGguf(req) {
  const body = await readJson(req);
  const text = String(body.text || "").trim();
  if (!text) throw httpError(400, "Text is required.");
  const model = String(body.model || tts.state.model || "");
  if (!model) throw httpError(400, "Pick a TTS model first.");
  return tts.speak(text, {
    model,
    family: body.family,
    task: body.task,
    backend: body.backend || body.device || "cpu",
    device: body.backend || body.device,
    voice: body.voice,
    voiceRef: body.voiceRef || body.voice,
    referenceText: body.referenceText || body.ref_text,
    seed: body.seed,
    numInferenceSteps: body.numInferenceSteps,
    guidanceScale: body.guidanceScale,
    temperature: body.temperature,
    topP: body.topP,
    repetitionPenalty: body.repetitionPenalty,
    doSample: body.doSample,
    threads: body.threads,
  });
}

route("POST", "/api/tts/speak", speakGguf);
route("POST", "/api/tts-gguf-synth", speakGguf);

// List and delete the WAVs this engine writes (the panel's Recent Outputs).
route("GET", "/api/tts/outputs", () => ({ ok: true, outputs: tts.listOutputs() }));

route("POST", "/api/tts/delete-output", async (req) => {
  const filename = path.basename(String((await readJson(req)).filename || ""));
  const file = path.join(DIRS.ttsOutputs, filename);
  if (!filename || !exists(file)) throw httpError(404, "Output not found.");
  fs.unlinkSync(file);
  return { ok: true };
});

route("GET", "/api/tts/catalog", async (req, res, url) => {
  try { await tts.fetchRepoCatalog(url.searchParams.get("refresh") === "1"); } catch (_) {}
  return { ok: true, models: tts.catalogModels() };
});

// Model Manager download: accepts a direct https:// .gguf URL or a catalog id /
// filename, and streams the file into app/tts-models. The download starts in the
// background and this answers at once, so the panel's progress bar works; it
// polls /api/download-progress meanwhile.
route("POST", "/api/tts/download-model", async (req) => {
  const body = await readJson(req);
  const raw = String(body.model || body.modelId || body.model_id || body.url || body.filename || "").trim();
  if (!raw) throw httpError(400, "model or url is required");

  let url = /^https?:\/\//i.test(raw) ? raw : "";
  let filename = body.filename ? path.basename(String(body.filename)) : "";
  if (!url) {
    const findEntry = () => tts.catalogModels().find((m) => m.id === raw || m.filename === raw || m.repoPath === raw);
    let entry = findEntry();
    if (!entry) {
      // The Hugging Face file list is cached; refresh it once before giving up,
      // so a model id from a fresh catalog page still downloads.
      try { await tts.fetchRepoCatalog(true); } catch (_) {}
      entry = findEntry();
    }
    if (!entry) throw httpError(404, `Unknown TTS model: ${raw}`);
    url = entry.url;
    filename = filename || entry.filename;
  }
  return ensure(tts.startModelDownload(url, filename));
});

// Streaming import: the panel uploads a local .gguf and gets it registered in
// the same folder the GGUF engine loads from.
route("POST", "/api/tts/import-model", async (req, res, url) => {
  const filename = path.basename(String(url.searchParams.get("filename") || "").trim());
  if (!filename || !/\.gguf$/i.test(filename)) throw httpError(400, "Only .gguf TTS models can be imported.");
  // Import into the model's own folder, like a download does.
  const folder = path.join(DIRS.ttsModels, filename.replace(/\.gguf$/i, ""));
  fs.mkdirSync(folder, { recursive: true });
  const target = path.join(folder, filename);
  const part = `${target}.part`;
  await new Promise((resolve, reject) => {
    pipeline(req, fs.createWriteStream(part), (err) => (err ? reject(err) : resolve()));
  });
  if (!hasGgufMagic(part)) {
    try { fs.unlinkSync(part); } catch (_) {}
    throw httpError(400, `${filename} is not a GGUF model.`);
  }
  // Refuse a package audio.cpp cannot load now, instead of saving a file that
  // only fails later with "quantized tensor byte size mismatch".
  const compat = inspectGguf(part);
  if (!compat.ok) {
    try { fs.unlinkSync(part); } catch (_) {}
    try { fs.rmdirSync(folder); } catch (_) {}
    throw httpError(400, `${filename} was not imported. ${compat.error}`);
  }
  fs.renameSync(part, target);
  // A hand-imported model gets its own default-voice folder, like a download.
  tts.provisionVoice(target);
  const sizeBytes = fs.statSync(target).size;
  return {
    ok: true,
    message: `Imported ${filename}`,
    model: { filename, installed: true, sizeBytes, size: formatBytes(sizeBytes) },
  };
});

route("POST", "/api/tts/delete-model", async (req) => {
  const body = await readJson(req);
  const name = String(body.filename || body.folder || body.model || "").trim();
  if (!name) throw httpError(400, "A model name is required");
  return tts.deleteModel(name);
});

// The reference transcript belongs to the voice clip. The panel saves it on
// edit and reads it back when the same voice is selected again.
route("POST", "/api/tts/voice-text", async (req) => {
  const body = await readJson(req);
  const voice = String(body.voice || body.filename || "").trim();
  if (!voice) throw httpError(400, "A voice is required");
  const file = tts.findVoicePath(voice);
  if (!file) throw httpError(404, "Voice not found");
  if (!tts.saveVoiceTranscript(file, String(body.text || ""))) {
    throw httpError(500, "Could not save the reference text");
  }
  return { ok: true, voice: path.basename(file), referenceText: String(body.text || "").trim() };
});

// The download progress bar polls this shared endpoint; answer only for a TTS
// GGUF download, otherwise let serve.cjs report image/LLM/speech progress.
route("GET", "/api/download-progress", (req, res, url) => {
  const filename = url.searchParams.get("filename") || "";
  const progress = filename ? tts.downloadProgress(filename) : null;
  return progress ? { ok: true, progress } : PASS;
});

route("GET", "/api/tts/backends", () => ({ ok: true, backends: tts.listBackends() }));

route("POST", "/api/tts/install-backend", async (req) => {
  const backend = String((await readJson(req)).backend || "").trim();
  if (!backend) throw httpError(400, "backend is required");
  tts.installBackend(backend).catch((err) => {
    console.error("  [tts] backend install failed:", err.message || err);
  });
  return { ok: true, message: `Installing the ${backend} audio backend...` };
});

route("GET", "/api/tts/backend-progress", (req, res, url) => ({
  ok: true,
  progress: tts.backendProgress(url.searchParams.get("backend") || ""),
}));

// Two groups: the model's default voices and the user's cloned clips.
route("GET", "/api/tts/voices", (req, res, url) => {
  const model = url.searchParams.get("model") || "";
  const groups = tts.listVoices(model);
  const flat = [...groups.defaults, ...groups.cloned];
  return {
    ok: true,
    model,
    family: groups.family,
    cloning: groups.cloning,
    defaults: groups.defaults,
    cloned: groups.cloned,
    voices: flat.map((voice) => ({ ...voice, label: voice.name })),
  };
});

route("POST", "/api/tts/upload-voice", async (req, res, url) => {
  let raw = await readRaw(req, 128 * 1024 * 1024);
  if (!raw.length) throw httpError(400, "No audio was uploaded.");
  const fmt = url.searchParams.get("format") || "wav";
  let filename = url.searchParams.get("origExt");
  if (!filename) {
    const ext = fmt === "bin" ? ".bin" : ".wav";
    filename = "voice-" + Date.now() + ext;
  } else {
    filename = "voice-" + Date.now() + filename;
  }
  // Voice clones are read as WAV: convert MP3/FLAC/M4A/… with FFmpeg first.
  // Speaker-embedding .bin files are stored unchanged.
  if (!/\.bin$/i.test(filename) && !audioConvert.isWaveBuffer(raw)) {
    try {
      raw = await audioConvert.toWav(raw, { filename, keepSampleRate: true, channels: 1 });
    } catch (err) {
      throw httpError(400, err.message);
    }
    filename = filename.replace(/\.[^./\\]+$/, "") + ".wav";
  }
  fs.mkdirSync(DIRS.ttsClonedVoices, { recursive: true });
  fs.writeFileSync(path.join(DIRS.ttsClonedVoices, filename), raw);
  const name = filename.replace(/\.[^.]+$/, "");
  return { ok: true, filename, name, sizeBytes: raw.length, folder: "tts-cloned-voices" };
});

route("POST", "/api/tts/delete-voice", async (req) => {
  const filename = path.basename(String((await readJson(req)).filename || "").trim());
  const cloned = path.join(DIRS.ttsClonedVoices, filename);
  if (!filename || !exists(cloned)) throw httpError(404, "Voice not found.");
  fs.unlinkSync(cloned);
  return { ok: true };
});

route("POST", "/api/tts/detect-devices", () => {
  try {
    return { ok: true, devices: tts.audioDevices() };
  } catch (err) {
    return { ok: true, devices: {}, warning: err.message || String(err) };
  }
});

// Returns false when this module does not own the request.
async function handle(req, res) {
  let url;
  try { url = new URL(String(req.url || ""), "http://127.0.0.1"); } catch (_) { return false; }
  const pathname = url.pathname;

  let params = [];
  const hit = ROUTES.find((entry) => {
    if (entry.method !== req.method) return false;
    if (typeof entry.pathname === "string") return entry.pathname === pathname;
    const match = pathname.match(entry.pathname);
    if (!match) return false;
    params = match;
    return true;
  });
  if (!hit) return false;

  try {
    const body = await hit.handler(req, res, url, params);
    if (body === PASS) return false;
    if (body !== undefined && !res.writableEnded) sendJson(res, 200, body);
  } catch (err) {
    console.error(`  [${pathname}] failed:`, err.message || err);
    if (!res.headersSent) fail(res, err.status || 500, err.message || String(err));
  }
  return true;
}

module.exports = { handle };
