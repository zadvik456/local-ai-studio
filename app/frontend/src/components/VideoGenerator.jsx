import React, { useState, useEffect, useRef, useCallback } from "react";
import { Film, Play, Square, Download, Trash2, RefreshCw, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, AlertCircle, CheckCircle, Loader, Layers, Settings, Image, Upload, Monitor, Gauge, SlidersHorizontal, Sliders, Search, Globe, ExternalLink, Clipboard, X, Save, Maximize2 } from "lucide-react";
import {
  getVideoStatus, listVideoModels, listVideoOutputs,
  startVideoGeneration, getVideoProgress, cancelVideoGeneration, deleteVideoOutput,
  downloadVideoModel, getDownloadProgress, scrapeVideos,
  getVideoSources, videoProxyUrl, saveScrapedVideo
} from "../services/api";
import WebScraperViewer from "./WebScraperViewer";

/* ─── WAN companion download URLs ────────────────────────── */
const WAN_VAE_URL = "https://huggingface.co/Wan-AI/Wan2.1-T2V-1.3B/resolve/main/wan_2.1_vae.safetensors";
const WAN_T5_URL  = "https://huggingface.co/spaces/fffiloni/Wan2.1/resolve/main/umt5-xxl-encoder-Q8_0.gguf";
const WAN_CLIP_URL = "https://huggingface.co/openai/clip-vit-large-patch14/resolve/main/pytorch_model.bin";

/* ─── helpers ─────────────────────────────────────────────── */
function fmtBytes(b) {
  const v = Number(b) || 0;
  if (!v) return "0 B";
  const u = ["B","KB","MB","GB","TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(v) / Math.log(1024)));
  return `${(v / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}
function fmtDate(v) {
  const d = new Date(v);
  if (isNaN(d)) return "";
  return `${d.toLocaleDateString()} ${d.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"})}`;
}
function fmtDuration(sec) {
  const s = Number(sec) || 0;
  if (!s) return "";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = Math.floor(s % 60);
  return h ? `${h}h${String(m).padStart(2, "0")}m` : `${m}:${String(r).padStart(2, "0")}`;
}

/* ─── scraper thumbnail — retries through the hotlink-bypassing server proxy,
   then falls back to the film icon instead of leaving a black box. ───────── */
function CardThumb({ url, referer, alt }) {
  const [attempt, setAttempt] = useState(0); // 0=direct, 1=proxied, 2=dead
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { setAttempt(0); setLoaded(false); }, [url]);
  const src = attempt === 0 ? url : attempt === 1 ? videoProxyUrl(url, referer || "") : null;
  if (!url || src == null) {
    return (
      <div style={{ position:"absolute", inset:0, display:"flex", alignItems:"center", justifyContent:"center", color:"rgba(255,255,255,0.35)" }}>
        <Film size={28} />
      </div>
    );
  }
  return (
    <>
      {!loaded && (
        <div style={{ position:"absolute", inset:0, display:"flex", alignItems:"center", justifyContent:"center", color:"rgba(255,255,255,0.2)" }}>
          <Film size={22} />
        </div>
      )}
      <img
        src={src}
        alt={alt || ""}
        loading="lazy"
        onLoad={() => setLoaded(true)}
        onError={() => setAttempt((a) => a + 1)}
        style={{ position:"absolute", inset:0, width:"100%", height:"100%", objectFit:"cover", opacity: loaded ? 1 : 0, transition:"opacity 0.2s" }}
      />
    </>
  );
}

const PRESET_RESOLUTIONS = [
  { label: "480p (832×480)", w: 832,  h: 480  },
  { label: "540p (960×540)", w: 960,  h: 540  },
  { label: "720p (1280×720)", w: 1280, h: 720  },
  { label: "Square (512×512)", w: 512,  h: 512  },
  { label: "Portrait (480×832)", w: 480,  h: 832  },
];

const SAMPLERS = ["euler","euler_a","dpm++2m","dpm++2mv2","lcm","heun"];

/* ─── VideoGenerator component ─────────────────────────────── */
export default function VideoGenerator({ showAlert, showConfirm, onNavigate, videoSettings, setVideoSettings }) {
  /* Backend state */
  const [status, setStatus]       = useState(null);      // { ready, sdBinary, models, ... }
  const [models, setModels]       = useState([]);
  const [outputs, setOutputs]     = useState([]);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [rightTab, setRightTab]   = useState("preview"); // "preview" | "settings" | "video-scraper"

  /* Video scraper state */
  const [videoQuery, setVideoQuery] = useState("");
  const [videoType, setVideoType] = useState("");
  const UNFILTERED_ADULT = true; // uncensored by default
  const [videoCount, setVideoCount] = useState(12);
  const [videoResults, setVideoResults] = useState([]);
  const [videoLoading, setVideoLoading] = useState(false);
  const [videoError, setVideoError] = useState(null);
  const [videoCategory, setVideoCategory] = useState(""); // "" | "uncensored" | "normal"
  const [videoSourceStats, setVideoSourceStats] = useState(null); // { total, uncensored, normal, sources }
  const [viewerIndex, setViewerIndex] = useState(null);
  const [savingVideo, setSavingVideo] = useState(false);
  const [videoFilter, setVideoFilter] = useState(""); // results filter chip: "" | "uncensored" | "normal"
  const [gridPage, setGridPage] = useState(0);
  const GRID_PAGE_SIZE = 30;
  const [isMobile, setIsMobile] = useState(false);    // viewport < 820px → stacked layout for phones
  const videoScrapeRequestIdRef = useRef(0);

  /* Generation state */
  const [isGenerating, setIsGenerating]     = useState(false);
  const [progress, setProgress]             = useState(0);        // 0-100
  const [progressMsg, setProgressMsg]       = useState("");
  const [elapsedSec, setElapsedSec]         = useState(0);
  const pollRef  = useRef(null);
  const timerRef = useRef(null);
  const jobRef   = useRef(null);

  /* Form state */
  const [prompt,         setPrompt]         = useState("");
  const [negativePrompt, setNegativePrompt] = useState("");
  const [selectedModel,  setSelectedModel]  = useState(videoSettings?.model || "");
  const [vaeFile,        setVaeFile]        = useState(videoSettings?.vae || "");
  const [clipFile,       setClipFile]       = useState(videoSettings?.clip || "");
  const [t5File,         setT5File]         = useState(videoSettings?.t5 || "");
  const [conditionerFile, setConditionerFile] = useState(videoSettings?.conditioner || "");
  const [audioFile,      setAudioFile]      = useState(videoSettings?.audioVae || "");
  const [interpolatorFile, setInterpolatorFile] = useState(videoSettings?.interpolator || "");
  const [showAdvanced,   setShowAdvanced]   = useState(false);

  /* Derive settings from videoSettings */
  const vs = videoSettings || {};
  const width = vs.width ?? 832;
  const height = vs.height ?? 480;
  const frameCount = vs.frameCount ?? 33;
  const fps = vs.fps ?? 16;
  const steps = vs.steps ?? 20;
  const cfgScale = vs.cfgScale ?? 6;
  const seed = vs.seed ?? -1;
  const sampler = vs.sampler ?? "euler";
  const mode = vs.mode || "text-to-video";
  const inputImage = vs.inputImage || null;
  const hardware = vs.hardware || "auto";
  const performanceProfile = vs.performanceProfile || "balanced";
  const vaeTiling = vs.vaeTiling !== false;
  const vaeOnCpu = vs.vaeOnCpu === true;
  const useFlashAttn = vs.useFlashAttn !== false;
  const updateVs = (key, value) => setVideoSettings?.((p) => ({ ...(p || {}), [key]: value }));

  /* Preview */
  const [previewUrl, setPreviewUrl] = useState(null);
  const [selected,   setSelected]   = useState(null);
  const previewVideoRef = useRef(null);

  const togglePreviewFullscreen = () => {
    const el = previewVideoRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      el.requestFullscreen?.().catch(() => {});
    }
  };

  /* ─── Load status & models ─────────────────────────────── */
  const refresh = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const [st, vids] = await Promise.all([
        getVideoStatus(),
        listVideoOutputs().catch(() => ({ outputs: [] })),
      ]);
      setStatus(st);
      setOutputs(vids.outputs || []);
      const mods = st.models || [];
      setModels(mods);
      // Always auto-select a main model if none selected
      if (!selectedModel) {
        const main = mods.find(m => m.type === "main") || mods[0];
        if (main) setSelectedModel(main.filename);
      }
      // Always auto-select companion components if not already set
      const vae  = mods.find(m => m.type === "vae");
      if (vae && !vaeFile)  setVaeFile(vae.filename);
      const clip = mods.find(m => m.type === "clip");
      if (clip && !clipFile) setClipFile(clip.filename);
      const t5   = mods.find(m => m.type === "t5");
      if (t5 && !t5File)   setT5File(t5.filename);
      const cond = mods.find(m => m.type === "conditioner");
      if (cond && !conditionerFile) setConditionerFile(cond.filename);
      const audio = mods.find(m => m.type === "audio");
      if (audio && !audioFile) setAudioFile(audio.filename);
      const interp = mods.find(m => m.type === "interpolator");
      if (interp && !interpolatorFile) setInterpolatorFile(interp.filename);
    } catch (err) {
      console.error("VideoGenerator refresh:", err);
    } finally {
      setLoadingStatus(false);
    }
  }, [selectedModel, vaeFile, clipFile, t5File, conditionerFile, audioFile, interpolatorFile]);

  useEffect(() => { refresh(); }, []);

  /* Keep the Model Manager multi-model choices in sync with the generator. */
  useEffect(() => {
    setVideoSettings?.((prev) => ({
      ...(prev || {}),
      model: selectedModel || "",
      vae: vaeFile || "",
      clip: clipFile || "",
      t5: t5File || "",
      conditioner: conditionerFile || "",
      audioVae: audioFile || "",
      interpolator: interpolatorFile || "",
    }));
  }, [selectedModel, vaeFile, clipFile, t5File, conditionerFile, audioFile, interpolatorFile, setVideoSettings]);

  /* Model Manager can change the pipeline while this panel is hidden. */
  useEffect(() => {
    const v = videoSettings || {};
    if (v.model && v.model !== selectedModel) setSelectedModel(v.model);
    if (v.vae && v.vae !== vaeFile) setVaeFile(v.vae);
    if (v.clip && v.clip !== clipFile) setClipFile(v.clip);
    if (v.t5 && v.t5 !== t5File) setT5File(v.t5);
    if (v.conditioner && v.conditioner !== conditionerFile) setConditionerFile(v.conditioner);
    if (v.audioVae && v.audioVae !== audioFile) setAudioFile(v.audioVae);
    if (v.interpolator && v.interpolator !== interpolatorFile) setInterpolatorFile(v.interpolator);
  }, [videoSettings, selectedModel, vaeFile, clipFile, t5File, conditionerFile, audioFile, interpolatorFile]);

  /* Phone/tablet layout: stack the left controls above the right pane instead
     of squeezing both into a 360-800px viewport (prevents off-screen overflow). */
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 820px)");
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  /* Companion download state */
  const [downloadingCompanion, setDownloadingCompanion] = useState(null); // "vae" | "t5" | "clip" | null

  const startCompanionDownload = useCallback(async (type, url, filename) => {
    setDownloadingCompanion(type);
    try {
      await downloadVideoModel(url, filename);
      // Poll until download completes, then refresh
      const checkDone = setInterval(async () => {
        try {
          const p = await getDownloadProgress();
          if (!p.active) {
            clearInterval(checkDone);
            setDownloadingCompanion(null);
            refresh();
          }
        } catch (_) { clearInterval(checkDone); setDownloadingCompanion(null); }
      }, 2000);
    } catch (err) {
      setDownloadingCompanion(null);
      await showAlert?.({ title: "Download Failed", message: err.message || String(err), danger: true });
    }
  }, [refresh, showAlert]);

  /* ─── Generate ──────────────────────────────────────────── */
  const generate = useCallback(async () => {
    if (!selectedModel) {
      await showAlert?.({ title: "No Model", message: "Select a main model first. Download one from Model Manager → Video Models." });
      return;
    }
    if (!prompt.trim()) {
      await showAlert?.({ title: "No Prompt", message: "Enter a prompt describing the video." });
      return;
    }

    // WAN models require separate VAE and T5 text encoder
    const isWan = /wan/i.test(selectedModel);
    if (isWan) {
      const vaeAvailable = vaeModels.length > 0;
      const t5Available  = t5Models.length > 0;
      if (!vaeFile && !vaeAvailable) {
        await showAlert?.({
          title: "Missing VAE Component",
          message: "WAN models require a separate VAE file (wan_2.1_vae.safetensors). Download it from Model Manager → Video Models, or use a single-file video model.",
          danger: true,
        });
        return;
      }
      if (!t5File && !t5Available) {
        await showAlert?.({
          title: "Missing T5 Text Encoder",
          message: "WAN models require a separate T5XXL text encoder (umt5-xxl-encoder-Q8_0.gguf). Download it from Model Manager → Video Models, or use a single-file video model.",
          danger: true,
        });
        return;
      }
      if (!vaeFile) {
        await showAlert?.({ title: "Select VAE", message: "A VAE file was found but not selected. Please select it in the Split-Model Pipeline section.", danger: true });
        return;
      }
      if (!t5File) {
        await showAlert?.({ title: "Select T5 Encoder", message: "A T5 encoder was found but not selected. Please select it in the Split-Model Pipeline section.", danger: true });
        return;
      }
    }

    setIsGenerating(true);
    setProgress(0);
    setProgressMsg("Starting video generation…");
    setElapsedSec(0);
    setPreviewUrl(null);

    // Elapsed timer
    const t0 = Date.now();
    timerRef.current = setInterval(() => {
      setElapsedSec(Math.round((Date.now() - t0) / 1000));
    }, 1000);

    try {
      const res = await startVideoGeneration({
        prompt: prompt.trim(),
        negative_prompt: negativePrompt.trim(),
        model: selectedModel,
        vae: vaeFile || null,
        clip: clipFile || null,
        t5xxl: t5File || null,
        conditioner: conditionerFile || null,
        audio: audioFile || null,
        interpolator: interpolatorFile || null,
        width: Number(width),
        height: Number(height),
        frame_count: Number(frameCount),
        fps: Number(fps),
        steps: Number(steps),
        cfg_scale: Number(cfgScale),
        seed: Number(seed),
        sampler,
        mode,
        input_image: inputImage?.file || inputImage,
      });

      jobRef.current = res.jobId;

      // Poll for progress
      pollRef.current = setInterval(async () => {
        try {
          const p = await getVideoProgress(jobRef.current);
          setProgress(p.progress ?? 0);
          setProgressMsg(p.message ?? "Generating…");
          if (p.status === "done") {
            clearInterval(pollRef.current);
            clearInterval(timerRef.current);
            setIsGenerating(false);
            setProgress(100);
            setProgressMsg("Complete!");
            refresh();
            if (p.outputUrl) {
              setPreviewUrl(p.outputUrl);
              setSelected(p.filename);
            }
          } else if (p.status === "error") {
            clearInterval(pollRef.current);
            clearInterval(timerRef.current);
            setIsGenerating(false);
            await showAlert?.({ title: "Generation Failed", message: p.error || "An error occurred.", danger: true });
          }
        } catch (err) {
          clearInterval(pollRef.current);
          clearInterval(timerRef.current);
          setIsGenerating(false);
          await showAlert?.({ title: "Poll Error", message: err.message, danger: true });
        }
      }, 1500);
    } catch (err) {
      clearInterval(timerRef.current);
      setIsGenerating(false);
      await showAlert?.({ title: "Failed to Start", message: err.message, danger: true });
    }
  }, [selectedModel, prompt, negativePrompt, vaeFile, clipFile, t5File,
      conditionerFile, audioFile, interpolatorFile,
      width, height, frameCount, fps, steps, cfgScale, seed, sampler,
      showAlert, refresh]);

  const stopGeneration = useCallback(async () => {
    try {
      await cancelVideoGeneration();
    } catch (err) {
      console.warn("Cancel video job:", err.message || err);
    }
    clearInterval(pollRef.current);
    clearInterval(timerRef.current);
    pollRef.current = null;
    setIsGenerating(false);
    setProgress(0);
    setProgressMsg("Canceled.");
    setTimeout(() => refresh(), 900);
  }, [refresh]);

  const handleDelete = useCallback(async (item) => {
    const ok = await showConfirm?.({
      title: "Delete Video",
      message: `Delete "${item.displayName || item.filename}"?`,
      danger: true, confirmLabel: "Delete"
    });
    if (!ok) return;
    try {
      await deleteVideoOutput(item.filename);
      setOutputs(prev => prev.filter(o => o.filename !== item.filename));
      if (selected === item.filename) { setSelected(null); setPreviewUrl(null); }
    } catch (err) {
      await showAlert?.({ title: "Delete Failed", message: err.message, danger: true });
    }
  }, [selected, showAlert, showConfirm]);

  /* ─── Video Scraper ───────────────────────────────────── */
  const handleVideoScrape = useCallback(async () => {
    if (!videoQuery.trim() || videoLoading) return;
    const requestId = ++videoScrapeRequestIdRef.current;
    setVideoLoading(true);
    setVideoError(null);
    setVideoResults([]);
    setViewerIndex(null);
    setGridPage(0);
    try {
      if (!videoSourceStats) {
        const stats = await getVideoSources().catch(() => null);
        if (stats) setVideoSourceStats(stats);
      }
      const result = await scrapeVideos(videoQuery.trim(), videoCount, videoType.trim(), UNFILTERED_ADULT, videoCategory);
      if (requestId !== videoScrapeRequestIdRef.current) return; // stale response, discard
      if (result && result.videos.length > 0) {
        setVideoResults(result.videos);
      } else if (result && result.note) {
        setVideoError(result.note);
      } else {
        setVideoError("No videos found. Try a different query.");
      }
    } catch (err) {
      if (requestId !== videoScrapeRequestIdRef.current) return;
      setVideoError("Video scrape failed: " + (err.message || err));
    } finally {
      if (requestId === videoScrapeRequestIdRef.current) setVideoLoading(false);
    }
  }, [videoQuery, videoCount, videoType, videoCategory, videoSourceStats, videoLoading]);

  const handleSaveScrapedVideo = useCallback(async (item) => {
    setSavingVideo(true);
    try {
      const saved = await saveScrapedVideo({
        url: item.videoUrl,
        referer: item.referer || "",
        title: item.title || item.provider || "",
      });
      await showAlert?.({
        title: "Saved to Video Outputs",
        message: `"${saved.displayName || saved.filename}" is now in your video history.`,
        confirmLabel: "OK",
      });
      refresh();
    } catch (err) {
      await showAlert?.({ title: "Save Failed", message: err.message || String(err), danger: true });
    } finally {
      setSavingVideo(false);
    }
  }, [showAlert, refresh]);

  const visibleResults = videoFilter
    ? videoResults.filter((v) => v.category === videoFilter)
    : videoResults;

  /* classify all models for the dropdowns */
  const mainModels = models.filter(m => m.type === "main");
  const vaeModels  = models.filter(m => m.type === "vae");
  const clipModels = models.filter(m => m.type === "clip");
  const t5Models   = models.filter(m => m.type === "t5");
  const conditionerModels = models.filter(m => m.type === "conditioner");
  const audioModels = models.filter(m => m.type === "audio");
  const interpolatorModels = models.filter(m => m.type === "interpolator");

  const ready = status?.sdBinary && mainModels.length > 0;

  /* ─── Render ────────────────────────────────────────────── */
  return (
    <div className="video-gen-root" style={{ display:"flex", height:"100%", overflow:"hidden", gap:0, flexDirection: isMobile ? "column" : "row" }}>

      {/* ── LEFT PANEL — controls ───────────────────────────── */}
      <div style={{
        width: isMobile ? "100%" : 320, minWidth: isMobile ? 0 : 280, flexShrink: 0,
        borderRight: isMobile ? "none" : "1px solid var(--border-color)",
        borderBottom: isMobile ? "1px solid var(--border-color)" : "none",
        display:"flex", flexDirection:"column",
        overflowY:"auto", overflowX:"hidden", background:"var(--md-sys-color-surface)",
        maxHeight: isMobile ? "50vh" : "auto",
      }}>
        {/* Header */}
        <div style={{
          padding:"18px 20px 14px",
          borderBottom:"1px solid var(--border-color)",
          display:"flex", alignItems:"center", gap:10
        }}>
          <Film size={20} style={{ color:"var(--md-sys-color-primary)" }}/>
          <h2 style={{ margin:0, fontSize:"1rem", fontWeight:700 }}>Video Generator</h2>
        </div>

        {/* Status banner */}
        {loadingStatus ? (
          <div style={{ padding:16, display:"flex", alignItems:"center", gap:8, color:"var(--md-sys-color-outline)" }}>
            <Loader size={14} className="spin"/><span style={{fontSize:".82rem"}}>Checking engine…</span>
          </div>
        ) : !status?.sdBinary ? (
          <div style={{
            margin:14, padding:"10px 13px", borderRadius:10,
            background:"rgba(239,68,68,.1)", border:"1px solid rgba(239,68,68,.25)",
            display:"flex", gap:8, alignItems:"flex-start", fontSize:".8rem",
            color:"var(--md-sys-color-error)"
          }}>
            <AlertCircle size={14} style={{marginTop:2, flexShrink:0}}/>
            <span>Video engine binary not found. Run the setup script to install stable-diffusion.cpp (sd-vulkan or sd-cpu) for this machine, then press Refresh.</span>
          </div>
        ) : mainModels.length === 0 ? (
          <div style={{
            margin:14, padding:"10px 13px", borderRadius:10,
            background:"rgba(251,191,36,.1)", border:"1px solid rgba(251,191,36,.3)",
            display:"flex", flexDirection:"column", gap:8, fontSize:".8rem",
            color:"var(--md-sys-color-on-surface)"
          }}>
            <div style={{display:"flex", gap:8, alignItems:"flex-start"}}>
              <AlertCircle size={14} style={{marginTop:2, flexShrink:0}}/>
              <span>No video models found. Download Wan 2.1 or LTX Video to get started.</span>
            </div>
            <button className="m3-btn m3-btn-outlined" style={{alignSelf:"flex-start", fontSize:".76rem", padding:"5px 10px"}} onClick={() => onNavigate?.("models")}>
              <Download size={12}/>
              <span>Browse Video Models</span>
            </button>
          </div>
        ) : (
          <div style={{
            margin:"10px 14px 0", padding:"8px 11px", borderRadius:8,
            background:"rgba(34,197,94,.08)", border:"1px solid rgba(34,197,94,.2)",
            display:"flex", gap:7, alignItems:"center", fontSize:".78rem",
            color:"var(--md-sys-color-success)"
          }}>
            <CheckCircle size={12}/> Engine ready · {mainModels.length} video model{mainModels.length>1?"s":""} available
          </div>
        )}

        {/* ── Form ─────────────────────────────────────────── */}
        <div style={{ padding:"14px 16px", display:"flex", flexDirection:"column", gap:12 }}>

          {/* Prompt */}
          <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
            <label style={{ fontSize:".75rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>Prompt</label>
            <textarea
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              placeholder="Describe the video…"
              rows={3}
              style={{
                resize:"vertical", minHeight:70,
                padding:"9px 11px", borderRadius:8,
                border:"1px solid var(--border-color)",
                background:"var(--md-sys-color-surface-variant)",
                color:"var(--md-sys-color-on-surface)",
                fontSize:".85rem", lineHeight:1.55, fontFamily:"inherit"
              }}
            />
          </div>

          {/* Negative Prompt */}
          <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
            <label style={{ fontSize:".75rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>Negative Prompt</label>
            <textarea
              value={negativePrompt}
              onChange={e => setNegativePrompt(e.target.value)}
              placeholder="What to avoid…"
              rows={2}
              style={{
                resize:"vertical", minHeight:46,
                padding:"8px 11px", borderRadius:8,
                border:"1px solid var(--border-color)",
                background:"var(--md-sys-color-surface-variant)",
                color:"var(--md-sys-color-on-surface)",
                fontSize:".85rem", lineHeight:1.5, fontFamily:"inherit"
              }}
            />
          </div>

          {/* Main Model */}
          <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
            <label style={{ fontSize:".75rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>Main Model</label>
            <select
              value={selectedModel}
              onChange={e => setSelectedModel(e.target.value)}
              style={{ padding:"8px 10px", borderRadius:8, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface-variant)", color:"var(--md-sys-color-on-surface)", fontSize:".84rem" }}
            >
              <option value="">— Select model —</option>
              {mainModels.map(m => (
                <option key={m.filename} value={m.filename}>
                  {m.displayName || m.filename} ({fmtBytes(m.sizeBytes)})
                </option>
              ))}
            </select>
          </div>

          {/* WAN model warning — requires external VAE + T5 */}
          {/wan/i.test(selectedModel) && (() => {
            const missing = [];
            if (!vaeModels.length && !vaeFile) missing.push("VAE (wan_2.1_vae.safetensors)");
            if (!t5Models.length && !t5File) missing.push("T5 encoder (umt5-xxl-encoder-Q8_0.gguf)");
            if (!missing.length) return null;
            return (
              <div style={{
                padding:"9px 11px", borderRadius:8, fontSize:".76rem", lineHeight:1.5,
                background:"rgba(251,191,36,.12)", border:"1px solid rgba(251,191,36,.3)",
                color:"var(--md-sys-color-on-surface)"
              }}>
                <div style={{marginBottom:6}}>
                  <strong>WAN model detected.</strong> It requires separate component files.
                  {missing.length > 0 && (
                    <span> Missing: {missing.join(", ")}.</span>
                  )}
                </div>
                <div style={{display:"flex", gap:6, flexWrap:"wrap", marginTop:4}}>
                  {!vaeModels.length && !vaeFile && (
                    <button className="m3-btn m3-btn-outlined" style={{fontSize:".74rem", padding:"4px 9px"}} onClick={() => startCompanionDownload("vae", WAN_VAE_URL, "wan_2.1_vae.safetensors")} disabled={downloadingCompanion !== null}>
                      <Download size={11}/>
                      <span>{downloadingCompanion === "vae" ? "Downloading VAE…" : "Download VAE"}</span>
                    </button>
                  )}
                  {!t5Models.length && !t5File && (
                    <button className="m3-btn m3-btn-outlined" style={{fontSize:".74rem", padding:"4px 9px"}} onClick={() => startCompanionDownload("t5", WAN_T5_URL, "umt5-xxl-encoder-Q8_0.gguf")} disabled={downloadingCompanion !== null}>
                      <Download size={11}/>
                      <span>{downloadingCompanion === "t5" ? "Downloading T5…" : "Download T5"}</span>
                    </button>
                  )}
                  {!clipModels.length && !clipFile && (
                    <button className="m3-btn m3-btn-outlined" style={{fontSize:".74rem", padding:"4px 9px"}} onClick={() => startCompanionDownload("clip", WAN_CLIP_URL, "clip_vision.safetensors")} disabled={downloadingCompanion !== null}>
                      <Download size={11}/>
                      <span>{downloadingCompanion === "clip" ? "Downloading CLIP…" : "Download CLIP"}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })()}

          {/* ── Split-Model Pipeline: VAE / Text Encoder / T5 ──────
              High priority — always visible, not buried in Advanced.
              Leave all three empty to run a single self-contained
              checkpoint (e.g. CyberRealistic). Set any of them to run
              a split pipeline (e.g. ernie-image-turbo + flux2-vae +
              ministral text encoder). ─────────────────────────────── */}
          <div style={{
            border:"1px solid var(--border-color)", borderRadius:10,
            padding:"11px 12px", display:"flex", flexDirection:"column", gap:10,
            background:"var(--md-sys-color-surface-variant)"
          }}>
            <div style={{ display:"flex", alignItems:"center", gap:6 }}>
              <Layers size={13} style={{ color:"var(--md-sys-color-primary)" }}/>
              <span style={{ fontSize:".76rem", fontWeight:700, color:"var(--md-sys-color-on-surface)" }}>
                Split-Model Pipeline
              </span>
              <span style={{ fontSize:".66rem", color:"var(--md-sys-color-outline)" }}>
                (optional — leave blank for a single-file checkpoint)
              </span>
            </div>

            <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
              <label style={{ display:"flex", alignItems:"center", gap:6, fontSize:".74rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>
                VAE
                {vaeModels.length === 0 && (
                  <button className="m3-btn m3-btn-text" style={{fontSize:".68rem", padding:"1px 6px", minHeight:0, color:"var(--md-sys-color-primary)"}} onClick={() => startCompanionDownload("vae", WAN_VAE_URL, "wan_2.1_vae.safetensors")} disabled={downloadingCompanion !== null}>
                    <Download size={10}/> {downloadingCompanion === "vae" ? "…" : "Download"}
                  </button>
                )}
              </label>
              <select value={vaeFile} onChange={e => setVaeFile(e.target.value)}
                style={{ padding:"7px 9px", borderRadius:7, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface)", color:"var(--md-sys-color-on-surface)", fontSize:".82rem" }}>
                <option value="">— None (single checkpoint) —</option>
                {vaeModels.map(m => <option key={m.filename} value={m.filename}>{m.displayName||m.filename} ({fmtBytes(m.sizeBytes)})</option>)}
              </select>
            </div>

            <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
              <label style={{ display:"flex", alignItems:"center", gap:6, fontSize:".74rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>
                Text Encoder / CLIP
                {clipModels.length === 0 && (
                  <button className="m3-btn m3-btn-text" style={{fontSize:".68rem", padding:"1px 6px", minHeight:0, color:"var(--md-sys-color-primary)"}} onClick={() => startCompanionDownload("clip", WAN_CLIP_URL, "clip_vision.safetensors")} disabled={downloadingCompanion !== null}>
                    <Download size={10}/> {downloadingCompanion === "clip" ? "…" : "Download"}
                  </button>
                )}
              </label>
              <select value={clipFile} onChange={e => setClipFile(e.target.value)}
                style={{ padding:"7px 9px", borderRadius:7, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface)", color:"var(--md-sys-color-on-surface)", fontSize:".82rem" }}>
                <option value="">— None (single checkpoint) —</option>
                {clipModels.map(m => <option key={m.filename} value={m.filename}>{m.displayName||m.filename} ({fmtBytes(m.sizeBytes)})</option>)}
              </select>
            </div>

            <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
              <label style={{ display:"flex", alignItems:"center", gap:6, fontSize:".74rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>
                T5 Encoder
                {t5Models.length === 0 && (
                  <button className="m3-btn m3-btn-text" style={{fontSize:".68rem", padding:"1px 6px", minHeight:0, color:"var(--md-sys-color-primary)"}} onClick={() => startCompanionDownload("t5", WAN_T5_URL, "umt5-xxl-encoder-Q8_0.gguf")} disabled={downloadingCompanion !== null}>
                    <Download size={10}/> {downloadingCompanion === "t5" ? "…" : "Download"}
                  </button>
                )}
              </label>
              <select value={t5File} onChange={e => setT5File(e.target.value)}
                style={{ padding:"7px 9px", borderRadius:7, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface)", color:"var(--md-sys-color-on-surface)", fontSize:".82rem" }}>
                <option value="">— None (single checkpoint) —</option>
                {t5Models.map(m => <option key={m.filename} value={m.filename}>{m.displayName||m.filename} ({fmtBytes(m.sizeBytes)})</option>)}
              </select>
            </div>

            <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
              <label style={{ fontSize:".74rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>
                Condition Processing Network
                <span style={{ fontSize:".64rem", fontWeight:400, marginLeft:4, color:"var(--md-sys-color-outline)" }}>(LoRA / IP-Adapter / ControlNet)</span>
              </label>
              <select value={conditionerFile} onChange={e => setConditionerFile(e.target.value)}
                style={{ padding:"7px 9px", borderRadius:7, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface)", color:"var(--md-sys-color-on-surface)", fontSize:".82rem" }}>
                <option value="">— None (optional) —</option>
                {conditionerModels.map(m => <option key={m.filename} value={m.filename}>{m.displayName||m.filename} ({fmtBytes(m.sizeBytes)})</option>)}
              </select>
            </div>

            <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
              <label style={{ fontSize:".74rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>
                Audio Generator
                <span style={{ fontSize:".64rem", fontWeight:400, marginLeft:4, color:"var(--md-sys-color-outline)" }}>(optional — video soundtrack)</span>
              </label>
              <select value={audioFile} onChange={e => setAudioFile(e.target.value)}
                style={{ padding:"7px 9px", borderRadius:7, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface)", color:"var(--md-sys-color-on-surface)", fontSize:".82rem" }}>
                <option value="">— None (optional) —</option>
                {audioModels.map(m => <option key={m.filename} value={m.filename}>{m.displayName||m.filename} ({fmtBytes(m.sizeBytes)})</option>)}
              </select>
            </div>

            <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
              <label style={{ fontSize:".74rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>
                Frame Interpolator / Upscaler
                <span style={{ fontSize:".64rem", fontWeight:400, marginLeft:4, color:"var(--md-sys-color-outline)" }}>(optional — enhance output)</span>
              </label>
              <select value={interpolatorFile} onChange={e => setInterpolatorFile(e.target.value)}
                style={{ padding:"7px 9px", borderRadius:7, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface)", color:"var(--md-sys-color-on-surface)", fontSize:".82rem" }}>
                <option value="">— None (optional) —</option>
                {interpolatorModels.map(m => <option key={m.filename} value={m.filename}>{m.displayName||m.filename} ({fmtBytes(m.sizeBytes)})</option>)}
              </select>
            </div>

            {(vaeFile || clipFile || t5File || conditionerFile || audioFile || interpolatorFile) && (
              <div style={{
                fontSize:".7rem", color:"var(--md-sys-color-primary)",
                background:"rgba(99,102,241,.08)", borderRadius:6, padding:"5px 8px"
              }}>
                ✓ Split pipeline active — will run <code>--diffusion-model</code> + companion components
              </div>
            )}
          </div>

          {/* Resolution */}
          <div style={{ display:"flex", flexDirection:"column", gap:4 }}>
            <label style={{ fontSize:".75rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>Resolution</label>
            <div style={{ display:"flex", gap:6, alignItems:"center", marginBottom:5 }}>
              <input type="number" value={width} min={64} step={32}
                onChange={e => updateVs("width", Number(e.target.value))}
                style={{ width:80, padding:"6px 8px", borderRadius:7, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface-variant)", color:"var(--md-sys-color-on-surface)", fontSize:".84rem", textAlign:"center" }}
              />
              <span style={{ color:"var(--md-sys-color-outline)" }}>×</span>
              <input type="number" value={height} min={64} step={32}
                onChange={e => updateVs("height", Number(e.target.value))}
                style={{ width:80, padding:"6px 8px", borderRadius:7, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface-variant)", color:"var(--md-sys-color-on-surface)", fontSize:".84rem", textAlign:"center" }}
              />
            </div>
            <div style={{ display:"flex", flexWrap:"wrap", gap:5 }}>
              {PRESET_RESOLUTIONS.map(p => (
                <button key={p.label}
                  onClick={() => { updateVs("width", p.w); updateVs("height", p.h); }}
                  style={{
                    padding:"3px 9px", borderRadius:20, fontSize:".68rem",
                    border:"1px solid var(--border-color)",
                    background: width===p.w && height===p.h ? "var(--md-sys-color-primary)" : "var(--md-sys-color-surface-variant)",
                    color: width===p.w && height===p.h ? "var(--md-sys-color-on-primary)" : "var(--md-sys-color-on-surface-variant)",
                    cursor:"pointer", fontWeight: width===p.w && height===p.h ? 600 : 400
                  }}
                >{p.label}</button>
              ))}
            </div>
          </div>

          {/* Frames & FPS */}
          <div style={{ display:"flex", gap:10 }}>
            <div style={{ flex:1, display:"flex", flexDirection:"column", gap:4 }}>
              <label style={{ fontSize:".75rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>
                Frames <span style={{ fontWeight:400 }}>({frameCount})</span>
              </label>
              <input type="range" min={9} max={97} step={8} value={frameCount}
                onChange={e => updateVs("frameCount", Number(e.target.value))}
                style={{ width:"100%", accentColor:"var(--md-sys-color-primary)" }}
              />
            </div>
            <div style={{ flex:1, display:"flex", flexDirection:"column", gap:4 }}>
              <label style={{ fontSize:".75rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>
                FPS <span style={{ fontWeight:400 }}>({fps})</span>
              </label>
              <input type="range" min={8} max={30} step={2} value={fps}
                onChange={e => updateVs("fps", Number(e.target.value))}
                style={{ width:"100%", accentColor:"var(--md-sys-color-primary)" }}
              />
            </div>
          </div>

          {/* Steps & CFG */}
          <div style={{ display:"flex", gap:10 }}>
            <div style={{ flex:1, display:"flex", flexDirection:"column", gap:4 }}>
              <label style={{ fontSize:".75rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>
                Steps <span style={{ fontWeight:400 }}>({steps})</span>
              </label>
              <input type="range" min={10} max={50} value={steps}
                onChange={e => updateVs("steps", Number(e.target.value))}
                style={{ width:"100%", accentColor:"var(--md-sys-color-primary)" }}
              />
            </div>
            <div style={{ flex:1, display:"flex", flexDirection:"column", gap:4 }}>
              <label style={{ fontSize:".75rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>
                CFG <span style={{ fontWeight:400 }}>({cfgScale})</span>
              </label>
              <input type="range" min={1} max={15} step={0.5} value={cfgScale}
                onChange={e => updateVs("cfgScale", Number(e.target.value))}
                style={{ width:"100%", accentColor:"var(--md-sys-color-primary)" }}
              />
            </div>
          </div>

          {/* Advanced toggle */}
          <button
            onClick={() => setShowAdvanced(p => !p)}
            style={{
              display:"flex", alignItems:"center", gap:6,
              background:"none", border:"none", cursor:"pointer",
              color:"var(--md-sys-color-primary)", fontSize:".8rem", fontWeight:600, padding:0
            }}
          >
            {showAdvanced ? <ChevronUp size={14}/> : <ChevronDown size={14}/>}
            Sampler &amp; Seed
          </button>

          {showAdvanced && (
            <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
              {/* Sampler */}
              <div style={{ display:"flex", gap:10 }}>
                <div style={{ flex:1, display:"flex", flexDirection:"column", gap:4 }}>
                  <label style={{ fontSize:".74rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>Sampler</label>
                  <select value={sampler} onChange={e => updateVs("sampler", e.target.value)}
                    style={{ padding:"7px 9px", borderRadius:7, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface-variant)", color:"var(--md-sys-color-on-surface)", fontSize:".82rem" }}>
                    {SAMPLERS.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </div>
                <div style={{ flex:1, display:"flex", flexDirection:"column", gap:4 }}>
                  <label style={{ fontSize:".74rem", fontWeight:600, color:"var(--md-sys-color-on-surface-variant)" }}>Seed</label>
                  <div style={{ display:"flex", gap:5 }}>
                    <input type="number" value={seed}
                      onChange={e => updateVs("seed", Number(e.target.value))}
                      style={{ flex:1, padding:"6px 8px", borderRadius:7, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface-variant)", color:"var(--md-sys-color-on-surface)", fontSize:".82rem" }}
                    />
                    <button onClick={() => updateVs("seed", Math.floor(Math.random()*2147483647))}
                      title="Random seed"
                      style={{ padding:"6px 9px", borderRadius:7, border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface-variant)", color:"var(--md-sys-color-on-surface)", cursor:"pointer", fontSize:".82rem" }}>
                      🎲
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Generate / Stop */}
          {isGenerating ? (
            <button onClick={stopGeneration} style={{
              display:"flex", alignItems:"center", justifyContent:"center", gap:8,
              padding:"11px", borderRadius:10, border:"none", cursor:"pointer",
              background:"rgba(239,68,68,.15)", color:"var(--md-sys-color-error)",
              fontWeight:700, fontSize:".9rem"
            }}>
              <Square size={16}/>Stop Generation
            </button>
          ) : (
            <button onClick={generate} disabled={!ready} style={{
              display:"flex", alignItems:"center", justifyContent:"center", gap:8,
              padding:"11px", borderRadius:10, border:"none",
              cursor: ready ? "pointer" : "not-allowed",
              background: ready ? "var(--md-sys-color-primary)" : "var(--md-sys-color-surface-variant)",
              color: ready ? "var(--md-sys-color-on-primary)" : "var(--md-sys-color-outline)",
              fontWeight:700, fontSize:".9rem",
              boxShadow: ready ? "0 2px 12px rgba(99,102,241,.3)" : "none",
              transition:"all .2s"
            }}>
              <Play size={16}/>Generate Video
            </button>
          )}

          {/* Progress */}
          {isGenerating && (
            <div style={{ display:"flex", flexDirection:"column", gap:6 }}>
              <div style={{ height:5, borderRadius:3, background:"var(--border-color)", overflow:"hidden" }}>
                <div style={{
                  height:"100%", borderRadius:3,
                  background:"linear-gradient(90deg,var(--md-sys-color-primary),#a78bfa)",
                  width:`${progress}%`, transition:"width .5s ease"
                }}/>
              </div>
              <div style={{ display:"flex", justifyContent:"space-between", fontSize:".72rem", color:"var(--md-sys-color-outline)" }}>
                <span>{progressMsg}</span>
                <span>{elapsedSec}s</span>
              </div>
            </div>
          )}

          {/* Refresh button */}
          <button onClick={refresh} style={{
            display:"flex", alignItems:"center", gap:6, marginTop:4,
            padding:"7px 12px", borderRadius:8, border:"1px solid var(--border-color)",
            background:"transparent", color:"var(--md-sys-color-outline)",
            cursor:"pointer", fontSize:".78rem"
          }}>
            <RefreshCw size={12}/>Refresh
          </button>
        </div>
      </div>

      {/* ── RIGHT PANEL — preview/settings + history ─────────── */}
      <div style={{ flex:1, display:"flex", flexDirection:"column", overflow:"hidden", minWidth:0 }}>

        {/* Tab bar */}
        <div style={{ display:"flex", borderBottom:"1px solid var(--border-color)", background:"var(--md-sys-color-surface)" }}>
          <button onClick={() => setRightTab("preview")} style={{ flex:1, padding:"10px 0", border:"none", background:"none", cursor:"pointer", fontWeight: rightTab==="preview"?700:400, fontSize:".82rem", color: rightTab==="preview"?"var(--md-sys-color-primary)":"var(--md-sys-color-outline)", borderBottom: rightTab==="preview"?"2px solid var(--md-sys-color-primary)":"2px solid transparent", display:"flex", alignItems:"center", justifyContent:"center", gap:6 }}><Film size={14}/> Preview</button>
          <button onClick={() => setRightTab("video-scraper")} style={{ flex:1, padding:"10px 0", border:"none", background:"none", cursor:"pointer", fontWeight: rightTab==="video-scraper"?700:400, fontSize:".82rem", color: rightTab==="video-scraper"?"var(--md-sys-color-primary)":"var(--md-sys-color-outline)", borderBottom: rightTab==="video-scraper"?"2px solid var(--md-sys-color-primary)":"2px solid transparent", display:"flex", alignItems:"center", justifyContent:"center", gap:6 }}><Search size={14}/> Video Scraper</button>
          <button onClick={() => setRightTab("settings")} style={{ flex:1, padding:"10px 0", border:"none", background:"none", cursor:"pointer", fontWeight: rightTab==="settings"?700:400, fontSize:".82rem", color: rightTab==="settings"?"var(--md-sys-color-primary)":"var(--md-sys-color-outline)", borderBottom: rightTab==="settings"?"2px solid var(--md-sys-color-primary)":"2px solid transparent", display:"flex", alignItems:"center", justifyContent:"center", gap:6 }}><Settings size={14}/> Settings</button>
        </div>

        {rightTab === "preview" ? (
        <>
        {/* Video preview */}
        <div style={{
          flex:1, display:"flex", alignItems:"center", justifyContent:"center",
          background:"var(--md-sys-color-background)", padding:24, position:"relative"
        }}>
          {isGenerating && !previewUrl ? (
            <div style={{
              display:"flex", flexDirection:"column", alignItems:"center",
              gap:16, color:"var(--md-sys-color-outline)"
            }}>
              <div style={{
                width:52, height:52, border:"3px solid var(--border-color)",
                borderTopColor:"var(--md-sys-color-primary)", borderRadius:"50%",
                animation:"spin 0.85s linear infinite"
              }}/>
              <div style={{ fontSize:".9rem", fontWeight:600, color:"var(--md-sys-color-on-surface)" }}>
                {progressMsg || "Generating…"}
              </div>
              <div style={{ fontSize:".78rem" }}>
                {progress}% · {elapsedSec}s elapsed
              </div>
              <div style={{ width:220, height:5, borderRadius:3, background:"var(--border-color)", overflow:"hidden" }}>
                <div style={{
                  height:"100%", borderRadius:3,
                  background:"linear-gradient(90deg,var(--md-sys-color-primary),#a78bfa)",
                  width:`${progress}%`, transition:"width .5s ease"
                }}/>
              </div>
            </div>
          ) : previewUrl ? (
            <div style={{ display:"flex", flexDirection:"column", alignItems:"center", gap:12, maxWidth:"100%", maxHeight:"100%", padding:"0 8px" }}>
              <video
                ref={previewVideoRef}
                src={previewUrl}
                controls autoPlay loop playsInline
                style={{
                  maxWidth:"100%", width:"auto", maxHeight: isMobile ? "52vh" : "calc(100vh - 280px)",
                  borderRadius:14,
                  boxShadow:"0 12px 48px rgba(0,0,0,.45)",
                  background:"#000"
                }}
              />
              <div style={{ display:"flex", gap:8, flexWrap:"wrap", justifyContent:"center" }}>
                <a href={previewUrl} download
                  style={{
                    display:"flex", alignItems:"center", gap:6,
                    padding:"8px 16px", borderRadius:8,
                    background:"var(--md-sys-color-primary)",
                    color:"var(--md-sys-color-on-primary)",
                    textDecoration:"none", fontWeight:600, fontSize:".84rem"
                  }}
                >
                  <Download size={14}/>Download Video
                </a>
                <button
                  onClick={togglePreviewFullscreen}
                  style={{
                    display:"flex", alignItems:"center", gap:6,
                    padding:"8px 16px", borderRadius:8,
                    background:"var(--md-sys-color-surface-variant)",
                    color:"var(--md-sys-color-on-surface)",
                    border:"1px solid var(--border-color)",
                    cursor:"pointer", fontWeight:600, fontSize:".84rem"
                  }}
                >
                  <Maximize2 size={14}/>Fullscreen
                </button>
              </div>
            </div>
          ) : (
            <div style={{
              display:"flex", flexDirection:"column", alignItems:"center",
              gap:12, color:"var(--md-sys-color-outline)", opacity:.45
            }}>
              <Film size={56}/>
              <div style={{ fontSize:".9rem", fontWeight:500 }}>Video output appears here</div>
              <div style={{ fontSize:".78rem" }}>Generation takes 2 – 20 minutes</div>
            </div>
          )}
        </div>
        </> ) : rightTab === "settings" ? (
        <>
        {/* Settings panel */}
        <div style={{ flex:1, overflowY:"auto", padding:"14px 18px", background:"var(--md-sys-color-surface)" }}>
          <div style={{ display:"flex", flexDirection:"column", gap:16 }}>

            {/* Generation Mode */}
            <div className="settings-subsection">
              <div className="settings-subsection-title"><Image size={15} /> Generation Mode</div>
              <div className="m3-field-group">
                <div className="m3-segmented-button" style={{ flexDirection:"column", gap:5 }}>
                  {[
                    { id:"text-to-video", label:"Text to Video" },
                    { id:"image-to-video", label:"Image to Video" },
                    { id:"text-image-to-video", label:"Text + Image to Video" },
                  ].map((m) => (
                    <button key={m.id} className={`m3-segment-item ${mode===m.id?"active":""}`} onClick={()=>updateVs("mode",m.id)} style={{justifyContent:"flex-start",gap:8,padding:"9px 12px"}}>
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
              {(mode==="image-to-video"||mode==="text-image-to-video") && (
                <div style={{marginTop:8,display:"flex",alignItems:"center",gap:10}}>
                  {inputImage?.file ? (
                    <div style={{display:"flex",alignItems:"center",gap:8,flex:1,padding:"8px 10px",borderRadius:8,border:"1px solid var(--border-color)",background:"var(--md-sys-color-surface-variant)"}}>
                      <Image size={14} style={{color:"var(--md-sys-color-primary)"}}/>
                      <span style={{fontSize:".8rem",flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{inputImage.name}</span>
                      <button className="m3-btn m3-btn-text" style={{fontSize:".7rem",padding:"2px 6px",minHeight:0,color:"var(--md-sys-color-error)"}} onClick={()=>updateVs("inputImage",null)}>Clear</button>
                    </div>
                  ) : (
                    <label style={{flex:1,display:"flex",alignItems:"center",gap:8,padding:"8px 10px",borderRadius:8,border:"1px dashed var(--border-color)",cursor:"pointer",fontSize:".8rem",color:"var(--md-sys-color-outline)"}}>
                      <Upload size={14}/>
                      <span>Upload image...</span>
                      <input type="file" accept="image/*" style={{display:"none"}} onChange={e=>{const f=e.target.files?.[0];if(f)updateVs("inputImage",{name:f.name,file:f})}}/>
                    </label>
                  )}
                </div>
              )}
            </div>

            {/* Hardware */}
            <div className="settings-subsection">
              <div className="settings-subsection-title"><Monitor size={15} /> Hardware</div>
              <div className="m3-field-group">
                <div className="m3-segmented-button">
                  {["auto","gpu","cpu","npu"].map(h=>(
                    <button key={h} className={`m3-segment-item ${(hardware||"auto")===h?"active":""}`} onClick={()=>updateVs("hardware",h)} style={{flex:"1 1 auto",minWidth:"60px"}}>{h==="gpu"?"GPU":h==="cpu"?"CPU":h==="npu"?"NPU":"Auto"}</button>
                  ))}
                </div>
              </div>
            </div>

            {/* Performance Profile */}
            <div className="settings-subsection">
              <div className="settings-subsection-title"><Gauge size={15} /> Profile</div>
              <div className="m3-field-group">
                <div className="m3-segmented-button">
                  {["potato","balanced","high","custom"].map(p=>(
                    <button key={p} className={`m3-segment-item ${(performanceProfile||"balanced")===p?"active":""}`} onClick={()=>updateVs("performanceProfile",p)}>{p.charAt(0).toUpperCase()+p.slice(1)}</button>
                  ))}
                </div>
              </div>
            </div>

            {/* Memory */}
            <div className="settings-subsection">
              <div className="settings-subsection-title"><SlidersHorizontal size={15} /> Memory</div>
              <div className="m3-field-group">
                <label style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",fontSize:".82rem"}}>
                  <input type="checkbox" checked={vaeTiling} onChange={e=>updateVs("vaeTiling",e.target.checked)}/> VAE tiling
                </label>
                <label style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",fontSize:".82rem"}}>
                  <input type="checkbox" checked={vaeOnCpu} onChange={e=>updateVs("vaeOnCpu",e.target.checked)}/> VAE on CPU
                </label>
                <label style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",fontSize:".82rem"}}>
                  <input type="checkbox" checked={useFlashAttn} onChange={e=>updateVs("useFlashAttn",e.target.checked)}/> Flash Attention
                </label>
              </div>
            </div>

            {/* Output Settings */}
            <div className="settings-subsection">
              <div className="settings-subsection-title"><Sliders size={15} /> Output</div>
              <div className="m3-field-group">
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
                  <div><label style={{fontSize:".72rem",fontWeight:600,color:"var(--md-sys-color-on-surface-variant)"}}>Width</label><input type="number" className="m3-input" value={width} onChange={e=>updateVs("width",Number(e.target.value))} min={64} step={32}/></div>
                  <div><label style={{fontSize:".72rem",fontWeight:600,color:"var(--md-sys-color-on-surface-variant)"}}>Height</label><input type="number" className="m3-input" value={height} onChange={e=>updateVs("height",Number(e.target.value))} min={64} step={32}/></div>
                </div>
                <div><label style={{fontSize:".72rem",fontWeight:600,color:"var(--md-sys-color-on-surface-variant)"}}>Frames ({frameCount})</label><input type="range" className="m3-slider" value={frameCount} onChange={e=>updateVs("frameCount",Number(e.target.value))} min={9} max={97} step={8} style={{width:"100%"}}/></div>
                <div><label style={{fontSize:".72rem",fontWeight:600,color:"var(--md-sys-color-on-surface-variant)"}}>FPS ({fps})</label><input type="range" className="m3-slider" value={fps} onChange={e=>updateVs("fps",Number(e.target.value))} min={8} max={30} step={2} style={{width:"100%"}}/></div>
                <div><label style={{fontSize:".72rem",fontWeight:600,color:"var(--md-sys-color-on-surface-variant)"}}>Steps ({steps})</label><input type="range" className="m3-slider" value={steps} onChange={e=>updateVs("steps",Number(e.target.value))} min={10} max={50} style={{width:"100%"}}/></div>
                <div><label style={{fontSize:".72rem",fontWeight:600,color:"var(--md-sys-color-on-surface-variant)"}}>CFG ({cfgScale})</label><input type="range" className="m3-slider" value={cfgScale} onChange={e=>updateVs("cfgScale",Number(e.target.value))} min={1} max={15} step={0.5} style={{width:"100%"}}/></div>
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8}}>
                  <div><label style={{fontSize:".72rem",fontWeight:600,color:"var(--md-sys-color-on-surface-variant)"}}>Seed</label>
                    <div style={{display:"flex",gap:4}}>
                      <input type="number" className="m3-input" value={seed} onChange={e=>updateVs("seed",Number(e.target.value))} style={{flex:1}}/>
                      <button className="m3-btn m3-btn-tonal" style={{padding:"0 8px",fontSize:".7rem",height:"36px"}} onClick={()=>updateVs("seed",-1)}>Rnd</button>
                    </div>
                  </div>
                  <div><label style={{fontSize:".72rem",fontWeight:600,color:"var(--md-sys-color-on-surface-variant)"}}>Sampler</label>
                    <select className="m3-input" value={sampler} onChange={e=>updateVs("sampler",e.target.value)}>
                      {["euler","euler_a","dpm++2m","dpm++2mv2","lcm","heun"].map(s=><option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                </div>
              </div>
            </div>

          </div>
        </div>
        </> ) : (
        /* ── Video Scraper Tab ── */
        <div style={{ flex:1, overflowY:"auto", padding:"14px 18px", background:"var(--md-sys-color-surface)", display:"flex", flexDirection:"column", gap:"14px" }}>
          <div style={{ fontSize:"0.9rem", fontWeight:600, color:"var(--md-sys-color-primary)", display:"flex", alignItems:"center", gap:"6px" }}>
            <Search size={16} />
            Video Scraper
            {videoSourceStats && (
              <span style={{ fontSize:"0.7rem", fontWeight:400, opacity:0.65, marginLeft:"4px" }}>
                {videoSourceStats.total} sources · {videoSourceStats.uncensored} uncensored · {videoSourceStats.normal} normal
              </span>
            )}
            <div style={{ marginLeft:"auto" }}>
              {(videoResults.length > 0 || videoError) && (
                <button
                  onClick={() => { setVideoResults([]); setVideoError(null); setVideoQuery(""); setVideoType(""); setVideoFilter(""); setViewerIndex(null); }}
                  title="Clear results"
                  style={{
                    background:"none", border:"none", cursor:"pointer",
                    color:"var(--md-sys-color-on-surface-variant)", padding:"4px 6px",
                    borderRadius:"6px", display:"flex", alignItems:"center", gap:"4px",
                    fontSize:"0.75rem", transition:"all 0.15s",
                  }}
                  onMouseEnter={e => e.currentTarget.style.color = "var(--md-sys-color-error)"}
                  onMouseLeave={e => e.currentTarget.style.color = "var(--md-sys-color-on-surface-variant)"}
                >
                  <X size={14} />
                  <span>Clear</span>
                </button>
              )}
            </div>
          </div>

          <div style={{ display:"flex", flexDirection:"column", gap:"8px" }}>
            <input
              className="m3-input"
              type="text"
              placeholder="Search query (e.g. funny cats)"
              value={videoQuery}
              onChange={e => setVideoQuery(e.target.value)}
              onKeyDown={e => e.key === "Enter" && !videoLoading && videoQuery.trim() && handleVideoScrape()}
            />
            <div style={{ display:"flex", gap:"8px" }}>
              <input
                className="m3-input"
                type="text"
                placeholder="Style (blank = real, 'anime' = anime)"
                value={videoType}
                onChange={e => setVideoType(e.target.value)}
                style={{ flex:1 }}
              />
              <input
                className="m3-input"
                type="number"
                min="1"
                value={videoCount}
                onChange={e => setVideoCount(Math.max(1, parseInt(e.target.value) || 1))}
                style={{ width:"72px", textAlign:"center" }}
              />
              <button
                className="m3-btn m3-btn-filled"
                style={{ height:"40px", padding:"0 16px", flexShrink:0 }}
                onClick={handleVideoScrape}
                disabled={videoLoading || !videoQuery.trim()}
              >
                {videoLoading ? <RefreshCw size={14} className="progress-spinner" /> : <Search size={14} />}
                <span>Search</span>
              </button>
            </div>
            {/* Source category selector */}
            <div style={{ display:"flex", gap:"6px", flexWrap:"wrap" }}>
              {[{ label: "All sources", value: "" }, { label: "Uncensored", value: "uncensored" }, { label: "Normal", value: "normal" }].map((c) => (
                <button
                  key={c.value || "all"}
                  onClick={() => setVideoCategory(c.value)}
                  style={{
                    padding:"5px 12px", borderRadius:"999px", cursor:"pointer",
                    border:"1px solid var(--border-color)", fontSize:"0.72rem", fontWeight:600,
                    background: videoCategory === c.value ? "var(--md-sys-color-primary)" : "var(--md-sys-color-surface-variant)",
                    color: videoCategory === c.value ? "#fff" : "var(--md-sys-color-on-surface-variant)",
                  }}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          {videoError && (
            <div style={{ padding:"10px 14px", background:"rgba(239,68,68,0.1)", borderRadius:"8px", fontSize:"0.82rem", color:"var(--md-sys-color-error)" }}>
              {videoError}
            </div>
          )}

          {videoLoading && (
            <div style={{ display:"flex", flexDirection:"column", alignItems:"center", gap:"12px", padding:"24px" }}>
              <div className="progress-spinner"></div>
              <span style={{ fontSize:"0.85rem", opacity:0.7 }}>Searching {videoCategory || `${videoSourceStats?.total || 50}+`} sources...</span>
            </div>
          )}

          {!videoLoading && videoResults.length > 0 && (
            <>
              <div style={{ display:"flex", alignItems:"center", gap:"8px", flexWrap:"wrap" }}>
                <span style={{ fontSize:"0.78rem", opacity:0.6 }}>{videoResults.length} videos found</span>
                <div style={{ display:"flex", gap:"4px", marginLeft:"auto" }}>
                  {[{ label:"All", value:"" },{ label:"Uncensored", value:"uncensored" },{ label:"Normal", value:"normal" }].map((f) => (
                    <button
                      key={f.value || "all"}
                      onClick={() => { setVideoFilter(f.value); setGridPage(0); }}
                      style={{
                        padding:"3px 10px", borderRadius:"999px", cursor:"pointer", border:"1px solid var(--border-color)",
                        fontSize:"0.68rem", fontWeight:600,
                        background: videoFilter === f.value ? "var(--md-sys-color-primary)" : "transparent",
                        color: videoFilter === f.value ? "#fff" : "var(--md-sys-color-on-surface-variant)",
                      }}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
              {visibleResults.length === 0 ? (
                <div style={{ padding:"20px", textAlign:"center", opacity:0.6, fontSize:"0.8rem" }}>
                  No results in this category for the current query.
                </div>
              ) : (
                <>
                  {(() => {
                    const totalPages = Math.ceil(visibleResults.length / GRID_PAGE_SIZE);
                    const startIdx = gridPage * GRID_PAGE_SIZE;
                    const pageItems = visibleResults.slice(startIdx, startIdx + GRID_PAGE_SIZE);
                    return (
                      <>
                        {totalPages > 1 && (
                          <div style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:"8px", padding:"4px 0" }}>
                            <button
                              className="m3-btn m3-btn-outlined"
                              disabled={gridPage === 0}
                              onClick={() => setGridPage((p) => Math.max(0, p - 1))}
                              style={{ height:"28px", padding:"0 10px", fontSize:"0.72rem", opacity: gridPage === 0 ? 0.4 : 1 }}
                            >
                              <ChevronLeft size={14} /> Prev
                            </button>
                            <span style={{ fontSize:"0.72rem", opacity:0.7 }}>
                              {gridPage + 1} / {totalPages}
                            </span>
                            <button
                              className="m3-btn m3-btn-outlined"
                              disabled={gridPage >= totalPages - 1}
                              onClick={() => setGridPage((p) => Math.min(totalPages - 1, p + 1))}
                              style={{ height:"28px", padding:"0 10px", fontSize:"0.72rem", opacity: gridPage >= totalPages - 1 ? 0.4 : 1 }}
                            >
                              Next <ChevronRight size={14} />
                            </button>
                          </div>
                        )}
                        <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fill, minmax(160px, 1fr))", gap:"12px" }}>
                          {pageItems.map((v, pageIdx) => {
                            const idx = startIdx + pageIdx;
                            const isDirect = /\.(mp4|webm|ogv|mov|m4v|mkv)$/i.test(String(v.videoUrl || "").split("?")[0]);
                            return (
                              <div key={`${v.provider}-${idx}`} style={{
                                display:"flex", flexDirection:"column", borderRadius:"10px", overflow:"hidden",
                                border:"1px solid var(--border-color)", background:"var(--md-sys-color-surface-variant)",
                              }}>
                                <div
                                  style={{ position:"relative", width:"100%", paddingTop:"100%", background:"#111", overflow:"hidden", cursor:"pointer" }}
                                  onClick={() => setViewerIndex(idx)}
                                  title="Open fullscreen"
                                >
                                  {v.thumbnail ? (
                                    <CardThumb url={v.thumbnail} referer={v.referer} alt={v.title || ""} />
                                  ) : (
                                    <div style={{ position:"absolute", inset:0, display:"flex", alignItems:"center", justifyContent:"center", color:"rgba(255,255,255,0.35)" }}>
                                      <Film size={28} />
                                    </div>
                                  )}
                                  <div style={{
                                    position:"absolute", inset:0, display:"flex", alignItems:"center", justifyContent:"center",
                                    background:"rgba(0,0,0,0.25)", transition:"background 0.15s",
                                  }}>
                                    <div style={{
                                      width:"40px", height:"40px", borderRadius:"50%",
                                      background:"rgba(239,68,68,0.9)", display:"flex", alignItems:"center", justifyContent:"center",
                                      boxShadow:"0 2px 12px rgba(0,0,0,0.5)",
                                    }}>
                                      <Play size={18} style={{ marginLeft:"2px", color:"#fff" }} />
                                    </div>
                                  </div>
                                  <div style={{
                                    position:"absolute", top:"6px", left:"6px", display:"flex", gap:"4px",
                                  }}>
                                    {v.duration ? (
                                      <span style={{ padding:"2px 7px", borderRadius:"999px", fontSize:"0.6rem", fontWeight:600, background:"rgba(0,0,0,0.7)", color:"#fff" }}>
                                        {fmtDuration(v.duration)}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div style={{
                                    position:"absolute", bottom:"6px", right:"6px",
                                    background:"rgba(0,0,0,0.7)", color:"#fff", fontSize:"0.58rem", padding:"2px 6px", borderRadius:"4px",
                                    maxWidth:"70%", overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap",
                                  }}>
                                    {v.provider}
                                  </div>
                                </div>
                                <div style={{ padding:"6px 8px 8px", display:"flex", flexDirection:"column", gap:"6px", minHeight:"52px" }}>
                                  <div style={{
                                    fontSize:"0.72rem", fontWeight:500, lineHeight:1.25, color:"var(--md-sys-color-on-surface)",
                                    display:"-webkit-box", WebkitLineClamp:2, WebkitBoxOrient:"vertical", overflow:"hidden",
                                  }}>
                                    {v.title || "Untitled"}
                                  </div>
                                  <div style={{ display:"flex", gap:"4px" }}>
                                    {isDirect && (
                                      <button
                                        className="m3-btn m3-btn-filled"
                                        style={{ flex:1, height:"26px", fontSize:"0.66rem", padding:"0 4px", minWidth:0 }}
                                        onClick={() => window.open(videoProxyUrl(v.videoUrl, v.referer, true), "_blank", "noopener")}
                                      >
                                        <Download size={11} />
                                        <span>DL</span>
                                      </button>
                                    )}
                                    <button
                                      className="m3-btn m3-btn-outlined"
                                      style={{ flex: isDirect ? 1 : 2, height:"26px", fontSize:"0.66rem", padding:"0 4px", minWidth:0 }}
                                      onClick={() => setViewerIndex(idx)}
                                    >
                                      <Maximize2 size={11} />
                                      <span>View</span>
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        {totalPages > 1 && (
                          <div style={{ display:"flex", alignItems:"center", justifyContent:"center", gap:"8px", padding:"4px 0" }}>
                            <button
                              className="m3-btn m3-btn-outlined"
                              disabled={gridPage === 0}
                              onClick={() => { setGridPage((p) => Math.max(0, p - 1)); }}
                              style={{ height:"28px", padding:"0 10px", fontSize:"0.72rem", opacity: gridPage === 0 ? 0.4 : 1 }}
                            >
                              <ChevronLeft size={14} /> Prev
                            </button>
                            <span style={{ fontSize:"0.72rem", opacity:0.7 }}>
                              {gridPage + 1} / {totalPages}
                            </span>
                            <button
                              className="m3-btn m3-btn-outlined"
                              disabled={gridPage >= totalPages - 1}
                              onClick={() => { setGridPage((p) => Math.min(totalPages - 1, p + 1)); }}
                              style={{ height:"28px", padding:"0 10px", fontSize:"0.72rem", opacity: gridPage >= totalPages - 1 ? 0.4 : 1 }}
                            >
                              Next <ChevronRight size={14} />
                            </button>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </>
              )}
            </>
          )}

          {!videoLoading && videoResults.length === 0 && !videoError && (
            <div style={{ display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", flex:1, opacity:0.5, gap:"8px", padding:"24px" }}>
              <Search size={32} />
              <span style={{ fontSize:"0.85rem" }}>Enter a query and click Search</span>
              <span style={{ fontSize:"0.75rem" }}>Unrestricted video search across {videoSourceStats?.total || 50}+ sources</span>
            </div>
          )}
        </div>
        )}

        {/* History strip */}
        {rightTab === "preview" && outputs.length > 0 && (
          <div style={{
            borderTop:"1px solid var(--border-color)",
            background:"var(--md-sys-color-surface)",
            padding:"10px 14px",
            display:"flex", gap:8, overflowX:"auto", flexShrink:0, height:110
          }}>
            {outputs.map(item => {
              const isActive = selected === item.filename;
              return (
                <div key={item.filename}
                  onClick={() => {
                    setSelected(item.filename);
                    setPreviewUrl(item.url || `/api/video/output/${encodeURIComponent(item.filename)}`);
                  }}
                  style={{
                    width:160, height:88, borderRadius:10, overflow:"hidden",
                    cursor:"pointer", flexShrink:0, position:"relative",
                    border: isActive ? "2px solid var(--md-sys-color-primary)" : "2px solid transparent",
                    background:"#000", transition:"border-color .2s"
                  }}
                  title={`${item.displayName||item.filename}\n${fmtDate(item.createdAt)}`}
                >
                  <video
                    src={item.url || `/api/video/output/${encodeURIComponent(item.filename)}`}
                    muted style={{ width:"100%", height:"100%", objectFit:"cover" }}
                  />
                  <button
                    onClick={e => { e.stopPropagation(); handleDelete(item); }}
                    style={{
                      position:"absolute", top:4, right:4,
                      background:"rgba(0,0,0,.7)", border:"none",
                      borderRadius:6, padding:"3px 5px", cursor:"pointer",
                      color:"#fff", display:"flex", alignItems:"center"
                    }}
                    title="Delete"
                  ><Trash2 size={11}/></button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Fullscreen scraper viewer (video / embed / website) */}
      {rightTab === "video-scraper" && viewerIndex != null && visibleResults.length > 0 && (
        <WebScraperViewer
          items={visibleResults}
          index={viewerIndex}
          onClose={() => setViewerIndex(null)}
          onSaveVideo={handleSaveScrapedVideo}
          downloading={savingVideo}
        />
      )}
    </div>
  );
}
