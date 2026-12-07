import { getChat } from "@/lib/chat";
import { compactChat } from "@/lib/compact";
import { error, idParam, json, readJson, requireSession } from "@/lib/http";
import { getPersona } from "@/lib/ingest";
import { OpenRouterError } from "@/lib/openrouter";
import { getSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Compact now: fold all but the last few messages into the summary, with `{ model }`. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireSession(req);
  if (denied) return denied;
  const id = idParam((await ctx.params).id);
  const chat = id ? getChat(id) : null;
  if (!chat) return error("chat not found", 404);
  const b = await readJson<{ model?: unknown }>(req);
  const model = typeof b?.model === "string" && b.model.trim() ? b.model.trim() : getPersona(chat.persona_id)?.model;
  if (!model) return error("pick a model", 400);
  const keep = getSettings().compactKeepMessages;
  try {
    const r = await compactChat(chat.id, getPersona(chat.persona_id)?.name ?? "them", model, keep, req.signal);
    if (!r) return error(`nothing to compact: ${keep} or fewer messages since the last summary`, 400);
    return json(r);
  } catch (e) {
    const status = e instanceof OpenRouterError ? e.status : 502;
    return error(`compacting failed: ${(e as Error).message}`, status >= 400 ? status : 502);
  }
}
