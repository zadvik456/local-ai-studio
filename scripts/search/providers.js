const https = require("https");
const http = require("http");
const fs = require("fs");
const path = require("path");

const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
];

let uaIndex = 0;
function nextUA() {
  const ua = USER_AGENTS[uaIndex % USER_AGENTS.length];
  uaIndex++;
  return ua;
}

function makeHeaders(extra = {}) {
  return Object.assign({
    "User-Agent": nextUA(),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Cache-Control": "no-cache",
  }, extra);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

const NOT_REAL_TAGS = new Set([
  "anime", "cartoon", "furry", "anthro", "ai_generated", "ai_generation", "ai-generated",
  "3d", "3d_render", "2d", "cgi", "computer_generated", "digital_media_", "digital_media",
  "traditional_media", "vector", "illustration", "drawn", "sketch", "painting",
  "manga", "comic", "toon", "screenshot", "pixel_art", "chibi", "kawaii",
  "animated", "rendering", "low_resolution", "ai", "futanari",
  "canine", "wolf", "fox", "feline", "dragon", "mythological",
  "kemono", "neko", "inukai", "species", "nonhuman",
  "fantasy", "video_game", "game_cg", "game_", "cosplay",
  "feral", "scalie", "griffin", "gryphon", "equine",
]);

function isRealPhoto(tags) {
  if (!tags) return true;
  const tagList = tags.toLowerCase().split(/\s+/);
  return !tagList.some(t => NOT_REAL_TAGS.has(t));
}

// Title/URL keyword guard used whenever the style box is BLANK (real mode).
// Booru items also carry a raw `tags` string (checked via isRealPhoto); this
// regex covers free-text titles/URLs from tube sites etc. where a hentai or
// cartoon clip would otherwise leak into a "real content" search.
const ANIME_TITLE_RE = /(^|[\s\-_\/:.,;!?])(anime|hentai|futanari|futa|doujin|yaoi|yuri|ecchi|waifu|chibi|kemono|cartoon|toon|drawn|drawing|manga|comic|sketch|illustrat(?:e|ion|ed)?|pixel.?art|animated|rule34|safebooru|gelbooru|danbooru|konachan|yande|2d|3d|cg)(?:$|[\s\-_\/:.,;!?]|[A-Z])/i;

function isDrawnOrAnime(item) {
  // Booru posts carry a real tag list — veto drawn/anime tags outright.
  const tags = String((item && item.tags) || "");
  if (tags) {
    const tagList = tags.toLowerCase().split(/\s+/);
    if (tagList.some((t) => NOT_REAL_TAGS.has(t))) return true;
  }
  const text = (
    String((item && item.title) || "") + " " +
    String((item && (item.imageUrl || item.videoUrl || "")) || "")
  ).toLowerCase();
  return ANIME_TITLE_RE.test(text);
}

function fetchJson(url, timeoutMs = 15000, redirects = 0) {
  return new Promise((resolve, reject) => {
    const isHttps = url.startsWith("https");
    const mod = isHttps ? https : http;
    const req = mod.get(url, { headers: makeHeaders(), timeout: timeoutMs }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 4) { reject(new Error("Too many redirects")); return; }
        resolve(fetchJson(new URL(res.headers.location, url).toString(), timeoutMs, redirects + 1));
        return;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; if (body.length > 5_000_000) req.destroy(new Error("Too large")); });
      res.on("end", () => {
        try { resolve(JSON.parse(body)); }
        catch (e) { reject(new Error("Invalid JSON")); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("Timed out")));
    req.on("error", reject);
  });
}

// Tube sites frequently serve real search pages with an HTTP 4xx/5xx status
// (tube8, porn300, youjizz, tnaflix all return 404-with-content). strict
// fetchHtml rejects those, so the source silently returns nothing. This
// lenient variant accepts any non-empty body, follows redirects, and sends a
// small age-gate cookie so interstitials that require a first-visit cookie
// don't blank the source. Empty bodies / real network failures still reject.
function fetchHtmlLenient(url, timeoutMs = 15000, redirects = 0) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https") ? https : http;
    const headers = makeHeaders();
    headers.Cookie = "hasVisited=1; age_verif=1; disclaimeraccepted=true; isAdult=1";
    const req = mod.get(url, { headers, timeout: timeoutMs }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 4) { reject(new Error("Too many redirects")); return; }
        resolve(fetchHtmlLenient(new URL(res.headers.location, url).toString(), timeoutMs, redirects + 1));
        return;
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; if (body.length > 2_000_000) req.destroy(new Error("Too large")); });
      res.on("end", () => {
        if (!body.trim()) reject(new Error(`HTTP ${res.statusCode} (empty body)`));
        else resolve(body);
      });
    });
    req.on("timeout", () => req.destroy(new Error("Timed out")));
    req.on("error", reject);
  });
}

function fetchHtml(url, timeoutMs = 15000, redirects = 0) {
  return new Promise((resolve, reject) => {
    const isHttps = url.startsWith("https");
    const mod = isHttps ? https : http;
    const req = mod.get(url, {
      headers: {
        "User-Agent": nextUA(),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      timeout: timeoutMs,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 4) { reject(new Error("Too many redirects")); return; }
        resolve(fetchHtml(new URL(res.headers.location, url).toString(), timeoutMs, redirects + 1));
        return;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; if (body.length > 2_000_000) req.destroy(new Error("Too large")); });
      res.on("end", () => resolve(body));
    });
    req.on("timeout", () => req.destroy(new Error("Timed out")));
    req.on("error", reject);
  });
}

function requestUrlPost(url, postData, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const isHttps = url.startsWith("https");
    const mod = isHttps ? https : http;
    const urlObj = new URL(url);
    const dataStr = typeof postData === "string" ? postData : new URLSearchParams(postData).toString();
    const options = {
      hostname: urlObj.hostname,
      port: urlObj.port || (isHttps ? 443 : 80),
      method: "POST",
      path: urlObj.pathname + urlObj.search,
      headers: {
        "User-Agent": nextUA(),
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": Buffer.byteLength(dataStr),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      timeout: timeoutMs,
    };
    const req = mod.request(options, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; if (body.length > 2_000_000) req.destroy(new Error("Too large")); });
      res.on("end", () => resolve(body));
    });
    req.on("timeout", () => req.destroy(new Error("Timed out")));
    req.on("error", reject);
    req.write(dataStr);
    req.end();
  });
}

// ═══════════════════════════════════════════════════════════════════
//  PRIMARY: Openverse API  (free, no API key, JSON, fast)
// ═══════════════════════════════════════════════════════════════════
async function searchOpenverse(query, count = 20) {
  const perPage = Math.min(count, 50);
  const url = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query.trim())}&page_size=${perPage}&page=1&include_sensitive_results=true`;
  try {
    const json = await fetchJson(url, 6000);
    const results = json.results || [];
    return results.map(r => ({
      imageUrl: r.url || "",
      thumbnail: r.thumbnail || "",
      title: r.title || "",
      url: r.url || "",
      width: r.width || 0,
      height: r.height || 0,
      provider: "openverse",
    })).filter(r => r.imageUrl).slice(0, count);
  } catch (err) {
    return [];
  }
}

// ═══════════════════════════════════════════════════════════════════
//  BING IMAGE SEARCH (with SafeSearch OFF, uncensored adult content)
// ═══════════════════════════════════════════════════════════════════

// URL blacklist: filter out login pages, captchas, Pinterest, and other garbage
const BING_URL_BLACKLIST = [
  "pinterest.com", "pimg.com", "pinimg.com", "pin.it",
  "login", "signin", "sign-in", "sign_up", "signup",
  "captcha", "recaptcha",
  "secure", "accounts",
  "google.com/sorry", "google.com/account",
  "microsoft.com/login", "live.com/login",
  "facebook.com/login", "facebook.com/signup",
  "instagram.com/accounts",
  "twitter.com/login", "x.com/login",
  "reddit.com/login",
  "tumblr.com/login",
  "imgur.com/login",
  "error", "blocked", "unauthorized", "forbidden",
  "register", "welcome",
  ".gov/", ".mil/"
];

function isBlacklistedUrl(url) {
  const lower = url.toLowerCase();
  return BING_URL_BLACKLIST.some(pattern => lower.includes(pattern));
}
function parseBingImages(html, limit) {
  const results = [];
  const seen = new Set();
  const iuscRegex = /<a[^>]+class="[^"]*iusc[^"]*"[^>]+m="([^"]+)"[^>]*>/gi;
  let m;
  while ((m = iuscRegex.exec(html)) && results.length < limit) {
    try {
      const data = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'"));
      const imgUrl = data.murl || data.imgurl || "";
      const title = data.t || "";
      if (imgUrl && imgUrl.startsWith("http") && !seen.has(imgUrl) && !isBlacklistedUrl(imgUrl)) {
        seen.add(imgUrl);
        results.push({ imageUrl: imgUrl, thumbnail: data.turl || "", title, url: data.purl || "", width: parseInt(data.w) || 0, height: parseInt(data.h) || 0, provider: "bing" });
      }
    } catch (_) {}
  }
  if (results.length === 0) {
    const imgRegex = /<img[^>]+src="(https?:\/\/[^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"[^>]*alt="([^"]*)"[^>]*>/gi;
    while ((m = imgRegex.exec(html)) && results.length < limit) {
      const imgUrl = m[1].replace(/&amp;/g, "&");
      const title = m[2] || "";
      if (imgUrl && !seen.has(imgUrl) && !isBlacklistedUrl(imgUrl)) { seen.add(imgUrl); results.push({ imageUrl: imgUrl, thumbnail: "", title, url: "", width: 0, height: 0, provider: "bing-fallback" }); }
    }
  }
  return results;
}

async function searchBingImages(query, count = 20, uncensored = true) {
  let results = [];
  let first = 0;
  const maxPages = 2;
  const safeSearch = uncensored ? "off" : "strict";
  for (let page = 0; page < maxPages && results.length < count; page++) {
    const url = `https://www.bing.com/images/search?q=${encodeURIComponent(query.trim())}&form=IRTRRS&first=${first}&adlt=${safeSearch}`;
    try {
      const html = await fetchHtml(url, 8000);
      const batch = parseBingImages(html, count - results.length);
      for (const item of batch) {
        if (results.length >= count) break;
        if (!results.some(r => r.imageUrl === item.imageUrl)) results.push(item);
      }
      if (batch.length < 3) break;
      first += batch.length;
    } catch (err) {
      break;
    }
  }
  return results;
}

// ═══════════════════════════════════════════════════════════════════
//  RULE34: General-purpose booru (API, no auth)
//  Has ALL content types — real, anime, cartoon, etc.
//  Type box controls what gets returned:
//    blank  → no additional filter (returns everything)
//    text   → used as tag filter
// ═══════════════════════════════════════════════════════════════════
async function searchRule34(query, count = 20) {
  const limit = Math.min(count, 50);
  const url = `https://api.rule34.xxx/index.php?page=dapi&s=post&q=index&json=1&tags=${encodeURIComponent(query)}&limit=${limit}`;
  try {
    const json = await fetchJson(url, 8000);
    if (!Array.isArray(json) || json.length === 0) return [];
    const results = json.slice(0, count).map(p => ({
      imageUrl: p.file_url || p.sample_url || "",
      thumbnail: p.preview_url || "",
      title: (p.tags || "").split(" ").slice(0, 5).join(" ") || "rule34",
      url: p.file_url || "",
      width: parseInt(p.width) || 0,
      height: parseInt(p.height) || 0,
      provider: "rule34",
    })).filter(r => r.imageUrl);
    return results;
  } catch (err) {
    return [];
  }
}

// ═══════════════════════════════════════════════════════════════════
//  REALBOORU: Uncensored real-image booru (Danbooru-style API + HTML fallback)
//  Exclusively real adult content — no anime, no cartoons, no AI. The JSON API
//  is frequently turned off (it returns an XML "offline" payload), so when it
//  fails/parses as XML we fall back to the HTML post-list page and rebuild the
//  full-size image URL from the thumbnail path.
// ═══════════════════════════════════════════════════════════════════
async function searchRealbooru(query, count = 20) {
  const limit = Math.min(count, 50);
  const exclude = "-anime -cartoon -furry -anthro -ai_generated -ai_generation -ai-generated -3d -3d_render -2d -cgi -digital_media -traditional_media -vector -illustration -drawn -sketch -painting -manga -comic -toon -pixel_art -chibi -rendering -ai -futanari";
  const url = `https://realbooru.com/index.php?page=dapi&s=post&q=index&json=1&tags=${encodeURIComponent(query + " " + exclude)}&limit=${limit}`;
  try {
    const json = await fetchJson(url, 8000);
    if (Array.isArray(json) && json.length > 0) {
      const results = json.filter(p => isRealPhoto(p.tags)).slice(0, count).map(p => ({
        imageUrl: p.file_url || p.sample_url || "",
        thumbnail: p.preview_url || "",
        title: (p.tags || "").split(" ").slice(0, 5).join(" ") || "realbooru",
        tags: p.tags || "",
        url: p.file_url || "",
        width: parseInt(p.width) || 0,
        height: parseInt(p.height) || 0,
        provider: "realbooru",
        category: "uncensored",
        referer: "https://realbooru.com/",
      })).filter(r => r.imageUrl);
      if (results.length > 0) return results;
    }
  } catch (err) { /* fall through to HTML */ }

  // HTML fallback: scrape the post-list page thumbnails, then map each
  // thumbnail_<hash>.jpg to its full-size /images/<d1>/<d2>/<hash>.jpg twin.
  const listUrl = `https://realbooru.com/index.php?page=post&s=list&tags=${encodeURIComponent(query + " " + exclude)}`;
  try {
    const html = await fetchHtml(listUrl, 8000);
    const out = [];
    const seen = new Set();
    const thumbRe = /src="https:\/\/realbooru\.com\/thumbnails\/([0-9a-f]{2})\/([0-9a-f]{2})\/thumbnail_([0-9a-f]+)\.([a-z0-9]+)"/gi;
    let m;
    while ((m = thumbRe.exec(html)) && out.length < count) {
      if (seen.has(m[3])) continue;
      seen.add(m[3]);
      const full = `https://realbooru.com/images/${m[1]}/${m[2]}/${m[3]}.${m[4]}`;
      out.push({
        imageUrl: full,
        thumbnail: `https://realbooru.com/thumbnails/${m[1]}/${m[2]}/thumbnail_${m[3]}.${m[4]}`,
        title: `realbooru ${query}`,
        url: full,
        width: 0, height: 0,
        provider: "realbooru",
        category: "uncensored",
        referer: "https://realbooru.com/",
      });
    }
    return out;
  } catch (err) {
    return [];
  }
}

// ═══════════════════════════════════════════════════════════════════
//  PORNPICS: Real adult image gallery scraper
//  Pornpics.com has high-quality uncensored photos via simple HTML.
//  Uses data-src for thumbnails that work as-is from CDN.
// ═══════════════════════════════════════════════════════════════════
function parsePornpicsImages(html, limit) {
  const results = [];
  const seen = new Set();
  // data-src contains CDN image URLs that work directly
  const imgRe = /<img[^>]+data-src="(https?:\/\/[^"]+)"[^>]*alt="([^"]*)"[^>]*>/gi;
  let m;
  while ((m = imgRe.exec(html)) && results.length < limit) {
    const imgUrl = m[1].replace(/&amp;/g, "&");
    const title = m[2] || "";
    if (imgUrl && !seen.has(imgUrl) && !isBlacklistedUrl(imgUrl)) {
      // data-src URLs from cdni.pornpics.com work directly; no path munging needed
      seen.add(imgUrl);
      results.push({ imageUrl: imgUrl, thumbnail: imgUrl, title: title || "pornpics", url: imgUrl, width: 0, height: 0, provider: "pornpics" });
    }
  }
  if (results.length < limit) {
    // Fallback: look for regular img src (non-lazy-loaded images)
    const fallbackRe = /<img[^>]+src="(https?:\/\/[^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"[^>]*alt="([^"]*)"[^>]*>/gi;
    while ((m = fallbackRe.exec(html)) && results.length < limit) {
      const imgUrl = m[1].replace(/&amp;/g, "&");
      const title = m[2] || "";
      if (imgUrl && !seen.has(imgUrl) && !isBlacklistedUrl(imgUrl) && !imgUrl.includes("pixel") && !imgUrl.includes("blank.gif")) {
        seen.add(imgUrl);
        results.push({ imageUrl: imgUrl, thumbnail: imgUrl, title: title || "pornpics", url: imgUrl, width: 0, height: 0, provider: "pornpics" });
      }
    }
  }
  return results;
}

async function searchPornpics(query, count = 20) {
  const url = `https://www.pornpics.com/search/?q=${encodeURIComponent(query.trim())}`;
  try {
    const html = await fetchHtml(url, 8000);
    return parsePornpicsImages(html, count).slice(0, count);
  } catch (err) {
    return [];
  }
}

// ═══════════════════════════════════════════════════════════════════
//  THUMBZILLA: Real uncensored photo galleries (Thumbzilla search HTML)
//  CDN thumbnails work directly, so results are immediately playable.
// ═══════════════════════════════════════════════════════════════════
async function searchThumbzilla(query, count = 20) {
  const url = `https://www.thumbzilla.com/search/${encodeURIComponent(query.trim())}/`;
  try {
    const html = await fetchHtml(url, 8000);
    const results = [];
    const seen = new Set();
    const imgRe = /<img[^>]+data-src="(https?:\/\/[^"]+\.(?:jpe?g|png|webp)[^"]*)"[^>]*alt="([^"]*)"/gi;
    let m;
    while ((m = imgRe.exec(html)) && results.length < count) {
      const imgUrl = m[1].replace(/&amp;/g, "&");
      if (!/blank|pixel|spacer|placeholder|logo|icon/i.test(imgUrl) && !seen.has(imgUrl)) {
        seen.add(imgUrl);
        results.push({
          imageUrl: imgUrl,
          thumbnail: imgUrl,
          title: m[2] || "Thumbzilla gallery",
          url: imgUrl,
          width: 0, height: 0,
          provider: "thumbzilla",
          category: "uncensored",
          isLocal: false,
        });
      }
    }
    return results;
  } catch (_) {
    return [];
  }
}

// ═══════════════════════════════════════════════════════════════════
//  WIKIMEDIA COMMONS (normal/censored bucket) — Commons image search API.
// ═══════════════════════════════════════════════════════════════════
async function searchWikimediaImages(query, count = 20) {
  const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query.trim())}&gsrnamespace=6&gsrlimit=${Math.min(count, 40)}&prop=imageinfo&iiprop=url|size|mime&format=json&origin=*`;
  try {
    const json = await fetchJson(url, 8000);
    const pages = (json && json.query && json.query.pages) || {};
    const out = [];
    for (const p of Object.values(pages)) {
      const ii = p.imageinfo && p.imageinfo[0];
      if (!ii || !ii.url) continue;
      if (!/^image\/(jpeg|png|webp|gif)$/i.test(ii.mime || "")) continue;
      out.push({
        imageUrl: ii.url,
        thumbnail: ii.thumburl || ii.url,
        title: p.title || "",
        url: ii.descriptionurl || ii.url,
        width: parseInt(ii.width) || 0,
        height: parseInt(ii.height) || 0,
        provider: "wikimedia-images",
        isLocal: false,
      });
    }
    return out.slice(0, count);
  } catch (_) {
    return [];
  }
}

// ═══════════════════════════════════════════════════════════════════
//  LOCAL VENTOY FILE SEARCH (supplementary)
// ═══════════════════════════════════════════════════════════════════
const VENTOY_BASE = process.cwd();

function searchLocalFiles(query, maxResults) {
  const results = [];
  const queryLower = query.toLowerCase();
  const searchDirs = [
    path.join(VENTOY_BASE, "app", "models"),
    path.join(VENTOY_BASE, "app", "outputs"),
    path.join(VENTOY_BASE, "app", "llm-models"),
    path.join(VENTOY_BASE, "app", "speech-models"),
    path.join(VENTOY_BASE, "app", "tts-outputs"),
  ];
  const exts = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"]);
  const words = queryLower.split(/\s+/).filter(Boolean);

  function walk(dir) {
    if (results.length >= maxResults) return;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const e of entries) {
        if (results.length >= maxResults) return;
        if (e.name.startsWith(".")) continue;
        const fp = path.join(dir, e.name);
        if (e.isDirectory()) { walk(fp); }
        else if (e.isFile() && exts.has(path.extname(e.name).toLowerCase())) {
          if (words.every(w => e.name.toLowerCase().includes(w))) {
            results.push({ imageUrl: fp, title: e.name, url: fp, width: 0, height: 0, provider: "local", isLocal: true });
          }
        }
      }
    } catch (_) {}
  }
  for (const d of searchDirs) { if (fs.existsSync(d)) walk(d); }
  return results;
}

// ═══════════════════════════════════════════════════════════════════
//  UNIFIED: Query sources in PARALLEL based on uncensored + type
//  uncensored=OFF          : Bing + Openverse (safe web)
//  uncensored=ON + blank   : Realbooru + Pornpics (real only)
//  uncensored=ON + text    : Realbooru + Pornpics + Rule34 (type controls content)
// ═══════════════════════════════════════════════════════════════════

// Medical/scientific keyword exclusion — filters out results that contain
// these terms in their URL/title/tags, preventing anatomical diagrams
// from showing up for adult search terms like "dick", "pussy", etc.
const MEDICAL_EXCLUDE_KEYWORDS = [
  "anatomy", "anatomical", "medical", "diagram", "illustration",
  "clipart", "stock photo", "shutterstock", "gettyimages",
  "istockphoto", "dreamstime", "123rf", "depositphotos",
  "vector", "svg", "icon", "clip art", "clip-art",
  "diagram", "schematic", "cross-section", "sectional",
  "textbook", "encyclopedia", "wikipedia", "wikimedia",
  "healthline", "webmd", "mayoclinic", "medline",
  "gray's", "gray_s", "grays", "grays_",
  "scientific", "biology", "biological",
];

function isMedicalOrStockResult(item) {
  const text = ((item.title || "") + " " + (item.imageUrl || "") + " " + (item.url || "")).toLowerCase();
  return MEDICAL_EXCLUDE_KEYWORDS.some(kw => text.includes(kw));
}

// Strong filter to strip any non-real content from results
function isRealContent(item) {
  const text = ((item.title || "") + " " + (item.url || "")).toLowerCase();
  return !NOT_REAL_TAGS.has(text.split(/\s+/).find(w => NOT_REAL_TAGS.has(w)) || "") &&
    !NOT_REAL_TAGS.has("_" + text.split(/[\/\s-_]/).find(w => NOT_REAL_TAGS.has(w) || false));
}

// ═══════════════════════════════════════════════════════════════════
//  CUSTOM PROVIDER — generic HTML image scraper for user-specified URLs
//  The user provides a search URL template (e.g. "https://example.com/search?q={q}")
//  or a direct page URL. We fetch the HTML and extract <img> src attributes.
// ═══════════════════════════════════════════════════════════════════
async function searchCustomProvider(provider, query, limit) {
  const urlTemplate = String(provider.url || "").trim();
  if (!urlTemplate) return [];
  // Build the search URL: support {q} placeholder, otherwise append query as param
  let searchUrl;
  if (urlTemplate.includes("{q}")) {
    searchUrl = urlTemplate.replace(/\{q\}/g, encodeURIComponent(query));
  } else if (urlTemplate.includes("?")) {
    searchUrl = urlTemplate + "&q=" + encodeURIComponent(query);
  } else {
    searchUrl = urlTemplate + "?q=" + encodeURIComponent(query);
  }
  const html = await fetchHtmlLenient(searchUrl, 12000).catch(() => "");
  if (!html) return [];
  // Extract images from the HTML
  const imgRe = /<img[^>]+(?:data-src|src)="(https?:[^"]+\.(?:jpe?g|png|webp|gif|avif)[^"]*)"/gi;
  const results = [];
  const seen = new Set();
  let m;
  while ((m = imgRe.exec(html)) && results.length < limit) {
    const imageUrl = m[1].replace(/&amp;/g, "&");
    if (seen.has(imageUrl)) continue;
    if (/blank|pixel|spacer|placeholder|logo|icon|avatar|sprite/i.test(imageUrl)) continue;
    seen.add(imageUrl);
    results.push({
      imageUrl,
      thumbnail: imageUrl,
      title: query,
      url: searchUrl,
      width: 0,
      height: 0,
      provider: provider.name || "custom",
      category: provider.category || "normal",
    });
  }
  return results;
}

// ═══════════════════════════════════════════════════════════════════
//  IMAGE SCRAPER (All / Uncensored / Normal) — source catalog lives below
//  next to BOORU_SOURCES so the booru list is defined before it's referenced.
// ═══════════════════════════════════════════════════════════════════
async function searchImages(query, options = {}) {
  const count = Math.max(1, Number(options.count) || 20);
  const type = String(options.type || "").trim();
  const uncensored = Boolean(options.uncensored);
  const rawCat = String(options.category || "").trim();
  const cat = rawCat === "uncensored" || rawCat === "normal" ? rawCat : "";
  const hasType = type.length > 0;
  const searchQuery = query + (hasType ? " " + type : "");
  // Blank style box = real content. Anime/drawn sources only opt in when the
  // style box asks for anime-style content.
  const animeMode = styleWantsAnime(type);
  // Ask each source for enough to cover the full count once dedup + filters
  // run, so the caller actually gets the count they asked for.
  const needed = Math.min(Math.max(count * 5, count + 40), 160);

  // Scraper settings: per-provider enable/disable + custom providers
  const scraperSettings = options.settings || {};
  const providerConfigs = scraperSettings.providers || {};
  const customProviders = Array.isArray(scraperSettings.customProviders) ? scraperSettings.customProviders : [];

  // Helper: is this provider enabled? (default true if no config exists)
  const isEnabled = (id) => {
    const cfg = providerConfigs[id];
    return !cfg || cfg.enabled !== false;
  };

  // Build the adapter list for the selected category. Real uncensored sources
  // (realbooru, pornpics, thumbzilla, real-state boorus) are ranked first;
  // Bing is demoted to bottom because even adlt=off over-filters in many
  // regions. Drawn/anime boorus only opt in when the style box asks for them.
  const jobs = []; // { fn, label, category, priority }
  const addJob = (fn, label, category, priority) => jobs.push({ fn, label, category, priority });

  if (!cat || cat === "uncensored") {
    if (isEnabled("realbooru")) addJob(() => searchRealbooru(searchQuery, needed).catch(() => []), "realbooru-real", "uncensored", 0);
    if (isEnabled("thumbzilla")) addJob(() => searchThumbzilla(searchQuery, needed).catch(() => []), "thumbzilla-real", "uncensored", 0);
    if (isEnabled("pornpics")) addJob(() => searchPornpics(searchQuery, needed).catch(() => []), "pornpics-real", "uncensored", 0);
    for (const s of IMAGE_BOORU_SOURCES) {
      if (s.category !== "uncensored") continue;
      if (!animeMode && isDrawnAnimeSource(s.id)) continue; // real default: no anime/drawn boorus
      if (isEnabled(s.id)) addJob(() => searchBooruImages(s, searchQuery, needed).catch(() => []), s.id, "uncensored", 1);
    }
    for (const s of IMAGE_TUBE_SOURCES) {
      if (isEnabled(`img-${s.id}`)) addJob(() => searchTubeImages(s, searchQuery, needed).catch(() => []), `img-${s.id}`, "uncensored", 1);
    }
    // Bing last — only tops up in "All sources" mode. In the strict Uncensored
    // tab it's skipped entirely (even adlt=off over-filters in many regions and
    // post-processing strips it anyway), keeping that tab truly-uncensored only.
    if (!cat && isEnabled("bing")) addJob(() => searchBingImages(searchQuery, needed, true), "bing-uncensored", "uncensored", 2);
  }
  if (!cat || cat === "normal") {
    if (isEnabled("bing")) addJob(() => searchBingImages(searchQuery, needed, false), "bing-normal", "normal", 3);
    if (isEnabled("openverse")) addJob(() => searchOpenverse(searchQuery, needed), "openverse", "normal", 3);
    if (isEnabled("wikimedia-images")) addJob(() => searchWikimediaImages(searchQuery, needed).catch(() => []), "wikimedia", "normal", 3);
    if (isEnabled("local")) addJob(() => Promise.resolve(searchLocalFiles(searchQuery, needed)), "local", "normal", 3);
    for (const s of IMAGE_BOORU_SOURCES) {
      if (s.category !== "normal") continue;
      if (!animeMode && isDrawnAnimeSource(s.id)) continue;
      if (isEnabled(s.id)) addJob(() => searchBooruImages(s, searchQuery, needed).catch(() => []), s.id, "normal", 3);
    }
  }

  // Custom providers — generic HTML image scraping from user-specified URLs
  for (const cp of customProviders) {
    if (!cp.url || !cp.name) continue;
    if (!cat || cp.category === cat) {
      const cpId = cp.id || `custom-${cp.name}`;
      addJob(() => searchCustomProvider(cp, searchQuery, needed).catch(() => []), cpId, cp.category || "normal", 3);
    }
  }

  // Fan out in parallel and wait until EVERY source has answered (or the hard
  // deadline) so the final merge sees all of them — then interleave uncensored
  // real sources first so a single fast site can't dominate or under-fill.
  const deadlineMs = Number(options.timeoutMs) || 25000;
  const raw = new Array(jobs.length).fill([]);

  await new Promise((resolve) => {
    let settled = 0;
    let resolved = false;
    const finishNow = () => { if (!resolved) { resolved = true; clearTimeout(timer); resolve(); } };
    const timer = setTimeout(finishNow, deadlineMs);
    jobs.forEach((job, i) => {
      Promise.resolve(job.fn())
        .then((items) => { raw[i] = Array.isArray(items) ? items : []; })
        .catch(() => { raw[i] = []; })
        .finally(() => {
          settled += 1;
          if (settled >= jobs.length) finishNow();
        });
    });
  });

  // Build the final list using weighted quotas from provider weights.
  // Each provider gets a share of the total count proportional to its weight.
  const merged = [];
  const seen = new Set();

  // Calculate quotas per provider based on weights (total weight = 100)
  const totalWeight = jobs.reduce((sum, job) => sum + (providerConfigs[job.label]?.weight ?? 50), 0);
  const quotas = jobs.map((job) => {
    const w = providerConfigs[job.label]?.weight ?? 50;
    return Math.round((w / (totalWeight || 1)) * count);
  });
  // Distribute any rounding remainder to the highest-priority providers
  let quotaSum = quotas.reduce((a, b) => a + b, 0);
  let qi = 0;
  while (quotaSum < count && qi < jobs.length) { quotas[qi]++; quotaSum++; qi++; }
  while (quotaSum > count && qi < jobs.length) { if (quotas[qi] > 0) { quotas[qi]--; quotaSum--; } qi++; }

  // Fill each provider up to its quota
  for (let j = 0; j < jobs.length; j++) {
    const job = jobs[j];
    const quota = quotas[j];
    if (quota <= 0) continue;
    const items = raw[j] || [];
    let taken = 0;
    for (const item of items) {
      if (taken >= quota) break;
      if (!item || !item.imageUrl || seen.has(item.imageUrl) || isMedicalOrStockResult(item)) continue;
      if (!animeMode && isDrawnOrAnime(item)) continue;
      if (cat === "uncensored" && IMAGE_NORMAL_PROVIDERS.has(String(item.provider || "").toLowerCase())) continue;
      if (cat === "normal" && !IMAGE_NORMAL_PROVIDERS.has(String(item.provider || "").toLowerCase()) && item.category !== "normal") continue;
      seen.add(item.imageUrl);
      merged.push(item);
      taken++;
    }
  }

  // If under-filled (some providers had fewer results than quota), top up
  // from any remaining results across all providers
  if (merged.length < count) {
    for (let j = 0; j < jobs.length; j++) {
      if (merged.length >= count) break;
      const items = raw[j] || [];
      for (const item of items) {
        if (merged.length >= count) break;
        if (!item || !item.imageUrl || seen.has(item.imageUrl) || isMedicalOrStockResult(item)) continue;
        if (!animeMode && isDrawnOrAnime(item)) continue;
        if (cat === "uncensored" && IMAGE_NORMAL_PROVIDERS.has(String(item.provider || "").toLowerCase())) continue;
        if (cat === "normal" && !IMAGE_NORMAL_PROVIDERS.has(String(item.provider || "").toLowerCase()) && item.category !== "normal") continue;
        seen.add(item.imageUrl);
        merged.push(item);
      }
    }
  }

  return merged.slice(0, count);
}

// ═══════════════════════════════════════════════════════════════════
//  TEXT SEARCH (DuckDuckGo)
// ═══════════════════════════════════════════════════════════════════
function extractDDGUrl(raw) {
  const href = String(raw || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"');
  try {
    const p = new URL(href, "https://duckduckgo.com");
    const uddg = p.searchParams.get("uddg");
    return uddg ? decodeURIComponent(uddg) : (p.protocol.startsWith("http") ? p.toString() : "");
  } catch (_) { return ""; }
}

function parseDDGhtml(html, limit) {
  const r = [];
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)?/gi;
  let m;
  while ((m = re.exec(html)) && r.length < limit) {
    const url = extractDDGUrl(m[1]);
    const title = (m[2] || "").replace(/<[^>]*>/g, "").trim();
    const snippet = ((m[3] || m[4]) || "").replace(/<[^>]*>/g, "").trim();
    if (url && title && !r.some(x => x.url === url)) r.push({ title, url, snippet, provider: "duckduckgo" });
  }
  return r;
}

async function webSearch(query, options = {}) {
  const q = String(query || "").trim();
  if (!q) return [];
  const limit = Math.max(1, Math.min(10, Number(options.limit) || 5));
  const fd = { q, kl: "us-en" };
  const df = String(options.timeFilter || "any").toLowerCase();
  if (["d", "w", "m", "y"].includes(df[0])) fd.df = df[0];
  try {
    const html = await requestUrlPost("https://html.duckduckgo.com/html/", fd, 10000);
    return parseDDGhtml(html, limit);
  } catch (_) { return []; }
}

// ═══════════════════════════════════════════════════════════════════
//  BING VIDEO SEARCH (with SafeSearch OFF, uncensored)
// ═══════════════════════════════════════════════════════════════════
function parseBingVideos(html, limit) {
  const results = [];
  const seen = new Set();

  // Strategy 1: Modern Bing video tiles — look for mc_vtvc containers
  // This covers the current Bing video results page structure
  const tileRe = /<div[^>]*class="[^"]*mc_vtvc[^"]*"[^>]*>[\s\S]{0,3000}?<a[^>]+href="([^"]+)"[^>]*data-href="([^"]+)"[^>]*>[\s\S]{0,500}?<div[^>]*class="[^"]*mc_vtvc_title[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
  let m;
  while ((m = tileRe.exec(html)) && results.length < limit) {
    const href = m[1].replace(/&amp;/g, "&");
    const dataHref = m[2].replace(/&amp;/g, "&");
    const title = m[3].replace(/<[^>]*>/g, "").trim();
    const videoUrl = dataHref || href;
    if (videoUrl && title && !seen.has(videoUrl) && !isBlacklistedUrl(videoUrl)) {
      seen.add(videoUrl);
      results.push({ videoUrl, title, provider: "bing-video" });
    }
  }

  // Strategy 2: Look for video title links with modern class patterns
  if (results.length < limit) {
    const classPatterns = [
      /<a[^>]+class="[^"]*mc_vtvc_title[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
      /<a[^>]+class="[^"]*title[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
      /<a[^>]+data-href="([^"]+)"[^>]+data-ct="video"[^>]*>([\s\S]*?)<\/a>/gi,
    ];
    for (const pattern of classPatterns) {
      if (results.length >= limit) break;
      while ((m = pattern.exec(html)) && results.length < limit) {
        const href = m[1].replace(/&amp;/g, "&");
        const title = m[2].replace(/<[^>]*>/g, "").trim();
        if (href && title && !seen.has(href) && !isBlacklistedUrl(href)) {
          seen.add(href);
          results.push({ videoUrl: href, title, provider: "bing-video" });
        }
      }
    }
  }

  // Strategy 3: Look for direct video file links (mp4, webm)
  if (results.length < limit) {
    const directRe = /<a[^>]+href="(https?:\/\/[^"]+\.(?:mp4|webm|mkv|avi|mov)[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
    while ((m = directRe.exec(html)) && results.length < limit) {
      const href = m[1].replace(/&amp;/g, "&");
      const title = m[2].replace(/<[^>]*>/g, "").trim();
      if (href && !seen.has(href) && !isBlacklistedUrl(href)) {
        seen.add(href);
        results.push({ videoUrl: href, title: title || "video", provider: "bing-video-direct" });
      }
    }
  }

  // Strategy 4: Grab any external video link from the results area
  if (results.length === 0) {
    const genericRe = /<a[^>]+href="(https?:\/\/(?:www\.)?(?:youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|twitter\.com|x\.com|reddit\.com)\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    while ((m = genericRe.exec(html)) && results.length < limit) {
      const href = m[1].replace(/&amp;/g, "&");
      const title = m[2].replace(/<[^>]*>/g, "").trim();
      if (href && !seen.has(href) && !isBlacklistedUrl(href)) {
        seen.add(href);
        results.push({ videoUrl: href, title: title || "video", provider: "bing-video-generic" });
      }
    }
  }

  return results;
}

// Realbooru video search — realbooru hosts video content with file_url
async function searchRealbooruVideos(query, count = 20) {
  const limit = Math.min(count, 30);
  const tags = `${encodeURIComponent(query.trim())} -anime -cartoon -furry -ai_generated`;
  const url = `https://realbooru.com/index.php?page=dapi&s=post&q=index&json=1&tags=${tags}&limit=${limit}`;
  try {
    const json = await fetchJson(url, 8000);
    if (!Array.isArray(json) || json.length === 0) return [];
    const results = json
      .filter(p => {
        const ext = (p.file_url || "").toLowerCase();
        return /\.(mp4|webm|mkv|avi|mov)$/i.test(ext);
      })
      .slice(0, count)
      .map(p => ({
        videoUrl: p.file_url || "",
        title: (p.tags || "").split(" ").slice(0, 5).join(" ") || "realbooru-video",
        provider: "realbooru-video",
      }))
      .filter(r => r.videoUrl);
    return results;
  } catch (err) {
    return [];
  }
}

// Pornpics video search — scrape gallery pages for video links
// Pornpics.com search results contain <a href="/gallery/..."> wrapping <img data-src="...">
async function searchPornpicsVideos(query, count = 20) {
  const url = `https://www.pornpics.com/search/?q=${encodeURIComponent(query.trim())}`;
  try {
    const html = await fetchHtml(url, 8000);
    const results = [];
    const seen = new Set();
    // Look for any links followed by an image with data-src (gallery thumbnails)
    const galleryRe = /<a[^>]+href="(\/[^"]+)"[^>]*>[\s\S]{0,300}?<img[^>]+data-src="(https?:\/\/[^"]+)"[^>]*>/gi;
    let m;
    while ((m = galleryRe.exec(html)) && results.length < count) {
      const href = m[1].startsWith("/") ? `https://www.pornpics.com${m[1]}` : m[1];
      if (!seen.has(href) && !isBlacklistedUrl(href) && href.includes("/gallery/")) {
        seen.add(href);
        results.push({ videoUrl: href, title: "pornpics-gallery", provider: "pornpics-video" });
      }
    }
    return results;
  } catch (err) {
    return [];
  }
}

// DuckDuckGo video search — scrape video results from DDG HTML
async function searchDuckDuckGoVideos(query, count = 10) {
  const limit = Math.min(count, 20);
  try {
    const html = await requestUrlPost("https://html.duckduckgo.com/html/", {
      q: query.trim() + " video",
      kl: "us-en",
    }, 10000);
    const results = [];
    const seen = new Set();
    const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html)) && results.length < limit) {
      const url = extractDDGUrl(m[1]);
      const title = m[2].replace(/<[^>]*>/g, "").trim();
      if (url && title && !seen.has(url) && !isBlacklistedUrl(url)) {
        const isVideoDomain = /(youtube|youtu\.be|vimeo|dailymotion|twitch|twitter|x\.com|reddit|tiktok|instagram|facebook\.com\/watch)/i.test(url);
        const isVideoFile = /\.(mp4|webm|mkv|avi|mov)$/i.test(url);
        if (isVideoDomain || isVideoFile) {
          seen.add(url);
          results.push({ videoUrl: url, title, provider: "duckduckgo-video" });
        }
      }
    }
    return results;
  } catch (_) { return []; }
}

// ═══════════════════════════════════════════════════════════════════
//  VIDEO SCRAPER — 50+ SOURCES (30+ uncensored, 20+ normal)
//  Every source: { id, name, category, adapter, ... }
//  Adapters fan out in parallel; results merge + de-duplicate.
//  Each result carries: videoUrl, pageUrl, embedUrl, thumbnail, title,
//  provider, sourceId, category, kind ("file"|"embed"|"website"), referer.
// ═══════════════════════════════════════════════════════════════════

const DIRECT_VIDEO_EXT_RE = /\.(mp4|webm|ogv|mov|m4v|mkv|avi)$/i;
function isDirectVideoUrl(url) {
  return DIRECT_VIDEO_EXT_RE.test(String(url || "").split("?")[0]);
}

// Try to turn a page/embed URL into a direct playable media URL by fetching the
// page server-side and extracting the first real mp4/webm/m3u8 source. Handles
// the tube sites (xvideos, xnxx, xhamster, spankbang, redtube, youporn, tube8,
// eporner embed pages, hentai sites...) that current scraping only stored as
// page/embed links. Returns { url, kind } or null if nothing playable is found.
function resolveVideoUrl(pageUrl) {
  return new Promise((resolve) => {
    const url = String(pageUrl || "").trim();
    if (!/^https?:\/\//i.test(url)) return resolve(null);
    if (isDirectVideoUrl(url)) return resolve({ url, kind: "file" });

    const isTubePage = /(xvideos|xnxx|xhamster|spankbang|redtube|youporn|tube8|youjizz|keezmovies|porndig|porn300|motherless|highporn|tnaflix|smutty|eporner|porntrex|beeg|eporner|mia?)\.(com|net|org|tv|to|win)/i.test(url);
    const headers = makeHeaders({ Referer: "https://www.google.com/" });
    if (isTubePage) headers.Referer = new URL(url).origin + "/";

    fetchHtmlLenient(url, 10000)
      .then((html) => {
        if (!html) return resolve(null);
        const candidates = [];
        // Highest-confidence first: embedded "setVideoUrlHigh" (xvideos/xnxx),
        // JSON string pairs, single-quoted CDN URLs, <video>/<source> tags.
        const patterns = [
          /setVideoUrl(?:High|Low)'?\s*\(\s*['"]([^'"]+\.mp4[^'"]*)['"]/gi,
          /"videoUrl(?:High|Low|_mp4)"\s*:\s*"((?:https?:\\?\/\\?\/|https?:\/\/)[^"]+\.mp4[^"]*)"/gi,
          /'((?:https?:\\?\/\\?\/|https?:\/\/)[^']+\.mp4[^']*)'/gi,
          /<video[^>]+(?:src|data-src)="([^"]+\.(?:mp4|webm|m3u8)[^"]*)"/gi,
          /<(?:source|video)[^>]+src="([^"]+\.(?:mp4|webm|m3u8)[^"]*)"/gi,
          /"hls(?:PlaybackUrl)?"\s*:\s*"([^"]+\.m3u8[^"]*)"/gi,
          /[^"'<>]((?:https?:)?\/[\w.-]+\.m3u8\?[^"'<>]*)[^"'<>]/gi,
        ];
        const mp4s = new Set();
        const m3u8s = new Set();
        for (const re of patterns) {
          let m;
          re.lastIndex = 0;
          while ((m = re.exec(html))) {
            let u = String(m[1] || "").replace(/\\\//g, "/").replace(/\\"/g, '"');
            if (u.startsWith("//")) u = "https:" + u;
            if (u.startsWith("/")) u = new URL(url).origin + u;
            if (/\.(mp4|webm)(\?|$)/i.test(u)) mp4s.add(u);
            else if (/\.m3u8(\?|$)/i.test(u)) m3u8s.add(u);
          }
        }
        const best = [...mp4s][0] || [...m3u8s][0];
        if (!best) return resolve(null);
        if (isDirectVideoUrl(best)) return resolve({ url: best, kind: "file" });
        // m3u8 is only directly playable on Safari; keep it as an HLS hint so
        // the frontend can pick it when the browser supports it.
        if (/\.m3u8/i.test(best)) return resolve({ url: best, kind: "hls" });
        return resolve(null);
      })
      .catch(() => resolve(null));
  });
}

// fetch JSON/bodies with custom headers and larger byte caps for APIs
function fetchWith(url, { headers = {}, timeoutMs = 7000, maxBytes = 4_000_000 } = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    const isHttps = url.startsWith("https");
    const mod = isHttps ? https : http;
    const req = mod.get(url, { headers: Object.assign(makeHeaders(), headers), timeout: timeoutMs }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 4) { reject(new Error("Too many redirects")); return; }
        resolve(fetchWith(new URL(res.headers.location, url).toString(), { headers, timeoutMs, maxBytes }, redirects + 1));
        return;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; if (body.length > maxBytes) req.destroy(new Error("Too large")); });
      res.on("end", () => {
        try { resolve(JSON.parse(body)); }
        catch (_) { reject(new Error("Invalid JSON")); }
      });
    });
    req.on("timeout", () => req.destroy(new Error("Timed out")));
    req.on("error", reject);
  });
}

const DAPI_URL  = (base, tags, limit) => `${base}/index.php?page=dapi&s=post&q=index&json=1&tags=${tags}&limit=${limit}`;
const MOE_URL   = (base, tags, limit) => `${base}/post.json?tags=${tags}&limit=${Math.min(limit, 40)}`;

// Booru IMAGE search (any post type). Different from searchBooru (videos only):
// returns every direct image/file URL so the image scraper gets uncensored + normal
// sources with real dimensions. Excludes underage tags (toddler/cub/child/loli).
async function searchBooruImages(source, q, limit) {
  const tags = encodeURIComponent(q.replace(/\s+/g, " ").trim() + " -toddler -cub -child -loli");
  const url = source.api === "moebooru" ? MOE_URL(source.base, tags, limit) : DAPI_URL(source.base, tags, limit);
  const posts = await fetchJson(url, 7000);
  if (!Array.isArray(posts) || posts.length === 0) return [];
  const out = [];
  const seen = new Set();
  for (const p of posts) {
    // tbib-style DAPI omits file_url/sample_url — rebuild it from the
    // directory+image path (images/<dir>/<image>).
    const fileUrl = p.file_url || p.sample_url || ((p.directory != null && p.image && source.base) ? `${source.base}/images/${p.directory}/${p.image}` : "");
    if (!fileUrl || !/\.(jpe?g|png|webp|gif|avif)$/i.test(String(fileUrl).split("?")[0])) continue;
    if (seen.has(fileUrl)) continue;
    seen.add(fileUrl);
    out.push({
      imageUrl: fileUrl,
      thumbnail: p.preview_url || p.sample_url || "",
      title: (p.tags || "").split(" ").slice(0, 6).join(" ") || `${source.name} image`,
      tags: p.tags || "",
      url: fileUrl,
      width: parseInt(p.width) || 0,
      height: parseInt(p.height) || 0,
      provider: source.name,
      category: source.category,
    });
    if (out.length >= limit) break;
  }
  return out;
}

// Danbooru-style booru instances (JSON API, video posts include .mp4/.webm file_url)
const BOORU_SOURCES = [
  { id: "rule34",     name: "Rule34",        category: "uncensored", base: "https://api.rule34.xxx",    api: "dapi" },
  { id: "rule34art",  name: "Rule34.art",    category: "uncensored", base: "https://api.rule34.art",    api: "dapi" },
  { id: "realbooru",  name: "Realbooru",     category: "uncensored", base: "https://realbooru.com",     api: "dapi" },
  { id: "gelbooru",   name: "Gelbooru",      category: "uncensored", base: "https://gelbooru.com",      api: "dapi" },
  { id: "hypnohub",   name: "Hypnohub",      category: "uncensored", base: "https://hypnohub.net",      api: "dapi" },
  { id: "lolibooru",  name: "Lolibooru",     category: "uncensored", base: "https://lolibooru.moe",     api: "dapi" },
  { id: "furbooru",   name: "Furbooru",      category: "uncensored", base: "https://furbooru.org",      api: "dapi" },
  { id: "clopclop",   name: "Clopclop",      category: "uncensored", base: "https://clopclop.win",      api: "dapi" },
  { id: "safebooru",  name: "Safebooru",     category: "normal",     base: "https://safebooru.org",     api: "dapi" },
  { id: "danbooru",   name: "Danbooru",      category: "normal",     base: "https://danbooru.donmai.us", api: "dapi" },
  { id: "konachan",   name: "Konachan",      category: "normal",     base: "https://konachan.com",      api: "moebooru" },
  { id: "yande",      name: "Yande.re",      category: "normal",     base: "https://yande.re",          api: "moebooru" },
];

// Image scraper booru set: same boorus as the video scraper but for images.
// Excludes lolibooru (underage content does not belong in an image scraper).
// The Big ImageBooru (tbib) is removed entirely — it hosts anime/drawn content,
// not the real photos this scraper is for.
const IMAGE_BOORU_SOURCES = BOORU_SOURCES
  .filter((s) => s.id !== "lolibooru" && s.id !== "tbib")
  .map((s) => ({ id: `img-${s.id}`, name: s.name, category: s.category, base: s.base, api: s.api, _fn: searchBooruImages }));

// ═══════════════════════════════════════════════════════════════════
//  STYLE FILTERING — anime/drawn sources only opt in
//  A blank style box must return REAL photos & videos, not anime. Drawn/furry
//  sources (boorus, e621, etc.) are excluded from default/real searches and
//  only queried when the user types "anime", "hentai", "furry", "cartoon"...
// ═══════════════════════════════════════════════════════════════════
const DRAWN_ANIME_SOURCE_IDS = new Set([
  "rule34", "rule34art", "gelbooru", "hypnohub", "furbooru", "clopclop",
  "danbooru", "konachan", "yande", "safebooru",
  "e621", "e926",
]);
const ANIME_STYLE_RE = /anime|hentai|cartoon|toon|2d|2-d|drawn|drawing|sketch|manga|comic|furry|anthro|rule34|gelbooru|danbooru|safebooru|konachan|yande|hypnohub|clopclop|furbooru|chibi|pixel_art|render|illustrated|illustration|waifu|ecchi|doujin/i;
function styleWantsAnime(type) {
  return ANIME_STYLE_RE.test(String(type || "").toLowerCase());
}
function isDrawnAnimeSource(id) {
  return DRAWN_ANIME_SOURCE_IDS.has(String(id || "").replace(/^img-/, ""));
}

// Providers whose results are safe/censored by nature. When the user asks for
// the "Uncensored" category these can never appear; "Normal" only gets these.
const IMAGE_NORMAL_PROVIDERS = new Set(["bing", "bing-fallback", "openverse", "wikimedia-images", "local"]);

function getImageSources() {
  const list = [
    { id: "bing",        name: "Bing Images",        category: "uncensored" },
    { id: "openverse",   name: "Openverse",          category: "normal" },
    { id: "local",       name: "Local Ventoy files", category: "normal" },
    ...IMAGE_BOORU_SOURCES.map((s) => ({ id: s.id, name: s.name, category: s.category })),
    ...IMAGE_TUBE_SOURCES.map((s) => ({ id: `img-${s.id}`, name: `${s.name} photos`, category: "uncensored" })),
  ];
  return {
    total: list.length,
    uncensored: list.filter((s) => s.category === "uncensored").length,
    normal: list.filter((s) => s.category === "normal").length,
    sources: list,
  };
}

async function searchBooru(source, q, limit) {
  const tags = encodeURIComponent(q.replace(/\s+/g, " ").trim() + " -toddler -cub -child -loli");
  const url = source.api === "moebooru" ? MOE_URL(source.base, tags, limit) : DAPI_URL(source.base, tags, limit);
  const posts = await fetchJson(url, 7000);
  if (!Array.isArray(posts) || posts.length === 0) return [];
  const out = [];
  for (const p of posts) {
    const fileUrl = p.file_url || p.sample_url || "";
    if (!fileUrl || !isDirectVideoUrl(fileUrl)) continue;
    out.push({
      videoUrl: fileUrl,
      pageUrl: `${source.base}/index.php?page=post&s=view&id=${encodeURIComponent(p.id)}`,
      thumbnail: p.preview_url || p.sample_url || "",
      title: (p.tags || "").split(" ").slice(0, 6).join(" ") || `${source.name} video`,
      tags: p.tags || "",
      provider: source.name,
      sourceId: source.id,
      category: source.category,
      kind: "file",
      referer: `${source.base}/`,
      width: parseInt(p.width) || 0,
      height: parseInt(p.height) || 0,
    });
  }
  return out;
}

// e621 / e926 (JSON posts API, video filter via the "in:video" tag)
const E621_SOURCES = [
  { id: "e621", name: "e621", category: "uncensored", base: "https://e621.net" },
  { id: "e926", name: "e926", category: "normal",     base: "https://e926.net" },
];
async function searchE621(source, q, limit) {
  const url = `${source.base}/posts.json?tags=${encodeURIComponent(q + " in:video")}&limit=${Math.min(limit, 60)}`;
  const json = await fetchWith(url, {
    headers: { "User-Agent": "UncensoredLocalStudio/1.0 (local Ventoy studio)" },
    timeoutMs: 7000,
  });
  const posts = (json && json.posts) || [];
  const out = [];
  for (const p of posts) {
    const ext = String(p.file && p.file.ext || "").toLowerCase();
    if (ext !== "mp4" && ext !== "webm") continue;
    out.push({
      videoUrl: (p.file && p.file.url) || "",
      pageUrl: `${source.base}/posts/${p.id}`,
      thumbnail: (p.preview && p.preview.url) || (p.sample && p.sample.url) || "",
      title: (p.tags && p.tags.general && p.tags.general.slice(0, 6).join(" ")) || `${source.name} video`,
      provider: source.name,
      sourceId: source.id,
      category: source.category,
      kind: "file",
      referer: `${source.base}/`,
      width: (p.file && parseInt(p.file.width)) || 0,
      height: (p.file && parseInt(p.file.height)) || 0,
      duration: p.file && parseFloat(p.file.duration) ? parseFloat(p.file.duration) : 0,
    });
  }
  return out.filter((r) => r.videoUrl);
}

// 4chan catalog scraper (uncensored board "b" + a couple more)
const FOURCHAN = [
  { board: "b",   category: "uncensored", name: "4chan /b/" },
  { board: "r9k", category: "uncensored", name: "4chan /r9k/" },
  { board: "v",   category: "normal",     name: "4chan /v/" },
  { board: "t",   category: "normal",     name: "4chan /t/" },
];
async function searchFourchan(source, q, limit) {
  const board = source.board;
  const catalog = await fetchJson(`https://a.4cdn.org/${board}/catalog.json`, 6000).catch(() => null);
  if (!Array.isArray(catalog)) return [];
  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  const posts = [];
  for (const page of catalog) {
    for (const t of page.threads || []) {
      for (const p of t.posts || []) {
        const ext = String(p.ext || "").toLowerCase();
        if (ext !== ".webm" && ext !== ".mp4") continue;
        const text = `${p.sub || ""} ${p.com || ""}`.toLowerCase();
        const match = tokens.length === 0 || tokens.some((tk) => text.includes(tk));
        if (!match) continue;
        posts.push({
          videoUrl: `https://i.4cdn.org/${board}/${p.tim}${ext}`,
          pageUrl: `https://boards.4chan.org/${board}/thread/${p.resto || p.no}`,
          thumbnail: `https://i.4cdn.org/${board}/${p.tim}s.jpg`,
          title: (p.sub || `4chan ${source.name} video`),
          provider: source.name,
          sourceId: `4chan-${board}`,
          category: source.category,
          kind: "file",
          referer: `https://boards.4chan.org/${board}/`,
          duration: p.videoStart ? 0 : 0,
        });
      }
    }
  }
  return posts.slice(0, limit);
}

// Reddit (public JSON — direct mp4 via reddit_video fallback_url)
const REDDIT = [
  { id: "reddit-uncensored", name: "Reddit NSFW", category: "uncensored", subs: ["SexVideos", "NSFW_videos", "pornvideos", "WatchItForThePlot"] },
  { id: "reddit",            name: "Reddit",      category: "normal",     subs: ["videos", "funny", "PublicFreakout", "aww"] },
];
async function searchReddit(source, q, limit) {
  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const sub of source.subs) {
    const json = await fetchWith(`https://www.reddit.com/r/${sub}/top.json?t=month&limit=40`, {
      headers: { "User-Agent": "UncensoredLocalStudio/1.0" },
      timeoutMs: 6000,
    }).catch(() => null);
    const children = (json && json.data && json.data.children) || [];
    for (const c of children) {
      const d = c.data || {};
      const rv = d.secure_media && d.secure_media.reddit_video;
      if (!rv || !rv.fallback_url) continue;
      if (!/\.(mp4|m3u8)$/i.test(rv.fallback_url)) continue;
      const text = String(d.title || "").toLowerCase();
      if (tokens.length && !tokens.some((tk) => text.includes(tk))) continue;
      const thumb = d.preview && d.preview.images && d.preview.images[0] && d.preview.images[0].source
        ? String(d.preview.images[0].source.url).replace(/&amp;/g, "&") : "";
      out.push({
        videoUrl: rv.fallback_url.replace(/&amp;/g, "&"),
        pageUrl: `https://www.reddit.com${d.permalink || ""}`,
        thumbnail: thumb,
        title: d.title || "Reddit video",
        provider: source.name,
        sourceId: source.id,
        category: source.category,
        kind: "file",
        referer: "https://www.reddit.com/",
        duration: rv.duration ? parseFloat(rv.duration) : 0,
        width: (rv.width && parseInt(rv.width)) || 0,
        height: (rv.height && parseInt(rv.height)) || 0,
      });
    }
  }
  return out.slice(0, limit);
}

// Eporner API v2 (returns direct mp4 file URLs)
const EPORNER = { id: "eporner", name: "EPorner", category: "uncensored", adapter: "eporner" };
async function searchEporner(q, limit) {
  const url = `https://www.eporner.com/api/v2/videos/search/?query=${encodeURIComponent(q)}&per_page=${Math.min(limit, 36)}&thumbsize=big&format=json`;
  const json = await fetchWith(url, { timeoutMs: 7000 }).catch(() => null);
  const videos = (json && json.videos) || [];
  const out = [];
  for (const v of videos) {
    const files = (v.files || []);
    let src = "";
    for (const f of files) {
      const s = String((f && f.src) || "");
      if (/\.mp4($|\?)/i.test(s)) { src = s; break; }
    }
    if (!src) src = v.url || "";
    if (!src || isBlacklistedUrl(src)) continue;
    const thumb = v.default_thumb && v.default_thumb.src ? v.default_thumb.src : "";
    out.push({
      videoUrl: src,
      pageUrl: v.url || "",
      thumbnail: thumb,
      title: v.title || "EPorner video",
      provider: EPORNER.name,
      sourceId: EPORNER.id,
      category: EPORNER.category,
      kind: isDirectVideoUrl(src) ? "file" : "website",
      referer: "https://www.eporner.com/",
      duration: v.length_min ? parseFloat(v.length_min) * 60 : 0,
      width: (v.hq && parseInt(v.hq.w)) || 0,
      height: (v.hq && parseInt(v.hq.h)) || 0,
    });
  }
  return out;
}

// Wikimedia Commons (direct webm/ogv files)
async function searchWikimedia(q, limit) {
  const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q + " filetype:video")}&gsrnamespace=6&gsrlimit=${Math.min(limit, 40)}&prop=videoinfo&viprop=url|size&format=json&origin=*`;
  const json = await fetchWith(url, { timeoutMs: 7000 }).catch(() => null);
  const pages = (json && json.query && json.query.pages) || {};
  const out = [];
  for (const pg of Object.values(pages)) {
    const ii = pg.videoinfo && pg.videoinfo[0];
    if (!ii || !ii.url) continue;
    const title = String(pg.title || "").replace(/^File:/i, "").replace(/\.[^.]+$/, "");
    const filename = String(pg.title || "").replace(/^File:/i, "");
    out.push({
      videoUrl: ii.url,
      pageUrl: pg.fullurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(pg.title || "")}`,
      thumbnail: `https://commons.wikimedia.org/w/thumb.php?f=${encodeURIComponent(filename).replace(/%20/g, "_")}&w=340`,
      title: title || "Wikimedia video",
      provider: "Wikimedia Commons",
      sourceId: "wikimedia",
      category: "normal",
      kind: "file",
      referer: "https://commons.wikimedia.org/",
      width: ii.width || 0,
      height: ii.height || 0,
      duration: ii.duration ? Number(ii.duration) : 0,
    });
  }
  return out;
}

// Internet Archive (advancedsearch + per-item metadata for direct mp4)
async function searchArchiveOrg(q, limit) {
  const searchUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(q + ' AND mediatype:(movies)')}&fl%5B%5D=identifier&fl%5B%5D=title&rows=${Math.min(limit, 30)}&page=1&output=json`;
  const json = await fetchWith(searchUrl, { timeoutMs: 7000 }).catch(() => null);
  const docs = (json && json.response && json.response.docs) || [];
  const picked = [];
  const metaBatches = await Promise.all(docs.slice(0, 7).map(async (doc) => {
    const meta = await fetchWith(`https://archive.org/metadata/${encodeURIComponent(doc.identifier)}`, { timeoutMs: 6000 }).catch(() => null);
    if (!meta || !Array.isArray(meta.files)) return null;
    let best = null;
    for (const f of meta.files) {
      const name = String(f.name || "");
      if (!/\.(mp4|ogv|webm|m4v)$/i.test(name)) continue;
      const size = Number(f.size) || 0;
      if (!best || size < best.size) best = { name, size };
    }
    if (!best) return null;
    return {
      videoUrl: `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${encodeURIComponent(best.name)}`,
      pageUrl: `https://archive.org/details/${encodeURIComponent(doc.identifier)}`,
      thumbnail: `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`,
      title: doc.title || doc.identifier,
      provider: "Internet Archive",
      sourceId: "archive",
      category: "normal",
      kind: "file",
      referer: "https://archive.org/",
      duration: 0, width: 0, height: 0,
    };
  }));
  for (const item of metaBatches) {
    if (item && item.videoUrl && !picked.some((p) => p.videoUrl === item.videoUrl)) picked.push(item);
  }
  return picked.slice(0, limit);
}

// Openverse video API (direct files, no key)
async function searchOpenverseVideos(q, limit) {
  const json = await fetchWith(`https://api.openverse.org/v1/videos/?q=${encodeURIComponent(q)}&page_size=${Math.min(limit, 50)}&include_sensitive_results=true`, { timeoutMs: 6000 }).catch(() => null);
  const results = (json && json.results) || [];
  return results.map((r) => ({
    videoUrl: r.url || "",
    pageUrl: r.url || "",
    thumbnail: r.thumbnail || "",
    title: r.title || "Openverse video",
    provider: "Openverse",
    sourceId: "openverse",
    category: "normal",
    kind: "file",
    referer: "https://api.openverse.org/",
    duration: r.duration ? parseFloat(r.duration) : 0,
    width: r.width || 0,
    height: r.height || 0,
  })).filter((r) => r.videoUrl);
}

// Dailymotion API (embed)
async function searchDailymotion(q, limit) {
  const json = await fetchWith(`https://api.dailymotion.com/videos?search=${encodeURIComponent(q)}&fields=id,title,thumbnail_720_url,thumbnail_480_url,thumbnail_240_url,duration,url&limit=${Math.min(limit, 40)}`, { timeoutMs: 6000 }).catch(() => null);
  const list = (json && json.list) || [];
  return list.map((v) => ({
    videoUrl: v.url || "",
    pageUrl: v.url || "",
    embedUrl: `https://www.dailymotion.com/embed/video/${v.id}`,
    thumbnail: v.thumbnail_720_url || v.thumbnail_480_url || v.thumbnail_240_url || "",
    title: v.title || "Dailymotion video",
    provider: "Dailymotion",
    sourceId: "dailymotion",
    category: "normal",
    kind: "embed",
    referer: "https://www.dailymotion.com/",
    duration: v.duration ? parseFloat(v.duration) : 0,
    width: 0, height: 0,
  })).filter((r) => r.videoUrl);
}

// Invidious (public YouTube mirrors, embed). Instances churn — refresh the
// health list from api.invidious.io when possible, and race the pool in
// PARALLEL (the old sequential loop let one broken instance eat the whole
// search deadline, so YouTube never appeared in results).
const INVIDIOUS_INSTANCES = [
  "https://inv.nadeko.net", "https://yewtu.be", "https://invidious.nerdvpn.de",
  "https://iv.ggtyler.dev", "https://invidious.f5.si", "https://invidious.privacyredirect.com",
];
let _invidious_pool = null;
async function invidiousPool() {
  if (_invidious_pool) return _invidious_pool;
  try {
    const list = await fetchJson("https://api.invidious.io/instances.json?sort_by=health", 5000).catch(() => null);
    if (Array.isArray(list)) {
      const pool = list
        .filter(([id, v]) => v && v.type === "https" && v.api && v.health === 4)
        .map(([id, v]) => `https://${v.uri || id}`)
        .slice(0, 6);
      if (pool.length) { _invidious_pool = pool; return pool; }
    }
  } catch (_) {}
  _invidious_pool = INVIDIOUS_INSTANCES;
  return _invidious_pool;
}
async function searchInvidious(q, limit) {
  const pool = await invidiousPool();
  const out = [];
  await new Promise((resolve) => {
    let pending = pool.length;
    let done = false;
    const onDone = () => { if (!done && --pending <= 0) resolve(); };
    const timer = setTimeout(() => { done = true; resolve(); }, 6000);
    pool.forEach((inst) => {
      fetchWith(`${inst}/api/v1/search?q=${encodeURIComponent(q)}&type=video`, { timeoutMs: 5000 })
        .then((json) => {
          if (done || !Array.isArray(json)) return onDone();
          for (const v of json) {
            if (!v.videoId || out.length >= limit) break;
            const thumbs = v.videoThumbnails || [];
            const thumb = (thumbs.find((t) => t.height >= 180 && t.height <= 400) || thumbs[0] || {}).url || "";
            out.push({
              videoUrl: `https://youtu.be/${v.videoId}`,
              pageUrl: `https://youtu.be/${v.videoId}`,
              embedUrl: `${inst}/embed/${v.videoId}`,
              thumbnail: thumb,
              title: v.title || "YouTube video",
              provider: "YouTube",
              sourceId: `invidious-${inst}`,
              category: "normal",
              kind: "embed",
              referer: `${inst}/`,
              duration: v.lengthSeconds ? parseFloat(v.lengthSeconds) : 0,
              width: 0, height: 0,
            });
          }
          if (out.length >= limit) { done = true; clearTimeout(timer); resolve(); return; }
          onDone();
        })
        .catch(() => onDone());
    });
  });
  return out.slice(0, limit);
}

// Instagram tag pages (best-effort — login-gated on many networks, returns []
// gracefully when the endpoint refuses the request).
async function searchInstagram(_s, q, limit) {
  try {
    const tag = encodeURIComponent(String(q).replace(/[^a-zA-Z0-9_.\s]/g, "").trim().replace(/\s+/g, "_") || "video");
    const html = await fetchHtml(`https://www.instagram.com/explore/tags/${tag}/?__a=1&__d=dis`, 4000).catch(() => null);
    if (!html) return [];
    const out = [];
    const seen = new Set();
    const postRe = /"shortcode":"([A-Za-z0-9_-]{5,})"[^}]*?"typename":"GraphVideo"[^}]*?"display_url":"([^"]+)"/g;
    let m;
    while ((m = postRe.exec(html)) && out.length < limit) {
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      out.push({
        videoUrl: `https://www.instagram.com/p/${m[1]}/`,
        pageUrl: `https://www.instagram.com/p/${m[1]}/`,
        embedUrl: "",
        thumbnail: String(m[2]).replace(/\\u0026/g, "&"),
        title: `Instagram #${tag}`,
        provider: "Instagram",
        sourceId: "instagram",
        category: "normal",
        kind: "website",
        referer: "https://www.instagram.com/",
        duration: 0, width: 0, height: 0,
      });
    }
    return out;
  } catch (_) {
    return [];
  }
}

// Facebook public video/media search (best-effort — effectively login-gated;
// kept in the catalog so normal searches can pick it up on permissive networks).
async function searchFacebook(_s, q, limit) {
  try {
    const html = await fetchHtml(`https://www.facebook.com/search/videos/?q=${encodeURIComponent(q)}`, 3500).catch(() => null);
    if (!html) return [];
    const out = [];
    const seen = new Set();
    const linkRe = /href="(\/(?:watch|reel|videos)\/[A-Za-z0-9]+\/?)"/g;
    let m;
    while ((m = linkRe.exec(html)) && out.length < limit) {
      const href = m[1];
      if (seen.has(href) || /login|login_home|groups\/needlogin/i.test(href)) continue;
      seen.add(href);
      out.push({
        videoUrl: `https://www.facebook.com${href}`,
        pageUrl: `https://www.facebook.com${href}`,
        embedUrl: "",
        thumbnail: "",
        title: `Facebook video ${href.split("/").filter(Boolean).pop() || ""}`,
        provider: "Facebook",
        sourceId: "facebook",
        category: "normal",
        kind: "website",
        referer: "https://www.facebook.com/",
        duration: 0, width: 0, height: 0,
      });
    }
    return out;
  } catch (_) {
    return [];
  }
}

// PeerTube (public instances — one source entry per instance, embed)
const PEERTUBE_INSTANCES = [
  { host: "https://peertube.tv",         id: "peertube-tv" },
  { host: "https://tilvids.com",         id: "peertube-tilvids" },
  { host: "https://videos.libre.video",  id: "peertube-libre" },
  { host: "https://video.ploud.jp",      id: "peertube-ploud" },
  { host: "https://tube.tchncs.de",      id: "peertube-tchncs" },
  { host: "https://video.blender.org",   id: "peertube-blender" },
  { host: "https://peertube.cpy.re",     id: "peertube-cpy" },
];
async function searchPeertube(source, q, limit) {
  const host = source.host;
  try {
    const json = await fetchWith(`${host}/api/v1/search/videos?search=${encodeURIComponent(q)}&nsfw=true&count=${Math.min(limit, 30)}`, { timeoutMs: 6000 }).catch(() => null);
    const data = (json && json.data) || [];
    const out = [];
    for (const v of data) {
      if (!v.uuid || out.length >= limit) break;
      const embedPath = v.embedPath || `/videos/embed/${v.uuid}`;
      // PeerTube exposes direct .mp4 files per resolution — prefer a mid-size one for inline playback/download.
      let directFile = "";
      if (Array.isArray(v.files)) {
        const byRes = v.files.filter((f) => f && f.fileUrl);
        const mid = byRes.find((f) => (f.resolution && f.resolution.width >= 426 && f.resolution.width <= 1280)) || byRes[0];
        if (mid && /\.(mp4|webm)$/i.test(mid.fileUrl)) directFile = mid.fileUrl;
      }
      out.push({
        videoUrl: directFile || `${host}/w/${v.uuid}`,
        pageUrl: `${host}/w/${v.uuid}`,
        embedUrl: `${host}${embedPath}`,
        thumbnail: v.thumbnailPath ? `${host}${v.thumbnailPath}` : "",
        title: v.name || "PeerTube video",
        provider: `PeerTube (${host.replace(/^https?:\/\//, "")})`,
        sourceId: source.id,
        category: "normal",
        kind: directFile ? "file" : "embed",
        referer: `${host}/`,
        duration: v.duration ? parseFloat(v.duration) : 0,
        width: 0, height: 0,
      });
    }
    return out;
  } catch (_) {
    return [];
  }
}

// Generic HTML scraper for tube sites (thumbnails + id → embed/page)
const TUBE_SITES = [
  { id: "xvideos",   name: "XVideos",   search: (q) => `https://www.xvideos.com/?k=${encodeURIComponent(q)}`, linkRe: /href="(\/video\.[a-z0-9]+\/[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/\/video\.([a-z0-9]+)/); return m ? m[1] : null; }, embed: (i) => `https://www.xvideos.com/embedframe/${i}`, base: "https://www.xvideos.com", referer: "https://www.xvideos.com/" },
  { id: "xnxx",      name: "XNXX",      search: (q) => `https://www.xnxx.com/search/${encodeURIComponent(q)}`, linkRe: /href="(\/video-[a-z0-9]{6,}[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/^\/video-([a-z0-9]{6,})/); return m ? m[1] : null; }, embed: (i) => `https://www.xnxx.com/embedframe/${i}`, base: "https://www.xnxx.com", referer: "https://www.xnxx.com/" },
  { id: "xhamster",  name: "xHamster",  timeout: 12000, search: (q) => `https://xhamster.com/search?q=${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/xhamster\.com\/videos\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/-(\d{5,})$/); return m ? m[1] : null; }, embed: (i) => `https://xhamster.com/embed/${i}`, base: "https://xhamster.com", referer: "https://xhamster.com/" },
  { id: "spankbang", name: "SpankBang", timeout: 5000, search: (q) => `https://spankbang.com/s/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/spankbang\.com\/[a-z0-9]{1,14}\/video\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/spankbang\.com\/([a-z0-9]{1,14})\/video\//); return m ? m[1] : null; }, embed: (i) => `https://spankbang.com/${i}/embed/`, base: "https://spankbang.com", referer: "https://spankbang.com/" },
  { id: "pornhub",   name: "Pornhub",   timeout: 12000, search: (q) => `https://www.pornhub.com/video/search?search=${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/www\.pornhub\.com\/view_video\.php\?viewkey=\w+[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/viewkey=(\w+)/); return m ? m[1] : null; }, embed: (i) => `https://www.pornhub.com/embed/${i}`, base: "https://www.pornhub.com", referer: "https://www.pornhub.com/" },
  { id: "redtube",   name: "Redtube",   timeout: 12000, search: (q) => `https://www.redtube.com/search?search=${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/www\.redtube\.com\/\d+[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/redtube\.com\/(\d{4,})/); return m ? m[1] : null; }, embed: (i) => `https://embed.redtube.com/?id=${i}`, base: "https://www.redtube.com", referer: "https://www.redtube.com/" },
  { id: "youporn",   name: "YouPorn",   search: (q) => `https://www.youporn.com/search/?query=${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/www\.youporn\.com\/watch\/\d+[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/\/watch\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://www.youporn.com/embed/${i}`, base: "https://www.youporn.com", referer: "https://www.youporn.com/" },
  { id: "tube8",     name: "Tube8",     search: (q) => `https://www.tube8.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(\/porn-video\/\d+[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/\/porn-video\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://www.tube8.com/embed/${i}/`, base: "https://www.tube8.com", referer: "https://www.tube8.com/" },
  { id: "beeg",      name: "Beeg",      search: (q) => `https://beeg.com/search?query=${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/beeg\.com\/\d+[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/beeg\.com\/(\d+)/); return m ? m[1] : null; }, embed: null, base: "https://beeg.com", referer: "https://beeg.com/" },
  { id: "tnaflix",   name: "TN Aflix",  search: (q) => `https://www.tnaflix.com/search/${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/www\.tnaflix\.com\/[a-z0-9-]+\/[^"]+\/video\d+[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/\/video(\d+)/); return m ? m[1] : null; }, embed: null, base: "https://www.tnaflix.com", referer: "https://www.tnaflix.com/" },
  { id: "youjizz",   name: "YouJizz",   search: (q) => `https://www.youjizz.com/search/${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/www\.youjizz\.com\/videos\/\d+[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/\/videos\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://www.youjizz.com/embed/${i}`, base: "https://www.youjizz.com", referer: "https://www.youjizz.com/" },
  { id: "keezmovies", name: "Keezmovies", search: (q) => `https://www.keezmovies.com/search/${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/www\.keezmovies\.com\/video\/\d+[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/\/video\/(\d+)/); return m ? m[1] : null; }, embed: null, base: "https://www.keezmovies.com", referer: "https://www.keezmovies.com/" },
  { id: "porndig",   name: "Porndig",   search: (q) => `https://www.porndig.com/search/${encodeURIComponent(q)}`, linkRe: /href="(\/videos\/\d+\/[^"]+\.html)"/gi, idOf: (h) => { const m = String(h).match(/\/videos\/(\d+)/); return m ? m[1] : null; }, embed: null, base: "https://www.porndig.com", referer: "https://www.porndig.com/" },
  { id: "porn300",   name: "Porn300",   search: (q) => `https://www.porn300.com/search/?s=${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/www\.porn300\.com\/video\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/\/video\/([^\/]+)/); return m ? m[1] : null; }, embed: null, base: "https://www.porn300.com", referer: "https://www.porn300.com/" },
  { id: "motherless", name: "Motherless", search: (q) => `https://motherless.com/search?term=${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/motherless\.com\/[A-Za-z0-9]{4,}\/?[^"<>]*)"(?![^<>]*rel)/gi, idOf: null, embed: null, base: "https://motherless.com", referer: "https://motherless.com/" },
  { id: "highporn",  name: "Highporn",  search: (q) => `https://highporn.net/?search=${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/highporn\.net\/watch\/\d+[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/\/watch\/(\d+)/); return m ? m[1] : null; }, embed: null, base: "https://highporn.net", referer: "https://highporn.net/" },
  { id: "fapello",   name: "Fapello",   search: (q) => `https://fapello.com/search/?q=${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/fapello\.com\/[a-z0-9-]{2,}\/)"/gi, idOf: null, embed: null, base: "https://fapello.com", referer: "https://fapello.com/" },
  { id: "smutty",    name: "Smutty",    search: (q) => `https://www.smutty.com/search/${encodeURIComponent(q)}`, linkRe: /href="(https:\/\/www\.smutty\.com\/video\/\d+[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/\/video\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://www.smutty.com/embed/${i}`, base: "https://www.smutty.com", referer: "https://www.smutty.com/" },
  { id: "porntrex",   name: "Porntrex",   search: (q) => `https://porntrex.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/porntrex\.com\/video\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/porntrex\.com\/video\/(\d+)/); return m ? m[1] : null; }, embed: null, base: "https://porntrex.com", referer: "https://porntrex.com/" },
  { id: "hclips",     name: "HClips",     search: (q) => `https://hclips.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/hclips\.com\/watch\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/hclips\.com\/watch\/([a-z0-9-]+)/); return m ? m[1] : null; }, embed: (i) => `https://hclips.com/embed/${i}/`, base: "https://hclips.com", referer: "https://hclips.com/" },
  { id: "wankoz",     name: "Wankoz",     search: (q) => `https://wankoz.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/wankoz\.com\/watch\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/wankoz\.com\/watch\/([a-z0-9-]+)/); return m ? m[1] : null; }, embed: (i) => `https://wankoz.com/embed/${i}/`, base: "https://wankoz.com", referer: "https://wankoz.com/" },
  { id: "pornhoarder", name: "PornHoarder", search: (q) => `https://pornhoarder.tv/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/pornhoarder\.tv\/watch\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/pornhoarder\.tv\/watch\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://pornhoarder.tv/embed/${i}`, base: "https://pornhoarder.tv", referer: "https://pornhoarder.tv/" },
  { id: "porndoe",    name: "Porndoe",    search: (q) => `https://www.porndoe.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/www\.porndoe\.com\/video\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/porndoe\.com\/video\/([a-z0-9-]+)/); return m ? m[1] : null; }, embed: null, base: "https://www.porndoe.com", referer: "https://www.porndoe.com/" },
  { id: "gotporn",    name: "GotPorn",    search: (q) => `https://www.gotporn.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/www\.gotporn\.com\/videos\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/gotporn\.com\/videos\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://www.gotporn.com/comments/embed/${i}`, base: "https://www.gotporn.com", referer: "https://www.gotporn.com/" },
  { id: "xporner",    name: "xPorner",    search: (q) => `https://xporner.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/xporner\.com\/v\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/xporner\.com\/v\/(\d+)/); return m ? m[1] : null; }, embed: null, base: "https://xporner.com", referer: "https://xporner.com/" },
  { id: "pornky",     name: "Pornky",     search: (q) => `https://www.pornky.com/tags/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/www\.pornky\.com\/videos\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/pornky\.com\/videos\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://www.pornky.com/embed/${i}`, base: "https://www.pornky.com", referer: "https://www.pornky.com/" },
  { id: "hdzog",      name: "HDzog",      search: (q) => `https://hdzog.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/hdzog\.com\/videos\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/hdzog\.com\/videos\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://hdzog.com/embed/${i}`, base: "https://hdzog.com", referer: "https://hdzog.com/" },
  { id: "jizzbunker", name: "JizzBunker", search: (q) => `https://jizzbunker.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/jizzbunker\.com\/\d+\/[^"]+\.html)"/gi, idOf: (h) => { const m = String(h).match(/jizzbunker\.com\/(\d{5,})\//); return m ? m[1] : null; }, embed: (i) => `https://jizzbunker.com/embed/${i}`, base: "https://jizzbunker.com", referer: "https://jizzbunker.com/" },
  { id: "xvideosred", name: "XVideosRed", search: (q) => `https://www.xvideosred.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/www\.xvideosred\.com\/videos\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/xvideosred\.com\/videos\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://www.xvideosred.com/embedframe/${i}`, base: "https://www.xvideosred.com", referer: "https://www.xvideosred.com/" },
  { id: "yourporn",   name: "YourPorn",   search: (q) => `https://yourporn.sexy/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/yourporn\.sexy\/watch\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/yourporn\.sexy\/watch\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://yourporn.sexy/embed/${i}`, base: "https://yourporn.sexy", referer: "https://yourporn.sexy/" },
  { id: "drivetube",  name: "DriveTube",  search: (q) => `https://drivetube.site/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/drivetube\.site\/watch\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/drivetube\.site\/watch\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://drivetube.site/embed/${i}`, base: "https://drivetube.site", referer: "https://drivetube.site/" },
  { id: "vjav",       name: "vjav",       search: (q) => `https://vjav.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/vjav\.com\/[^"]*\/(\d{4,})[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/(\d{4,})/); return m ? m[1] : null; }, embed: null, base: "https://vjav.com", referer: "https://vjav.com/" },
  { id: "youporner",  name: "YouPorner",  search: (q) => `https://www.youporner.net/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/www\.youporner\.net\/[^"]+\/\d+[^"]*)"/gi, idOf: (h) => { const m = String(h).match(/(\d{4,})/); return m ? m[1] : null; }, embed: null, base: "https://www.youporner.net", referer: "https://www.youporner.net/" },
  { id: "gbish",      name: "GBish",      search: (q) => `https://gbish.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/gbish\.com\/videos\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/gbish\.com\/videos\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://gbish.com/embed/${i}`, base: "https://gbish.com", referer: "https://gbish.com/" },
  { id: "simpsonxxx", name: "SimpsonXXX", search: (q) => `https://www.simpsonxxx.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/www\.simpsonxxx\.com\/videos\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/simpsonxxx\.com\/videos\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://www.simpsonxxx.com/embed/${i}`, base: "https://www.simpsonxxx.com", referer: "https://www.simpsonxxx.com/" },
  { id: "porncorn",   name: "PornCorn",   search: (q) => `https://porncorn.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/porncorn\.com\/watch\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/porncorn\.com\/watch\/(\d+)/); return m ? m[1] : null; }, embed: (i) => `https://porncorn.com/embed/${i}`, base: "https://porncorn.com", referer: "https://porncorn.com/" },
  { id: "streamwhat", name: "StreamWhat", search: (q) => `https://www.streamwhat.com/search/${encodeURIComponent(q)}/`, linkRe: /href="(https:\/\/www\.streamwhat\.com\/videos\/[^"]+)"/gi, idOf: (h) => { const m = String(h).match(/streamwhat\.com\/videos\/(\d+)/); return m ? m[1] : null; }, embed: null, base: "https://www.streamwhat.com", referer: "https://www.streamwhat.com/" },
];

const PORNPIKS_CFG = { id: "pornpics", name: "Pornpics", category: "uncensored" };

async function scrapeTube(cfg, q, limit) {
  const html = await fetchHtmlLenient(cfg.search(q), cfg.timeout || 9000).catch(() => "");
  if (!html) return [];
  const out = [];
  const seen = new Set();
  const re = new RegExp(cfg.linkRe.source, "gi");
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    const href = String(m[1] || "");
    const key = cfg.idOf ? cfg.idOf(href) : href;
    if (!key || seen.has(key) || isBlacklistedUrl(href)) continue;
    seen.add(key);
    // context: plenty of room before AND after the link (thumbnails sit right after the <a>)
    const ctx = html.slice(Math.max(0, m.index - 700), m.index + 1400);
    let thumb = "";
    const imgRe = /<img[^>]+(?:data-src|src)="(https?:[^"]+\.(?:jpe?g|png|webp)[^"]*)"/gi;
    let im;
    while ((im = imgRe.exec(ctx))) {
      const u = im[1].replace(/&amp;/g, "&");
      if (/blank|pixel|lightbox|spacer|placeholder/i.test(u)) continue;
      thumb = u; break;
    }
    let title = "";
    const GENERIC_UI_TITLES = /^(?:verify|enter|search|next|previous|page|category|channel|home|sign\s*[^"]*|watch\s*now|play\s*now|download|share|embed|report|login|register|menu|close|back|more|view|visit|click\s*here)[^"]*$/i;
    // Strongest signal: the visible text of the exact anchor we matched
    // (porndig links the real title to the video, then a 2nd thumbnail link
    // whose <img alt> carries a generic age-gate overlay).
    const anchorTail = html.slice(m.index, m.index + 1000).slice(0, 1000);
    const tAnchorBody = />([\s\S]{0,220}?)<\/a>/i.exec(anchorTail);
    const tAnchor = tAnchorBody ? tAnchorBody[1].replace(/<[^>]*>/g, "").trim() : "";
    const TIMECODE_ONLY = /^[\d:\.\s]+(?:p|hd|sd|k|480|720|1080|\d{3,4}p)*$/i;
    const tPara = ctx.match(/<p[^>]*class="[^"]*title[^"]*"[^>]*>([\s\S]{0,220}?)<\/p>/i);
    const tImg = ctx.match(/<img[^>]+alt="([^"]{4,200})"/);
    const tAttr = ctx.match(/title="([^"]{4,200})"/);
    let candidates = [tAnchor, tPara ? tPara[1].replace(/<[^>]*>/g, "").trim() : "", tImg ? tImg[1].trim() : "", tAttr ? tAttr[1].trim() : ""]
      .filter(Boolean);
    if (!candidates.length) {
      title = decodeEntities(String(href.split("/").pop() || "").replace(/[_+-]+/g, " ").split("?")[0].trim());
    } else {
      // pick the first non-generic title; age-gate overlays inject "Verify your age"
      // attributes near cards, so skip UI boilerplate and use the real one.
      title = candidates.find((c) => !GENERIC_UI_TITLES.test(c) && !TIMECODE_ONLY.test(c)) || candidates[0];
    }
    const url = href.startsWith("http") ? href : (cfg.base || "") + href;
    out.push({
      videoUrl: url,
      pageUrl: url,
      embedUrl: cfg.embed ? cfg.embed(key) : "",
      thumbnail: thumb,
      title: decodeEntities(title),
      provider: cfg.name,
      sourceId: cfg.id,
      category: "uncensored",
      kind: cfg.embed ? "embed" : "website",
      referer: cfg.referer || "",
      duration: 0, width: 0, height: 0,
    });
  }
  return out;
}

// Image adapter for the tube video sites — their search pages carry real
// photo thumbnails, so they double as uncensored image sources. Images are the
// thumbnail extracted by scrapeTube (small but real), with the original page
// kept as the deep link. Later merge filters still apply (blank box = real).
const IMAGE_TUBE_SUBSET_IDS = new Set([
  "xvideos", "xnxx", "xhamster", "pornhub", "spankbang", "redtube", "youporn",
  "tube8", "beeg", "tnaflix", "youjizz", "porndig", "jizzbunker", "gotporn",
  "hdzog", "porntrex", "smutty", "hclips", "wankoz", "porn300",
]);
const IMAGE_TUBE_SOURCES = TUBE_SITES
  .filter((t) => IMAGE_TUBE_SUBSET_IDS.has(t.id))
  .map((t) => ({
    ...t,
    // Image thumbnails don't need the long video-page timeouts; cap so a
    // blocked site settles fast and the image scraper stays snappy.
    timeout: Math.min(t.timeout || 9000, 5500),
    _fn: searchTubeImages,
  }));

async function searchTubeImages(cfg, q, limit) {
  const vids = await scrapeTube(cfg, q, limit);
  return vids
    .filter((v) => v.thumbnail)
    .map((v) => ({
      imageUrl: v.thumbnail,
      thumbnail: v.thumbnail,
      title: v.title || `${cfg.name} image`,
      tags: "",
      url: v.pageUrl || v.videoUrl || "",
      width: 0, height: 0,
      provider: cfg.name,
      sourceId: cfg.id,
      category: "uncensored",
      referer: cfg.referer || "",
    }));
}

async function searchPornpicsVideosEnhanced(source, q, limit) {
  const results = await searchPornpicsVideos(q, limit).catch(() => []);
  return results.map((r) => ({ ...r, provider: PORNPIKS_CFG.name, sourceId: PORNPIKS_CFG.id, category: PORNPIKS_CFG.category, kind: "website", referer: "https://www.pornpics.com/" }));
}

function attachBingThumbs(results, html) {
  const tseRe = /(https:\/\/tse\d?\.mm\.bing\.net\/th\?[^"']+)/g;
  const thumbs = [...(html.matchAll(tseRe) || [])].map((x) => x[1]);
  results.forEach((r, i) => { if (!r.thumbnail && thumbs[i]) r.thumbnail = thumbs[i]; });
  return results;
}

async function searchBingVideosEnhanced(source, q, limit, uncensored) {
  const safeSearch = uncensored ? "off" : "strict";
  const url = `https://www.bing.com/videos/search?q=${encodeURIComponent(q)}&adlt=${safeSearch}`;
  const html = await fetchHtml(url, 8000).catch(() => "");
  if (!html) return [];
  const results = parseBingVideos(html, limit);
  return attachBingThumbs(results, html).map((r) => ({
    ...r,
    provider: "Bing Videos",
    sourceId: "bing",
    category: "normal",
    kind: "website",
    referer: "https://www.bing.com/",
    duration: 0, width: 0, height: 0,
  }));
}

async function searchDuckDuckGoVideosEnhanced(source, q, limit) {
  const results = await searchDuckDuckGoVideos(q, limit).catch(() => []);
  return results.map((r) => ({ ...r, provider: "DuckDuckGo", sourceId: "duckduckgo", category: "normal", kind: "website", referer: "https://duckduckgo.com/", duration: 0, width: 0, height: 0 }));
}

// Pixabay stock videos (normal/SFW, direct CDN mp4s in the static HTML).
async function searchPixabayVideos(q, limit) {
  const url = `https://pixabay.com/videos/search/${encodeURIComponent(q.trim())}/`;
  const html = await fetchHtml(url, 8000).catch(() => "");
  if (!html) return [];
  const found = [];
  const seen = new Set();
  // Direct CDN file URLs appear verbatim in the search page HTML.
  const re = /(https:\/\/cdn\.pixabay\.com\/video\/[^"'<>]+?\.(?:mp4|mov[^"'<>]*))/gi;
  let m;
  while ((m = re.exec(html)) && found.length < limit) {
    const u = String(m[1]).replace(/&amp;/g, "&");
    if (seen.has(u) || isBlacklistedUrl(u)) continue;
    seen.add(u);
    const titleMatch = html.slice(Math.max(0, m.index - 400), m.index).match(/img[^>]+alt="([^"]{2,160})"/i);
    const thumbMatch = html.slice(Math.max(0, m.index - 900), m.index).match(/(https:\/\/cdn\.pixabay\.com\/video\/[^"'<>]+?\.(?:jpg|webp)[^"'<>]*)/i);
    found.push({
      videoUrl: u,
      pageUrl: url,
      thumbnail: thumbMatch ? thumbMatch[1].replace(/&amp;/g, "&") : "",
      title: titleMatch ? titleMatch[1] : `Pixabay video ${q}`,
      provider: "Pixabay",
      sourceId: "pixabay",
      category: "normal",
      kind: "file",
      referer: "https://pixabay.com/",
      duration: 0, width: 0, height: 0,
    });
  }
  return found;
}

// ── Full source catalog (54 sources: 32 uncensored + 22 normal) ──────
const VIDEO_SOURCES = [
  ...BOORU_SOURCES.map((b) => ({ ...b, _fn: searchBooru })),
  ...E621_SOURCES,
  { id: "4chan-b",  name: "4chan /b/",  category: "uncensored", board: "b",   _fn: searchFourchan },
  { id: "4chan-r9k", name: "4chan /r9k/", category: "uncensored", board: "r9k", _fn: searchFourchan },
  { id: "4chan-v",  name: "4chan /v/",  category: "normal",     board: "v",   _fn: searchFourchan },
  { id: "4chan-t",  name: "4chan /t/",  category: "normal",     board: "t",   _fn: searchFourchan },
  { id: "eporner",  name: "EPorner",    category: "uncensored", _fn: searchEporner },
  { id: "wikimedia", name: "Wikimedia Commons", category: "normal", _fn: searchWikimedia },
  { id: "archive",  name: "Internet Archive",  category: "normal", _fn: searchArchiveOrg },
  { id: "openverse", name: "Openverse", category: "normal", _fn: searchOpenverseVideos },
  { id: "dailymotion", name: "Dailymotion", category: "normal", _fn: searchDailymotion },
  { id: "youtube",  name: "YouTube",    category: "normal",     _fn: searchInvidious },
  { id: "instagram", name: "Instagram", category: "normal",     _fn: searchInstagram },
  { id: "facebook", name: "Facebook",   category: "normal",     _fn: searchFacebook },
  ...PEERTUBE_INSTANCES.map((p) => ({ id: p.id, name: `PeerTube (${p.host.replace(/^https?:\/\//, "")})`, category: "normal", host: p.host, _fn: searchPeertube })),
  ...TUBE_SITES.map((t) => ({ ...t, category: "uncensored", _fn: scrapeTube })),
  { id: "pornpics", name: "Pornpics",   category: "uncensored", _fn: searchPornpicsVideosEnhanced },
  { id: "reddit-x", name: "Reddit NSFW", category: "uncensored", subs: ["SexVideos", "NSFW_videos", "pornvideos", "WatchItForThePlot"], _fn: searchReddit },
  { id: "reddit",   name: "Reddit",     category: "normal",     subs: ["videos", "funny", "PublicFreakout", "aww"], _fn: searchReddit },
  { id: "bing",     name: "Bing Videos", category: "normal",    _fn: searchBingVideosEnhanced },
  { id: "duckduckgo", name: "DuckDuckGo", category: "normal",   _fn: searchDuckDuckGoVideosEnhanced },
  { id: "pixabay", name: "Pixabay",    category: "normal",     _fn: searchPixabayVideos },
];

function decodeEntities(text) {
  return String(text == null ? "" : text)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x?([0-9a-f]{2,6});/gi, (m, n) => { try { return String.fromCodePoint(parseInt(n, 16)); } catch (_) { return m; } })
    .replace(/&(\d+);/g, (m, n) => { try { return String.fromCodePoint(parseInt(n, 10)); } catch (_) { return m; } })
    .trim();
}

function getVideoSources() {
  const list = VIDEO_SOURCES.map((s) => ({ id: s.id, name: s.name, category: s.category }));
  return {
    total: list.length,
    uncensored: list.filter((s) => s.category === "uncensored").length,
    normal: list.filter((s) => s.category === "normal").length,
    sources: list,
  };
}

// Custom video provider — generic HTML scraper for user-specified URLs
async function searchCustomVideoProvider(provider, query, limit) {
  const urlTemplate = String(provider.url || "").trim();
  if (!urlTemplate) return [];
  let searchUrl;
  if (urlTemplate.includes("{q}")) {
    searchUrl = urlTemplate.replace(/\{q\}/g, encodeURIComponent(query));
  } else if (urlTemplate.includes("?")) {
    searchUrl = urlTemplate + "&q=" + encodeURIComponent(query);
  } else {
    searchUrl = urlTemplate + "?q=" + encodeURIComponent(query);
  }
  const html = await fetchHtmlLenient(searchUrl, 12000).catch(() => "");
  if (!html) return [];
  // Extract video URLs from the HTML
  const videoRe = /(?:src|href|data-src)="(https?:[^"]+\.(?:mp4|webm|ogv|m3u8)[^"]*)"/gi;
  const imgRe = /<img[^>]+(?:data-src|src)="(https?:[^"]+\.(?:jpe?g|png|webp)[^"]*)"/gi;
  const results = [];
  const seen = new Set();
  let m;
  while ((m = videoRe.exec(html)) && results.length < limit) {
    const videoUrl = m[1].replace(/&amp;/g, "&");
    if (seen.has(videoUrl)) continue;
    seen.add(videoUrl);
    results.push({
      videoUrl,
      pageUrl: searchUrl,
      thumbnail: "",
      title: query,
      provider: provider.name || "custom-video",
      sourceId: provider.id || "custom-video",
      category: provider.category || "normal",
      kind: isDirectVideoUrl(videoUrl) ? "file" : "website",
      referer: searchUrl,
    });
  }
  // If no video URLs found, try to extract image thumbnails as a fallback
  if (results.length === 0) {
    while ((m = imgRe.exec(html)) && results.length < limit) {
      const imageUrl = m[1].replace(/&amp;/g, "&");
      if (seen.has(imageUrl)) continue;
      if (/blank|pixel|spacer|placeholder|logo|icon/i.test(imageUrl)) continue;
      seen.add(imageUrl);
      results.push({
        videoUrl: imageUrl,
        pageUrl: searchUrl,
        thumbnail: imageUrl,
        title: query,
        provider: provider.name || "custom-video",
        sourceId: provider.id || "custom-video",
        category: provider.category || "normal",
        kind: "website",
        referer: searchUrl,
      });
    }
  }
  return results;
}

const VIDEO_SEARCH_CACHE = new Map(); // query|category -> { ts, results }
const VIDEO_SEARCH_CACHE_TTL_MS = 60 * 1000;

async function searchVideos(query, count = 20, type = "", uncensored = true, options = {}) {
  const q = (String(query || "").trim() + (type ? " " + String(type).trim() : "")).trim();
  if (!q) return [];
  // Ask each source for enough to cover the full count after dedup.
  const needed = Math.max(count, Math.min(count * 5, 160));
  const rawCat = String(options.category || "").trim();
  const cat = rawCat === "uncensored" || rawCat === "normal" ? rawCat : "";
  // Blank style box = real videos. Drawn/anime sources (boorus, e621) opt in
  // only when the style box asks for anime-style content.
  const animeMode = styleWantsAnime(type);

  // Scraper settings: per-provider enable/disable + custom providers
  const scraperSettings = options.settings || {};
  const providerConfigs = scraperSettings.providers || {};
  const customProviders = Array.isArray(scraperSettings.customProviders) ? scraperSettings.customProviders : [];
  const isEnabled = (id) => {
    const cfg = providerConfigs[id];
    return !cfg || cfg.enabled !== false;
  };

  const targets = VIDEO_SOURCES.filter((s) => {
    if (cat && s.category !== cat) return false;
    if (!cat && !uncensored && s.category !== "normal") return false;
    if (!animeMode && s.id && isDrawnAnimeSource(s.id)) return false; // real default: no anime/drawn sources
    if (!isEnabled(s.id)) return false;
    return true;
  });

  // Add custom providers as targets
  const allTargets = [...targets];
  for (const cp of customProviders) {
    if (!cp.url || !cp.name) continue;
    if (!cat || cp.category === cat) {
      allTargets.push({
        id: cp.id || `vcustom-${cp.name}`,
        name: cp.name,
        category: cp.category || "normal",
        _fn: (source, query, limit) => searchCustomVideoProvider(cp, query, limit),
      });
    }
  }

  const cacheKey = `${q}|${count}|${cat}`;
  const cached = VIDEO_SEARCH_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.ts < VIDEO_SEARCH_CACHE_TTL_MS) {
    return cached.results.slice(0, count);
  }

  // Parallel fan-out; wait for every source (or the hard deadline) so the final
  // merge sees all of them. Round-robin across the uncensored-first buckets so
  // one fast tube site can't drown out the other sources, and keep exactly the
  // requested count.
  const deadlineMs = Number(options.timeoutMs) || 25000;
  const raw = new Array(allTargets.length).fill([]);

  const normalize = (it, s) => ({
    videoUrl: it.videoUrl,
    pageUrl: it.pageUrl || it.videoUrl,
    embedUrl: it.embedUrl || "",
    thumbnail: it.thumbnail || "",
    title: decodeEntities(it.title) || "",
    provider: it.provider || s.name || "",
    sourceId: it.sourceId || s.id || "",
    category: it.category || s.category || "normal",
    kind: it.kind || (isDirectVideoUrl(it.videoUrl) ? "file" : "website"),
    referer: it.referer || "",
    duration: Number(it.duration) || 0,
    width: Number(it.width) || 0,
    height: Number(it.height) || 0,
  });

  await new Promise((resolve) => {
    let settled = 0;
    let resolved = false;
    const finishNow = () => { if (!resolved) { resolved = true; clearTimeout(timer); resolve(); } };
    const timer = setTimeout(finishNow, deadlineMs);
    allTargets.forEach((s, i) => {
      const fn = s._fn;
      if (!fn) { raw[i] = []; settled += 1; if (settled >= allTargets.length) finishNow(); return; }
      // Some providers are (source, q, limit), others are (q, limit) — dispatch
      // on arity so functions like searchDailymotion/searchInvidious don't
      // receive the source object as their query and silently return [].
      const args = fn.length >= 3 ? [s, q, needed] : [q, needed];
      Promise.resolve(fn(...args))
        .then((items) => { raw[i] = Array.isArray(items) ? items : []; })
        .catch(() => { raw[i] = []; })
        .finally(() => {
          settled += 1;
          if (settled >= allTargets.length) finishNow();
        });
    });
  });

  const merged = [];
  const seen = new Set();

  // Calculate quotas per provider based on weights (total weight = 100)
  const totalWeight = allTargets.reduce((sum, s) => sum + (providerConfigs[s.id]?.weight ?? 50), 0);
  const quotas = allTargets.map((s) => {
    const w = providerConfigs[s.id]?.weight ?? 50;
    return Math.round((w / (totalWeight || 1)) * count);
  });
  let quotaSum = quotas.reduce((a, b) => a + b, 0);
  let qi = 0;
  while (quotaSum < count && qi < allTargets.length) { quotas[qi]++; quotaSum++; qi++; }
  while (quotaSum > count && qi < allTargets.length) { if (quotas[qi] > 0) { quotas[qi]--; quotaSum--; } qi++; }

  // Fill each provider up to its quota
  for (let j = 0; j < allTargets.length; j++) {
    const s = allTargets[j];
    const quota = quotas[j];
    if (quota <= 0) continue;
    const items = raw[j] || [];
    let taken = 0;
    for (const it of items) {
      if (taken >= quota) break;
      if (!it || !it.videoUrl || seen.has(it.videoUrl) || isBlacklistedUrl(it.videoUrl)) continue;
      if (!animeMode && isDrawnOrAnime(it)) continue;
      const resultCat = it.category || s.category || "normal";
      if (cat && resultCat !== cat) continue;
      seen.add(it.videoUrl);
      merged.push(normalize(it, s));
      taken++;
    }
  }

  // Top-up from remaining results if under-filled
  if (merged.length < count) {
    for (let j = 0; j < allTargets.length; j++) {
      if (merged.length >= count) break;
      const s = allTargets[j];
      const items = raw[j] || [];
      for (const it of items) {
        if (merged.length >= count) break;
        if (!it || !it.videoUrl || seen.has(it.videoUrl) || isBlacklistedUrl(it.videoUrl)) continue;
        if (!animeMode && isDrawnOrAnime(it)) continue;
        const resultCat = it.category || s.category || "normal";
        if (cat && resultCat !== cat) continue;
        seen.add(it.videoUrl);
        merged.push(normalize(it, s));
      }
    }
  }

  const results = merged.slice(0, count);
  VIDEO_SEARCH_CACHE.set(cacheKey, { ts: Date.now(), results });
  return results;
}

module.exports = {
  webSearch,
  searchImages,
  searchVideos,
  searchBingImages,
  getVideoSources,
  getImageSources,
  resolveVideoUrl,
};
