"use strict";

// stable-diffusion.cpp server manager (image generation backend).

const fs = require("fs");
const path = require("path");
const net = require("net");
const http = require("http");
const { spawn } = require("child_process");

const {
  APP, DIRS, portableEnv, formatBytes, statSize, exists, listDir, hasGgufMagic, lanAddress,
} = require("./env");
const { gpuVendor } = require("./hardware");
const { warmFile, warmBudgetForModel } = require("./warmloader");

const IMAGE_PORT = Number(process.env.BACKEND_PORT) || 8080;

const state = {
  proc: null,
  ready: false,
  loading: false,
  port: IMAGE_PORT,
  error: "",
  loadProgress: 0,
  settings: {},
  logs: [],
  backendBinary: "",
  backendMode: "",
  startedAt: 0,
  activeModel: "",
};

const BACKEND_IDS = ["cuda", "rocm", "vulkan", "cpu"];

function log(line) {
  const text = String(line || "").replace(/\x1b\[[0-9;]*m/g, "").trimEnd();
  if (!text) return;
  state.logs.push(text);
  if (state.logs.length > 300) state.logs.shift();
}

function backendPaths(id) {
  const dir = path.join(DIRS.backend, process.platform === "win32" ? "win" : "linux", id);
  const ext = process.platform === "win32" ? ".exe" : "";
  const server = path.join(dir, `sd-server-${id}${ext}`);
  const cli = path.join(dir, `sd-${id}${ext}`);
  return { dir, server, cli, installed: exists(server) };
}

function listBackendOptions() {
  const vendor = gpuVendor();
  const options = BACKEND_IDS.map((id) => {
    const p = backendPaths(id);
    return { id, label: id.toUpperCase(), available: p.installed, path: p.server };
  });
  return {
    ok: true,
    options,
    cudaAvailable: options.find((o) => o.id === "cuda")?.available || false,
    vulkanAvailable: options.find((o) => o.id === "vulkan")?.available || false,
    rocmAvailable: options.find((o) => o.id === "rocm")?.available || false,
    defaultBackendType: vendor === "nvidia" && backendPaths("cuda").installed
      ? "cuda"
      : vendor === "amd" && backendPaths("rocm").installed
        ? "rocm"
        : backendPaths("vulkan").installed ? "vulkan" : "cpu",
  };
}

function pickBackend(type) {
  const wanted = String(type || "auto").toLowerCase();
  if (wanted && wanted !== "auto") {
    const p = backendPaths(wanted);
    if (p.installed) return { ...p, id: wanted };
  }
  const vendor = gpuVendor();
  const order = vendor === "nvidia"
    ? ["cuda", "vulkan", "cpu"]
    : vendor === "amd" ? ["rocm", "vulkan", "cpu"] : ["vulkan", "cpu"];
  for (const id of order) {
    const p = backendPaths(id);
    if (p.installed) return { ...p, id };
  }
  return null;
}

function listImageModels() {
  const models = [];
  const scan = (dir, backendType) => {
    for (const entry of listDir(dir)) {
      if (entry.isDirectory()) {
        if (backendType === "openvino-npu") {
          models.push({
            filename: entry.name,
            name: entry.name,
            sizeBytes: 0,
            size: "Folder",
            format: "OpenVINO",
            backendType,
          });
        }
        continue;
      }
      if (!/\.(safetensors|ckpt|gguf|bin|pth)$/i.test(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const sizeBytes = statSize(full);
      if (sizeBytes < 1024) continue;
      models.push({
        filename: entry.name,
        name: entry.name,
        sizeBytes,
        size: formatBytes(sizeBytes),
        format: entry.name.toLowerCase().endsWith(".gguf") ? "GGUF" : "SafeTensors",
        backendType: backendType || "",
      });
    }
  };
  scan(DIRS.models, "");
  models.sort((a, b) => a.filename.localeCompare(b.filename));
  return models;
}

// Companion encoders (FLUX/SD3 split weights) that live next to the model.
function scanCompanions() {
  const wanted = /vae|clip_l|clip_g|t5xxl|llm|mmproj/i;
  const found = [];
  for (const entry of listDir(DIRS.models)) {
    if (!entry.isFile()) continue;
    if (!/\.(safetensors|gguf|ckpt)$/i.test(entry.name)) continue;
    if (!wanted.test(entry.name)) continue;
    found.push({
      filename: entry.name,
      sizeBytes: statSize(path.join(DIRS.models, entry.name)),
      kind: /vae/i.test(entry.name) ? "vae"
        : /t5/i.test(entry.name) ? "t5xxl"
          : /clip_l/i.test(entry.name) ? "clip_l"
            : /llm|mmproj/i.test(entry.name) ? "llm" : "other",
    });
  }
  return found;
}

function tcpOpen(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (value) => { try { socket.destroy(); } catch (_) {} resolve(value); };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

function stop() {
  const child = state.proc;
  state.proc = null;
  state.ready = false;
  state.loading = false;
  state.loadProgress = 0;
  state.activeModel = "";
  if (child) {
    try { child.kill("SIGTERM"); } catch (_) {}
    setTimeout(() => { try { child.kill("SIGKILL"); } catch (_) {} }, 3000).unref?.();
  }
  return { ok: true, message: "Image backend stopped." };
}

function findModelFile(name) {
  const raw = String(name || "");
  if (!raw) return "";
  if (path.isAbsolute(raw) && exists(raw)) return raw;
  const base = path.basename(raw);
  const direct = path.join(DIRS.models, base);
  return exists(direct) ? direct : "";
}

async function start(options = {}) {
  const backend = pickBackend(options.backend_type || options.backendType || "auto");
  if (!backend) {
    return { ok: false, error: "No stable-diffusion.cpp backend installed for this platform." };
  }

  const modelName = options.model ? path.basename(String(options.model)) : "";
  const modelPath = modelName ? findModelFile(modelName) : "";
  if (modelName && !modelPath) {
    return { ok: false, error: `Image model not found: ${modelName}` };
  }

  stop();
  await new Promise((r) => setTimeout(r, 350));

  const settings = {
    model: modelName,
    backendType: backend.id,
    steps: Number(options.steps) || 20,
    cfgScale: Number(options.cfgScale) || 7,
    sampler: options.sampler || "euler_a",
    threads: Number(options.threads) || 8,
    width: Number(options.width) || 512,
    height: Number(options.height) || 512,
    vaeTiling: options.vae_tiling !== false,
    vaeOnCpu: options.vae_on_cpu === true,
    flashAttn: options.flash_attn !== false,
    diffusionModel: options.diffusion_model === true,
    vae: options.vae ? path.basename(String(options.vae)) : "",
    clipL: options.clip_l ? path.basename(String(options.clip_l)) : "",
    t5xxl: options.t5xxl ? path.basename(String(options.t5xxl)) : "",
    llm: options.llm ? path.basename(String(options.llm)) : "",
  };

  const args = ["--listen-ip", "127.0.0.1", "--listen-port", String(IMAGE_PORT), "-v"];
  if (modelPath) {
    if (settings.diffusionModel) args.push("--diffusion-model", modelPath);
    else args.push("-m", modelPath);
  }
  const named = [["--vae", settings.vae], ["--clip_l", settings.clipL], ["--t5xxl", settings.t5xxl], ["--llm", settings.llm]];
  for (const [flag, value] of named) {
    if (!value) continue;
    const p = path.join(DIRS.models, value);
    if (exists(p)) args.push(flag, p);
  }
  args.push("--threads", String(settings.threads));
  args.push("--steps", String(settings.steps));
  args.push("--cfg-scale", String(settings.cfgScale));
  if (settings.vaeTiling) args.push("--vae-tiling");
  if (settings.vaeOnCpu) args.push("--vae-on-cpu");
  if (settings.flashAttn) args.push("--fa");

  const env = portableEnv({
    LD_LIBRARY_PATH: `${backend.dir}${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ""}`,
  });

  state.settings = settings;
  state.loading = true;
  state.ready = false;
  state.error = "";
  state.loadProgress = 2;
  state.backendBinary = backend.server;
  state.backendMode = backend.id === "cpu" ? "CPU" : `${backend.id.toUpperCase()} GPU`;
  state.startedAt = Date.now();
  state.activeModel = modelName;

  if (modelPath) {
    try {
      const budget = warmBudgetForModel(modelPath);
      if (budget.bytes > 0) {
        warmFile(modelPath, {
          bytes: budget.full ? 0 : budget.bytes,
          onProgress: (p) => {
            state.loadProgress = Math.max(state.loadProgress, Math.min(90, Math.round((p.current / Math.max(1, p.total)) * 90)));
          },
        }).catch(() => {});
      }
    } catch (_) {}
  }

  log(`[image] starting ${backend.server} ${args.join(" ")}`);
  let child;
  try {
    child = spawn(backend.server, args, { cwd: backend.dir, env, stdio: ["ignore", "pipe", "pipe"] });
  } catch (err) {
    state.loading = false;
    state.error = `Failed to start image backend: ${err.message}`;
    return { ok: false, error: state.error };
  }
  state.proc = child;

  const attach = (stream, isErr) => {
    if (!stream) return;
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) {
        log(line);
        if (/loading|load model|model load/i.test(line)) {
          state.loadProgress = Math.max(state.loadProgress, 30);
        }
        if (/listening|server started|running on/i.test(line)) {
          state.loadProgress = Math.max(state.loadProgress, 95);
        }
        if (isErr && /error|failed/i.test(line) && !state.ready) {
          state.error = line.trim().slice(0, 400);
        }
      }
    });
  };
  attach(child.stdout, false);
  attach(child.stderr, true);

  child.on("error", (err) => {
    state.error = `Image backend error: ${err.message}`;
    state.loading = false;
    state.ready = false;
    log(`[image] error ${err.message}`);
  });
  child.on("exit", (code, signal) => {
    log(`[image] exited code=${code} signal=${signal}`);
    if (state.proc === child) {
      state.proc = null;
      state.ready = false;
      state.loading = false;
      if (code !== 0 && !state.error) state.error = `Image backend exited (code ${code}${signal ? `, ${signal}` : ""}).`;
    }
  });

  const deadline = Date.now() + (Number(process.env.IMAGE_LOAD_TIMEOUT_MS) || 300000);
  while (Date.now() < deadline) {
    if (!state.proc) break;
    if (await tcpOpen(IMAGE_PORT)) {
      state.ready = true;
      state.loading = false;
      state.loadProgress = 100;
      log("[image] ready");
      return { ok: true, message: modelName ? `Loaded ${modelName}` : "Image backend ready", port: IMAGE_PORT, settings };
    }
    state.loadProgress = Math.min(94, state.loadProgress + 1);
    await new Promise((r) => setTimeout(r, 800));
  }

  state.loading = false;
  if (!state.ready) {
    state.error = state.error || "Image backend did not start listening in time.";
    stop();
    return { ok: false, error: state.error };
  }
  return { ok: true, port: IMAGE_PORT };
}

function status() {
  return {
    ok: true,
    ready: state.ready,
    running: Boolean(state.proc),
    loading: state.loading,
    port: IMAGE_PORT,
    activeModel: state.activeModel,
    backendMode: state.backendMode,
    loadProgress: state.loadProgress,
    backendError: state.error,
    error: state.error,
    settings: state.settings,
    logs: state.logs.slice(-40),
  };
}

function proxy(req, res, body) {
  const headers = { ...req.headers, host: "127.0.0.1" };
  delete headers["content-length"];
  const upstream = http.request({
    host: "127.0.0.1",
    port: IMAGE_PORT,
    path: req.url.replace(/^\/(txt2img|img2img)/, "/v1/images/generations"),
    method: req.method,
    headers,
    timeout: 0,
  }, (response) => {
    res.writeHead(response.statusCode || 502, response.headers);
    response.pipe(res);
  });
  upstream.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `Image backend unreachable: ${err.message}` }));
    } else {
      res.end();
    }
  });
  if (body && body.length) upstream.end(body);
  else req.pipe(upstream);
}

module.exports = {
  PORT: IMAGE_PORT,
  start, stop, status, proxy,
  listImageModels, listBackendOptions, scanCompanions,
  pickBackend, backendPaths, findModelFile,
};
