import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Download, Languages, LoaderCircle, Mic, Play, RefreshCw, Smile, Square, Trash2, Upload, Volume2 } from "lucide-react";
import AudioPlayer from "./AudioPlayer";
import {
  getSpeechStatus,
  startSpeech,
  transcribeSpeech,
  getTtsStatus,
  listTtsModels,
  listTtsVoices,
  speakTts,
  startTts,
  stopTts,
  saveTtsVoiceText,
  uploadTtsVoice,
  deleteTtsVoice,
  deleteTtsOutput,
  getBackendOptions,
  listTtsBackends,
  getTtsBackendProgress,
} from "../services/api";

export default function TextToSpeech({
  showAlert,
  showConfirm,
  selectedOutput,
  outputs = [],
  onOutputsChanged,
  ttsSettings,
  setTtsSettings,
  onNavigate,
}) {
  const [status, setStatus] = useState({ ready: false, running: false, runtimeInstalled: false, settings: {}, voices: [] });
  const [models, setModels] = useState([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [text, setText] = useState("Hello from Local AI Studio text to speech.");
  const [isLoadingModel, setIsLoadingModel] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isBrowserFallback, setIsBrowserFallback] = useState(false);
  const [output, setOutput] = useState(null);
  const abortRef = useRef(null);

  const [voiceGroups, setVoiceGroups] = useState({ defaults: [], cloned: [] });
  const customVoices = voiceGroups.cloned;
  const [isUploading, setIsUploading] = useState(false);
  const [isAutoTranscribing, setIsAutoTranscribing] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [previewElapsed, setPreviewElapsed] = useState(0);
  const [previewUrl, setPreviewUrl] = useState(null);
  const [previewLabel, setPreviewLabel] = useState("");
  const previewKeyRef = useRef("");
  const [isRecording, setIsRecording] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const fileInputRef = useRef(null);

  const [backendOpts, setBackendOpts] = useState(null);
  const [computeBackends, setComputeBackends] = useState([]);
  const [backendInstall, setBackendInstall] = useState(null);

  const deviceOptions = useMemo(() => {
    if (status?.devices && Object.keys(status.devices).length > 0) {
      return Object.entries(status.devices)
        .filter(([_, info]) => info.available)
        .map(([key, info]) => ({ value: key, label: info.description || info.name || key }));
    }
    const opts = [{ value: "cpu", label: "CPU (all cores)" }];
    if (status.backendOptions?.vulkan) opts.push({ value: "vulkan", label: "Vulkan GPU" });
    if (status.backendOptions?.cuda) opts.push({ value: "cuda", label: "CUDA GPU" });
    return opts;
  }, [status?.devices, status.backendOptions]);

  useEffect(() => {
    getBackendOptions().then(setBackendOpts).catch(() => {});
  }, []);

  const installedModels = useMemo(() => models.filter((model) => model.installed && !model.helper), [models]);
  const engineFeatures = useMemo(() => {
    if (!selectedModel) return status.engineFeatures || null;
    const m = models.find((x) => x.filename === selectedModel || x.id === selectedModel);
    return m?.features || status.engineFeatures || null;
  }, [selectedModel, models, status.engineFeatures]);

  const isPresetEngine = !!(engineFeatures?.presetVoices || (engineFeatures && engineFeatures.customVoice === false));
  const isCloningEngine = engineFeatures ? (engineFeatures.customVoice !== false && (engineFeatures.voiceCloning ?? true)) : true;
  // Cloning models read the transcript of the reference clip. Families that
  // reject the field (ZONOS) still show it, but optional and never sent.
  const refTextSupported = engineFeatures ? engineFeatures.supportsReferenceText !== false : true;
  const refTextEnabled = isCloningEngine;
  const refTextRequired = isCloningEngine && refTextSupported;
  const languages = engineFeatures?.languages || [];
  const emotions = engineFeatures?.emotions || [];
  const engineParams = engineFeatures?.params || [];

  const defaultVoices = useMemo(() => {
    const seen = new Set();
    const list = [];
    for (const voice of voiceGroups.defaults || []) {
      if (!voice.id || seen.has(voice.id)) continue;
      seen.add(voice.id);
      list.push({
        id: voice.id,
        name: voice.name || voice.id,
        language: voice.language || "multi",
        gender: voice.gender || "Preset",
        url: voice.url || null,
        isDefault: true,
        isPreset: voice.kind === "preset",
        isAudio: voice.kind === "reference",
        referenceText: voice.referenceText || "",
      });
    }
    if (!list.length && isPresetEngine) {
      list.push({ id: "default", name: "Default voice", language: "multi", gender: "Preset", isDefault: true, isPreset: true });
    }
    return list;
  }, [voiceGroups.defaults, isPresetEngine]);

  const clonedVoices = useMemo(() => {
    if (!isCloningEngine) return [];
    const seen = new Set();
    const list = [];
    for (const voice of voiceGroups.cloned || []) {
      const filename = voice.filename || voice.id;
      if (!filename || seen.has(filename)) continue;
      seen.add(filename);
      list.push({
        id: filename,
        name: (voice.name || filename).replace(/\.(wav|mp3|ogg|flac|bin)$/i, ""),
        language: voice.language || "custom",
        gender: voice.gender || "Custom",
        url: voice.url || `/tts-voices/tts-cloned-voices/${encodeURIComponent(filename)}`,
        isCustom: true,
        isAudio: /\.(wav|mp3|ogg|flac)$/i.test(filename),
        referenceText: voice.referenceText || "",
      });
    }
    return list;
  }, [voiceGroups.cloned, isCloningEngine]);

  const voices = useMemo(() => [...defaultVoices, ...clonedVoices], [defaultVoices, clonedVoices]);
  const presetVoices = defaultVoices;
  const selectedVoice = ttsSettings?.voice || "default";
  const speed = ttsSettings?.speed || 1;

  const updateTtsSetting = (key, value) => {
    setTtsSettings((prev) => ({ ...prev, [key]: value }));
  };

  // Each voice remembers its own reference transcript. Changing the voice
  // loads that text; editing the text does not change any other voice.
  const lastVoiceRef = useRef("");
  useEffect(() => {
    if (lastVoiceRef.current === selectedVoice) return;
    lastVoiceRef.current = selectedVoice;
    const voice = voices.find((item) => item.id === selectedVoice);
    updateTtsSetting("ref_text", voice?.referenceText || "");
  }, [selectedVoice, voices]);

  useEffect(() => {
    if (!isPresetEngine || !presetVoices.length) return;
    if (!presetVoices.some((voice) => voice.id === ttsSettings?.voice)) {
      updateTtsSetting("voice", presetVoices[0].id);
    }
  }, [isPresetEngine, presetVoices, ttsSettings?.voice]);

  const paramValue = (key, fallback) => {
    const v = ttsSettings?.[key];
    return v === undefined || v === null || v === "" ? fallback : v;
  };

  useEffect(() => {
    if (!engineFeatures) return;
    const allowed = isPresetEngine
      ? new Set(presetVoices.map((v) => v.id))
      : new Set(["default", ...voices.map((v) => v.id)]);
    if (ttsSettings?.voice && !allowed.has(ttsSettings.voice)) {
      updateTtsSetting("voice", isPresetEngine ? (presetVoices[0]?.id || "default") : "default");
    }
  }, [engineFeatures, isPresetEngine, presetVoices, voices, ttsSettings?.voice]);

  const voiceIds = useMemo(() => new Set(voices.map((v) => v.id)), [voices]);
  useEffect(() => {
    if (isPresetEngine) return;
    if (!clonedVoices.length && !ttsSettings?.voice) return;
    if (ttsSettings?.voice && ttsSettings.voice !== "default" && !voiceIds.has(ttsSettings.voice)) {
      updateTtsSetting("voice", "default");
    }
  }, [voiceIds, ttsSettings?.voice, clonedVoices.length]);

  const refreshVoices = useCallback(async (model) => {
    try {
      const result = await listTtsVoices(model || "");
      setVoiceGroups({ defaults: result.defaults || [], cloned: result.cloned || [] });
    } catch (_) {}
  }, []);

  const refreshBackends = useCallback(async () => {
    try {
      setComputeBackends(await listTtsBackends());
    } catch (_) {}
  }, []);

  const refresh = useCallback(async () => {
    refreshBackends();
    const [nextStatus, nextModels] = await Promise.all([getTtsStatus(), listTtsModels()]);
    setStatus(nextStatus);
    setModels(nextModels);
    setSelectedModel((current) => {
      const installed = nextModels.filter((model) => model.installed);
      if (current && installed.some((model) => model.filename === current || model.id === current)) return current;
      const active = nextStatus.settings?.model;
      if (active && installed.some((model) => model.filename === active)) return active;
      const preferred = ttsSettings?.model;
      if (preferred && installed.some((model) => model.filename === preferred)) return preferred;
      return installed.find((model) => model.recommended)?.filename || installed[0]?.filename || "";
    });
  }, [ttsSettings?.model, refreshBackends]);

  const [generationElapsed, setGenerationElapsed] = useState(null);
  const genStartRef = useRef(null);

  useEffect(() => {
    refresh().catch(() => {});
    refreshVoices(selectedModel);
    const interval = setInterval(() => {
      refresh().catch(() => {});
      refreshVoices(selectedModel);
    }, (isGenerating || isLoadingModel) ? 400 : 5000);
    return () => clearInterval(interval);
  }, [refresh, showAlert, refreshVoices, isGenerating, isLoadingModel, selectedModel]);

  useEffect(() => {
    if (!selectedModel) return;
    refreshVoices(selectedModel);
  }, [selectedModel, refreshVoices]);

  /* Reload the model list at once after an import, download or delete. */
  useEffect(() => {
    const onModelsChanged = () => {
      refresh().catch(() => {});
      refreshVoices(selectedModel);
    };
    window.addEventListener("localai-models-changed", onModelsChanged);
    return () => window.removeEventListener("localai-models-changed", onModelsChanged);
  }, [refresh, refreshVoices, selectedModel]);

  useEffect(() => {
    if (!selectedOutput) return;
    setOutput(selectedOutput);
    setText(selectedOutput.text || "");
    if (selectedOutput.voice) updateTtsSetting("voice", selectedOutput.voice);
    if (selectedOutput.speed) updateTtsSetting("speed", selectedOutput.speed);
    if (selectedOutput.model) setSelectedModel(selectedOutput.model);
  }, [selectedOutput]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const handleLoadModel = async () => {
    if (!selectedModel) return;
    setIsLoadingModel(true);
    setGenerationElapsed(null);
    try {
      const { family: _previousFamily, task: _previousTask, ...loadOptions } = buildTtsOptions();
      await startTts(selectedModel, loadOptions);
      updateTtsSetting("model", selectedModel);
      await refresh();
    } catch (err) {
      showAlert?.({ title: "TTS Model Load Failed", message: err.message || String(err), danger: true });
    } finally {
      setIsLoadingModel(false);
    }
  };

  const handleStop = async () => {
    try {
      await stopTts();
      await refresh();
    } catch (err) {
      showAlert?.({ title: "Stop TTS Failed", message: err.message || String(err), danger: true });
    }
  };

  const buildTtsOptions = useCallback(() => {
    const opts = {
      voice: selectedVoice,
      speed,
      device: ttsSettings?.device || "cpu",
      family: engineFeatures?.family && engineFeatures.family !== "auto" ? engineFeatures.family : undefined,
      task: engineFeatures?.task,
    };
    if (languages.length) opts.language = ttsSettings?.language || engineFeatures?.defaultLanguage || languages[0]?.id;
    if (emotions.length) opts.emotion = ttsSettings?.emotion || "neutral";
    if (refTextEnabled && refTextSupported) opts.ref_text = ttsSettings?.ref_text || "";
    for (const p of engineParams) {
      if (p.key === "speed") continue;
      const fallback = typeof p.default === "number" ? p.default : undefined;
      const v = ttsSettings?.[p.key];
      opts[p.key] = v === undefined || v === null || v === "" ? fallback : v;
    }
    return opts;
  }, [selectedVoice, speed, ttsSettings, languages, emotions, refTextEnabled, refTextSupported, engineParams, engineFeatures]);

  const speakBrowser = useCallback((t, voiceId, rate) => {
    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(t);
    utterance.lang = "en-US";
    utterance.rate = rate || 1;
    const voices = window.speechSynthesis.getVoices();
    const preferred = voiceId && voices.find(v => v.name.toLowerCase().includes(voiceId.replace("af_", "female").replace("am_", "male")));
    if (preferred) utterance.voice = preferred;
    window.speechSynthesis.speak(utterance);
  }, []);

  const handleGenerate = async () => {
    if (!text.trim() || !selectedModel) return;
    const usesCustomVoice = Boolean(selectedVoice && selectedVoice !== "default");
    if (usesCustomVoice && refTextRequired && !String(ttsSettings?.ref_text || "").trim()) {
      showAlert?.({
        title: "Reference Text Required",
        message: "This model needs the words spoken in the reference clip. Type them in \"Reference text\" first.",
        danger: true,
      });
      return;
    }
    setIsGenerating(true);
    setIsBrowserFallback(false);
    genStartRef.current = performance.now();
    setGenerationElapsed(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      // The selected model must be the model that speaks. Load it first when
      // the engine still holds another one, so the audio matches the UI.
      if (status.settings?.model !== selectedModel) {
        await startTts(selectedModel, buildTtsOptions());
      }
      const generated = await speakTts(text, {
        model: selectedModel,
        ...buildTtsOptions(),
        signal: controller.signal,
      });
      setOutput({
        ...generated,
        url: "/tts-outputs/" + String(generated.audioFile),
        text,
        voice: selectedVoice,
        voiceName: voices.find((voice) => voice.id === selectedVoice)?.name || "Default",
        modelName: generated.modelName || selectedModel,
        createdAt: new Date().toISOString(),
      });
      const elapsed = ((performance.now() - genStartRef.current) / 1000).toFixed(1);
      setGenerationElapsed(elapsed);
      await refresh();
      await onOutputsChanged?.();
    } catch (err) {
      if (err.name !== "AbortError") {
        const errMsg = err.message || String(err);
        console.error("  [tts] Speak error:", errMsg);
        showAlert?.({ title: "TTS Failed", message: errMsg, danger: true });
      }
    } finally {
      abortRef.current = null;
      setIsGenerating(false);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    setIsGenerating(false);
  };

  const selectedUploadedVoice = voices.find((v) => v.id === selectedVoice && v.isAudio && v.url) || null;

  const handlePreviewVoice = async () => {
    if (selectedUploadedVoice) {
      setPreviewLabel(`Uploaded clip — ${selectedUploadedVoice.name}`);
      setPreviewUrl(`${selectedUploadedVoice.url}${selectedUploadedVoice.url.includes("?") ? "&" : "?"}t=${Date.now()}`);
      return;
    }
    if (!selectedModel || isPreviewing || isGenerating) return;
    setIsPreviewing(true);
    setPreviewElapsed(0);
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setPreviewElapsed(Math.round((Date.now() - startedAt) / 1000));
    }, 1000);
    try {
      const key = `${selectedModel}|${selectedVoice}|${ttsSettings?.device || "cpu"}|${ttsSettings?.ref_text || ""}`;
      if (previewUrl && previewKeyRef.current === key) {
        setPreviewLabel("Voice preview");
        setPreviewUrl(`${String(previewUrl).split("?")[0]}?t=${Date.now()}`);
        return;
      }
      const generated = await speakTts(
        "Hello, this is a preview of the selected voice.",
        { model: selectedModel, ...buildTtsOptions() }
      );
      previewKeyRef.current = key;
      setPreviewLabel(`Synthesised preview — ${voices.find((v) => v.id === selectedVoice)?.name || "Default"}`);
      setPreviewUrl(generated.url);
    } catch (err) {
      showAlert?.({ title: "Voice Preview Failed", message: err.message || String(err), danger: true });
    } finally {
      clearInterval(timer);
      setIsPreviewing(false);
    }
  };

  const handleUploadVoice = async (file) => {
    if (!file) return;
    setIsUploading(true);
    setUploadProgress(0);
    try {
      const result = await uploadTtsVoice(file, (pct) => setUploadProgress(Math.round(pct * 100)));
      if (result.ok) {
        await refreshVoices(selectedModel);
        if (result.filename) updateTtsSetting("voice", result.filename);
        showAlert?.({ title: "Voice Uploaded", message: `"${result.name || result.filename}" added and selected as the active voice.` });
        if (result.filename && /\.(wav|mp3|ogg|flac)$/i.test(result.filename)) {
          setIsAutoTranscribing(true);
          try {
            let speech = await getSpeechStatus();
            if (!speech?.ready && Array.isArray(speech?.models) && speech.models[0]?.filename) {
              try {
                await startSpeech(speech.models[0].filename, {});
                speech = await getSpeechStatus();
              } catch (startErr) {
                console.warn("[tts] could not start whisper for reference text:", startErr.message || startErr);
              }
            }
            if (speech?.ready) {
              const clip = await fetch(`/tts-voices/${encodeURIComponent(result.filename)}`);
              const blob = await clip.blob();
              const transcription = await transcribeSpeech(blob, { filename: result.filename });
              const transcript = typeof transcription === "string"
                ? transcription
                : (transcription?.text || "");
              if (transcript.trim()) updateTtsSetting("ref_text", transcript.trim());
            }
          } catch (err) {
            console.warn("[tts] auto reference transcription skipped:", err.message || err);
          } finally {
            setIsAutoTranscribing(false);
          }
        }
      }
    } catch (err) {
      if (err.name !== "AbortError") {
        showAlert?.({ title: "Upload Failed", message: err.message || String(err), danger: true });
      }
    } finally {
      setIsUploading(false);
      setUploadProgress(0);
    }
  };

  const handleFilePick = (e) => {
    const file = e.target.files?.[0];
    if (file) handleUploadVoice(file);
    e.target.value = "";
  };

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: "audio/wav" });
        if (blob.size > 1024) {
          const file = new File([blob], `recording_${Date.now()}.wav`, { type: "audio/wav" });
          await handleUploadVoice(file);
        }
      };
      recorder.start();
      setIsRecording(true);
    } catch (err) {
      showAlert?.({ title: "Recording Failed", message: "Microphone access denied or unavailable. " + (err.message || ""), danger: true });
    }
  };

  const stopRecording = () => {
    mediaRecorderRef.current?.stop();
    setIsRecording(false);
  };

  const handleInstallBackend = async (backend) => {
    if (backendInstall?.status === "downloading" || backendInstall?.status === "extracting") return;
    setBackendInstall({ backend, status: "downloading", progress: 0 });
    try {
      await installTtsBackend(backend);
      const deadline = Date.now() + 20 * 60 * 1000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const progress = await getTtsBackendProgress(backend);
        if (progress) setBackendInstall({ backend, ...progress });
        if (!progress || progress.status === "complete" || progress.status === "error") break;
      }
      await refreshBackends();
      await refresh();
      const latest = await getTtsBackendProgress(backend);
      if (latest?.status === "complete") {
        updateTtsSetting("device", backend);
        showAlert?.({ title: "GPU Backend Installed", message: `${latest.label || backend} is ready and selected for Text to Speech.` });
      } else if (latest?.status === "error") {
        showAlert?.({ title: "Backend Install Failed", message: latest.error || "Unknown error", danger: true });
      }
    } catch (err) {
      showAlert?.({ title: "Backend Install Failed", message: err.message || String(err), danger: true });
    }
  };

  const handleDeleteVoice = async (filename) => {
    try {
      await deleteTtsVoice(filename);
      await refreshVoices(selectedModel);
    } catch (err) {
      showAlert?.({ title: "Delete Failed", message: err.message || String(err), danger: true });
    }
  };

  const handleDeleteOutput = async (item) => {
    const filename = typeof item === "string" ? item : (item?.audioFile || item?.filename);
    if (!filename) return;
    if (typeof showConfirm === "function") {
      const ok = await showConfirm({
        title: "Delete Audio?",
        message: `Delete "${filename}" from your drive? This cannot be undone.`,
        confirmLabel: "Delete",
        danger: true,
      });
      if (!ok) return;
    }
    try {
      await deleteTtsOutput(filename);
      setOutput((prev) => {
        const prevName = prev?.audioFile || prev?.filename;
        return prevName === filename ? null : prev;
      });
      await onOutputsChanged?.();
    } catch (err) {
      showAlert?.({ title: "Delete Failed", message: err.message || String(err), danger: true });
    }
  };

  const isLoaded = status.ready && status.settings?.model === selectedModel;

  return (
    <div className="workspace-area speech-workspace">
      <div className="workspace-title-section">
        <h2 className="workspace-title">Text to Speech</h2>
        <p className="workspace-subtitle">
          Generate local WAV narration with engine-aware voices, languages, emotions and real progress.
        </p>
      </div>

      <div className="speech-grid">
        <section className="m3-card speech-panel">
          <div className="speech-panel-header">
            <h3>Runtime</h3>
            <span className={`status-chip ${status.runtimeInstalled ? "" : "offline"}`}>
              {status.runtimeInstalled ? (status.ready ? "Ready" : "Installed") : "Runtime missing"}
            </span>
          </div>

          {status.error && <div className="text-progress error">{status.error}</div>}

          <label className="speech-label">
            TTS model
            <select className="m3-input" value={selectedModel} onChange={(event) => setSelectedModel(event.target.value)}>
              {installedModels.length === 0 && <option value="">No downloaded TTS models</option>}
              {installedModels.map((model) => (
                <option key={model.id || model.filename} value={model.filename}>
                  {model.name || model.filename}
                </option>
              ))}
            </select>
          </label>

          <div style={{ margin: "10px 0", display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={{ fontSize: ".78rem", fontWeight: 700 }}>Compute backend</span>
            {computeBackends.map((backend) => {
              const isInstalling = backendInstall?.backend === backend.id
                && (backendInstall.status === "downloading" || backendInstall.status === "extracting");
              const failed = backendInstall?.backend === backend.id && backendInstall.status === "error";
              return (
                <div key={backend.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: ".76rem", flexWrap: "wrap" }}>
                  <span className={`status-chip ${backend.installed ? "" : "offline"}`}>
                    {backend.installed ? "installed" : backend.supported ? "available" : "unsupported"}
                  </span>
                  <span style={{ fontWeight: 600 }}>{backend.label}</span>
                  <span className="text-progress" style={{ flex: 1, minWidth: 120 }}>
                    {isInstalling
                      ? `${backendInstall.status === "extracting" ? "Extracting" : "Downloading"} ${backendInstall.progress || 0}%`
                      : failed
                        ? backendInstall.error
                        : backend.installed
                          ? "ready"
                          : backend.supported
                            ? `download ${backend.downloadSizeLabel}`
                            : backend.reason}
                  </span>
                  {!backend.installed && backend.supported && backend.url && !isInstalling && (
                    <button
                      className="m3-btn m3-btn-outlined"
                      style={{ minHeight: 0, padding: "4px 10px", fontSize: ".72rem" }}
                      onClick={() => handleInstallBackend(backend.id)}
                    >
                      <Download size={12} />
                      <span>Install</span>
                    </button>
                  )}
                  {isInstalling && <LoaderCircle className="progress-spinner" size={12} />}
                </div>
              );
            })}
          </div>

          {engineFeatures && (
            <div className="text-progress" style={{ marginBottom: 6, display: "flex", flexWrap: "wrap", gap: "4px 10px" }}>
              <span>Engine: <strong>{engineFeatures.engine || "—"}</strong></span>
              {isCloningEngine && <span>&bull; voice cloning</span>}
              {isPresetEngine && <span>&bull; {engineFeatures.voices?.length || 0} preset voices</span>}
              {refTextEnabled && <span>&bull; reference text</span>}
              {engineFeatures.defaultLanguage && <span>&bull; default: {engineFeatures.defaultLanguage}</span>}
              {engineFeatures.family && <span>&bull; family: {engineFeatures.family}</span>}
            </div>
          )}

          <div className="speech-controls-row">
            <label className="speech-label">
              Default voices
              <select
                className="m3-input"
                value={defaultVoices.some((v) => v.id === selectedVoice) ? selectedVoice : ""}
                onChange={(event) => event.target.value && updateTtsSetting("voice", event.target.value)}
              >
                {!defaultVoices.some((v) => v.id === selectedVoice) && <option value="">Cloned voice selected</option>}
                {defaultVoices.map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.name}{voice.isPreset ? ` (${voice.gender}, ${voice.language})` : ""}
                  </option>
                ))}
              </select>
            </label>
            {isCloningEngine && (
              <label className="speech-label">
                Cloned voices
                <select
                  className="m3-input"
                  value={clonedVoices.some((v) => v.id === selectedVoice) ? selectedVoice : ""}
                  onChange={(event) => updateTtsSetting("voice", event.target.value || defaultVoices[0]?.id || "default")}
                >
                  <option value="">Use default voice</option>
                  {clonedVoices.map((voice) => (
                    <option key={voice.id} value={voice.id}>{voice.name}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="speech-controls-row">
            <button
              className="m3-btn m3-btn-outlined"
              style={{ alignSelf: "flex-end", height: "38px" }}
              onClick={handlePreviewVoice}
              disabled={isPreviewing || isGenerating || (!selectedUploadedVoice && !selectedModel)}
              title={selectedUploadedVoice ? "Play the uploaded voice clip" : "Preview the model's default voice"}
            >
              {isPreviewing ? <LoaderCircle className="progress-spinner" size={14} /> : <Play size={14} />}
              <span>{isPreviewing ? `Generating… ${previewElapsed}s` : selectedUploadedVoice ? "Play clip" : "Preview voice"}</span>
            </button>
            <label className="speech-label" style={{ flex: "1 1 130px", minWidth: 130 }}>
              Speed
              <input
                className="m3-input"
                type="number"
                min="0"
                step="0.01"
                value={speed}
                onChange={(event) => updateTtsSetting("speed", Number(event.target.value) || 1)}
              />
            </label>
            <label className="speech-label" style={{ flex: "1 1 150px", minWidth: 150 }}>
              Device
              <select className="m3-input" value={ttsSettings?.device || "cpu"} onChange={(event) => updateTtsSetting("device", event.target.value)}>
                {deviceOptions.map((d) => (
                  <option key={d.value} value={d.value}>{d.label}</option>
                ))}
              </select>
            </label>
          </div>

          {previewUrl && (
            <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 4 }}>
              <AudioPlayer key={`preview:${previewUrl}`} src={previewUrl} autoPlay />
              <span style={{ fontSize: ".7rem", color: "var(--md-sys-color-outline)" }}>
                {previewLabel || "Voice preview"} — press play if it did not start automatically.
              </span>
            </div>
          )}

          {languages.length > 0 && (
            <div className="speech-controls-row" style={{ marginTop: 8 }}>
              <label className="speech-label">
                <Languages size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                Language
                <select
                  className="m3-input"
                  value={ttsSettings?.language || engineFeatures?.defaultLanguage || languages[0]?.id || ""}
                  onChange={(event) => updateTtsSetting("language", event.target.value)}
                >
                  {languages.map((lang) => (
                    <option key={lang.id} value={lang.id}>{lang.name || lang.id}</option>
                  ))}
                </select>
              </label>
              {emotions.length > 0 && (
                <label className="speech-label">
                  <Smile size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                  Emotion
                  <select
                    className="m3-input"
                    value={ttsSettings?.emotion || "neutral"}
                    onChange={(event) => updateTtsSetting("emotion", event.target.value)}
                  >
                    {emotions.map((em) => (
                      <option key={em.id || em} value={em.id || em}>{em.name || em}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          {refTextEnabled && (
            <label className="speech-label" style={{ marginTop: 8 }}>
              Reference text {refTextRequired ? "(required" : "(optional"}{isAutoTranscribing ? " · auto-transcribing..." : refTextSupported ? " · words spoken in the clip" : " · this model ignores it"})
              {refTextRequired && !String(ttsSettings?.ref_text || "").trim() && (
                <span style={{ color: "#dc2626", fontSize: ".72rem", marginLeft: 6 }}>needed</span>
              )}
              <input
                className="m3-input"
                type="text"
                value={ttsSettings?.ref_text || ""}
                onChange={(event) => updateTtsSetting("ref_text", event.target.value)}
                onBlur={() => {
                  const voice = voices.find((item) => item.id === selectedVoice);
                  if (voice && !voice.isPreset && selectedVoice !== "default") {
                    saveTtsVoiceText(selectedVoice, ttsSettings?.ref_text || "").catch(() => {});
                  }
                }}
                placeholder="Type the words spoken in the uploaded voice clip..."
              />
            </label>
          )}

          {engineParams.length > 0 && (
            <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
              {engineParams.filter((p) => p.key !== "speed").map((p) => (
                <label className="speech-label" key={p.key} title={p.hint}>
                  {p.label}
                  {p.type === "range" ? (
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <input
                        className="m3-input"
                        type="range"
                        min={p.min}
                        max={p.max}
                        step={p.step}
                        value={paramValue(p.key, p.default)}
                        onChange={(event) => updateTtsSetting(p.key, Number(event.target.value))}
                      />
                      <span className="text-progress">{paramValue(p.key, p.default)}</span>
                    </div>
                  ) : (
                    <input
                      className="m3-input"
                      type="number"
                      min={p.min}
                      max={p.max}
                      step={p.step}
                      value={paramValue(p.key, p.default)}
                      onChange={(event) => updateTtsSetting(p.key, Number(event.target.value))}
                    />
                  )}
                  {p.hint && <span className="text-progress">{p.hint}</span>}
                </label>
              ))}
            </div>
          )}

          <div className="speech-button-row">
            <button
              className="m3-btn m3-btn-filled"
              onClick={handleLoadModel}
              disabled={!selectedModel || isLoadingModel || isGenerating || isLoaded}
            >
              {isLoadingModel ? <LoaderCircle className="progress-spinner" size={14} /> : <Play size={14} />}
              <span>{isLoaded ? "Loaded" : isLoadingModel ? "Loading" : "Load"}</span>
            </button>
            <button className="m3-btn m3-btn-outlined" onClick={refresh}>
              <RefreshCw size={14} />
              <span>Refresh</span>
            </button>
            {status.ready && (
              <button className="m3-btn m3-btn-error" onClick={handleStop}>
                <Square size={14} />
                <span>Stop Runtime</span>
              </button>
            )}
          </div>

          {installedModels.length === 0 && (
            <div className="text-progress" style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-start" }}>
              <span>No TTS models installed.</span>
              <button className="m3-btn m3-btn-outlined" onClick={() => onNavigate?.("models")}>
                <Download size={14} />
                <span>Open Model Manager</span>
              </button>
            </div>
          )}

          {(isCloningEngine || !engineFeatures) && (
          <div style={{ marginTop: 12, borderTop: "1px solid var(--border-color)", paddingTop: 10 }}>
            <div className="speech-panel-header" style={{ marginBottom: 8 }}>
              <h3>Custom Voices</h3>
              <span className="status-chip">{customVoices.length}</span>
            </div>
            {!isCloningEngine && (
              <p className="text-progress" style={{ marginBottom: 8 }}>Upload a reference clip to enable zero-shot voice cloning.</p>
            )}
            <div className="speech-button-row" style={{ flexWrap: "wrap" }}>
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,video/*,.bin"
                style={{ display: "none" }}
                onChange={handleFilePick}
              />
              <button className="m3-btn m3-btn-outlined" onClick={() => fileInputRef.current?.click()} disabled={isUploading}>
                {isUploading ? <LoaderCircle className="progress-spinner" size={14} /> : <Upload size={14} />}
                <span>{isUploading ? `Uploading ${uploadProgress}%` : "Upload Voice"}</span>
              </button>
              <button className="m3-btn m3-btn-outlined" onClick={isRecording ? stopRecording : startRecording} disabled={isUploading}>
                <Mic size={14} />
                <span>{isRecording ? "Stop Recording" : "Record Voice"}</span>
              </button>
              {isRecording && <span className="text-progress" style={{ color: "#dc2626" }}>Recording...</span>}
            </div>
            {customVoices.length > 0 && (
              <div style={{ maxHeight: 160, overflowY: "auto", marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                {customVoices.map((v) => {
                  const isAudio = v.filename?.endsWith(".wav") || v.filename?.endsWith(".mp3") || v.filename?.endsWith(".ogg") || v.filename?.endsWith(".flac");
                  const hasPlayable = v.url && !v.filename?.endsWith(".bin");
                  return (
                  <div key={v.filename} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: ".78rem", padding: "4px 6px", borderRadius: 6, background: "var(--md-sys-color-surface)", border: "1px solid var(--border-color)" }}>
                    <Volume2 size={12} style={{ flexShrink: 0, opacity: 1 }} />
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v.name}{isAudio ? " (voice clone)" : v.filename?.endsWith(".bin") ? " (embedding)" : ""}</span>
                    <button className="m3-btn m3-btn-text" style={{ padding: "2px 6px", fontSize: ".7rem", minHeight: 0 }} onClick={() => updateTtsSetting("voice", v.id || v.filename)} title="Use as voice">
                      <Volume2 size={10} />
                    </button>
                    {hasPlayable && (
                            <button className="m3-btn m3-btn-text" style={{ padding: "2px 6px", fontSize: ".7rem", minHeight: 0 }} onClick={() => { setPreviewLabel(`Uploaded clip — ${v.name}`); setPreviewUrl(`${v.url}${v.url.includes("?") ? "&" : "?"}t=${Date.now()}`); }} title="Play this clip">
                      <Play size={10} />
                    </button>
                    )}
                    <button className="m3-btn m3-btn-text" style={{ padding: "2px 6px", fontSize: ".7rem", minHeight: 0, color: "#dc2626" }} onClick={() => handleDeleteVoice(v.filename)}>
                      <Trash2 size={10} />
                    </button>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
          )}

          {isPresetEngine && (
            <p className="text-progress" style={{ marginTop: 12 }}>
              This engine uses built-in preset voices — no cloning needed. Uploaded reference clips are ignored.
            </p>
          )}
        </section>

        <section className="m3-card speech-panel">
          <div className="speech-panel-header">
            <h3>Input</h3>
            <span className="status-chip">{text.trim().length} chars</span>
          </div>
          <textarea
            className="m3-input"
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={10}
            style={{ width: "100%", resize: "vertical", minHeight: "220px", lineHeight: 1.45 }}
            placeholder="Type unlimited text to turn into speech..."
          />
          <div className="speech-button-row">
            {isGenerating ? (
              <button className="m3-btn m3-btn-error" onClick={handleCancel}>
                <Square size={14} />
                <span>Cancel</span>
              </button>
            ) : (
              <button
                className="m3-btn m3-btn-filled"
                onClick={handleGenerate}
                disabled={!text.trim() || !selectedModel}
              >
                <Volume2 size={14} />
                <span>Generate WAV</span>
              </button>
            )}
            {isGenerating && !(status.generation?.progress >= 100) && (
              <span className="text-progress">
                <LoaderCircle className="progress-spinner" size={14} />
                {status.generation?.phase === "generate" ? "Generating locally" : status.generation?.phase || "Generating locally..."}
                {status.generation?.progress != null && status.generation.progress > -1 && status.generation.progress < 100
                  ? ` — ${Math.round(status.generation.progress)}%`
                  : ""}
              </span>
            )}
            {!isGenerating && !isLoadingModel && generationElapsed && (
              <span className="text-progress" style={{ color: "var(--m3-info)" }}>
                Generated in {generationElapsed}s
              </span>
            )}
            {isBrowserFallback && <span className="text-progress" style={{ color: "var(--m3-info)" }}>Using browser TTS (server not available)</span>}
          </div>
          {isGenerating && status.generation?.progress != null && status.generation.progress < 100 && (
            <div
              className="tts-progress-track"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(status.generation.progress)}
            >
              <div
                className="tts-progress-fill"
                style={{ width: `${Math.max(2, Math.min(100, status.generation.progress))}%` }}
              />
            </div>
          )}
        </section>
      </div>

      <section className="m3-card speech-panel">
        <div className="speech-panel-header">
          <h3>Recent Outputs</h3>
          <span className="status-chip">{outputs.length}</span>
        </div>
        {outputs.length === 0 && (
          <p className="text-progress">No generated speech yet. Use the Input panel to create WAVs.</p>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
          {outputs.map((item) => (
            <div key={item.audioFile || item.filename} style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {item.text && item.text.length > 60 ? `${item.text.slice(0, 60)}…` : item.text || "output"}
              </span>
              <AudioPlayer
                src={item.url}
                onDelete={() => handleDeleteOutput(item)}
                deleteTitle="Delete output"
                style={{ flex: 1, maxWidth: 420 }}
              />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
