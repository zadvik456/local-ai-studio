"use strict";

// GGUF header inspection for TTS models.
//
// audio.cpp loads a GGUF directly and builds each tensor from the header. Some
// community packages are built incorrectly: for VibeVoice the convolution
// weights (convtr / mixer kernels) must stay in a plain 16-bit layout, because
// a quantized row block cannot describe a 3-wide kernel. A package that
// quantizes them loads in no audio.cpp version and fails with the confusing
// message "quantized tensor byte size mismatch". This module reads only the
// header and reports such a package in plain words before it is loaded.

const fs = require("fs");

const GGML_TYPES = {
  0: { name: "F32", block: 1, bytes: 4 },
  1: { name: "F16", block: 1, bytes: 2 },
  2: { name: "Q4_0", block: 32, bytes: 18 },
  3: { name: "Q4_1", block: 32, bytes: 20 },
  6: { name: "Q5_0", block: 32, bytes: 22 },
  7: { name: "Q5_1", block: 32, bytes: 24 },
  8: { name: "Q8_0", block: 32, bytes: 34 },
  9: { name: "Q8_1", block: 32, bytes: 36 },
  10: { name: "Q2_K", block: 256, bytes: 84 },
  11: { name: "Q3_K", block: 256, bytes: 110 },
  12: { name: "Q4_K", block: 256, bytes: 144 },
  13: { name: "Q5_K", block: 256, bytes: 176 },
  14: { name: "Q6_K", block: 256, bytes: 210 },
  15: { name: "Q8_K", block: 256, bytes: 292 },
  16: { name: "IQ2_XXS", block: 256, bytes: 66 },
  17: { name: "IQ2_XS", block: 256, bytes: 74 },
  18: { name: "IQ3_XXS", block: 256, bytes: 98 },
  19: { name: "IQ1_S", block: 256, bytes: 50 },
  20: { name: "IQ4_NL", block: 32, bytes: 18 },
  30: { name: "BF16", block: 1, bytes: 2 },
};

const K_QUANT = new Set([10, 11, 12, 13, 14, 15]);

function typeName(type) {
  return (GGML_TYPES[type] && GGML_TYPES[type].name) || `type ${type}`;
}

function readHeader(file, maxHeaderBytes = 96 * 1024 * 1024) {
  const size = fs.statSync(file).size;
  const want = Math.min(size, maxHeaderBytes);
  const buf = Buffer.alloc(want);
  const fd = fs.openSync(file, "r");
  try {
    let read = 0;
    while (read < want) {
      const n = fs.readSync(fd, buf, read, want - read, read);
      if (n <= 0) break;
      read += n;
    }
    return { buf: read === want ? buf : buf.subarray(0, read), size };
  } finally {
    fs.closeSync(fd);
  }
}

function parseGguf(file) {
  const { buf, size } = readHeader(file);
  let off = 0;
  const need = (n) => {
    if (off + n > buf.length) throw new Error("header is larger than 96 MB");
  };
  const u8 = () => { need(1); const v = buf.readUInt8(off); off += 1; return v; };
  const u16 = () => { need(2); const v = buf.readUInt16LE(off); off += 2; return v; };
  const u32 = () => { need(4); const v = buf.readUInt32LE(off); off += 4; return v; };
  const i32 = () => { need(4); const v = buf.readInt32LE(off); off += 4; return v; };
  const u64 = () => { need(8); const v = Number(buf.readBigUInt64LE(off)); off += 8; return v; };
  const f32 = () => { need(4); const v = buf.readFloatLE(off); off += 4; return v; };
  const str = () => {
    const n = u64();
    need(n);
    const s = buf.toString("utf8", off, off + n);
    off += n;
    return s;
  };

  need(4);
  const magic = buf.toString("ascii", 0, 4);
  if (magic !== "GGUF") throw new Error("not a GGUF file");
  off = 4;
  const version = u32();
  if (version < 2 || version > 3) throw new Error(`unsupported GGUF version ${version}`);
  const tensorCount = u64();
  const kvCount = u64();

  const meta = {};
  const skipValue = (type) => {
    switch (type) {
      case 0: u8(); return;
      case 1: u8(); return;
      case 2: u16(); return;
      case 3: u16(); return;
      case 4: u32(); return;
      case 5: i32(); return;
      case 6: f32(); return;
      case 7: u8(); return;
      case 8: str(); return;
      case 10: u64(); return;
      case 11: { need(8); const v = buf.readBigInt64LE(off); off += 8; return v; }
      case 12: { need(8); const v = buf.readDoubleLE(off); off += 8; return v; }
      case 9: {
        const itemType = u32();
        const count = u64();
        for (let i = 0; i < count; i++) skipValue(itemType);
        return;
      }
      default:
        throw new Error(`unknown metadata type ${type}`);
    }
  };

  try {
    for (let i = 0; i < kvCount; i++) {
      const key = str();
      const type = u32();
      if (type === 8) {
        meta[key] = str();
      } else if (type === 4 || type === 5) {
        meta[key] = type === 4 ? u32() : i32();
      } else if (type === 9) {
        const itemType = u32();
        const count = u64();
        if (itemType === 8 && count <= 400000 && key.startsWith("audiocpp.tensor_names")) {
          const arr = new Array(count);
          for (let j = 0; j < count; j++) arr[j] = str();
          meta[key] = arr;
        } else if ((itemType === 4 || itemType === 5) && count <= 400000 && key === "audiocpp.tensor_ranks") {
          const arr = new Array(count);
          for (let j = 0; j < count; j++) arr[j] = itemType === 4 ? u32() : i32();
          meta[key] = arr;
        } else {
          for (let j = 0; j < count; j++) skipValue(itemType);
        }
      } else {
        skipValue(type);
      }
    }

    const tensors = [];
    for (let i = 0; i < tensorCount; i++) {
      const name = str();
      const rank = u32();
      const dims = new Array(rank);
      for (let d = 0; d < rank; d++) dims[d] = u64();
      const type = u32();
      const offset = u64();
      tensors.push({ name, dims, type, offset });
    }
    return { size, meta, tensors, headerBytes: off };
  } catch (err) {
    // A header that cannot be read is still a useful answer: the file is cut
    // short or not a real GGUF.
    return { size, meta, tensors: [], headerBytes: off, headerError: err.message };
  }
}

// Compare the stored tensor bytes with the tensor table, and catch the known
// broken VibeVoice packages.
const cache = new Map();

function inspectGguf(file) {
  let key = "";
  try {
    const stat = fs.statSync(file);
    key = `${file}:${stat.size}:${stat.mtimeMs}`;
    if (cache.has(key)) return cache.get(key);
  } catch (_) {}
  const result = inspectGgufUncached(file);
  if (key) {
    if (cache.size > 40) cache.clear();
    cache.set(key, result);
  }
  return result;
}

function inspectGgufUncached(file) {
  let parsed;
  try {
    parsed = parseGguf(file);
  } catch (err) {
    return { ok: false, code: "not-gguf", error: `This file is not a readable GGUF model: ${err.message}.` };
  }
  const { size, meta, tensors, headerBytes, headerError } = parsed;
  if (headerError) {
    return { ok: false, code: "truncated", error: `This GGUF model is cut short: its header ends before all tensors are listed (${headerError}). Download it again.` };
  }

  const family = String(meta["audiocpp.model_spec.family"] || meta["general.architecture"] || "").toLowerCase();
  const names = Array.isArray(meta["audiocpp.tensor_names"]) ? meta["audiocpp.tensor_names"] : null;

  let dataStart = headerBytes;
  let maxEnd = 0;
  for (const tensor of tensors) {
    const spec = GGML_TYPES[tensor.type];
    if (!spec) {
      return { ok: false, code: "unknown-type", error: `This GGUF model uses an unknown tensor type (${tensor.type}) for ${tensor.name}. It needs a newer audio.cpp build.` };
    }
    const elements = tensor.dims.reduce((a, v) => a * v, 1);
    const end = dataStart + tensor.offset + Math.ceil(elements / spec.block) * spec.bytes;
    if (end > maxEnd) maxEnd = end;
  }
  if (maxEnd > size) {
    return {
      ok: false,
      code: "truncated",
      error: `This GGUF model is incomplete: it needs ${Math.ceil(maxEnd / 1048576)} MB but the file has ${Math.floor(size / 1048576)} MB. Download it again.`,
    };
  }

  if (family === "vibevoice") {
    const quantizedConvs = [];
    for (const tensor of tensors) {
      const match = /^_audiocpp\.(\d+)$/.exec(tensor.name);
      if (!match) continue;
      if (!K_QUANT.has(tensor.type)) continue;
      const real = (names && names[Number(match[1])]) || "";
      if (/conv|upsample|mixer/i.test(real) || !real) {
        quantizedConvs.push({ name: real || tensor.name, type: tensor.type });
      }
    }
    if (quantizedConvs.length) {
      const types = [...new Set(quantizedConvs.map((item) => typeName(item.type)))].join(", ");
      return {
        ok: false,
        code: "vibevoice-quantized-conv",
        family,
        error:
          `This VibeVoice file cannot load. ${quantizedConvs.length} convolution weights are stored as ${types}, ` +
          "and audio.cpp needs those weights in a 16-bit layout. The package was built incorrectly. " +
          "Delete it and install \"VibeVoice 1.5B Q8_0\" from the TTS model library (about 3.2 GB).",
      };
    }
  }

  return { ok: true, family, weightType: meta["audiocpp.weight_type"] || "", tensorCount: tensors.length };
}

module.exports = { inspectGguf, typeName };
