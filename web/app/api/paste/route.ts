import { error, json, readJson, requireSession } from "@/lib/http";
import { addMessages, buildPersona, createPersona, findPersonaByName, getPersona } from "@/lib/ingest";
import { OllamaUnreachable, parsePaste, verbatimCheck } from "@/lib/paste";
import { getSettings } from "@/lib/settings";

export const runtime = "nodejs";
export const maxDuration = 600;

type Body = {
  mode?: "preview" | "save";
  text?: unknown;
  personaId?: unknown;
  name?: unknown; // for a new persona
  chat?: unknown;
  messages?: { author?: unknown; text?: unknown; ts?: unknown }[];
};

const MAX_PASTE = 500_000;

/**
 * Paste box. `mode: "preview"` splits the text with Ollama and returns messages for review (nothing saved).
 * `mode: "save"` stores the reviewed messages (authors may have been reassigned), after a verbatim check
 * against the paste, and rebuilds the persona.
 */
export async function POST(req: Request) {
  const denied = requireSession(req);
  if (denied) return denied;
  const b = (await readJson<Body>(req)) ?? {};
  const text = typeof b.text === "string" ? b.text : "";
  if (!text.trim()) return error("paste is empty", 400);
  if (text.length > MAX_PASTE) return error("paste is too long for the web box; use `mimic-parse paste`", 413);

  const persona =
    typeof b.personaId === "number" ? getPersona(b.personaId) : typeof b.name === "string" && b.name.trim() ? findPersonaByName(b.name) : null;
  const name = persona?.name ?? (typeof b.name === "string" ? b.name.trim() : "");
  if (!name) return error("pick a persona or type a name", 400);

  if ((b.mode ?? "preview") === "preview") {
    const s = getSettings();
    try {
      const r = await parsePaste(text, { url: s.ollamaUrl, model: s.ollamaModel, name, aliases: persona?.aliases ?? [] });
      return json({ ...r, model: s.ollamaModel });
    } catch (e) {
      if (e instanceof OllamaUnreachable) {
        return error(
          `${e.message}. Set the Ollama URL in Settings, or split the paste on a machine with Ollama: mimic-parse paste FILE --name "${name}" --chat LABEL`,
          503,
        );
      }
      return error(`paste parsing failed: ${(e as Error).message}`, 502);
    }
  }

  const label = typeof b.chat === "string" && b.chat.trim() ? b.chat.trim().slice(0, 80) : "pasted";
  const incoming = (Array.isArray(b.messages) ? b.messages : [])
    .filter((m) => typeof m?.author === "string" && typeof m?.text === "string")
    .map((m) => ({ author: String(m.author).trim() || "unknown", text: String(m.text), ts: typeof m.ts === "string" ? m.ts : null }));
  const { kept, rejected } = verbatimCheck(text, incoming);
  if (!kept.length) return error("no messages passed the verbatim check", 400);

  const p = persona ?? createPersona(name);
  const r = addMessages(
    p.id,
    kept.map((m) => ({ ...m, chat: `paste/${label}`, source: "paste" as const })),
  );
  const built = buildPersona(p.id);
  return json({ persona: { id: p.id, name: p.name }, added: r.added, duplicates: r.duplicates, rejected: rejected.length, examples: built.examples });
}
