import { error, json, requireSession } from "@/lib/http";
import { getPersona } from "@/lib/ingest";
import { defaultModel, listModels, OpenRouterError } from "@/lib/openrouter";

export const runtime = "nodejs";

/** Free models + openrouter/free + DeepSeek V4.1 Flash, cached from OpenRouter for an hour. */
export async function GET(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  const personaId = Number(new URL(req.url).searchParams.get("personaId"));
  try {
    const models = await listModels();
    const last = personaId ? (getPersona(personaId)?.model ?? null) : null;
    return json({ models, default: defaultModel(models, last) });
  } catch (e) {
    const status = e instanceof OpenRouterError ? e.status : 502;
    return error(`could not load models from OpenRouter: ${(e as Error).message}`, status >= 400 ? status : 502);
  }
}
