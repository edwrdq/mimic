"use client";

import { useState } from "react";
import type { Settings } from "@/lib/settings";

export default function SettingsForm({ initial }: { initial: Settings }) {
  const [s, setS] = useState(initial);
  const [saved, setSaved] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const r = await fetch("/api/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(s),
    });
    if (r.ok) {
      setS((await r.json()) as Settings);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    }
  }

  return (
    <form onSubmit={save} className="panel settings-grid">
      <h2>Replies</h2>
      <label>
        Temperature <span className="mono">{s.temperature.toFixed(2)}</span>
        <input type="range" min={0} max={2} step={0.05} value={s.temperature}
          onChange={(e) => setS({ ...s, temperature: Number(e.target.value) })} />
      </label>
      <label>
        Matched examples per reply
        <input type="number" min={0} max={40} value={s.examplesPerReply}
          onChange={(e) => setS({ ...s, examplesPerReply: Number(e.target.value) })} />
      </label>
      <label>
        Random examples per reply
        <input type="number" min={0} max={20} value={s.randomExamples}
          onChange={(e) => setS({ ...s, randomExamples: Number(e.target.value) })} />
      </label>
      <label>
        Favour recent messages: half-life in days <span className="muted">(0 = treat all years the same)</span>
        <input type="number" min={0} max={3650} value={s.recencyHalfLifeDays}
          onChange={(e) => setS({ ...s, recencyHalfLifeDays: Number(e.target.value) })} />
      </label>
      <h2>Compacting long chats</h2>
      <p className="muted">
        Once a chat&apos;s messages since its last summary pass this size, the older ones are summarised by the chat&apos;s model
        and the summary goes into the prompt instead. About 4 characters make a token.
      </p>
      <label>
        Compact after this many tokens of history <span className="muted">(0 = never; then whole chats are sent)</span>
        <input type="number" min={0} max={200000} step={500} value={s.compactAfterTokens}
          onChange={(e) => setS({ ...s, compactAfterTokens: Number(e.target.value) })} />
      </label>
      <label>
        Messages kept word for word when compacting
        <input type="number" min={2} max={100} value={s.compactKeepMessages}
          onChange={(e) => setS({ ...s, compactKeepMessages: Number(e.target.value) })} />
      </label>
      <h2>Ollama (local chat models and paste parsing)</h2>
      <label>
        Context window for local chat models, in tokens <span className="muted">(more uses more memory; Ollama reloads the model when this changes)</span>
        <input type="number" min={2048} max={262144} step={1024} value={s.ollamaContext}
          onChange={(e) => setS({ ...s, ollamaContext: Number(e.target.value) })} />
      </label>
      <label>
        Ollama URL
        <input value={s.ollamaUrl} onChange={(e) => setS({ ...s, ollamaUrl: e.target.value })}
          placeholder="http://localhost:11434" />
      </label>
      <label>
        Model for paste parsing
        <input value={s.ollamaModel} onChange={(e) => setS({ ...s, ollamaModel: e.target.value })} />
      </label>
      <div className="row">
        <button type="submit">Save</button>
        {saved && <span className="muted">saved</span>}
      </div>
    </form>
  );
}
