import React, { useCallback, useEffect, useRef, useState } from "react";
import { DownloadCloud, LoaderCircle, Square, X } from "lucide-react";
import { getDownloadProgress, cancelModelDownload } from "../services/api";

export default function DownloadManager({ isOpen, onClose }) {
  const [downloads, setDownloads] = useState([]);
  const pollRef = useRef(null);

  const poll = useCallback(async () => {
    try {
      const status = await getDownloadProgress();
      if (status.active) {
        setDownloads([{
          id: status.filename || "unknown",
          filename: status.filename || "Downloading...",
          progress: status.progress === -1 ? 0 : status.progress,
          speed: status.speed || "",
          eta: status.eta || "",
          totalBytes: status.totalBytes || 0,
          downloadedBytes: status.downloadedBytes || 0,
          error: status.error || null,
        }]);
      } else {
        setDownloads([]);
      }
    } catch (_) {}
  }, []);

  useEffect(() => {
    if (isOpen) {
      poll();
      pollRef.current = setInterval(poll, 1000);
    }
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [isOpen, poll]);

  const handleCancel = async () => {
    try {
      await cancelModelDownload();
      setDownloads([]);
    } catch (_) {}
  };

  if (!isOpen) return null;

  return (
    <div style={{
      position: "fixed", bottom: 16, right: 16, zIndex: 1000,
      width: 380, maxHeight: 320, overflowY: "auto",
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
          {downloads.length > 0 && (
            <span style={{ fontSize: ".72rem", color: "var(--md-sys-color-outline)" }}>
              ({downloads.length} active)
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
          downloads.map((dl) => (
            <div key={dl.id} style={{
              padding: "10px 12px", borderRadius: 8,
              background: "var(--md-sys-color-surface-variant)",
              border: "1px solid var(--border-color)",
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                <LoaderCircle size={14} className="spin" style={{ flexShrink: 0 }} />
                <span style={{ flex: 1, fontSize: ".8rem", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {dl.filename}
                </span>
                <button className="m3-btn m3-btn-text" onClick={handleCancel} style={{ padding: "2px 6px", minHeight: 0, color: "#dc2626" }}>
                  <Square size={12} />
                </button>
              </div>
              <div style={{
                height: 6, borderRadius: 3, background: "var(--md-sys-color-surface)",
                overflow: "hidden", marginBottom: 4,
              }}>
                <div style={{
                  width: `${Math.min(100, Math.max(0, dl.progress))}%`,
                  height: "100%", borderRadius: 3,
                  background: "var(--md-sys-color-primary)",
                  transition: "width .3s ease",
                }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: ".7rem", color: "var(--md-sys-color-outline)" }}>
                <span>{dl.speed || `${Math.round(dl.progress)}%`}</span>
                <span>{dl.eta ? `ETA ${dl.eta}s` : dl.progress > 0 ? `${Math.round(dl.progress)}%` : ""}</span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
