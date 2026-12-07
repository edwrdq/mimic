import { error, idParam, json, requireSession } from "@/lib/http";
import { buildPersona, getPersona } from "@/lib/ingest";

export const runtime = "nodejs";

/** Rebuild turns, examples, profile and the search index from the persona's stored messages. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireSession(req);
  if (denied) return denied;
  const id = idParam((await ctx.params).id);
  if (!id || !getPersona(id)) return error("not found", 404);
  const r = buildPersona(id);
  return json({ examples: r.examples, messages: r.messages, profile: r.profile });
}
