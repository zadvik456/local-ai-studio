// Tauri API helper for desktop mode, falling back to HTTP/Mock in browser
// Lazy-loaded to avoid bundling Tauri internals in browser mode
import { SD_CPP_OPTION_KEYS } from "../components/SdCppSelectors";
let _tauriInvoke = null;
let _tauriInvokePromise = null;
async function getTauriInvoke() {
  if (_tauriInvoke) return _tauriInvoke;
  if (!_tauriInvokePromise) {
    _tauriInvokePromise = import("@tauri-apps/api/core").then(mod => {
      _tauriInvoke = mod.invoke;
      return _tauriInvoke;
    });
  }
  return _tauriInvokePromise;
}

// Helper to check if running inside Tauri desktop container
export const isTauri = () => {
  return typeof window !== "undefined" && window.__TAURI_INTERNALS__ !== undefined;
};

// Cached hardware specs
let cachedSpecs = null;
let cachedBackendPort = null;
export const EXPECTED_SERVER_BUILD = "text-image-v1";

export const isLocalServerMode = () => {
  if (typeof window === "undefined") return false;
  return window.location.protocol === "http:" || window.location.protocol === "https:";
};

async function getBackendPort() {
  if (isLocalServerMode()) {
    try {
      const status = await getBackendStatus();
      const port = Number(status?.port);
      if (Number.isInteger(port) && port > 0) {
        cachedBackendPort = port;
        return port;
      }
    } catch (_) {}
  }
  if (cachedBackendPort) return cachedBackendPort;
  return 8080;
}

async function getBackendBaseUrl() {
  if (!isTauri() && isLocalServerMode()) {
    return "";
  }
  return `http://127.0.0.1:${await getBackendPort()}`;
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / (1024 ** idx)).toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function normalizeModel(model) {
  if (typeof model === "string") {
    return { filename: model, sizeBytes: 0, size: "Unknown", type: "main" };
  }
  return {
    filename: model?.filename || model?.name || "",
    name: model?.name || model?.filename || "",
    sizeBytes: Number(model?.sizeBytes || 0),
    size: model?.size || (model?.sizeBytes ? formatBytes(model.sizeBytes) : "Unknown"),
    format: model?.format || "Local Weights File",
    backendType: model?.backendType || "",
    resolution: model?.resolution || "",
    isProjector: Boolean(model?.isProjector),
    type: model?.type || "main",
  };
}

async function readJsonResponse(res, fallbackMessage = "The local server returned an invalid response.") {
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text || "{}");
  } catch (_) {
    const looksLikeHtml = text.trim().startsWith("<!doctype") || text.trim().startsWith("<html");
    throw new Error(looksLikeHtml ? "The local server is serving an older frontend/API. Restart the image generator." : fallbackMessage);
  }

  if (!res.ok || data.ok === false) {
    if (data.error === "Unknown API endpoint") {
      throw new Error("Restart the image generator so the local server loads the latest API.");
    }
    throw new Error(data.error || `Request failed (HTTP ${res.status})`);
  }
  return data;
}

export async function getHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Health request failed (HTTP ${res.status})`);
    updateCachedServerInfo(data);
    return {
      ...data,
      stale: data.build !== EXPECTED_SERVER_BUILD,
    };
  } catch (err) {
    return {
      ok: false,
      stale: true,
      build: "unknown",
      issues: [err.message || "Could not reach the local server."],
      checks: [],
      ports: {},
    };
  }
}

export function getCachedServerInfo() {
  return window.__serverInfo || { server_url: "http://localhost:1420", openai_url: "http://localhost:1420/v1", lan_server_url: null, lan_openai_url: null, api_key_required: false, active_model: null };
}

export function updateCachedServerInfo(data) {
  window.__serverInfo = {
    server_url: data.server_url || `http://localhost:1420`,
    openai_url: data.openai_url || `http://localhost:1420/v1`,
    bind_url: data.bind_url || null,
    bind_openai_url: data.bind_openai_url || null,
    lan_server_url: data.lan_server_url || null,
    lan_openai_url: data.lan_openai_url || null,
    api_key_required: Boolean(data.api_key_required),
    active_model: data.active_model || null,
  };
}

export async function getDiagnostics() {
  const res = await fetch("/api/diagnostics");
  return await readJsonResponse(res, "The local server returned invalid diagnostics.");
}

export async function getCleanupCandidates() {
  const res = await fetch("/api/cleanup-candidates");
  const data = await readJsonResponse(res, "The local server returned invalid cleanup data.");
  return data.candidates || [];
}

export async function cleanupCandidates(ids) {
  const res = await fetch("/api/cleanup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  return await readJsonResponse(res, "The local server returned invalid cleanup data.");
}

// Get CPU and GPU specifications
export async function getHardwareSpecs() {
  if (cachedSpecs) return cachedSpecs;

  if (isTauri()) {
    try {
      cachedSpecs = await (await getTauriInvoke())("get_hardware_specs");
      return cachedSpecs;
    } catch (e) {
      console.warn("Failed to get hardware specs via Tauri, using fallback:", e);
    }
  }

  if (isLocalServerMode()) {
    try {
      const res = await fetch("/api/hardware-specs");
      if (res.ok) {
        cachedSpecs = await res.json();
        return cachedSpecs;
      }
    } catch (e) {
      console.warn("Failed to get hardware specs from local server:", e);
    }
  }

  // Static preview fallback. Do not invent host hardware.
  cachedSpecs = {
    os_name: "Unavailable",
    cpu_name: "Unavailable",
    cpu_cores_physical: 4,
    cpu_cores_logical: 4,
    ram_total_gb: 0,
    gpu_name: "Unavailable",
  };
  return cachedSpecs;
}

// Get CPU/RAM/VRAM real-time utilization
export async function getTelemetry() {
  if (isTauri()) {
    try {
      const stats = await (await getTauriInvoke())("get_telemetry");
      return stats;
    } catch (e) {
      // Ignore and use fallback
    }
  }

  if (isLocalServerMode()) {
    try {
      const res = await fetch("/api/telemetry");
      if (res.ok) {
        return await res.json();
      }
    } catch (_) {}
  }

  return {
    cpu_usage: 0,
    ram_used_gb: 0,
    ram_total_gb: 0,
    gpu_name: "Unavailable",
    vram_used_gb: 0,
    vram_total_gb: 0,
  };
}

export async function getBackendOptions() {
  if (isLocalServerMode()) {
    try {
      const res = await fetch("/api/backend-options");
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn("Failed to get backend options from local server:", e);
    }
  }

  return {
    options: [{ id: "cpu", label: "CPU", available: true }],
    cudaAvailable: false,
    vulkanAvailable: false,
    defaultBackendType: "cpu",
  };
}

export async function downloadBackend(backendId) {
  const res = await fetch("/api/download-backend", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ backend_id: backendId }),
  });
  return await readJsonResponse(res, "The local server returned an invalid backend download response.");
}

// Get list of model files on the USB
export async function listLocalModels() {
  if (isTauri()) {
    try {
      return await (await getTauriInvoke())("list_local_models");
    } catch (e) {
      console.warn("Failed to list local models via Tauri:", e);
    }
  }

  if (isLocalServerMode()) {
    return await listModelsFromDisk();
  }

  // Static preview fallback: show only models the user imported in this browser.
  let saved = localStorage.getItem("imported-models");
  if (saved === null) {
    localStorage.setItem("imported-models", JSON.stringify([]));
    saved = "[]";
  }
  const imported = JSON.parse(saved);
  return imported.map(normalizeModel);
}

// Start (or restart) backend stable-diffusion.cpp server with correct CLI flags
// In web/portable mode this calls serve.cjs management API which restarts the
// sd-vulkan.exe process with --steps, --cfg-scale, --sampling-method flags.
export async function startServer(modelPath, constraints) {
  const backendPort = await getBackendPort();
  if (isTauri()) {
    const launchParams = {
      model_path: modelPath,
      port: backendPort,
      use_gpu: constraints.useGpu !== false,
      backend_type: constraints.backendType || (constraints.useGpu === false ? "cpu" : "auto"),
      threads: constraints.threads || 8,
    };
    return await (await getTauriInvoke())("start_server", { params: launchParams });
  }

  // Web/portable mode — call serve.cjs management API
  const backendType = constraints.backendType || (constraints.useGpu === false ? "cpu" : "auto");
  const modelName = modelPath ? modelPath.split(/[\\/]/).pop() : null;
  const isOpenVinoBackend = backendType === "openvino-npu";
  const requestModel = isOpenVinoBackend && /\.(safetensors|ckpt|gguf)$/i.test(modelName || "")
    ? null
    : modelName;

  // Fetch current backend settings to preserve companions when the caller
  // (e.g. Generator tab) doesn't know about them.
  let existingCompanions = {};
  try {
    const bs = await getBackendStatus();
    if (bs?.settings) {
      const s = bs.settings;
      if (s.vae)    existingCompanions.vae = s.vae;
      if (s.clipL)  existingCompanions.clip_l = s.clipL;
      if (s.clipG)  existingCompanions.clip_g = s.clipG;
      if (s.t5xxl)  existingCompanions.t5xxl = s.t5xxl;
      if (s.llm)    existingCompanions.llm = s.llm;
      if (s.uncondDiffusionModel) existingCompanions.uncond_diffusion_model = s.uncondDiffusionModel;
      if (s.highNoiseDiffusionModel) existingCompanions.high_noise_diffusion_model = s.highNoiseDiffusionModel;
      if (s.embeddingsConnectors) existingCompanions.embeddings_connectors = s.embeddingsConnectors;
      if (s.tokenizer) existingCompanions.tokenizer = s.tokenizer;
      if (s.audioVae) existingCompanions.audio_vae = s.audioVae;
      if (s.clipVision) existingCompanions.clip_vision = s.clipVision;
      if (s.llmVision) existingCompanions.llm_vision = s.llmVision;
      if (s.audioEncoder) existingCompanions.audio_encoder = s.audioEncoder;
      if (s.taesd) existingCompanions.taesd = s.taesd;
      if (s.controlNet) existingCompanions.control_net = s.controlNet;
      if (s.upscaleModel) existingCompanions.upscale_model = s.upscaleModel;
      if (s.diffusionModel) existingCompanions.diffusion_model = true;
      if (typeof s.offloadToCpu === "boolean") existingCompanions.offload_to_cpu = s.offloadToCpu;
      if (typeof s.eagerLoad === "boolean") existingCompanions.eager_load = s.eagerLoad;
      if (typeof s.batchedCfg === "boolean") existingCompanions.batched_cfg = s.batchedCfg;
      if (s.vaeTileSize) existingCompanions.vae_tile_size = s.vaeTileSize;
      if (s.vaeTileOverlap !== null && s.vaeTileOverlap !== undefined) existingCompanions.vae_tile_overlap = s.vaeTileOverlap;
    }
  } catch (_) {}

  const sdOptions = {};
  for (const key of SD_CPP_OPTION_KEYS) {
    sdOptions[key] = constraints[key] === undefined ? null : constraints[key];
  }

  try {
    const res = await fetch("/api/restart-backend", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model:    requestModel,
        steps:    constraints.steps    || 20,
        cfgScale: constraints.cfgScale || 7.0,
        sampler:  constraints.sampler  || "euler_a",
        scheduler: constraints.scheduler || "auto",
        clipSkip: constraints.clipSkip || 1,
        guidance: constraints.guidance || null,
        rng: constraints.rng || null,
        sampler_rng: constraints.samplerRng || null,
        prediction: constraints.prediction || null,
        lora_apply_mode: constraints.loraApplyMode || null,
        eta: constraints.eta ?? null,
        flow_shift: constraints.flowShift ?? null,
        img_cfg_scale: constraints.imgCfgScale ?? null,
        control_strength: constraints.controlStrength ?? null,
        moe_boundary: constraints.moeBoundary ?? null,
        threads:  constraints.threads  || 8,
        use_gpu:  constraints.useGpu !== false,
        backend_type: backendType,
        width: constraints.width || 512,
        height: constraints.height || 512,
        vae_tiling: constraints.vaeTiling !== false,
        vae_on_cpu: constraints.vaeOnCpu === true,
        flash_attn: constraints.useFlashAttn !== false,
        diffusion_model: constraints.diffusionModel !== undefined
          ? constraints.diffusionModel === true
          : !!existingCompanions.diffusion_model,
        vae: constraints.vae || existingCompanions.vae || null,
        clip_l: constraints.clipL || existingCompanions.clip_l || null,
        clip_g: constraints.clipG || existingCompanions.clip_g || null,
        t5xxl: constraints.t5xxl || existingCompanions.t5xxl || null,
        llm: constraints.llm || existingCompanions.llm || null,
        uncond_diffusion_model: constraints.uncondDiffusionModel || existingCompanions.uncond_diffusion_model || null,
        high_noise_diffusion_model: constraints.highNoiseDiffusionModel || existingCompanions.high_noise_diffusion_model || null,
        embeddings_connectors: constraints.embeddingsConnectors || existingCompanions.embeddings_connectors || null,
        tokenizer: constraints.tokenizer || existingCompanions.tokenizer || null,
        audio_vae: constraints.audioVae || existingCompanions.audio_vae || null,
        clip_vision: constraints.clipVision || existingCompanions.clip_vision || null,
        llm_vision: constraints.llmVision || existingCompanions.llm_vision || null,
        audio_encoder: constraints.audioEncoder || existingCompanions.audio_encoder || null,
        taesd: constraints.taesd || existingCompanions.taesd || null,
        control_net: constraints.controlNet || existingCompanions.control_net || null,
        upscale_model: constraints.upscaleModel || existingCompanions.upscale_model || null,
        sd_options: sdOptions,
        offload_to_cpu: constraints.offloadToCpu === true || existingCompanions.offload_to_cpu === true,
        eager_load: constraints.eagerLoad === true || existingCompanions.eager_load === true,
        batched_cfg: constraints.batchedCfg !== undefined ? constraints.batchedCfg !== false : existingCompanions.batched_cfg !== false,
        vae_tile_size: constraints.vaeTileSize || existingCompanions.vae_tile_size || null,
        vae_tile_overlap: constraints.vaeTileOverlap !== undefined && constraints.vaeTileOverlap !== null
          ? constraints.vaeTileOverlap
          : (existingCompanions.vae_tile_overlap ?? null),
      }),
    });
    const text = await res.text();
    const data = JSON.parse(text || "{}");
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Backend restart failed (HTTP ${res.status})`);
    }
    if (Number.isInteger(Number(data.port)) && Number(data.port) > 0) {
      cachedBackendPort = Number(data.port);
    }
    console.log("Backend restart:", data.message);
    return data.message;
  } catch (e) {
    console.warn("Could not reach management API:", e.message);
    if (isLocalServerMode()) {
      throw e;
    }
    return "Backend management unavailable";
  }
}

// Stop backend server
export async function stopServer() {
  if (isTauri()) {
    return await (await getTauriInvoke())("stop_server");
  }
  try {
    await fetch("/api/stop-backend", { method: "POST" });
  } catch (_) {}
  return "Backend stopped";
}

// Get current backend status and active settings
export async function getBackendStatus() {
  try {
    const r = await fetch("/api/backend-status");
    return await r.json();
  } catch (_) {
    return { ready: false, settings: {} };
  }
}

export async function fetchWebSample(prompt, limit = 10) {
  try {
    const res = await fetch("/api/image/web-sample", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, limit }),
    });
    const data = await res.json();
    if (!data.ok) return null;
    return {
      images: (data.images || []).map(img => ({
        b64: img.b64,
        contentType: img.contentType,
        url: img.url,
        title: img.title,
        width: img.width,
        height: img.height,
      })),
      source: data.source,
    };
  } catch (_) {
    return null;
  }
}

export async function scrapeImages(query, count = 20, type = "", uncensored = false, category = "") {
  try {
    const res = await fetch("/api/image/scraper", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, count, type, uncensored, category }),
    });
    const data = await res.json();
    if (!data.ok) return null;
    return {
      images: (data.images || []).map(img => ({
        url: img.url,
        thumbnail: img.thumbnail || img.url,
        title: img.title || "",
        width: img.width || 0,
        height: img.height || 0,
        provider: img.provider || "",
        category: img.category || "",
        referer: img.referer || "",
        isLocal: img.isLocal || false,
      })),
      total: data.total || 0,
      note: data.note || null,
      sources: data.sources || null,
    };
  } catch (_) {
    return null;
  }
}

export async function getImageSources() {
  try {
    const res = await fetch("/api/image/sources");
    const data = await res.json();
    if (!data.ok) return null;
    return {
      total: data.total || 0,
      uncensored: data.uncensored || 0,
      normal: data.normal || 0,
      sources: data.sources || [],
    };
  } catch (_) {
    return null;
  }
}

// Image scraper settings (provider enable/disable, custom providers)
export async function getImageScraperSettings() {
  try {
    const res = await fetch("/api/image-scraper-settings");
    const data = await res.json();
    if (!data.ok) return { providers: {}, customProviders: [] };
    return data.settings || { providers: {}, customProviders: [] };
  } catch (_) {
    return { providers: {}, customProviders: [] };
  }
}

export async function saveImageScraperSettings(settings) {
  try {
    const res = await fetch("/api/image-scraper-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
    const data = await res.json();
    return data.ok;
  } catch (_) {
    return false;
  }
}

// Ask the server to dig a direct playable file URL out of a page/embed link
export async function resolveVideoUrl(url) {
  try {
    const p = new URLSearchParams({ url });
    const res = await fetch(`/api/video/resolve?${p.toString()}`);
    const data = await res.json();
    if (!data.ok || !data.resolved || !data.resolved.url) return null;
    return data.resolved;
  } catch (_) {
    return null;
  }
}

export async function scrapeVideos(query, count = 10, type = "", uncensored = false, category = "") {
  try {
    const res = await fetch("/api/video/scraper", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, count, type, uncensored, category }),
    });
    const data = await res.json();
    if (!data.ok) return null;
    return {
      videos: (data.videos || []).map(v => ({
        videoUrl: v.videoUrl,
        pageUrl: v.pageUrl || v.videoUrl,
        embedUrl: v.embedUrl || "",
        thumbnail: v.thumbnail || "",
        title: v.title || "",
        provider: v.provider || "",
        sourceId: v.sourceId || "",
        category: v.category || "",
        kind: v.kind || "website",
        referer: v.referer || "",
        duration: v.duration || 0,
        width: v.width || 0,
        height: v.height || 0,
      })),
      total: data.total || 0,
      note: data.note || null,
      sources: data.sources || null,
    };
  } catch (_) {
    return null;
  }
}

export async function getVideoSources() {
  try {
    const res = await fetch("/api/video/sources");
    const data = await res.json();
    if (!data.ok) return null;
    return {
      total: data.total || 0,
      uncensored: data.uncensored || 0,
      normal: data.normal || 0,
      sources: data.sources || [],
    };
  } catch (_) {
    return null;
  }
}

// Video scraper settings (provider enable/disable, custom providers)
export async function getVideoScraperSettings() {
  try {
    const res = await fetch("/api/video-scraper-settings");
    const data = await res.json();
    if (!data.ok) return { providers: {}, customProviders: [] };
    return data.settings || { providers: {}, customProviders: [] };
  } catch (_) {
    return { providers: {}, customProviders: [] };
  }
}

export async function saveVideoScraperSettings(settings) {
  try {
    const res = await fetch("/api/video-scraper-settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
    const data = await res.json();
    return data.ok;
  } catch (_) {
    return false;
  }
}

// Build a proxy URL that bypasses hotlink protection (Referer/UA) for <video> playback
export function videoProxyUrl(url, referer = "", download = false) {
  const p = new URLSearchParams();
  if (url) p.set("url", url);
  if (referer) p.set("ref", referer);
  if (download) p.set("download", "1");
  return `/api/video/proxy?${p.toString()}`;
}

// Save a scraped video into app/video-outputs/ so it appears in the history strip
export async function saveScrapedVideo({ url, referer = "", title = "" }) {
  try {
    const res = await fetch("/api/video/save-scraped", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, referer, title }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || "Save failed");
    return data.output;
  } catch (err) {
    throw err;
  }
}

export async function getLlmStatus() {
  try {
    const res = await fetch("/api/llm/status");
    return await readJsonResponse(res, "The local server returned invalid text backend status.");
  } catch (err) {
    return { ready: false, running: false, backendInstalled: false, error: err.message, settings: {} };
  }
}

export async function getLlmBackends(refresh = false) {
  const res = await fetch(`/api/llm/backends${refresh ? "?refresh=1" : ""}`);
  return await readJsonResponse(res, "The local server returned invalid text backend data.");
}

export async function getLlmStats() {
  const res = await fetch("/api/llm/stats");
  return await readJsonResponse(res, "The local server returned invalid text runtime stats.");
}

export async function benchmarkLlm(model, options = {}) {
  const res = await fetch("/api/llm/benchmark", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      backends: options.backends,
      includeCpu: options.includeCpu,
      prompt: options.prompt,
      contextSize: options.contextSize,
      gpuLayers: options.gpuLayers,
    }),
  });
  return await readJsonResponse(res, "The local server returned invalid benchmark data.");
}

export async function listLlmModels() {
  const res = await fetch("/api/llm/models");
  const data = await readJsonResponse(res, "The local server returned invalid text model data.");
  return (data.models || []).map(normalizeModel);
}

export async function listLlmConversations() {
  const res = await fetch("/api/llm/conversations");
  const data = await readJsonResponse(res, "The local server returned invalid chat history.");
  return data.conversations || [];
}

export async function saveLlmConversation(conversation) {
  const res = await fetch("/api/llm/save-conversation", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversation }),
  });
  const data = await readJsonResponse(res, "The local server returned an invalid chat save response.");
  return data.conversation;
}

export async function deleteLlmConversation(id) {
  const res = await fetch("/api/llm/delete-conversation", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  return await readJsonResponse(res, "The local server returned an invalid chat delete response.");
}

export async function searchHuggingFaceModels(query = "", filters = [], page = 1) {
  const params = new URLSearchParams();
  if (query.trim()) params.set("query", query.trim());
  if (filters.length > 0) params.set("filters", filters.join(","));
  params.set("page", String(page));
  const res = await fetch(`/api/huggingface/models?${params.toString()}`);
  const data = await readJsonResponse(res, "Hugging Face model search returned invalid data.");
  return {
    models: Array.isArray(data.models) ? data.models : [],
    source: data.source || "huggingface",
    warning: data.warning || "",
    page: Number(data.page || page),
    hasMore: Boolean(data.hasMore),
  };
}

export async function startLlm(model, options = {}) {
  const res = await fetch("/api/llm/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      mmproj: options.mmproj,
      threads: options.threads,
      contextSize: options.contextSize,
      gpuLayers: options.gpuLayers,
      enableThinking: options.enableThinking,
      flashAttn: options.flashAttn,
      cacheTypeK: options.cacheTypeK,
      cacheTypeV: options.cacheTypeV,
      mlock: options.mlock,
      cachePrompt: options.cachePrompt,
      defragThold: options.defragThold,
      batchSize: options.batchSize,
      ubatchSize: options.ubatchSize,
      performanceProfile: options.performanceProfile,
      preferredBackend: options.preferredBackend,
    }),
  });
  return await readJsonResponse(res, "The local server returned an invalid text backend response.");
}

export async function stopLlm() {
  const res = await fetch("/api/llm/stop", { method: "POST" });
  return await readJsonResponse(res, "The local server returned an invalid text backend response.");
}

export async function chatWithLlm(messages, options = {}) {
  const res = await fetch("/api/llm/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages,
      temperature: options.temperature,
      max_tokens: options.maxTokens,
      // New sampling parameters
      top_p: options.topP,
      top_k: options.topK,
      min_p: options.minP,
      repeat_penalty: options.repeatPenalty,
      frequency_penalty: options.frequencyPenalty,
      presence_penalty: options.presencePenalty,
      seed: options.seed,
      stop: options.stop,
      timeFilter: options.timeFilter || "any",
      ...(options.useWeb != null ? { useWeb: options.useWeb } : {}),
    }),
  });
  const data = await readJsonResponse(res, "The local text model returned an invalid response.");
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error("The text model returned an empty response.");
  return {
    content,
    usage: data?.usage || null
  };
}

export async function streamChatWithLlm(messages, options = {}, onToken = () => {}) {
  const fetchOpts = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages,
      temperature: options.temperature,
      max_tokens: options.maxTokens,
      stream: true,
      // New sampling parameters
      top_p: options.topP,
      top_k: options.topK,
      min_p: options.minP,
      repeat_penalty: options.repeatPenalty,
      frequency_penalty: options.frequencyPenalty,
      presence_penalty: options.presencePenalty,
      seed: options.seed,
      stop: options.stop,
      timeFilter: options.timeFilter || "any",
      ...(options.useWeb != null ? { useWeb: options.useWeb } : {}),
      ...(options.enableThinking != null ? { enableThinking: options.enableThinking } : {}),
    }),
  };
  if (options.signal) {
    fetchOpts.signal = options.signal;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch("/api/llm/chat", fetchOpts);
    if (!res.ok) {
      const data = await readJsonResponse(res, `Chat request failed (HTTP ${res.status}).`);
      throw new Error(data.error || `Chat request failed (HTTP ${res.status}).`);
    }
    if (!res.body) throw new Error("Streaming is not supported by this browser.");

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let content = "";
    let reasoningContent = "";
    let usage = null;
    let timings = null;
    let finishReason = null;
    let webSources = [];
    const allRawData = [];

    const normalizeTextDelta = (value) => {
      if (typeof value === "string") return value;
      if (Array.isArray(value)) {
        return value.map((item) => {
          if (typeof item === "string") return item;
          if (typeof item?.text === "string") return item.text;
          if (typeof item?.content === "string") return item.content;
          return "";
        }).join("");
      }
      if (value && typeof value === "object") {
        if (typeof value.text === "string") return value.text;
        if (typeof value.content === "string") return value.content;
      }
      return "";
    };

    let pendingError = null;
    const consumeEvent = (eventText) => {
      try {
        const data = eventText
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n")
          .trim();
        if (!data || data === "[DONE]") return data === "[DONE]";

        const eventName = eventText
          .split(/\r?\n/)
          .find((line) => line.startsWith("event:"))
          ?.slice(6)
          .trim();
        const parsed = JSON.parse(data);
        if (eventName === "web_sources") {
          webSources = parsed.sources || [];
          return false;
        }
        if (eventName === "status") {
          if (typeof options.onStatus === "function") {
            try { options.onStatus(parsed); } catch (_) {}
          }
          return false;
        }
        if (eventName === "error") {
          pendingError = new Error(parsed.error || parsed.message || "The text model returned an error.");
          return true;
        }
        allRawData.push(parsed);
        const choice = parsed.choices?.[0];
        const token = normalizeTextDelta(
          choice?.delta?.content ??
          choice?.message?.content ??
          choice?.content ??
          choice?.text ??
          parsed.content ??
          parsed.response
        );
        const reasoningToken = normalizeTextDelta(
          choice?.delta?.reasoning_content ??
          choice?.delta?.reasoning ??
          choice?.delta?.thinking ??
          choice?.message?.reasoning_content ??
          parsed.reasoning_content
        );
        if (choice?.finish_reason) finishReason = choice.finish_reason;

        if (token || reasoningToken) {
          content += token;
          reasoningContent += reasoningToken;
          onToken(token, content, reasoningToken, reasoningContent);
        }
        if (parsed.usage) usage = parsed.usage;
        if (parsed.timings) timings = parsed.timings;
        return false;
      } catch (err) {
        console.warn("Failed to parse EventStream JSON:", eventText, err);
        return false;
      }
    };

    let finished = false;
    while (!finished) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });

      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() || "";
      for (const eventText of events) {
        if (consumeEvent(eventText)) {
          finished = true;
          break;
        }
      }
      if (done) break;
    }

    if (!finished && buffer.trim()) consumeEvent(buffer);
    if (pendingError) throw pendingError;
    if (!content && !reasoningContent) {
      if (attempt === 0) {
        await new Promise(r => setTimeout(r, 1000));
        continue;
      }
      const preview = allRawData ? ` Raw data: ${JSON.stringify(allRawData).slice(0, 500)}` : "";
      throw new Error("The text model returned an empty streamed response. The model may be loading too slowly on the current backend. Try selecting a GPU backend (Vulkan/CUDA) in Settings." + preview);
    }
    return { content, reasoningContent, usage, timings, finishReason, webSources };
  }
  throw new Error("The text model returned an empty streamed response after retry. Check that the model is fully loaded and try again.");
}

export async function searchWeb(query, options = {}) {
  const res = await fetch("/api/web-search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query,
      timeFilter: options.timeFilter || "any",
      resultLimit: options.resultLimit,
      fetchLimit: options.fetchLimit,
    }),
  });
  return await readJsonResponse(res, "The local server returned an invalid web search response.");
}

export async function downloadLlmModel(url, filename = null, companion = null) {
  const res = await fetch("/api/llm/download-model", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url,
      filename,
      projectorUrl: companion?.url || "",
      projectorFilename: companion?.filename || "",
    }),
  });
  return await readJsonResponse(res, "The local server returned an invalid text download response.");
}

export async function importLlmModel(file, onProgress, signal) {
  return await uploadModelFileToEndpoint(file, "/api/llm/import-model", onProgress, signal);
}

export async function deleteLlmModel(filename) {
  const res = await fetch("/api/llm/delete-model", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });
  return await readJsonResponse(res, "The local server returned an invalid text model delete response.");
}

export async function getSpeechStatus() {
  try {
    const res = await fetch("/api/speech/status");
    return await readJsonResponse(res, "The local server returned invalid speech backend status.");
  } catch (err) {
    return { ready: false, running: false, backendInstalled: false, error: err.message, settings: {} };
  }
}

export async function listSpeechModels() {
  const res = await fetch("/api/speech/models");
  const data = await readJsonResponse(res, "The local server returned invalid speech model data.");
  return data.models || [];
}

export async function startSpeech(model, options = {}) {
  const res = await fetch("/api/speech/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      language: options.language || "auto",
      threads: options.threads,
      backendPreference: options.backendPreference || "auto",
    }),
  });
  return await readJsonResponse(res, "The local server returned an invalid speech start response.");
}

export async function stopSpeech() {
  const res = await fetch("/api/speech/stop", { method: "POST" });
  return await readJsonResponse(res, "The local server returned an invalid speech stop response.");
}

export async function transcribeSpeech(fileOrBlob, options = {}) {
  const params = new URLSearchParams();
  if (options.model) params.set("model", options.model);
  if (options.language) params.set("language", options.language);
  if (options.filename) params.set("filename", options.filename);
  if (options.threads) params.set("threads", String(options.threads));
  if (options.backendPreference) params.set("backendPreference", options.backendPreference);
  if (options.translate) params.set("translate", "true");

  const res = await fetch(`/api/speech/transcribe?${params.toString()}`, {
    method: "POST",
    headers: { "Content-Type": "audio/wav" },
    body: fileOrBlob,
    signal: options.signal,
  });
  const data = await readJsonResponse(res, "The local server returned an invalid transcription response.");
  return data.transcription;
}

export async function downloadSpeechModel(modelIdOrUrl, filename = null) {
  const isUrl = /^https?:\/\//i.test(String(modelIdOrUrl || ""));
  const res = await fetch("/api/speech/download-model", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: isUrl ? "" : modelIdOrUrl,
      url: isUrl ? modelIdOrUrl : "",
      filename,
    }),
  });
  return await readJsonResponse(res, "The local server returned an invalid speech download response.");
}

export async function importSpeechModel(file, onProgress, signal) {
  return await uploadModelFileToEndpoint(file, "/api/speech/import-model", onProgress, signal);
}

export async function deleteSpeechModel(filename) {
  const res = await fetch("/api/speech/delete-model", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });
  return await readJsonResponse(res, "The local server returned an invalid speech model delete response.");
}

export async function listSpeechTranscriptions() {
  const res = await fetch("/api/speech/transcriptions");
  const data = await readJsonResponse(res, "The local server returned invalid transcription history.");
  return data.transcriptions || [];
}

export async function deleteSpeechTranscription(filename) {
  const res = await fetch("/api/speech/delete-transcription", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });
  return await readJsonResponse(res, "The local server returned an invalid speech transcription delete response.");
}

export async function getTtsStatus() {
  try {
    const res = await fetch("/api/tts/status");
    return await readJsonResponse(res, "The local server returned invalid TTS runtime status.");
  } catch (err) {
    return { ready: false, running: false, runtimeInstalled: false, error: err.message, settings: {}, voices: [] };
  }
}

export async function listTtsModels() {
  const res = await fetch("/api/tts/models");
  const data = await readJsonResponse(res, "The local server returned invalid TTS model data.");
  return data.models || [];
}

// Full audio-cpp/audio.cpp-gguf catalog, fetched by the local server from
// Hugging Face so every published GGUF package is listed and downloadable.
export async function listTtsFamilies() {
  const res = await fetch("/api/tts/families");
  const data = await readJsonResponse(res, "The local server returned invalid TTS family data.");
  return Array.isArray(data.families) ? data.families : [];
}

export async function saveTtsModelMapping(mapping) {
  const res = await fetch("/api/tts/model-mapping", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(mapping),
  });
  return await readJsonResponse(res, "The local server returned an invalid TTS mapping response.");
}

export async function listTtsCatalog(refresh = false) {
  const res = await fetch(`/api/tts/catalog${refresh ? "?refresh=1" : ""}`);
  const data = await readJsonResponse(res, "The local server returned invalid TTS catalog data.");
  return Array.isArray(data.models) ? data.models : [];
}

export async function startTts(model, options = {}) {
  const res = await fetch("/api/tts/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      family: options.family,
      task: options.task,
      voice: options.voice,
      speed: options.speed,
      language: options.language,
      emotion: options.emotion,
      ref_text: options.ref_text,
      nfe_step: options.nfe_step,
      cfg_strength: options.cfg_strength,
      sway_sampling_coef: options.sway_sampling_coef,
      pitch_std: options.pitch_std,
      max_new_tokens: options.max_new_tokens,
      exaggeration: options.exaggeration,
      cfg_weight: options.cfg_weight,
      temperature: options.temperature,
    }),
  });
  return await readJsonResponse(res, "The local server returned an invalid TTS start response.");
}

export async function stopTts() {
  const res = await fetch("/api/tts/stop", { method: "POST" });
  return await readJsonResponse(res, "The local server returned an invalid TTS stop response.");
}

export async function speakTts(text, options = {}) {
  const res = await fetch("/api/tts-gguf-synth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text,
      model: options.model,
      // The server resolves the model family from its file/catalog; send one
      // only when the user explicitly picked it.
      ...(options.family ? { family: options.family } : {}),
      backend: options.device || "cpu",
      voice: options.voice,
      voiceRef: options.voiceRef || options.voice,
      referenceText: options.ref_text,
      seed: options.seed,
      numInferenceSteps: options.numInferenceSteps,
      guidanceScale: options.guidanceScale,
      temperature: options.temperature,
      topP: options.topP,
      repetitionPenalty: options.repetitionPenalty,
      doSample: options.doSample,
      threads: options.threads,
    }),
    signal: options.signal,
  });
  const data = await readJsonResponse(res, "The local server returned an invalid TTS response.");
  return {
    url: `/tts-outputs/${data.audioFile}`,
    audioFile: data.audioFile,
    ...data,
  };
}

export async function downloadTtsModel(modelIdOrUrl, filename = null) {
  const res = await fetch("/api/tts/download-model", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: modelIdOrUrl,
      filename,
    }),
  });
  return await readJsonResponse(res, "The local server returned an invalid TTS download response.");
}

export async function importTtsModel(file, onProgress, signal) {
  return await uploadModelFileToEndpoint(file, "/api/tts/import-model", onProgress, signal);
}

export async function deleteTtsModel(filename) {
  const res = await fetch("/api/tts/delete-model", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });
  return await readJsonResponse(res, "The local server returned an invalid TTS model delete response.");
}

// Save the reference transcript with the voice clip, so choosing the voice
// later fills the Reference text field with the same words.
export async function saveTtsVoiceText(voice, text) {
  const res = await fetch("/api/tts/voice-text", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ voice, text }),
  });
  return await readJsonResponse(res, "The local server returned an invalid voice reference response.");
}

export async function listTtsOutputs() {
  const res = await fetch("/api/tts/outputs");
  const data = await readJsonResponse(res, "The local server returned invalid TTS output history.");
  return data.outputs || [];
}

export async function deleteTtsOutput(filename) {
  const res = await fetch("/api/tts/delete-output", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });
  return await readJsonResponse(res, "The local server returned an invalid TTS output delete response.");
}

// ════════════════════════════════════════════════════════════
//  TTS CUSTOM VOICES
// ════════════════════════════════════════════════════════════

export async function listTtsBackends() {
  const res = await fetch("/api/tts/backends");
  const data = await readJsonResponse(res, "The local server returned invalid TTS backend data.");
  return data.backends || [];
}

export async function installTtsBackend(backend) {
  const res = await fetch("/api/tts/install-backend", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ backend }),
  });
  return await readJsonResponse(res, "The local server returned an invalid TTS backend install response.");
}

export async function getTtsBackendProgress(backend) {
  const res = await fetch(`/api/tts/backend-progress?backend=${encodeURIComponent(backend)}`);
  const data = await readJsonResponse(res, "The local server returned invalid TTS backend progress.");
  return data.progress || null;
}

export async function listTtsVoices(model) {
  const qs = model ? `?model=${encodeURIComponent(model)}` : "";
  const res = await fetch(`/api/tts/voices${qs}`);
  const data = await readJsonResponse(res, "The local server returned invalid TTS voices response.");
  return { defaults: data.defaults || [], cloned: data.cloned || [], voices: data.voices || [] };
}

export async function uploadTtsVoice(file, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const isBinFile = file.name?.endsWith(".bin") || file.type === "application/octet-stream";
    const ext = isBinFile ? "bin" : (file.name?.match(/\.([^.]+)$/)?.[1] || "wav").toLowerCase();
    const qs = isBinFile
      ? "?format=bin"
      : `?origExt=${encodeURIComponent("." + ext)}`;
    xhr.open("POST", `/api/tts/upload-voice${qs}`);
    xhr.setRequestHeader("Content-Type", isBinFile ? "application/octet-stream" : (file.type || "audio/wav"));
    if (signal) {
      if (signal.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
      signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }
    if (onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded / e.total);
      };
    }
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText || "{}");
        if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) resolve(data);
        else reject(new Error(data.error || `Upload failed (HTTP ${xhr.status})`));
      } catch (e) { reject(new Error("Invalid server response")); }
    };
    xhr.onerror = () => reject(new Error("Upload failed"));
    xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    xhr.send(file);
  });
}

export async function deleteTtsVoice(filename) {
  const res = await fetch("/api/tts/delete-voice", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });
  return await readJsonResponse(res, "The local server returned an invalid TTS voice delete response.");
}

export async function enhanceAudio(file, options, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/audio/enhance");
    if (signal) {
      if (signal.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
      signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }
    if (onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText || "{}");
        if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) resolve(data);
        else reject(new Error(data.error || `Enhance failed (HTTP ${xhr.status})`));
      } catch (e) { reject(new Error("Invalid server response")); }
    };
    xhr.onerror = () => reject(new Error("Enhance failed"));
    xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    const form = new FormData();
    form.append("file", file);
    form.append("options", JSON.stringify(options || {}));
    xhr.send(form);
  });
}

export async function detectTtsDevices() {
  const res = await fetch("/api/tts/detect-devices", {
    method: "POST",
  });
  return await readJsonResponse(res, "The local server returned an invalid TTS device detection response.");
}

export async function getLlmRecommendations(useCase = "chat", limit = 10) {
  try {
    const res = await fetch(`/api/llm/recommend?useCase=${encodeURIComponent(useCase)}&limit=${limit}`);
    const data = await res.json();
    if (!res.ok || !data.ok) return null;
    return data.recommendations;
  } catch (_) {
    return null;
  }
}

export async function listGeneratedOutputs() {
  try {
    const res = await fetch("/api/outputs");
    const data = await res.json();
    return data.outputs || [];
  } catch (_) {
    return [];
  }
}

export async function saveGeneratedOutput(image, metadata) {
  const res = await fetch("/api/save-output", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ image, metadata }),
  });
  const data = await readJsonResponse(res, "The local server returned an invalid save response.");
  return data.output;
}

export async function deleteGeneratedOutputs(outputs) {
  const res = await fetch("/api/delete-outputs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ outputs }),
  });
  return await readJsonResponse(res, "The local server returned an invalid delete response.");
}

// List model files from the models folder (via management API in web mode)
export async function listModelsFromDisk() {
  try {
    const [modelRes, openvino] = await Promise.all([
      fetch("/api/models"),
      listOpenVinoModels().catch(() => ({ supported: false, models: [] })),
    ]);
    const data = await modelRes.json();
    const normalModels = (data.models || []).map(normalizeModel);
    const imageCompanions = data.scanned || [];
    if (typeof window !== "undefined") {
      window.__imageModelCompanions = imageCompanions;
    }
    updateCachedServerInfo(data);
    const openvinoModels = openvino.supported
      ? (openvino.models || []).filter((model) => model.installed).map((model) => normalizeModel({
          filename: model.id,
          name: model.name,
          sizeBytes: model.sizeBytes,
          size: model.size,
          format: "OpenVINO",
          backendType: "openvino-npu",
          resolution: model.resolution,
        }))
      : [];
    return [...normalModels, ...openvinoModels];
  } catch (_) {
    return [];
  }
}

export async function listOpenVinoModels() {
  const res = await fetch("/api/openvino-models");
  return await readJsonResponse(res, "The local server returned invalid OpenVINO model data.");
}

// Generate image (T2I / I2I)
// Handles API calls to sd-server. If the server is unreachable or returns an error,
// we surface that error to the UI instead of silently returning a fake placeholder.
export async function generateImage(prompt, negativePrompt, constraints, activeModelName, inputImageBase64, onProgress, signal, maskImageBase64) {
  console.log("Initiating image generation:", { prompt, negativePrompt, constraints, activeModelName });
  const startTime = Date.now();

  // Prepare payload based on standard stable-diffusion.cpp REST endpoint schemas
  const payload = {
    prompt: prompt,
    negative_prompt: negativePrompt || "",
    width: constraints.width || 512,
    height: constraints.height || 512,
    steps: constraints.steps || 20,
    cfg_scale: constraints.cfgScale || 7.0,
    seed: constraints.seed === -1 ? Math.floor(Math.random() * 1000000) : constraints.seed,
    sampler: constraints.sampler || "euler_a",
    scheduler: constraints.scheduler && constraints.scheduler !== "auto" ? constraints.scheduler : "",
    clip_skip: Number(constraints.clipSkip) > 1 ? Math.trunc(Number(constraints.clipSkip)) : 0,
    guidance: Number(constraints.guidance) > 0 ? Number(constraints.guidance) : 0,
    image: inputImageBase64 || null, // Image to image source (base64)
    denoising_strength: constraints.denoisingStrength || 0.7,
  };

  if (constraints.backendType === "openvino-npu") {
    if (inputImageBase64) {
      throw new Error("OpenVINO NPU test mode currently supports text-to-image only.");
    }
    const response = await fetch("/api/openvino-generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        prompt: payload.prompt,
        negative_prompt: payload.negative_prompt,
        steps: payload.steps,
        cfg_scale: payload.cfg_scale,
        seed: payload.seed,
        width: payload.width,
        height: payload.height,
      }),
    });
    const data = await readJsonResponse(response, "The local server returned an invalid OpenVINO generation response.");
    const imgB64 = data?.data?.[0]?.b64_json;
    if (!imgB64) throw new Error("OpenVINO generation did not return an image.");
    const normalizedB64 = String(imgB64).replace(/^data:[^;]+;base64,/, "");
    const header = atob(normalizedB64.slice(0, 24));
    const isPng = header.charCodeAt(0) === 0x89 && header.slice(1, 4) === "PNG";
    const isJpeg = header.charCodeAt(0) === 0xff && header.charCodeAt(1) === 0xd8 && header.charCodeAt(2) === 0xff;
    const isWebp = header.slice(0, 4) === "RIFF" && header.slice(8, 12) === "WEBP";
    if (!isPng && !isJpeg && !isWebp) {
      throw new Error("OpenVINO generation returned an invalid image payload instead of a real PNG/JPEG/WebP.");
    }
    const durationSec = Number(data.duration_sec) || parseFloat(((Date.now() - startTime) / 1000).toFixed(1));
    return {
      image: `data:image/png;base64,${normalizedB64}`,
      seed: data.data?.[0]?.seed ?? payload.seed,
      duration_sec: durationSec,
    };
  }

  const baseUrl = await getBackendBaseUrl();


  // txt2img uses /v1/images/generations; img2img uses /sdapi/v1/img2img.
  const isImg2Img = !!payload.image;
  let endpoint = `${baseUrl}/v1/images/generations`;

  let genBody = {
    prompt:           payload.prompt,
    negative_prompt:  payload.negative_prompt || "",
    n:                1,
    size:             `${payload.width}x${payload.height}`,
    response_format:  "b64_json",
    // Generation parameters — read by stable-diffusion.cpp from the request body
    steps:            payload.steps,
    cfg_scale:        payload.cfg_scale,
    seed:             payload.seed,
    sample_method:    payload.sampler || "euler_a",
  };
  if (payload.scheduler) genBody.scheduler = payload.scheduler;
  if (payload.clip_skip > 1) genBody.clip_skip = payload.clip_skip;
  if (payload.guidance > 0) genBody.guidance = payload.guidance;

  // img2img — use AUTOMATIC1111-compatible /sdapi/v1/img2img
  if (isImg2Img) {
    const initBase64 = String(payload.image).replace(/^data:[^;]+;base64,/, "");
    endpoint = `${baseUrl}/sdapi/v1/img2img`;
    genBody = {
      init_images:        [initBase64],
      prompt:             payload.prompt,
      negative_prompt:    payload.negative_prompt || "",
      denoising_strength: payload.denoising_strength > 0 ? payload.denoising_strength : 0.7,
      steps:              payload.steps,
      cfg_scale:          payload.cfg_scale,
      seed:               payload.seed,
      width:              payload.width,
      height:             payload.height,
      sampler_name:       payload.sampler || "euler_a",
      sample_method:      payload.sampler || "euler_a",
      ...(maskImageBase64 ? { mask: String(maskImageBase64).replace(/^data:[^;]+;base64,/, "") } : {}),
      ...(payload.scheduler ? { scheduler: payload.scheduler } : {}),
      ...(payload.clip_skip > 1 ? { clip_skip: payload.clip_skip } : {}),
      ...(payload.guidance > 0 ? { guidance: payload.guidance } : {}),
      batch_size:         1,
      n_iter:             1,
      send_images:        true,
      save_images:        false,
    };
  }

  // Attempt real HTTP call
  try {
    const response = await fetch(endpoint, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      signal:  signal,
      body:    JSON.stringify(genBody),
    });

    if (response.ok) {
      const data = await response.json();
      // Response: { data: [{ b64_json: "..." }] }
      const imgB64 = data?.data?.[0]?.b64_json ?? data?.images?.[0];
      if (imgB64) {
        const normalizedB64 = String(imgB64).replace(/^data:[^;]+;base64,/, "");
        const header = atob(normalizedB64.slice(0, 24));
        const isPng = header.charCodeAt(0) === 0x89 && header.slice(1, 4) === "PNG";
        const isJpeg = header.charCodeAt(0) === 0xff && header.charCodeAt(1) === 0xd8 && header.charCodeAt(2) === 0xff;
        const isWebp = header.slice(0, 4) === "RIFF" && header.slice(8, 12) === "WEBP";
        if (!isPng && !isJpeg && !isWebp) {
          throw new Error("Generation returned an invalid image payload instead of a real PNG/JPEG/WebP.");
        }
        const durationSec = parseFloat(((Date.now() - startTime) / 1000).toFixed(1));
        return {
          image:        `data:image/png;base64,${normalizedB64}`,
          seed:         data.data?.[0]?.seed ?? payload.seed,
          duration_sec: durationSec,
        };
      }
    } else {
      let errMsg = `Generation failed (HTTP ${response.status})`;
      try {
        const errJson = await response.json();
        if (errJson?.detail) {
          errMsg = errJson.detail;
        } else if (errJson?.error?.message) {
          errMsg = errJson.error.message;
        } else if (typeof errJson?.error === "string" && errJson.error) {
          errMsg = errJson.error;
        }
      } catch (_) {}
      throw new Error(errMsg);
    }
  } catch (err) {
    if (err.name === "AbortError") throw err;
    if (err.message.startsWith("Generation failed") ||
        err.message.includes("backend") ||
        err.message.includes("Backend") ||
        err.message.includes("ECONNREFUSED") ||
        err.message.includes("not reachable") ||
        err.message.includes("timed out") ||
        err.message.includes("timeout")) throw err;
    console.warn("Could not reach local server.", err);
    throw new Error(
      "The image generation server is not responding or crashed" +
      (err && err.message ? ` (${err.message})` : "") +
      ". Try restarting the backend from Model Manager, or check the terminal for a backend error."
    );
  }
}

// ── LoRA helpers (multi-select in the image and video panels) ──────────────
// sd.cpp reads LoRA files straight from the prompt as <lora:name:weight>.
const LORA_TAG_RE = /<lora:[^>]+>/gi;

export function buildLoraPrompt(prompt, loras) {
  const clean = String(prompt || "").replace(LORA_TAG_RE, "").replace(/\s{2,}/g, " ").trim();
  const tags = (Array.isArray(loras) ? loras : [])
    .filter((l) => l && l.name && Number(l.weight) !== 0)
    .map((l) => `<lora:${l.name}:${Number(l.weight) || 1}>`);
  return [clean, ...tags].filter(Boolean).join(" ");
}

export async function listLoras() {
  try {
    const res = await fetch("/api/loras");
    const data = await res.json();
    return Array.isArray(data.loras) ? data.loras : [];
  } catch (_) {
    return [];
  }
}

// Perform model file import (copy to USB in Tauri, simulated in Web mode)
export async function importModelFile(sourcePath, onProgress, signal) {
  if (sourcePath instanceof File) {
    const file = sourcePath;
    const isLocalMode = isLocalServerMode();
    if (!isLocalMode) {
      throw new Error("File import requires the local image generator server.");
    }

    await uploadModelFile(file, onProgress, signal);
    return { response: "Model imported successfully" };
  }

  if (isTauri()) {
    const { listen } = await import("@tauri-apps/api/event");
    
    let unlisten = null;
    if (onProgress) {
      unlisten = await listen("import-progress", (event) => {
        onProgress(event.payload);
      });
    }

    try {
      const response = await (await getTauriInvoke())("import_model_file", { sourcePath });
      return { response, unlisten };
    } catch (e) {
      if (unlisten) unlisten();
      throw e;
    }
  }

  // Fallback simulation in browser
  const filename = sourcePath.split(/[\\/]/).pop() || "imported_model.gguf";
  console.log(`Web Mode: Simulating copying ${filename} to USB models folder`);
  
  const totalSteps = 40;
  const start = Date.now();

  for (let i = 1; i <= totalSteps; i++) {
    if (signal?.aborted) {
      throw new DOMException("The user aborted a request.", "AbortError");
    }
    await new Promise((r) => setTimeout(r, 150)); // ~6 seconds copy total
    const progress = (i / totalSteps) * 100;
    const elapsedSecs = (Date.now() - start) / 1000;
    const speed = 40 + Math.sin(i) * 5 + Math.random() * 2; // ~42 MB/s
    const eta = (totalSteps - i) * 0.15;

    if (onProgress) {
      onProgress({
        filename,
        progress,
        speed_mb_s: speed,
        eta_secs: eta,
        status: "Copying to USB..."
      });
    }
  }

  // Save to localStorage
  const saved = localStorage.getItem("imported-models");
  const imported = saved ? JSON.parse(saved) : [];
  if (!imported.includes(filename)) {
    imported.push({ filename, sizeBytes: 0, size: "Unknown" });
    localStorage.setItem("imported-models", JSON.stringify(imported));
  }

  return { response: "Model imported successfully" };
}

function uploadModelFile(file, onProgress, signal) {
  return uploadModelFileToEndpoint(file, "/api/import-model", onProgress, signal);
}

function uploadModelFileToEndpoint(file, endpoint, onProgress, signal) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const startedAt = Date.now();
    let abortedByUser = false;

    xhr.open("POST", `${endpoint}?filename=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    // The server reads the real file name from this header (the query string is
    // only a fallback); without it every import failed with
    // "x-filename header is required".
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));

    const abortUpload = () => {
      abortedByUser = true;
      xhr.abort();
    };
    if (signal) {
      if (signal.aborted) {
        abortUpload();
      } else {
        signal.addEventListener("abort", abortUpload, { once: true });
      }
    }

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || !onProgress) return;

      const elapsedSecs = Math.max(0.1, (Date.now() - startedAt) / 1000);
      const speedBytes = event.loaded / elapsedSecs;
      const remainingBytes = Math.max(0, event.total - event.loaded);
      onProgress({
        filename: file.name,
        progress: (event.loaded / event.total) * 100,
        speed_mb_s: speedBytes / (1024 * 1024),
        eta_secs: remainingBytes / Math.max(1, speedBytes),
        status: "Copying to models folder..."
      });
    };

    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch (_) {}

      if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) {
        if (onProgress) {
          onProgress({
            filename: file.name,
            progress: 100,
            speed_mb_s: 0,
            eta_secs: 0,
            status: "Import complete"
          });
        }
        resolve(data);
      } else {
        reject(new Error(data.error || `Import failed (HTTP ${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error("Import failed while uploading the file."));
    xhr.onabort = () => reject(new DOMException(abortedByUser ? "Import cancelled by user." : "Import aborted.", "AbortError"));
    xhr.send(file);
  });
}

// Delete model file (Tauri disk deletion or localStorage cleanup)
export async function deleteModel(filename) {
  if (isTauri()) {
    return await (await getTauriInvoke())("delete_model_file", { filename });
  }

  if (isLocalServerMode()) {
    try {
      const res = await fetch("/api/delete-model", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete model file");
      }
      return data;
    } catch (err) {
      console.error("Failed to delete model via local API:", err);
      throw err;
    }
  }

  // Browser Mode
  const saved = localStorage.getItem("imported-models");
  let imported = saved ? JSON.parse(saved) : [];
  imported = imported.filter((model) => normalizeModel(model).filename !== filename);
  localStorage.setItem("imported-models", JSON.stringify(imported));
  return `Simulated deletion of ${filename} from browser session`;
}

// Ping the server to check if it is active and responding
export async function pingServer() {
  const baseUrl = await getBackendBaseUrl();
  try {
    const response = await fetch(`${baseUrl}/v1/models`, { method: "GET" });
    return response.ok;
  } catch (e) {
    return false;
  }
}

// Wait for the server to be ready by polling
export async function waitForServerReady(maxAttempts = 30) {
  const attempts = isTauri() || isLocalServerMode() ? maxAttempts : 3;
  for (let i = 0; i < attempts; i++) {
    let ok = false;
    if (isLocalServerMode()) {
      const status = await getBackendStatus();
      ok = Boolean(status.ready);
    } else {
      ok = await pingServer();
    }
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 500)); // check every 500ms
  }
  return false;
}

// Start model file download from a URL on the server
export async function downloadModel(url) {
  try {
    const res = await fetch("/api/download-model", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url })
    });
    return await res.json();
  } catch (e) {
    console.error("Failed to start model download:", e);
    return { ok: false, error: e.message };
  }
}

export async function downloadOpenVinoModel(modelId) {
  try {
    const res = await fetch("/api/download-openvino-model", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model_id: modelId })
    });
    return await readJsonResponse(res, "The local server returned an invalid OpenVINO download response.");
  } catch (e) {
    console.error("Failed to start OpenVINO model download:", e);
    return { ok: false, error: e.message };
  }
}

export async function cancelModelDownload() {
  try {
    const res = await fetch("/api/cancel-download", { method: "POST" });
    return await res.json();
  } catch (e) {
    console.error("Failed to cancel model download:", e);
    return { ok: false, error: e.message };
  }
}

// Get the server-side model download progress. Passing a filename returns one
// entry (image, LLM, speech, video or TTS) normalised to { active, ...progress }.
export async function getDownloadProgress(filename = "") {
  try {
    const query = filename ? `?filename=${encodeURIComponent(filename)}` : "";
    const res = await fetch(`/api/download-progress${query}`);
    const data = await res.json();
    if (!filename) return data;
    const entry = data.progress || null;
    if (!entry) return { active: false };
    const finished = entry.status === "complete" || entry.status === "error"
      || entry.status === "canceled" || entry.status === "cancelled";
    return { ...entry, active: Boolean(entry.status) && !finished };
  } catch (e) {
    console.error("Failed to get download progress:", e);
    return { active: false, error: e.message };
  }
}

// Every download the server knows about (image, text, speech and voice models),
// for the Downloads popup.
export async function getDownloads() {
  try {
    const res = await fetch("/api/downloads");
    const data = await res.json();
    return Array.isArray(data.downloads) ? data.downloads : [];
  } catch (_) {
    return [];
  }
}

// Get the server-side image generation progress
export async function getGenerationProgress() {
  try {
    const res = await fetch("/api/generation-progress");
    return await res.json();
  } catch (e) {
    console.error("Failed to get generation progress:", e);
    return { active: false, error: e.message };
  }
}



// ════════════════════════════════════════════════════════════
//  VIDEO GENERATION API
// ════════════════════════════════════════════════════════════

export async function getVideoStatus() {
  const base = await getBackendBaseUrl();
  const res = await fetch(`${base}/api/video/status`);
  return readJsonResponse(res, "Could not get video status.");
}

export async function listVideoModels() {
  const base = await getBackendBaseUrl();
  const res = await fetch(`${base}/api/video/models`);
  return readJsonResponse(res, "Could not list video models.");
}

export async function startVideoGeneration(params) {
  const base = await getBackendBaseUrl();
  const res = await fetch(`${base}/api/video/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  return readJsonResponse(res, "Could not start video generation.");
}

export async function getVideoProgress(jobId) {
  const base = await getBackendBaseUrl();
  const res = await fetch(`${base}/api/video/progress?jobId=${encodeURIComponent(jobId)}`);
  return readJsonResponse(res, "Could not get video progress.");
}

export async function cancelVideoGeneration() {
  const base = await getBackendBaseUrl();
  const res = await fetch(`${base}/api/video/cancel`, { method: "POST" });
  return readJsonResponse(res, "Could not cancel the video job.");
}

export async function listVideoOutputs() {
  const base = await getBackendBaseUrl();
  const res = await fetch(`${base}/api/video/outputs`);
  return readJsonResponse(res, "Could not list video outputs.");
}

export async function deleteVideoOutput(filename) {
  const base = await getBackendBaseUrl();
  const res = await fetch(`${base}/api/video/delete-output`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });
  return readJsonResponse(res, "Could not delete video output.");
}

// ════════════════════════════════════════════════════════════
//  VIDEO MODEL LIBRARY  (Hugging Face search / download / import)
// ════════════════════════════════════════════════════════════

export async function searchHuggingFaceVideoModels(query = "", page = 1) {
  const base = await getBackendBaseUrl();
  const params = new URLSearchParams();
  if (query.trim()) params.set("query", query.trim());
  params.set("page", String(page));
  const res = await fetch(`${base}/api/huggingface/video-models?${params.toString()}`);
  const data = await readJsonResponse(res, "Hugging Face video model search returned invalid data.");
  return {
    models: Array.isArray(data.models) ? data.models : [],
    source: data.source || "huggingface",
    page: Number(data.page || page),
    hasMore: Boolean(data.hasMore),
  };
}

export async function downloadVideoModel(url, filename = null) {
  const base = await getBackendBaseUrl();
  const res = await fetch(`${base}/api/video/download-model`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, filename }),
  });
  return await readJsonResponse(res, "The local server returned an invalid video download response.");
}

export async function importVideoModel(file, onProgress, signal) {
  return await uploadModelFileToEndpoint(file, "/api/video/import-model", onProgress, signal);
}

export async function deleteVideoModel(filename) {
  const base = await getBackendBaseUrl();
  const res = await fetch(`${base}/api/video/delete-model`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filename }),
  });
  return await readJsonResponse(res, "Could not delete the video model.");
}
