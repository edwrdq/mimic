"use client";

import { useState } from "react";
import DotHorizon from "@/components/DotHorizon";

export default function LoginForm({ setup }: { setup: boolean }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const res = await fetch("/api/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(setup ? { password, setupCode: code } : { password }),
    });
    setBusy(false);
    if (res.ok) {
      window.location.href = "/";
    } else {
      setErr(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "login failed");
    }
  }

  return (
    <main className="login">
      <DotHorizon />
      <form onSubmit={submit} className="login-card crop">
        <h1>
          mimic<span style={{ color: "var(--accent)" }}>.</span>
        </h1>
        <p className="muted">
          {setup
            ? "First run: enter the setup code from the server's log (or data/setup-code.txt on the server), then choose a password."
            : "Replies the way one person texts."}
        </p>
        {setup && (
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="setup code"
            aria-label="setup code"
          />
        )}
        <input
          type="password"
          autoComplete={setup ? "new-password" : "current-password"}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="password"
          autoFocus
          aria-label="password"
        />
        <button type="submit" disabled={busy || !password || (setup && !code)}>
          {setup ? "Set password" : "Log in"}
        </button>
        {err && <p role="alert" className="error">{err}</p>}
      </form>
    </main>
  );
}
