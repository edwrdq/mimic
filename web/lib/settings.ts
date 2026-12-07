import { getDb } from "./db";

export type Settings = {
  temperature: number;
  examplesPerReply: number;
  randomExamples: number;
  /** Favour newer examples: an example this many days older counts for half as much (0 = off). */
  recencyHalfLifeDays: number;
  ollamaUrl: string;
  ollamaModel: string;
};

export const DEFAULT_SETTINGS: Settings = {
  temperature: 1.1,
  examplesPerReply: 12,
  randomExamples: 4,
  recencyHalfLifeDays: 365,
  ollamaUrl: process.env.OLLAMA_HOST || "http://localhost:11434",
  ollamaModel: process.env.MIMIC_OLLAMA_MODEL || "qwen4_35b",
};

export function getSetting(key: string): string | undefined {
  const row = getDb().prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value;
}

export function setSetting(key: string, value: string): void {
  getDb()
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, value);
}

export function getSettings(): Settings {
  const raw = getSetting("app");
  const saved = raw ? (JSON.parse(raw) as Partial<Settings>) : {};
  return { ...DEFAULT_SETTINGS, ...saved };
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings() };
  if (patch.temperature !== undefined) next.temperature = clamp(Number(patch.temperature), 0, 2);
  if (patch.examplesPerReply !== undefined) next.examplesPerReply = Math.round(clamp(Number(patch.examplesPerReply), 0, 40));
  if (patch.randomExamples !== undefined) next.randomExamples = Math.round(clamp(Number(patch.randomExamples), 0, 20));
  if (patch.recencyHalfLifeDays !== undefined) next.recencyHalfLifeDays = Math.round(clamp(Number(patch.recencyHalfLifeDays), 0, 3650));
  if (patch.ollamaUrl !== undefined) next.ollamaUrl = String(patch.ollamaUrl).trim();
  if (patch.ollamaModel !== undefined) next.ollamaModel = String(patch.ollamaModel).trim();
  setSetting("app", JSON.stringify(next));
  return next;
}

function clamp(n: number, lo: number, hi: number) {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}
