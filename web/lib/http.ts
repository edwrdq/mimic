import { hasSession } from "./auth";

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

export const error = (message: string, status: number) => json({ error: message }, status);

/** Returns a 401 response when the request has no valid session, else null. */
export function requireSession(req: Request): Response | null {
  return hasSession(req) ? null : error("not logged in", 401);
}

export async function readJson<T = Record<string, unknown>>(req: Request): Promise<T | null> {
  try {
    return (await req.json()) as T;
  } catch {
    return null;
  }
}

/** Parse a numeric route param. */
export function idParam(v: string | undefined): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}
