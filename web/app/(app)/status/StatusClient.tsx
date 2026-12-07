"use client";

import { useEffect, useState } from "react";
import type { Status } from "@/lib/status";
import { vibe } from "@/lib/vibe";

const POLL_MS = 3000;
const HISTORY = 60; // three minutes of readings

const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1)} GB`;
const size = (b: number) => (b < 1024 ** 3 ? `${Math.max(0.1, b / 1024 ** 2).toFixed(1)} MB` : gb(b));
const deg = (t: number | null | undefined) => (t == null ? "?" : String(Math.round(t)));
const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? "" : "s"}`;
const duration = (s: number) => {
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
};
/** 30 °C = 0, 95 °C = 1: where a temperature sits on the thermometer. */
const heat = (t: number | null) => (t === null ? 0 : Math.max(0, Math.min(1, (t - 30) / 65)));

function Sparkline({ values, min = 0, max = 100 }: { values: number[]; min?: number; max?: number }) {
  if (values.length < 2) return <svg className="spark" aria-hidden="true" />;
  const w = 240, h = 48;
  const y = (v: number) => h - ((Math.min(Math.max(v, min), max) - min) / (max - min)) * (h - 4) - 2;
  const pts = values.map((v, i) => `${(i / (HISTORY - 1)) * w},${y(v)}`).join(" ");
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Meter({ value, label }: { value: number; label: string }) {
  return (
    <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} aria-label={label}>
      <span style={{ width: `${Math.round(value * 100)}%` }} />
    </div>
  );
}

export default function StatusClient({ initial }: { initial: Status }) {
  const [s, setS] = useState(initial);
  const [temps, setTemps] = useState<number[]>(initial.gpus[0]?.tempC != null ? [initial.gpus[0].tempC] : []);
  const [utils, setUtils] = useState<number[]>(initial.gpus[0]?.utilPct != null ? [initial.gpus[0].utilPct] : []);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (document.visibilityState === "visible") {
        try {
          const r = await fetch("/api/status", { cache: "no-store" });
          if (!r.ok) throw new Error(String(r.status));
          const next = (await r.json()) as Status;
          setS(next);
          setStale(false);
          const g = next.gpus[0];
          if (g?.tempC != null) setTemps((t) => [...t, g.tempC!].slice(-HISTORY));
          if (g?.utilPct != null) setUtils((u) => [...u, g.utilPct!].slice(-HISTORY));
        } catch {
          setStale(true);
        }
      }
      timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => clearTimeout(timer);
  }, []);

  const gpu = s.gpus[0];
  const hottest = Math.max(...temps, gpu?.tempC ?? 0);

  return (
    <>
      <section className="panel status-hero">
        {gpu ? (
          <>
            <p className="muted mono">{gpu.name}</p>
            <div className="temp-row">
              <span className="temp" style={{ ["--heat" as string]: heat(gpu.tempC) }}>
                {deg(gpu.tempC)}
                <small>°C</small>
              </span>
              <span className="vibe">{vibe(gpu.tempC)}</span>
            </div>
            <div className="thermo" aria-hidden="true">
              <span style={{ width: `${heat(gpu.tempC) * 100}%` }} />
            </div>
            <div className="status-grid">
              <div>
                <h2>Temperature</h2>
                <Sparkline values={temps} min={30} max={95} />
                <p className="mono muted">hottest this visit {deg(hottest)} °C</p>
              </div>
              <div>
                <h2>Load</h2>
                <Sparkline values={utils} />
                <p className="mono muted">
                  {gpu.utilPct ?? "?"}% · {gpu.powerW != null ? `${gpu.powerW.toFixed(0)} W` : "? W"} · {gpu.clockMHz ?? "?"} MHz{gpu.pstate ? ` · ${gpu.pstate}` : ""}
                </p>
              </div>
              {gpu.memUsedMiB != null && gpu.memTotalMiB != null && (
                <div>
                  <h2>VRAM</h2>
                  <Meter value={gpu.memUsedMiB / gpu.memTotalMiB} label="VRAM used" />
                  <p className="mono muted">
                    {(gpu.memUsedMiB / 1024).toFixed(1)} / {(gpu.memTotalMiB / 1024).toFixed(1)} GB
                  </p>
                </div>
              )}
            </div>
          </>
        ) : (
          <p className="muted">No NVIDIA GPU found (nvidia-smi isn&apos;t available), so no temperature to gawk at.</p>
        )}
        {stale && <p className="error">lost contact with the server, retrying…</p>}
      </section>

      <section className="panel">
        <h2>Ollama</h2>
        {!s.ollama.up ? (
          <p className="muted">not reachable at the URL in Settings</p>
        ) : s.ollama.loaded.length === 0 ? (
          <p className="muted">running{s.ollama.version ? ` (v${s.ollama.version})` : ""}, nothing loaded: the GPU is resting</p>
        ) : (
          <>
            <p className="muted">running{s.ollama.version ? ` (v${s.ollama.version})` : ""}</p>
            <table className="preview">
              <thead>
                <tr><th>loaded model</th><th>size</th><th>on GPU</th><th>unloads</th></tr>
              </thead>
              <tbody>
                {s.ollama.loaded.map((m) => (
                  <tr key={m.name}>
                    <td className="mono">{m.name}</td>
                    <td className="mono">{gb(m.sizeBytes)}</td>
                    <td className="mono">{m.sizeBytes ? Math.round((m.vramBytes / m.sizeBytes) * 100) : 0}%</td>
                    <td className="mono">{m.until ? new Date(m.until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "?"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      <section className="panel status-grid">
        <div>
          <h2>CPU</h2>
          <p className="mono">{s.cpu.tempC != null ? `${Math.round(s.cpu.tempC)} °C` : "? °C"} · load {s.cpu.load[0]}</p>
          <p className="muted mono small">{s.cpu.model} · {s.cpu.cores} threads</p>
        </div>
        <div>
          <h2>Memory</h2>
          <Meter value={s.memory.usedBytes / s.memory.totalBytes} label="memory used" />
          <p className="mono muted">{gb(s.memory.usedBytes)} / {gb(s.memory.totalBytes)}</p>
        </div>
        {s.fans.length > 0 && (
          <div>
            <h2>Fans</h2>
            {s.fans.map((f) => (
              <p key={f.label} className="mono">
                <span className={`fan${f.rpm > 0 ? " spinning" : ""}`} style={{ animationDuration: `${Math.max(0.2, 1200 / Math.max(f.rpm, 1)).toFixed(2)}s` }} aria-hidden="true">✳</span> {f.label}: {f.rpm} rpm
              </p>
            ))}
          </div>
        )}
        {s.battery && (
          <div>
            <h2>Battery</h2>
            <Meter value={s.battery.pct / 100} label="battery" />
            <p className="mono muted">{s.battery.pct}% · {s.battery.status.toLowerCase()}</p>
          </div>
        )}
        <div>
          <h2>Machine</h2>
          <p className="mono">{s.host}</p>
          <p className="muted mono small">up {duration(s.uptimeSec)}</p>
        </div>
        <div>
          <h2>mimic</h2>
          <p className="mono">{plural(s.app.personas, "persona")} · {plural(s.app.messages, "message")}</p>
          <p className="muted mono small">
            server up {duration(s.app.uptimeSec)}{s.app.dbBytes != null ? ` · database ${size(s.app.dbBytes)}` : ""}
          </p>
        </div>
      </section>
    </>
  );
}
