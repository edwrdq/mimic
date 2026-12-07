import { BubbleSplitter } from "@/lib/bubbles";
import { addChatMessage, chatContext, createChat, getChat, prepareReply, turnsOf } from "@/lib/chat";
import { compactChat, needsCompaction } from "@/lib/compact";
import { error, readJson, requireSession } from "@/lib/http";
import { getPersona, updatePersona } from "@/lib/ingest";
import { streamModel } from "@/lib/llm";
import { OpenRouterError } from "@/lib/openrouter";
import { getSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const maxDuration = 120;

type Body = { personaId?: unknown; chatId?: unknown; message?: unknown; model?: unknown };

/**
 * Send a message and stream the mimic's reply (OpenRouter, or local Ollama for `ollama/…` models)
 * as server-sent events:
 *   compacting {}                      older messages are being summarised first
 *   compacted  {compacted, kept}       done: how many messages the summary now covers
 *   meta   {chatId, model, examples}   which examples were used (for the drawer)
 *   typing {text}                      the bubble being written so far
 *   bubble {text}                      one finished text
 *   error  {message, code}             code "rate_limited" when a free limit is hit
 *   done   {messageId}
 */
export async function POST(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  const b = (await readJson<Body>(req)) ?? {};
  const personaId = typeof b.personaId === "number" ? b.personaId : NaN;
  const message = typeof b.message === "string" ? b.message.trim() : "";
  const model = typeof b.model === "string" && b.model.trim() ? b.model.trim() : "";
  if (!message) return error("message is empty", 400);
  if (!model) return error("pick a model", 400);

  let chatId = typeof b.chatId === "number" ? b.chatId : null;
  if (chatId) {
    const c = getChat(chatId);
    if (!c || c.persona_id !== personaId) return error("chat not found", 404);
  }
  const persona = getPersona(personaId);
  if (!persona) return error("persona not found", 404);

  if (!chatId) chatId = createChat(personaId, message.slice(0, 60));
  const userMessageId = addChatMessage(chatId, "user", message);
  updatePersona(personaId, { model });

  const settings = getSettings();
  const origin = new URL(req.url).origin;
  const enc = new TextEncoder();
  const finalChatId = chatId;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      // Compact first if the chat has grown past the threshold (the new message isn't part of it yet).
      let ctx = chatContext(finalChatId);
      ctx = { ...ctx, history: ctx.history.filter((m) => m.id !== userMessageId) };
      if (needsCompaction(ctx.history, settings.compactAfterTokens, settings.compactKeepMessages)) {
        send("compacting", {});
        try {
          const r = await compactChat(finalChatId, persona.name, model, settings.compactKeepMessages + 1, req.signal);
          if (r) send("compacted", { compacted: r.compacted, kept: r.kept - 1 });
          ctx = chatContext(finalChatId);
          ctx = { ...ctx, history: ctx.history.filter((m) => m.id !== userMessageId) };
        } catch (e) {
          // carry on with the full history rather than failing the reply
          send("notice", { message: `couldn't compact the chat (${(e as Error).message}); sending it in full this time` });
        }
      }
      const prepared = prepareReply(personaId, turnsOf(ctx.history), message, ctx.summary)!;
      const exampleIds = prepared.examples.map((e) => e.id);
      send("meta", { chatId: finalChatId, model, examples: prepared.examples });
      const splitter = new BubbleSplitter(prepared.persona.name);
      const bubbles: string[] = [];
      try {
        const deltas = streamModel({ model, messages: prepared.messages, temperature: settings.temperature, maxTokens: 400, referer: origin, signal: req.signal });
        for await (const delta of deltas) {
          for (const bubble of splitter.push(delta)) {
            bubbles.push(bubble);
            send("bubble", { text: bubble });
          }
          const partial = splitter.partial;
          if (partial) send("typing", { text: partial });
        }
        for (const bubble of splitter.flush()) {
          bubbles.push(bubble);
          send("bubble", { text: bubble });
        }
      } catch (e) {
        const err = e instanceof OpenRouterError ? e : new OpenRouterError((e as Error).message, 500);
        send("error", { message: err.message, code: err.code, status: err.status });
        for (const bubble of splitter.flush()) bubbles.push(bubble);
      }
      const messageId = bubbles.length ? addChatMessage(finalChatId, "assistant", bubbles.join("\n"), model, exampleIds) : null;
      send("done", { messageId });
      controller.close();
    },
  });

  return new Response(stream, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" },
  });
}
