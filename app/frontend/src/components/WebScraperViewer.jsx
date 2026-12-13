import React, { useEffect, useState, useCallback, useRef } from "react";
import { X, ChevronLeft, ChevronRight, Download, ExternalLink, Clipboard, Play, Image as ImageIcon, Save, Maximize2, Minimize2, Loader2, AlertCircle } from "lucide-react";
import { videoProxyUrl, resolveVideoUrl } from "../services/api";

function fmtDur(sec) {
  const s = Number(sec) || 0;
  if (!s) return "";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = Math.floor(s % 60);
  return h ? `${h}h${String(m).padStart(2, "0")}m` : `${m}:${String(r).padStart(2, "0")}`;
}

// Fullscreen viewer for scraped images AND videos.
// item (image): { url, thumbnail, title, provider, width, height }
// item (video): { videoUrl, pageUrl, embedUrl, thumbnail, title, provider, category, kind, referer, duration }
export default function WebScraperViewer({
  items = [],
  index = null,
  onClose,
  onSaveVideo,
  onKeepImage,
  downloading,
}) {
  const [idx, setIdx] = useState(index);
  const [imgFail, setImgFail] = useState(0); // 0=thumbnail, 1=url, 2=proxy url, 3=proxy thumb
  const [copying, setCopying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  // Resolving a page/embed video link into a direct playable file URL via the
  // server (tube sites only store page links in search results).
  const [resolvedSrc, setResolvedSrc] = useState(null); // { url, kind }
  const [resolving, setResolving] = useState(false);
  const [resolveDone, setResolveDone] = useState(false);
  const [iframeFailed, setIframeFailed] = useState(false);
  const mediaRef = useRef(null);
  const videoRef = useRef(null);

  const toggleFullscreen = useCallback(() => {
    const el = mediaRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
      setIsFullscreen(false);
    } else {
      el.requestFullscreen?.().catch(() => {});
      setIsFullscreen(true);
    }
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 768px)");
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  useEffect(() => { setIdx(index); setImgFail(0); setIframeFailed(false); }, [index]);

  const item = items[idx] || null;

  // Whenever the current item is a video that isn't a direct file, ask the
  // server to dig a direct mp4/webm URL out of its page/embed link.
  useEffect(() => {
    setResolvedSrc(null);
    setResolveDone(false);
    if (!item) return;
    const isImage = Boolean(item.url && !item.videoUrl && !item.embedUrl) || item.kind === "image";
    if (isImage) return;
    const candidate = String(item.pageUrl || item.videoUrl || "");
    if (!/^https?:\/\//i.test(candidate)) return;
    if (item.kind === "file" && /\.(mp4|webm|ogv|mov|m4v|mkv)$/i.test(String(item.videoUrl || "").split("?")[0])) return;
    let cancelled = false;
    (async () => {
      setResolving(true);
      const r = await resolveVideoUrl(candidate);
      if (cancelled) return;
      setResolving(false);
      setResolveDone(true);
      setResolvedSrc(r); // may be null if no direct file was found
    })();
    return () => { cancelled = true; };
  }, [idx, item, items.length]);

  const prev = useCallback(() => {
    setIdx((i) => (i == null ? i : (i - 1 + items.length) % items.length));
    setImgFail(0);
  }, [items.length]);
  const next = useCallback(() => {
    setIdx((i) => (i == null ? i : (i + 1) % items.length));
    setImgFail(0);
  }, [items.length]);

  useEffect(() => {
    if (!onClose) return;
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") prev();
      if (e.key === "ArrowRight") next();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, prev, next]);

  if (!item) return null;

  const isImage = Boolean(item.url && !item.videoUrl && !item.embedUrl) || item.kind === "image";
  const thumb = item.thumbnail || item.url || "";
  // Fallback chain for hotlink-protected image hosts (realbooru 302s without a
  // valid Referer): thumbnail → url → proxied url → proxied thumbnail.
  const imgSources = [thumb];
  if (item.url && item.url !== thumb) imgSources.push(item.url);
  imgSources.push(videoProxyUrl(item.url || thumb, item.referer || ""));
  if (thumb !== item.url) imgSources.push(videoProxyUrl(thumb, item.referer || ""));
  const currentImgSrc = imgSources[Math.min(imgFail, imgSources.length - 1)] || null;
  // Prefer a server-resolved direct file over the stored (page) link.
  const wonResolve = resolvedSrc && (resolvedSrc.kind === "file" || /\.(mp4|webm|ogv|mov|m4v|mkv)$/i.test(String(resolvedSrc.url || "").split("?")[0]));
  const effectiveVideoUrl = wonResolve ? resolvedSrc.url : item.videoUrl;
  const isFile = Boolean(effectiveVideoUrl) && /\.(mp4|webm|ogv|mov|m4v|mkv)$/i.test(String(effectiveVideoUrl).split("?")[0]);
  const isHls = !isFile && resolvedSrc && resolvedSrc.kind === "hls";
  const source = isFile ? videoProxyUrl(effectiveVideoUrl, item.referer) : null;
  const canDownload = isImage ? Boolean(item.url) : isFile;
  const playSrc = isFile ? source : null;

  const doDownload = () => {
    if (isImage) {
      const a = document.createElement("a");
      a.href = item.url;
      a.download = item.title || `scraped_${Date.now()}.jpg`;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } else if (isFile) {
      window.open(videoProxyUrl(effectiveVideoUrl, item.referer, true), "_blank", "noopener");
    } else if (item.videoUrl) {
      window.open(item.videoUrl, "_blank", "noopener");
    }
  };

  const doCopy = async () => {
    try {
      await navigator.clipboard.writeText(item.videoUrl || item.pageUrl || item.url || "");
      setCopying(true);
      setTimeout(() => setCopying(false), 1200);
    } catch (_) {}
  };

  const chipStyle = {
    padding: "2px 9px", borderRadius: "999px", fontSize: "0.68rem",
    fontWeight: 600, letterSpacing: "0.02em",
  };

  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 10000,
      background: "rgba(0,0,0,0.93)",
      display: "flex", flexDirection: "column", alignItems: "stretch",
      color: "#fff",
    }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {/* Header bar */}
      <div style={{
        display: "flex", alignItems: "center", gap: "10px",
        padding: "12px 16px", borderBottom: "1px solid rgba(255,255,255,0.12)",
      }}>
        <button onClick={prev} disabled={items.length < 2} title="Previous"
          style={{ ...navBtn, opacity: items.length < 2 ? 0.4 : 1 }}>
          <ChevronLeft size={20} />
        </button>
        <button onClick={next} disabled={items.length < 2} title="Next"
          style={{ ...navBtn, opacity: items.length < 2 ? 0.4 : 1 }}>
          <ChevronRight size={20} />
        </button>
        <span style={{ fontSize: "0.75rem", opacity: 0.7, minWidth: "64px" }}>
          {idx + 1} / {items.length}
        </span>
        <div style={{ flex: 1, display: "flex", alignItems: "center", gap: "8px", minWidth: 0, overflowX: isMobile ? "auto" : "hidden", whiteSpace: "nowrap" }}>
          <span style={{
            fontSize: "0.85rem", fontWeight: 600,
            overflow: "hidden", textOverflow: "ellipsis",
            maxWidth: isMobile ? "38vw" : "40vw",
          }}>
            {item.title || "Untitled"}
          </span>
          {item.provider && (
            <span style={{ ...chipStyle, background: "rgba(255,255,255,0.14)" }}>{item.provider}</span>
          )}
          {!isMobile && item.duration ? (
            <span style={{ ...chipStyle, background: "rgba(59,130,246,0.2)", color: "#93c5fd" }}>
              <Play size={10} style={{ verticalAlign: "-1px" }} /> {fmtDur(item.duration)}
            </span>
          ) : null}
          {item.width && item.height ? (
            <span style={{ ...chipStyle, background: "rgba(255,255,255,0.1)" }}>{item.width}×{item.height}</span>
          ) : null}
        </div>
        <button onClick={onClose} title="Close (Esc)" style={{ ...navBtn, background: "rgba(255,255,255,0.12)" }}>
          <X size={18} />
        </button>
      </div>

      {/* Body */}
      <div style={{
        flex: 1, display: "flex", alignItems: "center", justifyContent: "center",
        overflow: "hidden", padding: "16px", minHeight: 0,
      }}>
        {isImage ? (
          currentImgSrc ? (
            <img
              ref={mediaRef}
              src={currentImgSrc}
              alt={item.title || ""}
              onError={() => setImgFail((f) => f + 1)}
              style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", borderRadius: "8px", boxShadow: "0 8px 40px rgba(0,0,0,0.6)" }}
            />
          ) : (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "10px", opacity: 0.5, textAlign: "center" }}>
              <ImageIcon size={44} />
              <span style={{ fontSize: "0.8rem" }}>Image could not be loaded</span>
            </div>
          )
        ) : playSrc ? (
          <video
            ref={(el) => { videoRef.current = el; mediaRef.current = el; }}
            key={playSrc}
            src={playSrc}
            controls
            autoPlay
            playsInline
            poster={item.thumbnail ? (!item.referer ? item.thumbnail : videoProxyUrl(item.thumbnail, item.referer)) : ""}
            style={{ maxWidth: "100%", maxHeight: "100%", borderRadius: "8px" }}
          />
        ) : resolving ? (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "14px", textAlign: "center" }}>
            <Loader2 size={40} className="progress-spinner" style={{ opacity: 0.8 }} />
            <span style={{ fontSize: "0.82rem", opacity: 0.75 }}>
              Resolving a direct video link…
            </span>
          </div>
        ) : item.embedUrl && !iframeFailed ? (
          <iframe
            ref={mediaRef}
            key={item.embedUrl}
            src={item.embedUrl}
            title={item.title || "video"}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
            onError={() => setIframeFailed(true)}
            style={{
              width: "min(94vw, 1100px)", aspectRatio: "16 / 9", maxHeight: "80vh",
              border: "none", borderRadius: "8px", background: "#000",
            }}
          />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "14px", textAlign: "center" }}>
            {thumb ? (
              <img src={thumb} alt="" style={{ maxWidth: "70vw", maxHeight: "50vh", borderRadius: "8px", objectFit: "contain" }} />
            ) : <ImageIcon size={72} opacity="0.4" />}
            <span style={{ fontSize: "0.8rem", opacity: 0.7, maxWidth: "400px" }}>
              {isHls
                ? "This video streams as HLS (m3u8)."
                : resolveDone
                  ? "No direct video file was found on this page."
                  : iframeFailed
                    ? "Embed blocked by the source website."
                    : "This source doesn't support inline playback."}
            </span>
            <button className="m3-btn m3-btn-filled" onClick={() => window.open(item.pageUrl || item.videoUrl || item.url, "_blank", "noopener")}
              style={{ height: "38px", padding: "0 20px", fontSize: "0.82rem" }}>
              <ExternalLink size={14} /> Open in New Tab
            </button>
          </div>
        )}
      </div>

      {/* Footer actions */}
      <div style={{
        display: "flex", justifyContent: "center", gap: "10px", flexWrap: "wrap",
        padding: "12px 16px", borderTop: "1px solid rgba(255,255,255,0.12)",
      }}>
        {canDownload && (
          <button className="m3-btn m3-btn-filled" onClick={doDownload} disabled={downloading}
            style={{ height: "38px", padding: "0 18px", fontSize: "0.78rem" }}>
            <Download size={14} /> Download
          </button>
        )}
        {(isImage || playSrc || item.embedUrl) && (
          <button className="m3-btn m3-btn-outlined" onClick={toggleFullscreen}
            style={{ height: "38px", padding: "0 18px", fontSize: "0.78rem", borderColor: "rgba(255,255,255,0.3)", color: "#fff" }}>
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />} {isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
          </button>
        )}
        {onSaveVideo && isFile && (
          <button className="m3-btn m3-btn-outlined" onClick={() => onSaveVideo(item)} disabled={downloading}
            style={{ height: "38px", padding: "0 18px", fontSize: "0.78rem", borderColor: "rgba(255,255,255,0.3)", color: "#fff" }}>
            <Save size={14} /> {downloading ? "Saving…" : "Add to Video Outputs"}
          </button>
        )}
        {onKeepImage && isImage && (
          <button className="m3-btn m3-btn-outlined" onClick={() => onKeepImage(item)}
            style={{ height: "38px", padding: "0 18px", fontSize: "0.78rem", borderColor: "rgba(255,255,255,0.3)", color: "#fff" }}>
            <Save size={14} /> Keep
          </button>
        )}
        {(item.videoUrl || item.pageUrl || item.url) && (
          <button className="m3-btn m3-btn-outlined" onClick={() => window.open(item.videoUrl || item.pageUrl || item.url, "_blank", "noopener")}
            style={{ height: "38px", padding: "0 18px", fontSize: "0.78rem", borderColor: "rgba(255,255,255,0.3)", color: "#fff" }}>
            <ExternalLink size={14} /> Open
          </button>
        )}
        {(item.videoUrl || item.pageUrl || item.url) && (
          <button className="m3-btn m3-btn-outlined" onClick={doCopy}
            style={{ height: "38px", padding: "0 18px", fontSize: "0.78rem", borderColor: "rgba(255,255,255,0.3)", color: "#fff" }}>
            <Clipboard size={14} /> {copying ? "Copied!" : "Copy URL"}
          </button>
        )}
      </div>
    </div>
  );
}

const navBtn = {
  background: "rgba(255,255,255,0.08)", border: "none", color: "#fff",
  width: "36px", height: "36px", borderRadius: "8px", cursor: "pointer",
  display: "flex", alignItems: "center", justifyContent: "center", padding: 0,
};