import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  RefreshCw, Image as ImageIcon, Layers, Play, Square, Database,
  AlertTriangle, Loader2, CheckCircle, CheckCircle2, HardDrive, File as FileIcon,
  Film, Mic, Volume2, MessagesSquare, Download, Upload,
  Trash2, Info, Cpu, Search, Globe, ChevronDown, Sliders,
} from "lucide-react";
import {
  startServer, stopServer, getBackendStatus,
  getVideoStatus, listVideoModels, downloadVideoModel, importVideoModel, deleteVideoModel,
  getSpeechStatus, listSpeechModels, startSpeech, stopSpeech,
  downloadSpeechModel, importSpeechModel, deleteSpeechModel,
  getTtsStatus, listTtsModels, startTts, stopTts, listTtsVoices,
  listTtsCatalog, listTtsFamilies,
  downloadTtsModel, importTtsModel, deleteTtsModel,
  getLlmStatus, listLlmModels, startLlm, stopLlm,
  downloadLlmModel, importLlmModel, deleteLlmModel,
  searchHuggingFaceModels,
  downloadModel, deleteModel, importModelFile, listLoras,
  getDownloadProgress,
} from "../services/api";

/* Companion pickers → /api/restart-backend field names (see services/api.js). */
const COMPANION_FIELDS = [
  { key: "vae", label: "VAE" },
  { key: "clipL", label: "CLIP-L (text encoder)" },
  { key: "clipG", label: "CLIP-G (text encoder)" },
  { key: "t5xxl", label: "T5 (text encoder)" },
  { key: "llm", label: "LLM (text encoder)" },
  { key: "uncondDiffusionModel", label: "Unconditioning embedding" },
  { key: "highNoiseDiffusionModel", label: "High-noise embedding" },
  { key: "embeddingsConnectors", label: "Embeddings connectors" },
  { key: "tokenizer", label: "Tokenizer" },
  { key: "audioVae", label: "Audio VAE" },
  { key: "clipVision", label: "CLIP Vision" },
  { key: "llmVision", label: "LLM Vision" },
  { key: "audioEncoder", label: "Audio Encoder" },
  { key: "taesd", label: "TAESD (preview decoder)" },
  { key: "controlNet", label: "ControlNet" },
  { key: "upscaleModel", label: "Upscale model (ESRGAN)" },
];

/* Scan hint (`type` from /api/models) → picker key. */
const HINT_TO_FIELD = {
  vae: "vae",
  clip_l: "clipL",
  clip_g: "clipG",
  t5: "t5xxl",
  llm: "llm",
  uncond: "uncondDiffusionModel",
  high_noise: "highNoiseDiffusionModel",
  embeddings: "embeddingsConnectors",
  tokenizer: "tokenizer",
  audio_vae: "audioVae",
  clip_vision: "clipVision",
  llm_vision: "llmVision",
  audio_encoder: "audioEncoder",
  taesd: "taesd",
  controlnet: "controlNet",
  upscale: "upscaleModel",
};

const EMPTY_COMPANIONS = {
  vae: "", clipL: "", clipG: "", t5xxl: "", llm: "",
  uncondDiffusionModel: "", highNoiseDiffusionModel: "",
  embeddingsConnectors: "", tokenizer: "",   audioVae: "", clipVision: "", llmVision: "", audioEncoder: "", taesd: "", controlNet: "", upscaleModel: "",
};

/* Video split-pipeline selectors (saved in videoSettings). */
const VIDEO_FIELDS = [
  { key: "model", label: "Main video model", type: "main" },
  { key: "vae", label: "VAE", type: "vae" },
  { key: "clip", label: "CLIP text encoder", type: "clip" },
  { key: "t5", label: "T5 text encoder", type: "t5" },
  { key: "conditioner", label: "Conditioner / LoRA", type: "conditioner" },
  { key: "audioVae", label: "Audio VAE", type: "audio" },
  { key: "interpolator", label: "Interpolator / upscaler", type: "interpolator" },
];

const TABS = [
  { id: "image", label: "Image", icon: ImageIcon },
  { id: "video", label: "Video", icon: Film },
  { id: "speech", label: "Speech", icon: Mic },
  { id: "tts", label: "TTS", icon: Volume2 },
  { id: "text", label: "Text Chat", icon: MessagesSquare },
  { id: "installed", label: "All files", icon: Database },
];

/* Hugging Face pipeline tag and file filter for each library tab. */
const HF_LIBRARY = {
  image: { pipeline: "text-to-image", accept: /\.(safetensors|ckpt)$/i, hint: "SD / FLUX checkpoints" },
  video: { pipeline: "text-to-video", accept: /\.(safetensors|ckpt|gguf)$/i, hint: "Wan / LTX video models" },
  speech: { pipeline: "automatic-speech-recognition", accept: /\.bin$/i, hint: "Whisper ggml models" },
  tts: { pipeline: "text-to-speech", accept: /\.gguf$/i, hint: "audio.cpp GGUF voices" },
};

const TTS_SAVED_KEY = "ttsSavedSettings";

function errText(e) {
  return e?.message || String(e);
}

/* 1536 MB → "1.50 GB", 240 MB → "240 MB". */
function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return "";
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(2)} GB`;
  return `${Math.max(1, Math.round(n / 1048576))} MB`;
}

/* Bytes per second → "840 KB/s" or "1.6 MB/s". */
function fmtSpeed(bytesPerSec) {
  const n = Number(bytesPerSec) || 0;
  if (n <= 0) return "";
  return n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB/s` : `${Math.max(1, Math.round(n / 1024))} KB/s`;
}

function Switch({ checked, onChange, disabled }) {
  return (
    <label className="m3-switch" style={disabled ? { opacity: 0.5 } : undefined}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="m3-switch-slider" />
    </label>
  );
}

function Seal({ children, tone = "neutral" }) {
  const tones = {
    neutral: { background: "var(--md-sys-color-surface-variant)", color: "var(--md-sys-color-on-surface-variant)" },
    good: { background: "rgba(16,185,129,.14)", color: "#047857" },
    warn: { background: "rgba(251,191,36,.16)", color: "#92400e" },
    bad: { background: "rgba(239,68,68,.14)", color: "#b91c1c" },
  };
  return (
    <span style={{ ...tones[tone], fontSize: ".72rem", fontWeight: 700, padding: "2px 8px", borderRadius: 9999 }}>
      {children}
    </span>
  );
}

function ModelRow({ title, subtitle, badge, children }) {
  return (
    <div style={{
      display: "flex", justifyContent: "space-between", alignItems: "center",
      gap: 12, padding: "10px 0", borderBottom: "1px solid var(--border-color-muted)",
      flexWrap: "wrap",
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
        <FileIcon size={16} style={{ flexShrink: 0 }} />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: ".85rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</div>
          {subtitle && <div style={{ fontSize: ".74rem", opacity: 0.65 }}>{subtitle}</div>}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
        {badge}
        {children}
      </div>
    </div>
  );
}

/* Small local filter box for installed models. */
function LibraryFilter({ value, onChange, placeholder }) {
  return (
    <div className="model-search-box" style={{ marginBottom: 10 }}>
      <Search size={15} />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </div>
  );
}

function fileMatches(name, re) { return re.test(name); }

function resolveUrl(repo, filename) {
  return `https://huggingface.co/${repo}/resolve/main/${String(filename).split("/").map(encodeURIComponent).join("/")}`;
}

/* Hugging Face search library: queries the public HF API from the browser and
   offers each matching file for download into the tab's model folder. */
function HfLibrary({ kind, onDownload, busy }) {
  const spec = HF_LIBRARY[kind];
  const PAGE = 8;
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(PAGE);

  const search = async () => {
    const q = query.trim();
    if (!q) return;
    setLoading(true);
    setError("");
    setVisible(PAGE);
    try {
      const params = new URLSearchParams({
        search: q, limit: "100", sort: "downloads", direction: "-1", full: "true",
      });
      if (spec.pipeline) params.set("filter", spec.pipeline);
      const res = await fetch(`https://huggingface.co/api/models?${params.toString()}`);
      if (!res.ok) throw new Error(`Hugging Face returned HTTP ${res.status}.`);
      const data = await res.json();
      const list = (Array.isArray(data) ? data : []).map((repo) => {
        const files = [...new Set(
          (repo.siblings || [])
            .map((s) => s.rfilename)
            .filter((name) => fileMatches(name, spec.accept))
            .filter((name) => !/-\d{5}-of-\d{5}\./i.test(name) && !/(^|\/)mmproj/i.test(name)),
        )].sort((a, b) => a.length - b.length).slice(0, 4);
        return {
          id: repo.id,
          downloads: Number(repo.downloads || 0),
          likes: Number(repo.likes || 0),
          files,
        };
      }).filter((repo) => repo.files.length);
      setResults(list);
      if (!list.length) setError("No matching model files for this tab.");
    } catch (e) {
      setResults([]);
      setError(errText(e) + " Check the network connection and try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="m3-card">
      <div className="m3-card-title"><Globe size={18} /> Hugging Face library — {spec.hint}</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <div className="model-search-box" style={{ flex: "1 1 260px", marginBottom: 0 }}>
          <Search size={15} />
          <input
            value={query}
            placeholder="Search models on Hugging Face…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") search(); }}
          />
        </div>
        <button className="m3-btn m3-btn-filled" onClick={search} disabled={loading || !query.trim()}>
          {loading ? <Loader2 size={15} className="progress-spinner" /> : <Search size={15} />}
          <span>{loading ? "Searching…" : "Search"}</span>
        </button>
      </div>
      {error && <div style={{ fontSize: ".8rem", opacity: 0.8, marginBottom: 8 }}>{error}</div>}
      {!results.length && !error && (
        <div style={{ fontSize: ".8rem", opacity: 0.7 }}>
          Type a name and press Search. Only files that fit this tab are listed.
        </div>
      )}
      {results.slice(0, visible).map((repo) => (
        <div key={repo.id} style={{ padding: "10px 0", borderBottom: "1px solid var(--border-color-muted)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
            <span style={{ fontSize: ".85rem", fontWeight: 600, wordBreak: "break-all" }}>{repo.id}</span>
            <span style={{ fontSize: ".72rem", opacity: 0.65 }}>
              {repo.downloads.toLocaleString()} downloads{repo.likes ? ` · ${repo.likes} likes` : ""}
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {repo.files.map((file) => (
              <div key={file} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: ".76rem", opacity: 0.8, wordBreak: "break-all" }}>{file}</span>
                <button
                  className="m3-btn m3-btn-outlined"
                  style={{ padding: "2px 10px", fontSize: ".74rem" }}
                  disabled={busy}
                  onClick={() => onDownload(resolveUrl(repo.id, file), file.split("/").pop())}
                >
                  <Download size={13} /><span>Download</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      ))}
      {visible < results.length && (
        <button
          className="m3-btn m3-btn-outlined"
          style={{ marginTop: 10 }}
          onClick={() => setVisible((v) => v + PAGE)}
        >
          <ChevronDown size={15} />
          <span>Load more ({results.length - visible} left)</span>
        </button>
      )}
    </div>
  );
}

/* TTS library: the full audio-cpp/audio.cpp-gguf catalog from the local server,
   plus GGUF files from other Hugging Face text-to-speech repositories. */
function TtsLibrary({ download, busy }) {
  const PAGE = 10;
  const [query, setQuery] = useState("");
  const [catalog, setCatalog] = useState([]);
  const [external, setExternal] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const [visible, setVisible] = useState(PAGE);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const models = await listTtsCatalog(false);
      setCatalog((Array.isArray(models) ? models : [])
        .filter((m) => !m.helper && (m.task || []).includes("tts")));
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadCatalog(); }, [loadCatalog]);

  const searchExternal = async () => {
    const q = query.trim();
    if (!q) return;
    setSearching(true);
    setError("");
    try {
      const params = new URLSearchParams({
        search: q, limit: "60", sort: "downloads", direction: "-1", full: "true",
        filter: "text-to-speech",
      });
      const res = await fetch(`https://huggingface.co/api/models?${params.toString()}`);
      if (!res.ok) throw new Error(`Hugging Face returned HTTP ${res.status}.`);
      const data = await res.json();
      const list = (Array.isArray(data) ? data : []).map((repo) => {
        const files = [...new Set(
          (repo.siblings || [])
            .map((s) => s.rfilename)
            .filter((name) => /\.gguf$/i.test(name))
            .filter((name) => !/-\d{5}-of-\d{5}\./i.test(name) && !/(^|\/)mmproj/i.test(name)),
        )].sort((a, b) => a.length - b.length).slice(0, 6);
        return { id: repo.id, downloads: Number(repo.downloads || 0), files };
      }).filter((repo) => repo.files.length);
      setExternal(list);
      if (!list.length) setError("No GGUF files in other Hugging Face TTS repositories for that search.");
    } catch (e) {
      setExternal([]);
      setError(errText(e));
    } finally {
      setSearching(false);
    }
  };

  const q = query.trim().toLowerCase();
  const items = catalog.filter((m) => !q || `${m.name || ""} ${m.filename || ""} ${m.family || ""}`.toLowerCase().includes(q));
  const shown = items.slice(0, visible);

  return (
    <div className="m3-card">
      <div className="m3-card-title"><Globe size={18} /> Hugging Face library — audio.cpp GGUF voices</div>
      <div style={{ fontSize: ".78rem", opacity: 0.7, marginBottom: 10 }}>
        Models come from{" "}
        <a href="https://huggingface.co/audio-cpp/audio.cpp-gguf/tree/main" target="_blank" rel="noreferrer">
          audio-cpp/audio.cpp-gguf
        </a>. Press Search other repos to look for TTS GGUF files on the rest of Hugging Face.
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        <div className="model-search-box" style={{ flex: "1 1 240px", marginBottom: 0 }}>
          <Search size={15} />
          <input
            value={query}
            placeholder="Filter the audio.cpp catalog…"
            onChange={(e) => { setQuery(e.target.value); setVisible(PAGE); }}
            onKeyDown={(e) => { if (e.key === "Enter") searchExternal(); }}
          />
        </div>
        <button className="m3-btn m3-btn-filled" onClick={searchExternal} disabled={searching || !query.trim()}>
          {searching ? <Loader2 size={15} className="progress-spinner" /> : <Globe size={15} />}
          <span>{searching ? "Searching…" : "Search other repos"}</span>
        </button>
        <button className="m3-btn m3-btn-outlined" onClick={loadCatalog} disabled={loading}>
          {loading ? <Loader2 size={15} className="progress-spinner" /> : <RefreshCw size={15} />}
          <span>Refresh catalog</span>
        </button>
      </div>
      {error && <div style={{ fontSize: ".8rem", opacity: 0.8, marginBottom: 8 }}>{error}</div>}
      <div style={{ fontSize: ".74rem", fontWeight: 700, opacity: 0.7, marginBottom: 6 }}>
        audio-cpp/audio.cpp-gguf — {items.length} voice model{items.length === 1 ? "" : "s"}
      </div>
      {!loading && !items.length && (
        <div style={{ fontSize: ".8rem", opacity: 0.7 }}>No catalog model matches that filter.</div>
      )}
      {shown.map((m) => (
        <ModelRow
          key={m.id || m.filename}
          title={m.name || m.filename}
          subtitle={`${m.filename || ""}${m.size ? ` · ${m.size}` : ""}`}
          badge={<Seal>{m.family || "auto"}</Seal>}
        >
          <button
            className="m3-btn m3-btn-outlined"
            style={{ padding: "4px 10px", fontSize: ".74rem" }}
            disabled={busy}
            onClick={() => download(m.filename, () => downloadTtsModel(m.id || m.filename, m.filename))}
          >
            <Download size={13} /><span>Download</span>
          </button>
        </ModelRow>
      ))}
      {visible < items.length && (
        <button
          className="m3-btn m3-btn-outlined"
          style={{ marginTop: 10 }}
          onClick={() => setVisible((v) => v + PAGE)}
        >
          <ChevronDown size={15} />
          <span>Load more ({items.length - visible} left)</span>
        </button>
      )}
      {external.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: ".74rem", fontWeight: 700, opacity: 0.7, marginBottom: 6 }}>
            Other Hugging Face TTS repositories
          </div>
          {external.map((repo) => (
            <div key={repo.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border-color-muted)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
                <span style={{ fontSize: ".85rem", fontWeight: 600, wordBreak: "break-all" }}>{repo.id}</span>
                <span style={{ fontSize: ".72rem", opacity: 0.65 }}>{repo.downloads.toLocaleString()} downloads</span>
              </div>
              {repo.files.map((file) => (
                <div key={file} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
                  <span style={{ fontSize: ".76rem", opacity: 0.8, wordBreak: "break-all" }}>{file}</span>
                  <button
                    className="m3-btn m3-btn-outlined"
                    style={{ padding: "2px 10px", fontSize: ".74rem" }}
                    disabled={busy}
                    onClick={() => download(file.split("/").pop(), () => downloadTtsModel(resolveUrl(repo.id, file), file.split("/").pop()))}
                  >
                    <Download size={13} /><span>Download</span>
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ModelManager(props) {
  const {
    activeModel, setActiveModel, serverRunning, setServerRunning,
    constraints, setConstraints, showAlert: _showAlert, ttsSettings, setTtsSettings,
    videoSettings, setVideoSettings,
  } = props;

  const [tab, setTab] = useState("image");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  /* Image tab */
  const [files, setFiles] = useState([]);
  const [companionFiles, setCompanionFiles] = useState([]);
  const [selectedModel, setSelectedModel] = useState(activeModel || "");
  const [multiFileEnabled, setMultiFileEnabled] = useState(false);
  const [companions, setCompanions] = useState(EMPTY_COMPANIONS);
  const [usedFields, setUsedFields] = useState({});
  const [loading, setLoading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [imageFilter, setImageFilter] = useState("");

  /* Video tab */
  const [video, setVideo] = useState(null);
  const [videoModels, setVideoModels] = useState([]);
  const [videoUrl, setVideoUrl] = useState("");
  const [videoFilter, setVideoFilter] = useState("");

  /* Speech tab */
  const [speech, setSpeech] = useState(null);
  const [speechModels, setSpeechModels] = useState([]);
  const [speechModel, setSpeechModel] = useState("");
  const [speechUrl, setSpeechUrl] = useState("");

  /* TTS tab */
  const [tts, setTts] = useState(null);
  const [ttsModels, setTtsModels] = useState([]);
  const [ttsVoices, setTtsVoices] = useState({ defaults: [], cloned: [] });
  const [ttsUrl, setTtsUrl] = useState("");
  const [ttsFilter, setTtsFilter] = useState("");
  const [ttsFamilies, setTtsFamilies] = useState([]);
  const [savedTts, setSavedTts] = useState(null);

  /* Text Chat tab */
  const [llm, setLlm] = useState(null);
  const [llmModels, setLlmModels] = useState([]);
  const [llmUrl, setLlmUrl] = useState("");
  const [chatModel, setChatModel] = useState("");
  const [mmproj, setMmproj] = useState("");
  const [hfQuery, setHfQuery] = useState("");
  const [hfFilters, setHfFilters] = useState([]);
  const [hfResults, setHfResults] = useState([]);
  const [hfLoading, setHfLoading] = useState(false);
  const [hfWarning, setHfWarning] = useState("");
  const [hfPage, setHfPage] = useState(1);
  const [hfHasMore, setHfHasMore] = useState(false);

  /* Live engine status, polled so a model load shows % and MB/GB. */
  const [live, setLive] = useState({ image: null, speech: null, tts: null, llm: null });

  /* Shared download progress */
  const [download, setDownload] = useState(null);
  /* Import progress (file name, %, MB/GB) */
  const [importState, setImportState] = useState(null);
  /* LoRA files for the image generator */
  const [loras, setLoras] = useState([]);
  const [loraFilter, setLoraFilter] = useState("");
  const videoInput = useRef(null);
  const speechInput = useRef(null);
  const ttsInput = useRef(null);
  const llmInput = useRef(null);
  const imageInput = useRef(null);

  const report = useCallback((message) => {
    setNotice(message);
    setError("");
  }, []);

  const fail = useCallback((e) => {
    setError(errText(e));
    setNotice("");
  }, []);

  const ask = useCallback(async (title, text) => {
    if (typeof props.showConfirm === "function") {
      try { return await props.showConfirm({ title, message: text }); } catch (_) { return false; }
    }
    return window.confirm(`${title}\n\n${text}`);
  }, [props]);

  /* ── Image ────────────────────────────────────────────── */
  const loadModels = useCallback(async () => {
    try {
      const res = await fetch("/api/models");
      const data = await res.json();
      const list = Array.isArray(data?.models) ? data.models : [];
      const scanned = Array.isArray(data?.scanned) ? data.scanned : list;
      setFiles(list);
      setCompanionFiles(scanned);
      setSelectedModel((cur) => {
        if (cur && list.some((m) => m.filename === cur)) return cur;
        const firstImage = scanned.find((m) => m.detectedKind === "image");
        return firstImage?.filename || list[0]?.filename || "";
      });
    } catch (e) {
      fail("Could not read the image model list: " + errText(e));
    }
  }, [fail]);

  const loadImageSettings = useCallback(async () => {
    try {
      const status = await getBackendStatus();
      const s = status?.settings;
      if (!s) return;
      const next = {
        vae: s.vae || "",
        clipL: s.clipL || "",
        clipG: s.clipG || "",
        t5xxl: s.t5xxl || "",
        llm: s.llm || "",
        uncondDiffusionModel: s.uncondDiffusionModel || "",
        highNoiseDiffusionModel: s.highNoiseDiffusionModel || "",
        embeddingsConnectors: s.embeddingsConnectors || "",
        tokenizer: s.tokenizer || "",
        audioVae: s.audioVae || "",
        clipVision: s.clipVision || "",
        llmVision: s.llmVision || "",
        audioEncoder: s.audioEncoder || "",
        taesd: s.taesd || "",
        controlNet: s.controlNet || "",
        upscaleModel: s.upscaleModel || "",
      };
      setCompanions(next);
      if (Object.values(next).some(Boolean)) setMultiFileEnabled(true);
      if (s.model) {
        const name = String(s.model).split(/[\\/]/).pop();
        if (name) setSelectedModel((cur) => cur || name);
      }
    } catch (_) {}
  }, []);

  const toggleMultiFile = (on) => {
    setMultiFileEnabled(on);
    setUsedFields({});
    setCompanions(on ? { ...EMPTY_COMPANIONS } : EMPTY_COMPANIONS);
  };

  const autoFill = () => {
    const next = { ...companions };
    const used = {};
    for (const file of companionFiles) {
      const field = HINT_TO_FIELD[file.type];
      if (!field || next[field] || used[field]) continue;
      next[field] = file.filename;
      used[field] = true;
    }
    setCompanions(next);
    setUsedFields(used);
  };

  const updateCompanion = (key, value) => {
    setCompanions((prev) => ({ ...prev, [key]: value }));
    setUsedFields((prev) => ({ ...prev, [key]: false }));
  };

  const imageModelCount = companionFiles.filter((m) => m.detectedKind === "image").length;

  const handleLoadImage = async () => {
    if (!selectedModel) return;
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const payload = { ...constraints };
      // Multi-file models load the main file as a standalone diffusion model
      // (sd.cpp --diffusion-model) with the selected companion files.
      payload.diffusionModel = Boolean(multiFileEnabled);
      if (multiFileEnabled) {
        for (const field of COMPANION_FIELDS) {
          payload[field.key] = companions[field.key] || null;
        }
      }
      // Ideogram 4.6 runs best with these values; send them with the load so
      // the backend starts with the right defaults instead of restarting later.
      if (String(selectedModel).toLowerCase().includes("ideogram")) {
        Object.assign(payload, {
          steps: 12,
          standardSteps: 12,
          cfgScale: 1.0,
          sampler: "euler",
          scheduler: "logit_normal",
          width: 1024,
          height: 1024,
        });
        setConstraints?.((prev) => ({
          ...prev,
          steps: 12,
          standardSteps: 12,
          cfgScale: 1.0,
          sampler: "euler",
          scheduler: "logit_normal",
          width: 1024,
          height: 1024,
        }));
      }
      await startServer(selectedModel, payload);
      setActiveModel?.(selectedModel);
      setServerRunning?.(true);
      report("Load request sent for " + selectedModel + ".");
      loadImageSettings();
    } catch (e) {
      fail(e);
    } finally {
      setLoading(false);
    }
  };

  const handleStopImage = async () => {
    setStopping(true);
    setError("");
    try {
      await stopServer();
      setServerRunning?.(false);
      report("Image backend stopped.");
    } catch (e) {
      fail(e);
    } finally {
      setStopping(false);
    }
  };

  /* ── Video ────────────────────────────────────────────── */
  const loadVideo = useCallback(async () => {
    try {
      const [status, models] = await Promise.all([getVideoStatus(), listVideoModels()]);
      setVideo(status || null);
      setVideoModels(Array.isArray(models?.models) ? models.models : []);
    } catch (e) {
      setVideo({ ok: false, sdBinary: "", error: errText(e) });
      setVideoModels([]);
      fail("Could not read the video engine: " + errText(e));
    }
  }, [fail]);

  /* ── Speech ───────────────────────────────────────────── */
  const loadSpeech = useCallback(async () => {
    try {
      const [status, models] = await Promise.all([getSpeechStatus(), listSpeechModels()]);
      setSpeech(status || null);
      const list = Array.isArray(models) ? models : [];
      setSpeechModels(list);
      setSpeechModel((cur) => {
        const installed = list.filter((m) => m.installed);
        if (cur && installed.some((m) => (m.id || m.filename) === cur)) return cur;
        const current = status?.settings?.model;
        if (current && installed.some((m) => (m.id || m.filename) === current || m.filename === current)) return current;
        return installed[0]?.id || installed[0]?.filename || "";
      });
    } catch (e) {
      fail("Could not read the speech models: " + errText(e));
    }
  }, [fail]);

  /* ── TTS ──────────────────────────────────────────────── */
  const loadTtsVoices = useCallback(async (model) => {
    try {
      const groups = await listTtsVoices(model || "");
      setTtsVoices({ defaults: groups.defaults || [], cloned: groups.cloned || [] });
    } catch (_) {
      setTtsVoices({ defaults: [], cloned: [] });
    }
  }, []);

  const loadTts = useCallback(async () => {
    try {
      const [status, models, families] = await Promise.all([
        getTtsStatus(),
        listTtsModels(),
        listTtsFamilies().catch(() => []),
      ]);
      setTts(status || null);
      setTtsModels(Array.isArray(models) ? models : []);
      setTtsFamilies(Array.isArray(families) ? families : []);
      loadTtsVoices(status?.settings?.model || ttsSettings?.model || "");
    } catch (e) {
      fail("Could not read the TTS models: " + errText(e));
    }
  }, [fail, loadTtsVoices, ttsSettings?.model]);

  /* ── Text Chat ────────────────────────────────────────── */
  const loadLlm = useCallback(async () => {
    try {
      const [status, models] = await Promise.all([getLlmStatus(), listLlmModels()]);
      setLlm(status || null);
      const list = Array.isArray(models) ? models : [];
      setLlmModels(list);
      const chat = list.filter((m) => !m.isProjector);
      setChatModel((cur) => {
        if (cur && chat.some((m) => m.filename === cur)) return cur;
        return status?.settings?.model || chat[0]?.filename || "";
      });
      const projectors = list.filter((m) => m.isProjector);
      setMmproj((cur) => {
        if (cur && projectors.some((m) => m.filename === cur)) return cur;
        return status?.settings?.mmproj || "";
      });
    } catch (e) {
      fail("Could not read the text models: " + errText(e));
    }
  }, [fail]);

  const searchHf = async (page = 1) => {
    setHfLoading(true);
    if (page === 1) setHfWarning("");
    try {
      const data = await searchHuggingFaceModels(hfQuery, hfFilters, page);
      const models = data.models || [];
      setHfResults((prev) => (page === 1 ? models : [...prev, ...models]));
      setHfPage(page);
      setHfHasMore(Boolean(data.hasMore));
      if (data.warning) setHfWarning(data.warning);
      if (!models.length && page === 1) setHfWarning("No models found. Try another search word.");
    } catch (e) {
      if (page === 1) setHfResults([]);
      setHfWarning(errText(e));
    } finally {
      setHfLoading(false);
    }
  };

  const toggleHfFilter = (name) => {
    setHfFilters((prev) => (prev.includes(name) ? prev.filter((f) => f !== name) : [...prev, name]));
  };

  /* Poll every engine status. Fast while a model loads, slow when idle. */
  const imageLoadingNow = Boolean(live.image?.loading?.active);
  const ttsLoadingNow = Boolean(live.tts?.loading);
  const llmLoadingNow = Boolean(live.llm?.loading);
  const anyLoading = imageLoadingNow || ttsLoadingNow || llmLoadingNow;

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const [image, speech, ttsStatus, llmStatus] = await Promise.all([
        getBackendStatus().catch(() => null),
        getSpeechStatus().catch(() => null),
        getTtsStatus().catch(() => null),
        getLlmStatus().catch(() => null),
      ]);
      if (!cancelled) setLive({ image, speech, tts: ttsStatus, llm: llmStatus });
    };
    tick();
    const timer = setInterval(tick, anyLoading ? 900 : 5000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [anyLoading]);

  useEffect(() => { loadModels(); loadImageSettings(); }, [loadModels, loadImageSettings]);
  useEffect(() => {
    if (tab === "video") loadVideo();
    if (tab === "speech") loadSpeech();
    if (tab === "tts") loadTts();
    if (tab === "text") loadLlm();
    if (tab === "installed") { loadModels(); loadVideo(); loadSpeech(); loadTts(); loadLlm(); }
  }, [tab, loadVideo, loadSpeech, loadTts, loadLlm]);

  useEffect(() => {
    if (activeModel) setSelectedModel(activeModel);
  }, [activeModel]);

  const refreshAll = useCallback(async () => {
    await Promise.allSettled([loadModels(), loadVideo(), loadSpeech(), loadTts(), loadLlm()]);
    try { window.dispatchEvent(new CustomEvent("localai-models-changed")); } catch (_) {}
  }, [loadModels, loadVideo, loadSpeech, loadTts, loadLlm]);

  /* Poll the shared download progress while a model downloads. */
  useEffect(() => {
    if (!download?.filename) return undefined;
    const timer = setInterval(async () => {
      const p = await getDownloadProgress(download.filename);
      if (p?.status === "error") {
        setDownload(null);
        fail(p.error || "Download failed.");
        refreshAll();
        return;
      }
      if (!p || !p.active) {
        setDownload(null);
        clearInterval(timer);
        refreshAll();
        return;
      }
      setDownload((cur) => (cur ? {
        ...cur,
        progress: Number(p.progress || 0),
        speed: Number(p.speed || 0),
        eta: Number(p.eta || 0),
        status: p.status || "downloading",
      } : cur));
    }, 1500);
    return () => clearInterval(timer);
  }, [download?.filename, refreshAll]);

  const startDownload = async (name, fn, resetUrl) => {
    setError("");
    setNotice("");
    try {
      await fn();
      setDownload({ filename: name, progress: 0, status: "starting" });
      report("Download started. It continues in the background.");
      resetUrl?.("");
    } catch (e) {
      fail(e);
    }
  };

  // Import shows its own bar: file name, %, MB/GB sent and speed. The server
  // registers the file before this answers, so the list reloads with it.
  const runImport = async (ref, fn) => {
    const file = ref.current?.files?.[0];
    if (!file) return;
    setBusy("import");
    setError("");
    const startedAt = Date.now();
    setImportState({
      name: file.name, percent: 0, loaded: 0, total: file.size,
      speed: 0, eta: 0, status: "Starting import…", done: false,
    });
    const onProgress = (info) => {
      const loaded = Math.round((Number(info?.progress) || 0) / 100 * file.size);
      setImportState({
        name: file.name,
        percent: Math.max(0, Math.min(100, Number(info?.progress) || 0)),
        loaded,
        total: file.size,
        speed: Number(info?.speed_mb_s) || 0,
        eta: Number(info?.eta_secs) || 0,
        status: info?.status || "Copying to the models folder…",
        done: false,
      });
    };
    try {
      await fn(file, onProgress);
      const secs = Math.max(0.1, (Date.now() - startedAt) / 1000);
      setImportState({
        name: file.name, percent: 100, loaded: file.size, total: file.size,
        speed: file.size / secs / (1024 * 1024), eta: 0, status: "Imported", done: true,
      });
      report(`Imported ${file.name} (${fmtBytes(file.size)}).`);
      if (ref.current) ref.current.value = "";
      await refreshAll();
      setTimeout(() => setImportState((cur) => (cur?.name === file.name && cur?.done ? null : cur)), 6000);
    } catch (e) {
      setImportState(null);
      fail(e);
    } finally {
      setBusy("");
    }
  };

  /* LoRA selection for the image generator (kept with the model settings). */
  const selectedLoras = Array.isArray(constraints?.loras) ? constraints.loras : [];
  const setSelectedLoras = (next) => setConstraints?.((prev) => ({ ...(prev || {}), loras: next }));
  const toggleLora = (name) => {
    const exists = selectedLoras.find((l) => l.name === name);
    setSelectedLoras(exists
      ? selectedLoras.filter((l) => l.name !== name)
      : [...selectedLoras, { name, weight: 0.8 }]);
  };
  const setLoraWeight = (name, weight) => {
    setSelectedLoras(selectedLoras.map((l) => (l.name === name ? { ...l, weight } : l)));
  };
  const refreshLoras = useCallback(() => {
    listLoras().then(setLoras).catch(() => setLoras([]));
  }, []);
  useEffect(() => { refreshLoras(); }, [refreshLoras]);

  const deleteRow = async (label, fn, filename, reload) => {
    const yes = await ask("Delete file", `Delete ${label}?`);
    if (!yes) return;
    setError("");
    try {
      await fn(filename);
      report(`Deleted ${label}.`);
      await reload();
      await refreshAll();
    } catch (e) {
      fail(e);
    }
  };

  /* ── TTS settings ─────────────────────────────────────── */
  const updateTts = (key, value) => {
    setTtsSettings?.((prev) => ({ ...(prev || {}), [key]: value }));
    if (key === "model") loadTtsVoices(value);
  };

  const saveTtsSettings = () => {
    try {
      const snapshot = {
        ...(ttsSettings || {}),
        detectedFamily: ttsFeatures?.family || "",
        familyLabel: ttsFeatures?.label || "",
        task: ttsSettings?.task || (ttsFeatures?.task || []).join(","),
        voiceCloning: ttsSettings?.voiceCloning ?? ttsFeatures?.voiceCloning ?? null,
        savedAt: new Date().toISOString(),
      };
      delete snapshot.voice;
      delete snapshot.speed;
      localStorage.setItem(TTS_SAVED_KEY, JSON.stringify(snapshot));
      setSavedTts(snapshot);
      report("TTS settings saved.");
    } catch (e) {
      fail(e);
    }
  };

  const loadSavedTtsSettings = async () => {
    setError("");
    setNotice("");
    try {
      const raw = localStorage.getItem(TTS_SAVED_KEY);
      if (!raw) {
        report("No saved TTS settings yet. Press Save settings first.");
        return;
      }
      const saved = JSON.parse(raw);
      setTtsSettings?.((prev) => ({ ...(prev || {}), ...saved }));
      setSavedTts(saved);
      if (!saved.model) {
        report("Saved TTS settings loaded.");
        return;
      }
      await startTts(saved.model, {
        family: saved.family || undefined,
        task: saved.task || undefined,
      });
      report(`Loaded ${saved.model} with the saved settings.`);
      loadTts();
    } catch (e) {
      fail(e);
    }
  };

  useEffect(() => {
    try {
      const raw = localStorage.getItem(TTS_SAVED_KEY);
      if (raw) setSavedTts(JSON.parse(raw));
    } catch (_) {}
  }, []);

  /* ── Video settings ───────────────────────────────────── */
  const videoPick = (key, value) => {
    setVideoSettings?.((prev) => ({ ...(prev || {}), [key]: value }));
  };

  /* ── shared styles ────────────────────────────────────── */
  const tabStyle = (id) => ({
    display: "flex", alignItems: "center", gap: 6,
    padding: "8px 14px",
    borderRadius: 9999,
    border: "1px solid var(--border-color)",
    background: tab === id ? "var(--md-sys-color-primary)" : "transparent",
    color: tab === id ? "var(--md-sys-color-on-primary)" : "var(--md-sys-color-on-surface)",
    cursor: "pointer",
    fontWeight: 600,
    fontSize: ".82rem",
    whiteSpace: "nowrap",
  });

  const rowStyle = { display: "grid", gap: 6, marginBottom: 14 };
  const muted = { fontSize: ".78rem", opacity: 0.7 };
  const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 12 };

  // List every file in app/models so a newly imported model never disappears
  // because its header type could not be detected.
  const visibleImage = companionFiles.filter((m) => !imageFilter.trim() || m.filename.toLowerCase().includes(imageFilter.trim().toLowerCase()));
  const installedSpeech = speechModels.filter((m) => m.installed);
  const installedTts = ttsModels.filter((m) => m.installed !== false && !m.invalid);
  const visibleTts = installedTts.filter((m) => !ttsFilter.trim() || String(m.name || m.filename).toLowerCase().includes(ttsFilter.trim().toLowerCase()));
  const selectedTts = ttsModels.find((m) => m.filename === ttsSettings?.model || m.id === ttsSettings?.model) || null;
  const ttsFeatures = selectedTts?.features || null;
  const ttsCloning = ttsSettings?.voiceCloning ?? ttsFeatures?.voiceCloning ?? null;
  const chatModels = llmModels.filter((m) => !m.isProjector);
  const projectorModels = llmModels.filter((m) => m.isProjector);

  /* One loader row per engine that is loading a model right now. */
  const loadingTasks = [];
  const imageLoad = live.image?.loading;
  if (imageLoad?.active) {
    loadingTasks.push({
      engine: "Image",
      model: imageLoad.model || selectedModel || "image model",
      progress: Math.min(99, Math.round(imageLoad.progress || 0)),
      loadedBytes: imageLoad.loadedBytes || imageLoad.current || 0,
      totalBytes: imageLoad.totalBytes || imageLoad.total || 0,
      phase: imageLoad.phase || "Loading model weights",
    });
  }
  const ttsLoad = live.tts?.loadingInfo;
  if (ttsLoad?.active) {
    loadingTasks.push({
      engine: "TTS",
      model: ttsLoad.model || "TTS model",
      progress: Math.min(99, Math.round(ttsLoad.progress || 0)),
      loadedBytes: ttsLoad.loadedBytes || 0,
      totalBytes: ttsLoad.totalBytes || 0,
      phase: ttsLoad.phase || "Loading model weights",
    });
  }
  const llmLoad = live.llm?.loading ? live.llm.loadProgress : null;
  if (llmLoad) {
    loadingTasks.push({
      engine: "Text Chat",
      model: llmLoad.model || "text model",
      progress: Math.min(99, Math.round(llmLoad.progress || 0)),
      loadedBytes: llmLoad.current || 0,
      totalBytes: llmLoad.total || 0,
      phase: llmLoad.phase || "Loading model weights",
    });
  }

  /* A model counts as loaded when the engine says so, not only by the button
     state, so the Unload button always appears after a load. */
  const imageLoaded = Boolean(live.image?.running || serverRunning);
  const imageLoading = Boolean(imageLoad?.active || loading);
  const speechLoaded = Boolean(live.speech?.ready || live.speech?.running || speech?.ready || speech?.running);
  const ttsLoaded = Boolean(live.tts?.ready || live.tts?.running || live.tts?.loading || tts?.ready || tts?.running);
  const ttsLoadedName = live.tts?.model || tts?.settings?.model || "";
  const speechLoadedName = live.speech?.settings?.model || speech?.settings?.model || "";
  const llmLoadedName = live.llm?.settings?.model || llm?.settings?.model || "";
  const ttsDevice = ttsSettings?.device || "cpu";

  const modelOptions = (type) => videoModels.filter((m) => type === "main" ? m.type === "main" || !m.type : m.type === type);

  const installedGroups = [
    { folder: "app/models", items: files, kind: "image" },
    { folder: "app/video-models", items: videoModels, kind: "video" },
    { folder: "app/speech-models", items: installedSpeech, kind: "speech" },
    { folder: "app/tts-models", items: installedTts, kind: "tts" },
    { folder: "app/llm-models", items: llmModels, kind: "text" },
  ];

  return (
    <div className="container" style={{ overflow: "auto", padding: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, gap: 12, flexWrap: "wrap" }}>
        <div>
          <div className="workspace-title">Model Manager</div>
          <div className="workspace-subtitle">
            {files.length} image file{files.length === 1 ? "" : "s"} &middot; {imageModelCount} image model{imageModelCount === 1 ? "" : "s"}
          </div>
        </div>
        <button className="m3-btn m3-btn-outlined" onClick={refreshAll}>
          <RefreshCw size={16} />
          <span>Refresh</span>
        </button>
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 18, flexWrap: "wrap" }}>
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button key={t.id} style={tabStyle(t.id)} onClick={() => setTab(t.id)}>
              <Icon size={15} />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {loadingTasks.map((task) => (
        <div
          key={task.engine}
          style={{
            marginBottom: 16, padding: "10px 14px", borderRadius: 10,
            background: "var(--md-sys-color-surface-variant)", border: "1px solid var(--border-color)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: ".8rem", marginBottom: 6, flexWrap: "wrap" }}>
            <Loader2 size={14} className="progress-spinner" />
            <span>Loading {task.engine} model {task.model} — {task.progress}%</span>
            {task.totalBytes > 0 && (
              <span style={{ opacity: 0.7 }}>
                {fmtBytes(task.loadedBytes)} / {fmtBytes(task.totalBytes)}
              </span>
            )}
            <span style={{ opacity: 0.6, flex: "1 1 140px", textAlign: "right" }}>{task.phase}</span>
          </div>
          <div style={{ height: 4, borderRadius: 9999, background: "var(--border-color)", overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${Math.max(2, task.progress)}%`, background: "var(--md-sys-color-primary)", transition: "width .3s" }} />
          </div>
        </div>
      ))}

      {importState && (
        <div style={{
          marginBottom: 16, padding: "10px 14px", borderRadius: 10,
          background: "var(--md-sys-color-surface-variant)", border: "1px solid var(--border-color)",
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: ".8rem", marginBottom: 6, flexWrap: "wrap" }}>
            {importState.done
              ? <CheckCircle2 size={14} style={{ color: "#059669" }} />
              : <Loader2 size={14} className="progress-spinner" />}
            <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", maxWidth: 360 }} title={importState.name}>
              {importState.name}
            </span>
            <span>{importState.percent.toFixed(1)}%</span>
            <span style={{ opacity: 0.7 }}>
              {fmtBytes(importState.loaded)} / {fmtBytes(importState.total)}
            </span>
            {!importState.done && importState.speed > 0 && (
              <span style={{ opacity: 0.7 }}>{importState.speed.toFixed(1)} MB/s</span>
            )}
            {!importState.done && importState.eta > 0 && (
              <span style={{ opacity: 0.7, marginLeft: "auto" }}>{Math.ceil(importState.eta)}s left</span>
            )}
          </div>
          <div style={{ height: 5, borderRadius: 9999, background: "var(--border-color)", overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${Math.max(1, importState.percent)}%`, background: importState.done ? "#059669" : "var(--md-sys-color-primary)", transition: "width .3s" }} />
          </div>
          <div style={{ fontSize: ".72rem", opacity: 0.7, marginTop: 4 }}>{importState.status}</div>
        </div>
      )}

      {download && (
        <div style={{
          marginBottom: 16, padding: "10px 14px", borderRadius: 10,
          background: "var(--md-sys-color-surface-variant)", border: "1px solid var(--border-color)",
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: ".8rem", marginBottom: 6 }}>
            <Loader2 size={14} className="progress-spinner" />
            <span>
              Downloading {download.filename} — {Number(download.progress || 0).toFixed(1)}%
              {download.speed > 0 ? ` · ${fmtSpeed(download.speed)}` : ""}
              {download.eta > 0 ? ` · about ${Math.max(1, Math.round(download.eta / 60))} min left` : ""}
            </span>
          </div>
          <div style={{ height: 4, borderRadius: 9999, background: "var(--border-color)", overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${Math.max(2, Math.min(100, download.progress || 0))}%`, background: "var(--md-sys-color-primary)", transition: "width .3s" }} />
          </div>
        </div>
      )}

      {error && (
        <div style={{ marginBottom: 16, padding: "10px 14px", borderRadius: 10, background: "rgba(239,68,68,.12)", border: "1px solid rgba(239,68,68,.4)", color: "#b91c1c", display: "flex", gap: 8, alignItems: "flex-start" }}>
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <span style={{ fontSize: ".85rem" }}>{error}</span>
        </div>
      )}
      {notice && (
        <div style={{ marginBottom: 16, padding: "10px 14px", borderRadius: 10, background: "rgba(16,185,129,.12)", border: "1px solid rgba(16,185,129,.4)", color: "#047857", display: "flex", gap: 8, alignItems: "center" }}>
          <CheckCircle size={16} />
          <span style={{ fontSize: ".85rem" }}>{notice}</span>
        </div>
      )}

      {/* ── IMAGE ─────────────────────────────────────────── */}
      {tab === "image" && (
        <>
          <div className="m3-card">
            <div className="m3-card-title"><ImageIcon size={18} /> Image model</div>
            <div style={rowStyle}>
              <select className="m3-input" value={selectedModel} onChange={(e) => setSelectedModel(e.target.value)}>
                <option value="">— select a model file —</option>
                {visibleImage.map((m) => (
                  <option key={m.filename} value={m.filename}>{m.filename} ({m.size || ""})</option>
                ))}
              </select>
              <span style={muted}>
                {visibleImage.length
                  ? "Only downloaded files in app/models are listed."
                  : "No image model files found in app/models. Download one below."}
              </span>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className="m3-btn m3-btn-filled" onClick={handleLoadImage} disabled={!selectedModel || imageLoading}>
                {imageLoading ? <Loader2 size={16} className="progress-spinner" /> : <Play size={16} />}
                <span>{imageLoading ? "Loading…" : "Load model"}</span>
              </button>
              {imageLoaded && (
                <button className="m3-btn m3-btn-error" onClick={handleStopImage} disabled={stopping}>
                  {stopping ? <Loader2 size={16} className="progress-spinner" /> : <Square size={16} />}
                  <span>Stop backend</span>
                </button>
              )}
            </div>
          </div>

          <div className="m3-card">
            <div className="m3-switch-row" style={{ alignItems: "flex-start" }}>
              <div className="m3-switch-info" style={{ maxWidth: 620 }}>
                <span className="m3-switch-title"><Layers size={16} style={{ verticalAlign: "-3px", marginRight: 4 }} />Multi-File Model</span>
                <span className="m3-switch-description">
                  Use this for split checkpoints (FLUX, SD3, WAN and similar). Choose the components that
                  belong to the model. Each picker lists every file in app/models.
                </span>
              </div>
              <Switch checked={multiFileEnabled} onChange={toggleMultiFile} />
            </div>

            {multiFileEnabled && (
              <div style={{ marginTop: 16 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, gap: 8, flexWrap: "wrap" }}>
                  <span style={muted}>{companionFiles.length} companion file{companionFiles.length === 1 ? "" : "s"} found</span>
                  <button className="m3-btn m3-btn-tonal" style={{ fontSize: ".78rem", padding: "4px 12px" }} onClick={autoFill}>
                    <RefreshCw size={13} />
                    <span>Auto-select suggested</span>
                  </button>
                </div>

                {!companionFiles.length && (
                  <div style={{ fontSize: ".85rem", padding: "10px 14px", borderRadius: 10, background: "rgba(251,191,36,.12)", border: "1px solid rgba(251,191,36,.4)" }}>
                    No files in app/models, so the companion pickers have nothing to list.
                  </div>
                )}

                <div style={grid}>
                  {COMPANION_FIELDS.map((field) => (
                    <div key={field.key} style={rowStyle}>
                      <label style={{ fontSize: ".78rem", fontWeight: 600, opacity: 0.85 }}>
                        {field.label}
                        {usedFields[field.key] && <span style={{ marginLeft: 6, color: "#059669", fontWeight: 700 }}>suggested</span>}
                      </label>
                      <select className="m3-input" value={companions[field.key] || ""} onChange={(e) => updateCompanion(field.key, e.target.value)}>
                        <option value="">— none —</option>
                        {companionFiles.map((m) => (
                          <option key={m.filename} value={m.filename}>{m.filename}</option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="m3-card">
            <div className="m3-card-title"><HardDrive size={18} /> Installed image files</div>
            <LibraryFilter value={imageFilter} onChange={setImageFilter} placeholder="Filter installed image models…" />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
              <button className="m3-btn m3-btn-outlined" onClick={() => imageInput.current?.click()} disabled={busy === "import"}>
                <Upload size={15} /><span>Import file</span>
              </button>
              <input
                ref={imageInput}
                type="file"
                accept=".safetensors,.ckpt,.gguf,.pt,.pth"
                style={{ display: "none" }}
                onChange={() => runImport(imageInput, (file, onProgress) => importModelFile(file, onProgress))}
              />
            </div>
            {!visibleImage.length && <div style={muted}>No image files yet.</div>}
            {visibleImage.map((m) => (
              <ModelRow
                key={m.filename}
                title={m.filename}
                subtitle={`${m.size || m.sizeBytes || ""}${m.type ? ` · ${m.type}` : ""}${m.detectedKind && m.detectedKind !== "image" ? ` · ${m.detectedKind}` : ""}`}
                badge={activeModel === m.filename ? <Seal tone="good">loaded</Seal> : null}
              >
                <button className="m3-btn m3-btn-outlined" style={{ padding: 6 }} onClick={() => deleteRow(m.filename, deleteModel, m.filename, loadModels)}>
                  <Trash2 size={15} />
                </button>
                {imageLoaded && activeModel === m.filename && (
                  <button
                    className="m3-btn m3-btn-error"
                    style={{ padding: "4px 10px", fontSize: ".74rem" }}
                    onClick={async () => {
                      try {
                        await stopServer();
                        setServerRunning?.(false);
                        setLive((cur) => ({ ...cur, image: null }));
                        report("Image model unloaded.");
                        loadImageSettings();
                      } catch (e) { fail(e); }
                    }}
                  >
                    <Square size={13} /><span>Unload</span>
                  </button>
                )}
              </ModelRow>
            ))}
          </div>

          <div className="m3-card">
            <div className="m3-card-title"><Layers size={18} /> LoRA image models</div>
            <div style={{ ...muted, marginBottom: 10 }}>
              Drop LoRA files in <code>app/lora-image-models</code>. Pick one or more here; the Image
              Generator adds them to every prompt. The weight is the strength of each LoRA.
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
              <div style={{ flex: "1 1 220px" }}>
                <LibraryFilter value={loraFilter} onChange={setLoraFilter} placeholder="Filter LoRA files…" />
              </div>
              <button className="m3-btn m3-btn-outlined" onClick={refreshLoras}>
                <RefreshCw size={15} /><span>Refresh</span>
              </button>
              {selectedLoras.length > 0 && (
                <button className="m3-btn m3-btn-text" onClick={() => setSelectedLoras([])}>
                  <span>Clear ({selectedLoras.length})</span>
                </button>
              )}
            </div>
            {loras.length === 0 ? (
              <div style={muted}>No LoRA files yet. Put .safetensors files in app/lora-image-models.</div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 260, overflowY: "auto" }}>
                {loras
                  .filter((l) => !loraFilter.trim() || l.name.toLowerCase().includes(loraFilter.trim().toLowerCase()))
                  .map((lora) => {
                    const picked = selectedLoras.find((l) => l.name === lora.name);
                    return (
                      <div
                        key={lora.name}
                        style={{
                          display: "flex", alignItems: "center", gap: 10, padding: "6px 8px",
                          borderRadius: 8,
                          background: picked ? "var(--md-sys-color-surface-variant)" : "transparent",
                          border: "1px solid " + (picked ? "var(--md-sys-color-primary)" : "transparent"),
                        }}
                      >
                        <input type="checkbox" checked={Boolean(picked)} onChange={() => toggleLora(lora.name)} />
                        <span style={{ flex: 1, minWidth: 0, fontSize: ".78rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={lora.name}>
                          {lora.name}
                        </span>
                        <span style={{ fontSize: ".7rem", opacity: 0.6 }}>{lora.sizeLabel || fmtBytes(lora.size)}</span>
                        {picked && (
                          <input
                            type="number" className="m3-input" min={-2} max={2} step={0.05}
                            value={picked.weight}
                            onChange={(e) => setLoraWeight(lora.name, parseFloat(e.target.value) || 0)}
                            style={{ width: 70, height: 28, padding: "0 6px" }}
                            title="LoRA weight"
                          />
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </div>

          <HfLibrary
            kind="image"
            busy={Boolean(download)}
            onDownload={(url, filename) => startDownload(filename, () => downloadModel(url))}
          />
        </>
      )}

      {/* ── VIDEO ─────────────────────────────────────────── */}
      {tab === "video" && (
        <>
          <div className="m3-card">
            <div className="m3-card-title"><Cpu size={18} /> Video engine</div>
            {!video ? (
              <div style={muted}><Loader2 size={13} className="progress-spinner" /> Checking the engine…</div>
            ) : video.sdBinary ? (
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <Seal tone="good">Engine ready</Seal>
                <Seal>{video.backendMode || "auto"}</Seal>
                <span style={{ ...muted, wordBreak: "break-all" }}>{video.sdBinary}</span>
              </div>
            ) : (
              <div style={{ fontSize: ".85rem", padding: "10px 14px", borderRadius: 10, background: "rgba(251,191,36,.12)", border: "1px solid rgba(251,191,36,.4)" }}>
                <Info size={14} style={{ verticalAlign: "-2px", marginRight: 6 }} />
                No stable-diffusion.cpp video binary was found in app/backend/{navigator.platform?.includes("Win") ? "win" : "linux"}/.
                {" "}Run the setup script for this machine, then press Refresh.
                {video.error ? <div style={{ marginTop: 6, opacity: 0.8 }}>{video.error}</div> : null}
              </div>
            )}
          </div>

          <div className="m3-card">
            <div className="m3-card-title"><Layers size={18} /> Multi-model pipeline</div>
            <div style={{ ...muted, marginBottom: 12 }}>
              Choose the files the Video Generator uses. These selections are saved with the video settings.
            </div>
            <div style={grid}>
              {VIDEO_FIELDS.map((field) => (
                <div key={field.key} style={rowStyle}>
                  <label style={{ fontSize: ".78rem", fontWeight: 600, opacity: 0.85 }}>{field.label}</label>
                  <select
                    className="m3-input"
                    value={videoSettings?.[field.key] || ""}
                    onChange={(e) => videoPick(field.key, e.target.value)}
                  >
                    <option value="">— auto —</option>
                    {modelOptions(field.type).map((m) => (
                      <option key={m.filename} value={m.filename}>{m.filename}</option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>

          <div className="m3-card">
            <div className="m3-card-title"><Film size={18} /> Installed video files</div>
            <LibraryFilter value={videoFilter} onChange={setVideoFilter} placeholder="Filter installed video models…" />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              <input
                className="m3-input"
                style={{ flex: "1 1 260px" }}
                placeholder="https://huggingface.co/…/resolve/main/model.safetensors"
                value={videoUrl}
                onChange={(e) => setVideoUrl(e.target.value)}
              />
              <button
                className="m3-btn m3-btn-filled"
                disabled={!videoUrl.trim()}
                onClick={() => startDownload(videoUrl.split("/").pop(), () => downloadVideoModel(videoUrl), setVideoUrl)}
              >
                <Download size={15} /><span>Download</span>
              </button>
              <button className="m3-btn m3-btn-outlined" onClick={() => videoInput.current?.click()} disabled={busy === "import"}>
                <Upload size={15} /><span>Import file</span>
              </button>
              <input ref={videoInput} type="file" accept=".safetensors,.gguf,.ckpt,.bin,.pth,.pt" style={{ display: "none" }} onChange={() => runImport(videoInput, (file, onProgress) => importVideoModel(file, onProgress))} />
            </div>

            {!videoModels.length && <div style={muted}>No video models in app/video-models yet. Download one below.</div>}
            {videoModels
              .filter((m) => !videoFilter.trim() || m.filename.toLowerCase().includes(videoFilter.trim().toLowerCase()))
              .map((m) => (
                <ModelRow key={m.filename} title={m.filename} subtitle={`${m.size || ""} · ${m.format || ""}`} badge={<Seal>{m.type}</Seal>}>
                  <button className="m3-btn m3-btn-outlined" style={{ padding: 6 }} onClick={() => deleteRow(m.filename, deleteVideoModel, m.filename, loadVideo)}>
                    <Trash2 size={15} />
                  </button>
                </ModelRow>
              ))}
          </div>

          <HfLibrary
            kind="video"
            busy={Boolean(download)}
            onDownload={(url, filename) => startDownload(filename, () => downloadVideoModel(url, filename))}
          />
        </>
      )}

      {/* ── SPEECH ────────────────────────────────────────── */}
      {tab === "speech" && (
        <>
          <div className="m3-card">
            <div className="m3-card-title"><Mic size={18} /> Speech model (Whisper)</div>
            <div style={rowStyle}>
              <select className="m3-input" value={speechModel} onChange={(e) => setSpeechModel(e.target.value)}>
                <option value="">— select a model —</option>
                {installedSpeech.map((m) => (
                  <option key={m.id || m.filename} value={m.id || m.filename}>{m.name || m.filename}</option>
                ))}
              </select>
              <span style={muted}>
                {speech?.settings?.model ? `Loaded: ${speech.settings.model}` : "No speech model is loaded."}
                {" "}Only downloaded models are listed.
              </span>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                className="m3-btn m3-btn-filled"
                disabled={!speechModel}
                onClick={async () => {
                  try { await startSpeech(speechModel, {}); report(`Loading ${speechModel}.`); loadSpeech(); } catch (e) { fail(e); }
                }}
              >
                <Play size={15} /><span>Load speech model</span>
              </button>
              {speechLoaded && (
                <button className="m3-btn m3-btn-error" onClick={async () => { try { await stopSpeech(); setLive((cur) => ({ ...cur, speech: null })); report("Speech backend stopped."); loadSpeech(); } catch (e) { fail(e); } }}>
                  <Square size={15} /><span>Unload</span>
                </button>
              )}
            </div>
          </div>

          <div className="m3-card">
            <div className="m3-card-title"><HardDrive size={18} /> Installed speech files</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              <input
                className="m3-input"
                style={{ flex: "1 1 260px" }}
                placeholder="https://huggingface.co/…/resolve/main/ggml-model.bin"
                value={speechUrl}
                onChange={(e) => setSpeechUrl(e.target.value)}
              />
              <button
                className="m3-btn m3-btn-filled"
                disabled={!speechUrl.trim()}
                onClick={() => startDownload(speechUrl.split("/").pop(), () => downloadSpeechModel(speechUrl, speechUrl.split("/").pop()), setSpeechUrl)}
              >
                <Download size={15} /><span>Download</span>
              </button>
              <button className="m3-btn m3-btn-outlined" onClick={() => speechInput.current?.click()} disabled={busy === "import"}>
                <Upload size={15} /><span>Import .bin</span>
              </button>
              <input ref={speechInput} type="file" accept=".bin" style={{ display: "none" }} onChange={() => runImport(speechInput, (file, onProgress) => importSpeechModel(file, onProgress))} />
            </div>
            {!installedSpeech.length && <div style={muted}>No speech models in app/speech-models yet.</div>}
            {installedSpeech.map((m) => (
              <ModelRow
                key={m.id || m.filename}
                title={m.name || m.filename}
                subtitle={`${m.size || ""}${m.language ? ` · ${m.language}` : ""}`}
                badge={speech?.settings?.model === m.filename ? <Seal tone="good">loaded</Seal> : <Seal tone="good">installed</Seal>}
              >
                <button className="m3-btn m3-btn-outlined" style={{ padding: 6 }} onClick={() => deleteRow(m.filename, deleteSpeechModel, m.filename, loadSpeech)}>
                  <Trash2 size={15} />
                </button>
                {speechLoaded && speechLoadedName && (speechLoadedName === m.filename || speechLoadedName === m.id) && (
                  <button
                    className="m3-btn m3-btn-error"
                    style={{ padding: "4px 10px", fontSize: ".74rem" }}
                    onClick={async () => {
                      try {
                        await stopSpeech();
                        setLive((cur) => ({ ...cur, speech: null }));
                        report("Speech model unloaded.");
                        loadSpeech();
                      } catch (e) { fail(e); }
                    }}
                  >
                    <Square size={13} /><span>Unload</span>
                  </button>
                )}
              </ModelRow>
            ))}
          </div>

          <HfLibrary
            kind="speech"
            busy={Boolean(download)}
            onDownload={(url, filename) => startDownload(filename, () => downloadSpeechModel(url, filename))}
          />
        </>
      )}

      {/* ── TTS ───────────────────────────────────────────── */}
      {tab === "tts" && (
        <>
          <div className="m3-card">
            <div className="m3-card-title"><Volume2 size={18} /> TTS settings</div>
            {selectedTts && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
                <Seal tone="good">{ttsFeatures?.label || selectedTts.family || "auto"}</Seal>
                <Seal tone={ttsCloning ? "good" : "neutral"}>{ttsCloning ? "voice cloning" : "preset voices"}</Seal>
                <Seal>{ttsFeatures?.supportsReferenceText ? "reference text" : "no reference text"}</Seal>
                <Seal>offline</Seal>
                {(selectedTts.modes || []).includes("streaming") && <Seal>streaming</Seal>}
                {ttsFeatures?.manual && <Seal tone="warn">manual family</Seal>}
              </div>
            )}
            <div style={grid}>
              <div style={rowStyle}>
                <label style={{ fontSize: ".78rem", fontWeight: 600, opacity: 0.85 }}>Engine model</label>
                <select className="m3-input" value={ttsSettings?.model || ""} onChange={(e) => updateTts("model", e.target.value)}>
                  <option value="">— select a model —</option>
                  {installedTts.map((m) => (
                    <option key={m.filename} value={m.filename}>{m.name || m.filename}</option>
                  ))}
                </select>
                <span style={muted}>
                  {selectedTts
                    ? `Detected family: ${ttsFeatures?.label || selectedTts.family || "unknown"}.`
                    : "Pick a model. The server detects its family from the file."}
                </span>
              </div>
              <div style={rowStyle}>
                <label style={{ fontSize: ".78rem", fontWeight: 600, opacity: 0.85 }}>Model family</label>
                <select className="m3-input" value={ttsSettings?.family || ""} onChange={(e) => updateTts("family", e.target.value)}>
                  <option value="">Auto — {ttsFeatures?.family || "detect"}</option>
                  {ttsFamilies.map((f) => (
                    <option key={f.family} value={f.family}>{f.label} ({f.family})</option>
                  ))}
                </select>
                <span style={muted}>
                  {ttsSettings?.family ? "Manual override is sent on load." : "Auto uses the detected family."}
                </span>
              </div>
              <div style={rowStyle}>
                <label style={{ fontSize: ".78rem", fontWeight: 600, opacity: 0.85 }}>Task</label>
                <select
                  className="m3-input"
                  value={ttsSettings?.task || (ttsFeatures?.task || ["tts"]).join(",")}
                  onChange={(e) => updateTts("task", e.target.value)}
                >
                  <option value="tts">Text to speech</option>
                  <option value="tts,clone">Text to speech + voice cloning</option>
                  <option value="asr">Speech recognition</option>
                </select>
              </div>
              <div style={rowStyle}>
                <label style={{ fontSize: ".78rem", fontWeight: 600, opacity: 0.85 }}>Voice cloning</label>
                <select
                  className="m3-input"
                  value={ttsSettings?.voiceCloning === undefined || ttsSettings?.voiceCloning === null
                    ? "auto"
                    : ttsSettings.voiceCloning ? "on" : "off"}
                  onChange={(e) => updateTts("voiceCloning", e.target.value === "auto" ? null : e.target.value === "on")}
                >
                  <option value="auto">
                    Auto — {ttsFeatures ? (ttsFeatures.voiceCloning ? "supported" : "not supported") : "detect"}
                  </option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </select>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 6 }}>
              <span style={{ ...muted, flex: "1 1 220px" }}>
                {ttsLoadedName ? `Loaded: ${ttsLoadedName}` : "No TTS model is loaded."}
                {savedTts?.savedAt ? ` Saved settings: ${new Date(savedTts.savedAt).toLocaleString()}.` : " No saved settings yet."}
              </span>
              <button
                className="m3-btn m3-btn-filled"
                disabled={!ttsSettings?.model || Boolean(ttsLoad?.active)}
                onClick={async () => {
                  try {
                    report(`Loading ${ttsSettings.model}.`);
                    await startTts(ttsSettings.model, {
                      family: ttsSettings.family || undefined,
                      task: ttsSettings.task || undefined,
                      device: ttsDevice,
                    });
                    report(`Loaded ${ttsSettings.model}.`);
                    loadTts();
                  } catch (e) { fail(e); }
                }}
              >
                {ttsLoad?.active ? <Loader2 size={15} className="progress-spinner" /> : <Play size={15} />}
                <span>{ttsLoad?.active ? "Loading…" : "Load TTS model"}</span>
              </button>
              {ttsLoaded && (
                <button className="m3-btn m3-btn-error" onClick={async () => { try { await stopTts(); setLive((cur) => ({ ...cur, tts: null })); report("TTS engine stopped."); loadTts(); } catch (e) { fail(e); } }}>
                  <Square size={15} /><span>Unload</span>
                </button>
              )}
              <button className="m3-btn m3-btn-tonal" onClick={saveTtsSettings}>
                <HardDrive size={15} /><span>Save settings</span>
              </button>
              <button className="m3-btn m3-btn-outlined" onClick={loadSavedTtsSettings}>
                <RefreshCw size={15} /><span>Load settings</span>
              </button>
            </div>
          </div>

          <div className="m3-card">
            <div className="m3-card-title"><HardDrive size={18} /> Installed TTS files</div>
            <LibraryFilter value={ttsFilter} onChange={setTtsFilter} placeholder="Filter installed TTS models…" />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              <input
                className="m3-input"
                style={{ flex: "1 1 260px" }}
                placeholder="https://huggingface.co/…/resolve/main/model.gguf"
                value={ttsUrl}
                onChange={(e) => setTtsUrl(e.target.value)}
              />
              <button
                className="m3-btn m3-btn-filled"
                disabled={!ttsUrl.trim()}
                onClick={() => startDownload(ttsUrl.split("/").pop(), () => downloadTtsModel(ttsUrl), setTtsUrl)}
              >
                <Download size={15} /><span>Download</span>
              </button>
              <button className="m3-btn m3-btn-outlined" onClick={() => ttsInput.current?.click()} disabled={busy === "import"}>
                <Upload size={15} /><span>Import .gguf</span>
              </button>
              <input ref={ttsInput} type="file" accept=".gguf" style={{ display: "none" }} onChange={() => runImport(ttsInput, (file, onProgress) => importTtsModel(file, onProgress))} />
            </div>
            {!visibleTts.length && <div style={muted}>No TTS models in app/tts-models yet.</div>}
            {visibleTts.map((m) => (
              <ModelRow
                key={m.filename}
                title={m.name || m.filename}
                subtitle={`${m.family || m.detectedFamily || ""}${m.size ? ` · ${m.size}` : ""}`}
                badge={m.features?.voiceCloning ? <Seal tone="good">voice cloning</Seal> : null}
              >
                <button
                  className="m3-btn m3-btn-filled"
                  style={{ padding: "4px 10px", fontSize: ".76rem" }}
                  disabled={Boolean(ttsLoad?.active) || ttsLoadedName === m.filename}
                  onClick={async () => {
                    updateTts("model", m.filename);
                    try {
                      report(`Loading ${m.filename}.`);
                      await startTts(m.filename, { family: m.family || m.detectedFamily, device: ttsDevice });
                      report(`Loaded ${m.filename}.`);
                      loadTts();
                    } catch (e) { fail(e); }
                  }}
                >
                  <Play size={13} /><span>{ttsLoadedName === m.filename ? "Loaded" : "Load"}</span>
                </button>
                <button className="m3-btn m3-btn-outlined" style={{ padding: 6 }} onClick={() => deleteRow(m.filename, deleteTtsModel, m.filename, loadTts)}>
                  <Trash2 size={15} />
                </button>
                {ttsLoaded && ttsLoadedName === m.filename && (
                  <button
                    className="m3-btn m3-btn-error"
                    style={{ padding: "4px 10px", fontSize: ".74rem" }}
                    onClick={async () => {
                      try {
                        await stopTts();
                        setLive((cur) => ({ ...cur, tts: null }));
                        report("TTS model unloaded.");
                        loadTts();
                      } catch (e) { fail(e); }
                    }}
                  >
                    <Square size={13} /><span>Unload</span>
                  </button>
                )}
              </ModelRow>
            ))}
          </div>

          <TtsLibrary
            busy={Boolean(download)}
            download={startDownload}
          />
        </>
      )}

      {/* ── TEXT CHAT ─────────────────────────────────────── */}
      {tab === "text" && (
        <>
          <div className="m3-card">
            <div className="m3-card-title"><MessagesSquare size={18} /> Text Chat settings</div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
              {llm?.ready ? <Seal tone="good">running</Seal> : <Seal tone={llm?.running ? "warn" : "neutral"}>{llm?.running ? "starting" : "idle"}</Seal>}
              <span style={muted}>
                {llm?.settings?.model ? `Loaded: ${llm.settings.model}` : "No chat model is loaded."}
                {llm?.backendMode ? ` · ${llm.backendMode}` : ""}
                {llm?.port ? ` · port ${llm.port}` : ""}
              </span>
            </div>
            {llm?.error && (
              <div style={{ fontSize: ".82rem", padding: "8px 12px", borderRadius: 10, background: "rgba(239,68,68,.12)", border: "1px solid rgba(239,68,68,.4)", color: "#b91c1c", marginBottom: 12 }}>
                {llm.error}
              </div>
            )}
            {!llm?.backendInstalled && (
              <div style={{ fontSize: ".82rem", padding: "8px 12px", borderRadius: 10, background: "rgba(251,191,36,.12)", border: "1px solid rgba(251,191,36,.4)", marginBottom: 12 }}>
                No llama.cpp backend is installed for this machine. Run the setup script.
              </div>
            )}
            <div style={grid}>
              <div style={rowStyle}>
                <label style={{ fontSize: ".78rem", fontWeight: 600, opacity: 0.85 }}>Chat model</label>
                <select className="m3-input" value={chatModel} onChange={(e) => setChatModel(e.target.value)}>
                  <option value="">— select a text model —</option>
                  {chatModels.map((m) => (
                    <option key={m.filename} value={m.filename}>{m.filename}</option>
                  ))}
                </select>
              </div>
              <div style={rowStyle}>
                <label style={{ fontSize: ".78rem", fontWeight: 600, opacity: 0.85 }}>Vision projector (mmproj)</label>
                <select className="m3-input" value={mmproj} onChange={(e) => setMmproj(e.target.value)}>
                  <option value="">— none (text only) —</option>
                  {projectorModels.map((m) => (
                    <option key={m.filename} value={m.filename}>{m.filename}</option>
                  ))}
                </select>
                <span style={muted}>
                  {projectorModels.length ? "Optional. Use a matching mmproj file to give the model vision." : "No mmproj file in app/llm-models."}
                </span>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                className="m3-btn m3-btn-filled"
                disabled={!chatModel || llmLoadingNow}
                onClick={async () => {
                  setError("");
                  try { await startLlm(chatModel, { mmproj: mmproj || undefined }); report(`Starting ${chatModel}.`); loadLlm(); } catch (e) { fail(e); }
                }}
              >
                {llmLoadingNow ? <Loader2 size={15} className="progress-spinner" /> : <Play size={15} />}
                <span>{llmLoadingNow ? "Loading…" : "Load chat model"}</span>
              </button>
              <button
                className="m3-btn m3-btn-outlined"
                onClick={async () => {
                  setError("");
                  try { await stopLlm(); report("Chat backend stopped."); loadLlm(); } catch (e) { fail(e); }
                }}
              >
                <Square size={15} /><span>Stop chat backend</span>
              </button>
            </div>
          </div>

          <div className="m3-card">
            <div className="m3-card-title"><HardDrive size={18} /> Installed text files</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              <input
                className="m3-input"
                style={{ flex: "1 1 260px" }}
                placeholder="https://huggingface.co/…/resolve/main/model.gguf"
                value={llmUrl}
                onChange={(e) => setLlmUrl(e.target.value)}
              />
              <button
                className="m3-btn m3-btn-filled"
                disabled={!llmUrl.trim()}
                onClick={() => startDownload(llmUrl.split("/").pop(), () => downloadLlmModel(llmUrl), setLlmUrl)}
              >
                <Download size={15} /><span>Download</span>
              </button>
              <button className="m3-btn m3-btn-outlined" onClick={() => llmInput.current?.click()} disabled={busy === "import"}>
                <Upload size={15} /><span>Import .gguf</span>
              </button>
              <input ref={llmInput} type="file" accept=".gguf" style={{ display: "none" }} onChange={() => runImport(llmInput, (file, onProgress) => importLlmModel(file, onProgress))} />
            </div>
            {!llmModels.length && <div style={muted}>No text models in app/llm-models yet.</div>}
            {llmModels.map((m) => (
              <ModelRow
                key={m.filename}
                title={m.filename}
                subtitle={m.size || ""}
                badge={m.isProjector ? <Seal>mmproj</Seal> : llm?.settings?.model === m.filename ? <Seal tone="good">loaded</Seal> : null}
              >
                <button className="m3-btn m3-btn-outlined" style={{ padding: 6 }} onClick={() => deleteRow(m.filename, deleteLlmModel, m.filename, loadLlm)}>
                  <Trash2 size={15} />
                </button>
                {(live.llm?.ready || live.llm?.running || llm?.ready || llm?.running) && llmLoadedName === m.filename && (
                  <button
                    className="m3-btn m3-btn-error"
                    style={{ padding: "4px 10px", fontSize: ".74rem" }}
                    onClick={async () => {
                      setError("");
                      try {
                        await stopLlm();
                        setLive((cur) => ({ ...cur, llm: null }));
                        report("Chat model unloaded.");
                        loadLlm();
                      } catch (e) { fail(e); }
                    }}
                  >
                    <Square size={13} /><span>Unload</span>
                  </button>
                )}
              </ModelRow>
            ))}
          </div>

          <div className="m3-card">
            <div className="m3-card-title"><Globe size={18} /> Hugging Face library — GGUF chat models</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
              <div className="model-search-box" style={{ flex: "1 1 260px", marginBottom: 0 }}>
                <Search size={15} />
                <input
                  value={hfQuery}
                  placeholder="Search text models on Hugging Face…"
                  onChange={(e) => setHfQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") searchHf(); }}
                />
              </div>
              <button className="m3-btn m3-btn-filled" onClick={() => searchHf()} disabled={hfLoading}>
                {hfLoading ? <Loader2 size={15} className="progress-spinner" /> : <Search size={15} />}
                <span>{hfLoading ? "Searching…" : "Search"}</span>
              </button>
            </div>
            <div className="model-filter-row" style={{ marginBottom: 12 }}>
              {[
                { id: "vision", label: "Vision" },
                { id: "uncensored", label: "Uncensored" },
              ].map((f) => (
                <button
                  key={f.id}
                  className={`model-filter-chip${hfFilters.includes(f.id) ? " selected" : ""}`}
                  onClick={() => toggleHfFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
              {hfFilters.length > 0 && (
                <button className="model-filter-clear" onClick={() => setHfFilters([])}>Clear</button>
              )}
            </div>
            {hfWarning && <div className="model-search-warning" style={{ marginBottom: 10 }}>{hfWarning}</div>}
            {!hfResults.length && !hfWarning && (
              <div className="model-search-empty" style={{ fontSize: ".8rem" }}>
                Search for a GGUF chat model. The server picks a file that fits this computer.
              </div>
            )}
            {hfResults.map((m) => (
              <ModelRow
                key={m.id + m.filename}
                title={m.name || m.id}
                subtitle={`${m.repositoryFilename || ""}${m.size ? ` · ${m.size}` : ""}${m.fitLabel ? ` · ${m.fitLabel}` : ""}`}
                badge={m.recommendedFit ? <Seal tone="good">fits</Seal> : null}
              >
                <button
                  className="m3-btn m3-btn-outlined"
                  style={{ padding: "4px 10px", fontSize: ".74rem" }}
                  disabled={Boolean(download)}
                  onClick={() => startDownload(
                    m.filename || (m.url || "").split("/").pop(),
                    async () => {
                      await downloadLlmModel(m.url);
                      if (m.projectorUrl) await downloadLlmModel(m.projectorUrl);
                    },
                  )}
                >
                  <Download size={13} /><span>Download</span>
                </button>
              </ModelRow>
            ))}
            {hfHasMore && (
              <button
                className="m3-btn m3-btn-outlined"
                style={{ marginTop: 10 }}
                onClick={() => searchHf(hfPage + 1)}
                disabled={hfLoading}
              >
                {hfLoading ? <Loader2 size={15} className="progress-spinner" /> : <ChevronDown size={15} />}
                <span>Load more</span>
              </button>
            )}
          </div>
        </>
      )}

      {/* ── ALL FILES ─────────────────────────────────────── */}
      {tab === "installed" && (
        <>
          {installedGroups.map((group) => (
            <div className="m3-card" key={group.folder}>
              <div className="m3-card-title"><Database size={18} /> {group.folder}</div>
              {!group.items.length && <div style={muted}>No files.</div>}
              {group.items.map((m) => {
                const deleteFn = { image: deleteModel, video: deleteVideoModel, speech: deleteSpeechModel, tts: deleteTtsModel, text: deleteLlmModel }[group.kind];
                const reloadFn = { image: loadModels, video: loadVideo, speech: loadSpeech, tts: loadTts, text: loadLlm }[group.kind];
                return (
                  <ModelRow
                    key={group.folder + m.filename}
                    title={m.filename}
                    subtitle={group.kind}
                    badge={activeModel === m.filename && group.kind === "image" ? <Seal tone="good">loaded</Seal> : null}
                  >
                    <span style={{ ...muted, display: "flex", alignItems: "center", gap: 4 }}>
                      <HardDrive size={12} /> {m.size || m.sizeBytes || ""}
                    </span>
                    {deleteFn && (
                      <button
                        className="m3-btn m3-btn-outlined"
                        style={{ padding: 6 }}
                        title={`Delete ${m.filename}`}
                        onClick={() => deleteRow(m.filename, deleteFn, m.filename, reloadFn)}
                      >
                        <Trash2 size={15} />
                      </button>
                    )}
                  </ModelRow>
                );
              })}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export default ModelManager;
