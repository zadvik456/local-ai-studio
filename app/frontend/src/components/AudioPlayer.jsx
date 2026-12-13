import React, { useEffect, useRef, useState } from "react";
import { Pause, Play, Trash2 } from "lucide-react";

function fmtTime(value) {
  if (!Number.isFinite(value) || value <= 0) return "0:00";
  const total = Math.floor(value);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

// Themed replacement for the native <audio controls> widget: Chromium renders
// those controls light grey regardless of the app theme, which looked like a
// white patch on every dark theme.
export default function AudioPlayer({
  src,
  autoPlay = false,
  label = "",
  onDelete = null,
  deleteTitle = "Delete",
  style,
}) {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    setPlaying(false);
    setCurrent(0);
    setDuration(0);
    const el = audioRef.current;
    if (!el || !autoPlay) return;
    const attempt = el.play();
    if (attempt && typeof attempt.catch === "function") attempt.catch(() => {});
  }, [src, autoPlay]);

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      const attempt = el.play();
      if (attempt && typeof attempt.catch === "function") attempt.catch(() => {});
    } else {
      el.pause();
    }
  };

  const seek = (event) => {
    const el = audioRef.current;
    const next = Number(event.target.value);
    setCurrent(next);
    if (el) el.currentTime = next;
  };

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        width: "100%",
        boxSizing: "border-box",
        padding: "7px 9px",
        borderRadius: 10,
        background: "var(--md-sys-color-surface-variant)",
        border: "1px solid var(--border-color)",
        color: "var(--md-sys-color-on-surface)",
        ...style,
      }}
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        style={{ display: "none" }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrent(0);
        }}
        onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime || 0)}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration || 0)}
        onDurationChange={(event) => setDuration(event.currentTarget.duration || 0)}
      />
      <button
        type="button"
        onClick={toggle}
        title={playing ? "Pause" : "Play"}
        aria-label={playing ? "Pause audio" : "Play audio"}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: 30,
          height: 30,
          flex: "0 0 30px",
          border: "none",
          borderRadius: "50%",
          cursor: "pointer",
          background: "var(--md-sys-color-primary)",
          color: "var(--md-sys-color-on-primary)",
          padding: 0,
        }}
      >
        {playing ? <Pause size={13} /> : <Play size={13} style={{ marginLeft: 2 }} />}
      </button>
      <input
        type="range"
        min={0}
        max={duration || 0}
        step={0.01}
        value={Math.min(current, duration || 0)}
        onChange={seek}
        disabled={!duration}
        aria-label="Audio position"
        style={{
          flex: 1,
          minWidth: 48,
          height: 4,
          cursor: duration ? "pointer" : "default",
          accentColor: "var(--md-sys-color-primary)",
          background: "transparent",
        }}
      />
      <span
        style={{
          fontSize: ".7rem",
          fontVariantNumeric: "tabular-nums",
          color: "var(--md-sys-color-on-surface-variant)",
          whiteSpace: "nowrap",
        }}
      >
        {fmtTime(current)} / {fmtTime(duration)}
      </span>
      {label && (
        <span
          style={{
            fontSize: ".68rem",
            color: "var(--md-sys-color-outline)",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            maxWidth: 160,
          }}
          title={label}
        >
          {label}
        </span>
      )}
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          title={deleteTitle}
          aria-label={deleteTitle}
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 4,
            border: "none",
            borderRadius: 6,
            background: "transparent",
            cursor: "pointer",
            color: "var(--md-sys-color-error)",
          }}
        >
          <Trash2 size={13} />
        </button>
      )}
    </div>
  );
}
