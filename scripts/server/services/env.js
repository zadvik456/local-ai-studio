"use strict";

// Shared paths + tiny helpers for the portable HTTP server.
// Every write must stay on the Ventoy drive (see AGENTS.md portability rule).

const fs = require("fs");
const path = require("path");
const os = require("os");

const ROOT = path.resolve(__dirname, "..", "..", ".."); // repo root (UncensoredLocalStudio)
const APP = path.join(ROOT, "app");

const DIRS = {
  dist: path.join(APP, "dist"),
  models: path.join(APP, "models"),
  loraImageModels: path.join(APP, "lora-image-models"),
  llmModels: path.join(APP, "llm-models"),
  mmprojModels: path.join(APP, "mmproj-models"),
  speechModels: path.join(APP, "speech-models"),
  ttsModels: path.join(APP, "tts-models"),
  ttsVoices: path.join(APP, "tts-voices"),
  ttsDefaultVoices: path.join(APP, "tts-voices", "tts-default-voices"),
  ttsClonedVoices: path.join(APP, "tts-voices", "tts-cloned-voices"),
  ttsOutputs: path.join(APP, "tts-outputs"),
  ttsCache: path.join(APP, "tts-cache"),
  outputs: path.join(APP, "outputs"),
  transcriptions: path.join(APP, "transcriptions"),
  videoOutputs: path.join(APP, "video-outputs"),
  videoModels: path.join(APP, "video-models"),
  config: path.join(APP, "config"),
  chatHistory: path.join(APP, "chat-history"),
  agentWorkspace: path.join(APP, "agent-workspace"),
  portable: path.join(APP, "portable"),
  tmp: path.join(APP, "portable", "tmp"),
  backend: path.join(APP, "backend"),
  llmBackend: path.join(APP, "llm-backend"),
  speechBackend: path.join(APP, "speech-backend"),
  ttsRuntime: path.join(APP, "tts-runtime"),
  tools: path.join(APP, "tools"),
  scripts: path.join(ROOT, "scripts"),
};

for (const dir of Object.values(DIRS)) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
}

// Env for every child process: nothing may touch the host OS.
function portableEnv(extra = {}) {
  // Give child processes direct access to the real host system instead of
  // confining them below the Ventoy drive. The server's own data paths
  // (models, outputs, logs, …) stay on the drive via the absolute DIRS values.
  const realHome = os.userInfo().homedir || process.env.HOME || "/root";
  const env = { ...process.env };
  // Drop launcher-confined XDG / python / torch vars so children resolve them
  // from the real host home (XDG_CACHE_HOME etc. fall back to ~/.cache, …).
  delete env.XDG_CACHE_HOME;
  delete env.XDG_CONFIG_HOME;
  delete env.XDG_DATA_HOME;
  delete env.PYTHONUSERBASE;
  delete env.TORCH_HOME;
  // Real host home + temp, not the portable ones set by linux.sh.
  env.HOME = realHome;
  env.USERPROFILE = realHome;
  env.TMPDIR = "/tmp";
  env.TMP = "/tmp";
  env.TEMP = "/tmp";
  env.PYTHONDONTWRITEBYTECODE = "1";
  // HuggingFace hub cache stays in the app tree so downloaded .gguf models
  // remain on the drive regardless of the real host HOME.
  env.HF_HOME = path.join(APP, "tts-models", "hub");
  env.HUGGINGFACE_HUB_CACHE = path.join(APP, "tts-models", "hub");
  return Object.assign(env, extra);
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** idx).toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function statSize(file) {
  try { return fs.statSync(file).size; } catch (_) { return 0; }
}

function exists(p) {
  try { return fs.existsSync(p); } catch (_) { return false; }
}

function listDir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return []; }
}

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return fallback;
  }
}

function writeJsonFile(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
    return true;
  } catch (_) {
    return false;
  }
}

// A real GGUF file starts with the magic bytes "GGUF". Downloads that land on
// an HTML/JSON error page (or a manifest written to a .gguf path) fail this.
function hasGgufMagic(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(4);
    const read = fs.readSync(fd, buf, 0, 4, 0);
    return read === 4 && buf.toString("latin1") === "GGUF";
  } catch (_) {
    return false;
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} }
  }
}

function sendJson(res, status, body, extraHeaders = {}) {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

function ok(res, body = {}) {
  sendJson(res, 200, { ok: true, ...body });
}

function fail(res, status, error) {
  sendJson(res, status, { ok: false, error: String(error || "Unknown error") });
}

function readBody(req, limitBytes = 256 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody(req) {
  const raw = await readBody(req);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString("utf8")); } catch (_) { return {}; }
}

function lanAddress() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) return net.address;
    }
  }
  return null;
}

module.exports = {
  ROOT,
  APP,
  DIRS,
  portableEnv,
  formatBytes,
  statSize,
  exists,
  listDir,
  readJsonFile,
  writeJsonFile,
  hasGgufMagic,
  sendJson,
  ok,
  fail,
  readBody,
  readJsonBody,
  lanAddress,
};
