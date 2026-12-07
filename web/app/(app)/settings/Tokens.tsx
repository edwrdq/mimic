"use client";

import { useEffect, useState } from "react";
import type { UploadToken } from "@/lib/tokens";

export default function Tokens({ initial }: { initial: UploadToken[] }) {
  const [tokens, setTokens] = useState(initial);
  const [label, setLabel] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);

  async function refresh() {
    const r = await fetch("/api/tokens");
    if (r.ok) setTokens(((await r.json()) as { tokens: UploadToken[] }).tokens);
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const r = await fetch("/api/tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: label || "cli" }),
    });
    if (r.ok) {
      setFresh(((await r.json()) as { token: string }).token);
      setLabel("");
      refresh();
    }
  }

  async function revoke(id: number) {
    await fetch(`/api/tokens/${id}`, { method: "DELETE" });
    refresh();
  }

  const [origin, setOrigin] = useState("https://your-server");
  useEffect(() => setOrigin(window.location.origin), []);
  // same output on server and client (no locale or timezone differences during hydration)
  const day = (t: number) => new Date(t).toISOString().slice(0, 10);

  return (
    <section className="panel">
      <h2>Upload tokens</h2>
      <p className="muted">
        For <code>mimic-parse push</code>, so the CLI can upload a bundle without your password.
      </p>
      <form onSubmit={create} className="row">
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="label, e.g. desktop" aria-label="token label" />
        <button type="submit">Create token</button>
      </form>
      {fresh && (
        <div className="callout">
          <p>Copy this now; it won&apos;t be shown again:</p>
          <pre className="mono">{fresh}</pre>
          <pre className="mono">{`MIMIC_TOKEN=${fresh} mimic-parse push person.mimic --server ${origin}`}</pre>
        </div>
      )}
      <ul className="token-list">
        {tokens.map((t) => (
          <li key={t.id}>
            <span>{t.label}</span>{" "}
            <span className="muted mono">
              created {day(t.created_at)}
              {t.last_used_at ? `, used ${day(t.last_used_at)}` : ", never used"}
            </span>{" "}
            <button className="link-button" onClick={() => revoke(t.id)}>revoke</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
