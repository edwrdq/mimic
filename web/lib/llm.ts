/** One way to call whichever model a chat uses: OpenRouter, or local Ollama for `ollama/…` ids. */
import { isOllamaModel, streamOllama } from "./ollama-chat";
import { streamChat, type ChatRequest } from "./openrouter";
import { getSettings } from "./settings";

export function streamModel(req: ChatRequest): AsyncGenerator<string> {
  if (!isOllamaModel(req.model)) return streamChat(req);
  const s = getSettings();
  return streamOllama({ ...req, ollamaUrl: s.ollamaUrl, contextTokens: s.ollamaContext });
}

/** The whole reply as one string. */
export async function completeModel(req: ChatRequest): Promise<string> {
  let out = "";
  for await (const d of streamModel(req)) out += d;
  return out.trim();
}
