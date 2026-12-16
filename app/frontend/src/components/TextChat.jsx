import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Send, History, Paperclip, LoaderCircle, EyeOff, Eye,
  ChevronDown, ChevronsUpDown, Globe,
  Plus, Brain, X,
} from "lucide-react";
import {
  listLlmModels, startLlm, getLlmStatus, streamChatWithLlm,
} from "../services/api";

const EMPTY_STATUS = { ready: false, running: false, settings: {} };
const IMAGE_ATTACHMENT_RE = /^image\/(png|jpe?g|webp|gif)$/i;

function splitThinking(text) {
  const raw = String(text || "");
  let answer = "";
  let reasoning = "";
  let rest = raw;
  while (true) {
    const open = rest.search(/<think\b[^>]*>/i);
    if (open === -1) break;
    answer += rest.slice(0, open);
    const openTag = rest.slice(open).match(/^<think\b[^>]*>/i)[0];
    const afterOpen = rest.slice(open + openTag.length);
    const close = afterOpen.search(/<\/think>/i);
    if (close === -1) {
      reasoning += afterOpen;
      rest = "";
      break;
    }
    reasoning += afterOpen.slice(0, close);
    rest = afterOpen.slice(close + "</think>".length);
  }
  answer += rest;
  answer = answer.replace(/<\/?think\b[^>]*>/gi, "").trim();
  return { answer, reasoning: reasoning.trim() };
}

function ThinkingBlock({ text, live, title }) {
  const [open, setOpen] = useState(Boolean(live));
  const contentRef = useRef(null);
  useEffect(() => {
    if (!live || !open) return;
    const el = contentRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text, live, open]);
  if (!text) return null;
  return (
    <div className={`chat-thinking-container${live ? " is-live" : ""}`}>
      <button type="button" className="chat-thinking-header" onClick={() => setOpen((v) => !v)}>
        <span className="chat-thinking-title">{title || (live ? "Thinking…" : "Thought process")}</span>
        <ChevronDown size={12} className={`text-chat-chevron${open ? " flipped" : ""}`} />
      </button>
      {open && <div className="chat-thinking-content" ref={contentRef}>{text}</div>}
    </div>
  );
}

function StageBlock({ label }) {
  return (
    <div className="chat-thinking-container chat-stage-container is-live" role="status" aria-live="polite">
      <div className="chat-thinking-header chat-stage-header">
        <span className="chat-thinking-title">{label}</span>
        <span className="chat-typing chat-stage-typing"><i /><i /><i /></span>
      </div>
    </div>
  );
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Could not read file"));
    reader.readAsDataURL(file);
  });
}

const MAX_TEXT_CHARS = 12000;
const TEXT_HEAD_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1400;

function readFileAsText(file, maxBytes = Infinity) {
  const blob = Number.isFinite(maxBytes) && file.size > maxBytes ? file.slice(0, maxBytes) : file;
  if (typeof blob.text === "function") return blob.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Could not read file"));
    reader.readAsText(blob);
  });
}

async function prepareImageAttachment(file) {
  let source = null;
  try {
    source = await createImageBitmap(file);
  } catch (_) {
    source = null;
  }
  if (!source) return await readFileAsDataUrl(file);
  try {
    const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(source.width, source.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch (_) {
    return await readFileAsDataUrl(file);
  } finally {
    try { source.close?.(); } catch (_) {}
  }
}

function estimateTokens(text) {
  return Math.ceil(String(text || "").length / 4);
}

function isLineByLineRequest(text) {
  const t = String(text || "").toLowerCase();
  if (!t) return false;
  return (
    /line\s*by\s*line/i.test(t) ||
    /\bone\s+per\s+line\b/i.test(t) ||
    /\bnumber\s+each\s+line\b/i.test(t) ||
    /\bwith\s+(a\s+)?numbers?\b/i.test(t) ||
    /\bnumber(ed)?\b[^\n]{0,30}\b(lines?|list|repl(y|ies)|answers?|responses?|output)\b/i.test(t) ||
    /\b(lines?|list|repl(y|ies)|answers?|responses?|output)\b[^\n]{0,30}\bnumber(ed)?\b/i.test(t) ||
    /\b\d{1,2}\s*-\s*\d{2,4}\b[^\n]{0,20}\b(lines?|list|repl(y|ies)|answers?|responses?)\b/i.test(t)
  );
}

// Turn a messy reply into a clean numbered list: one item per line, numbers
// in order from 1. Handles inline "1. ... 2. ..." runs and stray bullets.
function formatLineByLineAnswer(answer) {
  let text = String(answer || "");
  text = text.replace(/<\/?think>/gi, "").replace(/\*\*/g, "").replace(/`/g, "");
  // Break inline numbered items onto their own lines.
  const markerCount = (text.match(/(?:^|\s)\d{1,3}[\.\)]\s+/g) || []).length;
  if (markerCount >= 2) {
    text = text.replace(/([^\n])\s+(?=\d{1,3}[\.\)]\s+)/g, "$1\n");
  }
  const items = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    // Remove an existing number or bullet at the start of the line.
    // Drop a short intro or outro line that is not a list item.
    if (/^(here(?:'s| is| are)\b|below are\b|sure\b|okay\b|of course\b)/i.test(line) && line.length < 120) continue;
    line = line.replace(/^(?:\d{1,4}[\.\)\:]|[-*•])\s*/, "").trim();
    if (!line) continue;
    items.push(line);
  }
  return items.map((item, i) => `${i + 1}. ${item}`);
}

function renderAnswerContent(answer, isLineByLine) {
  if (!answer) return null;
  if (isLineByLine) {
    const lines = formatLineByLineAnswer(answer);
    return lines.map((line, i) => (
      <div key={i} className="chat-line">
        {line}
      </div>
    ));
  }
  return <div dangerouslySetInnerHTML={{ __html: answer }} />;
}

function TextChat({
  specs,
  showAlert,
  showConfirm,
  textSettings,
  setTextSettings,
  setActiveModel,
  setServerRunning,
  conversations,
  setConversations,
  activeConversationId,
  setActiveConversationId,
  showHistory,
  setShowHistory,
  saveConversationState,
  setIsLlmLoaded,
  setActiveTab,
}) {
  const [input, setInput] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [status, setStatus] = useState(EMPTY_STATUS);
  const [messages, setMessages] = useState([]);
  const [showHistoryPanel, setShowHistoryPanel] = useState(false);
  const [incognito, setIncognito] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelPickerModels, setModelPickerModels] = useState([]);
  const [modelPickerLoading, setModelPickerLoading] = useState(false);
  const [useWeb, setUseWeb] = useState(Boolean(textSettings?.useWeb));
  const [enableThinking, setEnableThinking] = useState(Boolean(textSettings?.enableThinking));
  const thinkingRef = useRef(Boolean(textSettings?.enableThinking));
  const webRef = useRef(Boolean(textSettings?.useWeb));

  const toggleThinking = useCallback(() => {
    const next = !thinkingRef.current;
    thinkingRef.current = next;
    setEnableThinking(next);
    setTextSettings?.((cur) => ({ ...(cur || {}), enableThinking: next }));
  }, [setTextSettings]);

  const toggleWeb = useCallback(() => {
    const next = !webRef.current;
    webRef.current = next;
    setUseWeb(next);
    setTextSettings?.((cur) => ({ ...(cur || {}), useWeb: next }));
  }, [setTextSettings]);
  const [attachments, setAttachments] = useState([]);
  const [attaching, setAttaching] = useState(false);

  useEffect(() => {
    const value = Boolean(textSettings?.enableThinking);
    thinkingRef.current = value;
    setEnableThinking(value);
  }, [textSettings?.enableThinking]);

  useEffect(() => {
    const value = Boolean(textSettings?.useWeb);
    webRef.current = value;
    setUseWeb(value);
  }, [textSettings?.useWeb]);

  const messagesEndRef = useRef(null);
  const textareaRef = useRef(null);
  const abortRef = useRef(null);
  const attachInputRef = useRef(null);
  const loadedConversationRef = useRef(null);
  const messagesRef = useRef([]);

  const applyMessages = useCallback((updater) => {
    const next = typeof updater === "function" ? updater(messagesRef.current) : updater;
    messagesRef.current = next;
    setMessages(next);
  }, []);

  const isRealConversation = !incognito;

  const loadStatus = useCallback(async () => {
    const s = await getLlmStatus();
    if (!s) return null;
    setStatus({
      ready: Boolean(s.ready),
      running: Boolean(s.running),
      settings: s.settings || {},
      loadProgress: s.loadProgress || null,
    });
    return s;
  }, []);

  useEffect(() => {
    let alive = true;
    const tick = async () => { if (alive) await loadStatus(); };
    tick();
    const id = setInterval(tick, 2000);
    return () => { alive = false; clearInterval(id); };
  }, [loadStatus]);

  useEffect(() => {
    setIsLlmLoaded(Boolean(status.ready));
  }, [status.ready, setIsLlmLoaded]);

  useEffect(() => {
    const conv = (conversations || []).find((c) => c.id === activeConversationId);
    if (!conv) {
      if (!activeConversationId) loadedConversationRef.current = null;
      return;
    }
    if (loadedConversationRef.current === conv.id) return;
    loadedConversationRef.current = conv.id;
    const restored = Array.isArray(conv.messages)
      ? conv.messages.map((m) => ({
        id: m.id || crypto.randomUUID(),
        role: m.role || "assistant",
        content: typeof m.content === "string" ? m.content : String(m.content ?? ""),
        timestamp: m.timestamp || Date.now(),
        error: Boolean(m.error),
        kind: m.kind,
        reasoning: typeof m.reasoning === "string" ? m.reasoning : "",
        lineByLine: typeof m.lineByLine === "boolean" ? m.lineByLine : undefined,
        attachments: Array.isArray(m.attachments) ? m.attachments : undefined,
        modelContent: m.modelContent,
        trace: Array.isArray(m.trace) ? m.trace : undefined,
      }))
      : [];
    messagesRef.current = restored;
    setMessages(restored);
  }, [activeConversationId, conversations]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages]);

  useEffect(() => {
    if (!modelPickerOpen) { setModelPickerModels([]); return; }
    let cancelled = false;
    (async () => {
      setModelPickerLoading(true);
      try {
        const list = await listLlmModels();
        if (!cancelled) setModelPickerModels(Array.isArray(list) ? list : []);
      } catch (err) {
        console.warn("TextChat: model list unavailable:", err?.message || err);
        if (!cancelled) setModelPickerModels([]);
      } finally {
        if (!cancelled) setModelPickerLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [modelPickerOpen]);

  const pickModel = useCallback(async (model) => {
    const modelId = model?.id || model?.filename || model?.path || model?.name;
    if (!modelId) return;
    setModelPickerOpen(false);
    setActiveModel(modelId);
    setServerRunning(true);
    setIsLlmLoaded(false);
    try {
      await startLlm(modelId, {
        threads: textSettings?.threads,
        contextSize: model?.contextSize ?? (textSettings?.contextSize || 0),
        gpuLayers: model?.gpuLayers ?? textSettings?.gpuLayers,
        enableThinking,
        flashAttn: textSettings?.flashAttn,
        cacheTypeK: textSettings?.cacheTypeK,
        cacheTypeV: textSettings?.cacheTypeV,
        mlock: textSettings?.mlock,
        cachePrompt: textSettings?.cachePrompt,
        defragThold: textSettings?.defragThold,
        batchSize: textSettings?.batchSize,
        ubatchSize: textSettings?.ubatchSize,
        performanceProfile: textSettings?.performanceProfile,
        preferredBackend: textSettings?.preferredBackend,
      });
    } catch (err) {
      showAlert?.({ title: "Could not start model", message: err?.message || String(err), danger: true });
    }
    loadStatus();
  }, [setActiveModel, setServerRunning, setIsLlmLoaded, textSettings, enableThinking, showAlert, loadStatus]);

  const persist = useCallback((msgs) => {
    if (!isRealConversation) return;
    const model = status.settings?.model || "";
    let id = activeConversationId;
    if (!id) {
      id = crypto.randomUUID();
      setActiveConversationId(id);
      loadedConversationRef.current = id;
    }
    const title = msgs.find((m) => m.role === "user")?.content?.slice(0, 60) || "Chat Session";
    saveConversationState?.(id, msgs, model, title);
  }, [isRealConversation, status.settings, activeConversationId, setActiveConversationId, saveConversationState]);

  const sendChat = useCallback(async (modelUserContent, lineByLine = false) => {
    const systemPrompt = typeof textSettings?.systemPrompt === "string" && textSettings.systemPrompt.trim()
      ? textSettings.systemPrompt.trim()
      : "You are a helpful local AI assistant.";

    const modelMessages = [{ role: "system", content: systemPrompt }];
    for (const m of messagesRef.current) {
      if (m.error) continue;
      if (m.role === "user") {
        const content = m.modelContent ?? m.content;
        if (content) modelMessages.push({ role: "user", content });
      } else if (m.role === "assistant") {
        const answer = splitThinking(m.content).answer;
        if (answer) modelMessages.push({ role: "assistant", content: answer });
      }
    }
    if (!modelMessages.some((m) => m.role === "user")) {
      modelMessages.push({ role: "user", content: modelUserContent });
    }

    abortRef.current = new AbortController();
    const assistantId = crypto.randomUUID();
    const initialStage = useWeb ? "searching" : (enableThinking ? "thinking" : "");
    applyMessages((prev) => [...prev, {
      id: assistantId, role: "assistant", content: "", reasoning: "", timestamp: Date.now(), streamed: true,
      lineByLine,
      stage: initialStage,
      stageText: initialStage === "searching" ? "Searching the web…" : (initialStage === "thinking" ? "Thinking…" : ""),
    }]);

    let assistantContent = "";
    let assistantReasoning = "";
    let flushTimer = null;
    let lastFlush = 0;
    const flushStream = () => {
      flushTimer = null;
      lastFlush = Date.now();
      applyMessages((prev) => prev.map((m) => (m.id === assistantId
        ? { ...m, content: assistantContent, reasoning: assistantReasoning }
        : m)));
    };
    const scheduleFlush = () => {
      if (flushTimer) return;
      const wait = Math.max(0, 100 - (Date.now() - lastFlush));
      flushTimer = setTimeout(flushStream, wait);
    };
    try {
      const result = await streamChatWithLlm(
        modelMessages,
        {
          temperature: textSettings?.temperature,
          maxTokens: -1,
          topP: textSettings?.topP,
          topK: textSettings?.topK,
          minP: textSettings?.minP,
          repeatPenalty: textSettings?.repeatPenalty,
          seed: textSettings?.seed,
          enableThinking,
          useWeb,
          onStatus: (st) => {
            if (!st?.stage) return;
            applyMessages((prev) => prev.map((m) => (m.id === assistantId
              ? { ...m, stage: st.stage, stageText: st.message || "" }
              : m)));
          },
          signal: abortRef.current.signal,
        },
        (_delta, content, _reasoningDelta, reasoningContent) => {
          if (typeof content === "string") assistantContent = content;
          if (typeof reasoningContent === "string") assistantReasoning = reasoningContent;
          scheduleFlush();
        }
      );
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      if (result?.content != null) assistantContent = result.content;
      if (result?.reasoningContent != null) assistantReasoning = result.reasoningContent;
      if (!assistantContent.trim() && assistantReasoning.trim()) {
        assistantContent = "The model thought about this but did not write a final answer. Send the message again to get one.";
      }
      applyMessages((prev) => prev.map((m) => (m.id === assistantId
        ? { ...m, content: assistantContent, reasoning: assistantReasoning, streamed: false, stage: "", stageText: "" }
        : m)));
    } catch (err) {
      if (err?.name === "AbortError") {
        applyMessages((prev) => prev.map((m) => (m.id === assistantId
          ? { ...m, content: `${m.content}\n[stopped]`, streamed: false, stage: "", stageText: "" }
          : m)));
      } else {
        applyMessages((prev) => [
          ...prev.map((m) => (m.id === assistantId ? { ...m, streamed: false, stage: "", stageText: "" } : m)),
          {
            id: crypto.randomUUID(), role: "assistant", error: true, timestamp: Date.now(),
            content: err?.message || "The model returned an error.",
          },
        ]);
      }
    } finally {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      abortRef.current = null;
      persist(messagesRef.current);
    }
  }, [textSettings, useWeb, enableThinking, persist, applyMessages]);


  const sendMessage = useCallback(async () => {
    if (isBusy) return;
    const typed = input.trim();
    const files = attachments;
    if (!typed && files.length === 0) return;
    if (!status.ready) {
      showAlert?.({ title: "No model loaded", message: "Load a GGUF model from the model selector in the Text Chat header." });
      return;
    }

    const textFiles = files.filter((f) => f.kind === "text");
    const images = files.filter((f) => f.kind === "image");
    const baseText = typed || `Review the attached file${files.length === 1 ? "" : "s"}.`;
    const textBlock = textFiles
      .map((f) => `\n\n--- Attached file: ${f.name} ---\n\`\`\`\n${f.text}\n\`\`\``)
      .join("");
    const hasVision = Boolean(status.settings?.mmproj || status.settings?.supportsVision);
    const imageNotes = images.length && !hasVision
      ? images.map((f) => `\n\n[Attached image: ${f.name}. This model has no vision projector, so it cannot see the picture.]`).join("")
      : "";
    const taskText = `${baseText}${textBlock}${imageNotes}`;
    const lineByLine = isLineByLineRequest(baseText);
    const modelContent = images.length && hasVision
      ? [
        { type: "text", text: taskText },
        ...images.map((f) => ({ type: "image_url", image_url: { url: f.dataUrl } })),
      ]
      : taskText;

    setInput("");
    setAttachments([]);
    setIsBusy(true);
    const userMsg = {
      id: crypto.randomUUID(),
      role: "user",
      content: baseText,
      timestamp: Date.now(),
      lineByLine,
      modelContent,
      attachments: files.map((f) => ({ name: f.name, size: f.size, kind: f.kind })),
    };
    applyMessages((prev) => [...prev, userMsg]);
    try {
      await sendChat(modelContent, lineByLine);
    } finally {
      setIsBusy(false);
    }
  }, [input, attachments, isBusy, status.ready, status.settings?.mmproj, status.settings?.supportsVision, showAlert, sendChat, applyMessages]);

  const handleAttachFiles = useCallback(async (event) => {
    const files = Array.from(event?.target?.files || []);
    if (event?.target) event.target.value = "";
    if (!files.length) return;
    setAttaching(true);
    const next = [];
    const notes = [];
    for (const file of files) {
      try {
        const isImage = IMAGE_ATTACHMENT_RE.test(file.type) || /\.(png|jpe?g|webp|gif)$/i.test(file.name);
        if (isImage) {
          const dataUrl = await prepareImageAttachment(file);
          next.push({ id: crypto.randomUUID(), name: file.name, size: file.size, kind: "image", dataUrl });
        } else {
          const raw = await readFileAsText(file, TEXT_HEAD_BYTES);
          const text = raw.replace(/\u0000/g, "");
          if (!text.trim()) {
            notes.push(`${file.name} has no readable text.`);
            continue;
          }
          if (raw.length >= TEXT_HEAD_BYTES || text.length > MAX_TEXT_CHARS) {
            notes.push(`${file.name} is large, so only the start of its text was added (about ${MAX_TEXT_CHARS} characters).`);
          }
          next.push({ id: crypto.randomUUID(), name: file.name, size: file.size, kind: "text", text: text.slice(0, MAX_TEXT_CHARS) });
        }
      } catch (err) {
        showAlert?.({ title: "Could not attach file", message: `${file.name}: ${err?.message || err}`, danger: true });
      }
    }
    if (notes.length) {
      showAlert?.({ title: "File attached", message: notes.join(" ") });
    }
    setAttachments((prev) => [...prev, ...next].slice(0, 6));
    setAttaching(false);
  }, [showAlert]);

  const stopGeneration = useCallback(() => {
    try { abortRef.current?.abort(); } catch (_) {}
  }, []);

  const handleKeyDown = useCallback((event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  }, [sendMessage]);

  const startNewChat = useCallback(() => {
    messagesRef.current = [];
    setMessages([]);
    setAttachments([]);
    setActiveConversationId?.(null);
    loadedConversationRef.current = null;
    textareaRef.current?.focus();
  }, [setActiveConversationId]);

  const loadPercent = Math.min(100, Math.max(0, Math.round(Number(status.loadProgress?.progress) || 0)));
  const contextSize = Math.max(512, Number(status.settings?.contextSize) || 4096);
  const usedTokens = messages.reduce((sum, m) => {
    if (m.error) return sum;
    return sum + estimateTokens(m.content) + 8;
  }, 0);
  const contextPercent = Math.min(100, Math.round((usedTokens / contextSize) * 100));
  const contextTone = contextPercent >= 90 ? "#dc2626" : contextPercent >= 70 ? "#d97706" : "var(--md-sys-color-primary)";

  const modelLabel = status.ready && status.settings?.model
    ? status.settings.model.split(/[\\/]/).pop()
    : status.running
      ? (status.loadProgress?.phase && loadPercent < 100 ? `Loading ${loadPercent}%` : "Loading…")
      : "Select model";

  let lastUserLineByLine = false;
  const renderedMessages = messages.map((m) => {
    if (m.error) {
      return <div key={m.id} className="chat-error">{m.content}</div>;
    }
    const isUser = m.role === "user";
    if (isUser) lastUserLineByLine = isLineByLineRequest(m.content);
    const split = isUser ? { answer: m.content, reasoning: "" } : splitThinking(m.content);
    const thought = m.reasoning || split.reasoning;
    const streaming = m.streamed && !m.content;
    const stage = m.streamed ? m.stage : "";
    const stageLabel = stage === "searching"
      ? (m.stageText || "Searching the web…")
      : stage === "thinking"
        ? (m.stageText || "Thinking…")
        : "";
    const messageLineByLine = isUser ? false : (m.lineByLine ?? lastUserLineByLine);
    return (
      <div key={m.id} className={`chat-message-row${isUser ? " user" : " ai"}`}>
        <div className="chat-avatar">{isUser ? "U" : "AI"}</div>
        <div className="chat-bubble-wrap">
          <div className="chat-bubble">
            {!isUser && !thought && stageLabel && m.streamed && !split.answer ? <StageBlock label={stageLabel} /> : null}
            {!isUser && thought ? <ThinkingBlock text={thought} live={Boolean(m.streamed)} /> : null}
            {m.attachments?.length > 0 && (
              <div className="chat-attachment-row">
                {m.attachments.map((att, i) => (
                  <span key={`${att.name}-${i}`} className="chat-attachment-chip" title={att.name}>
                    <Paperclip size={11} />
                    <span>{att.name}</span>
                  </span>
                ))}
              </div>
            )}
            <div className="chat-content">
              {streaming
                ? <span className="chat-typing"><i /><i /><i /></span>
                : renderAnswerContent(split.answer, messageLineByLine)}
            </div>
          </div>
        </div>
      </div>
    );
  });

  return (
    <div className="text-chat-layout">
      <div className="text-chat-main">
        <div className="text-chat-header">
          <div className="text-chat-header-left">
            <button
              type="button"
              className="text-chat-new-chat-btn"
              title="Start a new chat"
              onClick={startNewChat}
            >
              <Plus size={15} />
              <span>New chat</span>
            </button>
            <h2 className="text-chat-title">
              <History size={18} />
              <span>Text Chat</span>
              {status.ready && <span className="text-chat-ready-dot" title="Model ready" />}
            </h2>
          </div>

          <div className="text-chat-header-left text-chat-header-controls">
            <button
              type="button"
              className={`text-chat-mode-btn${incognito ? " active" : ""}`}
              onClick={() => setIncognito(!incognito)}
              title={incognito ? "Incognito on — nothing is saved" : "Chat history is saved to app/chat-history"}
            >
              {incognito ? <EyeOff size={15} /> : <Eye size={15} />}
              <span>Incognito</span>
            </button>

            <div className="text-chat-model-picker-wrap">
              <button
                type="button"
                className="text-chat-model-picker-trigger"
                onClick={() => setModelPickerOpen((v) => !v)}
                title="Load a text model from here"
              >
                <span className="text-chat-model-trigger-label">{modelLabel}</span>
                <ChevronDown size={13} className={`text-chat-chevron${modelPickerOpen ? " flipped" : ""}`} />
              </button>

              {modelPickerOpen && (
                <div className="text-chat-model-picker">
                  <div className="text-chat-model-picker-header">
                    <span>Text models</span>
                    <button type="button" className="text-chat-close-btn" onClick={() => setModelPickerOpen(false)} title="Close">×</button>
                  </div>
                  {modelPickerLoading ? (
                    <div className="text-chat-model-empty"><LoaderCircle size={14} className="spin" /><span>Loading models…</span></div>
                  ) : modelPickerModels.length === 0 ? (
                    <div className="text-chat-model-empty"><span>No text models found in app/llm-models.</span></div>
                  ) : (
                    <ul className="text-chat-model-list">
                      {modelPickerModels.map((model) => (
                        <li key={model.id || model.filename || model.name} className="text-chat-model-row">
                          <button type="button" className="text-chat-model-row-btn" onClick={() => pickModel(model)}>
                            <span className="text-chat-model-name">{model.name || model.label || model.id}</span>
                            {(model.size || model.quantization) && (
                              <span className="text-chat-model-meta">{[model.quantization, model.size].filter(Boolean).join(" · ")}</span>
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              className={`text-chat-icon-btn${showHistoryPanel ? " active" : ""}`}
              title="Conversation history"
              onClick={() => setShowHistoryPanel((v) => !v)}
            >
              <ChevronsUpDown size={16} />
            </button>
          </div>
        </div>

        {status.ready && (
          <div
            className="text-chat-context"
            title={`Context use is an estimate: about ${usedTokens} of ${contextSize} tokens. Start a new chat or raise the context size near the limit.`}
            style={{
              display: "flex", alignItems: "center", gap: 10,
              padding: "6px 18px 4px 18px",
            }}
          >
            <span style={{ fontSize: ".7rem", fontWeight: 600, color: "var(--md-sys-color-on-surface-variant)", whiteSpace: "nowrap" }}>
              Context
            </span>
            <div style={{
              flex: 1, height: 6, borderRadius: 3,
              background: "var(--md-sys-color-surface-variant)",
              overflow: "hidden",
            }}>
              <div style={{
                width: `${contextPercent}%`, height: "100%", borderRadius: 3,
                background: contextTone, transition: "width .3s ease",
              }} />
            </div>
            <span style={{ fontSize: ".7rem", color: "var(--md-sys-color-outline)", whiteSpace: "nowrap" }}>
              {contextPercent}% · {(usedTokens / 1000).toFixed(1)}k / {(contextSize / 1000).toFixed(1)}k
            </span>
          </div>
        )}

        {status.running && !status.ready && (
          <div className="text-chat-load-strip">
            <div className="text-chat-load-label">
              <LoaderCircle size={12} className="spin" />
              <span>{status.loadProgress?.phase || "Loading model…"}</span>
              {status.loadProgress?.total > 0 && (
                <span className="text-chat-load-bytes">
                  {status.loadProgress.currentLabel || `${Math.round(status.loadProgress.current / 1024 / 1024)} MB`}
                  {" / "}
                  {status.loadProgress.totalLabel || `${Math.round(status.loadProgress.total / 1024 / 1024)} MB`}
                </span>
              )}
              <span className="text-chat-load-pct">{loadPercent}%</span>
            </div>
            <div className="text-chat-load-bar">
              <div style={{ width: `${loadPercent}%` }} />
            </div>
          </div>
        )}

        {showHistoryPanel && (
          <div className="text-chat-history-panel">
            <div className="text-chat-history-panel-header">
              <span className="text-chat-history-title">Conversations</span>
              <button type="button" className="text-chat-close-btn" onClick={() => setShowHistoryPanel(false)} title="Hide history">×</button>
            </div>
            {incognito && <p className="text-chat-history-empty">Incognito is on — history is not being saved.</p>}
            {(conversations || []).length === 0 ? (
              <p className="text-chat-history-empty">No saved conversations yet.</p>
            ) : (
              <ul className="text-chat-history-list">
                {conversations.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      className={`text-chat-history-item${c.id === activeConversationId ? " active" : ""}`}
                      onClick={() => {
                        setIncognito(false);
                        setActiveConversationId(c.id);
                        setShowHistoryPanel(false);
                      }}
                    >
                      <span className="text-chat-history-item-title">{c.title || "Unnamed chat"}</span>
                      <span className="text-chat-history-item-meta">
                        {c.model ? c.model.split(/[\\/]/).pop() : ""}
                        {c.messages?.length ? ` · ${c.messages.length} msgs` : ""}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="chat-messages">
          {messages.length === 0 && !status.ready && (
            <div className="chat-empty">
              <div className="chat-empty-icon"><LoaderCircle size={26} className="spin" /></div>
              <h3>No model loaded</h3>
              <p>Use the model selector in the Text Chat header to load a GGUF file, then start chatting.</p>
            </div>
          )}

          {messages.length === 0 && status.ready && (
            <div className="chat-empty">
              <div className="chat-empty-icon"><Send size={26} /></div>
              <h3>Start a conversation</h3>
              <p>Chat with your local model. Attach a file or ask a question to start.</p>
              <div className="chat-suggestions">
                {[
                  { label: "Explain this code", text: "Explain this code in simple terms" },
                  { label: "Summarize a topic", text: "Summarize quantum computing in 3 sentences" },
                  { label: "List files", text: "List the files in the workspace root and summarize them" },
                ].map((s) => (
                  <div key={s.label} className="chat-suggestion-chip" onClick={() => setInput(s.text)}>{s.label}</div>
                ))}
              </div>
            </div>
          )}

          {renderedMessages}

          <div ref={messagesEndRef} />
        </div>

        <div className="chat-composer">
          <div className="chat-composer-inner">
            <div className="chat-composer-textarea-container">
              <textarea
                ref={textareaRef}
                onKeyDown={handleKeyDown}
                placeholder={status.ready ? "Message your local model… (attach files, Shift+Enter for a new line)" : "Load a model to start chatting…"}
                disabled={isBusy}
                rows={1}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                className="chat-composer-textarea"
              />
            </div>

            <div className="chat-composer-toolbar">
              <div className="chat-composer-toolbar-left">
                <button
                  type="button"
                  className={`chat-composer-deepthink-btn tool-toggle${enableThinking ? " active" : ""}`}
                  aria-pressed={enableThinking}
                  onClick={toggleThinking}
                  title={enableThinking ? "DeepThink is on — click to turn it off" : "DeepThink is off — click to turn it on"}
                >
                  <Brain size={14} /><span>DeepThink {enableThinking ? "on" : "off"}</span>
                </button>
                <button
                  type="button"
                  className={`chat-composer-deepthink-btn tool-toggle${useWeb ? " active" : ""}`}
                  aria-pressed={useWeb}
                  onClick={toggleWeb}
                  title={useWeb ? "Web search is on — click to turn it off" : "Web search is off — click to turn it on"}
                >
                  <Globe size={14} /><span>Web {useWeb ? "on" : "off"}</span>
                </button>

                {attachments.map((att) => (
                  <span key={att.id} className="chat-attachment-chip" title={att.name}>
                    {att.kind === "image" ? <Eye size={11} /> : <Paperclip size={11} />}
                    <span>{att.name}</span>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== att.id))}
                      title="Remove attachment"
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
                {incognito && (
                  <span className="chat-composer-incognito-badge" title="Incognito — this chat is not saved">
                    <EyeOff size={12} /> Incognito
                  </span>
                )}
                <button
                  type="button"
                  className="chat-composer-attach-btn"
                  title="Attach files (text or images)"
                  onClick={() => attachInputRef.current?.click()}
                  disabled={isBusy || attaching}
                >
                  {attaching ? <LoaderCircle size={14} className="spin" /> : <Paperclip size={14} />}
                </button>
                <input ref={attachInputRef} type="file" multiple hidden onChange={handleAttachFiles} />
              </div>

              <div className="chat-composer-toolbar-right">
                {isBusy ? (
                  <button type="button" className="chat-composer-stop-btn" onClick={stopGeneration} title="Stop">
                    <LoaderCircle size={15} className="spin" />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="chat-composer-send-btn"
                    onClick={sendMessage}
                    disabled={(!input.trim() && attachments.length === 0) || !status.ready}
                    title="Send"
                  >
                    <Send size={15} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default TextChat;
