import React, { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle, DownloadCloud, LoaderCircle, Square, X, AlertCircle } from "lucide-react";
import { getDownloads, cancelModelDownload, formatBytes } from "../services/api";

const FINISHED = new Set(["complete", "error", "canceled", "cancelled"]);

function fmtSpeed(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return "";
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.round(value / 1024)} KB/s`;
}

function fmtEta(seconds) {
  const value = Number(seconds) || 0;
  if (value <= 0) return "";
  if (value >= 3600) return `${Math.floor(value / 3600)}h ${Math.round((value % 3600) / 60)}m left`;
  if (value >= 60) return `${Math.floor(value / 60)}m ${Math.round(value % 60)}s left`;
  return `${Math.round(value)}s left`;
}

export default function DownloadManager({ isOpen, onClose }) {
  const [downloads, setDownloads] = useState([]);
  const pollRef = useRef(null);

  const poll = useCallback(async () => {
    const list = await getDownloads();
    setDownloads(Array.isArray(list) ? list : []);
  }, []);

  useEffect(() => {
    if (isOpen) {
      poll();
      pollRef.current = setInterval(poll, 1000);
    }
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [isOpen, poll]);

  const handleCancel = async (entry) => {
    try {
      await cancelModelDownload();
      poll();
    } catch (_) {}
  };

  if (!isOpen) return null;

  const activeCount = downloads.filter((d) => !FINISHED.has(d.status)).length;

  return (
    <div style={{
      position: "fixed", bottom: 16, right: 16, zIndex: 1000,
      width: 400, maxHeight: 380, overflowY: "auto",
      borderRadius: 12, background: "var(--md-sys-color-surface-container-high, #1e1e2e)",
      border: "1px solid var(--border-color)", boxShadow: "0 8px 32px rgba(0,0,0,.35)",
      display: "flex", flexDirection: "column",
    }}>
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        padding: "10px 14px", borderBottom: "1px solid var(--border-color)",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: ".85rem", fontWeight: 600 }}>
          <DownloadCloud size={16} />
          <span>Downloads</span>
          {activeCount > 0 && (
            <span style={{ fontSize: ".72rem", color: "var(--md-sys-color-outline)" }}>
              ({activeCount} active)
            </span>
          )}
        </div>
        <button className="m3-btn m3-btn-text" onClick={onClose} style={{ padding: "4px", minHeight: 0 }}>
          <X size={16} />
        </button>
      </div>

      <div style={{ padding: "8px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
        {downloads.length === 0 ? (
          <div style={{ padding: "16px 0", textAlign: "center", fontSize: ".8rem", color: "var(--md-sys-color-outline)" }}>
            No active downloads.
          </div>
        ) : (
          downloads.map((dl) => {
            const done = dl.status === "complete";
            const failed = dl.status === "error";
            const percent = Math.min(100, Math.max(0, Number(dl.progress) || 0));
            const total = Number(dl.totalBytes) || 0;
            const got = Number(dl.downloadedBytes) || 0;
            return (
              <div key={`${dl.kind}-${dl.id || dl.filename}`} style={{
                padding: "10px 12px", borderRadius: 8,
                background: "var(--md-sys-color-surface-variant)",
                border: "1px solid var(--border-color)",
              }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                  {failed
                    ? <AlertCircle size={14} style={{ flexShrink: 0, color: "#dc2626" }} />
                    : done
                      ? <CheckCircle size={14} style={{ flexShrink: 0, color: "#059669" }} />
                      : <LoaderCircle size={14} className="spin" style={{ flexShrink: 0 }} />}
                  <span style={{ flex: 1, fontSize: ".8rem", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={dl.filename}>
                    {dl.filename}
                  </span>
                  {!done && !failed && dl.kind === "model" && (
                    <button className="m3-btn m3-btn-text" onClick={() => handleCancel(dl)} style={{ padding: "2px 6px", minHeight: 0, color: "#dc2626" }} title="Cancel">
                      <Square size={12} />
                    </button>
                  )}
                </div>
                <div style={{
                  height: 6, borderRadius: 3, background: "var(--md-sys-color-surface)",
                  overflow: "hidden", marginBottom: 4,
                }}>
                  <div style={{
                    width: `${done ? 100 : percent}%`,
                    height: "100%", borderRadius: 3,
                    background: failed ? "#dc2626" : done ? "#059669" : "var(--md-sys-color-primary)",
                    transition: "width .3s ease",
                  }} />
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: ".7rem", color: "var(--md-sys-color-outline)" }}>
                  <span>
                    {done ? "Done" : failed ? (dl.error || "Failed") : `${percent.toFixed(1)}%`}
                    {total > 0 && !done && !failed ? ` · ${formatBytes(got)} / ${formatBytes(total)}` : ""}
                  </span>
                  <span>{failed ? "" : done ? formatBytes(total || got) : [fmtSpeed(dl.speedBytes), fmtEta(dl.eta)].filter(Boolean).join(" · ")}</span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
