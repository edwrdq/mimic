import { resetDbForTests } from "@/lib/db";
import { ensureSetupCode, resetFailuresForTests } from "@/lib/auth";

export const BASE = "http://localhost:3000";

export function fresh() {
  delete process.env.MIMIC_PASSWORD;
  resetFailuresForTests();
  return resetDbForTests();
}

export function req(path: string, init: RequestInit & { cookie?: string; json?: unknown } = {}): Request {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("cookie", init.cookie);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  return new Request(BASE + path, { ...init, headers, body });
}

/** Turn a Set-Cookie header into a Cookie header value. */
export function cookieFrom(res: Response): string {
  const set = res.headers.get("set-cookie") ?? "";
  return set.split(";")[0];
}

export const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

/** Log in (choosing the password on first run) and return the session cookie. */
export async function login(password = "correct horse battery"): Promise<string> {
  const { POST } = await import("@/app/api/session/route");
  const setupCode = ensureSetupCode() ?? undefined;
  const res = await POST(req("/api/session", { method: "POST", json: { password, setupCode } }));
  if (!res.ok) throw new Error(`login failed: ${res.status}`);
  return cookieFrom(res);
}
