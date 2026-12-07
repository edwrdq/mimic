"use client";

import { useState } from "react";
import DitherReveal from "@/components/DitherReveal";

type FileReport = { path: string; status: "parsed" | "skipped" | "error" | "pasted"; format?: string; messages: number; error?: string };
type Scan = { id: string; authors: { name: string; count: number }[]; files: FileReport[]; messages: number };

const STATUS: Record<FileReport["status"], string> = {
  parsed: "parsed",
  pasted: "split by Ollama",
  skipped: "not a chat export",
  error: "failed",
};

/**
 * Upload raw exports (Telegram/Discord JSON, WhatsApp .txt/.zip, iMessage .txt, CSV/JSONL) and plain
 * pasted-text .txt files. They are processed on the server's machine; pick the person, then build.
 */
export default function ExportUpload({ onBuilt }: { onBuilt: () => void }) {
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [scan, setScan] = useState<Scan | null>(null);
  const [person, setPerson] = useState("");
  const [aliases, setAliases] = useState<Set<string>>(new Set());

  function upload(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const files = [...(input.files ?? [])];
    if (!files.length) return;
    setScan(null);
    setBusy(true);
    setProgress(0);
    setStatus(`uploading ${files.length} file${files.length > 1 ? "s" : ""}…`);
    const form = new FormData();
    for (const f of files) form.append("files", f, f.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/exports");
    xhr.upload.onprogress = (ev) => ev.lengthComputable && setProgress(0.5 * (ev.loaded / ev.total));
    xhr.upload.onload = () => {
      setProgress(0.55);
      setStatus("parsing on the server; plain-text pastes go through Ollama, which can take a minute…");
    };
    xhr.onloadend = () => {
      setBusy(false);
      input.value = "";
      let j: Scan & { error?: string } = {} as Scan & { error?: string };
      try {
        j = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status !== 200) {
        setProgress(null);
        setStatus(`upload failed: ${j.error ?? xhr.status}`);
        return;
      }
      setProgress(0.8);
      setScan(j);
      setPerson(j.authors[0]?.name ?? "");
      setAliases(new Set());
      setStatus(`${j.messages} messages. Pick who to mimic, and tick other names they appear under.`);
    };
    xhr.send(form);
  }

  async function build() {
    if (!scan) return;
    setBusy(true);
    setStatus(`building ${person}…`);
    const r = await fetch(`/api/exports/${scan.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: person, aliases: [...aliases].filter((a) => a !== person) }),
    });
    const j = await r.json();
    setBusy(false);
    if (!r.ok) {
      setStatus(`build failed: ${j.error}`);
      if (r.status === 404) setScan(null);
      return;
    }
    setProgress(1);
    setScan(null);
    setStatus(`${j.persona.name}: added ${j.added} messages (${j.duplicates} already there), ${j.examples} examples. The uploaded files were deleted.`);
    onBuilt();
  }

  async function discard() {
    if (scan) await fetch(`/api/exports/${scan.id}`, { method: "DELETE" });
    setScan(null);
    setProgress(null);
    setStatus("discarded; the uploaded files were deleted");
  }

  const toggle = (name: string) =>
    setAliases((a) => {
      const n = new Set(a);
      if (n.has(name)) n.delete(name);
      else n.add(name);
      return n;
    });

  return (
    <section className="panel">
      <h2>Chat exports</h2>
      <p className="muted">
        Telegram or Discord <code>.json</code>, WhatsApp <code>.txt</code>/<code>.zip</code>, iMessage <code>.txt</code>, <code>.csv</code>/<code>.jsonl</code>, or a
        plain <code>.txt</code> of pasted messages. Files are processed on the server&apos;s machine with mimic-parse and Ollama, and deleted after the build.
      </p>
      <label className="file-button">
        <input type="file" multiple accept=".json,.txt,.zip,.csv,.jsonl,.ndjson" onChange={upload} disabled={busy} />
        {busy && !scan ? "Processing…" : "Upload exports"}
      </label>
      {progress !== null && <DitherReveal progress={progress} active={busy} label={busy ? "processing" : progress >= 1 ? "done" : "ready"} />}
      {status && <p className="status" role="status">{status}</p>}

      {scan && (
        <>
          <table className="preview">
            <thead>
              <tr><th>file</th><th>result</th><th>messages</th></tr>
            </thead>
            <tbody>
              {scan.files.map((f) => (
                <tr key={f.path}>
                  <td className="mono">{f.path}</td>
                  <td className={f.status === "error" ? "error" : ""}>
                    {STATUS[f.status]}
                    {f.format && f.status === "parsed" ? ` (${f.format})` : ""}
                    {f.error ? `: ${f.error}` : ""}
                  </td>
                  <td className="mono">{f.messages}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <table className="preview">
            <thead>
              <tr><th>the person</th><th>same person</th><th>name</th><th>messages</th></tr>
            </thead>
            <tbody>
              {scan.authors.map((a) => (
                <tr key={a.name}>
                  <td><input type="radio" name="person" checked={person === a.name} onChange={() => setPerson(a.name)} aria-label={`mimic ${a.name}`} /></td>
                  <td><input type="checkbox" checked={aliases.has(a.name) && person !== a.name} disabled={person === a.name} onChange={() => toggle(a.name)} aria-label={`${a.name} is the same person`} /></td>
                  <td>{a.name}</td>
                  <td className="mono">{a.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted">A Discord data package only holds its owner&apos;s messages; they show as &ldquo;me&rdquo; here and get the name you pick.</p>
          <div className="row">
            <input value={person} onChange={(e) => setPerson(e.target.value)} placeholder="name to mimic" aria-label="name to mimic" />
            <button onClick={build} disabled={busy || !person.trim()}>Build {person || "persona"}</button>
            <button className="link-button" onClick={discard} disabled={busy}>discard</button>
          </div>
        </>
      )}
    </section>
  );
}
