"use strict";

const fs = require("fs");
const os = require("os");
const { spawnSync } = require("child_process");

let specCache = null;

function run(cmd, args, timeout = 2500) {
  try {
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout, stdio: "pipe" });
    return r.status === 0 ? String(r.stdout || "") : "";
  } catch (_) {
    return "";
  }
}

function gpuNames() {
  const names = [];
  try {
    const lspci = run("lspci", ["-nn"]);
    for (const line of lspci.split("\n")) {
      if (/vga|3d|display/i.test(line)) {
        const stripped = line.replace(/^\S+\s+/, "").trim();
        if (stripped) names.push(stripped);
      }
    }
  } catch (_) {}
  if (!names.length) {
    const smi = run("nvidia-smi", ["--query-gpu=name", "--format=csv,noheader"]);
    for (const line of smi.split("\n")) if (line.trim()) names.push(line.trim());
  }
  return names;
}

function gpuVendor() {
  const names = gpuNames().join(" ").toLowerCase();
  if (/nvidia/.test(names)) return "nvidia";
  if (/amd|radeon|advanced micro/.test(names)) return "amd";
  if (/intel/.test(names)) return "intel";
  if (fs.existsSync("/proc/driver/nvidia/gpus")) return "nvidia";
  return "";
}

function cpuName() {
  try {
    const info = fs.readFileSync("/proc/cpuinfo", "utf8");
    const m = info.match(/^model name\s*:\s*(.+)$/m);
    if (m) return m[1].trim();
  } catch (_) {}
  return os.cpus()?.[0]?.model || "Unknown CPU";
}

function osPrettyName() {
  try {
    const rel = fs.readFileSync("/etc/os-release", "utf8");
    const m = rel.match(/^PRETTY_NAME="?([^"\n]+)"?/m);
    if (m) return `${m[1]} (${os.release()})`;
  } catch (_) {}
  return `${os.type()} ${os.release()}`;
}

function getHardwareSpecs() {
  if (specCache) return specCache;
  const cpus = os.cpus() || [];
  specCache = {
    os_name: osPrettyName(),
    cpu_name: cpuName(),
    cpu_cores_physical: Math.max(1, Math.round(cpus.length / 2) || 1),
    cpu_cores_logical: cpus.length || 1,
    ram_total_gb: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
    gpu_name: gpuNames().join(" / ") || "Unavailable",
    gpu_vendor: gpuVendor() || "",
  };
  return specCache;
}

// ── live telemetry ──────────────────────────────────────────────────────────
let lastCpu = null;

function cpuUsage() {
  try {
    const stat = fs.readFileSync("/proc/stat", "utf8").split("\n")[0];
    const parts = stat.trim().split(/\s+/).slice(1).map(Number);
    const idle = parts[3] + (parts[4] || 0);
    const total = parts.reduce((a, b) => a + b, 0);
    if (!lastCpu) {
      lastCpu = { idle, total };
      return 0;
    }
    const dIdle = idle - lastCpu.idle;
    const dTotal = total - lastCpu.total;
    lastCpu = { idle, total };
    if (dTotal <= 0) return 0;
    return Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 1000) / 10));
  } catch (_) {
    return 0;
  }
}

let lastVram = { used: 0, total: 0 };

function vramInfo() {
  try {
    const smi = run("nvidia-smi", ["--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"]);
    if (smi.trim()) {
      let used = 0;
      let total = 0;
      for (const line of smi.trim().split("\n")) {
        const [u, t] = line.split(",").map((v) => Number(String(v).trim()));
        if (Number.isFinite(u)) used += u;
        if (Number.isFinite(t)) total += t;
      }
      lastVram = { used: used / 1024, total: total / 1024 };
    }
  } catch (_) {}
  try {
    const files = fs.existsSync("/sys/class/drm") ? fs.readdirSync("/sys/class/drm") : [];
    let used = 0;
    let total = 0;
    for (const name of files) {
      const base = `/sys/class/drm/${name}/device`;
      const read = (p) => {
        try { return Number(fs.readFileSync(`${base}/${p}`, "utf8").trim()); } catch (_) { return 0; }
      };
      const u = read("mem_info_vram_used");
      const t = read("mem_info_vram_total");
      if (t > 0) { used += u; total += t; }
    }
    if (total > 0) lastVram = { used: used / 1024 ** 3, total: total / 1024 ** 3 };
  } catch (_) {}
  return lastVram;
}

function getTelemetry() {
  let free = 0;
  try {
    const info = fs.readFileSync("/proc/meminfo", "utf8");
    const m = info.match(/^MemAvailable:\s+(\d+) kB/m);
    if (m) free = Number(m[1]) / 1024 / 1024;
  } catch (_) {}
  const total = os.totalmem() / 1024 ** 3;
  const used = Math.max(0, total - (free || os.freemem() / 1024 ** 3));
  const vram = vramInfo();
  return {
    cpu_usage: cpuUsage(),
    ram_used_gb: Math.round(used * 10) / 10,
    ram_total_gb: Math.round(total * 10) / 10,
    gpu_name: getHardwareSpecs().gpu_name,
    vram_used_gb: Math.round(vram.used * 10) / 10,
    vram_total_gb: Math.round(vram.total * 10) / 10,
  };
}

module.exports = { getHardwareSpecs, getTelemetry, gpuVendor, gpuNames, run };
