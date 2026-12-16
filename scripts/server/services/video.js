"use strict";

// stable-diffusion.cpp video (Wan/LTX) job runner.
//
// The installed sd.cpp CLI already has `-M vid_gen`, `--video-frames` and WebM/
// AVI output, so video is a one-shot child process per job (no HTTP server).
// Progress is parsed from the CLI's step lines and surfaced through
// /api/video/progress; cancel kills the process and removes the partial file.

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const {
  DIRS, portableEnv, formatBytes, statSize, exists, listDir,
} = require("./env");
const { gpuVendor } = require("./hardware");

const CLIP_EXT = process.platform === "win32" ? ".exe" : "";

let proc = null;
let current = idleJob();
let lastLogs = [];
let cancelRequested = false;

function idleJob() {
  return {
    id: "",
    status: "idle", // idle | running | done | error | canceled
    progress: 0,
    message: "",
    error: "",
    filename: "",
    outputUrl: "",
    prompt: "",
    startedAt: 0,
    finishedAt: 0,
    settings: {},
  };
}

function log(line) {
  const text = String(line || "").replace(/\x1b\[[0-9;]*m/g, "").trimEnd();
  if (!text) return;
  lastLogs.push(text);
  if (lastLogs.length > 200) lastLogs.shift();
}

/* ── model library ──────────────────────────────────────────────────────── */

// Types the Video tab asks for. Order matters: audio VAE before plain VAE.
function classifyModel(filename) {
  const name = String(filename || "").toLowerCase();
  if (/audio[-_]?vae|audiovae/.test(name)) return "audio";
  if (/(^|[-_.])vae([-_.]|$)|wan.*vae|ltx.*vae/.test(name)) return "vae";
  if (/umt5|t5[-_]?xxl|t5[-_]?encoder|t5xxl/.test(name)) return "t5";
  if (/clip[-_]?(l|g|vision)|clip[-_]?vision|text[-_]?encoder.*clip/.test(name)) return "clip";
  if (/lora|adapter|control[-_]?net|conditioner/.test(name)) return "conditioner";
  if (/esrgan|rife|interpolat|upscal|realesrgan/.test(name)) return "interpolator";
  return "main";
}

function listModels() {
  const models = [];
  for (const entry of listDir(DIRS.videoModels)) {
    if (!entry.isFile()) continue;
    if (!/\.(safetensors|ckpt|gguf|bin|pth|pt)$/i.test(entry.name)) continue;
    const full = path.join(DIRS.videoModels, entry.name);
    const sizeBytes = statSize(full);
    if (sizeBytes < 1024) continue;
    models.push({
      filename: entry.name,
      name: entry.name,
      displayName: entry.name,
      type: classifyModel(entry.name),
      format: /\.gguf$/i.test(entry.name) ? "GGUF" : "SafeTensors",
      sizeBytes,
      size: formatBytes(sizeBytes),
    });
  }
  models.sort((a, b) => a.filename.localeCompare(b.filename));
  return models;
}

/* ── backend discovery (Linux / Windows / macOS) ────────────────────────── */

function platformBackendDir() {
  if (process.platform === "win32") return "win";
  if (process.platform === "darwin") return "mac";
  return "linux";
}

function backendDir(id) {
  return path.join(DIRS.backend, platformBackendDir(), id);
}

function cliCandidates(dir, id) {
  return [
    `sd-${id}${CLIP_EXT}`,
    `sd-cli-${id}${CLIP_EXT}`,
    `sd-cli${CLIP_EXT}`,
    `sd${CLIP_EXT}`,
  ].map((name) => path.join(dir, name));
}

function findCli(id) {
  const dir = backendDir(id);
  for (const candidate of cliCandidates(dir, id)) {
    if (exists(candidate)) return { id, dir, bin: candidate };
  }
  return null;
}

function pickCli(preferred) {
  const wanted = String(preferred || "auto").toLowerCase();
  if (wanted && wanted !== "auto") {
    const found = findCli(wanted);
    if (found) return found;
  }
  const vendor = gpuVendor();
  const order = vendor === "nvidia"
    ? ["cuda", "vulkan", "cpu"]
    : vendor === "amd" ? ["rocm", "vulkan", "cpu"] : ["vulkan", "cpu"];
  for (const id of order) {
    const found = findCli(id);
    if (found) return found;
  }
  return null;
}

function backendModeOf(id) {
  return id === "cpu" ? "CPU" : `${String(id).toUpperCase()} GPU`;
}

/* ── progress parsing ───────────────────────────────────────────────────── */

// Match "step 3/20", "step: 3/20", "sampling 3/20". Resolution strings like
// 832/480 are rejected by the total <= 1024 guard (same rule as image jobs).
const STEP_RE = /(?:step|sampling)[^\d]{0,12}(\d+)\s*\/\s*(\d+)/i;
const PERCENT_RE = /(?:^|[\s|])(\d{1,3})%\|?/;

function applyProgress(line) {
  const step = STEP_RE.exec(line);
  if (step) {
    const cur = Number(step[1]);
    const total = Number(step[2]);
    if (total > 1 && total <= 1024 && cur >= 0 && cur <= total) {
      const pct = 5 + Math.round((cur / total) * 85);
      current.progress = Math.max(current.progress, Math.min(90, pct));
      current.message = `Sampling ${cur}/${total}`;
      return;
    }
  }
  const pct = PERCENT_RE.exec(line);
  if (pct) {
    const value = Number(pct[1]);
    if (value >= 0 && value <= 100) {
      current.progress = Math.max(current.progress, Math.min(95, 5 + Math.round(value * 0.9)));
      current.message = `Sampling ${value}%`;
      return;
    }
  }
  if (/decod|vae|saving|writing|encode/i.test(line)) {
    current.progress = Math.max(current.progress, 95);
    current.message = "Decoding video…";
    return;
  }
  if (/loading|load model|model load/i.test(line)) {
    current.progress = Math.max(current.progress, 2);
    if (!/sampling/i.test(current.message)) current.message = "Loading model…";
  }
}

/* ── paths / space ──────────────────────────────────────────────────────── */

function resolveModel(name) {
  const raw = String(name || "");
  if (!raw) return "";
  if (path.isAbsolute(raw) && exists(raw)) return raw;
  const base = path.basename(raw);
  const candidate = path.join(DIRS.videoModels, base);
  return exists(candidate) ? candidate : "";
}

function freeBytes(dir) {
  try {
    const stats = fs.statfsSync(dir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch (_) {
    return 0;
  }
}

/* ── job control ───────────────────────────────────────────────────────── */

function status() {
  const cli = pickCli();
  const models = listModels();
  return {
    ok: true,
    ready: Boolean(cli) && models.some((model) => model.type === "main"),
    sdBinary: cli ? cli.bin : "",
    backendMode: cli ? backendModeOf(cli.id) : "",
    running: Boolean(proc),
    generating: Boolean(proc),
    loading: false,
    models,
    job: { ...current, elapsed: elapsedSeconds() },
    logs: lastLogs.slice(-25),
  };
}

function progress() {
  return {
    active: Boolean(proc),
    jobId: current.id,
    status: current.status,
    progress: current.progress,
    message: current.message,
    error: current.error,
    filename: current.filename,
    outputUrl: current.outputUrl,
    elapsed: elapsedSeconds(),
  };
}

function elapsedSeconds() {
  if (!current.startedAt) return 0;
  const end = current.finishedAt || Date.now();
  return Math.max(0, Math.round((end - current.startedAt) / 1000));
}

function buildArgs(options, modelPath, outputPath) {
  const companions = {
    vae: resolveModel(options.vae),
    t5: resolveModel(options.t5xxl || options.t5),
    clip: resolveModel(options.clip),
    audio: resolveModel(options.audio),
    conditioner: resolveModel(options.conditioner),
  };
  const args = ["-M", "vid_gen", "-o", outputPath];

  const wantsSplit = Boolean(companions.vae || companions.t5 || companions.clip);
  const looksDiffusion = /diffusion|wan|ltx|hunyuan|t2v|i2v/i.test(path.basename(modelPath));
  if (wantsSplit || looksDiffusion) args.push("--diffusion-model", modelPath);
  else args.push("-m", modelPath);

  if (companions.vae) args.push("--vae", companions.vae);
  if (companions.t5) args.push("--t5xxl", companions.t5);
  if (companions.clip) args.push("--clip_l", companions.clip);
  if (companions.audio) args.push("--audio-vae", companions.audio);
  if (companions.conditioner) args.push("--control-net", companions.conditioner);

  args.push("-p", String(options.prompt || ""));
  if (options.negative_prompt) args.push("-n", String(options.negative_prompt));
  args.push("-W", String(Math.max(64, Number(options.width) || 832)));
  args.push("-H", String(Math.max(64, Number(options.height) || 480)));
  args.push("--video-frames", String(Math.max(1, Number(options.frame_count) || 33)));
  args.push("--fps", String(Math.max(1, Number(options.fps) || 16)));
  args.push("--steps", String(Math.max(1, Number(options.steps) || 20)));
  args.push("--cfg-scale", String(Number.isFinite(Number(options.cfg_scale)) ? Number(options.cfg_scale) : 6));
  args.push("--sampling-method", String(options.sampler || "euler"));
  // Extra sd.cpp options: scheduler, CLIP skip, distilled guidance.
  if (options.scheduler && options.scheduler !== "auto") {
    args.push("--scheduler", String(options.scheduler));
  }
  if (Number(options.clip_skip) > 1) args.push("--clip-skip", String(Math.trunc(Number(options.clip_skip))));
  if (Number(options.guidance) > 0) args.push("--guidance", String(Number(options.guidance)));
  // `<lora:name:weight>` tags in the prompt resolve from this folder.
  args.push("--lora-model-dir", DIRS.loraImageModels);
  const seed = Number(options.seed);
  args.push("-s", String(Number.isFinite(seed) ? Math.trunc(seed) : -1));
  args.push("--vae-tiling");
  if (options.vae_on_cpu) args.push("--vae-on-cpu");
  if (options.threads) args.push("--threads", String(Number(options.threads)));

  const init = resolveModel(options.input_image);
  if (init) args.push("-i", init);

  args.push("-v");
  return args;
}

function start(options = {}) {
  if (proc) return { ok: false, error: "A video job is already running. Stop it before starting another." };

  const modelPath = resolveModel(options.model);
  if (!modelPath) {
    return { ok: false, error: "Select an installed video model first (Model Manager → Video Models)." };
  }
  if (!String(options.prompt || "").trim()) {
    return { ok: false, error: "Enter a prompt describing the video." };
  }
  const cli = pickCli(options.backend || options.backendType || "auto");
  if (!cli) {
    return { ok: false, error: "No stable-diffusion.cpp CLI backend installed for this platform. Run the installer." };
  }

  const needed = statSize(modelPath);
  const free = freeBytes(DIRS.videoOutputs);
  if (free > 0 && free < Math.max(512 * 1024 ** 2, needed)) {
    return { ok: false, error: `Not enough free space on the drive (${formatBytes(free)} free).` };
  }

  fs.mkdirSync(DIRS.videoOutputs, { recursive: true });
  const filename = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.webm`;
  const outputPath = path.join(DIRS.videoOutputs, filename);
  const args = buildArgs(options, modelPath, outputPath);

  const env = portableEnv({
    LD_LIBRARY_PATH: `${cli.dir}${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ""}`,
    PATH: `${cli.dir}${path.delimiter}${process.env.PATH || ""}`,
  });

  cancelRequested = false;
  lastLogs = [];
  current = {
    id: `vid-${Date.now()}`,
    status: "running",
    progress: 1,
    message: "Starting video engine…",
    error: "",
    filename,
    outputUrl: "",
    prompt: String(options.prompt || ""),
    startedAt: Date.now(),
    finishedAt: 0,
    settings: {
      model: path.basename(modelPath),
      vae: options.vae || "",
      t5xxl: options.t5xxl || options.t5 || "",
      clip: options.clip || "",
      width: Number(options.width) || 832,
      height: Number(options.height) || 480,
      frames: Number(options.frame_count) || 33,
      fps: Number(options.fps) || 16,
      steps: Number(options.steps) || 20,
    },
  };

  log(`[video] ${cli.bin} ${args.join(" ")}`);
  let child;
  try {
    child = spawn(cli.bin, args, {
      cwd: cli.dir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (err) {
    current.status = "error";
    current.error = `Failed to start video engine: ${err.message}`;
    current.finishedAt = Date.now();
    return { ok: false, error: current.error };
  }
  proc = child;

  const attach = (stream) => {
    if (!stream) return;
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) {
        log(line);
        applyProgress(line);
      }
    });
  };
  attach(child.stdout);
  attach(child.stderr);

  child.on("error", (err) => {
    // Never throw from an event handler (see AGENTS.md crash-safety rules).
    log(`[video] error ${err.message}`);
    if (current.status === "running") {
      current.status = "error";
      current.error = `Video engine error: ${err.message}`;
      current.finishedAt = Date.now();
    }
  });

  child.on("close", (code, signal) => {
    if (proc === child) proc = null;
    const partial = exists(outputPath) ? statSize(outputPath) : 0;
    if (cancelRequested) {
      try { if (exists(outputPath)) fs.unlinkSync(outputPath); } catch (_) {}
      current.status = "canceled";
      current.progress = 0;
      current.message = "Canceled";
      current.finishedAt = Date.now();
      return;
    }
    if (code === 0 && partial > 0) {
      current.status = "done";
      current.progress = 100;
      current.message = "Complete";
      current.outputUrl = `/video-outputs/${encodeURIComponent(filename)}`;
      current.finishedAt = Date.now();
      log(`[video] done ${filename} (${formatBytes(partial)})`);
      return;
    }
    current.status = "error";
    current.progress = 0;
    current.finishedAt = Date.now();
    const tail = lastLogs.filter((line) => /error|failed|out of memory|oom/i.test(line)).slice(-3).join(" ");
    current.error = tail
      || `Video engine exited (code ${code}${signal ? `, ${signal}` : ""}) without an output file.`;
    try { if (exists(outputPath)) fs.unlinkSync(outputPath); } catch (_) {}
  });

  return { ok: true, jobId: current.id, filename, message: "Video job started." };
}

function cancel() {
  if (!proc) return { ok: false, error: "No video job is running." };
  cancelRequested = true;
  current.status = "running";
  current.message = "Canceling…";
  try { proc.kill("SIGTERM"); } catch (_) {}
  setTimeout(() => { try { proc?.kill("SIGKILL"); } catch (_) {} }, 3000).unref?.();
  return { ok: true, message: "Canceling video job." };
}

function stop() {
  if (!proc) return { ok: true, message: "Video engine already idle." };
  cancelRequested = true;
  try { proc.kill("SIGTERM"); } catch (_) {}
  return { ok: true, message: "Video engine stopped." };
}

module.exports = {
  start, cancel, stop, status, progress,
  listModels, classifyModel, pickCli, resolveModel, freeBytes, buildArgs,
};
