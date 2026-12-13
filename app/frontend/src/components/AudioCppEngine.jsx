import React, { useState, useEffect, useCallback } from "react";
import { Play, StopCircle, Loader2, Settings, Mic, Headphones } from "lucide-react";
import AudioPlayer from "./AudioPlayer";

const AudioCppEngine = ({ backend = "cpu", setBackend, showAlert, showConfirm }) => {
  const [status, setStatus] = useState({ running: false, port: 10091, available: false });
  const [models, setModels] = useState([]);
  const [loading, setLoading] = useState(false);
  const [modelId, setModelId] = useState("");
  const [text, setText] = useState("");
  const [voice, setVoice] = useState("");
  const [outputUrl, setOutputUrl] = useState("");
  const [audioLoading, setAudioLoading] = useState(false);
  const [error, setError] = useState("");

  const baseUrl = "/api/audio-tts";

  async function readJson(res) { return (await res.json().catch(() => ({}))) || {}; }

  const checkStatus = useCallback(async () => {
    try {
      const r = await fetch(`${baseUrl}/status`, { cache: "no-store" });
      const d = await readJson(r);
      setStatus({ running: !!d.running, port: d.port || 10091, available: !!d.available });
      if (d.running) {
        try {
          const mr = await fetch(`${baseUrl}/v1/models`, { cache: "no-store" });
          const md = await readJson(mr);
          const list = md.data || md.models || [];
          setModels(list);
        } catch (_) { setModels([]); }
      }
    } catch (_) { setStatus({ running: false, port: 10091, available: false }); }
  }, [baseUrl]);

  useEffect(() => { checkStatus(); const t = setInterval(checkStatus, 3000); return () => clearInterval(t); }, [checkStatus]);

  async function handleStart() {
    if (status.available === false) { setError("audio.cpp binary not found at app/audio-backend"); return; }
    setLoading(true); setError("");
    try {
      const r = await fetch(`${baseUrl}/start`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backend }),
      });
      const d = await readJson(r);
      await checkStatus();
      if (!d.ok) setError(d.error || "Failed to start backend");
    } catch (e) { setError(String(e)); } finally { setLoading(false); }
  }

  async function handleStop() {
    setLoading(true);
    try { await fetch(`${baseUrl}/stop`, { method: "POST" }); await checkStatus(); } catch (_) {}
    finally { setLoading(false); }
  }

  async function handleLoad() {
    if (!modelId) { setError("Select a model first"); return; }
    setLoading(true); setError("");
    try {
      const r = await fetch(`${baseUrl}/v1/models/load`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: modelId }),
      });
      const d = await readJson(r);
      if (d.ok === false || d.error) setError(d.error || "Load failed");
      await checkStatus();
    } catch (e) { setError(String(e)); } finally { setLoading(false); }
  }

  async function handleSynthesize() {
    if (!modelId) { setError("Select a model first"); return; }
    if (!text.trim()) { setError("Enter text"); return; }
    setAudioLoading(true); setError(""); setOutputUrl("");
    try {
      const r = await fetch(`${baseUrl}/v1/audio/speech`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: modelId, input: text, voice }),
      });
      if (!r.ok) { setError((await r.text()).slice(0, 200)); return; }
      const blob = await r.blob();
      setOutputUrl(URL.createObjectURL(blob));
    } catch (e) { setError(String(e)); } finally { setAudioLoading(false); }
  }

  const panel = (k, v) => (
    <div style={{ padding: "1rem", borderRadius: 8, border: "1px solid var(--md-sys-color-outline-variant)", marginBottom: 8, background: "var(--md-sys-color-surface-container)" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <strong style={{ minWidth: "120px", color: "var(--md-sys-color-on-surface-variant)" }}>{k}:</strong>
        <span style={{ flexGrow: 1, color: "var(--md-sys-color-on-surface)" }}>{v}</span>
      </div>
    </div>
  );

  return (
    <div style={{ padding: 16, overflow: "auto", background: "var(--md-sys-color-surface)", minHeight: "100%", color: "var(--md-sys-color-on-surface)" }}>
      <h2 style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, color: "var(--md-sys-color-primary)" }}>
        <Headphones size={22} /> Audio Studio — Engine
      </h2>

      {/* Backend selector */}
      <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
        <label style={{ fontWeight: 600, alignSelf: "center", color: "var(--md-sys-color-on-surface-variant)" }}>Backend:</label>
        <select value={backend} onChange={(e) => setBackend?.(e.target.value)} style={{ padding: "6px 10px", borderRadius: 6, flex: 1, maxWidth: 200, background: "var(--md-sys-color-surface-container)", border: "1px solid var(--md-sys-color-outline-variant)", color: "var(--md-sys-color-on-surface)", fontSize: 14 }}>
          <option value="cpu" style={{ background: "var(--md-sys-color-surface-container)" }}>CPU</option>
          <option value="vulkan" style={{ background: "var(--md-sys-color-surface-container)" }}>Vulkan</option>
          <option value="cuda" style={{ background: "var(--md-sys-color-surface-container)" }}>CUDA</option>
          <option value="metal" style={{ background: "var(--md-sys-color-surface-container)" }}>Metal</option>
          <option value="hip" style={{ background: "var(--md-sys-color-surface-container)" }}>HIP/ROCm</option>
        </select>
        {!status.running ? (
          <button className="m3-btn m3-btn-filled" onClick={handleStart} disabled={loading} style={{ background: "var(--md-sys-color-primary)", color: "var(--md-sys-color-on-primary)" }}>
            {loading ? <Loader2 className="spin" /> : "Start Engine"} {loading ? "" : <Mic size={14} />}
          </button>
        ) : (
          <button className="m3-btn m3-btn-danger" onClick={handleStop} disabled={loading} style={{ background: "var(--md-sys-color-error-container)", color: "var(--md-sys-color-on-error-container)" }}>
            {loading ? <Loader2 className="spin" /> : "Stop Engine"} <StopCircle size={14} />
          </button>
        )}
        <span style={{ alignSelf: "center", color: status.running ? "var(--md-sys-color-primary)" : "var(--md-sys-color-outline)" }}>
          {status.running ? "running" : "stopped"}
        </span>
      </div>

      {error && (
        <div style={{ padding: "8px 12px", background: "color-mix(in srgb, var(--md-sys-color-error) 12%, transparent)", color: "var(--md-sys-color-error)", borderRadius: 8, marginBottom: 12 }}>
          {error}
        </div>
      )}

      <div style={{ padding: "1rem", borderRadius: 8, border: "1px solid var(--md-sys-color-outline-variant)", marginBottom: 16, background: "var(--md-sys-color-surface-container)" }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <strong style={{ minWidth: "120px", color: "var(--md-sys-color-on-surface-variant)" }}>audio.cpp status:</strong>
          <span style={{ flexGrow: 1, color: "var(--md-sys-color-on-surface)" }}>{status.running ? `running on port ${status.port}` : "not running"}</span>
        </div>
      </div>

      {!status.running && models.length === 0 && (
        <p style={{ opacity: 0.7, fontSize: 14, color: "var(--md-sys-color-on-surface-variant)", marginBottom: 16 }}>Start the engine to load models.</p>
      )}

      {/* Model selector */}
      <div style={{ marginBottom: 16 }}>
        <label style={{ fontWeight: 600, display: "block", marginBottom: 4, color: "var(--md-sys-color-on-surface-variant)" }}>Model:</label>
        <select value={modelId} onChange={(e) => setModelId(e.target.value)} style={{ width: "100%", padding: 8, borderRadius: 6, background: "var(--md-sys-color-surface-container)", border: "1px solid var(--md-sys-color-outline-variant)", color: "var(--md-sys-color-on-surface)", fontSize: 14 }}>
          <option value="">-- select model --</option>
          {models.map((m) => (
            <option key={m.id || m.name} value={m.id || m.name} style={{ background: "var(--md-sys-color-surface-container)" }}>
              {(m.id || m.name)} {(m.status ? `(${m.status})` : "")}
            </option>
          ))}
        </select>
        <div style={{ marginTop: 6, display: "flex", gap: 6 }}>
          <button className="m3-btn m3-btn-outlined" onClick={handleLoad} disabled={loading || !modelId} style={{ background: "transparent", color: "var(--md-sys-color-primary)", border: "1px solid var(--md-sys-color-primary)" }}>
            {loading ? <Loader2 className="spin" /> : "Load Model"}
          </button>
          <span style={{ fontSize: 12, opacity: 0.7, alignSelf: "center", color: "var(--md-sys-color-on-surface-variant)" }}>
            available models: {models.length}
          </span>
        </div>
      </div>

      {/* Synthesis */}
      <div style={{ marginBottom: 16 }}>
        <label style={{ fontWeight: 600, display: "block", marginBottom: 4, color: "var(--md-sys-color-on-surface-variant)" }}>Text:</label>
        <textarea
          value={text} onChange={(e) => setText(e.target.value)}
          rows={3} style={{ width: "100%", padding: 8, borderRadius: 6, resize: "vertical", background: "var(--md-sys-color-surface-container)", border: "1px solid var(--md-sys-color-outline-variant)", color: "var(--md-sys-color-on-surface)", fontSize: 14, fontFamily: "inherit" }}
          placeholder="Enter text to synthesize..."
        />
      </div>
      <div style={{ marginBottom: 16 }}>
        <label style={{ fontWeight: 600, display: "block", marginBottom: 4, color: "var(--md-sys-color-on-surface-variant)" }}>Voice (optional):</label>
        <input
          value={voice} onChange={(e) => setVoice(e.target.value)}
          style={{ width: "100%", padding: 8, borderRadius: 6, background: "var(--md-sys-color-surface-container)", border: "1px solid var(--md-sys-color-outline-variant)", color: "var(--md-sys-color-on-surface)", fontSize: 14 }}
          placeholder="voice id / preset"
        />
      </div>
      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        <button className="m3-btn m3-btn-filled" onClick={handleSynthesize} disabled={audioLoading || !text.trim()} style={{ background: "var(--md-sys-color-primary)", color: "var(--md-sys-color-on-primary)" }}>
          {audioLoading ? <Loader2 className="spin" /> : (<><Play size={14} /> Generate Audio</>)}
        </button>
      </div>
      {outputUrl && (
        <div style={{ marginBottom: 16 }}>
          <label style={{ fontWeight: 600, display: "block", marginBottom: 4, color: "var(--md-sys-color-on-surface-variant)" }}>Generated Audio:</label>
          <AudioPlayer src={outputUrl} label="Generated audio" />
          <a href={outputUrl} download="audio.wav" style={{ display: "inline-block", marginTop: 6, fontSize: 13, color: "var(--md-sys-color-primary)" }}>Download</a>
        </div>
      )}

      {error && (
        <div style={{ padding: "8px 12px", background: "color-mix(in srgb, var(--md-sys-color-error) 12%, transparent)", color: "var(--md-sys-color-error)", borderRadius: 8, marginBottom: 12 }}>
          {error}
        </div>
      )}

      <p style={{ fontSize: 12, opacity: 0.7, marginTop: 12, color: "var(--md-sys-color-on-surface-variant)" }}>
        NOTE: audio.cpp supports GGUF-based TTS, ASR, voice conversion, etc. Models install via the audio.cpp WebUI at port 10091.
      </p>
    </div>
  );
};

export default AudioCppEngine;
