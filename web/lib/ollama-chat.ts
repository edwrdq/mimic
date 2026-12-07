/**
 * Local models through Ollama, as chat models next to OpenRouter's. Model ids are `ollama/<name>`.
 * Uses the Ollama URL from Settings (the same one paste parsing uses). Nothing leaves the machine
 * running Ollama.
 */
import { OpenRouterError, type ChatRequest, type ModelOption } from "./openrouter";

export const OLLAMA_PREFIX = "ollama/";
export const isOllamaModel = (id: string) => id.startsWith(OLLAMA_PREFIX);

type FetchLike = typeof fetch;
type Tag = { name: string; details?: { family?: string; families?: string[] | null; parameter_size?: string } };

const base = (url: string) => url.replace(/\/+$/, "");

/** Installed chat models; [] when Ollama isn't reachable, so the OpenRouter list still loads. */
export async function listOllamaModels(url: string, fetchImpl: FetchLike = fetch): Promise<ModelOption[]> {
  try {
    const res = await fetchImpl(`${base(url)}/api/tags`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return [];
    const tags = ((await res.json()) as { models?: Tag[] }).models ?? [];
    return tags
      .filter((t) => !/embed|bert/i.test(`${t.name} ${t.details?.family ?? ""} ${(t.details?.families ?? []).join(" ")}`))
      .map((t) => ({
        id: `${OLLAMA_PREFIX}${t.name.replace(/:latest$/, "")}`,
        name: `${t.name.replace(/:latest$/, "")}${t.details?.parameter_size ? ` (${t.details.parameter_size})` : ""}`,
        free: true,
        price: null,
        context: null,
        group: "local" as const,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

function ollamaError(status: number, body: string): OpenRouterError {
  let msg = body;
  try {
    msg = JSON.parse(body)?.error ?? body;
  } catch {}
  return new OpenRouterError(`Ollama error ${status}: ${msg}`, status >= 400 ? status : 502);
}

/**
 * Stream text from Ollama's native /api/chat (NDJSON). `think: false` because texting needs no
 * reasoning; models that don't support the flag reject it, so it is retried without.
 */
export async function* streamOllama(req: ChatRequest & { ollamaUrl: string; contextTokens?: number }): AsyncGenerator<string> {
  const model = req.model.slice(OLLAMA_PREFIX.length);
  const call = (think: boolean) =>
    (req.fetchImpl ?? fetch)(`${base(req.ollamaUrl)}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: req.messages,
        stream: true,
        ...(think ? { think: false } : {}),
        // num_ctx: Ollama's default (4096 here) silently cuts the start of a long prompt, i.e. the instructions
        options: { temperature: req.temperature ?? 1.1, num_predict: req.maxTokens ?? 400, ...(req.contextTokens ? { num_ctx: req.contextTokens } : {}) },
      }),
      signal: req.signal,
    });

  let res: Response;
  try {
    res = await call(true);
    if (res.status === 400) {
      const body = await res.text().catch(() => "");
      res = /think/i.test(body) ? await call(false) : new Response(body, { status: 400 });
    }
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new OpenRouterError(`Ollama isn't reachable at ${req.ollamaUrl} (check Settings)`, 502);
  }
  if (!res.ok || !res.body) throw ollamaError(res.status, await res.text().catch(() => ""));

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let gotText = false;
  const handle = function* (line: string) {
    if (!line.trim()) return;
    let chunk: { message?: { content?: string }; error?: string; done?: boolean };
    try {
      chunk = JSON.parse(line);
    } catch {
      return;
    }
    if (chunk.error) throw new OpenRouterError(`Ollama: ${chunk.error}`, 502);
    const text = chunk.message?.content;
    if (text) {
      gotText = true;
      yield text;
    }
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      yield* handle(line);
    }
  }
  yield* handle(buf);
  if (!gotText) throw new OpenRouterError("the local model returned no text. Try again or pick another model.", 502, "empty");
}
