"use strict";

// llama.cpp backend manager: model discovery, spawn/stop, health polling and
// the streaming chat proxy. The chat proxy writes every upstream delta to the
// client immediately (no buffering) so reasoning/thinking appears live.

const fs = require("fs");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");
const { EventEmitter } = require("events");

const {
  APP, DIRS, portableEnv, formatBytes, statSize, exists, listDir,
  readJsonFile, writeJsonFile, hasGgufMagic, lanAddress,
} = require("./env");
const { gpuVendor } = require("./hardware");
const { warmFile, warmBudgetForModel } = require("./warmloader");
const { estimateTokens, fitMessages, looksRepetitive } = require("./context");

const SETTINGS_FILE = path.join(DIRS.config, "llm-model-settings.json");
const LLM_PORT = Number(process.env.LLM_PORT) || 10086;
const LOAD_TIMEOUT_MS = Number(process.env.LLM_LOAD_TIMEOUT_MS) || 300000;

const state = {
  proc: null,
  ready: false,
  loading: false,
  unloading: false,
  error: "",
  port: LLM_PORT,
  settings: {},
  loadProgress: 0,
  loadPhase: "",
  backendBinary: "",
  backendDir: "",
  backendMode: "",
  logs: [],
  startedAt: 0,
  warmProgress: 0,
  warmBytes: 0,
  warmTotal: 0,
  modelName: "",
  mmprojName: "",
};

const emitter = new EventEmitter();

function log(line) {
  const text = String(line || "").replace(/\x1b\[[0-9;]*m/g, "").trimEnd();
  if (!text) return;
  state.logs.push(text);
  if (state.logs.length > 400) state.logs.shift();
}

// ── backends ────────────────────────────────────────────────────────────────
const BACKEND_ORDER = ["cuda", "rocm", "vulkan", "sycl", "cpu"];

function backendBinaryPath(backend) {
  const dir = path.join(DIRS.llmBackend, process.platform === "win32" ? "win" : "linux", backend);
  const bin = path.join(dir, process.platform === "win32" ? "llama-server.exe" : "llama-server");
  return { dir, bin, installed: exists(bin) };
}

function listBackends() {
  const backends = BACKEND_ORDER.map((id) => {
    const b = backendBinaryPath(id);
    return {
      id,
      label: id === "rocm" ? "ROCm (HIP)" : id === "sycl" ? "SYCL" : id.toUpperCase(),
      installed: b.installed,
      path: b.bin,
    };
  });
  const preferred = gpuVendor() === "nvidia" ? "cuda" : gpuVendor() === "amd" ? "rocm" : "vulkan";
  return {
    ok: true,
    backends,
    installed: backends.filter((b) => b.installed).map((b) => b.id),
    preferred,
    defaultBackend: backends.find((b) => b.installed && b.id === preferred)?.id
      || backends.find((b) => b.installed && b.id !== "cpu")?.id
      || (backends.find((b) => b.installed)?.id || ""),
  };
}

function pickBackend(preferred) {
  const wanted = String(preferred || "").toLowerCase();
  if (wanted && wanted !== "auto") {
    const explicit = backendBinaryPath(wanted);
    if (explicit.installed) return { ...explicit, id: wanted };
  }
  const vendor = gpuVendor();
  const order = vendor === "nvidia"
    ? ["cuda", "vulkan", "cpu"]
    : vendor === "amd"
      ? ["rocm", "vulkan", "cpu"]
      : vendor === "intel"
        ? ["sycl", "vulkan", "cpu"]
        : ["vulkan", "cpu"];
  for (const id of order) {
    const b = backendBinaryPath(id);
    if (b.installed) return { ...b, id };
  }
  for (const id of BACKEND_ORDER) {
    const b = backendBinaryPath(id);
    if (b.installed) return { ...b, id };
  }
  return null;
}

// ── models ──────────────────────────────────────────────────────────────────
function isProjector(name) {
  return /mmproj|projector/i.test(name);
}

function modelSettingsMap() {
  const data = readJsonFile(SETTINGS_FILE, { models: {} });
  return data && typeof data.models === "object" && data.models ? data.models : {};
}

function saveModelSettings(filename, patch) {
  const data = readJsonFile(SETTINGS_FILE, { models: {} });
  const models = (data && typeof data.models === "object" && data.models) ? data.models : {};
  models[filename] = { ...(models[filename] || {}), ...patch, updatedAt: new Date().toISOString() };
  writeJsonFile(SETTINGS_FILE, { ...data, models });
}

// Model and projector names rarely match exactly (LFM3-VL-2B-Q6_K vs
// LFM3-VL-2B.mmproj-bf16), so compare the family core without quant/format
// tokens (Q6_K, bf16, mmproj…). Without this the projector silently never loads.
function coreModelName(name) {
  return path.basename(String(name || ""), path.extname(String(name || "")))
    .toLowerCase()
    .replace(/mmproj|projector/g, " ")
    .replace(/\b(i?q\d+(_[a-z0-9]+)*|bf16|f16|f32|fp16|fp32)\b/g, " ")
    .replace(/[^a-z0-9]+/g, "");
}

// `requested` is "auto" (default), "none"/"off", or a projector filename.
function projectorFor(modelPath, requested = "auto") {
  const want = String(requested || "auto").trim();
  if (/^(none|off|false)$/i.test(want)) return "";

  const candidates = [];
  const addDir = (dir) => {
    for (const entry of listDir(dir)) {
      if (!entry.isFile() || !/\.gguf$/i.test(entry.name) || !isProjector(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (!candidates.includes(full)) candidates.push(full);
    }
  };
  addDir(path.dirname(modelPath));
  addDir(DIRS.mmprojModels);

  if (want && want !== "auto") {
    const base = path.basename(want).toLowerCase();
    return candidates.find((p) => path.basename(p).toLowerCase() === base)
      || candidates.find((p) => p.toLowerCase().includes(base))
      || "";
  }

  const core = coreModelName(modelPath);
  if (!core) return "";
  return candidates.find((p) => coreModelName(p) === core)
    || candidates.find((p) => {
      const pc = coreModelName(p);
      return pc.length >= 3 && (core.includes(pc) || pc.includes(core));
    })
    || "";
}

function listLlmModels() {
  const models = [];
  for (const entry of listDir(DIRS.llmModels)) {
    if (!entry.isFile()) continue;
    if (!/\.gguf$/i.test(entry.name)) continue;
    if (isProjector(entry.name)) continue;
    const full = path.join(DIRS.llmModels, entry.name);
    const sizeBytes = statSize(full);
    if (sizeBytes < 1024 * 1024) continue; // skip manifests/stubs
    const proj = projectorFor(full);
    models.push({
      filename: entry.name,
      name: entry.name,
      sizeBytes,
      size: formatBytes(sizeBytes),
      format: "GGUF",
      type: "main",
      isProjector: false,
      hasProjector: Boolean(proj),
      projector: proj ? path.basename(proj) : "",
    });
  }
  models.sort((a, b) => b.sizeBytes - a.sizeBytes);
  return models;
}

function listMmprojModels() {
  const out = [];
  const add = (dir) => {
    for (const entry of listDir(dir)) {
      if (!entry.isFile() || !/\.gguf$/i.test(entry.name) || !isProjector(entry.name)) continue;
      const full = path.join(dir, entry.name);
      out.push({ filename: entry.name, sizeBytes: statSize(full), size: formatBytes(statSize(full)) });
    }
  };
  add(DIRS.mmprojModels);
  add(DIRS.llmModels);
  return out;
}

function resolveModelPath(name) {
  const raw = String(name || "");
  if (!raw) return "";
  if (path.isAbsolute(raw)) return exists(raw) ? raw : "";
  const direct = path.join(DIRS.llmModels, path.basename(raw));
  return exists(direct) ? direct : "";
}

// ── process lifecycle ───────────────────────────────────────────────────────
function killProcess(child) {
  if (!child) return;
  try { child.kill("SIGTERM"); } catch (_) {}
  setTimeout(() => {
    try { if (!child.killed) child.kill("SIGKILL"); } catch (_) {}
  }, 2500).unref?.();
}

// Resolve true when the child exited, false on timeout. Used by start() so a
// new llama-server never spawns while the old one still holds port 10086
// (that used to fail the load with "Text backend exited (code 1)").
function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (!child || child.exitCode != null) { resolve(true); return; }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once("exit", () => finish(true));
    child.once("error", () => finish(true));
  });
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = require("net").connect({ host: "127.0.0.1", port });
    const finish = (value) => { try { socket.destroy(); } catch (_) {} resolve(value); };
    socket.setTimeout(400, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

// Stop the current backend and wait until its process is gone and its port is
// free again before a new one is started.
async function stopAndWait(extraMs = 8000) {
  const child = state.proc;
  stop();
  if (child && !(await waitForExit(child, 2500))) {
    try { child.kill("SIGKILL"); } catch (_) {}
    await waitForExit(child, 2000);
  }
  const deadline = Date.now() + Math.max(1000, Math.min(extraMs, 15000));
  while (Date.now() < deadline && await portOpen(LLM_PORT)) {
    await new Promise((r) => setTimeout(r, 200));
  }
  state.unloading = false;
}

function stop() {
  const child = state.proc;
  state.proc = null;
  state.ready = false;
  state.loading = false;
  state.loadProgress = 0;
  state.loadPhase = "";
  state.warmProgress = 0;
  state.warmBytes = 0;
  state.warmTotal = 0;
  state.backendMode = "";
  if (child) {
    state.unloading = true;
    try { child.kill("SIGTERM"); } catch (_) {}
    setTimeout(() => {
      try { child.kill("SIGKILL"); } catch (_) {}
      state.unloading = false;
    }, 3000).unref?.();
  }
  return { ok: true, message: "Text backend stopped." };
}

function fetchProps(port = LLM_PORT, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/props", timeout: timeoutMs }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => {
        let parsed = null;
        try { parsed = JSON.parse(body || "null"); } catch (_) {}
        resolve(parsed);
      });
    });
    req.on("timeout", () => { req.destroy(); resolve(null); });
    req.on("error", () => resolve(null));
  });
}

// DeepThink is driven per request through the model's chat template
// (`chat_template_kwargs.enable_thinking`). A template that never declares that
// variable ignores the flag entirely, so the UI must not pretend it works.
function templateSupportsThinking(template) {
  return typeof template === "string" && /\benable_thinking\b/.test(template);
}

// true/false when the backend reports its chat template, null when unknown.
async function probeThinkingSupport() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const props = await fetchProps();
    if (props && typeof props.chat_template === "string") {
      return templateSupportsThinking(props.chat_template);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return null;
}

function healthCheck(port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/health", timeout: timeoutMs }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => {
        let parsed = {};
        try { parsed = JSON.parse(body || "{}"); } catch (_) {}
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on("timeout", () => { req.destroy(); resolve({ status: 0, body: {} }); });
    req.on("error", () => resolve({ status: 0, body: {} }));
  });
}

function warmModelInBackground(modelPath) {
  try {
    const budget = warmBudgetForModel(modelPath);
    if (!budget.bytes) return;
    warmFile(modelPath, {
      bytes: budget.full ? 0 : budget.bytes,
      onProgress: (p) => {
        state.warmBytes = Number(p.current) || 0;
        state.warmTotal = Number(p.total) || 0;
        state.warmProgress = Math.min(99, Math.round((p.current / Math.max(1, p.total)) * 100));
        if (!state.ready && state.warmProgress > 0) state.loadPhase = "Reading model from disk…";
      },
    }).catch(() => {});
  } catch (_) {}
}

async function start(options = {}) {
  const modelPath = resolveModelPath(options.model);
  if (!modelPath) {
    return { ok: false, error: `Text model not found: ${options.model || "(none)"}` };
  }
  if (!hasGgufMagic(modelPath)) {
    return { ok: false, error: `${path.basename(modelPath)} is not a valid GGUF file (corrupt or incomplete download).` };
  }

  const backend = pickBackend(options.preferredBackend);
  if (!backend) {
    return { ok: false, error: "No llama.cpp backend binary found under app/llm-backend." };
  }

  await stopAndWait();

  const filename = path.basename(modelPath);
  const saved = modelSettingsMap()[filename]?.lastSettings || {};
  const settings = {
    model: filename,
    threads: Number(options.threads) || saved.threads || Math.max(2, (require("os").cpus() || []).length - 2),
    contextSize: Number(options.contextSize) || saved.contextSize || 8192,
    gpuLayers: options.gpuLayers != null ? Number(options.gpuLayers) : (saved.gpuLayers ?? -1),
    batchSize: Number(options.batchSize) || saved.batchSize || 512,
    ubatchSize: Number(options.ubatchSize) || saved.ubatchSize || 512,
    flashAttn: options.flashAttn != null ? Boolean(options.flashAttn) : saved.flashAttn !== false,
    cacheTypeK: options.cacheTypeK || saved.cacheTypeK || "f16",
    cacheTypeV: options.cacheTypeV || saved.cacheTypeV || "f16",
    mlock: Boolean(options.mlock),
    enableThinking: options.enableThinking !== false,
    cachePrompt: options.cachePrompt !== false,
    defragThold: options.defragThold,
    performanceProfile: options.performanceProfile || "balanced",
    preferredBackend: backend.id,
    backendBinary: backend.bin,
    backendMode: backend.id === "cpu" ? "CPU" : `${backend.id.toUpperCase()} GPU`,
  };

  const projector = projectorFor(modelPath, options.mmproj);
  const args = [
    "-m", modelPath,
    "--host", "127.0.0.1",
    "--port", String(LLM_PORT),
    "-t", String(settings.threads),
    "-c", String(settings.contextSize),
    "-ngl", String(settings.gpuLayers),
    "-b", String(settings.batchSize),
    "-ub", String(settings.ubatchSize),
    "--flash-attn", settings.flashAttn ? "on" : "off",
    "--cache-type-k", settings.cacheTypeK,
    "--cache-type-v", settings.cacheTypeV,
    // Use the model's real chat template (required for chat_template_kwargs,
    // i.e. DeepThink's enable_thinking, and for correct role formatting).
    "--jinja",
    "--alias", "local",
  ];
  if (projector) args.push("--mmproj", projector);
  settings.mmproj = projector ? path.basename(projector) : "";
  settings.vision = Boolean(projector);
  if (settings.mlock) args.push("--mlock");

  const env = portableEnv({
    LD_LIBRARY_PATH: `${backend.dir}${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ""}`,
  });

  log(`[llm] starting ${backend.bin} (${settings.backendMode}) model=${filename}`);
  state.settings = settings;
  state.backendBinary = backend.bin;
  state.backendDir = backend.dir;
  state.backendMode = settings.backendMode;
  state.loading = true;
  state.ready = false;
  state.error = "";
  state.loadProgress = 1;
  state.loadPhase = "Preparing model…";
  state.warmProgress = 0;
  state.warmBytes = 0;
  state.warmTotal = 0;
  state.modelName = filename;
  state.mmprojName = settings.mmproj;
  state.startedAt = Date.now();

  warmModelInBackground(modelPath);

  let child;
  try {
    child = spawn(backend.bin, args, {
      cwd: backend.dir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    state.loading = false;
    state.error = `Failed to start text backend: ${err.message}`;
    return { ok: false, error: state.error };
  }

  state.proc = child;

  // Keep this run's own output so a failure can report the real reason
  // instead of sending the user to a log file they cannot see.
  const runLog = [];
  const onLine = (line) => {
    log(line);
    if (!/^\s*$/.test(line)) {
      runLog.push(String(line).replace(/\x1b\[[0-9;]*m/g, "").trim());
      if (runLog.length > 40) runLog.shift();
    }
    if (/mmproj|clip model|multimodal projector/i.test(line)) {
      state.loadPhase = "Loading vision projector…";
    } else if (/load_tensors|load_model|llama_model_loader|loading model/i.test(line)) {
      state.loadPhase = "Loading weights into memory…";
    }
    if (/load_tensors|load_model|llama_model_loader/i.test(line)) {
      state.loadProgress = Math.max(state.loadProgress, 25);
    }
    const pct = line.match(/(\d+)%\s*$/);
    if (pct && /load/i.test(line)) {
      state.loadProgress = Math.max(state.loadProgress, Math.min(90, Number(pct[1])));
    }
    if (/server is listening|listening on|all slots are idle/i.test(line)) {
      state.loadProgress = Math.max(state.loadProgress, 95);
      state.loadPhase = "Starting server…";
    }
    // Never let CPU fallback output overwrite a GPU backend label.
    if (/(using CPU|CPU backend)/i.test(line) && !/GPU|CUDA|Vulkan|ROCm|HIP|SYCL|Metal/i.test(state.backendMode)) {
      state.backendMode = "CPU";
    }
  };
  const attach = (stream) => {
    if (!stream) return;
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) onLine(line);
    });
  };
  attach(child.stdout);
  attach(child.stderr);

  child.on("error", (err) => {
    // Never throw here: an uncaught error would tear down the whole app.
    state.error = `Text backend error: ${err.message}`;
    state.loading = false;
    state.ready = false;
    log(`[llm] error ${err.message}`);
  });

  child.on("exit", (code, signal) => {
    log(`[llm] exited code=${code} signal=${signal}`);
    if (state.proc === child) {
      state.proc = null;
      state.ready = false;
      state.loading = false;
      if (code !== 0 && !state.unloading && !state.error) {
        const tail = runLog.slice(-6).join(" | ").slice(-600);
        state.error = `Text backend exited (code ${code}${signal ? `, ${signal}` : ""}).`
          + (tail ? ` Last output: ${tail}` : " Check the server logs.");
      }
    }
  });

  const deadline = Date.now() + LOAD_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!state.proc) break;
    const health = await healthCheck(LLM_PORT);
    if (health.status === 200 && health.body && (health.body.status === "ok" || health.body.status === "ready")) {
      state.ready = true;
      state.loading = false;
      state.loadProgress = 100;
      state.loadPhase = "Ready";
      state.error = "";
      // The template decides whether the per-request enable_thinking flag does
      // anything; record it so the UI can disable DeepThink honestly.
      const supportsThinking = await probeThinkingSupport();
      // Treat null (inconclusive) as "unknown" rather than "no": keep the
      // value as-is so the UI can still toggle DeepThink and the engine
      // attempts enable_thinking, which models that support it will honor.
      settings.supportsThinking = supportsThinking;
      state.settings = { ...state.settings, supportsThinking };
      log(`[llm] chat template thinking mode: ${supportsThinking === null ? "unknown" : supportsThinking ? "supported" : "not supported"}`);
      saveModelSettings(filename, {
        preferredBackend: backend.id,
        lastBackendMode: settings.backendMode,
        lastBackendBinary: path.basename(backend.bin),
        lastSettings: {
          threads: settings.threads,
          contextSize: settings.contextSize,
          gpuLayers: settings.gpuLayers,
          cacheTypeK: settings.cacheTypeK,
          cacheTypeV: settings.cacheTypeV,
          batchSize: settings.batchSize,
          ubatchSize: settings.ubatchSize,
          flashAttn: settings.flashAttn,
        },
      });
      log("[llm] ready");
      emitter.emit("ready");
      return { ok: true, message: `Loaded ${filename}`, settings, port: LLM_PORT, backendMode: settings.backendMode };
    }
    if (!state.ready) state.loadProgress = Math.min(94, state.loadProgress + 1);
    await new Promise((r) => setTimeout(r, 700));
  }

  state.loading = false;
  if (!state.ready) {
    state.error = state.error || "Text backend did not become ready in time (model may be too large for available RAM).";
    stop();
    return { ok: false, error: state.error };
  }
  return { ok: true, port: LLM_PORT };
}

// Structured progress for the UI: a percentage plus the real byte count the
// page-cache warmer has read, the current phase and the projector in use.
function loadProgressPayload() {
  const warmPct = state.warmTotal > 0
    ? Math.round((state.warmBytes / state.warmTotal) * 100)
    : 0;
  const progress = state.ready
    ? 100
    : Math.min(99, Math.max(0, state.loadProgress, warmPct));
  return {
    progress,
    phase: state.ready ? "Ready" : (state.loadPhase || (state.loading ? "Loading model…" : "")),
    current: state.warmBytes || 0,
    total: state.warmTotal || 0,
    currentLabel: state.warmBytes > 0 ? formatBytes(state.warmBytes) : "",
    totalLabel: state.warmTotal > 0 ? formatBytes(state.warmTotal) : "",
    model: state.settings?.model || state.modelName || "",
    mmproj: state.settings?.mmproj || state.mmprojName || "",
    vision: state.settings?.vision === true,
    backendMode: state.backendMode,
    backendBinary: state.backendBinary ? path.basename(state.backendBinary) : "",
    speed: "",
  };
}

function status() {
  const running = Boolean(state.proc) && !state.proc.killed;
  return {
    ok: true,
    ready: state.ready,
    running,
    loading: state.loading,
    unloading: state.unloading,
    port: LLM_PORT,
    backendInstalled: Boolean(state.backendBinary || pickBackend()),
    backendBinary: state.backendBinary ? path.basename(state.backendBinary) : "",
    backendMode: state.backendMode,
    loadProgress: loadProgressPayload(),
    warmProgress: state.warmProgress,
    error: state.error,
    settings: state.settings,
    logs: state.logs.slice(-60),
    models: listLlmModels(),
    downloadedBackends: listBackends().installed,
  };
}

// ── chat proxy ──────────────────────────────────────────────────────────────
function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      return m.content.map((c) => (c?.text || "")).join(" ").trim();
    }
  }
  return "";
}

function sseWrite(res, obj, eventName) {
  if (res.writableEnded) return;
  if (eventName) res.write(`event: ${eventName}\n`);
  res.write(`data: ${typeof obj === "string" ? obj : JSON.stringify(obj)}\n\n`);
}

function makeDeltaEvent(content, reasoning) {
  const delta = {};
  if (content) delta.content = content;
  if (reasoning) delta.reasoning_content = reasoning;
  return { object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: null }] };
}

// Splits a complete answer into SSE chunks so a non-streaming backend response
// still renders progressively in the UI.
async function emitAsStream(res, text, reasoning, meta = {}) {
  if (meta.webSources?.length) sseWrite(res, { sources: meta.webSources }, "web_sources");
  const steps = String(reasoning || "").match(/[\s\S]{1,160}/g) || [];
  for (const part of steps) {
    sseWrite(res, makeDeltaEvent("", part));
    await new Promise((r) => setImmediate(r));
  }
  const chunks = String(text || "").match(/[\s\S]{1,120}/g) || [];
  for (const part of chunks) {
    sseWrite(res, makeDeltaEvent(part, ""));
    await new Promise((r) => setTimeout(r, 8));
  }
  if (meta.usage) sseWrite(res, { usage: meta.usage, timings: meta.timings });
  sseWrite(res, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
  res.write("data: [DONE]\n\n");
  res.end();
}

// ── image understanding without an mmproj projector ────────────────────────
// llama.cpp can only look at pixels through a projector. When the loaded model
// has none, turning the picture into text (real OCR + pixel statistics) keeps
// attached images useful instead of failing the whole request.
function imagePixelStats(file) {
  try {
    const buf = fs.readFileSync(file);
    let width = 0;
    let height = 0;
    // PNG: IHDR is always at byte 16.
    if (buf.slice(0, 8).toString("latin1") === "\u0089PNG\r\n\u001a\n") {
      width = buf.readUInt32BE(16);
      height = buf.readUInt32BE(20);
    } else if (buf[0] === 0xFF && buf[1] === 0xD8) {
      // JPEG: walk the segment markers to the SOFn frame header.
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xFF) { i += 1; continue; }
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xC0 && marker <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(marker)) {
          height = buf.readUInt16BE(i + 5);
          width = buf.readUInt16BE(i + 7);
          break;
        }
        i += 2 + len;
      }
    }
    return { width, height, bytes: buf.length };
  } catch (_) {
    return { width: 0, height: 0, bytes: 0 };
  }
}

function runOcr(file) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn("tesseract", [file, "stdout", "--psm", "3"], {
        env: portableEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
      });
    } catch (_) {
      resolve("");
      return;
    }
    let out = "";
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(out.replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim());
    };
    child.stdout.on("data", (c) => { if (out.length < 20000) out += c.toString(); });
    child.on("error", finish);
    child.on("exit", finish);
    setTimeout(() => { try { child.kill("SIGKILL"); } catch (_) {} finish(); }, 25000);
  });
}

// Rewrites image parts into text parts. Returns how many images were converted.
async function imagesToText(messages) {
  let converted = 0;
  const tmpDir = DIRS.tmp;
  try { fs.mkdirSync(tmpDir, { recursive: true }); } catch (_) {}
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) continue;
    const parts = [];
    for (const part of msg.content) {
      if (part?.type !== "image_url") { parts.push(part); continue; }
      const url = String(part.image_url?.url || "");
      const match = url.match(/^data:image\/([a-z0-9+.-]+);base64,(.*)$/i);
      if (!match) { parts.push(part); continue; }
      const ext = match[1].replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "");
      const name = part.image_url?.name || part.name || "image";
      const file = path.join(tmpDir, `attach-${Date.now()}-${Math.floor(Math.random() * 1e6)}.${ext || "png"}`);
      try {
        fs.writeFileSync(file, Buffer.from(match[2], "base64"));
        const stats = imagePixelStats(file);
        const text = await runOcr(file);
        const lines = [
          `[Attached image: ${name}${stats.width ? `, ${stats.width}x${stats.height}px` : ""}` +
            `${stats.bytes ? `, ${Math.round(stats.bytes / 1024)} KB` : ""}]`,
        ];
        if (text) {
          lines.push("Text read from the image (OCR):", text.slice(0, 4000));
        } else {
          lines.push(
            "No readable text was found in this image. The loaded model has no vision projector (mmproj), " +
            "so it cannot see the picture itself - answer from the file name and ask the user for details if needed.",
          );
        }
        parts.push({ type: "text", text: lines.join("\n") });
        converted += 1;
      } catch (err) {
        parts.push({ type: "text", text: `[Attached image ${name} could not be read: ${err.message}]` });
        converted += 1;
      } finally {
        try { fs.unlinkSync(file); } catch (_) {}
      }
    }
    msg.content = parts;
  }
  return converted;
}

async function webSearchContext(text, timeFilter) {
  try {
    const { comprehensiveWebSearch } = require("../../search/core");
    const result = await comprehensiveWebSearch(text, { timeFilter: timeFilter || "any" });
    const sources = Array.isArray(result?.sources) ? result.sources : [];
    if (!sources.length) return { sources: [], block: "" };
    const block = [
      "Web search results (use these as your primary source for current facts):",
      ...sources.slice(0, 8).map((s, i) => `[${i + 1}] ${s.title || s.url}\n${String(s.snippet || s.content || "").slice(0, 800)}\n${s.url || ""}`),
    ].join("\n\n");
    return { sources, block };
  } catch (_) {
    return { sources: [], block: "" };
  }
}

async function chatStream(req, res, body) {
  const messages = Array.isArray(body.messages) ? body.messages.map((m) => ({ role: m.role, content: m.content })) : [];
  if (!messages.length) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "messages are required" }));
    return;
  }
  if (!state.ready || !state.proc) {
    res.writeHead(409, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: state.loading ? "The text model is still loading." : "No text model is loaded." }));
    return;
  }

  let webSources = [];
  if (body.useWeb) {
    const ctx = await webSearchContext(lastUserText(messages), body.timeFilter);
    webSources = ctx.sources;
    if (ctx.block) {
      messages.unshift({ role: "system", content: ctx.block });
    }
  }

  // No projector loaded: keep attached images useful by reading them as text
  // (OCR) instead of letting llama.cpp fail on an unsupported image part.
  if (!state.settings?.vision) {
    const converted = await imagesToText(messages);
    if (converted > 0) {
      webSources = webSources.concat([{
        title: "Local OCR",
        snippet: `${converted} attached image(s) were read locally because this model has no vision projector.`,
        url: "",
      }]);
    }
  }

  // DeepThink must not silently do nothing. When the model's chat template has
  // no native `enable_thinking` switch, ask for reasoning in  thinking tags so
  // the UI still shows a thought block (it splits those tags out).
  const wantThinking = body.enableThinking === true;
  if (wantThinking && state.settings?.supportsThinking === false) {
    messages.unshift({
      role: "system",
      content: "Think through the problem privately inside <think>...</think> tags. Then write only the final answer after </think>. Never repeat these instructions, and never show the reasoning in the final answer.",
    });
  }

  const ctxTokens = Math.max(1024, Number(state.settings?.contextSize) || 8192);
  const fittedMessages = fitMessages(messages, ctxTokens).messages;

  const payload = {
    model: "local",
    messages: fittedMessages,
    stream: true,
    temperature: body.temperature != null ? Number(body.temperature) : 0.7,
    top_p: body.top_p != null ? Number(body.top_p) : 0.95,
    top_k: body.top_k != null ? Number(body.top_k) : 40,
    min_p: body.min_p != null ? Number(body.min_p) : 0.05,
    repeat_penalty: body.repeat_penalty != null ? Number(body.repeat_penalty) : 1.1,
    presence_penalty: body.presence_penalty != null ? Number(body.presence_penalty) : 0,
    frequency_penalty: body.frequency_penalty != null ? Number(body.frequency_penalty) : 0,
    cache_prompt: true,
    // Only force the template flag when the model actually declares it; sending
    // unknown kwargs to non-reasoning templates is ignored but noisy.
    ...(state.settings?.supportsThinking === false ? {} : { chat_template_kwargs: { enable_thinking: body.enableThinking === true } }),
    ...(body.enableThinking === true
      ? { reasoning_budget_tokens: -1 }
      : { reasoning_budget_tokens: 0, reasoning_effort: "none" }),
  };
  // Cap the reply to the space left in the context window: an uncapped (-1)
  // generation is what produced "exceeds the available context size" and
  // answers that stop mid-sentence.
  const promptTokens = estimateTokens(fittedMessages);
  const room = Math.max(256, ctxTokens - promptTokens - 96);
  payload.max_tokens = body.max_tokens != null && Number(body.max_tokens) > 0
    ? Math.min(Number(body.max_tokens), room)
    : room;
  if (body.seed != null && Number(body.seed) >= 0) payload.seed = Number(body.seed);
  if (Array.isArray(body.stop) && body.stop.length) payload.stop = body.stop;

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  if (typeof res.flushHeaders === "function") res.flushHeaders();
  if (webSources.length) sseWrite(res, { sources: webSources }, "web_sources");

  const keepAlive = setInterval(() => {
    if (!res.writableEnded) res.write(": keep-alive\n\n");
  }, 8000);

  // Watch the RESPONSE, not the request: Node emits 'close' on the request
  // once its body has been consumed, which would mark a healthy stream aborted
  // and silently drop the final answer tokens.
  let aborted = false;
  res.on("close", () => {
    clearInterval(keepAlive);
    if (!res.writableEnded) aborted = true;
  });

  try {
    const upstream = await new Promise((resolve, reject) => {
      const request = http.request({
        host: "127.0.0.1",
        port: LLM_PORT,
        path: "/v1/chat/completions",
        method: "POST",
        // Never reuse pooled sockets: llama-server closes the stream socket
        // after each answer and a reused one fails with a hang-up.
        agent: false,
        headers: { "Content-Type": "application/json", Accept: "text/event-stream", Connection: "close" },
        timeout: 0,
      }, resolve);
      request.on("error", reject);
      request.end(JSON.stringify(payload));
    });

    if (upstream.statusCode !== 200) {
      let errBody = "";
      upstream.on("data", (c) => { errBody += c; });
      await new Promise((r) => upstream.on("end", r));
      let message = `Text backend error (HTTP ${upstream.statusCode})`;
      try {
        const parsed = JSON.parse(errBody);
        message = parsed?.error?.message || parsed?.error || message;
      } catch (_) {}
      if (/exceeds the available context size/i.test(String(message))) {
        // Older than this build: tell the user what to change, in plain words.
        const ctx = Math.max(1024, Number(state.settings?.contextSize) || 8192);
        message = `This conversation is longer than the model's context window (${ctx} tokens). ` +
          "Start a new chat, or raise the context size for this model in Settings and reload it.";
      }
      sseWrite(res, { choices: [{ index: 0, delta: { content: `Error: ${message}` }, finish_reason: "stop" }] });
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    const contentType = String(upstream.headers["content-type"] || "");
    if (!contentType.includes("text/event-stream")) {
      // Backend replied with a single JSON document: convert to a live stream.
      let raw = "";
      upstream.setEncoding("utf8");
      upstream.on("data", (c) => { raw += c; });
      await new Promise((r) => upstream.on("end", r));
      let parsed = {};
      try { parsed = JSON.parse(raw || "{}"); } catch (_) {}
      const choice = parsed?.choices?.[0] || {};
      const content = choice?.message?.content || choice?.text || parsed?.content || "";
      const reasoning = choice?.message?.reasoning_content || choice?.message?.reasoning || "";
      await emitAsStream(res, content, reasoning, { usage: parsed.usage, timings: parsed.timings, webSources });
      return;
    }

    let buffer = "";
    let sentData = false;
    let acc = "";
    let repeatTripped = false;
    let lastCheck = 0;
    upstream.setEncoding("utf8");
    upstream.on("data", (chunk) => {
      if (aborted || res.writableEnded) return;
      buffer += chunk;
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() || "";
      for (const event of events) {
        const lines = event.split(/\r?\n/).filter((l) => l.startsWith("data:"));
        for (const line of lines) {
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          let parsed = null;
          try { parsed = JSON.parse(data); } catch (_) { parsed = null; }
          if (parsed) {
            const delta = parsed?.choices?.[0]?.delta || {};
            const piece = `${delta.content || ""}${delta.reasoning_content || delta.reasoning || ""}`;
            if (piece) acc += piece;
            // Drop empty deltas so the UI only reacts to real tokens.
            if (!delta.content && !delta.reasoning_content && !delta.reasoning && !parsed.usage && !parsed.timings) {
              if (parsed?.choices?.[0]?.finish_reason) sseWrite(res, parsed);
              continue;
            }
          }
          sentData = true;
          res.write(`data: ${data}\n\n`);
        }
      }
      if (!repeatTripped && acc.length - lastCheck > 200) {
        lastCheck = acc.length;
        if (looksRepetitive(acc)) {
          repeatTripped = true;
          sseWrite(res, { object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
          try { upstream.destroy(); } catch (_) {}
        }
      }
    });

    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (done) return; done = true; resolve(); };
      upstream.on("end", finish);
      upstream.on("close", finish);
      upstream.on("error", finish);
    });
    if (buffer.trim() && !repeatTripped) {
      for (const line of buffer.split(/\r?\n/).filter((l) => l.startsWith("data:"))) {
        const data = line.slice(5).trim();
        if (data && data !== "[DONE]") res.write(`data: ${data}\n\n`);
      }
    }

    // The thought looped. Rather than ending mid-sentence, ask the model for
    // its conclusion with the reasoning so far as context and stream that.
    if (repeatTripped && !res.writableEnded) {
      sseWrite(res, { choices: [{ index: 0, delta: { content: "\n\n_(The model repeated itself, so I stopped the loop and asked for the answer.)_\n\n" }, finish_reason: null }] });
      try {
        const asked = await chatOnce({
          messages: [
            ...fittedMessages,
            { role: "assistant", content: String(acc).slice(-3000) },
            { role: "user", content: "Stop reasoning and give the final answer now, concisely. Do not repeat your earlier reasoning." },
          ],
          temperature: 0.3,
          max_tokens: 600,
        });
        const final = asked?.choices?.[0]?.message?.content || "";
        if (final.trim()) {
          for (const part of final.match(/[\s\S]{1,120}/g) || []) {
            sseWrite(res, { choices: [{ index: 0, delta: { content: part }, finish_reason: null }] });
            await new Promise((r) => setTimeout(r, 6));
          }
        }
      } catch (_) {}
      sseWrite(res, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    if (!res.writableEnded) {
      if (!sentData) sseWrite(res, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      res.write("data: [DONE]\n\n");
      res.end();
    }
  } catch (err) {
    if (!res.writableEnded) {
      sseWrite(res, { choices: [{ index: 0, delta: { content: `Error: ${err.message}` }, finish_reason: "stop" }] });
      res.write("data: [DONE]\n\n");
      res.end();
    }
  } finally {
    clearInterval(keepAlive);
  }
}

async function chatOnce(body) {
  const inputMessages = Array.isArray(body.messages) ? body.messages : [];
  const ctx = Math.max(1024, Number(state.settings?.contextSize) || 8192);
  const messages = fitMessages(inputMessages, ctx).messages;
  const room = Math.max(256, ctx - estimateTokens(messages) - 96);
  const payload = {
    model: "local",
    messages,
    stream: false,
    temperature: body.temperature != null ? Number(body.temperature) : 0.7,
    max_tokens: body.max_tokens != null && Number(body.max_tokens) > 0
      ? Math.min(Number(body.max_tokens), room)
      : room,
  };
  const raw = await new Promise((resolve, reject) => {
    const request = http.request({
      host: "127.0.0.1",
      port: LLM_PORT,
      path: "/v1/chat/completions",
      method: "POST",
      agent: false,
      headers: { "Content-Type": "application/json", Connection: "close" },
    }, (res) => {
      let data = "";
      res.on("data", (c) => { data += c; });
      res.on("end", () => resolve({ status: res.statusCode, data }));
    });
    request.on("error", reject);
    request.end(JSON.stringify(payload));
  });
  let parsed = {};
  try { parsed = JSON.parse(raw.data || "{}"); } catch (_) {}
  if (raw.status !== 200) throw new Error(parsed?.error?.message || parsed?.error || `Chat failed (HTTP ${raw.status})`);
  return parsed;
}

// Proxy anything else under /v1 to the loaded text backend (OpenAI-compatible).
function proxyToLlm(req, res, bodyBuffer) {
  const headers = { ...req.headers, host: "127.0.0.1" };
  delete headers["content-length"];
  const request = http.request({
    host: "127.0.0.1",
    port: LLM_PORT,
    path: req.url,
    method: req.method,
    agent: false,
    headers,
  }, (upstream) => {
    res.writeHead(upstream.statusCode || 502, upstream.headers);
    upstream.pipe(res);
  });
  request.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Text backend unreachable: ${err.message}` } }));
    } else {
      res.end();
    }
  });
  if (bodyBuffer && bodyBuffer.length) request.end(bodyBuffer);
  else req.pipe(request);
}

module.exports = {
  PORT: LLM_PORT,
  start,
  stop,
  status,
  probeThinkingSupport,
  listLlmModels,
  listMmprojModels,
  listBackends,
  pickBackend,
  chatStream,
  chatOnce,
  looksRepetitive,
  imagesToText,
  fitChatMessages: fitMessages,
  proxyToLlm,
  modelSettingsMap,
  resolveModelPath,
  stopAndWait,
  emitter,
  state,
};
