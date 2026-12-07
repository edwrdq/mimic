/**
 * Raw chat exports uploaded through the web app, processed on the machine running the server:
 * the files go to a private temporary folder, `mimic-parse` (the Rust CLI) parses them, plain-text
 * pastes are split by Ollama through `mimic-parse paste`, and after you pick the person the bundle is
 * built and ingested. The raw files are deleted afterwards (or after 2 hours if abandoned).
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parseBundle } from "./bundle";
import { ingestBundle } from "./ingest";
import { getSettings } from "./settings";

const run = promisify(execFile);

export const ALLOWED_EXT = new Set([".json", ".txt", ".zip", ".csv", ".jsonl", ".ndjson"]);
export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024; // 1 GiB per upload
const EXPIRE_MS = 2 * 3600_000;
const ID_RE = /^[a-f0-9]{32}$/;

export class ExportError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/** The mimic-parse binary: MIMIC_PARSE_BIN, else a build inside ../parser. */
export function parserBin(): string | null {
  const exe = process.platform === "win32" ? ".exe" : "";
  const candidates = [
    process.env.MIMIC_PARSE_BIN,
    ...["release", "x86_64-unknown-linux-musl/release", "debug"].map((d) => path.resolve(process.cwd(), "../parser/target", d, `mimic-parse${exe}`)),
  ].filter((p): p is string => !!p);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function uploadRoot(): string {
  const db = process.env.MIMIC_DB || path.join(process.cwd(), "data", "mimic.db");
  const root = db === ":memory:" ? path.join(os.tmpdir(), "mimic-uploads-test") : path.join(path.dirname(db), "uploads");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  return root;
}

function jobDir(id: string): string {
  if (!ID_RE.test(id)) throw new ExportError("bad upload id", 400);
  const dir = path.join(uploadRoot(), id);
  if (!fs.existsSync(dir)) throw new ExportError("upload not found or expired", 404);
  return dir;
}

/** Keep the file's own name (chat labels come from it) but nothing that could escape the folder. */
export function safeName(name: string): string {
  let n = path.basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f/]/g, "_").trim().slice(-120);
  if (!n || n === "." || n === "..") n = "file";
  if (n.startsWith(".")) n = `_${n}`;
  return n;
}

export function cleanupExpired(): void {
  const root = uploadRoot();
  for (const d of fs.readdirSync(root)) {
    const p = path.join(root, d);
    try {
      if (Date.now() - fs.statSync(p).mtimeMs > EXPIRE_MS) fs.rmSync(p, { recursive: true, force: true });
    } catch {}
  }
}

export function discardUpload(id: string): void {
  fs.rmSync(jobDir(id), { recursive: true, force: true });
}

export type FileReport = { path: string; status: "parsed" | "skipped" | "error" | "pasted"; format?: string; messages: number; error?: string };
export type ScanResult = { id: string; authors: { name: string; count: number }[]; files: FileReport[]; messages: number };

/** The useful line of a mimic-parse failure: anyhow prints "Error: <what>" then the causes. */
function cliError(e: unknown): string {
  const stderr = String((e as { stderr?: string }).stderr ?? "").trim();
  const line = stderr.split("\n").find((l) => l.startsWith("Error:"));
  return (line ? line.slice(6).trim() : stderr.split("\n").pop()) || (e as Error).message;
}

function requireBin(): string {
  const bin = parserBin();
  if (!bin) throw new ExportError("mimic-parse isn't built on this machine: run `cargo build --release` in parser/", 503);
  return bin;
}

async function authorsJson(bin: string, rawDir: string) {
  const { stdout } = await run(bin, ["authors", "--json", rawDir], { maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60_000 });
  return JSON.parse(stdout) as { authors: { name: string; count: number }[]; files: FileReport[]; messages: number };
}

/** Save uploaded files, parse them, and split plain-text pastes with Ollama. */
export async function scanUpload(files: { name: string; data: Uint8Array }[]): Promise<ScanResult> {
  const bin = requireBin();
  cleanupExpired();
  if (!files.length) throw new ExportError("no files uploaded");
  for (const f of files) {
    if (!ALLOWED_EXT.has(path.extname(f.name).toLowerCase())) {
      throw new ExportError(`${f.name}: only .json, .txt, .zip, .csv and .jsonl files`);
    }
  }
  const id = crypto.randomBytes(16).toString("hex");
  const dir = path.join(uploadRoot(), id);
  const raw = path.join(dir, "raw");
  const pasted = path.join(dir, "pasted");
  fs.mkdirSync(raw, { recursive: true, mode: 0o700 });
  fs.mkdirSync(pasted, { recursive: true, mode: 0o700 });
  try {
    const used = new Set<string>();
    for (const f of files) {
      let name = safeName(f.name);
      for (let i = 2; used.has(name.toLowerCase()); i++) name = `${path.parse(safeName(f.name)).name} (${i})${path.extname(f.name)}`;
      used.add(name.toLowerCase());
      fs.writeFileSync(path.join(raw, name), f.data, { mode: 0o600 });
    }

    // 1. what the Rust parser recognises; unrecognised .txt files are treated as pasted conversations
    const first = await authorsJson(bin, raw);
    const pasteReports: FileReport[] = [];
    const s = getSettings();
    for (const f of first.files) {
      if (f.status !== "skipped" || path.extname(f.path).toLowerCase() !== ".txt") continue;
      const stem = path.parse(f.path).name;
      const out = path.join(raw, `${stem}.paste.jsonl`);
      try {
        await run(bin, ["paste", f.path, "--chat", `paste/${stem}`, "--ollama", s.ollamaUrl, "--model", s.ollamaModel, "-o", out], {
          maxBuffer: 64 * 1024 * 1024,
          timeout: 60 * 60_000,
        });
        fs.renameSync(f.path, path.join(pasted, path.basename(f.path)));
        pasteReports.push({ path: f.path, status: "pasted", format: "paste", messages: 0 });
      } catch (e) {
        pasteReports.push({ path: f.path, status: "error", messages: 0, error: `paste split failed: ${cliError(e)}` });
        fs.renameSync(f.path, path.join(pasted, path.basename(f.path)));
      }
    }

    // 2. final authors, including the pasted conversations
    const final = pasteReports.length ? await authorsJson(bin, raw) : first;
    const files_ = [
      ...final.files.filter((f) => !f.path.endsWith(".paste.jsonl")),
      ...pasteReports.map((p) => {
        const jsonl = final.files.find((f) => f.path === path.join(raw, `${path.parse(p.path).name}.paste.jsonl`));
        return p.status === "pasted" ? { ...p, messages: jsonl?.messages ?? 0 } : p;
      }),
    ].map((f) => ({ ...f, path: path.basename(f.path) }));
    return { id, authors: final.authors, files: files_, messages: final.messages };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    if (e instanceof ExportError) throw e;
    throw new ExportError(`parsing failed: ${cliError(e)}`, 422);
  }
}

/** Build a bundle for the chosen person from an upload, ingest it, and delete the raw files. */
export async function buildUpload(id: string, name: string, aliases: string[]) {
  const bin = requireBin();
  const dir = jobDir(id);
  if (!name.trim()) throw new ExportError("pick who to mimic");
  const out = path.join(dir, "bundle.mimic");
  try {
    const args = ["build", path.join(dir, "raw"), "--name", name.trim(), ...aliases.flatMap((a) => ["--alias", a.trim()]), "-o", out];
    await run(bin, args, { maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60_000 });
    const { header, messages } = parseBundle(fs.readFileSync(out));
    return ingestBundle(header, messages);
  } catch (e) {
    throw new ExportError(cliError(e), 422);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
