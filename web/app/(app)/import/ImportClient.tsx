"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import DitherReveal from "@/components/DitherReveal";
import ExportUpload from "./ExportUpload";

export type PersonaSummary = {
  id: number;
  name: string;
  aliases: string[];
  message_count: number;
  example_count: number;
  updated_at: number;
};

type Preview = { author: string; text: string; ts: string | null };

export default function ImportClient({ initial }: { initial: PersonaSummary[] }) {
  const [personas, setPersonas] = useState(initial);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [arrived, setArrived] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [origin, setOrigin] = useState("https://your-server");
  useEffect(() => setOrigin(window.location.origin), []);
  const seen = useRef(new Map(initial.map((p) => [p.id, p.updated_at])));
  const uploading = useRef(false);

  /** Reload the list. `announce` is false after our own upload: "Arrived" is for bundles pushed from the CLI. */
  async function refresh(announce = true) {
    const r = await fetch("/api/personas");
    if (!r.ok) return;
    const list = ((await r.json()) as { personas: PersonaSummary[] }).personas;
    for (const p of list) {
      const before = seen.current.get(p.id);
      if (before === undefined || before < p.updated_at) {
        if (announce && (seen.current.size || before !== undefined)) setArrived(`${p.name}: ${p.message_count} messages, ${p.example_count} examples`);
      }
      seen.current.set(p.id, p.updated_at);
    }
    setPersonas(list);
  }

  // Watch for bundles arriving from `mimic-parse push`, while the tab is visible.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible" && !uploading.current) refresh();
    }, 4000);
    return () => clearInterval(t);
  }, []);

  /** Upload with XHR so the dithered reveal can follow upload progress (then the server builds). */
  function upload(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setBusy(true);
    uploading.current = true;
    setProgress(0);
    setStatus(`uploading ${file.name}…`);
    const form = new FormData();
    form.append("bundle", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/bundles");
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) setProgress(0.8 * (ev.loaded / ev.total));
    };
    xhr.upload.onload = () => {
      setProgress(0.85);
      setStatus("building examples, profile and search index…");
    };
    xhr.onloadend = () => {
      setBusy(false);
      uploading.current = false;
      input.value = "";
      let j: { error?: string; persona?: { name: string }; added?: number; duplicates?: number; examples?: number } = {};
      try {
        j = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status < 200 || xhr.status >= 300) {
        setProgress(null);
        setStatus(`upload failed: ${j.error ?? xhr.status}`);
        return;
      }
      setProgress(1);
      setStatus(`${j.persona!.name}: added ${j.added} messages (${j.duplicates} already there), ${j.examples} examples`);
      refresh(false);
    };
    xhr.send(form);
  }

  return (
    <main className="import">
      <h1>Import</h1>

      <ExportUpload onBuilt={() => refresh(false)} />

      <section className="panel">
        <h2>Bundle</h2>
        <p className="muted">
          Or parse exports on another machine with the CLI, and upload the bundle here or push it:
        </p>
        <pre className="mono">{`mimic-parse authors ~/exports
mimic-parse build ~/exports --name "Alex" --alias Me -o alex.mimic
MIMIC_TOKEN=… mimic-parse push alex.mimic --server ${origin}`}</pre>
        <label className="file-button">
          <input type="file" accept=".mimic" onChange={upload} disabled={busy} />
          {busy ? "Uploading…" : "Upload .mimic bundle"}
        </label>
        {progress !== null && <DitherReveal progress={progress} active={busy} label={busy ? `${Math.round(progress * 100)}%` : "done"} />}
        {status && <p className="status" role="status">{status}</p>}
        {arrived && <p className="status arrived" role="status">Arrived: {arrived}</p>}
      </section>

      <section className="panel">
        <h2>People</h2>
        {personas.length === 0 && <p className="muted">Nothing imported yet.</p>}
        {personas.map((p) => (
          <PersonaRow key={p.id} p={p} onChange={() => refresh(false)} />
        ))}
      </section>

      <PasteBox personas={personas} onSaved={() => refresh(false)} />
    </main>
  );
}

function PersonaRow({ p, onChange }: { p: PersonaSummary; onChange: () => void }) {
  const [aliases, setAliases] = useState(p.aliases.join(", "));
  const [msg, setMsg] = useState<string | null>(null);

  async function saveAndBuild() {
    setMsg("building…");
    await fetch(`/api/personas/${p.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ aliases: aliases.split(",").map((a) => a.trim()).filter(Boolean) }),
    });
    const r = await fetch(`/api/personas/${p.id}/build`, { method: "POST" });
    const j = await r.json();
    setMsg(r.ok ? `${j.examples} examples from ${j.messages} messages` : j.error);
    onChange();
  }

  async function remove() {
    if (!confirm(`Delete ${p.name} and all their messages from the server?`)) return;
    await fetch(`/api/personas/${p.id}`, { method: "DELETE" });
    onChange();
  }

  return (
    <div className="persona-row">
      <div>
        <Link href={`/personas/${p.id}`}><strong>{p.name}</strong></Link>{" "}
        <span className="muted mono">{p.message_count} msgs · {p.example_count} examples</span>
      </div>
      <label className="row">
        <span className="muted">also appears as</span>
        <input value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="Me, nickname" />
        <button onClick={saveAndBuild}>Save &amp; rebuild</button>
        <button className="link-button danger" onClick={remove}>delete</button>
      </label>
      {msg && <p className="muted">{msg}</p>}
    </div>
  );
}

function PasteBox({ personas, onSaved }: { personas: PersonaSummary[]; onSaved: () => void }) {
  const [personaId, setPersonaId] = useState<number | "new">(personas[0]?.id ?? "new");
  const [newName, setNewName] = useState("");
  const [chat, setChat] = useState("");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<Preview[] | null>(null);
  const [dropped, setDropped] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const who = personaId === "new" ? { name: newName } : { personaId };

  async function split() {
    setBusy(true);
    setMsg("splitting with Ollama…");
    setPreview(null);
    const r = await fetch("/api/paste", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "preview", text, ...who }),
    });
    const j = await r.json();
    setBusy(false);
    if (!r.ok) return setMsg(j.error);
    setPreview(j.messages);
    setDropped(j.dropped);
    setMsg(`${j.messages.length} messages from ${j.model}. Click an author to reassign it.`);
  }

  const authors = preview ? [...new Set([...(personaId === "new" ? [newName] : [personas.find((p) => p.id === personaId)?.name ?? ""]), ...preview.map((m) => m.author)])].filter(Boolean) : [];

  function cycle(i: number) {
    if (!preview) return;
    const next = [...preview];
    const at = authors.indexOf(next[i].author);
    next[i] = { ...next[i], author: authors[(at + 1) % authors.length] };
    setPreview(next);
  }

  async function save() {
    setBusy(true);
    const r = await fetch("/api/paste", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "save", text, chat: chat || "pasted", messages: preview, ...who }),
    });
    const j = await r.json();
    setBusy(false);
    if (!r.ok) return setMsg(j.error);
    setMsg(`saved ${j.added} messages to ${j.persona.name} (${j.examples} examples)${j.rejected ? `, ${j.rejected} rejected by the verbatim check` : ""}`);
    setPreview(null);
    setText("");
    onSaved();
  }

  return (
    <section className="panel">
      <h2>Paste a conversation</h2>
      <p className="muted">Plain text with no export format. A local model splits it into messages; nothing is saved until you confirm.</p>
      <div className="row">
        <select value={personaId} onChange={(e) => setPersonaId(e.target.value === "new" ? "new" : Number(e.target.value))} aria-label="persona">
          {personas.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
          <option value="new">New person…</option>
        </select>
        {personaId === "new" && <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="their name as written" />}
        <input value={chat} onChange={(e) => setChat(e.target.value)} placeholder="chat label, e.g. sam-sms" />
      </div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={10} placeholder={"Sam: are you coming saturday\nAlex: ya"} aria-label="pasted conversation" />
      <div className="row">
        <button onClick={split} disabled={busy || !text.trim() || (personaId === "new" && !newName.trim())}>Split into messages</button>
        {preview && <button onClick={save} disabled={busy || !preview.length}>Save {preview.length} messages</button>}
      </div>
      {msg && <p className="status" role="status">{msg}</p>}
      {preview && (
        <table className="preview">
          <thead>
            <tr><th>#</th><th>author</th><th>text</th></tr>
          </thead>
          <tbody>
            {preview.map((m, i) => (
              <tr key={i}>
                <td className="mono">{i + 1}</td>
                <td><button className="author-chip" onClick={() => cycle(i)} title="click to reassign">{m.author}</button></td>
                <td className="pre">{m.text}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {dropped.length > 0 && (
        <details>
          <summary>{dropped.length} dropped</summary>
          <ul>{dropped.map((d, i) => <li key={i} className="mono">{d}</li>)}</ul>
        </details>
      )}
    </section>
  );
}
