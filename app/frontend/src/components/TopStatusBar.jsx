import React, { memo, useState, useRef, useEffect, useCallback } from "react";
import { Square, RefreshCw, Sun, Moon, Palette, Check, PanelLeftClose, PanelLeft, Copy, Globe, KeyRound, Play } from "lucide-react";
import { THEMES } from "../themes";
import { getCachedServerInfo } from "../services/api";

const truncateModelName = (name) => {
  if (!name || typeof name !== "string") return "";
  let cleanName = name;
  if (name.includes("--")) {
    const parts = name.split("--");
    cleanName = parts[parts.length - 1];
  }
  return cleanName;
};

const API_KEY_STORAGE_KEY = "customApiKey";

function TopStatusBar({ 
  telemetry, 
  serverRunning, 
  activeModel, 
  isLlmLoaded = false, 
  onStopServer, 
  isStoppingServer = false, 
  theme, 
  setTheme,
  sidebarVisible,
  onToggleSidebar
}) {
  const [showThemeMenu, setShowThemeMenu] = useState(false);
  const menuRef = useRef(null);
  const [copied, setCopied] = useState(false);

  const [serverInfo, setServerInfo] = useState(() => getCachedServerInfo());
  const [apiKey, setApiKey] = useState(() => localStorage.getItem(API_KEY_STORAGE_KEY) || "");
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [testStatus, setTestStatus] = useState(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    const interval = setInterval(() => {
      setServerInfo(getCachedServerInfo());
    }, 3000);
    return () => clearInterval(interval);
  }, []);

  const copyUrl = (url) => {
    navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const saveApiKey = (key) => {
    setApiKey(key);
    localStorage.setItem(API_KEY_STORAGE_KEY, key);
  };

  const testEndpoint = useCallback(async (endpoint, body) => {
    const headers = { "Content-Type": "application/json" };
    if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
    try {
      const res = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(body) });
      const data = await res.text();
      let parsed;
      try { parsed = JSON.parse(data); } catch (_) { parsed = data; }
      return { ok: res.ok, status: res.status, data: parsed };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, [apiKey]);

  const runConnectionTest = useCallback(async () => {
    setTesting(true);
    setTestStatus(null);
    try {
      const healthRes = await fetch("/api/health");
      const health = await healthRes.json();
      const url = health?.openai_url || serverInfo.openai_url || "http://localhost:1420/v1";

      const result = await testEndpoint(`${url}/chat/completions`, {
        model: "local-model",
        messages: [{ role: "user", content: "Say hi in one word." }],
        max_tokens: 10,
        stream: false,
      });
      if (result.ok) {
        const text = result.data?.choices?.[0]?.message?.content || result.data?.choices?.[0]?.text || "(no content)";
        setTestStatus({ ok: true, message: `✓ API responded: "${text.trim()}"` });
      } else if (result.status === 503) {
        setTestStatus({ ok: false, message: "✗ No model loaded. Load a text model first." });
      } else {
        setTestStatus({ ok: false, message: `✗ Error ${result.status}: ${result.data?.error || result.data || result.error}` });
      }
    } catch (err) {
      setTestStatus({ ok: false, message: `✗ Connection failed: ${err.message}` });
    } finally {
      setTesting(false);
    }
  }, [testEndpoint, serverInfo.openai_url]);

  useEffect(() => {
    function handleClickOutside(event) {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        setShowThemeMenu(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const formatGb = (value, { allowZero = false } = {}) => {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return "--";
    if (number === 0 && !allowZero) return "--";
    return number.toFixed(number >= 10 ? 0 : 1);
  };

  const getStatusText = () => {
    if (isLlmLoaded) return "Model Loaded (Text)";
    if (activeModel) return "Model Loaded (Image)";
    if (serverRunning) return "Server Active";
    return "Local Mode";
  };

  const getStatusClass = () => {
    if (activeModel || isLlmLoaded) return "status-indicator";
    if (serverRunning) return "status-indicator busy";
    return "status-indicator offline";
  };

  const isDark = (theme || "dark").startsWith("dark");

  return (
    <div className="top-status-bar">
      <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
        <button
          onClick={onToggleSidebar}
          className="sidebar-toggle-btn"
          title={sidebarVisible ? "Collapse Sidebar" : "Expand Sidebar"}
        >
          {sidebarVisible ? <PanelLeftClose size={18} /> : <PanelLeft size={18} />}
        </button>

        <div className="current-model-info">
          <div className={getStatusClass()}></div>
          <span style={{ fontWeight: 600, fontSize: "0.95rem" }}>
            {getStatusText()}
          </span>
          {(activeModel || (typeof isLlmLoaded === "string" && isLlmLoaded)) && (
            <>
              <span style={{ color: "var(--md-sys-color-outline-variant)" }}>|</span>
              <span 
                style={{ color: "var(--md-sys-color-primary)", fontWeight: 700 }}
                title={activeModel || isLlmLoaded}
              >
                {truncateModelName(activeModel || isLlmLoaded)}
              </span>
            </>
          )}
        </div>
      </div>

      <div className="telemetry-group" style={{ position: "relative" }}>
        <button
          className="theme-toggle-btn"
          onClick={() => setTheme(isDark ? "light" : "dark")}
          title={`Switch to ${isDark ? "light" : "dark"} theme`}
        >
          {isDark ? <Sun size={18} /> : <Moon size={18} />}
        </button>

        <div ref={menuRef} style={{ position: "relative", display: "inline-block" }}>
          <button
            className={`theme-toggle-btn ${showThemeMenu ? "active" : ""}`}
            onClick={() => setShowThemeMenu(!showThemeMenu)}
            title="Choose a custom color theme"
            style={{ marginRight: "12px" }}
          >
            <Palette size={18} />
          </button>
          
          {showThemeMenu && (
            <div className="theme-dropdown-menu">
              <div className="theme-dropdown-header">Select Theme</div>
              <div className="theme-dropdown-divider"></div>
              {THEMES.map((t) => {
                const isActive = theme === t.id;
                return (
                  <button
                    key={t.id}
                    className={`theme-dropdown-item ${isActive ? "active" : ""}`}
                    onClick={() => {
                      setTheme(t.id);
                      setShowThemeMenu(false);
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", width: "100%" }}>
                      <div style={{ display: "flex", gap: "2px" }}>
                        <div style={{ width: "8px", height: "8px", borderRadius: "50%", background: t.primary }} />
                        <div style={{ width: "8px", height: "8px", borderRadius: "50%", background: t.secondary }} />
                      </div>
                      <span className="theme-name-text">{t.name}</span>
                      {isActive && <Check size={12} style={{ marginLeft: "auto", color: "var(--md-sys-color-primary)" }} />}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button
          className="m3-btn m3-btn-outlined"
          style={{ height: "34px", padding: "0 10px", fontSize: "0.75rem" }}
          onClick={() => setShowKeyInput(!showKeyInput)}
          title={apiKey ? "Edit API key" : "Set API key"}
        >
          <KeyRound size={13} />
          {apiKey ? "Key" : "No Key"}
        </button>

        <button
          className="m3-btn m3-btn-filled"
          style={{ height: "34px", padding: "0 10px", fontSize: "0.75rem" }}
          onClick={runConnectionTest}
          disabled={testing}
          title="Test OpenAI API connection"
        >
          {testing ? <RefreshCw className="progress-spinner" size={13} /> : <Play size={13} />}
          Test
        </button>

        {testStatus && (
          <span style={{
            fontSize: "0.7rem",
            color: testStatus.ok ? "var(--md-sys-color-primary)" : "var(--md-sys-color-error)",
            maxWidth: "240px",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}>
            {testStatus.message}
          </span>
        )}

        {serverRunning && (
          <button
            className="m3-btn m3-btn-error"
            style={{ height: "34px", padding: "0 14px" }}
            onClick={onStopServer}
            disabled={isStoppingServer}
            title="Stop local model server"
          >
            {isStoppingServer ? <RefreshCw className="progress-spinner" size={14} /> : <Square size={14} />}
            <span>{isStoppingServer ? "Stopping" : "Stop Server"}</span>
          </button>
        )}

        {/* CPU Telemetry Chip */}
        <div className="telemetry-chip" title="CPU Utilization">
          <span>CPU: {Number.isFinite(Number(telemetry.cpu_usage)) ? telemetry.cpu_usage : "--"}%</span>
        </div>

        {/* RAM Telemetry Chip */}
        <div className="telemetry-chip" title="System Memory Usage">
          <span>RAM: {formatGb(telemetry.ram_used_gb)} / {formatGb(telemetry.ram_total_gb)} GB</span>
        </div>

        {/* GPU VRAM Telemetry Chip */}
        {telemetry.vram_total_gb > 0 && (
          <div className="telemetry-chip" title={`${telemetry.gpu_name} VRAM`}>
            <span>VRAM: {formatGb(telemetry.vram_used_gb, { allowZero: true })} / {formatGb(telemetry.vram_total_gb)} GB</span>
          </div>
        )}
      </div>

      {(serverInfo.server_url || serverInfo.lan_server_url) && (
        <div style={{
          display: "flex",
          flexDirection: "column",
          gap: "4px",
          padding: "4px 12px",
          borderTop: "1px solid var(--md-sys-color-outline-variant)",
        }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <Globe size={14} style={{ color: "var(--md-sys-color-primary)" }} />
            {[
              { label: "Local", url: serverInfo.openai_url },
              serverInfo.bind_url ? { label: "0.0.0.0", url: serverInfo.bind_url } : null,
              serverInfo.lan_openai_url ? { label: "LAN", url: serverInfo.lan_openai_url } : null,
            ].filter(Boolean).map(({ label, url }) => (
              <div key={url} style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                background: "var(--md-sys-color-surface-container-high)",
                borderRadius: "var(--md-sys-shape-corner-extra-small)",
                padding: "2px 8px",
                fontSize: "0.75rem",
                fontFamily: "var(--mono-font, monospace)",
              }}>
                <span style={{ color: "var(--md-sys-color-outline)", fontWeight: 500 }}>{label}:</span>
                <span style={{ color: "var(--md-sys-color-primary)" }}>{url}</span>
                <button
                  onClick={() => copyUrl(url)}
                  title="Copy URL"
                  style={{
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    padding: "2px",
                    color: "var(--md-sys-color-on-surface-variant)",
                    display: "inline-flex",
                    alignItems: "center",
                  }}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                </button>
              </div>
            ))}
            {serverInfo.active_model && (
              <>
                {Object.entries(serverInfo.active_model).filter(([_, m]) => m).map(([type, m]) => (
                  <span key={type} style={{
                    fontSize: "0.7rem",
                    color: "var(--md-sys-color-primary)",
                    background: "var(--md-sys-color-primary-container)",
                    borderRadius: "var(--md-sys-shape-corner-extra-small)",
                    padding: "1px 6px",
                    fontFamily: "var(--mono-font, monospace)",
                  }}>
                    {type}:{m.name?.replace(/\.(gguf|safetensors|ckpt|bin|json)$/i, "")}
                  </span>
                ))}
              </>
            )}
          </div>

          {showKeyInput && (
            <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
              <KeyRound size={12} style={{ color: "var(--md-sys-color-outline)" }} />
              <input
                type="text"
                value={apiKey}
                onChange={e => saveApiKey(e.target.value)}
                placeholder="Enter custom API key..."
                style={{
                  background: "var(--md-sys-color-surface-container-high)",
                  border: "1px solid var(--md-sys-color-outline-variant)",
                  borderRadius: "var(--md-sys-shape-corner-extra-small)",
                  padding: "2px 8px",
                  fontSize: "0.75rem",
                  fontFamily: "var(--mono-font, monospace)",
                  color: "var(--md-sys-color-on-surface)",
                  width: "200px",
                  outline: "none",
                }}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default memo(TopStatusBar);
