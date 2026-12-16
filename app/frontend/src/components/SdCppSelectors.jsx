import React from "react";

// Every sampling method and scheduler the installed sd.cpp server accepts
// (`sd-server --help`). Values are sent to the backend as-is.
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

const labelStyle = { fontSize: "0.72rem", color: "var(--md-sys-color-outline)" };

function SelectField({ label, value, onChange, options, disabled, emptyLabel }) {
  return (
    <div>
      <span style={labelStyle}>{label}</span>
      <select className="m3-input" value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
        {options.map((s) => <option key={s} value={s}>{s}</option>)}
      </select>
    </div>
  );
}

export default function SdCppSelectors({ constraints, setConstraints, disabled = false }) {
  const c = constraints || {};
  const set = (patch) => setConstraints?.((prev) => ({ ...(prev || {}), ...patch }));
  const setOptionalNumber = (key, raw) => {
    if (raw === "") { set({ [key]: null }); return; }
    const n = Number(raw);
    if (Number.isFinite(n)) set({ [key]: n });
  };

  return (
    <div className="m3-text-field">
      <label className="m3-text-field-label">sd.cpp Options</label>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "8px" }}>
        <SelectField label="Sampler" value={c.sampler || "euler_a"} onChange={(v) => set({ sampler: v })} options={SD_SAMPLERS} disabled={disabled} />
        <SelectField label="Scheduler" value={c.scheduler || "auto"} onChange={(v) => set({ scheduler: v })} options={SD_SCHEDULERS} disabled={disabled} />
        <SelectField label="RNG" value={c.rng || ""} onChange={(v) => set({ rng: v || null })} options={SD_RNGS} disabled={disabled} emptyLabel="model default" />
        <SelectField label="Sampler RNG" value={c.samplerRng || ""} onChange={(v) => set({ samplerRng: v || null })} options={SD_RNGS} disabled={disabled} emptyLabel="model default" />
        <SelectField label="Prediction" value={c.prediction || ""} onChange={(v) => set({ prediction: v || null })} options={SD_PREDICTIONS} disabled={disabled} emptyLabel="model default" />
        <SelectField label="LoRA apply mode" value={c.loraApplyMode || ""} onChange={(v) => set({ loraApplyMode: v || null })} options={SD_LORA_APPLY_MODES} disabled={disabled} emptyLabel="model default" />

        <div>
          <span style={labelStyle}>Steps</span>
          <input type="number" className="m3-input" min={1} max={150}
            value={c.steps ?? 20}
            onChange={(e) => set({ steps: Math.max(1, parseInt(e.target.value) || 1) })}
            disabled={disabled} />
        </div>
        <div>
          <span style={labelStyle}>CFG scale</span>
          <input type="number" className="m3-input" min={0} max={50} step={0.1}
            value={c.cfgScale ?? 7}
            onChange={(e) => set({ cfgScale: Math.max(0, parseFloat(e.target.value) || 0) })}
            disabled={disabled} />
        </div>
        <div>
          <span style={labelStyle}>CLIP skip</span>
          <input type="number" className="m3-input" min={1} max={12}
            value={c.clipSkip ?? 1}
            onChange={(e) => set({ clipSkip: Math.max(1, parseInt(e.target.value) || 1) })}
            disabled={disabled} />
        </div>
        <div>
          <span style={labelStyle}>Guidance (flow models)</span>
          <input type="number" className="m3-input" min={0} max={30} step={0.5}
            value={c.guidance ?? 0}
            onChange={(e) => set({ guidance: Math.max(0, parseFloat(e.target.value) || 0) })}
            disabled={disabled} />
        </div>
        <div>
          <span style={labelStyle}>Seed (-1 = random)</span>
          <input type="number" className="m3-input" step={1}
            value={c.seed ?? -1}
            onChange={(e) => set({ seed: parseInt(e.target.value, 10) })}
            disabled={disabled} />
        </div>
        <div>
          <span style={labelStyle}>ETA (blank = auto)</span>
          <input type="number" className="m3-input" min={0} max={2} step={0.05}
            value={c.eta ?? ""}
            onChange={(e) => setOptionalNumber("eta", e.target.value)}
            disabled={disabled} />
        </div>
        <div>
          <span style={labelStyle}>Flow shift (blank = auto)</span>
          <input type="number" className="m3-input" step={0.1}
            value={c.flowShift ?? ""}
            onChange={(e) => setOptionalNumber("flowShift", e.target.value)}
            disabled={disabled} />
        </div>
        <div>
          <span style={labelStyle}>Image CFG scale (blank = CFG)</span>
          <input type="number" className="m3-input" min={0} step={0.1}
            value={c.imgCfgScale ?? ""}
            onChange={(e) => setOptionalNumber("imgCfgScale", e.target.value)}
            disabled={disabled} />
        </div>
        <div>
          <span style={labelStyle}>Control strength (blank = 0.9)</span>
          <input type="number" className="m3-input" min={0} max={1} step={0.05}
            value={c.controlStrength ?? ""}
            onChange={(e) => setOptionalNumber("controlStrength", e.target.value)}
            disabled={disabled} />
        </div>
        <div>
          <span style={labelStyle}>MoE boundary (blank = 0.875)</span>
          <input type="number" className="m3-input" min={0} max={1} step={0.005}
            value={c.moeBoundary ?? ""}
            onChange={(e) => setOptionalNumber("moeBoundary", e.target.value)}
            disabled={disabled} />
        </div>
      </div>
      <span style={labelStyle}>
        Blank or model default leaves the model value alone. All options are sent to sd.cpp.
      </span>
    </div>
  );
}
