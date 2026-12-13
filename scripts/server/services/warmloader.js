"use strict";

const fs = require("fs");
const os = require("os");

const CHUNK_SIZE = 4 * 1024 * 1024;
const PROGRESS_INTERVAL_MS = 400;
let activeStreams = new Set();

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function humanSpeed(bytesPerSec) {
  return `${formatBytes(bytesPerSec)}/s`;
}

function availableMemBytes(extraFree = 0) {
  try {
    return Math.max(0, os.freemem() - extraFree);
  } catch (_) {
    return 0;
  }
}

// Keeps one last-good stat cache so kill/restart cycles do not re-stat.
const statCache = new Map();
function fileSize(file) {
  if (statCache.has(file)) return statCache.get(file);
  try {
    const st = fs.statSync(file);
    const size = Number.isFinite(st.size) ? st.size : 0;
    statCache.set(file, size);
    return size;
  } catch (_) {
    return 0;
  }
}

function abortStreams() {
  for (const stream of activeStreams) {
    try {
      stream.emit("abort");
      stream.destroy();
    } catch (_) {}
  }
  activeStreams.clear();
}

/**
 * Warm `bytes` (or the whole file if bytes <= 0) from the start of `file`
 * into the OS page cache. Resolves `true` if the file was fully streamed,
 * `false` if it was skipped (missing, zero bytes, or aborted early).
 *
 * options:
 *  - bytes: number of bytes to read from the start (default: whole file)
 *  - onProgress(progress): called with { current, total, speed }
 *  - signal: AbortSignal; abort() stops and resolves false
 *  - mirror: lowercase name shown in messages (default: basename of file)
 */
function warmFile(file, options = {}) {
  return new Promise((resolve) => {
    const bytesWanted = Number(options.bytes) > 0 ? Number(options.bytes) : 0;
    const total = bytesWanted > 0 ? Math.min(bytesWanted, fileSize(file)) : fileSize(file);
    if (!file || total <= 0) return resolve(false);

    let stream = null;
    const cleanup = () => {
      activeStreams.delete(stream);
      if (stream) {
        stream.removeAllListeners();
        stream.on("error", () => {});
      }
      stream = null;
    };

    const signal = options.signal;
    const onAbort = () => {
      cleanup();
      resolve(false);
    };
    if (signal) {
      if (signal.aborted) return resolve(false);
      signal.addEventListener("abort", onAbort, { once: true });
    }

    let current = 0;
    let lastEmit = 0;
    let lastBytes = 0;
    const now = () => Date.now();

    stream = fs.createReadStream(file, { highWaterMark: CHUNK_SIZE, autoClose: true });
    activeStreams.add(stream);

    const emitProgress = (force) => {
      const t = now();
      if (!options.onProgress || (!force && t - lastEmit < PROGRESS_INTERVAL_MS)) return;
      const elapsed = (t - lastEmit || 1) / 1000;
      const speed = elapsed > 0 ? (current - lastBytes) / elapsed : 0;
      lastEmit = t;
      lastBytes = current;
      options.onProgress({ current, total, speed });
    };

    stream.on("data", (chunk) => {
      current += chunk.length;
      emitProgress(false);
    });
    stream.on("error", () => {
      cleanup();
      resolve(false);
    });
    stream.on("end", () => {
      emitProgress(true);
      cleanup();
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve(true);
    });
  });
}

/**
 * Helper: compute how much of a model file is worth pre-reading given the
 * magnitude of available RAM. We never want to evict the OS page cache for
 * something bigger than free memory, and we never want to read more than we
 * can afford while leaving ~1.5 GB headroom for the backend process itself.
 */
function warmBudgetForModel(file, opts = {}) {
  const total = fileSize(file);
  if (total <= 0) return { bytes: 0, full: false, total };
  const free = availableMemBytes(Number(opts.headroom) || 1536 * 1024 * 1024);
  const bytes = Math.max(0, free);
  const full = bytes >= total;
  return {
    bytes: full ? total : bytes,
    full,
    total,
  };
}

module.exports = {
  warmFile,
  warmBudgetForModel,
  availableMemBytes,
  abortStreams,
  formatBytes,
  humanSpeed,
};