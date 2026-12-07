/**
 * Single-user login. The password is MIMIC_PASSWORD if set, otherwise one chosen on first visit
 * and stored as a scrypt hash. Sessions are random tokens in an HttpOnly cookie; only their
 * sha256 is stored.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDb, now } from "./db";
import { getSetting, setSetting } from "./settings";

export const SESSION_COOKIE = "mimic_session";
const SESSION_DAYS = 30;
const MIN_PASSWORD = 8;

export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export function verifyPasswordHash(pw: string, stored: string): boolean {
  const [kind, n, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = crypto.scryptSync(pw, Buffer.from(salt, "base64url"), expected.length, { N: Number(n), r: 8, p: 1 });
  return crypto.timingSafeEqual(actual, expected);
}

/** True until a password exists (env or stored). */
export function setupNeeded(): boolean {
  return !process.env.MIMIC_PASSWORD && !getSetting("password_hash");
}

export function checkPassword(pw: string): boolean {
  const envPw = process.env.MIMIC_PASSWORD;
  if (envPw) {
    return crypto.timingSafeEqual(Buffer.from(sha256(pw)), Buffer.from(sha256(envPw)));
  }
  const stored = getSetting("password_hash");
  return !!stored && verifyPasswordHash(pw, stored);
}

/** Where the first-run setup code is written: next to the database, readable only by its owner. */
function setupCodeFile(): string | null {
  const db = process.env.MIMIC_DB || path.join(process.cwd(), "data", "mimic.db");
  return db === ":memory:" ? null : path.join(path.dirname(db), "setup-code.txt");
}

/**
 * First run on a network: whoever opens the page first must not get to choose the password.
 * Setting it needs a one-time code that only someone on the server machine can see
 * (printed in the server log and written to data/setup-code.txt).
 */
export function ensureSetupCode(): string | null {
  if (!setupNeeded()) return null;
  let code = getSetting("setup_code");
  if (!code) {
    code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
    setSetting("setup_code", code);
    const file = setupCodeFile();
    if (file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${code}\n`, { mode: 0o600 });
    }
    console.log(`\n  mimic first-run setup code: ${code}${file ? `  (also in ${file})` : ""}\n`);
  }
  return code;
}

/** First-run only: choose the password, proving access to the server with the setup code. */
export function setInitialPassword(pw: string, code: string): { ok: true } | { ok: false; error: string } {
  if (!setupNeeded()) return { ok: false, error: "a password is already set" };
  const expected = ensureSetupCode() ?? "";
  if (!crypto.timingSafeEqual(Buffer.from(sha256(code.trim())), Buffer.from(sha256(expected)))) {
    return { ok: false, error: "wrong setup code (see the server log or data/setup-code.txt on the server)" };
  }
  if (pw.length < MIN_PASSWORD) return { ok: false, error: `use at least ${MIN_PASSWORD} characters` };
  setSetting("password_hash", hashPassword(pw));
  getDb().prepare("DELETE FROM settings WHERE key = 'setup_code'").run();
  const file = setupCodeFile();
  if (file) fs.rmSync(file, { force: true });
  return { ok: true };
}

export function createSession(): { token: string; maxAge: number } {
  const token = randomToken();
  const maxAge = SESSION_DAYS * 24 * 3600;
  getDb()
    .prepare("INSERT INTO sessions (id, created_at, expires_at) VALUES (?, ?, ?)")
    .run(sha256(token), now(), now() + maxAge * 1000);
  return { token, maxAge };
}

export function isValidSession(token: string | undefined | null): boolean {
  if (!token) return false;
  const row = getDb().prepare("SELECT expires_at FROM sessions WHERE id = ?").get(sha256(token)) as
    | { expires_at: number }
    | undefined;
  return !!row && row.expires_at > now();
}

export function deleteSession(token: string | undefined | null): void {
  if (token) getDb().prepare("DELETE FROM sessions WHERE id = ?").run(sha256(token));
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

function isHttps(req: Request): boolean {
  const proto = req.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  return new URL(req.url).protocol === "https:";
}

export function sessionCookie(req: Request, token: string, maxAge: number): string {
  const secure = isHttps(req) ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function hasSession(req: Request): boolean {
  return isValidSession(readCookie(req, SESSION_COOKIE));
}

// Slow down password guessing: 5 failures per 15 minutes per client.
const failures = new Map<string, number[]>();
const WINDOW = 15 * 60 * 1000;

export function clientKey(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
}

export function tooManyFailures(key: string): boolean {
  const recent = (failures.get(key) ?? []).filter((t) => t > now() - WINDOW);
  failures.set(key, recent);
  return recent.length >= 5;
}

export function recordFailure(key: string): void {
  failures.set(key, [...(failures.get(key) ?? []), now()]);
}

export function resetFailuresForTests(): void {
  failures.clear();
}
