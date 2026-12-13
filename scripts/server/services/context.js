"use strict";

// Shared prompt-context helpers for every llama.cpp caller (plain chat in
// llm.js and the agent loop in agent.js).
//
// They used to exist twice with slightly different behaviour, which meant the
// agent and the chat could disagree about how much text fits the loaded model's
// -c window and about when a generation is stuck in a loop.

// Rough but conservative token estimate: code and JSON tokenize denser than
// prose, so dividing by 3.2 (not 4) keeps us under the real context window.
// An attached image is charged a flat amount because its projector tokens are
// invisible to a character count.
const IMAGE_TOKENS = 1400;
const OTHER_PART_TOKENS = 600;

function estimateTokens(messages) {
  let total = 0;
  for (const m of messages || []) {
    if (typeof m?.content === "string") {
      total += Math.ceil(m.content.length / 3.2) + 4;
    } else if (Array.isArray(m?.content)) {
      for (const part of m.content) {
        if (part?.type === "text") total += Math.ceil(String(part.text || "").length / 3.2) + 4;
        else if (part?.type === "image_url") total += IMAGE_TOKENS;
        else total += OTHER_PART_TOKENS;
      }
    }
  }
  return total;
}

// llama.cpp rejects the WHOLE request when it exceeds -c ("request (N tokens)
// exceeds the available context size"). Trim the oldest turns, then the biggest
// payloads, until the estimate fits with room for the reply.
function fitMessages(messages, ctxTokens, reserveTokens) {
  const ctx = Math.max(1024, Number(ctxTokens) || 8192);
  const reserve = Math.max(512, Math.min(4096, Number(reserveTokens) || Math.floor(ctx * 0.25)));
  const budget = Math.max(600, ctx - reserve);
  const out = (messages || []).map((m) => ({ ...m }));
  let dropped = 0;
  // Keep the system prompt (index 0) and the two newest messages.
  while (out.length > 3 && estimateTokens(out) > budget) {
    out.splice(1, 1);
    dropped += 1;
  }
  // Still too big: truncate the longest text block (tool results, pasted logs).
  // Keep its head and tail — a pasted log usually ends with the actual question.
  let guard = 0;
  while (estimateTokens(out) > budget && guard < 40) {
    guard += 1;
    let worst = -1;
    for (let i = 1; i < out.length; i += 1) {
      const len = typeof out[i].content === "string" ? out[i].content.length : 0;
      if (len > (worst === -1 ? 0 : String(out[worst].content || "").length)) worst = i;
    }
    if (worst === -1) break;
    const text = String(out[worst].content || "");
    if (!text) break;
    const head = Math.max(400, Math.floor(text.length * 0.6));
    const tail = Math.max(200, Math.floor(text.length * 0.3));
    out[worst].content =
      `${text.slice(0, head)}\n…[middle truncated to fit the context window]…\n${text.slice(-tail)}`;
  }
  if (out.length === 1) out.push({ role: "user", content: "Continue." });
  return { messages: out, dropped };
}

// Reasoning models sometimes fall into a loop and repeat the same passage
// forever (the stream then ends mid-sentence). Detect it so the caller can stop
// the loop and ask for the actual answer.
function looksRepetitive(text) {
  const s = String(text || "");
  if (s.length < 400) return false;
  const probe = s.slice(-60);
  if (probe.trim().length < 20) return false;
  const window = s.slice(-1400);
  let count = 0;
  let idx = window.indexOf(probe);
  while (idx !== -1) {
    count += 1;
    idx = window.indexOf(probe, idx + 1);
  }
  return count >= 3;
}

module.exports = { estimateTokens, fitMessages, looksRepetitive };
