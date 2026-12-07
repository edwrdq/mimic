import { json, readJson, requireSession } from "@/lib/http";
import { createUploadToken, listUploadTokens } from "@/lib/tokens";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  return json({ tokens: listUploadTokens() });
}

/** Create an upload token for `mimic-parse push`. The token is returned only here. */
export async function POST(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  const body = await readJson<{ label?: unknown }>(req);
  const label = typeof body?.label === "string" ? body.label.slice(0, 80) : "cli";
  return json(createUploadToken(label), 201);
}
