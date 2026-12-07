"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ModelOption } from "@/lib/openrouter";
import type { RetrievedExample } from "@/lib/retrieve";
import type { ChatSummary } from "@/lib/chat";
import TypingDots from "@/components/TypingDots";

type Bubble = { id: string; role: "user" | "assistant"; text: string; replyKey?: string };
type Reply = { model: string | null; examples: RetrievedExample[] };

const pause = (text: string) => Math.min(1400, 350 + text.length * 22);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function label(m: ModelOption): string {
  const price = m.group === "local" ? "on this machine" : m.free ? "free" : m.price ? `$${m.price.prompt}/$${m.price.completion} per M` : "";
  const ctx = m.context ? `${Math.round(m.context / 1000)}k ctx` : "";
  return [m.name, price, ctx].filter(Boolean).join(" · ");
}

export default function ChatClient({ persona, chats: initialChats }: { persona: { id: number; name: string }; chats: ChatSummary[] }) {
  const [models, setModels] = useState<ModelOption[]>([]);
  const [model, setModel] = useState("");
  const [modelErr, setModelErr] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  const [chats, setChats] = useState(initialChats);
  const [chatId, setChatId] = useState<number | null>(initialChats[0]?.id ?? null);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [replies, setReplies] = useState<Record<string, Reply>>({});
  const [drawer, setDrawer] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [typing, setTyping] = useState(false);
  const [notice, setNotice] = useState<string | null>(null); // errors
  const [info, setInfo] = useState<string | null>(null); // everything else
  const [prompt, setPrompt] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch(`/api/models?personaId=${persona.id}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error);
        setModels(j.models);
        setModel(j.default);
        if (j.warning) setModelErr(j.warning);
      })
      .catch((e) => setModelErr(String(e.message ?? e)));
  }, [persona.id]);

  const loadChat = useCallback(async (id: number | null) => {
    setChatId(id);
    setBubbles([]);
    setReplies({});
    if (!id) return;
    const r = await fetch(`/api/chats/${id}?examples=1`);
    if (!r.ok) return;
    const j = (await r.json()) as { messages: { id: number; role: "user" | "assistant"; content: string; model: string | null; examples?: RetrievedExample[] }[] };
    const bs: Bubble[] = [];
    const rs: Record<string, Reply> = {};
    for (const m of j.messages) {
      const key = `m${m.id}`;
      if (m.role === "assistant") rs[key] = { model: m.model, examples: m.examples ?? [] };
      m.content.split("\n").forEach((t, i) => bs.push({ id: `${key}-${i}`, role: m.role, text: t, replyKey: m.role === "assistant" ? key : undefined }));
    }
    setBubbles(bs);
    setReplies(rs);
  }, []);

  useEffect(() => {
    loadChat(chatId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Chats live on the server, so another device may have deleted one: refresh the list when
  // this tab comes back, and leave a chat that no longer exists.
  const chatIdRef = useRef(chatId);
  chatIdRef.current = chatId;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  useEffect(() => {
    const sync = async () => {
      if (document.visibilityState !== "visible" || busyRef.current) return;
      const r = await fetch(`/api/chats?personaId=${persona.id}`, { cache: "no-store" }).catch(() => null);
      if (!r?.ok) return;
      const list = ((await r.json()) as { chats: ChatSummary[] }).chats;
      setChats(list);
      const current = chatIdRef.current;
      if (current && !list.some((c) => c.id === current)) {
        loadChat(null);
        setInfo("That chat was deleted on another device.");
      }
    };
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
    };
  }, [persona.id, loadChat]);

  const importRef = useRef<HTMLInputElement>(null);

  async function importFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      setNotice(`${file.name} isn't a mimic chat export`);
      return;
    }
    const r = await fetch("/api/chats/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ personaId: persona.id, chat: data }),
    });
    const j = (await r.json().catch(() => ({}))) as { chatId?: number; messages?: number; personaMismatch?: boolean; error?: string };
    if (!r.ok || !j.chatId) {
      setNotice(`couldn't import: ${j.error ?? r.status}`);
      return;
    }
    const list = await fetch(`/api/chats?personaId=${persona.id}`, { cache: "no-store" }).then((x) => x.json()).catch(() => null);
    if (list?.chats) setChats(list.chats);
    await loadChat(j.chatId);
    const from = (data as { persona?: string }).persona;
    const title = (data as { title?: string }).title;
    setNotice(null);
    setInfo(
      `Restored ${title ? `“${title}”` : "the chat"}.` + (j.personaMismatch ? ` It was exported from ${from}; it's now a chat with ${persona.name}.` : ""),
    );
  }

  async function deleteChat() {
    if (!chatId || busy) return;
    const title = chats.find((c) => c.id === chatId)?.title || "this chat";
    if (!window.confirm(`Delete “${title}”? It's removed from the server, so it disappears on every device. Export it first if you want to bring it back later.`)) return;
    const r = await fetch(`/api/chats/${chatId}`, { method: "DELETE" });
    if (!r.ok && r.status !== 404) {
      setNotice(`couldn't delete: ${((await r.json().catch(() => ({}))) as { error?: string }).error ?? r.status}`);
      return;
    }
    setChats((c) => c.filter((x) => x.id !== chatId));
    loadChat(null);
    setNotice(null);
    setInfo("Chat deleted.");
  }

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [bubbles, typing]);

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    const text = input.trim();
    if (!text || busy || !model) return;
    setInput("");
    setBusy(true);
    setNotice(null);
    setInfo(null);
    const stamp = Date.now();
    setBubbles((b) => [...b, { id: `u${stamp}`, role: "user", text }]);
    setTyping(true);

    const replyKey = `r${stamp}`;
    const queue: string[] = [];
    let streamDone = false;
    let shown = 0;

    // Show bubbles one by one with a short typing pause, so a burst feels like real texts.
    const drain = (async () => {
      while (!streamDone || queue.length) {
        if (!queue.length) {
          await sleep(60);
          continue;
        }
        const t = queue.shift()!;
        if (shown > 0) {
          setTyping(true);
          await sleep(pause(t));
        }
        shown++;
        setBubbles((b) => [...b, { id: `${replyKey}-${shown}`, role: "assistant", text: t, replyKey }]);
      }
      setTyping(false);
    })();

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ personaId: persona.id, chatId, message: text, model }),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        if (res.status === 404 && j.error === "chat not found") {
          // deleted on another device: start fresh, keeping what was typed
          setChats((c) => c.filter((x) => x.id !== chatId));
          await loadChat(null);
          setInput(text);
          setInfo("That chat was deleted on another device. Send again to start a new one.");
        } else {
          setNotice(j.error ?? `error ${res.status}`);
        }
      } else {
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buf = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const ev = block.match(/^event: (.*)$/m)?.[1];
            const data = JSON.parse(block.match(/^data: (.*)$/m)?.[1] ?? "null");
            if (ev === "meta") {
              if (!chatId) {
                setChatId(data.chatId);
                setChats((c) => [{ id: data.chatId, title: text.slice(0, 60), created_at: Date.now(), count: 0 }, ...c]);
              }
              setReplies((r) => ({ ...r, [replyKey]: { model: data.model, examples: data.examples } }));
            } else if (ev === "compacting") {
              setInfo("Compacting older messages into a summary first…");
            } else if (ev === "compacted") {
              setInfo(`Compacted: the summary now covers ${data.compacted} earlier messages.`);
            } else if (ev === "notice") {
              setNotice(data.message);
            } else if (ev === "bubble") {
              queue.push(data.text);
            } else if (ev === "error") {
              if (data.code === "rate_limited") setLimited(true);
              setNotice(data.message);
            }
          }
        }
      }
    } catch (err) {
      setNotice(String((err as Error).message));
    } finally {
      streamDone = true;
      await drain;
      setBusy(false);
    }
  }

  async function showPrompt() {
    const text = input.trim() || "hey";
    const r = await fetch("/api/chat/dry-run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ personaId: persona.id, chatId, message: text }),
    });
    const j = await r.json();
    if (!r.ok) return setPrompt(j.error);
    const t = j.tokens, c = j.compaction;
    setPrompt(
      `${j.system}\n\n— then ${j.messages.length - 2} history messages and: “${text}”\n\n` +
        `size: ~${t.total} tokens (instructions + examples ~${t.system}, history ~${t.history})\n` +
        `compacting: ${c.summarised ? `summary covers ${c.summarised} earlier messages; ` : ""}` +
        (c.afterTokens ? `next at ~${c.afterTokens} history tokens, keeping the last ${c.keep}` : "off") +
        (model.startsWith("ollama/") ? `\nlocal context window: ${c.ollamaContext} tokens` : "") +
        `\n\nsearch: ${j.query || "(no words)"}`,
    );
  }

  async function compactNow() {
    if (!chatId || busy) return;
    setBusy(true);
    setNotice(null);
    setInfo("Compacting…");
    const r = await fetch(`/api/chats/${chatId}/compact`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
    });
    const j = (await r.json().catch(() => ({}))) as { compacted?: number; kept?: number; error?: string };
    setBusy(false);
    if (!r.ok) {
      setInfo(null);
      setNotice(j.error ?? `error ${r.status}`);
      return;
    }
    setInfo(`Compacted: the summary now covers ${j.compacted} earlier messages; the last ${j.kept} stay word for word.`);
  }

  const deepseek = models.find((m) => m.group === "deepseek");
  const current = models.find((m) => m.id === model);
  const drawerReply = drawer ? replies[drawer] : null;

  return (
    <main className="chat">
      <header className="chat-head">
        <h1>{persona.name}</h1>
        <div className="model-picker">
          <select
            aria-label="model"
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              setLimited(false);
            }}
          >
            {!models.length && <option value="">{modelErr ? "models unavailable" : "loading models…"}</option>}
            <optgroup label="Free">
              {models.filter((m) => m.group === "free").map((m) => (
                <option key={m.id} value={m.id}>{label(m)}</option>
              ))}
            </optgroup>
            {models.some((m) => m.group === "local") && (
              <optgroup label="Local (Ollama)">
                {models.filter((m) => m.group === "local").map((m) => (
                  <option key={m.id} value={m.id}>{label(m)}</option>
                ))}
              </optgroup>
            )}
            {deepseek && (
              <optgroup label="DeepSeek (paid fallback)">
                <option value={deepseek.id}>{label(deepseek)}</option>
              </optgroup>
            )}
            {model && !current && models.length > 0 && <option value={model}>{model}</option>}
          </select>
          {limited && (
            <span className="limit">
              free limit reached
              {deepseek && model !== deepseek.id && (
                <button onClick={() => { setModel(deepseek.id); setLimited(false); setNotice(null); }}>switch to DeepSeek</button>
              )}
            </span>
          )}
        </div>
        <div className="chat-tools">
          <select aria-label="conversation" value={chatId ?? ""} onChange={(e) => loadChat(e.target.value ? Number(e.target.value) : null)}>
            <option value="">New chat</option>
            {chats.map((c) => (
              <option key={c.id} value={c.id}>{c.title || `chat ${c.id}`}</option>
            ))}
          </select>
          <button className="link-button" onClick={showPrompt}>show prompt</button>
          {chatId && (
            <a className="link-button" href={`/api/chats/${chatId}/export`} download>export</a>
          )}
          {chatId && (
            <button className="link-button" onClick={compactNow} disabled={busy || !model}>compact now</button>
          )}
          <button className="link-button" onClick={() => importRef.current?.click()} disabled={busy}>import</button>
          <input ref={importRef} type="file" accept=".json,application/json" onChange={importFile} hidden />
          {chatId && (
            <button className="link-button danger" onClick={deleteChat} disabled={busy}>delete chat</button>
          )}
        </div>
        {current?.group === "local" && <p className="muted privacy-note">Runs on the Ollama machine: messages stay local. Big models can take a while to start.</p>}
        {current?.group === "free" && <p className="privacy-note">Free endpoints are often served by providers that log or train on prompts: real messages go to them.</p>}
        {modelErr && <p className="error">{modelErr}</p>}
      </header>

      <div className="thread" aria-live="polite">
        {bubbles.length === 0 && <p className="muted empty">Say something to {persona.name}.</p>}
        {bubbles.map((b, i) => {
          const lastOfReply = b.replyKey && bubbles[i + 1]?.replyKey !== b.replyKey;
          return (
            <div key={b.id} className={`bubble ${b.role === "user" ? "mine" : "theirs"}`}>
              <span>{b.text}</span>
              {lastOfReply && replies[b.replyKey!] && replies[b.replyKey!].examples.length > 0 && (
                <button className="examples-link" onClick={() => setDrawer(b.replyKey!)}>
                  {replies[b.replyKey!].examples.length} examples
                </button>
              )}
            </div>
          );
        })}
        {typing && (
          <div className="bubble theirs typing" aria-label={`${persona.name} is typing`}>
            <TypingDots />
          </div>
        )}
        <div ref={endRef} />
      </div>

      {notice && <p className="notice" role="alert">{notice}</p>}
      {info && !notice && <p className="status chat-info" role="status">{info}</p>}

      <form className="composer" onSubmit={send}>
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          placeholder={`Text ${persona.name}`}
          rows={1}
          aria-label="message"
        />
        <button type="submit" disabled={busy || !input.trim() || !model}>Send</button>
      </form>

      {drawerReply && (
        <aside className="drawer" role="dialog" aria-label="examples used">
          <header>
            <h2>Examples used</h2>
            <span className="muted mono">{drawerReply.model}</span>
            <button className="link-button" onClick={() => setDrawer(null)}>close</button>
          </header>
          {drawerReply.examples.map((ex) => (
            <div key={ex.id} className="example">
              <p className="mono muted">{ex.chat} · {ex.matched ? "matched" : "random"}</p>
              {ex.context.map((c, i) => (
                <p key={i} className={c.author === persona.name ? "me" : "them"}>{c.parts.join(" / ")}</p>
              ))}
              {ex.reply.map((r, i) => (
                <p key={`r${i}`} className="me">{r}</p>
              ))}
            </div>
          ))}
        </aside>
      )}

      {prompt && (
        <aside className="drawer prompt" role="dialog" aria-label="prompt">
          <header>
            <h2>Prompt (dry run)</h2>
            <button className="link-button" onClick={() => setPrompt(null)}>close</button>
          </header>
          <pre className="mono">{prompt}</pre>
        </aside>
      )}
    </main>
  );
}
