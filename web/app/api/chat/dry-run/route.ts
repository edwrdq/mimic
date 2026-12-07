import { getChat, historyOf, prepareReply } from "@/lib/chat";
import { error, json, readJson, requireSession } from "@/lib/http";

export const runtime = "nodejs";

/** Build the exact prompt a message would send, without calling a model or saving anything. */
export async function POST(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  const b = (await readJson<{ personaId?: unknown; chatId?: unknown; message?: unknown }>(req)) ?? {};
  const personaId = typeof b.personaId === "number" ? b.personaId : NaN;
  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (!message) return error("message is empty", 400);
  const chatId = typeof b.chatId === "number" ? b.chatId : null;
  if (chatId && getChat(chatId)?.persona_id !== personaId) return error("chat not found", 404);
  const p = prepareReply(personaId, historyOf(chatId), message);
  if (!p) return error("persona not found", 404);
  return json({
    query: p.query,
    system: p.system,
    messages: p.messages,
    examples: p.examples.map((e) => ({ id: e.id, chat: e.chat, matched: e.matched })),
  });
}
