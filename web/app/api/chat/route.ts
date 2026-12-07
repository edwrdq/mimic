import { BubbleSplitter } from "@/lib/bubbles";
import { addChatMessage, createChat, getChat, historyOf, prepareReply } from "@/lib/chat";
import { error, readJson, requireSession } from "@/lib/http";
import { updatePersona } from "@/lib/ingest";
import { isOllamaModel, streamOllama } from "@/lib/ollama-chat";
import { OpenRouterError, streamChat } from "@/lib/openrouter";
import { getSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const maxDuration = 120;

type Body = { personaId?: unknown; chatId?: unknown; message?: unknown; model?: unknown };

/**
 * Send a message and stream the mimic's reply (OpenRouter, or local Ollama for `ollama/…` models)
 * as server-sent events:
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
  const history = historyOf(chatId);
  const prepared = prepareReply(personaId, history, message);
  if (!prepared) return error("persona not found", 404);

  if (!chatId) chatId = createChat(personaId, message.slice(0, 60));
  addChatMessage(chatId, "user", message);
  updatePersona(personaId, { model });

  const settings = getSettings();
  const origin = new URL(req.url).origin;
  const enc = new TextEncoder();
  const exampleIds = prepared.examples.map((e) => e.id);
  const finalChatId = chatId;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      send("meta", { chatId: finalChatId, model, examples: prepared.examples });
      const splitter = new BubbleSplitter(prepared.persona.name);
      const bubbles: string[] = [];
      try {
        const request = { model, messages: prepared.messages, temperature: settings.temperature, maxTokens: 400, referer: origin, signal: req.signal };
        const deltas = isOllamaModel(model) ? streamOllama({ ...request, ollamaUrl: settings.ollamaUrl }) : streamChat(request);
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
