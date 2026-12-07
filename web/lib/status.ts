/**
 * System status for the status page: GPU (nvidia-smi), CPU temperature and fans (Linux hwmon),
 * memory, battery, what Ollama has loaded, and the app itself. Every probe is optional: a missing
 * tool or sensor gives null instead of an error, so the page works on any machine.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { getDb } from "./db";
import { getSettings } from "./settings";

const run = promisify(execFile);

export type Gpu = {
  name: string;
  tempC: number | null;
  utilPct: number | null;
  memUsedMiB: number | null;
  memTotalMiB: number | null;
  powerW: number | null;
  clockMHz: number | null;
  pstate: string | null;
};
export type Status = {
  at: number;
  host: string;
  gpus: Gpu[];
  cpu: { model: string; cores: number; tempC: number | null; load: [number, number, number] };
  fans: { label: string; rpm: number }[];
  memory: { usedBytes: number; totalBytes: number };
  battery: { pct: number; status: string } | null;
  uptimeSec: number;
  ollama: { up: boolean; version: string | null; loaded: { name: string; sizeBytes: number; vramBytes: number; until: string | null }[] };
  app: { uptimeSec: number; personas: number; messages: number; dbBytes: number | null };
};

const num = (s: string | undefined) => {
  const n = Number(String(s ?? "").trim());
  return s === undefined || String(s).includes("N/A") || !Number.isFinite(n) ? null : n;
};

/** Parse `nvidia-smi --query-gpu=... --format=csv,noheader,nounits` output. */
export function parseNvidiaSmi(out: string): Gpu[] {
  return out
    .trim()
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      const [name, temp, util, used, total, power, clock, pstate] = l.split(",").map((x) => x.trim());
      return {
        name,
        tempC: num(temp),
        utilPct: num(util),
        memUsedMiB: num(used),
        memTotalMiB: num(total),
        powerW: num(power),
        clockMHz: num(clock),
        pstate: pstate && !pstate.includes("N/A") ? pstate : null,
      };
    });
}

async function gpus(): Promise<Gpu[]> {
  try {
    const { stdout } = await run(
      "nvidia-smi",
      ["--query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,clocks.sm,pstate", "--format=csv,noheader,nounits"],
      { timeout: 3000 },
    );
    return parseNvidiaSmi(stdout);
  } catch {
    return [];
  }
}

const read = (p: string) => {
  try {
    return fs.readFileSync(/* turbopackIgnore: true */ p, "utf8").trim();
  } catch {
    return undefined;
  }
};

/** CPU package temperature and fan speeds from /sys/class/hwmon (Linux only). */
export function hwmon(root: string = /* turbopackIgnore: true */ "/sys/class/hwmon"): { cpuTempC: number | null; fans: { label: string; rpm: number }[] } {
  let cpuTempC: number | null = null;
  const fans: { label: string; rpm: number }[] = [];
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(/* turbopackIgnore: true */ root);
  } catch {
    return { cpuTempC, fans };
  }
  for (const d of dirs.sort()) {
    const dir = path.join(/* turbopackIgnore: true */ root, d);
    const name = read(path.join(/* turbopackIgnore: true */ dir, "name")) ?? "";
    let files: string[] = [];
    try {
      files = fs.readdirSync(/* turbopackIgnore: true */ dir);
    } catch {
      continue;
    }
    if (cpuTempC === null && /^(coretemp|k10temp|zenpower|cpu_thermal)$/.test(name)) {
      const temps = files.filter((f) => /^temp\d+_input$/.test(f));
      const pkg = temps.find((f) => /package|tctl|tdie/i.test(read(path.join(/* turbopackIgnore: true */ dir, f.replace("_input", "_label"))) ?? "")) ?? temps[0];
      const v = pkg ? num(read(path.join(/* turbopackIgnore: true */ dir, pkg))) : null;
      if (v !== null) cpuTempC = v / 1000;
    }
    for (const f of files.filter((f) => /^fan\d+_input$/.test(f))) {
      const rpm = num(read(path.join(/* turbopackIgnore: true */ dir, f)));
      if (rpm === null) continue;
      const label = read(path.join(/* turbopackIgnore: true */ dir, f.replace("_input", "_label"))) ?? `${name} ${f.replace("_input", "")}`;
      fans.push({ label: label.replace(/_/g, " "), rpm });
    }
  }
  return { cpuTempC, fans };
}

function memory(): { usedBytes: number; totalBytes: number } {
  const info = read("/proc/meminfo");
  const avail = info?.match(/^MemAvailable:\s+(\d+) kB/m);
  const total = os.totalmem();
  return { totalBytes: total, usedBytes: total - (avail ? Number(avail[1]) * 1024 : os.freemem()) };
}

function battery(): Status["battery"] {
  try {
    const bat = fs.readdirSync("/sys/class/power_supply").find((d) => /^BAT/.test(d));
    if (!bat) return null;
    const pct = num(read(`/sys/class/power_supply/${bat}/capacity`));
    return pct === null ? null : { pct, status: read(`/sys/class/power_supply/${bat}/status`) ?? "Unknown" };
  } catch {
    return null;
  }
}

async function ollama(url: string): Promise<Status["ollama"]> {
  const base = url.replace(/\/+$/, "");
  try {
    const [v, ps] = await Promise.all([
      fetch(`${base}/api/version`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json() as Promise<{ version?: string }>),
      fetch(`${base}/api/ps`, { signal: AbortSignal.timeout(2000) }).then(
        (r) => r.json() as Promise<{ models?: { name: string; size?: number; size_vram?: number; expires_at?: string }[] }>,
      ),
    ]);
    return {
      up: true,
      version: v.version ?? null,
      loaded: (ps.models ?? []).map((m) => ({
        name: m.name.replace(/:latest$/, ""),
        sizeBytes: m.size ?? 0,
        vramBytes: m.size_vram ?? 0,
        until: m.expires_at ?? null,
      })),
    };
  } catch {
    return { up: false, version: null, loaded: [] };
  }
}

function app(): Status["app"] {
  const db = getDb();
  const c = db.prepare("SELECT (SELECT count(*) FROM personas) AS p, (SELECT count(*) FROM messages) AS m").get() as { p: number; m: number };
  const file = process.env.MIMIC_DB || path.join(process.cwd(), "data", "mimic.db");
  let dbBytes: number | null = null;
  if (file !== ":memory:") {
    try {
      dbBytes = fs.statSync(/* turbopackIgnore: true */ file).size + (fs.existsSync(`${file}-wal`) ? fs.statSync(`${file}-wal`).size : 0);
    } catch {}
  }
  return { uptimeSec: Math.round(process.uptime()), personas: c.p, messages: c.m, dbBytes };
}

let cache: { at: number; status: Promise<Status> } | null = null;

/** Current status; several open status pages share one probe per second. */
export function getStatus(): Promise<Status> {
  if (cache && Date.now() - cache.at < 1000) return cache.status;
  const status = (async (): Promise<Status> => {
    const [g, o] = await Promise.all([gpus(), ollama(getSettings().ollamaUrl)]);
    const h = hwmon();
    const cpus = os.cpus();
    return {
      at: Date.now(),
      host: os.hostname(),
      gpus: g,
      cpu: { model: cpus[0]?.model.trim() ?? "CPU", cores: cpus.length, tempC: h.cpuTempC, load: os.loadavg().map((x) => Math.round(x * 100) / 100) as [number, number, number] },
      fans: h.fans,
      memory: memory(),
      battery: battery(),
      uptimeSec: Math.round(os.uptime()),
      ollama: o,
      app: app(),
    };
  })();
  cache = { at: Date.now(), status };
  return status;
}
