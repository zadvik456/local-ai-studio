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

// Thinking arrives either as native reasoning_content (template flag) or as
//  thinking…</think> tags inside the content (prompt fallback). Handle both.
function splitThinking(text) {
  const raw = String(text || "");
  const open = raw.search(/<think\b[^>]*>/i);
  if (open === -1) return { answer: raw, reasoning: "" };
  const head = raw.slice(0, open);
  const body = raw.slice(open).replace(/^<think\b[^>]*>/i, "");
  const close = body.match(/<\/think>/i);
  if (!close) return { answer: head, reasoning: body };
  return {
    answer: `${head}${body.slice(close.index + close[0].length)}`.trim(),
    reasoning: body.slice(0, close.index),
  };
}

function ThinkingBlock({ text, live }) {
  const [open, setOpen] = useState(Boolean(live));
  if (!text) return null;
  return (
    <div className="chat-thinking-container">
      <button type="button" className="chat-thinking-header" onClick={() => setOpen((v) => !v)}>
        <span className="chat-thinking-title">{live ? "Thinking…" : "Thought process"}</span>
        <ChevronDown size={12} className={`text-chat-chevron${open ? " flipped" : ""}`} />
      </button>
      {open && <div className="chat-thinking-content">{text}</div>}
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

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Could not read file"));
    reader.readAsText(file);
  });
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
  const [useWeb, setUseWeb] = useState(false);
  const [enableThinking, setEnableThinking] = useState(Boolean(textSettings?.enableThinking));
  const [attachments, setAttachments] = useState([]);
  const [attaching, setAttaching] = useState(false);

  const messagesEndRef = useRef(null);
  const textareaRef = useRef(null);
  const abortRef = useRef(null);
  const attachInputRef = useRef(null);
  const loadedConversationRef = useRef(null);
  const messagesRef = useRef([]);

  // The single source of truth for the message list. Using the ref keeps
  // chat finalisation from writing a stale snapshot back and erasing
  // messages that arrived meanwhile.
  const applyMessages = useCallback((updater) => {
    const next = typeof updater === "function" ? updater(messagesRef.current) : updater;
    messagesRef.current = next;
    setMessages(next);
  }, []);

  const isRealConversation = !incognito;

  /* ── status polling ─────────────────────────────────────────── */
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

  /* ── conversation restore (never lose a chat) ───────────────── */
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

  /* ── model picker ───────────────────────────────────────────── */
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
    // Keep the conversation on screen while the new model loads.
    try {
      await startLlm(modelId, {
        contextSize: model?.contextSize,
        gpuLayers: model?.gpuLayers,
        performanceProfile: textSettings?.performanceProfile,
        preferredBackend: textSettings?.preferredBackend,
      });
    } catch (err) {
      showAlert?.({ title: "Could not start model", message: err?.message || String(err), danger: true });
    }
    loadStatus();
  }, [setActiveModel, setServerRunning, setIsLlmLoaded, textSettings, showAlert, loadStatus]);

  /* ── persistence ────────────────────────────────────────────── */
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

  /* ── plain chat ─────────────────────────────────────────────── */
  const sendChat = useCallback(async (modelUserContent) => {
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
        // Never replay hidden reasoning tokens to the model.
        const answer = splitThinking(m.content).answer;
        if (answer) modelMessages.push({ role: "assistant", content: answer });
      }
    }
    if (!modelMessages.some((m) => m.role === "user")) {
      modelMessages.push({ role: "user", content: modelUserContent });
    }

    abortRef.current = new AbortController();
    const assistantId = crypto.randomUUID();
    applyMessages((prev) => [...prev, {
      id: assistantId, role: "assistant", content: "", reasoning: "", timestamp: Date.now(), streamed: true,
    }]);

    let assistantContent = "";
    let assistantReasoning = "";
    try {
      const result = await streamChatWithLlm(
        modelMessages,
        {
          temperature: textSettings?.temperature,
          maxTokens: textSettings?.maxTokens,
          topP: textSettings?.topP,
          topK: textSettings?.topK,
          minP: textSettings?.minP,
          repeatPenalty: textSettings?.repeatPenalty,
          seed: textSettings?.seed,
          enableThinking,
          useWeb,
          signal: abortRef.current.signal,
        },
        (_delta, content, _reasoningDelta, reasoningContent) => {
          if (typeof content === "string") assistantContent = content;
          if (typeof reasoningContent === "string") assistantReasoning = reasoningContent;
          applyMessages((prev) => prev.map((m) => (m.id === assistantId
            ? { ...m, content: assistantContent, reasoning: assistantReasoning }
            : m)));
        }
      );
      if (result?.content != null) assistantContent = result.content;
      if (result?.reasoningContent != null) assistantReasoning = result.reasoningContent;
      // Never leave an empty answer when the model produced reasoning only: show
      // that text once, as the answer, instead of printing it twice (once as the
      // thought block and again as the reply).
      if (!assistantContent.trim() && assistantReasoning.trim()) {
        assistantContent = assistantReasoning.trim();
        assistantReasoning = "";
      }
      applyMessages((prev) => prev.map((m) => (m.id === assistantId
        ? { ...m, content: assistantContent, reasoning: assistantReasoning, streamed: false }
        : m)));
    } catch (err) {
      if (err?.name === "AbortError") {
        applyMessages((prev) => prev.map((m) => (m.id === assistantId
          ? { ...m, content: `${m.content}\n[stopped]`, streamed: false }
          : m)));
      } else {
        applyMessages((prev) => [...prev, {
          id: crypto.randomUUID(), role: "assistant", error: true, timestamp: Date.now(),
          content: err?.message || "The model returned an error.",
        }]);
      }
    } finally {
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
    // Images stay usable without a projector: the server reads them locally
    // (OCR + metadata) and hands the model text it can actually work with.
    const baseText = typed || `Review the attached file${files.length === 1 ? "" : "s"}.`;
    const textBlock = textFiles
      .map((f) => `\n\n--- Attached file: ${f.name} ---\n\`\`\`\n${f.text}\n\`\`\``)
      .join("");
    const taskText = `${baseText}${textBlock}`;
    const modelContent = images.length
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
      modelContent,
      attachments: files.map((f) => ({ name: f.name, size: f.size, kind: f.kind })),
    };
    applyMessages((prev) => [...prev, userMsg]);
    try {
      await sendChat(modelContent);
    } finally {
      setIsBusy(false);
    }
  }, [input, attachments, isBusy, status.ready, status.settings?.vision, showAlert, sendChat, applyMessages]);

  const handleAttachFiles = useCallback(async (event) => {
    const files = Array.from(event?.target?.files || []);
    if (event?.target) event.target.value = "";
    if (!files.length) return;
    setAttaching(true);
    const next = [];
    for (const file of files) {
      try {
        if (file.size > 12 * 1024 * 1024) {
          showAlert?.({ title: "File too large", message: `${file.name} is larger than 12 MB.`, danger: true });
          continue;
        }
        if (IMAGE_ATTACHMENT_RE.test(file.type) || /\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
          const dataUrl = await readFileAsDataUrl(file);
          next.push({ id: crypto.randomUUID(), name: file.name, size: file.size, kind: "image", dataUrl });
        } else {
          const text = await readFileAsText(file);
          if (!text.trim()) {
            showAlert?.({ title: "Empty file", message: `${file.name} contains no text.` });
            continue;
          }
          next.push({ id: crypto.randomUUID(), name: file.name, size: file.size, kind: "text", text: text.slice(0, 120000) });
        }
      } catch (err) {
        showAlert?.({ title: "Could not attach file", message: `${file.name}: ${err?.message || err}`, danger: true });
      }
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
  const modelLabel = status.ready && status.settings?.model
    ? status.settings.model.split(/[\\/]/).pop()
    : status.running
      ? (status.loadProgress?.phase && loadPercent < 100 ? `Loading ${loadPercent}%` : "Loading…")
      : "Select model";

  /* ── render helpers ─────────────────────────────────────────── */
  const renderedMessages = messages.map((m) => {
    if (m.error) {
      return <div key={m.id} className="chat-error">{m.content}</div>;
    }
    const isUser = m.role === "user";
    const split = isUser ? { answer: m.content, reasoning: "" } : splitThinking(m.content);
    const thought = m.reasoning || split.reasoning;
    const streaming = m.streamed && !m.content;
    return (
      <div key={m.id} className={`chat-message-row${isUser ? " user" : " ai"}`}>
        <div className="chat-avatar">{isUser ? "U" : "AI"}</div>
        <div className="chat-bubble-wrap">
          <div className="chat-bubble">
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
              {split.answer || (streaming ? <span className="chat-typing"><i /><i /><i /></span> : "")}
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
                  onClick={() => setEnableThinking((v) => !v)}
                  title="DeepThink: let the model reason before it answers or calls a tool"
                >
                  <Brain size={14} /><span>DeepThink</span>
                </button>
                <button
                  type="button"
                  className={`chat-composer-deepthink-btn tool-toggle${useWeb ? " active" : ""}`}
                  onClick={() => setUseWeb((v) => !v)}
                  title="Will search the web before it answers or plans"
                >
                  <Globe size={14} /><span>Web</span>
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
