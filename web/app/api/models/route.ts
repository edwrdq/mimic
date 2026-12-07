import { error, json, requireSession } from "@/lib/http";
import { getPersona } from "@/lib/ingest";
import { listOllamaModels } from "@/lib/ollama-chat";
import { defaultModel, listModels, type ModelOption } from "@/lib/openrouter";
import { getSettings } from "@/lib/settings";

export const runtime = "nodejs";

/**
 * Local Ollama models, then OpenRouter's free models + openrouter/free + DeepSeek V4.1 Flash
 * (cached for an hour). Either source can be down without hiding the other.
 */
export async function GET(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  const personaId = Number(new URL(req.url).searchParams.get("personaId"));
  const [local, remote] = await Promise.all([
    listOllamaModels(getSettings().ollamaUrl),
    listModels().then(
      (m) => ({ models: m, error: null as string | null }),
      (e: Error) => ({ models: [] as ModelOption[], error: `could not load models from OpenRouter: ${e.message}` }),
    ),
  ]);
  const models = [...remote.models, ...local];
  if (!models.length) return error(remote.error ?? "no models available", 502);
  const last = personaId ? (getPersona(personaId)?.model ?? null) : null;
  return json({ models, default: defaultModel(models, last), warning: remote.error });
}
