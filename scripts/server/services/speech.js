"use strict";

// whisper.cpp speech recognition manager.

const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const { DIRS, portableEnv, formatBytes, statSize, exists, listDir } = require("./env");

const state = {
  proc: null,
  ready: false,
  running: false,
  model: "",
  error: "",
  logs: [],
};

function binaries() {
  const base = path.join(DIRS.speechBackend, process.platform === "win32" ? "win" : "linux");
  const candidates = [];
  for (const id of ["vulkan", "cpu"]) {
    const dir = path.join(base, id);
    const bin = path.join(dir, process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli");
    if (exists(bin)) candidates.push({ id, dir, bin });
  }
  return candidates;
}

function pickBinary(preferred) {
  const all = binaries();
  if (!all.length) return null;
  const wanted = String(preferred || "auto").toLowerCase();
  return all.find((b) => b.id === wanted) || all[0];
}

function listModels() {
  const models = [];
  for (const entry of listDir(DIRS.speechModels)) {
    if (!entry.isFile()) continue;
    if (!/\.(bin|gguf)$/i.test(entry.name)) continue;
    const full = path.join(DIRS.speechModels, entry.name);
    const sizeBytes = statSize(full);
    models.push({
      filename: entry.name,
      name: entry.name,
      sizeBytes,
      size: formatBytes(sizeBytes),
      format: "GGML",
      installed: true,
      local: true,
    });
  }
  return models
    .map((m) => ({ ...m, ...describeModel(m.filename) }))
    .sort((a, b) => a.sizeBytes - b.sizeBytes);
}

function describeModel(filename) {
  const name = filename.toLowerCase();
  const match = name.match(/ggml-([a-z0-9.]+?)(?:-q\d+_\d+)?\.bin/);
  const size = match ? match[1] : "";
  return {
    id: filename,
    language: /\.en\./.test(name) ? "en" : "multi",
    label: size ? `Whisper ${size.toUpperCase()}` : filename,
    multilingual: !/\.en\./.test(name),
  };
}

function resolveModel(name) {
  const raw = String(name || "");
  if (!raw) {
    const first = listModels()[0];
    return first ? path.join(DIRS.speechModels, first.filename) : "";
  }
  if (path.isAbsolute(raw) && exists(raw)) return raw;
  const direct = path.join(DIRS.speechModels, path.basename(raw));
  return exists(direct) ? direct : "";
}

function status() {
  return {
    ok: true,
    ready: state.ready,
    running: state.ready,
    backendInstalled: binaries().length > 0,
    loading: false,
    model: state.model,
    error: state.error,
    settings: { model: state.model },
    models: listModels(),
  };
}

function start(model) {
  const bin = pickBinary();
  if (!bin) return { ok: false, error: "whisper.cpp backend not installed." };
  const modelPath = resolveModel(model);
  if (!modelPath) return { ok: false, error: "No speech model found in app/speech-models." };
  state.model = path.basename(modelPath);
  state.ready = true;
  state.error = "";
  return { ok: true, message: `Speech model ready: ${state.model}`, model: state.model };
}

function stop() {
  state.ready = false;
  state.model = "";
  return { ok: true, message: "Speech backend stopped." };
}

function transcribe(wavBuffer, options = {}) {
  return new Promise((resolve, reject) => {
    const bin = pickBinary(options.backendPreference);
    if (!bin) return reject(new Error("whisper.cpp backend not installed."));
    const modelPath = resolveModel(options.model || state.model);
    if (!modelPath) return reject(new Error("No speech model selected."));

    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const wavPath = path.join(DIRS.tmp, `speech-${stamp}.wav`);
    const outPrefix = path.join(DIRS.tmp, `speech-${stamp}`);
    fs.writeFileSync(wavPath, wavBuffer);

    const args = [
      "-m", modelPath,
      "-f", wavPath,
      "-l", options.language && options.language !== "auto" ? String(options.language) : "auto",
      "-otxt",
      "-of", outPrefix,
      "-t", String(options.threads || Math.max(2, require("os").cpus().length - 1)),
      "-np",
    ];
    if (options.translate) args.push("-tr");

    const env = portableEnv({
      LD_LIBRARY_PATH: `${bin.dir}${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ""}`,
    });

    const child = spawn(bin.bin, args, { cwd: bin.dir, env, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch (_) {}
      cleanup();
      reject(new Error("Speech transcription timed out."));
    }, Number(options.timeout) || 600000);

    function cleanup() {
      clearTimeout(timer);
      try { fs.unlinkSync(wavPath); } catch (_) {}
    }

    child.stdout.on("data", () => {});
    child.stderr.on("data", (c) => { stderr += c.toString(); });
    child.on("error", (err) => { cleanup(); reject(new Error(`whisper.cpp failed: ${err.message}`)); });
    child.on("exit", (code) => {
      clearTimeout(timer);
      let text = "";
      try { text = fs.readFileSync(`${outPrefix}.txt`, "utf8").trim(); } catch (_) {}
      try { fs.unlinkSync(`${outPrefix}.txt`); } catch (_) {}
      cleanup();
      if (code !== 0 && !text) {
        reject(new Error(`whisper.cpp exited with code ${code}. ${stderr.slice(-400)}`));
        return;
      }
      resolve({ text, model: path.basename(modelPath), language: options.language || "auto" });
    });
  });
}

module.exports = { status, start, stop, listModels, transcribe, binaries };
