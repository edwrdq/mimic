import { ChatFileError, importChat, validateChatFile } from "@/lib/chat-export";
import { error, json, readJson, requireSession } from "@/lib/http";

export const runtime = "nodejs";

/** Restore an exported chat: `{ personaId, chat: <export file> }`. Always creates a new chat. */
export async function POST(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  const b = await readJson<{ personaId?: unknown; chat?: unknown }>(req);
  const personaId = typeof b?.personaId === "number" ? b.personaId : NaN;
  if (!Number.isInteger(personaId) || personaId <= 0) return error("personaId required", 400);
  try {
    return json(importChat(personaId, validateChatFile(b?.chat)));
  } catch (e) {
    if (e instanceof ChatFileError) return error(e.message, e.message === "persona not found" ? 404 : 400);
    throw e;
  }
}
