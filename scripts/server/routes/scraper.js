"use strict";

// Scraper surface: the image + video search APIs the App asks for.
// serve.cjs lost these when it was rewritten; this module mounts them again
// and keeps the code in one small file (search logic stays in scripts/search).

const fs = require("fs");
const path = require("path");
const http = require("http");
const https = require("https");

const { DIRS, readJsonFile, writeJsonFile, sendJson, fail } = require("../services/env");
const {
  searchImages,
  searchVideos,
  getImageSources,
  getVideoSources,
  resolveVideoUrl,
  searchImageSamples,
} = require("../../search/core");

const SETTINGS_FILE = path.join(DIRS.config, "scraper-settings.json");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

function readBody(req, limitBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) { reject(new Error("Request body too large")); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.length) return {};
  try { return JSON.parse(raw.toString("utf8")); } catch (_) { return {}; }
}

// ── Settings (per-provider on/off + weights + custom providers) ────────────
function loadSettings() {
  const saved = readJsonFile(SETTINGS_FILE, {}) || {};
  return {
    image: { providers: {}, customProviders: [], ...(saved.image || {}) },
    video: { providers: {}, customProviders: [], ...(saved.video || {}) },
  };
}

function saveSettings(kind, value) {
  const all = loadSettings();
  all[kind] = {
    providers: value.providers && typeof value.providers === "object" ? value.providers : {},
    customProviders: Array.isArray(value.customProviders) ? value.customProviders : [],
  };
  writeJsonFile(SETTINGS_FILE, all);
  return all[kind];
}

// ── Image results (normalise to what the app renders) ─────────────────────
function normalizeImage(item) {
  const url = item.imageUrl || item.url || "";
  return {
    url,
    thumbnail: item.thumbnail || url,
    title: item.title || "",
    width: item.width || 0,
    height: item.height || 0,
    provider: item.provider || "",
    category: item.category || "",
    referer: item.referer || "",
    isLocal: Boolean(item.isLocal),
  };
}

async function scrapeImage(req) {
  const body = await readJson(req);
  const query = String(body.query || "").trim();
  if (!query) return { ok: false, error: "Query is required." };
  const count = Math.max(1, Math.min(100, Number(body.count) || 20));
  try {
    const results = await searchImages(query, {
      count,
      type: String(body.type || ""),
      uncensored: body.uncensored !== false,
      category: String(body.category || ""),
      settings: loadSettings().image,
    });
    const images = (Array.isArray(results) ? results : []).map(normalizeImage).filter((img) => img.url);
    return {
      ok: true,
      images,
      total: images.length,
      sources: getImageSources(),
      note: images.length ? null : "No images found. Try a different query or check your internet connection.",
    };
  } catch (err) {
    return { ok: false, error: `Image search failed: ${err.message || err}` };
  }
}

async function scrapeVideo(req) {
  const body = await readJson(req);
  const query = String(body.query || "").trim();
  if (!query) return { ok: false, error: "Query is required." };
  const count = Math.max(1, Math.min(60, Number(body.count) || 12));
  try {
    const results = await searchVideos(query, count, String(body.type || ""), body.uncensored !== false, {
      settings: loadSettings().video,
    });
    const videos = (Array.isArray(results) ? results : []).filter((v) => v && v.videoUrl);
    return {
      ok: true,
      videos,
      total: videos.length,
      sources: getVideoSources(),
      note: videos.length ? null : "No videos found. Try a different query or check your internet connection.",
    };
  } catch (err) {
    return { ok: false, error: `Video search failed: ${err.message || err}` };
  }
}

async function webSample(req) {
  const body = await readJson(req);
  const prompt = String(body.prompt || "").trim();
  if (!prompt) return { ok: false, error: "Prompt is required." };
  try {
    const result = await searchImageSamples(prompt, {});
    return {
      ok: true,
      images: (result.images || []).map((img) => ({
        b64: img.b64,
        contentType: img.contentType,
        url: img.url,
        title: img.title || "",
        width: img.width || 0,
        height: img.height || 0,
      })),
      source: result.source || "none",
    };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

// ── Hotlink-bypassing proxy (images and videos share it) ──────────────────
function proxyMedia(req, res, url) {
  const target = url.searchParams.get("url") || "";
  const referer = url.searchParams.get("ref") || "";
  const download = url.searchParams.get("download") === "1";
  if (!/^https?:\/\//i.test(target)) return fail(res, 400, "A full http(s) URL is required.");

  let targetUrl;
  try { targetUrl = new URL(target); } catch (_) { return fail(res, 400, "Bad URL."); }
  const mod = targetUrl.protocol === "https:" ? https : http;
  const headers = {
    "User-Agent": UA,
    "Accept": "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": referer || `${targetUrl.origin}/`,
    "Cookie": "hasVisited=1; age_verif=1; disclaimeraccepted=true; isAdult=1",
  };
  if (req.headers.range) headers.Range = req.headers.range;

  const upstream = mod.get(targetUrl, { headers, timeout: 30000 }, (up) => {
    if (up.statusCode >= 300 && up.statusCode < 400 && up.headers.location) {
      up.resume();
      try {
        const next = new URL(up.headers.location, targetUrl).toString();
        const q = new URLSearchParams({ url: next, ref: referer });
        if (download) q.set("download", "1");
        return proxyMedia(req, res, new URL(`/api/video/proxy?${q}`, "http://127.0.0.1"));
      } catch (_) { return fail(res, 502, "Redirect failed."); }
    }
    if (up.statusCode >= 400) {
      up.resume();
      return fail(res, up.statusCode, `Source returned HTTP ${up.statusCode}.`);
    }
    const out = {
      "Content-Type": up.headers["content-type"] || "application/octet-stream",
      "Accept-Ranges": up.headers["accept-ranges"] || "bytes",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=3600",
    };
    if (up.headers["content-length"]) out["Content-Length"] = up.headers["content-length"];
    if (up.headers["content-range"]) out["Content-Range"] = up.headers["content-range"];
    if (download) {
      const name = path.basename(targetUrl.pathname) || "download";
      out["Content-Disposition"] = `attachment; filename="${name.replace(/["\\]/g, "")}"`;
    }
    res.writeHead(up.statusCode || 200, out);
    up.pipe(res);
  });
  upstream.on("timeout", () => upstream.destroy(new Error("Source timed out")));
  upstream.on("error", (err) => {
    if (!res.headersSent) fail(res, 502, `Could not fetch the file: ${err.message}`);
    else res.end();
  });
}

// ── Save a scraped video into app/video-outputs ───────────────────────────
function downloadToFile(target, dest, referer = "") {
  return new Promise((resolve, reject) => {
    let targetUrl;
    try { targetUrl = new URL(target); } catch (_) { return reject(new Error("Bad URL.")); }
    const mod = targetUrl.protocol === "https:" ? https : http;
    const req = mod.get(targetUrl, {
      timeout: 120000,
      headers: { "User-Agent": UA, "Accept": "*/*", "Referer": referer || `${targetUrl.origin}/` },
    }, (up) => {
      if (up.statusCode >= 300 && up.statusCode < 400 && up.headers.location) {
        up.resume();
        return downloadToFile(new URL(up.headers.location, targetUrl).toString(), dest, referer).then(resolve, reject);
      }
      if (up.statusCode >= 400) {
        up.resume();
        return reject(new Error(`Source returned HTTP ${up.statusCode}.`));
      }
      const part = `${dest}.part`;
      const out = fs.createWriteStream(part);
      let bytes = 0;
      up.on("data", (chunk) => { bytes += chunk.length; });
      up.pipe(out);
      out.on("finish", () => {
        try { fs.renameSync(part, dest); } catch (_) {}
        resolve({ bytes, contentType: up.headers["content-type"] || "" });
      });
      out.on("error", (err) => { try { fs.unlinkSync(part); } catch (_) {} reject(err); });
    });
    req.on("timeout", () => req.destroy(new Error("Download timed out")));
    req.on("error", reject);
  });
}

async function saveScraped(req) {
  const body = await readJson(req);
  const url = String(body.url || "").trim();
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: "A full video URL is required." };
  const extMatch = String(url).split("?")[0].match(/\.(mp4|webm|ogv|mov|m4v|mkv)$/i);
  const ext = (extMatch ? extMatch[1] : "mp4").toLowerCase();
  const base = String(body.title || "scraped-video")
    .replace(/[^\w\-. ]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "scraped-video";
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `${base}-${stamp}.${ext}`;
  const dest = path.join(DIRS.videoOutputs, filename);
  fs.mkdirSync(DIRS.videoOutputs, { recursive: true });
  try {
    const info = await downloadToFile(url, dest, String(body.referer || ""));
    return {
      ok: true,
      output: {
        filename,
        url: `/video-outputs/${encodeURIComponent(filename)}`,
        size: info.bytes,
        title: body.title || filename,
        source: url,
        savedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    try { if (fs.existsSync(dest)) fs.unlinkSync(dest); } catch (_) {}
    return { ok: false, error: `Could not save the video: ${err.message || err}` };
  }
}

// ── Router ────────────────────────────────────────────────────────────────
const ROUTES = [
  ["POST", "/api/image/scraper", scrapeImage],
  ["GET", "/api/image/sources", () => ({ ok: true, ...getImageSources() })],
  ["POST", "/api/image/web-sample", webSample],
  ["GET", "/api/image-scraper-settings", () => ({ ok: true, settings: loadSettings().image })],
  ["POST", "/api/image-scraper-settings", async (req) => ({ ok: true, settings: saveSettings("image", await readJson(req)) })],
  ["POST", "/api/video/scraper", scrapeVideo],
  ["GET", "/api/video/sources", () => ({ ok: true, ...getVideoSources() })],
  ["GET", "/api/video-scraper-settings", () => ({ ok: true, settings: loadSettings().video })],
  ["POST", "/api/video-scraper-settings", async (req) => ({ ok: true, settings: saveSettings("video", await readJson(req)) })],
  ["GET", "/api/video/resolve", async (req, res, url) => {
    const resolved = await resolveVideoUrl(url.searchParams.get("url") || "");
    return { ok: Boolean(resolved), resolved: resolved || null };
  }],
  ["POST", "/api/video/save-scraped", saveScraped],
];

async function handle(req, res) {
  let url;
  try { url = new URL(String(req.url || ""), "http://127.0.0.1"); } catch (_) { return false; }
  const pathname = url.pathname;

  if (pathname === "/api/video/proxy" && req.method === "GET") {
    proxyMedia(req, res, url);
    return true;
  }

  const hit = ROUTES.find(([method, p]) => method === req.method && p === pathname);
  if (!hit) return false;

  try {
    const body = await hit[2](req, res, url);
    if (body !== undefined && !res.writableEnded) sendJson(res, 200, body);
  } catch (err) {
    console.error(`  [${pathname}] failed:`, err.message || err);
    if (!res.headersSent) fail(res, err.status || 500, err.message || String(err));
  }
  return true;
}

module.exports = { handle };
