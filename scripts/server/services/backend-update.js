"use strict";

// Backend updates — checks GitHub for newer builds of every backend the studio
// ships (llama.cpp, stable-diffusion.cpp, audio.cpp, whisper.cpp), downloads the
// build that matches the installed variant, and swaps it in.
//
// Design rules:
//  - Never touch a directory that does not already contain an installed backend.
//  - Back every replaced directory up under app/portable/backup/backend-updates/.
//  - Extract to app/staged-backends/ first and only install a build whose main
//    binary is present and executable.
//  - The HTTP request only returns once every backend has been handled; the
//    frontend shows a spinner for the whole run.

const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");
const { spawnSync } = require("child_process");
const { APP, DIRS, portableEnv, exists } = require("./env");

const STAGE_ROOT = path.join(APP, "staged-backends");
const BACKUP_ROOT = path.join(APP, "portable", "backup", "backend-updates");
const STATE_FILE = path.join(APP, "logs", "backend-versions.json");
const USER_AGENT = "Uncensored-Local-Studio/1.0 (+https://github.com/zadvik456/local-ai-studio)";
const LATEST_TTL_MS = 10 * 60 * 1000;

let running = false;
const tagCache = new Map(); // repo -> { at, tag }
const assetCache = new Map(); // repo@tag -> { at, assets }

/* ------------------------------------------------------------------ */
/*  tiny HTTP helpers                                                  */
/* ------------------------------------------------------------------ */

function request(url, redirects = 6) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith("https:") ? https : http;
    const req = lib.get(url, { headers: { "User-Agent": USER_AGENT, Accept: "*/*" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) return reject(new Error("Too many redirects"));
        const next = new URL(res.headers.location, url).toString();
        return resolve(request(next, redirects - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      resolve(res);
    });
    req.on("error", reject);
    req.setTimeout(45000, () => req.destroy(new Error(`Timed out fetching ${url}`)));
  });
}

async function fetchText(url) {
  // GitHub closes a socket now and then ("aborted"); one retry turns that into
  // a slow check instead of a failed backend row.
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await request(url);
      return await new Promise((resolve, reject) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { data += chunk; });
        res.on("end", () => resolve(data));
        res.on("error", reject);
      });
    } catch (err) {
      lastError = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
    }
  }
  throw lastError;
}

function resolveFinalUrl(url, redirects = 6) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith("https:") ? https : http;
    const req = lib.get(url, { headers: { "User-Agent": USER_AGENT, Accept: "*/*" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) return reject(new Error("Too many redirects"));
        return resolve(resolveFinalUrl(new URL(res.headers.location, url).toString(), redirects - 1));
      }
      res.resume();
      resolve(url);
    });
    req.on("error", reject);
    req.setTimeout(30000, () => req.destroy(new Error(`Timed out resolving ${url}`)));
  });
}

// Downloads with resume support. The drive and the connection are both slow and
// occasionally stall, so keep a partial file, retry up to three times and abort
// after a minute of no bytes instead of hanging the whole update request.
async function download(url, destFile, onProgress) {
  const tmp = `${destFile}.part`;

  const attempt = () => new Promise((resolve, reject) => {
    const already = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
    const headers = { "User-Agent": USER_AGENT, Accept: "*/*" };
    if (already > 0) headers.Range = `bytes=${already}-`;

    const run = (target, redirects) => {
      const lib = target.startsWith("https:") ? https : http;
      const req = lib.get(target, { headers }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (redirects <= 0) return reject(new Error("Too many redirects"));
          return run(new URL(res.headers.location, target).toString(), redirects - 1);
        }
        if (res.statusCode !== 200 && res.statusCode !== 206) {
          res.resume();
          return reject(new Error(`Download failed (HTTP ${res.statusCode})`));
        }

        const resuming = res.statusCode === 206;
        const total = resuming
          ? already + (Number(res.headers["content-length"]) || 0)
          : Number(res.headers["content-length"]) || 0;
        let received = resuming ? already : 0;
        const out = fs.createWriteStream(tmp, { flags: resuming ? "a" : "w" });

        // Inactivity watchdog on the response stream itself.
        res.setTimeout(60000, () => res.destroy(new Error("Download stalled")));
        res.on("data", (chunk) => {
          received += chunk.length;
          if (onProgress) onProgress(received, total);
        });
        res.pipe(out);
        out.on("finish", () => out.close(() => {
          if (total > 0 && received < total) {
            return reject(new Error(`Incomplete download (${received}/${total} bytes)`));
          }
          try {
            fs.renameSync(tmp, destFile);
            resolve({ bytes: received, total });
          } catch (err) { reject(err); }
        }));
        out.on("error", reject);
        res.on("error", reject);
      });
      req.on("error", reject);
      req.setTimeout(60000, () => req.destroy(new Error("Download stalled")));
    };
    run(url, 6);
  });

  let lastError;
  for (let attemptNo = 1; attemptNo <= 3; attemptNo++) {
    try {
      return await attempt();
    } catch (err) {
      lastError = err;
      console.error(`  [backend-update] download attempt ${attemptNo} failed: ${err.message}`);
    }
  }
  throw lastError;
}

/* ------------------------------------------------------------------ */
/*  release discovery                                                  */
/* ------------------------------------------------------------------ */

// GitHub's release list page is not rate limited like api.github.com, and the
// expanded_assets fragment returns the exact asset links for one tag.
async function latestBinaryTag(repo) {
  const cached = tagCache.get(repo);
  if (cached && Date.now() - cached.at < LATEST_TTL_MS) return cached.tag;

  let tag = "";
  if (repo === "ggml-org/llama.cpp") {
    // llama.cpp publishes binaries on bNNNNN tags, but "latest" can be a
    // source-only version tag, so scan the release list for bNNNNN builds.
    const html = await fetchText(`https://github.com/${repo}/releases`);
    const tags = [...html.matchAll(/\/releases\/tag\/b(\d+)/g)].map((m) => Number(m[1]));
    if (tags.length) tag = `b${Math.max(...tags)}`;
  } else {
    const landed = await resolveFinalUrl(`https://github.com/${repo}/releases/latest`);
    const match = landed.match(/\/releases\/tag\/([^/?#]+)/);
    if (match) tag = decodeURIComponent(match[1]);
  }
  if (!tag) throw new Error("Could not determine the latest release");
  tagCache.set(repo, { at: Date.now(), tag });
  return tag;
}

async function releaseAssets(repo, tag) {
  const key = `${repo}@${tag}`;
  const cached = assetCache.get(key);
  if (cached && Date.now() - cached.at < LATEST_TTL_MS) return cached.assets;

  const html = await fetchText(`https://github.com/${repo}/releases/expanded_assets/${encodeURIComponent(tag)}`);
  const assets = [];
  for (const match of html.matchAll(/href="([^"]+\/releases\/download\/[^"]+)"/g)) {
    const href = match[1];
    const name = decodeURIComponent(href.split("/").pop());
    assets.push({ name, url: href.startsWith("http") ? href : `https://github.com${href}` });
  }
  assetCache.set(key, { at: Date.now(), assets });
  return assets;
}

/* ------------------------------------------------------------------ */
/*  catalog                                                            */
/* ------------------------------------------------------------------ */

function platformVariant() {
  if (process.platform === "win32") return "win";
  if (process.platform === "darwin") return "mac";
  return "linux";
}

function installedDirs() {
  const out = [];
  const add = (id, variant, dir, bin) => {
    if (fs.existsSync(path.join(dir, bin))) out.push({ id, variant, dir, bin });
  };

  if (process.platform === "win32") {
    add("llama.cpp", "win-vulkan", path.join(DIRS.llmBackend, "win", "vulkan"), "llama-server.exe");
    add("llama.cpp", "win-cpu", path.join(DIRS.llmBackend, "win", "cpu"), "llama-server.exe");
    add("llama.cpp", "win-cuda", path.join(DIRS.llmBackend, "win", "cuda"), "llama-server.exe");
    add("stable-diffusion.cpp", "win-vulkan", path.join(DIRS.backend, "win", "vulkan"), "sd-server-vulkan.exe");
    add("stable-diffusion.cpp", "win-cpu", path.join(DIRS.backend, "win", "cpu"), "sd-server-cpu.exe");
    add("audio.cpp", "win-vulkan", path.join(DIRS.ttsRuntime, "vulkan"), "audiocpp_server.exe");
    add("audio.cpp", "win-cpu", DIRS.ttsRuntime, "audiocpp_server.exe");
    add("whisper.cpp", "win-cpu", path.join(DIRS.speechBackend, "win", "cpu"), "whisper-cli.exe");
  } else if (process.platform === "darwin") {
    add("llama.cpp", "mac-arm64", path.join(DIRS.llmBackend, "mac", "arm64"), "llama-server");
    add("llama.cpp", "mac-x64", path.join(DIRS.llmBackend, "mac", "x64"), "llama-server");
    add("stable-diffusion.cpp", "mac", path.join(DIRS.backend, "mac"), "sd-server");
    add("audio.cpp", "mac", path.join(DIRS.ttsRuntime, "mac"), "audiocpp_server");
    add("audio.cpp", "mac-cpu", DIRS.ttsRuntime, "audiocpp_server");
  } else {
    add("llama.cpp", "linux-vulkan", path.join(DIRS.llmBackend, "linux", "vulkan"), "llama-server");
    add("llama.cpp", "linux-cpu", path.join(DIRS.llmBackend, "linux", "cpu"), "llama-server");
    add("llama.cpp", "linux-cuda", path.join(DIRS.llmBackend, "linux", "cuda"), "llama-server");
    add("llama.cpp", "linux-rocm", path.join(DIRS.llmBackend, "linux", "rocm"), "llama-server");
    add("stable-diffusion.cpp", "linux-vulkan", path.join(DIRS.backend, "linux", "vulkan"), "sd-vulkan");
    add("stable-diffusion.cpp", "linux-cpu", path.join(DIRS.backend, "linux", "cpu"), "sd-cpu");
    add("stable-diffusion.cpp", "linux-rocm", path.join(DIRS.backend, "linux", "rocm"), "sd-rocm");
    add("audio.cpp", "linux-vulkan", path.join(DIRS.ttsRuntime, "vulkan"), "audiocpp_server");
    add("audio.cpp", "linux-cuda", path.join(DIRS.ttsRuntime, "cuda"), "audiocpp_server");
    add("audio.cpp", "linux-cpu", DIRS.ttsRuntime, "audiocpp_server");
    add("whisper.cpp", "linux-cpu", path.join(DIRS.speechBackend, "linux", "cpu"), "whisper-server");
  }
  return out;
}

const BACKENDS = {
  "llama.cpp": {
    label: "llama.cpp",
    repo: "ggml-org/llama.cpp",
    detect(dir, bin) {
      const result = spawnSync(path.join(dir, bin), ["--version"], {
        cwd: dir, env: portableEnv(), timeout: 20000, encoding: "utf8",
      });
      const out = `${result.stdout || ""}${result.stderr || ""}`;
      const build = Number((out.match(/build\s+(\d+)/i) || [])[1]) || 0;
      return { version: build ? `b${build}` : "", build, commit: (out.match(/commit\s+([0-9a-f]+)/i) || [])[1] || "" };
    },
    asset(assets, variant) {
      const isWin = variant.startsWith("win");
      const isMac = variant.startsWith("mac");
      const arch = process.arch === "arm64" ? "arm64" : "x64";
      const backend = variant.split("-").pop();
      const pick = (re) => assets.find((a) => re.test(a.name));
      if (isWin) return pick(new RegExp(`^llama-.*-bin-win-${backend}-${arch}\\.zip$`, "i"));
      if (isMac) return pick(new RegExp(`^llama-.*-bin-macos-${arch}\\.tar\\.gz$`, "i"));
      return pick(new RegExp(`^llama-.*-bin-ubuntu-${backend === "cpu" ? "" : backend + "-"}${arch}\\.tar\\.gz$`, "i"));
    },
    targetDir(variant) {
      return process.platform === "win32"
        ? path.join(DIRS.llmBackend, "win", variant.split("-").pop())
        : process.platform === "darwin"
          ? path.join(DIRS.llmBackend, "mac", variant.split("-").pop())
          : path.join(DIRS.llmBackend, "linux", variant.split("-").pop());
    },
  },

  "stable-diffusion.cpp": {
    label: "stable-diffusion.cpp",
    repo: "leejet/stable-diffusion.cpp",
    detect(dir, bin) {
      const candidates = [bin, "sd-server-vulkan", "sd-server-cpu", "sd-server", "sd"];
      for (const name of candidates) {
        const file = path.join(dir, name);
        if (!fs.existsSync(file)) continue;
        const result = spawnSync(file, ["--version"], {
          cwd: dir, env: portableEnv(), timeout: 20000, encoding: "utf8",
        });
        const out = `${result.stdout || ""}${result.stderr || ""}`;
        const version = (out.match(/stable-diffusion\.cpp version\s+([^\s,]+)/i) || [])[1] || "";
        const commit = (out.match(/commit\s+([0-9a-f]+)/i) || [])[1] || "";
        if (version || commit) return { version: version === "unknown" ? "" : version, commit };
      }
      return { version: "", commit: "" };
    },
    asset(assets, variant) {
      const isWin = variant.startsWith("win");
      const backend = variant.split("-").pop();
      if (isWin) {
        return assets.find((a) => new RegExp(`sd-.*-bin-win-${backend}-x64\\.zip$`, "i").test(a.name));
      }
      // Pick the newest Ubuntu build, preferring the matching compute backend.
      const ubuntu = assets.filter((a) => /sd-.*-bin-Linux-Ubuntu-[\d.]+-x86_64/i.test(a.name));
      const backendMatch = ubuntu.filter((a) => {
        const lower = a.name.toLowerCase();
        if (backend === "cpu") return !/-vulkan|-rocm|-cuda|-hip/.test(lower);
        return lower.includes(`-${backend}`);
      });
      const pool = backendMatch.length ? backendMatch : [];
      const versionOf = (name) => {
        const m = name.match(/Ubuntu-([\d.]+)-/i);
        return m ? m[1].split(".").map(Number) : [0];
      };
      pool.sort((a, b) => {
        const va = versionOf(a.name); const vb = versionOf(b.name);
        return (vb[0] - va[0]) || (vb[1] - va[1]);
      });
      return pool[0] || null;
    },
    targetDir(variant) {
      return process.platform === "win32"
        ? path.join(DIRS.backend, "win", variant.split("-").pop())
        : process.platform === "darwin"
          ? path.join(DIRS.backend, "mac")
          : path.join(DIRS.backend, "linux", variant.split("-").pop());
    },
  },

  "audio.cpp": {
    label: "audio.cpp",
    repo: "0xShug0/audio.cpp",
    detect(dir) {
      const bin = fs.existsSync(path.join(dir, "audiocpp_cli"))
        ? path.join(dir, "audiocpp_cli")
        : path.join(dir, process.platform === "win32" ? "audiocpp_cli.exe" : "audiocpp_cli");
      const result = spawnSync(bin, ["--version"], {
        cwd: dir, env: portableEnv(), timeout: 20000, encoding: "utf8",
      });
      const out = `${result.stdout || ""}${result.stderr || ""}`;
      const version = (out.match(/audio\.cpp\s+([\d.]+)/i) || [])[1] || "";
      return { version: version ? `v${version}` : "", commit: (out.match(/git:\s*([0-9a-f]+)/i) || [])[1] || "" };
    },
    asset(assets, variant) {
      const backend = variant.split("-").pop();
      const isWin = process.platform === "win32";
      const base = isWin ? "windows-x64" : "ubuntu-x64";
      const ext = isWin ? "zip" : "tar.gz";
      const pick = (suffix) => assets.find((a) => new RegExp(`audio-.*-bin-${base}-${backend}${suffix}\\.${ext}$`, "i").test(a.name));
      return pick("-portable") || pick("");
    },
    targetDir(variant) {
      const backend = variant.split("-").pop();
      if (backend === "cpu") return DIRS.ttsRuntime;
      if (process.platform === "darwin") return path.join(DIRS.ttsRuntime, "mac");
      return path.join(DIRS.ttsRuntime, backend);
    },
  },

  "whisper.cpp": {
    label: "whisper.cpp",
    repo: "ggml-org/whisper.cpp",
    detect(dir) {
      const bin = path.join(dir, process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli");
      const result = spawnSync(bin, ["--version"], {
        cwd: dir, env: portableEnv(), timeout: 20000, encoding: "utf8",
      });
      const out = `${result.stdout || ""}${result.stderr || ""}`;
      const version = (out.match(/version:\s*([\d.]+)/i) || [])[1] || "";
      return { version: version ? `v${version}` : "", commit: "" };
    },
    asset(assets) {
      if (process.platform === "win32") return assets.find((a) => /^whisper-bin-x64\.zip$/i.test(a.name));
      if (process.platform === "darwin") return assets.find((a) => /^whisper-bin-macos-.*\.zip$/i.test(a.name));
      return assets.find((a) => /^whisper-bin-ubuntu-(arm64|x64)\.tar\.gz$/i.test(a.name) && a.name.includes(process.arch === "arm64" ? "arm64" : "x64"));
    },
    targetDir() {
      return process.platform === "win32"
        ? path.join(DIRS.speechBackend, "win", "cpu")
        : process.platform === "darwin"
          ? path.join(DIRS.speechBackend, "mac", "cpu")
          : path.join(DIRS.speechBackend, "linux", "cpu");
    },
  },
};

/* ------------------------------------------------------------------ */
/*  version comparisons + state                                        */
/* ------------------------------------------------------------------ */

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch (_) { return {}; }
}

function writeState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function numericParts(value) {
  return String(value || "").replace(/^v/i, "").split(/[^0-9]+/).filter(Boolean).map(Number);
}

function isNewer(latest, installed) {
  const a = numericParts(latest);
  const b = numericParts(installed);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

function updateNeeded(backendId, latestTag, installed, state) {
  if (!installed.version && !installed.commit) return true;
  if (backendId === "stable-diffusion.cpp") {
    const latestCommit = String(latestTag).split("-").pop().toLowerCase();
    if (installed.commit) return !latestCommit.startsWith(installed.commit.toLowerCase().slice(0, 7));
    return true;
  }
  if (!installed.version) return true;
  if (backendId === "llama.cpp") {
    return isNewer(String(latestTag).replace(/^b/, ""), String(installed.version).replace(/^b/, ""));
  }
  return isNewer(latestTag, installed.version);
}

/* ------------------------------------------------------------------ */
/*  install                                                            */
/* ------------------------------------------------------------------ */

function safeName(value) {
  return String(value || "").replace(/[^a-z0-9._-]/gi, "_").slice(0, 120);
}

function extractArchive(archive, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const isZip = /\.zip$/i.test(archive);
  let command;
  let args;
  if (process.platform === "win32") {
    command = "powershell";
    args = ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${dest}' -Force`];
  } else if (isZip) {
    command = "unzip";
    args = ["-oq", archive, "-d", dest];
  } else {
    // The studio lives on exFAT, which cannot create symlinks. The bundled
    // helper extracts regular files first and turns every symlink into a copy
    // of its target, so llama.cpp's versioned libraries still resolve.
    command = process.env.PYTHON || "python3";
    args = [path.join(__dirname, "..", "..", "setup", "extract_tar.py"), "--archive", archive, "--dest", dest];
  }
  const result = spawnSync(command, args, { timeout: 600000, encoding: "utf8", env: portableEnv() });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Extraction failed: ${(result.stderr || "").trim().slice(-300) || `code ${result.status}`}`);
}

function findFile(root, name) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name === name) return full;
    }
  }
  return null;
}

function makeExecutable(root) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) { makeExecutable(full); continue; }
    if (/\.(so|dylib)(\.\d+)*$/i.test(entry.name) || /^(audiocpp_|llama-|sd-|whisper-|main$|test-|bench$|parakeet-)/.test(entry.name) || !entry.name.includes(".")) {
      try { fs.chmodSync(full, 0o755); } catch (_) {}
    }
  }
}

function installInto(extractRoot, targetDir, backupDir, { renameMap = {}, skipNames = [] } = {}) {
  const backup = (file) => {
    if (!fs.existsSync(file)) return;
    const rel = path.relative(targetDir, file);
    const dest = path.join(backupDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(file, dest);
  };

  // Write beside the destination and rename over it so a running backend keeps
  // its old inode until it is restarted.
  const place = (src, dest) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    backup(dest);
    const tmp = `${dest}.incoming-${process.pid}`;
    fs.copyFileSync(src, tmp);
    try { fs.chmodSync(tmp, 0o755); } catch (_) {}
    fs.renameSync(tmp, dest);
  };

  const stack = [extractRoot];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const src = path.join(dir, entry.name);
      if (entry.isDirectory()) { stack.push(src); continue; }
      if (skipNames.includes(entry.name)) continue;
      place(src, path.join(targetDir, path.relative(extractRoot, src)));
    }
  }

  // Archive binaries that the app ships under its own names (stable-diffusion.cpp
  // publishes `sd` / `sd-server`, the app runs `sd-vulkan` / `sd-server-vulkan`).
  for (const [from, to] of Object.entries(renameMap)) {
    const file = findFile(extractRoot, from);
    if (file) place(file, path.join(targetDir, to));
  }
}

async function updateTarget(spec, target, latestTag, assets, state) {
  const backend = BACKENDS[spec];
  const asset = backend.asset(assets, target.variant);
  if (!asset) {
    return {
      variant: target.variant,
      status: "no-asset",
      error: `The latest ${backend.label} release (${latestTag}) has no prebuilt build for this system, so there is nothing to install. The installed build keeps working.`,
    };
  }

  const installed = backend.detect(target.dir, target.bin);
  if (!updateNeeded(spec, latestTag, installed, state)) {
    return { variant: target.variant, status: "up-to-date", installed: installed.version || installed.commit || "installed" };
  }

  fs.mkdirSync(STAGE_ROOT, { recursive: true });
  const stageDir = path.join(STAGE_ROOT, safeName(spec), safeName(target.variant));
  fs.mkdirSync(stageDir, { recursive: true });
  const archivePath = path.join(stageDir, asset.name);
  const extractDir = path.join(stageDir, "extract");

  await download(asset.url, archivePath);
  extractArchive(archivePath, extractDir);
  makeExecutable(extractDir);

  let source = extractDir;
  const entries = fs.readdirSync(extractDir, { withFileTypes: true });
  if (entries.length === 1 && entries[0].isDirectory()) source = path.join(extractDir, entries[0].name);

  const verifyNames = spec === "stable-diffusion.cpp" ? ["sd", "sd-cli", "sd-server"] : [target.bin];
  if (!verifyNames.some((name) => findFile(source, name))) {
    throw new Error(`The downloaded archive does not contain ${verifyNames.join(" / ")}`);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupDir = path.join(BACKUP_ROOT, `${safeName(spec)}-${safeName(target.variant)}-${stamp}`);
  fs.mkdirSync(backupDir, { recursive: true });

  const renameMap = spec === "stable-diffusion.cpp"
    ? { sd: target.bin, "sd-cli": target.bin, "sd-server": `sd-server-${target.variant.split("-").pop()}` }
    : {};
  installInto(source, target.dir, backupDir, {
    renameMap,
    skipNames: spec === "stable-diffusion.cpp" ? ["sd", "sd-cli", "sd-server"] : [],
  });
  try { fs.chmodSync(path.join(target.dir, target.bin), 0o755); } catch (_) {}
  try { fs.rmSync(archivePath, { force: true }); } catch (_) {}

  // Confirm the swapped-in build actually starts before reporting success.
  const after = backend.detect(target.dir, target.bin);
  const verified = Boolean(after.version || after.commit);

  return {
    variant: target.variant,
    status: "updated",
    installed: after.version || after.commit || installed.version || installed.commit || "unknown",
    latest: latestTag,
    asset: asset.name,
    verified,
    error: verified ? "" : "The new build was installed but did not report a version",
    backup: path.relative(APP, backupDir),
    restartRequired: true,
  };
}

/* ------------------------------------------------------------------ */
/*  public API                                                         */
/* ------------------------------------------------------------------ */

function assertIdle() {
  if (running) throw new Error("A backend update is already running.");
}

async function checkForUpdates() {
  assertIdle();
  running = true;
  try {
    const state = readState();
    const targets = installedDirs();
    const byBackend = new Map();
    for (const target of targets) {
      if (!byBackend.has(target.id)) byBackend.set(target.id, []);
      byBackend.get(target.id).push(target);
    }

    const results = [];
    for (const [id, backendTargets] of byBackend) {
      const spec = BACKENDS[id];
      if (!spec) continue;
      const row = {
        id,
        label: spec.label,
        repo: spec.repo,
        latest: "",
        installed: "",
        status: "up-to-date",
        targets: [],
        error: "",
      };
      try {
        const tag = await latestBinaryTag(spec.repo);
        row.latest = tag;
        const assets = await releaseAssets(spec.repo, tag);
        const current = BACKENDS[id].detect(backendTargets[0].dir, backendTargets[0].bin);
        row.installed = current.version || current.commit || "unknown";

        let anyUpdated = false;
        let anyAvailable = false;
        for (const target of backendTargets) {
          const outcome = await updateTarget(id, target, tag, assets, state);
          row.targets.push(outcome);
          if (outcome.status === "updated") anyUpdated = true;
          if (outcome.status === "updated" || outcome.status === "no-asset") anyAvailable = true;
          if (outcome.status === "updated") row.installed = outcome.installed;
        }
        row.status = anyUpdated ? "updated" : anyAvailable ? "attention" : "up-to-date";
        if (anyUpdated) {
          row.restartRequired = true;
          state[id] = { tag, installed: row.installed, updatedAt: new Date().toISOString() };
        }
      } catch (err) {
        row.status = "error";
        row.error = err.message || String(err);
        console.error(`  [backend-update] ${id}: ${row.error}`);
      }
      results.push(row);
    }

    writeState(state);
    return {
      ok: results.every((row) => row.status !== "error"),
      checkedAt: new Date().toISOString(),
      results,
      updated: results.filter((row) => row.status === "updated").map((row) => row.id),
      upToDate: results.filter((row) => row.status === "up-to-date").map((row) => row.id),
    };
  } finally {
    running = false;
  }
}

async function checkOnly() {
  assertIdle();
  running = true;
  try {
    const targets = installedDirs();
    const byBackend = new Map();
    for (const target of targets) {
      if (!byBackend.has(target.id)) byBackend.set(target.id, []);
      byBackend.get(target.id).push(target);
    }
    const results = [];
    for (const [id, backendTargets] of byBackend) {
      const spec = BACKENDS[id];
      if (!spec) continue;
      const row = { id, label: spec.label, repo: spec.repo, installed: "", latest: "", status: "up-to-date", updateAvailable: false, error: "" };
      try {
        const tag = await latestBinaryTag(spec.repo);
        row.latest = tag;
        const installed = spec.detect(backendTargets[0].dir, backendTargets[0].bin);
        row.installed = installed.version || installed.commit || "unknown";
        const assets = await releaseAssets(spec.repo, tag);
        const hasAsset = backendTargets.some((target) => Boolean(spec.asset(assets, target.variant)));
        if (!hasAsset) {
          row.status = "no-asset";
          row.error = `The latest release (${tag}) has no prebuilt build for this system. The installed build keeps working.`;
        } else {
          row.updateAvailable = updateNeeded(id, tag, installed, {});
          row.status = row.updateAvailable ? "update-available" : "up-to-date";
        }
      } catch (err) {
        row.status = "error";
        row.error = err.message || String(err);
        console.error(`  [backend-update] ${id}: ${row.error}`);
      }
      results.push(row);
    }
    return { ok: results.every((row) => row.status !== "error"), checkedAt: new Date().toISOString(), results, checkOnly: true };
  } finally {
    running = false;
  }
}

module.exports = {
  checkForUpdates,
  checkOnly,
  isRunning: () => running,
  BACKENDS,
  _internals: { installedDirs, updateTarget, updateNeeded, findFile, installInto, extractArchive },
};
