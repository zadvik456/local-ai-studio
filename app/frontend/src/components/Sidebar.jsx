import React, { memo } from "react";
import { DownloadCloud, Image, FolderDown, MessageSquare, Mic, Settings, Shield, Terminal, ChevronDown, ChevronUp, Trash2, Volume2, Film, X } from "lucide-react";

function formatSidebarDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const dateStr = date.toLocaleDateString();
  const timeStr = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: true });
  return `${dateStr} ${timeStr}`;
}

function Sidebar({
  collapsed = false,
  activeTab,
  setActiveTab,
  specs,
  conversations = [],
  activeConversationId,
  setActiveConversationId,
  showHistory,
  setShowHistory,
  onDeleteConversation,
  speechTranscriptions = [],
  selectedSpeechTranscript,
  setSelectedSpeechTranscript,
  showSpeechHistory,
  setShowSpeechHistory,
  onDeleteSpeechTranscription,
  ttsOutputs = [],
  selectedTtsOutput,
  setSelectedTtsOutput,
  showTtsHistory,
  setShowTtsHistory,
  onDeleteTtsOutput,
  setShowDownloads,
  onToggleSidebar,
}) {
  return (
    <div className={`sidebar ${collapsed ? "collapsed" : ""}`}>
      <div>
        <div className="sidebar-logo">
          <Shield className="sidebar-logo-icon" />
          <span className="sidebar-logo-text">Local AI Studio</span>
          {!collapsed && (
            <button onClick={onToggleSidebar} title="Close sidebar" style={{ background: "none", border: "none", cursor: "pointer", color: "var(--md-sys-color-on-surface-variant)", padding: "4px", marginLeft: "auto", borderRadius: "8px" }}>
              <X size={18} />
            </button>
          )}
        </div>
        <div className="nav-list">
          <div className={`nav-item ${activeTab === "generator" ? "active" : ""}`} onClick={() => setActiveTab("generator")}>
            <Image size={20} /><span>Image Generator</span>
          </div>
          <div className={`nav-item ${activeTab === "video" ? "active" : ""}`} onClick={() => setActiveTab("video")}>
            <Film size={20} /><span>Video Generator</span>
          </div>

          <div className="nav-item-wrapper" style={{ display: "flex", flexDirection: "column" }}>
            <div className={`nav-item ${activeTab === "chat" ? "active" : ""}`} onClick={() => setActiveTab("chat")} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                <MessageSquare size={20} /><span>Text Chat</span>
              </div>
              <button onClick={(e) => { e.stopPropagation(); setShowHistory(!showHistory); }} style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", padding: "4px", borderRadius: "50%" }} title={showHistory ? "Hide" : "Show"}>
                {showHistory ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
            </div>
            {showHistory && conversations.length > 0 && (
              <div style={{ marginLeft: "32px", marginTop: "4px", display: "flex", flexDirection: "column", gap: "2px", maxHeight: "150px", overflowY: "auto" }}>
                {conversations.map(c => (
                  <div key={c.id || c.title} style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                    <button onClick={(e) => { e.stopPropagation(); setActiveTab("chat"); setActiveConversationId(c.id); }} className="sidebar-history-item" style={{ flex: 1, background: "none", border: "none", cursor: "pointer", color: "inherit", textAlign: "left", padding: "4px 8px", fontSize: "0.8rem", borderRadius: "4px", opacity: c.id === activeConversationId ? 1 : 0.7, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {c.title || "Unnamed Chat"}
                    </button>
                    <button onClick={(e) => { e.stopPropagation(); onDeleteConversation(c.id, e); }} style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", padding: "2px 4px" }} title="Delete">
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="nav-item-wrapper" style={{ display: "flex", flexDirection: "column" }}>
            <div className={`nav-item ${activeTab === "speech" ? "active" : ""}`} onClick={() => setActiveTab("speech")} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                <Mic size={20} /><span>Speech Transcriber</span>
              </div>
              <button onClick={(e) => { e.stopPropagation(); setShowSpeechHistory(!showSpeechHistory); }} style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", padding: "4px", borderRadius: "50%" }} title={showSpeechHistory ? "Hide" : "Show"}>
                {showSpeechHistory ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
            </div>
            {showSpeechHistory && speechTranscriptions.length > 0 && (
              <div style={{ marginLeft: "32px", marginTop: "4px", display: "flex", flexDirection: "column", gap: "2px", maxHeight: "150px", overflowY: "auto" }}>
                {speechTranscriptions.map((t, index) => {
                  const itemId = t?.filename || t?.metadata || t?.textFile || t?.id || String(index);
                  const selectedId = selectedSpeechTranscript?.filename || selectedSpeechTranscript?.metadata || selectedSpeechTranscript?.textFile || selectedSpeechTranscript?.id;
                  return (
                  <div key={itemId} style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                    <button onClick={(e) => { e.stopPropagation(); setActiveTab("speech"); setSelectedSpeechTranscript(t); }} className="sidebar-history-item" style={{ flex: 1, background: "none", border: "none", cursor: "pointer", color: "inherit", textAlign: "left", padding: "4px 8px", fontSize: "0.8rem", borderRadius: "4px", opacity: itemId === selectedId ? 1 : 0.7, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {t.name || t.displayName || t.sourceFilename || "Unnamed Transcript"}
                    </button>
                    <button onClick={(e) => { e.stopPropagation(); onDeleteSpeechTranscription(t, e); }} style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", padding: "2px 4px" }} title="Delete">
                      <Trash2 size={14} />
                    </button>
                  </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="nav-item-wrapper" style={{ display: "flex", flexDirection: "column" }}>
            <div className={`nav-item ${activeTab === "tts" ? "active" : ""}`} onClick={() => setActiveTab("tts")} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", boxSizing: "border-box" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                <Volume2 size={20} /><span>Text to Speech</span>
              </div>
              <button onClick={(e) => { e.stopPropagation(); setShowTtsHistory(!showTtsHistory); }} style={{ background: "none", border: "none", color: "inherit", cursor: "pointer", padding: "4px", borderRadius: "50%" }} title={showTtsHistory ? "Hide" : "Show"}>
                {showTtsHistory ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
              </button>
            </div>
            {showTtsHistory && ttsOutputs.length > 0 && (
              <div style={{ marginLeft: "32px", marginTop: "4px", display: "flex", flexDirection: "column", gap: "2px", maxHeight: "150px", overflowY: "auto" }}>
                {ttsOutputs.map((t, index) => {
                  const itemId = t?.filename || t?.audioFile || t?.id || String(index);
                  const selectedId = selectedTtsOutput?.filename || selectedTtsOutput?.audioFile || selectedTtsOutput?.id;
                  return (
                  <div key={itemId} style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                    <button onClick={(e) => { e.stopPropagation(); setActiveTab("tts"); setSelectedTtsOutput(t); }} className="sidebar-history-item" style={{ flex: 1, background: "none", border: "none", cursor: "pointer", color: "inherit", textAlign: "left", padding: "4px 8px", fontSize: "0.8rem", borderRadius: "4px", opacity: itemId === selectedId ? 1 : 0.7, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={t.filename || ""}>
                      {t.voiceName || t.filename || "Generated TTS"}
                    </button>
                    <button onClick={(e) => { e.stopPropagation(); onDeleteTtsOutput(t, e); }} style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", padding: "2px 4px" }} title="Delete">
                      <Trash2 size={14} />
                    </button>
                  </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className={`nav-item ${activeTab === "models" ? "active" : ""}`} onClick={() => setActiveTab("models")}>
            <FolderDown size={20} /><span>Model Manager</span>
          </div>
          <div className="nav-item" onClick={() => setShowDownloads?.(true)} style={{ cursor: "pointer" }}>
            <DownloadCloud size={20} /><span>Downloads</span>
          </div>
          <div className={`nav-item ${activeTab === "settings" ? "active" : ""}`} onClick={() => setActiveTab("settings")}>
            <Settings size={20} /><span>Settings</span>
          </div>
        </div>
      </div>

      <div className="sidebar-footer">
        <div className="sidebar-specs-header">
          <Terminal size={12} /><span>Host Specifications</span>
        </div>
        <div className="sidebar-specs-item" title={specs.cpu_name}>CPU: {specs.cpu_name}</div>
        <div className="sidebar-specs-item" title={specs.gpu_name}>GPU: {specs.gpu_name}</div>
        <div className="sidebar-specs-item">Memory: {specs.ram_total_gb?.toFixed(0)} GB RAM ({specs.cpu_cores_physical} Cores)</div>
        <div className="sidebar-specs-os">OS: {specs.os_name}</div>
      </div>
    </div>
  );
}

export default memo(Sidebar);
