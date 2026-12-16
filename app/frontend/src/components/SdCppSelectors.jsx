import React from "react";

// Every sampling method, scheduler and option the installed sd.cpp server
// accepts (`sd-server --help`). Values are sent to the backend as-is.
export const SD_SAMPLERS = [
  "euler", "euler_a", "heun", "dpm2", "dpm++2s_a", "dpm++2m", "dpm++2mv2",
  "ipndm", "ipndm_v", "lcm", "ddim_trailing", "tcd", "res_multistep", "res_2s",
  "er_sde", "euler_cfg_pp", "euler_a_cfg_pp", "euler_ge", "dpm++2m_sde",
  "dpm++2m_sde_bt", "lms",
];
export const SD_SCHEDULERS = [
  "auto", "discrete", "karras", "exponential", "ays", "gits", "sgm_uniform",
  "simple", "smoothstep", "kl_optimal", "lcm", "bong_tangent", "ltx2",
  "logit_normal", "flux2", "flux", "beta", "llada_image",
];
export const SD_RNGS = ["std_default", "cuda", "cpu"];
export const SD_PREDICTIONS = [
  "eps", "v", "edm_v", "flow", "flux_flow", "sefi_flow", "minit2i_flow",
  "sensenova_u1_flow", "flux3_flow", "h3_av_flow", "ming_image_flow",
];
export const SD_LORA_APPLY_MODES = ["auto", "immediately", "at_runtime"];

// Field definitions. `key` is the constraint/settings key. These keys are
// collected by api.js (sd_options) and mapped to sd-server flags in serve.cjs.
const GROUPS = [
  {
    title: "Sampling",
    open: true,
    fields: [
      { key: "sampler", label: "Sampler", type: "select", options: SD_SAMPLERS, fallback: "euler_a" },
      { key: "scheduler", label: "Scheduler", type: "select", options: SD_SCHEDULERS, fallback: "auto" },
      { key: "rng", label: "RNG", type: "select", options: SD_RNGS, optional: true },
      { key: "samplerRng", label: "Sampler RNG", type: "select", options: SD_RNGS, optional: true },
      { key: "prediction", label: "Prediction", type: "select", options: SD_PREDICTIONS, optional: true },
      { key: "loraApplyMode", label: "LoRA apply mode", type: "select", options: SD_LORA_APPLY_MODES, optional: true },
      { key: "steps", label: "Steps", type: "int", fallback: 20, min: 1, max: 1000 },
      { key: "cfgScale", label: "CFG scale", type: "number", fallback: 7, min: 0, max: 100, step: 0.1 },
      { key: "clipSkip", label: "CLIP skip", type: "int", fallback: 1, min: 1, max: 12 },
      { key: "guidance", label: "Guidance (flow models)", type: "number", fallback: 0, min: 0, max: 100, step: 0.5 },
      { key: "seed", label: "Seed (-1 = random)", type: "int", fallback: -1 },
      { key: "eta", label: "ETA (blank = auto)", type: "number", min: 0, max: 5, step: 0.05 },
      { key: "flowShift", label: "Flow shift (blank = auto)", type: "number", step: 0.1 },
      { key: "imgCfgScale", label: "Image CFG scale (blank = CFG)", type: "number", min: 0, step: 0.1 },
      { key: "controlStrength", label: "Control strength (blank = 0.9)", type: "number", min: 0, max: 1, step: 0.05 },
      { key: "moeBoundary", label: "MoE boundary (blank = 0.875)", type: "number", min: 0, max: 1, step: 0.005 },
      { key: "highNoiseSteps", label: "High-noise steps (blank = -1)", type: "int", min: -1 },
      { key: "batchCount", label: "Batch count (blank = 1)", type: "int", min: 1 },
      { key: "strength", label: "Strength (blank = 0.75)", type: "number", min: 0, max: 1, step: 0.05 },
      { key: "vaceStrength", label: "VACE strength (blank = auto)", type: "number", step: 0.05 },
      { key: "sigmas", label: "Sigmas (custom list or preset)", type: "text", placeholder: '14.61,7.8,3.5,0.0' },
      { key: "extraSampleArgs", label: "Extra sample args", type: "text", placeholder: 'threshold=0.25' },
      { key: "circular", label: "Circular padding", type: "bool" },
      { key: "circularX", label: "Circular on X axis", type: "bool" },
      { key: "circularY", label: "Circular on Y axis", type: "bool" },
    ],
  },
  {
    title: "Model, Context & Server",
    fields: [
      { key: "type", label: "Weight type (blank = file type)", type: "text", placeholder: "f16, q4_K, q8_0..." },
      { key: "vaeFormat", label: "VAE latent format", type: "select", options: ["auto", "flux", "sd3", "flux2", "wan"], optional: true },
      { key: "modelArgs", label: "Model args (key=value)", type: "text" },
      { key: "tensorTypeRules", label: "Tensor type rules", type: "text", placeholder: "^vae\\.=f16,model\\.=q8_0" },
      { key: "paramsBackend", label: "Params backend", type: "text", placeholder: "disk, cpu, diffusion=disk" },
      { key: "splitMode", label: "Split mode", type: "text", placeholder: "layer or row" },
      { key: "rpcServers", label: "RPC servers", type: "text", placeholder: "localhost:50052" },
      { key: "maxVram", label: "Max VRAM (GB or list)", type: "text", placeholder: "6 or cuda0=6,vulkan0=4" },
      { key: "conditioningCacheSize", label: "Conditioning cache size", type: "int", min: 0 },
      { key: "weightResidencyTtl", label: "Weight residency TTL (s)", type: "int" },
      { key: "logLevel", label: "Log level", type: "select", options: ["debug", "verbose", "info", "warn", "error"], optional: true },
      { key: "maxPendingJobs", label: "Max pending jobs", type: "int", min: 1 },
      { key: "completedTtlSeconds", label: "Completed job TTL (s)", type: "int", min: 0 },
      { key: "noMediaView", label: "Disable media view", type: "bool" },
      { key: "disablePrefetch", label: "Disable weight prefetch", type: "bool" },
      { key: "disableSegmentedCompute", label: "Disable segmented compute", type: "bool" },
      { key: "forceSdxlVaeConvScale", label: "Force SDXL VAE conv scale", type: "bool" },
      { key: "mmap", label: "Memory-map model", type: "bool" },
      { key: "sageAttn", label: "SageAttention (CUDA)", type: "bool" },
      { key: "taesdPreviewOnly", label: "TAESD preview only", type: "bool" },
      { key: "linearScale", label: "Linear scale (blank = model)", type: "number", step: 0.05 },
      { key: "attnScale", label: "Attention scale (blank = model)", type: "number", step: 0.05 },
      { key: "linearType", label: "Linear type", type: "text", placeholder: "auto, dit=i8, i8,te=raw" },
      { key: "convDirect", label: "Conv direct", type: "text", placeholder: "auto, vae=off" },
      { key: "flashAttnMode", label: "Flash attention mode", type: "select", options: ["auto", "on", "off"], optional: true },
      { key: "autoFit", label: "Auto fit", type: "select", options: ["on", "off"], optional: true },
      { key: "clipVision", label: "CLIP vision file", type: "text" },
      { key: "llmVision", label: "LLM vision file", type: "text" },
      { key: "audioEncoder", label: "Audio encoder file", type: "text" },
      { key: "taesd", label: "TAESD file", type: "text" },
      { key: "controlNet", label: "ControlNet file", type: "text" },
      { key: "embdDir", label: "Embeddings directory", type: "text" },
      { key: "hiresUpscalersDir", label: "High-res upscalers directory", type: "text" },
      { key: "upscaleModel", label: "Upscale model (ESRGAN)", type: "text" },
    ],
  },
  {
    title: "High-res Fix & Upscale",
    fields: [
      { key: "hires", label: "Enable high-res fix", type: "bool" },
      { key: "hiresUpscaler", label: "High-res upscaler", type: "text", placeholder: "Latent" },
      { key: "hiresScale", label: "High-res scale", type: "number", step: 0.1, min: 0 },
      { key: "hiresWidth", label: "High-res width (0 = scale)", type: "int", min: 0 },
      { key: "hiresHeight", label: "High-res height (0 = scale)", type: "int", min: 0 },
      { key: "hiresSteps", label: "High-res steps (0 = steps)", type: "int", min: 0 },
      { key: "hiresDenoisingStrength", label: "High-res denoising", type: "number", min: 0, max: 1, step: 0.05 },
      { key: "hiresUpscaleTileSize", label: "High-res upscaler tile size", type: "int", min: 1 },
      { key: "hiresSigmas", label: "High-res sigmas", type: "text" },
      { key: "upscaleRepeats", label: "ESRGAN repeats", type: "int", min: 1 },
      { key: "upscaleTileSize", label: "ESRGAN tile size", type: "int", min: 1 },
    ],
  },
  {
    title: "VAE, Tiling & Cache",
    fields: [
      { key: "temporalTiling", label: "Temporal tiling", type: "bool" },
      { key: "vaeTileSizeSpec", label: "VAE tile size", type: "text", placeholder: "256x256 or 256" },
      { key: "vaeRelativeTileSize", label: "VAE relative tile size", type: "text", placeholder: "0.5 or 4" },
      { key: "vaeTileOverlap", label: "VAE tile overlap", type: "number", min: 0, max: 1, step: 0.05 },
      { key: "extraTilingArgs", label: "Extra tiling args", type: "text" },
      { key: "disableImageMetadata", label: "Disable image metadata", type: "bool" },
      { key: "cacheMode", label: "Cache mode", type: "select", options: ["easycache", "ucache", "dbcache", "taylorseer", "cache-dit", "spectrum"], optional: true },
      { key: "cacheOption", label: "Cache option", type: "text", placeholder: "threshold=0.25" },
      { key: "scmMask", label: "SCM mask", type: "text", placeholder: "1,1,1,0,0,1" },
      { key: "scmPolicy", label: "SCM policy", type: "select", options: ["dynamic", "static"], optional: true },
      { key: "qwenImageLayers", label: "Qwen Image layers", type: "int", min: 1 },
      { key: "videoFrames", label: "Video frames", type: "int", min: 1 },
      { key: "fps", label: "FPS", type: "int", min: 1 },
    ],
  },
];

// All sd.cpp option keys (used by api.js to send sd_options).
export const SD_CPP_OPTION_KEYS = GROUPS.flatMap((g) => g.fields.map((f) => f.key));

const labelStyle = { fontSize: "0.72rem", color: "var(--md-sys-color-outline)" };

function Field({ field, constraints, setConstraints, disabled }) {
  const c = constraints || {};
  const set = (patch) => setConstraints?.((prev) => ({ ...(prev || {}), ...patch }));
  const raw = c[field.key];

  if (field.type === "bool") {
    const checked = raw === true;
    return (
      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.78rem", padding: "6px 0", cursor: "pointer" }}>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => set({ [field.key]: e.target.checked })}
          disabled={disabled}
        />
        <span>{field.label}</span>
      </label>
    );
  }

  if (field.type === "select") {
    const value = raw ?? (field.optional ? "" : field.fallback ?? "");
    return (
      <div>
        <span style={labelStyle}>{field.label}</span>
        <select
          className="m3-input"
          value={value}
          onChange={(e) => set({ [field.key]: e.target.value || (field.optional ? null : field.fallback ?? null) })}
          disabled={disabled}
        >
          {field.optional && <option value="">model default</option>}
          {field.options.map((opt) => <option key={opt} value={opt}>{opt}</option>)}
        </select>
      </div>
    );
  }

  if (field.type === "int" || field.type === "number") {
    const isInt = field.type === "int";
    const fallback = field.fallback;
    const value = raw ?? (fallback !== undefined ? fallback : "");
    return (
      <div>
        <span style={labelStyle}>{field.label}</span>
        <input
          type="number"
          className="m3-input"
          min={field.min}
          max={field.max}
          step={isInt ? 1 : (field.step ?? 0.1)}
          value={value}
          placeholder={fallback === undefined ? (isInt ? "model default" : "") : undefined}
          onChange={(e) => {
            const text = e.target.value;
            if (text === "") {
              set({ [field.key]: fallback !== undefined ? fallback : null });
              return;
            }
            const n = isInt ? parseInt(text, 10) : parseFloat(text);
            if (!Number.isFinite(n)) return;
            set({ [field.key]: n });
          }}
          disabled={disabled}
        />
      </div>
    );
  }

  // text
  return (
    <div>
      <span style={labelStyle}>{field.label}</span>
      <input
        type="text"
        className="m3-input"
        value={raw ?? ""}
        placeholder={field.placeholder || "model default"}
        onChange={(e) => set({ [field.key]: e.target.value === "" ? null : e.target.value })}
        disabled={disabled}
      />
    </div>
  );
}

export default function SdCppSelectors({ constraints, setConstraints, disabled = false }) {
  const grid = {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
    gap: "8px",
    alignItems: "end",
  };
  return (
    <div className="m3-text-field">
      <label className="m3-text-field-label">sd.cpp Options</label>
      <span style={{ ...labelStyle, display: "block", marginBottom: 8 }}>
        All sd.cpp server, context and generation options. Blank or model default leaves the model value alone.
        Options apply when the model loads or the backend restarts.
      </span>
      {GROUPS.map((group) => (
        <details key={group.title} open={group.open} style={{ marginBottom: 10, border: "1px solid var(--md-sys-color-outline-variant)", borderRadius: 10, padding: "8px 12px" }}>
          <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: "0.82rem", padding: "2px 0" }}>{group.title}</summary>
          <div style={{ ...grid, marginTop: 10 }}>
            {group.fields.map((field) => (
              <Field
                key={field.key}
                field={field}
                constraints={constraints}
                setConstraints={setConstraints}
                disabled={disabled}
              />
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}
