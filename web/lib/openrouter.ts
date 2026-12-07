/** OpenRouter: streaming chat completions and the model list. The key never leaves the server. */

export const OPENROUTER_BASE = "https://openrouter.ai/api/v1";
export const FREE_ROUTER = "openrouter/free";

export class OpenRouterError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: "rate_limited" | "auth" | "upstream" | "no_key" | "empty" = "upstream",
  ) {
    super(message);
  }
}

type FetchLike = typeof fetch;

export type ChatRequest = {
  model: string;
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  temperature?: number;
  maxTokens?: number;
  referer?: string;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  apiKey?: string;
};

function key(explicit?: string): string {
  const k = explicit ?? process.env.OPENROUTER_API_KEY;
  if (!k) throw new OpenRouterError("OPENROUTER_API_KEY is not set on the server", 500, "no_key");
  return k;
}

function errorFor(status: number, body: string): OpenRouterError {
  let msg = body;
  try {
    const j = JSON.parse(body);
    msg = j?.error?.message ?? body;
  } catch {}
  if (status === 429) return new OpenRouterError(`free limit reached: ${msg}`, 429, "rate_limited");
  if (status === 401 || status === 403) return new OpenRouterError(`OpenRouter refused the key: ${msg}`, status, "auth");
  return new OpenRouterError(`OpenRouter error ${status}: ${msg}`, status);
}

/** Stream text deltas from one chat-completions call. */
export async function* streamChat(req: ChatRequest): AsyncGenerator<string> {
  const res = await (req.fetchImpl ?? fetch)(`${OPENROUTER_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key(req.apiKey)}`,
      "content-type": "application/json",
      ...(req.referer ? { "HTTP-Referer": req.referer } : {}),
      "X-OpenRouter-Title": "mimic",
    },
    body: JSON.stringify({
      model: req.model,
      messages: req.messages,
      stream: true,
      temperature: req.temperature ?? 1.1,
      max_tokens: req.maxTokens ?? 400,
      // Texting needs no hidden reasoning, and on thinking models it can eat the whole token budget.
      reasoning: { effort: "minimal", exclude: true },
    }),
    signal: req.signal,
  });
  if (!res.ok || !res.body) throw errorFor(res.status, await res.text().catch(() => ""));

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let gotText = false;
  let finish: string | null = null;
  let reasoned = false;
  const empty = () =>
    new OpenRouterError(
      `the model returned no text${finish ? ` (finish_reason: ${finish})` : ""}${reasoned ? "; it spent its budget reasoning" : ""}. Try another model.`,
      502,
      "empty",
    );
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line || line.startsWith(":")) continue; // keepalive comments
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        if (!gotText) throw empty();
        return;
      }
      let chunk: {
        error?: { message?: string; code?: number };
        choices?: { delta?: { content?: string | null; reasoning?: string | null }; finish_reason?: string | null }[];
      };
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.error) {
        const code = Number(chunk.error.code) || 502;
        throw errorFor(code, JSON.stringify({ error: chunk.error }));
      }
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason) finish = choice.finish_reason;
      if (choice?.delta?.reasoning) reasoned = true;
      const delta = choice?.delta?.content;
      if (delta) {
        gotText = true;
        yield delta;
      }
    }
  }
  if (!gotText) throw empty();
}

export type ModelOption = {
  id: string;
  name: string;
  free: boolean;
  /** USD per million tokens, prompt and completion; null for free. */
  price: { prompt: number; completion: number } | null;
  context: number | null;
  group: "free" | "deepseek" | "local";
};

type RawModel = {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  architecture?: { output_modalities?: string[]; modality?: string };
};

const perMillion = (s?: string) => Math.round(Number(s ?? 0) * 1e6 * 100) / 100;

function isTextModel(m: RawModel): boolean {
  const out = m.architecture?.output_modalities;
  if (out) return out.includes("text");
  return !m.architecture?.modality || m.architecture.modality.endsWith("->text");
}

/** Every `:free` chat model, `openrouter/free`, and DeepSeek V4.1 Flash as the paid fallback. */
export function pickModels(raw: RawModel[]): ModelOption[] {
  const free: ModelOption[] = raw
    .filter((m) => m.id.endsWith(":free") && isTextModel(m) && Number(m.pricing?.prompt ?? 0) === 0 && Number(m.pricing?.completion ?? 0) === 0)
    .map((m) => ({ id: m.id, name: m.name ?? m.id, free: true, price: null, context: m.context_length ?? null, group: "free" as const }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const router = raw.find((m) => m.id === FREE_ROUTER);
  const routerOpt: ModelOption = {
    id: FREE_ROUTER,
    name: router?.name ?? "OpenRouter Free (any free model)",
    free: true,
    price: null,
    context: router?.context_length ?? null,
    group: "free",
  };

  const flash = raw.find((m) => /deepseek/i.test(m.id) && /v4[.-]1/i.test(`${m.id} ${m.name}`) && /flash/i.test(`${m.id} ${m.name}`) && !m.id.endsWith(":free"));
  const deepseek: ModelOption[] = flash
    ? [
        {
          id: flash.id,
          name: flash.name ?? flash.id,
          free: false,
          price: { prompt: perMillion(flash.pricing?.prompt), completion: perMillion(flash.pricing?.completion) },
          context: flash.context_length ?? null,
          group: "deepseek",
        },
      ]
    : [];
  return [routerOpt, ...free.filter((m) => m.id !== FREE_ROUTER), ...deepseek];
}

let cache: { at: number; models: ModelOption[] } | null = null;
const HOUR = 3600_000;

/** The picker's model list, fetched from OpenRouter and cached for an hour. */
export async function listModels(fetchImpl: FetchLike = fetch): Promise<ModelOption[]> {
  if (cache && Date.now() - cache.at < HOUR) return cache.models;
  const res = await fetchImpl(`${OPENROUTER_BASE}/models`, { headers: { accept: "application/json" } });
  if (!res.ok) throw errorFor(res.status, await res.text().catch(() => ""));
  const data = ((await res.json()) as { data?: RawModel[] }).data ?? [];
  cache = { at: Date.now(), models: pickModels(data) };
  return cache.models;
}

export function clearModelCacheForTests() {
  cache = null;
}

/** Default: the persona's last pick, else the first free model, else DeepSeek. */
export function defaultModel(models: ModelOption[], last: string | null): string {
  if (last) return last;
  // local models are a choice, not the default: a big one is slow on a laptop
  const remote = models.filter((m) => m.group !== "local");
  const firstFree = remote.find((m) => m.free && m.id !== FREE_ROUTER) ?? remote.find((m) => m.free);
  return firstFree?.id ?? models.find((m) => m.group === "deepseek")?.id ?? models.find((m) => m.group === "local")?.id ?? FREE_ROUTER;
}
