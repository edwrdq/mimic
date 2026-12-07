import {
  SESSION_COOKIE,
  checkPassword,
  clearSessionCookie,
  clientKey,
  createSession,
  deleteSession,
  hasSession,
  readCookie,
  recordFailure,
  sessionCookie,
  setInitialPassword,
  setupNeeded,
  tooManyFailures,
} from "@/lib/auth";
import { error, json, readJson } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(req: Request) {
  return json({ authenticated: hasSession(req), setupNeeded: setupNeeded() });
}

/** Log in, or on first run choose the password: `{ password }`. */
export async function POST(req: Request) {
  const body = await readJson<{ password?: unknown }>(req);
  const password = typeof body?.password === "string" ? body.password : "";
  const key = clientKey(req);

  if (setupNeeded()) {
    const r = setInitialPassword(password);
    if (!r.ok) return error(r.error, 400);
  } else {
    if (tooManyFailures(key)) return error("too many attempts, try again in 15 minutes", 429);
    if (!checkPassword(password)) {
      recordFailure(key);
      return error("wrong password", 401);
    }
  }
  const { token, maxAge } = createSession();
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(req, token, maxAge) });
}

export async function DELETE(req: Request) {
  deleteSession(readCookie(req, SESSION_COOKIE));
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
}
