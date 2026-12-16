import React, { memo, useEffect, useState, useCallback } from "react";
import {
  Crop, Sliders, Cpu, Info, MessageSquare, SlidersHorizontal, Zap,
  ChevronDown, Image, Type, Settings2, Gauge, Brain, Sparkles,
  Monitor, HardDrive, MemoryStick, Thermometer, Hash, Layers,
  ChevronRight, Lightbulb, RotateCcw, Check, Palette, Volume2,
  DownloadCloud, RefreshCw, Film, Upload, Globe, Plus, Trash2, X,
  Loader2
} from "lucide-react";
import {
  stopServer,
  formatBytes,
  getLlmBackends,
  getLlmStats,
  getLlmStatus,
  benchmarkLlm,
  stopLlm,
  downloadBackend,
  getDownloadProgress,
  getBackendOptions,
  getImageScraperSettings,
  saveImageScraperSettings,
  getImageSources,
  getVideoScraperSettings,
  saveVideoScraperSettings,
  getVideoSources,
} from "../services/api";
import SdCppSelectors from "./SdCppSelectors";
import { THEMES } from "../themes";

const ASPECT_RATIOS = [
  { id: "1:1", label: "1:1 Square", width: 512, height: 512, sdxl_width: 1024, sdxl_height: 1024, desc: "Social posts & avatars" },
  { id: "4:3", label: "4:3 Photo", width: 640, height: 480, sdxl_width: 1152, sdxl_height: 864, desc: "Classic photo look" },
  { id: "16:9", label: "16:9 Landscape", width: 768, height: 432, sdxl_width: 1216, sdxl_height: 684, desc: "Widescreen landscape" },
  { id: "9:16", label: "9:16 Portrait", width: 432, height: 768, sdxl_width: 684, sdxl_height: 1216, desc: "Tall phone screen" }
];

const CHAT_PRESETS = [
  { id: "balanced", name: "Balanced Local (Recommended)", temp: 0.7, topP: 0.95, topK: 40, repeatPenalty: 1.1 },
  { id: "creative", name: "Creative Writer", temp: 0.95, topP: 0.99, topK: 50, repeatPenalty: 1.05 },
  { id: "precise", name: "Precise & Analytical", temp: 0.2, topP: 0.85, topK: 20, repeatPenalty: 1.2 },
  { id: "coding", name: "Qwen Coder Optimized", temp: 0.5, topP: 0.9, topK: 30, repeatPenalty: 1.1 }
];

const isSD15OrCustomModel = (modelName) => {
  if (!modelName) return true;
  const name = modelName.toLowerCase();
  if (name.includes("flux") || name.includes("schnell")) return false;
  if (name.includes("sdxl") || name.includes("xl") || name.includes("lightning") || name.includes("turbo")) return false;
  if (name.includes("sd3")) return false;
  return true;
};

// ─── Collapsible Card Component ───
function CollapsibleCard({ icon: Icon, title, subtitle, children, defaultExpanded = false, id, badge, badgeColor }) {
  const [isExpanded, setIsExpanded] = useState(() => {
    const saved = localStorage.getItem(`settings_card_${id}`);
    return saved !== null ? saved === "true" : defaultExpanded;
  });

  const toggle = useCallback(() => {
    const newState = !isExpanded;
    setIsExpanded(newState);
    localStorage.setItem(`settings_card_${id}`, String(newState));
  }, [isExpanded, id]);

  return (
    <div className="collapsible-card">
      <button
        className="collapsible-header"
        onClick={toggle}
        aria-expanded={isExpanded}
        type="button"
      >
        <div className="collapsible-header-left">
          <div className="collapsible-header-icon">
            <Icon size={18} />
          </div>
          <div>
            <div className="collapsible-header-title">
              {title}
              {badge && (
                <span 
                  className="collapsible-header-badge" 
                  style={{ 
                    background: badgeColor || "var(--md-sys-color-primary-container)",
                    color: badgeColor ? "#fff" : "var(--md-sys-color-on-primary-container)"
                  }}
                >
                  {badge}
                </span>
              )}
            </div>
            {subtitle && <div className="collapsible-header-subtitle">{subtitle}</div>}
          </div>
        </div>
        <div className="collapsible-header-right">
          <ChevronDown
            size={20}
            className={`collapsible-chevron ${isExpanded ? "expanded" : ""}`}
          />
        </div>
      </button>
      {isExpanded && (
        <div className="collapsible-content">
          {children}
        </div>
      )}
    </div>
  );
}

// ─── Hardware Tier Badge Component ───
function HardwareTierBadge({ specs }) {
  if (!specs?.tier) return null;

  const tierConfig = {
    high: { icon: "🚀", label: "High-End PC", color: "tier-high", accent: "#22c55e" },
    mid: { icon: "⚖️", label: "Balanced PC", color: "tier-mid", accent: "#3b82f6" },
    low: { icon: "🥔", label: "Potato PC", color: "tier-low", accent: "#f59e0b" },
  };

  const tier = tierConfig[specs.tier] || tierConfig.low;
  const rec = specs.recommended_text_settings;

  return (
    <div className={`hardware-tier-badge ${tier.color}`}>
      <div className="hardware-tier-header">
        <div className="hardware-tier-icon">{tier.icon}</div>
        <div className="hardware-tier-info">
          <div className="hardware-tier-name">{tier.label}</div>
          <div className="hardware-tier-specs">
            {specs.cpu_name} • {specs.cpu_cores_physical} cores • {specs.ram_total_gb}GB RAM
            {specs.gpu_name && specs.gpu_name !== "Loading..." && ` • ${specs.gpu_name}`}
            {specs.gpu_vram_gb > 0 && ` • ${specs.gpu_vram_gb}GB VRAM`}
          </div>
        </div>
      </div>
      {rec && (
        <>
          <div className="hardware-tier-divider" />
          <div className="hardware-tier-chips">
            <span className="hardware-tier-chip">Ctx: {rec.contextSize}</span>
            <span className="hardware-tier-chip">Threads: {rec.threads}</span>
            <span className="hardware-tier-chip">KV: {rec.cacheTypeK}</span>
            <span className="hardware-tier-chip">Batch: {rec.batchSize}</span>
            <span className="hardware-tier-chip">Profile: {rec.performanceProfile}</span>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Premium Toggle Component ───
function PremiumToggle({ checked, onChange, label, description }) {
  return (
    <label className="premium-toggle" style={{ cursor: "pointer" }}>
      <div
        className={`premium-toggle-checkbox ${checked ? "checked" : ""}`}
        onClick={() => onChange(!checked)}
        role="checkbox"
        aria-checked={checked}
      >
        {checked && <Check size={14} />}
      </div>
      <div style={{ flex: 1 }}>
        <div className="premium-toggle-label">{label}</div>
        {description && <div className="premium-toggle-desc">{description}</div>}
      </div>
    </label>
  );
}

// ─── Section Header Component ───
function SectionHeader({ icon: Icon, title, count, color, isExpanded, onToggle }) {
  return (
    <div
      className="settings-section-header"
      style={{
        borderLeftColor: color,
        cursor: "pointer",
        userSelect: "none",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
      }}
      onClick={onToggle}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onToggle();
        }
      }}
      aria-expanded={isExpanded}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "14px", flex: 1 }}>
        <div className="settings-section-icon" style={{ background: color + "15", color }}>
          <Icon size={22} />
        </div>
        <div className="settings-section-title">{title}</div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
        {count && (
          <span className="settings-section-count">{count} settings</span>
        )}
        <ChevronDown
          size={20}
          style={{
            transform: isExpanded ? "rotate(180deg)" : "rotate(0deg)",
            transition: "transform 0.3s var(--md-transition-easing)",
            color: isExpanded ? "var(--md-sys-color-primary)" : "var(--md-sys-color-outline)",
            flexShrink: 0
          }}
        />
      </div>
    </div>
  );
}

const getSliderStyle = (value, min, max) => {
  const v = Number(value);
  const mn = Number(min);
  const mx = Number(max);
  const pct = mx === mn ? 0 : ((v - mn) / (mx - mn)) * 100;
  return { "--value": `${pct}%` };
};

// ─── Main Settings Component ───
function Settings({
  constraints,
  setConstraints,
  activeModel,
  specs,
  backendOptions,
  setBackendOptions,
  serverRunning,
  setServerRunning,
  setActiveModel,
  textSettings,
  setTextSettings,
  speechSettings,
  setSpeechSettings,
  ttsSettings,
  setTtsSettings,
  videoSettings,
  setVideoSettings,
  showAlert = async ({ message }) => window.alert(message),
  showConfirm = async ({ message }) => window.confirm(message),
  health,
  cleanupItems,
  isReadinessBusy,
  refreshReadiness,
  copyDiagnostics,
  cleanupSafeItems,
  diagnosticsCopied,
  theme,
  setTheme,
  fontSize,
  setFontSize,
}) {
  const [llmStatus, setLlmStatus] = useState({ ready: false, settings: {} });
  const [llmBackends, setLlmBackends] = useState({ available: [], candidates: [] });
  const [llmStats, setLlmStats] = useState({ benchmarks: [] });
  const [benchmarkBusy, setBenchmarkBusy] = useState(false);
  const [backendDownload, setBackendDownload] = useState({
    active: false,
    backendId: "",
    progress: 0,
    speed: "",
    error: null,
  });

  const [pendingTextSettings, setPendingTextSettings] = useState(textSettings || {});
  const [scraperSettings, setScraperSettings] = useState({ providers: {}, customProviders: [] });
  const [scraperSources, setScraperSources] = useState(null);
  const [newCustomName, setNewCustomName] = useState("");
  const [newCustomUrl, setNewCustomUrl] = useState("");
  const [newCustomCategory, setNewCustomCategory] = useState("normal");
  const [vScraperSettings, setVScraperSettings] = useState({ providers: {}, customProviders: [] });
  const [vScraperSources, setVScraperSources] = useState(null);
  const [newVCustomName, setNewVCustomName] = useState("");
  const [newVCustomUrl, setNewVCustomUrl] = useState("");
  const [newVCustomCategory, setNewVCustomCategory] = useState("normal");

  useEffect(() => {
    if (textSettings) {
      setPendingTextSettings(textSettings);
    }
  }, [textSettings]);

  const EDITABLE_TEXT_KEYS = [
    "systemPrompt", "contextSize", "temperature", "responseTokenMode", 
    "maxTokens", "seed", "performanceProfile", "threads", 
    "gpuLayers", "batchSize", "cacheTypeK", "cacheTypeV", "preferredBackend",
    "flashAttn", "mlock", "cachePrompt", "ubatchSize"
  ];

  const hasPendingChanges = textSettings && pendingTextSettings && EDITABLE_TEXT_KEYS.some(key => {
    return pendingTextSettings[key] !== textSettings[key];
  });

  const handleSaveTextSettings = async () => {
    try {
      // Never keep a legacy mmap option in the saved text settings.
      const cleanSettings = { ...(pendingTextSettings || {}) };
      delete cleanSettings.mmap;
      setTextSettings(cleanSettings);
      if (llmStatus.ready) {
        await stopLlm();
        setLlmStatus((prev) => ({ ...prev, ready: false, running: false }));
        showAlert({
          title: "Settings Saved & Applied",
          message: "Text settings saved successfully. The running text model has been unloaded to apply these changes."
        });
      } else {
        showAlert({
          title: "Settings Saved",
          message: "Text settings saved successfully."
        });
      }
    } catch (err) {
      showAlert({
        title: "Save Failed",
        message: err.message || String(err),
        danger: true
      });
    }
  };

  const DEFAULT_VIDEO_SETTINGS = {
    mode: "text-to-video", hardware: "auto", performanceProfile: "balanced",
    vaeTiling: true, vaeOnCpu: false, useFlashAttn: true,
    width: 832, height: 480, frameCount: 33, fps: 16, steps: 20, cfgScale: 6,
    seed: -1, sampler: "euler",
  };
  const vid = videoSettings || DEFAULT_VIDEO_SETTINGS;

  const [expandedSections, setExpandedSections] = useState(() => {
    return {
      appearance: localStorage.getItem("settings_section_appearance") === "true",
      image: localStorage.getItem("settings_section_image") === "true",
      imageScraper: localStorage.getItem("settings_section_imageScraper") === "true",
      text: localStorage.getItem("settings_section_text") === "true",
      speech: localStorage.getItem("settings_section_speech") === "true",
      tts: localStorage.getItem("settings_section_tts") === "true",
      video: localStorage.getItem("settings_section_video") === "true",
      videoScraper: localStorage.getItem("settings_section_videoScraper") === "true",
    };
  });

  const toggleSection = (section) => {
    setExpandedSections((prev) => {
      const nextState = !prev[section];
      localStorage.setItem(`settings_section_${section}`, String(nextState));
      return { ...prev, [section]: nextState };
    });
  };

  useEffect(() => {
    let cancelled = false;
    const fetchLlmStatus = async () => {
      try {
        const status = await getLlmStatus();
        if (!cancelled) setLlmStatus(status);
      } catch (_) {}
      try {
        const [backends, stats] = await Promise.all([getLlmBackends(), getLlmStats()]);
        if (!cancelled) {
          setLlmBackends(backends);
          setLlmStats(stats);
        }
      } catch (_) {}
    };
    fetchLlmStatus();
    const interval = setInterval(fetchLlmStatus, 3000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  // Load image + video scraper settings + source catalogs on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [imgSettings, imgSources, vidSettings, vidSources] = await Promise.all([
        getImageScraperSettings(),
        getImageSources(),
        getVideoScraperSettings(),
        getVideoSources(),
      ]);
      if (!cancelled) {
        setScraperSettings(imgSettings);
        setScraperSources(imgSources);
        setVScraperSettings(vidSettings);
        setVScraperSources(vidSources);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const saveScraperSettings = useCallback(async (next) => {
    setScraperSettings(next);
    await saveImageScraperSettings(next);
  }, []);

  const toggleProvider = useCallback((id) => {
    const defW = Math.round(100 / (scraperSources?.sources?.length || 1));
    const prev = scraperSettings.providers?.[id] || { enabled: true, weight: defW };
    const next = { ...scraperSettings, providers: { ...scraperSettings.providers, [id]: { ...prev, enabled: !prev.enabled } } };
    saveScraperSettings(next);
  }, [scraperSettings, saveScraperSettings, scraperSources]);

  const setProviderWeight = useCallback((id, newPct) => {
    const cfgs = { ...(scraperSettings.providers || {}) };
    const oldPct = cfgs[id]?.weight ?? 50;
    const clamped = Math.max(0, Math.min(100, Number(newPct) || 0));
    // Calculate remaining total from all OTHER providers
    const otherIds = Object.keys(cfgs).filter((k) => k !== id);
    const otherTotal = otherIds.reduce((sum, k) => sum + (cfgs[k]?.weight ?? 50), 0);
    const delta = clamped - oldPct;
    // Redistribute: scale other providers proportionally to absorb the delta
    if (otherIds.length > 0 && otherTotal > 0) {
      const newOtherTotal = Math.max(0, otherTotal - delta);
      const scale = newOtherTotal / otherTotal;
      let remainder = newOtherTotal;
      for (let i = 0; i < otherIds.length; i++) {
        const k = otherIds[i];
        const w = cfgs[k]?.weight ?? 50;
        if (i === otherIds.length - 1) {
          cfgs[k] = { ...(cfgs[k] || { enabled: true }), weight: Math.max(0, Math.round(remainder)) };
        } else {
          const scaled = Math.max(0, Math.round(w * scale));
          cfgs[k] = { ...(cfgs[k] || { enabled: true }), weight: scaled };
          remainder -= scaled;
        }
      }
    }
    cfgs[id] = { ...(cfgs[id] || { enabled: true }), weight: clamped };
    // Ensure total = 100 exactly
    const total = Object.values(cfgs).reduce((s, c) => s + (c?.weight ?? 0), 0);
    if (total !== 100 && otherIds.length > 0) {
      const fix = 100 - total;
      const adj = otherIds[0];
      cfgs[adj] = { ...(cfgs[adj] || { enabled: true }), weight: Math.max(0, (cfgs[adj]?.weight ?? 0) + fix) };
    }
    const next = { ...scraperSettings, providers: cfgs };
    saveScraperSettings(next);
  }, [scraperSettings, saveScraperSettings]);

  const addCustomProvider = useCallback(() => {
    const name = newCustomName.trim() || "Custom";
    const url = newCustomUrl.trim();
    if (!url) return;
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const cp = { id, name, url, category: newCustomCategory, weight: 50 };
    const next = { ...scraperSettings, customProviders: [...(scraperSettings.customProviders || []), cp] };
    saveScraperSettings(next);
    setNewCustomName("");
    setNewCustomUrl("");
    setNewCustomCategory("normal");
  }, [scraperSettings, saveScraperSettings, newCustomName, newCustomUrl, newCustomCategory]);

  const removeCustomProvider = useCallback((id) => {
    const next = { ...scraperSettings, customProviders: (scraperSettings.customProviders || []).filter((cp) => cp.id !== id) };
    saveScraperSettings(next);
  }, [scraperSettings, saveScraperSettings]);

  // Video scraper settings callbacks
  const saveVScraperSettings = useCallback(async (next) => {
    setVScraperSettings(next);
    await saveVideoScraperSettings(next);
  }, []);

  const toggleVProvider = useCallback((id) => {
    const defW = Math.round(100 / (vScraperSources?.sources?.length || 1));
    const prev = vScraperSettings.providers?.[id] || { enabled: true, weight: defW };
    const next = { ...vScraperSettings, providers: { ...vScraperSettings.providers, [id]: { ...prev, enabled: !prev.enabled } } };
    saveVScraperSettings(next);
  }, [vScraperSettings, saveVScraperSettings, vScraperSources]);

  const setVProviderWeight = useCallback((id, newPct) => {
    const cfgs = { ...(vScraperSettings.providers || {}) };
    const oldPct = cfgs[id]?.weight ?? 50;
    const clamped = Math.max(0, Math.min(100, Number(newPct) || 0));
    const otherIds = Object.keys(cfgs).filter((k) => k !== id);
    const otherTotal = otherIds.reduce((sum, k) => sum + (cfgs[k]?.weight ?? 50), 0);
    const delta = clamped - oldPct;
    if (otherIds.length > 0 && otherTotal > 0) {
      const newOtherTotal = Math.max(0, otherTotal - delta);
      const scale = newOtherTotal / otherTotal;
      let remainder = newOtherTotal;
      for (let i = 0; i < otherIds.length; i++) {
        const k = otherIds[i];
        const w = cfgs[k]?.weight ?? 50;
        if (i === otherIds.length - 1) {
          cfgs[k] = { ...(cfgs[k] || { enabled: true }), weight: Math.max(0, Math.round(remainder)) };
        } else {
          const scaled = Math.max(0, Math.round(w * scale));
          cfgs[k] = { ...(cfgs[k] || { enabled: true }), weight: scaled };
          remainder -= scaled;
        }
      }
    }
    cfgs[id] = { ...(cfgs[id] || { enabled: true }), weight: clamped };
    const total = Object.values(cfgs).reduce((s, c) => s + (c?.weight ?? 0), 0);
    if (total !== 100 && otherIds.length > 0) {
      const fix = 100 - total;
      const adj = otherIds[0];
      cfgs[adj] = { ...(cfgs[adj] || { enabled: true }), weight: Math.max(0, (cfgs[adj]?.weight ?? 0) + fix) };
    }
    const next = { ...vScraperSettings, providers: cfgs };
    saveVScraperSettings(next);
  }, [vScraperSettings, saveVScraperSettings]);

  const addVCustomProvider = useCallback(() => {
    const name = newVCustomName.trim() || "Custom";
    const url = newVCustomUrl.trim();
    if (!url) return;
    const id = `vcustom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const cp = { id, name, url, category: newVCustomCategory, weight: 50 };
    const next = { ...vScraperSettings, customProviders: [...(vScraperSettings.customProviders || []), cp] };
    saveVScraperSettings(next);
    setNewVCustomName("");
    setNewVCustomUrl("");
    setNewVCustomCategory("normal");
  }, [vScraperSettings, saveVScraperSettings, newVCustomName, newVCustomUrl, newVCustomCategory]);

  const removeVCustomProvider = useCallback((id) => {
    const next = { ...vScraperSettings, customProviders: (vScraperSettings.customProviders || []).filter((cp) => cp.id !== id) };
    saveVScraperSettings(next);
  }, [vScraperSettings, saveVScraperSettings]);

  const isSD15OrCustom = activeModel ? isSD15OrCustomModel(activeModel) : false;
  const isOpenVinoNpu = constraints.backendType === "openvino-npu";
  const supportsThinking = Boolean(llmStatus.ready && llmStatus.settings?.supportsThinking);
  const availableBackends = backendOptions?.options?.length
    ? backendOptions.options
    : [{ id: "cpu", label: "CPU", available: true }];
  const unavailableBackends = Array.isArray(backendOptions?.unavailable)
    ? backendOptions.unavailable.filter((backend) => !availableBackends.some((available) => available.id === backend.id))
    : [];
  const visibleBackends = [...availableBackends, ...unavailableBackends.map((backend) => ({ ...backend, available: false }))];

  const [backendUpdate, setBackendUpdate] = useState({
    active: false,
    results: null,
    error: null,
    checking: false,
  });

  const runBackendUpdate = async () => {
    if (backendUpdate.active) return;
    setBackendUpdate({ active: true, results: null, error: null, checking: false });
    try {
      const res = await fetch("/api/update-backends", { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!data) throw new Error("The update service returned an invalid response.");
      const rows = Array.isArray(data.results) ? data.results : [];
      const updated = rows.filter((row) => row.status === "updated");
      const failed = rows.filter((row) => row.status === "error");
      setBackendUpdate({
        active: false,
        results: data,
        error: failed.length && !updated.length ? (failed[0]?.error || "Update failed") : null,
        checking: false,
      });
      if (updated.length) {
        showAlert({
          title: "Backends Updated",
          message: `${updated.map((row) => row.label).join(", ")} updated. Restart the backend to start using the new build.`,
        });
      } else if (!failed.length && rows.length) {
        showAlert({ title: "Already Up to Date", message: "Every installed backend is on its latest version." });
      }
      refreshBackendOptions?.().catch(() => {});
    } catch (err) {
      setBackendUpdate({ active: false, results: null, error: err.message || "Update check failed", checking: false });
    }
  };

  // Cheap version report: asks GitHub for the latest tags without downloading.
  const checkBackendVersions = async () => {
    if (backendUpdate.active || backendUpdate.checking) return;
    setBackendUpdate((prev) => ({ ...prev, checking: true, error: null }));
    try {
      const res = await fetch("/api/update-backends");
      const data = await res.json().catch(() => null);
      if (!data) throw new Error("The update service returned an invalid response.");
      const rows = (Array.isArray(data.results) ? data.results : []).map((row) => ({
        ...row,
        status: row.status === "update-available" ? "available" : row.status,
      }));
      setBackendUpdate((prev) => ({ ...prev, checking: false, results: { ...data, results: rows, checkOnly: true } }));
    } catch (err) {
      setBackendUpdate((prev) => ({ ...prev, checking: false, error: err.message || "Version check failed" }));
    }
  };

  const refreshBackendOptions = useCallback(async () => {
    if (typeof setBackendOptions !== "function") return;
    const nextOptions = await getBackendOptions();
    setBackendOptions(nextOptions);
  }, [setBackendOptions]);

  useEffect(() => {
    refreshBackendOptions().catch(() => {});
    const handleFocus = () => refreshBackendOptions().catch(() => {});
    const handleVisibility = () => {
      if (document.visibilityState === "visible") handleFocus();
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [refreshBackendOptions]);

  useEffect(() => {
    if (!backendDownload.active) return undefined;
    let cancelled = false;

    const poll = async () => {
      try {
        const progress = await getDownloadProgress();
        if (cancelled) return;
        setBackendDownload((prev) => ({
          ...prev,
          active: Boolean(progress.active),
          progress: Number(progress.progress ?? prev.progress ?? 0),
          speed: progress.speed || prev.speed || "",
          error: progress.error || null,
        }));

        if (!progress.active && !progress.error) {
          await refreshBackendOptions();
        }
      } catch (err) {
        if (!cancelled) {
          setBackendDownload((prev) => ({
            ...prev,
            active: false,
            error: err.message || "Download failed",
          }));
        }
      }
    };

    poll();
    const interval = setInterval(poll, 700);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [backendDownload.active, refreshBackendOptions]);

  const updateConstraint = (key, value) => {
    setConstraints((prev) => ({
      ...prev,
      [key]: value,
      ...(key === "steps"
        ? isOpenVinoNpu
          ? { npuSteps: value }
          : { standardSteps: value }
        : {}),
    }));
  };

  const updateTextSetting = (key, value) => {
    setPendingTextSettings((prev) => {
      const updated = { ...prev, [key]: value };
      
      // If the user selected a preset performance profile, apply its hardware parameters
      if (key === "performanceProfile") {
        const presets = specs?.recommended_text_settings;
        if (presets) {
          let preset = null;
          if (value === "potato") preset = presets.low;
          else if (value === "balanced") preset = presets.mid;
          else if (value === "high") preset = presets.high;
          
          if (preset) {
            Object.assign(updated, {
              contextSize: preset.contextSize,
              threads: preset.threads,
              gpuLayers: preset.gpuLayers,
              cacheTypeK: preset.cacheTypeK,
              cacheTypeV: preset.cacheTypeV,
              flashAttn: preset.flashAttn,
              mlock: preset.mlock,
              cachePrompt: preset.cachePrompt,
              batchSize: preset.batchSize,
              ubatchSize: preset.ubatchSize,
            });
          }
        }
      } else {
        // If the user manually overrides any performance-related setting, auto-switch profile to "custom"
        const isPerformanceKey = [
          "contextSize", "threads", "gpuLayers", "cacheTypeK", "cacheTypeV",
          "flashAttn", "mlock", "cachePrompt", "batchSize", "ubatchSize"
        ].includes(key);
        
        if (isPerformanceKey) {
          updated.performanceProfile = "custom";
        }
      }
      
      return updated;
    });
  };

  const updateSpeechSetting = (key, value) => {
    setSpeechSettings((prev) => ({
      ...prev,
      [key]: value
    }));
  };

  const updateTtsSetting = (key, value) => {
    setTtsSettings((prev) => ({
      ...prev,
      [key]: value
    }));
  };

  const updateVideoSetting = (key, value) => {
    setVideoSettings((prev) => {
      const updated = { ...(prev || DEFAULT_VIDEO_SETTINGS), [key]: value };
      if (key === "performanceProfile") {
        const presets = {
          potato: { steps: 15, frameCount: 17, fps: 10, vaeTiling: true, vaeOnCpu: true, useFlashAttn: false, hardware: "cpu" },
          balanced: { steps: 20, frameCount: 33, fps: 16, vaeTiling: true, vaeOnCpu: false, useFlashAttn: true, hardware: "auto" },
          high: { steps: 30, frameCount: 49, fps: 24, vaeTiling: false, vaeOnCpu: false, useFlashAttn: true, hardware: "gpu" },
        };
        if (value !== "custom" && presets[value]) Object.assign(updated, presets[value]);
      } else {
        const perfKeys = ["steps","frameCount","fps","vaeTiling","vaeOnCpu","useFlashAttn","hardware"];
        if (perfKeys.includes(key) && updated.performanceProfile !== "custom") {
          updated.performanceProfile = "custom";
        }
      }
      return updated;
    });
  };

  const handleBenchmarkTextBackend = async () => {
    const model = llmStatus.settings?.model;
    if (!model) {
      showAlert({ title: "No Text Model Loaded", message: "Load a GGUF text model before benchmarking.", danger: true });
      return;
    }
    setBenchmarkBusy(true);
    try {
      const result = await benchmarkLlm(model, {
        contextSize: Math.min(2048, Number(pendingTextSettings?.contextSize) || 2048),
        gpuLayers: pendingTextSettings?.gpuLayers ?? -1,
        includeCpu: true,
      });
      const winner = result.winner;
      showAlert({
        title: winner ? "Benchmark Complete" : "Benchmark Finished",
        message: winner
          ? `Fastest backend: ${winner.backendMode} at ${Number(winner.predicted_per_second || 0).toFixed(1)} tokens/sec.`
          : "Benchmark finished, but no backend returned usable timing data.",
      });
      const [status, backends, stats] = await Promise.all([getLlmStatus(), getLlmBackends(true), getLlmStats()]);
      setLlmStatus(status);
      setLlmBackends(backends);
      setLlmStats(stats);
    } catch (err) {
      showAlert({ title: "Benchmark Failed", message: err.message || String(err), danger: true });
    } finally {
      setBenchmarkBusy(false);
    }
  };

  const handleAspectRatioChange = (ratio, sizeType) => {
    if (isOpenVinoNpu && ratio !== "1:1") return;
    const isSDXL = sizeType === "sdxl" && !isSD15OrCustom;
    const selected = ASPECT_RATIOS.find((r) => r.id === ratio);
    if (selected) {
      let w = isSDXL ? selected.sdxl_width : selected.width;
      let h = isSDXL ? selected.sdxl_height : selected.height;
      if (isOpenVinoNpu) {
        const size = constraints.width >= 1024 ? 1024 : 512;
        w = size;
        h = size;
      } else if (isSD15OrCustom) {
        if (w > h) {
          h = Math.round((h * 512) / w);
          w = 512;
        } else {
          w = Math.round((w * 512) / h);
          h = 512;
        }
        w = Math.round(w / 64) * 64;
        h = Math.round(h / 64) * 64;
      }
      updateConstraint("width", w);
      updateConstraint("height", h);
    }
  };

  const handleBackendChange = async (backendType) => {
    const currentBackend = constraints.backendType || "cpu";
    if (backendType === currentBackend) return;

    const switchesAccelerator =
      (currentBackend === "openvino-npu" && backendType !== "openvino-npu") ||
      (currentBackend !== "openvino-npu" && backendType === "openvino-npu");

    if (serverRunning && switchesAccelerator) {
      const leavingNpu = currentBackend === "openvino-npu";
      const confirmed = await showConfirm({
        title: leavingNpu ? "Unload NPU Model?" : "Unload Model?",
        message: leavingNpu
          ? "The OpenVINO NPU model must be unloaded before switching to the standard backend."
          : "The active model must be unloaded before switching to the OpenVINO NPU backend.",
        confirmLabel: "Unload",
        cancelLabel: "Cancel",
        danger: true,
      });
      if (!confirmed) return;

      try {
        await stopServer();
        setServerRunning(false);
        setActiveModel(null);
      } catch (err) {
        await showAlert({
          title: "Unload Failed",
          message: err.message || String(err),
          danger: true,
        });
        return;
      }
    }

    setConstraints((prev) => ({
      ...prev,
      backendType,
      useGpu: backendType !== "cpu",
      steps: backendType === "openvino-npu"
        ? Math.max(1, Math.min(8, prev.npuSteps || 4))
        : Math.max(1, Math.min(60, prev.standardSteps || 20)),
      ...(backendType === "openvino-npu"
        ? {
            width: prev.width >= 1024 ? 1024 : 512,
            height: prev.width >= 1024 ? 1024 : 512,
          }
        : {}),
    }));
  };

  const handleBackendDownload = async (backend) => {
    if (!backend?.id || backendDownload.active) return;
    try {
      setBackendDownload({
        active: true,
        backendId: backend.id,
        progress: 0,
        speed: "Starting",
        error: null,
      });
      await downloadBackend(backend.id);
    } catch (err) {
      setBackendDownload({
        active: false,
        backendId: backend.id,
        progress: 0,
        speed: "",
        error: err.message || "Download failed",
      });
      await showAlert({
        title: "Backend Download Failed",
        message: err.message || "Could not start backend download.",
        danger: true,
      });
    }
  };

  // ─── Image Settings ───
  const renderImageSettings = () => (
    <>
      <SectionHeader 
        icon={Image} 
        title="Image Generation" 
        count={4}
        color="#3b82f6"
        isExpanded={expandedSections.image}
        onToggle={() => toggleSection("image")}
      />
      
      {expandedSections.image && (
        <div className="settings-expanded-content">
          <div className="settings-two-column">
        {/* Left Column */}
        <div className="settings-column">
          {/* Size & Shape */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <Crop size={16} />
              Size & Shape
            </div>
            <div className="m3-field-group">
              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">Resolution</span>
                  <span className="settings-value-badge">
                    {constraints.width >= 1024 ? "SDXL" : "SD 1.5"}
                  </span>
                </div>
                <div className="m3-segmented-button">
                  {["sd15", "sdxl"].map((mode) => (
                    <button
                      key={mode}
                      className={`m3-segment-item ${(constraints.width >= 1024 ? "sdxl" : "sd15") === mode ? "active" : ""}`}
                      onClick={() => {
                        const ratio = ASPECT_RATIOS.find(r => {
                          const rw = constraints.width >= 1024 ? r.sdxl_width : r.width;
                          const rh = constraints.height >= 1024 ? r.sdxl_height : r.height;
                          return Math.abs(rw - constraints.width) < 10 && Math.abs(rh - constraints.height) < 10;
                        })?.id || "1:1";
                        handleAspectRatioChange(ratio, mode);
                      }}
                      disabled={isSD15OrCustom && mode === "sdxl"}
                    >
                      {mode === "sd15" ? "512px" : "1024px"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">Aspect Ratio</span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "8px" }}>
                  {ASPECT_RATIOS.map((ratio) => {
                    const isSDXL = constraints.width >= 1024 && !isSD15OrCustom;
                    const rw = isSDXL ? ratio.sdxl_width : ratio.width;
                    const rh = isSDXL ? ratio.sdxl_height : ratio.height;
                    const isActive = Math.abs(constraints.width - rw) < 10 && Math.abs(constraints.height - rh) < 10;
                    return (
                      <button
                        key={ratio.id}
                        className={`m3-btn ${isActive ? "m3-btn-filled" : "m3-btn-outlined"}`}
                        onClick={() => handleAspectRatioChange(ratio.id, isSDXL ? "sdxl" : "sd15")}
                        disabled={isOpenVinoNpu && ratio.id !== "1:1"}
                        style={{ fontSize: "0.8rem", padding: "10px 4px", height: "auto" }}
                      >
                        <div style={{ fontWeight: 700 }}>{ratio.id}</div>
                        <div style={{ fontSize: "0.7rem", opacity: 0.8, marginTop: "2px" }}>
                          {rw}×{rh}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
                <div className="m3-text-field">
                  <label className="m3-text-field-label">Width</label>
                  <input
                    type="number"
                    className="m3-input"
                    value={constraints.width}
                    onChange={(e) => updateConstraint("width", Math.round(parseInt(e.target.value) / 64) * 64)}
                    min="64"
                    max="2048"
                    step="64"
                  />
                </div>
                <div className="m3-text-field">
                  <label className="m3-text-field-label">Height</label>
                  <input
                    type="number"
                    className="m3-input"
                    value={constraints.height}
                    onChange={(e) => updateConstraint("height", Math.round(parseInt(e.target.value) / 64) * 64)}
                    min="64"
                    max="2048"
                    step="64"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Quality & Speed */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <Sliders size={16} />
              Quality & Speed
            </div>
            <div className="m3-field-group">
              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">Detail Steps</span>
                  <span className="settings-value-badge">{constraints.steps}</span>
                </div>
                <input
                  type="range"
                  className="m3-slider"
                  value={constraints.steps}
                  onChange={(e) => updateConstraint("steps", parseInt(e.target.value))}
                  min="1"
                  max={isOpenVinoNpu ? "8" : "60"}
                  style={getSliderStyle(constraints.steps, 1, isOpenVinoNpu ? 8 : 60)}
                />
                <span className="settings-option-desc">
                  {isOpenVinoNpu
                    ? "LCM OpenVINO: 1-8 fast steps"
                    : "More steps = sharper details, longer time"}
                </span>
              </div>

              <div className="m3-text-field">
                <label className="m3-text-field-label">Random Seed</label>
                <div style={{ display: "flex", gap: "8px" }}>
                  <input
                    type="number"
                    className="m3-input"
                    value={constraints.seed}
                    onChange={(e) => updateConstraint("seed", parseInt(e.target.value) || -1)}
                    placeholder="-1 for random"
                    style={{ flex: 1 }}
                  />
                  <button
                    className="m3-btn m3-btn-tonal"
                    onClick={() => updateConstraint("seed", -1)}
                  >
                    Random
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column */}
        <div className="settings-column">
          {/* Memory Optimizations */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <SlidersHorizontal size={16} />
              Memory Optimizations
            </div>
            <div className="m3-field-group">
              <PremiumToggle
                checked={constraints.vaeTiling}
                onChange={(v) => updateConstraint("vaeTiling", v)}
                label="VAE Tiling"
                description="Process image in tiles to save VRAM"
              />
              <PremiumToggle
                checked={constraints.vaeOnCpu}
                onChange={(v) => updateConstraint("vaeOnCpu", v)}
                label="VAE on CPU"
                description="Run decoder on CPU if GPU OOM"
              />
              <PremiumToggle
                checked={constraints.useFlashAttn}
                onChange={(v) => updateConstraint("useFlashAttn", v)}
                label="Flash Attention"
                description="Faster attention with less memory"
              />
            </div>
          </div>

          {/* Backend & Acceleration */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <Monitor size={16} />
              Backend & Acceleration
            </div>
            <div className="m3-field-group">
              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">Accelerator</span>
                </div>
                <div className="m3-segmented-button" style={{ flexWrap: "wrap" }}>
                  {visibleBackends.map((b) => {
                    const isAvailable = b.available !== false;
                    const isDownloading = backendDownload.active && backendDownload.backendId === b.id;
                    return (
                    <button
                      key={b.id}
                      className={`m3-segment-item ${constraints.backendType === b.id ? "active" : ""} ${!isAvailable ? "disabled" : ""}`}
                      onClick={() => isAvailable && handleBackendChange(b.id)}
                      disabled={!isAvailable}
                      title={!isAvailable ? b.reason : undefined}
                      style={{ flex: "1 1 auto", minWidth: "80px" }}
                    >
                      {isDownloading ? `${Math.max(0, Math.min(100, Math.round(backendDownload.progress)))}%` : b.label}
                    </button>
                    );
                  })}
                </div>
                {unavailableBackends.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginTop: "10px" }}>
                    {unavailableBackends.map((backend) => {
                      const isDownloading = backendDownload.active && backendDownload.backendId === backend.id;
                      const progress = Math.max(0, Math.min(100, Math.round(backendDownload.progress || 0)));
                      return (
                        <div
                          key={`download-${backend.id}`}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "10px",
                            padding: "10px",
                            border: "1px solid var(--md-sys-color-outline-variant)",
                            borderRadius: "8px",
                            background: "var(--md-sys-color-surface-container-low)",
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: 700, color: "var(--md-sys-color-on-surface)" }}>
                              {backend.label}
                            </div>
                            <div className="settings-option-desc" title={backendDownload.error || backend.reason}>
                              {isDownloading
                                ? `${progress}% ${backendDownload.speed ? `- ${backendDownload.speed}` : ""}`
                                : backendDownload.error && backendDownload.backendId === backend.id
                                  ? backendDownload.error
                                  : backend.reason}
                            </div>
                            {isDownloading && (
                              <div className="model-progress-bar" style={{ marginTop: "6px" }}>
                                <div
                                  className="model-progress-fill"
                                  style={{
                                    width: `${progress}%`,
                                    transition: "width 0.2s ease",
                                  }}
                                />
                              </div>
                            )}
                          </div>
                          <button
                            className="m3-btn m3-btn-tonal"
                            onClick={() => handleBackendDownload(backend)}
                            disabled={backendDownload.active}
                            style={{ flexShrink: 0 }}
                          >
                            {isDownloading ? <RefreshCw className="progress-spinner" size={14} /> : <DownloadCloud size={14} />}
                            <span>{isDownloading ? "Downloading" : "Download"}</span>
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
          </div>
          <div className="settings-subsection" style={{ marginTop: 16 }}>
            <div className="settings-subsection-title">
              <Settings2 size={16} />
              sd.cpp Options
            </div>
            <SdCppSelectors constraints={constraints} setConstraints={setConstraints} />
          </div>
        </div>
      )}
    </>
  );

  // ─── Image Scraper Settings ───
  const allProviders = scraperSources?.sources || [];
  const normalProviders = allProviders.filter((s) => s.category === "normal");
  const uncensoredProviders = allProviders.filter((s) => s.category === "uncensored");

  const renderProviderCard = (src) => {
    const cfg = scraperSettings.providers?.[src.id] || { enabled: true, weight: Math.round(100 / (scraperSources?.sources?.length || 1)) };
    const enabled = cfg.enabled !== false;
    const weight = cfg.weight ?? Math.round(100 / (scraperSources?.sources?.length || 1));
    return (
      <div key={src.id} style={{
        display:"flex", alignItems:"center", gap:"10px", padding:"8px 12px",
        borderRadius:"8px", background:"var(--md-sys-color-surface-variant)",
        opacity: enabled ? 1 : 0.5, transition:"opacity 0.15s",
      }}>
        <button
          onClick={() => toggleProvider(src.id)}
          style={{
            width:"36px", height:"20px", borderRadius:"10px", border:"none", cursor:"pointer", position:"relative",
            background: enabled ? "var(--md-sys-color-primary)" : "var(--md-sys-color-outline)",
            transition:"background 0.2s", flexShrink:0,
          }}
        >
          <div style={{
            width:"16px", height:"16px", borderRadius:"50%", background:"#fff", position:"absolute", top:"2px",
            left: enabled ? "18px" : "2px", transition:"left 0.2s",
          }} />
        </button>
        <div style={{ flex:1, minWidth:0 }}>
          <div style={{ fontSize:"0.78rem", fontWeight:600, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
            {src.name}
          </div>
        </div>
        <div style={{ display:"flex", alignItems:"center", gap:"6px", flexShrink:0 }}>
          <input
            type="range" min="0" max="100" value={weight}
            onChange={(e) => setProviderWeight(src.id, Number(e.target.value))}
            style={{ width:"60px", accentColor:"var(--md-sys-color-primary)" }}
            disabled={!enabled}
            title={`Weight: ${weight}%`}
          />
          <span style={{ fontSize:"0.65rem", opacity:0.6, minWidth:"28px", textAlign:"right" }}>{weight}%</span>
        </div>
      </div>
    );
  };

  const renderImageScraperSettings = () => (
    <>
      <SectionHeader
        icon={Globe}
        title="Image Scraper Providers"
        count={(normalProviders.length + uncensoredProviders.length + (scraperSettings.customProviders?.length || 0))}
        color="#06b6d4"
        isExpanded={expandedSections.imageScraper}
        onToggle={() => toggleSection("imageScraper")}
      />
      {expandedSections.imageScraper && (
        <div className="settings-expanded-content">
          {/* Normal Providers */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <Globe size={16} />
              Normal Providers ({normalProviders.length})
            </div>
            <div style={{ display:"flex", flexDirection:"column", gap:"6px" }}>
              {normalProviders.map(renderProviderCard)}
              {normalProviders.length === 0 && (
                <div style={{ fontSize:"0.78rem", opacity:0.5, padding:"8px" }}>No normal providers available.</div>
              )}
            </div>
          </div>
          {/* Uncensored Providers */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <Globe size={16} />
              Uncensored Providers ({uncensoredProviders.length})
            </div>
            <div style={{ display:"flex", flexDirection:"column", gap:"6px" }}>
              {uncensoredProviders.map(renderProviderCard)}
              {uncensoredProviders.length === 0 && (
                <div style={{ fontSize:"0.78rem", opacity:0.5, padding:"8px" }}>No uncensored providers available.</div>
              )}
            </div>
          </div>
          {/* Custom Providers */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <Plus size={16} />
              Custom Providers ({(scraperSettings.customProviders || []).length})
            </div>
            <div style={{ display:"flex", flexDirection:"column", gap:"6px" }}>
              {(scraperSettings.customProviders || []).map((cp) => (
                <div key={cp.id} style={{
                  display:"flex", alignItems:"center", gap:"10px", padding:"8px 12px",
                  borderRadius:"8px", background:"var(--md-sys-color-surface-variant)",
                }}>
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ fontSize:"0.78rem", fontWeight:600, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                      {cp.name}
                    </div>
                    <div style={{ fontSize:"0.65rem", opacity:0.5, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                      {cp.url}
                    </div>
                    <span style={{
                      fontSize:"0.6rem", padding:"1px 6px", borderRadius:"999px",
                      background: cp.category === "uncensored" ? "rgba(239,68,68,0.15)" : "rgba(59,130,246,0.15)",
                      color: cp.category === "uncensored" ? "#ef4444" : "#3b82f6",
                      fontWeight:600,
                    }}>{cp.category}</span>
                  </div>
                  <button
                    onClick={() => removeCustomProvider(cp.id)}
                    style={{
                      background:"none", border:"none", cursor:"pointer", color:"var(--md-sys-color-error)",
                      padding:"4px", borderRadius:"4px",
                    }}
                    title="Remove custom provider"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
              {/* Add new custom provider form */}
              <div style={{
                display:"flex", flexDirection:"column", gap:"6px", padding:"10px 12px",
                borderRadius:"8px", border:"1px dashed var(--border-color)",
              }}>
                <div style={{ fontSize:"0.72rem", fontWeight:600, opacity:0.7, marginBottom:"2px" }}>Add Custom Provider</div>
                <div style={{ display:"flex", gap:"6px" }}>
                  <input
                    className="m3-input"
                    type="text"
                    placeholder="Name (e.g. My Search)"
                    value={newCustomName}
                    onChange={(e) => setNewCustomName(e.target.value)}
                    style={{ flex:1, height:"32px", fontSize:"0.75rem" }}
                  />
                  <select
                    className="m3-input"
                    value={newCustomCategory}
                    onChange={(e) => setNewCustomCategory(e.target.value)}
                    style={{ width:"100px", height:"32px", fontSize:"0.75rem" }}
                  >
                    <option value="normal">Normal</option>
                    <option value="uncensored">Uncensored</option>
                  </select>
                </div>
                <div style={{ display:"flex", gap:"6px" }}>
                  <input
                    className="m3-input"
                    type="text"
                    placeholder="Search URL (use {q} for query placeholder)"
                    value={newCustomUrl}
                    onChange={(e) => setNewCustomUrl(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && addCustomProvider()}
                    style={{ flex:1, height:"32px", fontSize:"0.75rem" }}
                  />
                  <button
                    className="m3-btn m3-btn-filled"
                    onClick={addCustomProvider}
                    disabled={!newCustomUrl.trim()}
                    style={{ height:"32px", padding:"0 12px", fontSize:"0.72rem", flexShrink:0 }}
                  >
                    <Plus size={12} /> Add
                  </button>
                </div>
                <div style={{ fontSize:"0.62rem", opacity:0.4 }}>
                  Tip: Use {"{q}"} in the URL as a query placeholder. Example: https://example.com/images/search?q={"{q}"}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );

  // ─── Text Settings ───
  const renderTextSettings = () => (
    <>
      <SectionHeader 
        icon={Type} 
        title="Text Generation" 
        count={5}
        color="#8b5cf6"
        isExpanded={expandedSections.text}
        onToggle={() => toggleSection("text")}
      />
      
      {expandedSections.text && (
        <div className="settings-expanded-content">
          <div className="settings-two-column">
        {/* Left Column */}
        <div className="settings-column">
          {/* Model & Context */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <MessageSquare size={16} />
              Model & Context
            </div>
            {/* Added Preset Dropdown */}
            <div className="settings-field" style={{ marginBottom: "16px" }}>
              <label className="settings-label">Model Behavior Preset</label>
              <select
                className="settings-select"
                onChange={(e) => {
                  const preset = CHAT_PRESETS.find(p => p.id === e.target.value);
                  if (preset) {
                    ["temperature", "topP", "topK", "repeatPenalty"].forEach(key => {
                      updateTextSetting(key === "temp" ? "temperature" : key, preset[key === "temp" ? "temp" : key]);
                    });
                  }
                }}
                defaultValue="balanced"
              >
                {CHAT_PRESETS.map(p => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
            <div className="m3-field-group">
              <div className="m3-text-field">
                <label className="m3-text-field-label">System Prompt</label>
                <textarea
                   className="m3-input"
                   value={pendingTextSettings.systemPrompt || ""}
                   onChange={(e) => updateTextSetting("systemPrompt", e.target.value)}
                   placeholder="Enter system prompt..."
                   rows={3}
                   style={{ resize: "vertical", minHeight: "60px" }}
                />
                <span className="settings-option-desc" style={{ marginTop: "4px", display: "block" }}>
                  Defines assistant personality/instructions. (Recommended: Default)
                </span>
              </div>

              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">Context Size</span>
                  <span className="settings-value-badge">{pendingTextSettings.contextSize || 0}</span>
                </div>
                <input
                  type="range"
                  className="m3-slider"
                  value={pendingTextSettings.contextSize || 0}
                  onChange={(e) => updateTextSetting("contextSize", parseInt(e.target.value))}
                  min="0"
                  max="32768"
                  step="512"
                  style={getSliderStyle(pendingTextSettings.contextSize || 0, 0, 32768)}
                />
                <span className="settings-option-desc">
                  Model memory limit. 0 uses default limit. (Recommended: 0)
                </span>
              </div>
            </div>
          </div>

          {/* Generation Parameters */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <Settings2 size={16} />
              Generation Parameters
            </div>
            <div className="m3-field-group">
              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">Temperature</span>
                  <span className="settings-value-badge">{pendingTextSettings.temperature}</span>
                </div>
                <input
                  type="range"
                  className="m3-slider"
                  value={pendingTextSettings.temperature}
                  onChange={(e) => updateTextSetting("temperature", parseFloat(e.target.value))}
                  min="0"
                  max="2"
                  step="0.1"
                  style={getSliderStyle(pendingTextSettings.temperature, 0, 2)}
                />
                <span className="settings-option-desc">
                  Controls creativity. Lower = focused & factual, Higher = creative & diverse. (Recommended: 0.7)
                </span>
              </div>


              <div className="m3-text-field">
                <label className="m3-text-field-label">Seed</label>
                <input
                  type="number"
                  className="m3-input"
                  value={pendingTextSettings.seed}
                  onChange={(e) => updateTextSetting("seed", parseInt(e.target.value) || -1)}
                  placeholder="-1"
                />
                <span className="settings-option-desc" style={{ marginTop: "4px", display: "block" }}>
                  Controls repeatability. Use -1 for random, positive integer for identical replies. (Recommended: -1)
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Right Column */}
        <div className="settings-column">
          {/* Performance Profile */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <Gauge size={16} />
              Performance Profile
            </div>
            <div className="m3-field-group">
              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">Profile</span>
                </div>
                <div className="m3-segmented-button">
                  {["potato", "balanced", "high", "custom"].map((profile) => (
                    <button
                      key={profile}
                      className={`m3-segment-item ${(pendingTextSettings.performanceProfile || "balanced") === profile ? "active" : ""}`}
                      onClick={() => updateTextSetting("performanceProfile", profile)}
                    >
                      {profile.charAt(0).toUpperCase() + profile.slice(1)}
                    </button>
                  ))}
                </div>
              </div>



              {llmBackends.available?.length > 1 && (
                <div className="m3-slider-group">
                  <div className="m3-slider-header">
                    <span className="m3-slider-label">Text Backend</span>
                  </div>
                  <div className="m3-segmented-button">
                    {llmBackends.available.map((backend) => (
                      <button
                        key={backend.key}
                        className={`m3-segment-item ${(pendingTextSettings.preferredBackend || "auto") === backend.key ? "active" : ""}`}
                        onClick={() => updateTextSetting("preferredBackend", backend.key)}
                      >
                        {backend.key === "cpu" ? "CPU Only" : backend.key.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">CPU Threads</span>
                  <span className="settings-value-badge">{pendingTextSettings.threads || 4}</span>
                </div>
                <input
                  type="range"
                  className="m3-slider"
                  value={pendingTextSettings.threads || 4}
                  onChange={(e) => updateTextSetting("threads", parseInt(e.target.value))}
                  min="1"
                  max={specs?.cpu_cores_logical || 16}
                  style={getSliderStyle(pendingTextSettings.threads || 4, 1, specs?.cpu_cores_logical || 16)}
                />
              </div>

              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">GPU Layers</span>
                  <span className="settings-value-badge">{pendingTextSettings.gpuLayers === -1 ? "All" : pendingTextSettings.gpuLayers}</span>
                </div>
                <input
                  type="range"
                  className="m3-slider"
                  value={pendingTextSettings.gpuLayers === -1 ? 50 : pendingTextSettings.gpuLayers}
                  onChange={(e) => {
                    const val = parseInt(e.target.value);
                    updateTextSetting("gpuLayers", val >= 50 ? -1 : val);
                  }}
                  min="0"
                  max="50"
                  style={getSliderStyle(pendingTextSettings.gpuLayers === -1 ? 50 : pendingTextSettings.gpuLayers, 0, 50)}
                />
                <span className="settings-option-desc">
                  50 = All layers on GPU
                </span>
              </div>

              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">Batch Size</span>
                  <span className="settings-value-badge">{pendingTextSettings.batchSize || 512}</span>
                </div>
                <input
                  type="range"
                  className="m3-slider"
                  value={pendingTextSettings.batchSize || 512}
                  onChange={(e) => updateTextSetting("batchSize", parseInt(e.target.value))}
                  min="64"
                  max="2048"
                  step="64"
                  style={getSliderStyle(pendingTextSettings.batchSize || 512, 64, 2048)}
                />
              </div>

              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">KV Cache</span>
                </div>
                <div className="m3-segmented-button">
                  {["q4_0", "q8_0", "f16"].map((type) => (
                    <button
                      key={type}
                      className={`m3-segment-item ${(pendingTextSettings.cacheTypeK || "q8_0") === type ? "active" : ""}`}
                      onClick={() => {
                        updateTextSetting("cacheTypeK", type);
                        updateTextSetting("cacheTypeV", type);
                      }}
                    >
                      {type.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>

              <div className="m3-slider-group">
                <div className="m3-slider-header">
                  <span className="m3-slider-label">Memory</span>
                </div>
                <PremiumToggle
                  checked={pendingTextSettings.mlock === true}
                  onChange={(val) => updateTextSetting("mlock", val)}
                  label="Lock memory (mlock, prevents OS swapping)"
                  description="Faster but uses more RAM. Disable if model > available RAM."
                />
                
                <PremiumToggle
                  checked={pendingTextSettings.flashAttn !== false}
                  onChange={(val) => updateTextSetting("flashAttn", val)}
                  label="Flash Attention"
                  description="Faster inference, lower memory usage. Disable if model doesn't support it."
                />
                <PremiumToggle
                  checked={pendingTextSettings.cachePrompt !== false}
                  onChange={(val) => updateTextSetting("cachePrompt", val)}
                  label="Cache prompt (faster multi-turn)"
                  description="Caches processed prompt for reuse across chat turns."
                />
              </div>

              {hasPendingChanges && (
                <div className="settings-save-bar" style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "16px 20px",
                  background: "color-mix(in srgb, var(--md-sys-color-primary) 10%, var(--bg-card))",
                  border: "1px solid color-mix(in srgb, var(--md-sys-color-primary) 30%, transparent)",
                  borderRadius: "14px",
                  marginTop: "20px",
                  gap: "16px",
                  flexWrap: "wrap",
                  animation: "fadeIn 0.2s ease",
                  width: "100%",
                  boxSizing: "border-box"
                }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                    <Brain size={18} style={{ color: "var(--md-sys-color-primary)" }} />
                    <div>
                      <div style={{ fontWeight: 600, fontSize: "0.9rem" }}>Unsaved Text Generation Settings</div>
                      <div style={{ fontSize: "0.85rem", opacity: 0.8, marginTop: "2px" }}>
                        {llmStatus.ready
                          ? "Saving will unload the active text model to apply changes."
                          : "Changes will be applied on the next model load."}
                      </div>
                    </div>
                  </div>
                  <button
                    className="m3-btn m3-btn-filled"
                    onClick={handleSaveTextSettings}
                    style={{
                      background: "var(--md-sys-color-primary)",
                      color: "var(--md-sys-color-on-primary)",
                      border: "none",
                      borderRadius: "10px",
                      padding: "10px 18px",
                      fontWeight: 600,
                      fontSize: "0.85rem",
                      cursor: "pointer",
                      boxShadow: "0 2px 8px color-mix(in srgb, var(--md-sys-color-primary) 30%, transparent)",
                    }}
                  >
                    Save & Apply Changes
                  </button>
                </div>
              )}
            </div>
          </div>


        </div>
          </div>
        </div>
      )}
    </>
  );

  // ─── Speech Settings ───
  const renderSpeechSettings = () => {
    const SPEECH_LANGUAGES = [
      { value: "auto", label: "Auto detect" },
      { value: "en", label: "English" },
      { value: "es", label: "Spanish" },
      { value: "fr", label: "French" },
      { value: "de", label: "German" },
      { value: "it", label: "Italian" },
      { value: "pt", label: "Portuguese" },
      { value: "hi", label: "Hindi" },
      { value: "ja", label: "Japanese" },
      { value: "ko", label: "Korean" },
      { value: "zh", label: "Chinese" },
    ];

    return (
      <>
        <SectionHeader 
          icon={Volume2} 
          title="Speech Transcription" 
          count={4}
          color="#10b981"
          isExpanded={expandedSections.speech}
          onToggle={() => toggleSection("speech")}
        />
        
        {expandedSections.speech && (
          <div className="settings-expanded-content">
            <div className="settings-two-column">
              {/* Left Column */}
              <div className="settings-column">
                {/* Speech Parameters */}
                <div className="settings-subsection">
                  <div className="settings-subsection-title">
                    <Volume2 size={16} />
                    Transcription Settings
                  </div>
                  <div className="m3-field-group">
                    <div className="m3-text-field">
                      <label className="m3-text-field-label">Default Backend</label>
                      <select
                        className="m3-input"
                        value={speechSettings.backendPreference || "auto"}
                        onChange={(e) => updateSpeechSetting("backendPreference", e.target.value)}
                      >
                        <option value="auto">Auto - GPU if installed</option>
                        <option value="vulkan">Vulkan GPU</option>
                        <option value="cuda">CUDA GPU</option>
                        <option value="cpu">CPU</option>
                      </select>
                      <span className="settings-option-desc" style={{ marginTop: "4px", display: "block" }}>
                        Auto uses a GPU whisper.cpp backend when its binary exists, then falls back to CPU.
                      </span>
                    </div>

                    <div className="m3-text-field">
                      <label className="m3-text-field-label">Default Language</label>
                      <select 
                        className="m3-input" 
                        value={speechSettings.language || "auto"} 
                        onChange={(e) => updateSpeechSetting("language", e.target.value)}
                      >
                        {SPEECH_LANGUAGES.map((item) => (
                          <option key={item.value} value={item.value}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                      <span className="settings-option-desc" style={{ marginTop: "4px", display: "block" }}>
                        Default language for transcribing audio. (Recommended: Auto detect)
                      </span>
                    </div>

                    <div className="m3-slider-group">
                      <div className="m3-slider-header">
                        <span className="m3-slider-label">CPU Threads</span>
                        <span className="settings-value-badge">{speechSettings.threads || 4}</span>
                      </div>
                      <input
                        type="range"
                        className="m3-slider"
                        value={speechSettings.threads || 4}
                        onChange={(e) => updateSpeechSetting("threads", parseInt(e.target.value))}
                        min="1"
                        max={specs?.cpu_cores_logical || 16}
                        style={getSliderStyle(speechSettings.threads || 4, 1, specs?.cpu_cores_logical || 16)}
                      />
                      <span className="settings-option-desc">
                        Number of threads to allocate for transcription. (Recommended: 4)
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Column */}
              <div className="settings-column">
                {/* Translation options */}
                <div className="settings-subsection">
                  <div className="settings-subsection-title">
                    <Sparkles size={16} />
                    Translation Settings
                  </div>
                  <div className="m3-field-group">
                    <PremiumToggle
                      checked={speechSettings.translate === true}
                      onChange={(val) => updateSpeechSetting("translate", val)}
                      label="Translate to English"
                      description="Auto-translate foreign languages to English during transcription"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </>
    );
  };

  // ─── Appearance Settings ───
  const renderTtsSettings = () => {
    const TTS_VOICES = [
      { value: "af_heart", label: "Heart - Female, US English" },
      { value: "af_bella", label: "Bella - Female, US English" },
      { value: "af_nicole", label: "Nicole - Female, US English" },
      { value: "af_sarah", label: "Sarah - Female, US English" },
      { value: "am_michael", label: "Michael - Male, US English" },
      { value: "am_fenrir", label: "Fenrir - Male, US English" },
      { value: "bf_emma", label: "Emma - Female, UK English" },
      { value: "bm_george", label: "George - Male, UK English" },
    ];

    return (
      <>
        <SectionHeader
          icon={Volume2}
          title="Text to Speech"
          count={2}
          color="#8b5cf6"
          isExpanded={expandedSections.tts}
          onToggle={() => toggleSection("tts")}
        />

        {expandedSections.tts && (
          <div className="settings-expanded-content">
            <div className="settings-two-column">
              <div className="settings-column">
                <div className="settings-subsection">
                  <div className="settings-subsection-title">
                    <Volume2 size={16} />
                    Voice Defaults
                  </div>
                  <div className="m3-field-group">
                    <div className="m3-text-field">
                      <label className="m3-text-field-label">Default Voice</label>
                      <select
                        className="m3-input"
                        value={ttsSettings?.voice || "af_heart"}
                        onChange={(e) => updateTtsSetting("voice", e.target.value)}
                      >
                        {TTS_VOICES.map((item) => (
                          <option key={item.value} value={item.value}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                      <span className="settings-option-desc" style={{ marginTop: "4px", display: "block" }}>
                        Default voice for generated TTS WAV files.
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="settings-column">
                <div className="settings-subsection">
                  <div className="settings-subsection-title">
                    <Gauge size={16} />
                    Speech Timing
                  </div>
                  <div className="m3-slider-group">
                    <div className="m3-slider-header">
                      <span className="m3-slider-label">Speed</span>
                      <span className="settings-value-badge">{(ttsSettings?.speed || 1).toFixed(2)}x</span>
                    </div>
                    <input
                      type="range"
                      className="m3-slider"
                      value={ttsSettings?.speed || 1}
                      onChange={(e) => updateTtsSetting("speed", parseFloat(e.target.value))}
                      min="0.5"
                      max="2"
                      step="0.05"
                      style={getSliderStyle(ttsSettings?.speed || 1, 0.5, 2)}
                    />
                    <span className="settings-option-desc">
                      1.00x is natural speed. Lower values are slower, higher values are faster.
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </>
    );
  };

  const renderVideoSettings = () => (
    <>
      <SectionHeader
        icon={Film}
        title="Video Generation Settings"
        count={4}
        color="#ef4444"
        isExpanded={expandedSections.video}
        onToggle={() => toggleSection("video")}
      />
      {expandedSections.video && (
        <div className="settings-expanded-content">
          <div className="settings-two-column">
            <div className="settings-column">
              {/* Hardware & Acceleration */}
              <div className="settings-subsection">
                <div className="settings-subsection-title">
                  <Monitor size={16} />
                  Hardware & Acceleration
                </div>
                <div className="m3-field-group">
                  <div className="m3-slider-group">
                    <div className="m3-slider-header">
                      <span className="m3-slider-label">Processing Hardware</span>
                    </div>
                    <div className="m3-segmented-button" style={{ flexWrap: "wrap" }}>
                      {[
                        { id: "auto", label: "Auto", desc: "Let system decide" },
                        { id: "gpu", label: "GPU", desc: "CUDA / Vulkan" },
                        { id: "cpu", label: "CPU", desc: "Fallback, slower" },
                        { id: "npu", label: "NPU", desc: "OpenVINO NPU" },
                      ].map((h) => (
                        <button
                          key={h.id}
                          className={`m3-segment-item ${(vid.hardware || "auto") === h.id ? "active" : ""}`}
                          onClick={() => updateVideoSetting("hardware", h.id)}
                          style={{ flex: "1 1 auto", minWidth: "70px" }}
                          title={h.desc}
                        >{h.label}</button>
                      ))}
                    </div>
                  </div>
                  <PremiumToggle
                    checked={vid.vaeTiling !== false}
                    onChange={(v) => updateVideoSetting("vaeTiling", v)}
                    label="Load VAE in small chunks"
                    description="Prevents crashes on limited memory systems"
                  />
                </div>
              </div>
            </div>

            <div className="settings-column">
              {/* Performance Profile */}
              <div className="settings-subsection">
                <div className="settings-subsection-title">
                  <Gauge size={16} />
                  Performance Profile
                </div>
                <div className="m3-field-group">
                  <div className="m3-segmented-button">
                    {["potato", "balanced", "high", "custom"].map((p) => (
                      <button
                        key={p}
                        className={`m3-segment-item ${(vid.performanceProfile || "balanced") === p ? "active" : ""}`}
                        onClick={() => updateVideoSetting("performanceProfile", p)}
                      >{p.charAt(0).toUpperCase() + p.slice(1)}</button>
                    ))}
                  </div>
                  <span className="settings-option-desc">
                    {vid.performanceProfile === "potato" && "For very slow systems — generates slowly but never crashes"}
                    {vid.performanceProfile === "balanced" && "Default — moderate quality and speed"}
                    {vid.performanceProfile === "high" && "Max quality — requires powerful GPU"}
                    {vid.performanceProfile === "custom" && "Manually tune every parameter below"}
                  </span>
                </div>
              </div>

              {/* Memory Optimizations */}
              <div className="settings-subsection">
                <div className="settings-subsection-title">
                  <SlidersHorizontal size={16} />
                  Memory Optimizations
                </div>
                <div className="m3-field-group">
                  <PremiumToggle
                    checked={vid.vaeOnCpu === true}
                    onChange={(v) => updateVideoSetting("vaeOnCpu", v)}
                    label="VAE on CPU"
                    description="Run VAE decoder on CPU if GPU runs out of memory"
                  />
                  <PremiumToggle
                    checked={vid.useFlashAttn !== false}
                    onChange={(v) => updateVideoSetting("useFlashAttn", v)}
                    label="Flash Attention"
                    description="Faster attention with less VRAM usage"
                  />
                </div>
              </div>

              {/* Output Settings */}
              <div className="settings-subsection">
                <div className="settings-subsection-title">
                  <Sliders size={16} />
                  Output Settings
                </div>
                <div className="m3-field-group">
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                    <div className="m3-text-field">
                      <label className="m3-text-field-label">Width</label>
                      <input type="number" className="m3-input" value={vid.width} onChange={(e) => updateVideoSetting("width", Number(e.target.value))} min={64} step={32} />
                    </div>
                    <div className="m3-text-field">
                      <label className="m3-text-field-label">Height</label>
                      <input type="number" className="m3-input" value={vid.height} onChange={(e) => updateVideoSetting("height", Number(e.target.value))} min={64} step={32} />
                    </div>
                  </div>
                  <div className="m3-slider-group">
                    <div className="m3-slider-header">
                      <span className="m3-slider-label">Frames</span>
                      <span className="settings-value-badge">{vid.frameCount}</span>
                    </div>
                    <input type="range" className="m3-slider" value={vid.frameCount} onChange={(e) => updateVideoSetting("frameCount", Number(e.target.value))} min={9} max={97} step={8} />
                  </div>
                  <div className="m3-slider-group">
                    <div className="m3-slider-header">
                      <span className="m3-slider-label">FPS</span>
                      <span className="settings-value-badge">{vid.fps}</span>
                    </div>
                    <input type="range" className="m3-slider" value={vid.fps} onChange={(e) => updateVideoSetting("fps", Number(e.target.value))} min={8} max={30} step={2} />
                  </div>
                  <div className="m3-slider-group">
                    <div className="m3-slider-header">
                      <span className="m3-slider-label">Steps</span>
                      <span className="settings-value-badge">{vid.steps}</span>
                    </div>
                    <input type="range" className="m3-slider" value={vid.steps} onChange={(e) => updateVideoSetting("steps", Number(e.target.value))} min={10} max={50} />
                  </div>
                  <div className="m3-slider-group">
                    <div className="m3-slider-header">
                      <span className="m3-slider-label">CFG Scale</span>
                      <span className="settings-value-badge">{vid.cfgScale}</span>
                    </div>
                    <input type="range" className="m3-slider" value={vid.cfgScale} onChange={(e) => updateVideoSetting("cfgScale", Number(e.target.value))} min={1} max={15} step={0.5} />
                  </div>
                  <div className="m3-text-field">
                    <label className="m3-text-field-label">Seed</label>
                    <div style={{ display: "flex", gap: 8 }}>
                      <input type="number" className="m3-input" value={vid.seed} onChange={(e) => updateVideoSetting("seed", Number(e.target.value))} style={{ flex: 1 }} />
                      <button className="m3-btn m3-btn-tonal" onClick={() => updateVideoSetting("seed", -1)}>Random</button>
                    </div>
                  </div>
                  <div className="m3-text-field">
                    <label className="m3-text-field-label">Sampler</label>
                    <select className="m3-input" value={vid.sampler} onChange={(e) => updateVideoSetting("sampler", e.target.value)}>
                      {["euler","euler_a","heun","dpm2","dpm++2s_a","dpm++2m","dpm++2mv2","ipndm","ipndm_v","lcm","ddim_trailing","tcd","res_multistep","res_2s","er_sde","euler_cfg_pp","euler_a_cfg_pp","euler_ge","dpm++2m_sde","dpm++2m_sde_bt","lms"].map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                  <div className="m3-text-field">
                    <label className="m3-text-field-label">Scheduler</label>
                    <select className="m3-input" value={vid.scheduler || "auto"} onChange={(e) => updateVideoSetting("scheduler", e.target.value)}>
                      {["auto","discrete","karras","exponential","ays","gits","sgm_uniform","simple","smoothstep","kl_optimal","lcm","bong_tangent","ltx2","logit_normal","flux2","flux","beta","llada_image"].map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );

  // ─── Video Scraper Settings ───
  const vAllProviders = vScraperSources?.sources || [];
  const vNormalProviders = vAllProviders.filter((s) => s.category === "normal");
  const vUncensoredProviders = vAllProviders.filter((s) => s.category === "uncensored");

  const renderVProviderCard = (src) => {
    const cfg = vScraperSettings.providers?.[src.id] || { enabled: true, weight: Math.round(100 / (vScraperSources?.sources?.length || 1)) };
    const enabled = cfg.enabled !== false;
    const weight = cfg.weight ?? Math.round(100 / (vScraperSources?.sources?.length || 1));
    return (
      <div key={src.id} style={{
        display:"flex", alignItems:"center", gap:"10px", padding:"8px 12px",
        borderRadius:"8px", background:"var(--md-sys-color-surface-variant)",
        opacity: enabled ? 1 : 0.5, transition:"opacity 0.15s",
      }}>
        <button
          onClick={() => toggleVProvider(src.id)}
          style={{
            width:"36px", height:"20px", borderRadius:"10px", border:"none", cursor:"pointer", position:"relative",
            background: enabled ? "var(--md-sys-color-primary)" : "var(--md-sys-color-outline)",
            transition:"background 0.2s", flexShrink:0,
          }}
        >
          <div style={{
            width:"16px", height:"16px", borderRadius:"50%", background:"#fff", position:"absolute", top:"2px",
            left: enabled ? "18px" : "2px", transition:"left 0.2s",
          }} />
        </button>
        <div style={{ flex:1, minWidth:0 }}>
          <div style={{ fontSize:"0.78rem", fontWeight:600, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
            {src.name}
          </div>
        </div>
        <div style={{ display:"flex", alignItems:"center", gap:"6px", flexShrink:0 }}>
          <input
            type="range" min="0" max="100" value={weight}
            onChange={(e) => setVProviderWeight(src.id, Number(e.target.value))}
            style={{ width:"60px", accentColor:"var(--md-sys-color-primary)" }}
            disabled={!enabled}
            title={`Weight: ${weight}%`}
          />
          <span style={{ fontSize:"0.65rem", opacity:0.6, minWidth:"28px", textAlign:"right" }}>{weight}%</span>
        </div>
      </div>
    );
  };

  const renderVideoScraperSettings = () => (
    <>
      <SectionHeader
        icon={Film}
        title="Video Scraper Providers"
        count={(vNormalProviders.length + vUncensoredProviders.length + (vScraperSettings.customProviders?.length || 0))}
        color="#ef4444"
        isExpanded={expandedSections.videoScraper}
        onToggle={() => toggleSection("videoScraper")}
      />
      {expandedSections.videoScraper && (
        <div className="settings-expanded-content">
          {/* Normal Providers */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <Film size={16} />
              Normal Providers ({vNormalProviders.length})
            </div>
            <div style={{ display:"flex", flexDirection:"column", gap:"6px" }}>
              {vNormalProviders.map(renderVProviderCard)}
              {vNormalProviders.length === 0 && (
                <div style={{ fontSize:"0.78rem", opacity:0.5, padding:"8px" }}>No normal providers available.</div>
              )}
            </div>
          </div>
          {/* Uncensored Providers */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <Film size={16} />
              Uncensored Providers ({vUncensoredProviders.length})
            </div>
            <div style={{ display:"flex", flexDirection:"column", gap:"6px" }}>
              {vUncensoredProviders.map(renderVProviderCard)}
              {vUncensoredProviders.length === 0 && (
                <div style={{ fontSize:"0.78rem", opacity:0.5, padding:"8px" }}>No uncensored providers available.</div>
              )}
            </div>
          </div>
          {/* Custom Providers */}
          <div className="settings-subsection">
            <div className="settings-subsection-title">
              <Plus size={16} />
              Custom Providers ({(vScraperSettings.customProviders || []).length})
            </div>
            <div style={{ display:"flex", flexDirection:"column", gap:"6px" }}>
              {(vScraperSettings.customProviders || []).map((cp) => (
                <div key={cp.id} style={{
                  display:"flex", alignItems:"center", gap:"10px", padding:"8px 12px",
                  borderRadius:"8px", background:"var(--md-sys-color-surface-variant)",
                }}>
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ fontSize:"0.78rem", fontWeight:600, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                      {cp.name}
                    </div>
                    <div style={{ fontSize:"0.65rem", opacity:0.5, overflow:"hidden", textOverflow:"ellipsis", whiteSpace:"nowrap" }}>
                      {cp.url}
                    </div>
                    <span style={{
                      fontSize:"0.6rem", padding:"1px 6px", borderRadius:"999px",
                      background: cp.category === "uncensored" ? "rgba(239,68,68,0.15)" : "rgba(59,130,246,0.15)",
                      color: cp.category === "uncensored" ? "#ef4444" : "#3b82f6",
                      fontWeight:600,
                    }}>{cp.category}</span>
                  </div>
                  <button
                    onClick={() => removeVCustomProvider(cp.id)}
                    style={{
                      background:"none", border:"none", cursor:"pointer", color:"var(--md-sys-color-error)",
                      padding:"4px", borderRadius:"4px",
                    }}
                    title="Remove custom provider"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
              {/* Add new custom provider form */}
              <div style={{
                display:"flex", flexDirection:"column", gap:"6px", padding:"10px 12px",
                borderRadius:"8px", border:"1px dashed var(--border-color)",
              }}>
                <div style={{ fontSize:"0.72rem", fontWeight:600, opacity:0.7, marginBottom:"2px" }}>Add Custom Provider</div>
                <div style={{ display:"flex", gap:"6px" }}>
                  <input
                    className="m3-input"
                    type="text"
                    placeholder="Name (e.g. My Video Source)"
                    value={newVCustomName}
                    onChange={(e) => setNewVCustomName(e.target.value)}
                    style={{ flex:1, height:"32px", fontSize:"0.75rem" }}
                  />
                  <select
                    className="m3-input"
                    value={newVCustomCategory}
                    onChange={(e) => setNewVCustomCategory(e.target.value)}
                    style={{ width:"100px", height:"32px", fontSize:"0.75rem" }}
                  >
                    <option value="normal">Normal</option>
                    <option value="uncensored">Uncensored</option>
                  </select>
                </div>
                <div style={{ display:"flex", gap:"6px" }}>
                  <input
                    className="m3-input"
                    type="text"
                    placeholder="Search URL (use {q} for query placeholder)"
                    value={newVCustomUrl}
                    onChange={(e) => setNewVCustomUrl(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && addVCustomProvider()}
                    style={{ flex:1, height:"32px", fontSize:"0.75rem" }}
                  />
                  <button
                    className="m3-btn m3-btn-filled"
                    onClick={addVCustomProvider}
                    disabled={!newVCustomUrl.trim()}
                    style={{ height:"32px", padding:"0 12px", fontSize:"0.72rem", flexShrink:0 }}
                  >
                    <Plus size={12} /> Add
                  </button>
                </div>
                <div style={{ fontSize:"0.62rem", opacity:0.4 }}>
                  Tip: Use {"{q}"} in the URL as a query placeholder. Example: https://example.com/videos/search?q={"{q}"}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );

  const renderAppearanceSettings = () => (
    <>
      <SectionHeader 
        icon={Palette} 
        title="Appearance & Themes" 
        count={2}
        color="var(--md-sys-color-primary)"
        isExpanded={expandedSections.appearance}
        onToggle={() => toggleSection("appearance")}
      />
      
      {expandedSections.appearance && (
        <div className="settings-expanded-content">
          <div className="settings-subsection">
            {/* Color Themes Sub-section */}
            <div className="settings-subsection-title">
              <Palette size={16} />
              Color Themes
            </div>
            <div style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
              gap: "14px",
              marginTop: "14px"
            }}>
              {THEMES.map((t) => {
                const isActive = theme === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => setTheme(t.id)}
                    className={`theme-card-btn ${isActive ? "active" : ""}`}
                    style={{
                      background: t.bg,
                      color: t.type === "dark" ? "#f4f4f5" : "#0f172a",
                      border: isActive ? "2px solid var(--md-sys-color-primary)" : "1px solid var(--border-color)",
                      borderRadius: "14px",
                      padding: "18px",
                      textAlign: "left",
                      cursor: "pointer",
                      position: "relative",
                      display: "flex",
                      flexDirection: "column",
                      gap: "14px",
                      boxShadow: isActive ? "0 4px 16px color-mix(in srgb, var(--md-sys-color-primary) 25%, transparent)" : "none",
                      transition: "all 0.25s ease",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
                      <span style={{ fontWeight: 700, fontSize: "0.88rem", letterSpacing: "-0.01em" }}>{t.name}</span>
                      {isActive && (
                        <div style={{
                          background: "linear-gradient(135deg, var(--md-sys-color-primary), var(--md-sys-color-secondary))",
                          color: "var(--md-sys-color-on-primary)",
                          borderRadius: "50%",
                          width: "22px",
                          height: "22px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          boxShadow: "0 2px 6px color-mix(in srgb, var(--md-sys-color-primary) 40%, transparent)"
                        }}>
                          <Check size={13} strokeWidth={3} />
                        </div>
                      )}
                    </div>
                    
                    {/* Preview circles for primary and secondary colors */}
                    <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                      <div style={{ width: "26px", height: "26px", borderRadius: "50%", background: t.primary, border: "2px solid rgba(255,255,255,0.25)", boxShadow: "0 2px 6px rgba(0,0,0,0.15)" }} title="Primary" />
                      <div style={{ width: "26px", height: "26px", borderRadius: "50%", background: t.secondary, border: "2px solid rgba(255,255,255,0.25)", boxShadow: "0 2px 6px rgba(0,0,0,0.15)" }} title="Secondary" />
                      <div style={{ width: "26px", height: "26px", borderRadius: "50%", background: t.bg, border: "1.5px solid rgba(0,0,0,0.12)", boxShadow: "inset 0 2px 4px rgba(0,0,0,0.06)" }} title="Background" />
                      <span style={{ marginLeft: "auto", fontSize: "0.7rem", opacity: 0.6, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em" }}>
                        {t.type}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Divider separating sub-sections inside the single card */}
            <div style={{
              height: "1px",
              background: "var(--border-color)",
              margin: "24px 0"
            }} />

            {/* Text & Interface Size Sub-section */}
            <div className="settings-subsection-title">
              <Type size={16} />
              Text & Interface Size
            </div>
            <div className="m3-slider-group" style={{ maxWidth: "480px", marginTop: "14px" }}>
              <div className="m3-slider-header">
                <span className="m3-slider-label">Font Size</span>
                <span className="settings-value-badge">{fontSize || 16}px</span>
              </div>
              <input
                type="range"
                className="m3-slider"
                value={fontSize || 16}
                onChange={(e) => setFontSize(parseInt(e.target.value))}
                min="12"
                max="24"
                step="1"
                style={getSliderStyle(fontSize || 16, 12, 24)}
              />
              <span className="settings-option-desc">
                Adjusts the global font size of the application text, including chat replies and settings labels. Default is 16px.
              </span>
            </div>
          </div>
        </div>
      )}
    </>
  );

  const renderBackendUpdateSection = () => {
    const rows = Array.isArray(backendUpdate.results?.results) ? backendUpdate.results.results : [];
    const statusMeta = {
      updated: { label: "Updated", color: "#3fb950", bg: "rgba(63,185,80,0.12)" },
      "up-to-date": { label: "Up to date", color: "#8b949e", bg: "rgba(139,148,158,0.12)" },
      available: { label: "Update available", color: "#d29922", bg: "rgba(210,153,34,0.14)" },
      updateAvailable: { label: "Update available", color: "#d29922", bg: "rgba(210,153,34,0.14)" },
      attention: { label: "No matching build", color: "#d29922", bg: "rgba(210,153,34,0.14)" },
      "no-asset": { label: "No matching build", color: "#d29922", bg: "rgba(210,153,34,0.14)" },
      error: { label: "Failed", color: "#f85149", bg: "rgba(248,81,73,0.12)" },
    };

    return (
      <CollapsibleCard
        title="Backend Updates"
        icon={RefreshCw}
        id="backend-update"
        subtitle="Check llama.cpp, stable-diffusion.cpp, audio.cpp and whisper.cpp for newer builds and install them"
        defaultExpanded={false}
      >
        <div style={{ fontSize: "0.85rem", color: "var(--md-sys-color-on-surface-variant)", marginBottom: "16px", lineHeight: 1.6 }}>
          Downloads the official build that matches each installed backend, replaces the old files and keeps a backup under
          <code style={{ margin: "0 4px", fontSize: "0.78rem" }}>app/portable/backup/backend-updates</code>.
          A running backend keeps using its current build until you restart it.
        </div>

        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center" }}>
          <button
            className="m3-btn m3-btn-filled"
            onClick={runBackendUpdate}
            disabled={backendUpdate.active || backendUpdate.checking}
            style={{ height: "36px", minWidth: "210px", justifyContent: "center" }}
          >
            {backendUpdate.active ? (
              <><Loader2 size={14} className="spin" /> Checking and installing updates…</>
            ) : (
              <><DownloadCloud size={14} /> Check for updates &amp; install</>
            )}
          </button>
          <button
            className="m3-btn m3-btn-outlined"
            onClick={checkBackendVersions}
            disabled={backendUpdate.active || backendUpdate.checking}
            style={{ height: "36px" }}
          >
            {backendUpdate.checking
              ? <><Loader2 size={14} className="spin" /> Checking versions…</>
              : <><RefreshCw size={14} /> Check versions only</>}
          </button>
          {backendUpdate.results?.checkedAt && (
            <span style={{ fontSize: "0.75rem", color: "var(--md-sys-color-outline)" }}>
              Checked {new Date(backendUpdate.results.checkedAt).toLocaleTimeString()}
            </span>
          )}
        </div>

        {backendUpdate.error && (
          <div style={{
            marginTop: "14px", fontSize: "0.8rem", padding: "10px 12px", borderRadius: "10px",
            background: "rgba(248,81,73,0.1)", color: "#f85149", border: "1px solid rgba(248,81,73,0.25)",
          }}>
            {backendUpdate.error}
          </div>
        )}

        {rows.length > 0 && (
          <div style={{ display: "grid", gap: "8px", marginTop: "16px" }}>
            {rows.map((row) => {
              const meta = statusMeta[row.status] || statusMeta["up-to-date"];
              const targetErrors = (row.targets || []).filter((target) => target.error);
              return (
                <div
                  key={row.id}
                  style={{
                    display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap",
                    padding: "10px 14px", borderRadius: "10px",
                    background: "var(--md-sys-color-surface)",
                    border: "1px solid var(--md-sys-color-outline-variant)",
                  }}
                >
                  <div style={{ flex: "1 1 170px", minWidth: 0 }}>
                    <div style={{ fontSize: "0.84rem", fontWeight: 600, color: "var(--md-sys-color-on-surface)" }}>{row.label}</div>
                    <div style={{ fontSize: "0.72rem", color: "var(--md-sys-color-outline)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {row.installed && row.installed !== "unknown" ? row.installed : "installed build"}
                      {row.latest && row.status !== "up-to-date" ? ` → ${row.latest}` : ""}
                    </div>
                  </div>
                  {(row.targets || []).length > 0 && (
                    <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
                      {(row.targets || []).map((target) => (
                        <span key={target.variant} style={{
                          fontSize: "0.68rem", padding: "2px 7px", borderRadius: "999px",
                          background: "var(--md-sys-color-surface-variant)",
                          color: "var(--md-sys-color-on-surface-variant)",
                        }}>{target.variant}</span>
                      ))}
                    </div>
                  )}
                  <span style={{
                    fontSize: "0.7rem", fontWeight: 600, padding: "3px 9px", borderRadius: "999px",
                    color: meta.color, background: meta.bg, whiteSpace: "nowrap",
                  }}>{meta.label}</span>
                  {(targetErrors.length > 0 || row.error) && (
                    <div style={{
                      flexBasis: "100%", fontSize: "0.72rem",
                      color: row.status === "error" ? "#f85149" : "#d29922",
                    }}>
                      {targetErrors.length > 0 ? targetErrors[0].error : row.error}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {rows.some((row) => row.restartRequired || (row.targets || []).some((target) => target.restartRequired)) && (
          <div style={{
            marginTop: "12px", display: "flex", alignItems: "center", gap: "8px",
            fontSize: "0.78rem", color: "var(--md-sys-color-on-surface-variant)",
            padding: "10px 12px", borderRadius: "10px",
            background: "rgba(210,153,34,0.1)", border: "1px solid rgba(210,153,34,0.25)",
          }}>
            <Info size={14} style={{ flexShrink: 0 }} />
            New builds are installed. Restart the matching backend (or the app) to load them.
          </div>
        )}
      </CollapsibleCard>
    );
  };

  return (
    <div className="workspace-area">
      {/* Page Header */}
      <div className="workspace-title-section">
        <h2 className="workspace-title">Settings & Parameters</h2>
        <p className="workspace-subtitle">
          Configure your AI models and keep llama.cpp, stable-diffusion.cpp, audio.cpp and other backends up to date.
        </p>
      </div>


      {/* Appearance & Themes Section */}
      {renderAppearanceSettings()}

      {/* Image Settings Section */}
      {renderImageSettings()}

      {/* Image Scraper Providers Section */}
      {renderImageScraperSettings()}

      {/* Video Settings Section */}
      {renderVideoSettings()}

      {/* Video Scraper Providers Section */}
      {renderVideoScraperSettings()}

      {/* Text Settings Section */}
      {renderTextSettings()}

      {/* Speech Settings Section */}
      {renderSpeechSettings()}

      {/* Text to Speech Settings Section */}
      {renderTtsSettings()}

      {/* Backend Update Section */}
      {renderBackendUpdateSection()}
    </div>
  );
}

export default memo(Settings);
