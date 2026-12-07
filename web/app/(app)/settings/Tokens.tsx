"use client";

import { useState } from "react";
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

  const origin = typeof window === "undefined" ? "https://your-server" : window.location.origin;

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
              created {new Date(t.created_at).toLocaleDateString()}
              {t.last_used_at ? `, used ${new Date(t.last_used_at).toLocaleDateString()}` : ", never used"}
            </span>{" "}
            <button className="link-button" onClick={() => revoke(t.id)}>revoke</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
