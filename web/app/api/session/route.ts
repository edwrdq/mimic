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

/** Log in with `{ password }`, or on first run choose it with `{ password, setupCode }`. */
export async function POST(req: Request) {
  const body = await readJson<{ password?: unknown; setupCode?: unknown }>(req);
  const password = typeof body?.password === "string" ? body.password : "";
  const key = clientKey(req);

  if (setupNeeded()) {
    // One global counter for the setup code: a per-client key could be dodged by rotating headers.
    if (tooManyFailures("setup")) return error("too many attempts, try again in 15 minutes", 429);
    if (password.length < 8) return error("use at least 8 characters", 400);
    const r = setInitialPassword(password, typeof body?.setupCode === "string" ? body.setupCode : "");
    if (!r.ok) {
      recordFailure("setup");
      return error(r.error, 400);
    }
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
