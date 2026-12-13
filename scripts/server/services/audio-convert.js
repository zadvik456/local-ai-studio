"use strict";

// Audio format conversion for Speech (whisper.cpp) and TTS voice uploads.
// whisper.cpp and the TTS voice loaders read WAV only, so every other upload is
// converted to a PCM16 WAV with FFmpeg before it is used.
//
// The temp files stay on the Ventoy drive (DIRS.tmp) — see the portability rule.

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const { DIRS } = require("./env");

const SUPPORTED_FORMATS = [
  "WAV", "AIFF", "AU", "DSD", "RAW", "FLAC", "ALAC", "M4A", "APE", "WavPack",
  "WMA", "TTA", "SHN", "MP3", "AAC", "OGG", "Opus", "MPC", "RA", "GSM",
  "ADX", "ATRAC", "MP2", "Speex", "M4B", "AA", "AAX", "MIDI", "CDA",
];

const SUPPORTED_LABEL = SUPPORTED_FORMATS.join(", ");

const SUPPORTED_EXTENSIONS = [
  ".wav", ".aif", ".aiff", ".au", ".snd", ".dsf", ".dff", ".raw", ".flac",
  ".alac", ".m4a", ".mp4", ".ape", ".wv", ".wma", ".tta", ".shn", ".mp3",
  ".aac", ".ogg", ".oga", ".opus", ".mpc", ".ra", ".rm", ".gsm", ".adx",
  ".atrac", ".aa3", ".mp2", ".spx", ".m4b", ".aa", ".aax", ".mid", ".midi",
  ".cda",
];

let ffmpegCache;

// FFmpeg is a host tool here, never a download: the launcher's system FFmpeg is
// fine. It only reads/writes the temp files we give it inside app/.
function findFfmpeg() {
  if (ffmpegCache !== undefined) return ffmpegCache;
  const exe = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  const candidates = [
    process.env.FFMPEG_PATH,
    path.join(DIRS.tools, "ffmpeg", exe),
    exe,
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const probe = spawnSync(candidate, ["-version"], { stdio: "ignore", windowsHide: true, timeout: 10000 });
      if (!probe.error && probe.status === 0) {
        ffmpegCache = candidate;
        return ffmpegCache;
      }
    } catch (_) {}
  }
  ffmpegCache = null;
  return ffmpegCache;
}

function isWaveBuffer(buffer) {
  return Boolean(buffer && buffer.length > 44 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WAVE");
}

function extensionOf(filename) {
  const ext = path.extname(String(filename || "")).toLowerCase();
  return ext && ext !== "." ? ext : "";
}

function stampName() {
  return `audio-conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function unsupportedError(filename, detail) {
  const label = extensionOf(filename) || (detail ? "unknown" : "");
  const head = label ? `Unsupported format "${label}".` : "Unsupported format.";
  return new Error(`${head} Upload any of these supported formats: ${SUPPORTED_LABEL}.${detail ? ` (${detail})` : ""}`);
}

// Convert any audio buffer to a PCM16 WAV buffer.
// options: { filename, sampleRate (default 16000), channels (default 1), timeout }
function toWav(buffer, options = {}) {
  return new Promise((resolve, reject) => {
    if (!buffer || !buffer.length) {
      reject(new Error("No audio was uploaded."));
      return;
    }
    const ext = extensionOf(options.filename) || ".bin";
    const inPath = path.join(DIRS.tmp, `${stampName()}${ext}`);
    const outPath = path.join(DIRS.tmp, `${stampName()}.wav`);
    const cleanup = () => {
      try { fs.unlinkSync(inPath); } catch (_) {}
      try { fs.unlinkSync(outPath); } catch (_) {}
    };
    const ffmpeg = findFfmpeg();
    if (!ffmpeg) {
      cleanup();
      reject(new Error(`Audio conversion needs FFmpeg, which was not found. Install FFmpeg or set FFMPEG_PATH. Supported upload formats: ${SUPPORTED_LABEL}.`));
      return;
    }
    try {
      fs.mkdirSync(DIRS.tmp, { recursive: true });
      fs.writeFileSync(inPath, buffer);
    } catch (err) {
      cleanup();
      reject(new Error(`Could not write the uploaded audio: ${err.message}`));
      return;
    }
    const args = ["-hide_banner", "-nostdin", "-y", "-i", inPath, "-vn"];
    const channels = Number(options.channels) || 1;
    const sampleRate = Number(options.sampleRate) || 16000;
    args.push("-ac", String(channels));
    // keepSampleRate keeps the source rate (best for voice cloning clips).
    if (!options.keepSampleRate) args.push("-ar", String(sampleRate));
    args.push("-c:a", "pcm_s16le", "-f", "wav", outPath);

    const proc = spawnSync(ffmpeg, args, {
      windowsHide: true,
      timeout: Number(options.timeout) || 180000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const stderr = proc.stderr ? proc.stderr.toString() : "";
    if (proc.error || proc.status !== 0) {
      cleanup();
      reject(unsupportedError(options.filename));
      return;
    }
    let wav;
    try {
      wav = fs.readFileSync(outPath);
    } catch (err) {
      cleanup();
      reject(new Error(`Could not read the converted audio: ${err.message}`));
      return;
    }
    cleanup();
    if (!isWaveBuffer(wav)) {
      reject(unsupportedError(options.filename, "FFmpeg produced no audio"));
      return;
    }
    resolve(wav);
  });
}

// Convert only when needed: a WAV upload is passed through unchanged unless a
// target sample rate is requested.
async function ensureWav(buffer, options = {}) {
  if (isWaveBuffer(buffer) && !options.alwaysConvert) return buffer;
  return await toWav(buffer, options);
}

module.exports = {
  SUPPORTED_FORMATS,
  SUPPORTED_LABEL,
  SUPPORTED_EXTENSIONS,
  findFfmpeg,
  isWaveBuffer,
  toWav,
  ensureWav,
  extensionOf,
};
