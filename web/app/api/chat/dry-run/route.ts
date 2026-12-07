import { chatContext, getChat, prepareReply, turnsOf } from "@/lib/chat";
import { estimateTokens, historyTokens } from "@/lib/compact";
import { getSettings } from "@/lib/settings";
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
  const ctx = chatContext(chatId);
  const p = prepareReply(personaId, turnsOf(ctx.history), message, ctx.summary);
  if (!p) return error("persona not found", 404);
  const s = getSettings();
  return json({
    query: p.query,
    system: p.system,
    messages: p.messages,
    // rough sizes, so it's visible how close the prompt is to the model's context and the compact threshold
    tokens: { system: estimateTokens(p.system), history: historyTokens(ctx.history), total: historyTokens(p.messages) },
    compaction: { summarised: ctx.compacted, afterTokens: s.compactAfterTokens, keep: s.compactKeepMessages, ollamaContext: s.ollamaContext },
    examples: p.examples.map((e) => ({ id: e.id, chat: e.chat, matched: e.matched })),
  });
}
