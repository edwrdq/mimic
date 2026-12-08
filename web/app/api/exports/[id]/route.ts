import { error, json, readJson, requireSession } from "@/lib/http";
import { ExportError, buildUpload, discardUpload } from "@/lib/exports";

export const runtime = "nodejs";
export const maxDuration = 3600;

type Ctx = { params: Promise<{ id: string }> };

/** Build the persona from an upload: `{ name, aliases }`. The raw files are deleted afterwards. */
export async function POST(req: Request, ctx: Ctx) {
  const denied = requireSession(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  const b = (await readJson<{ name?: unknown; aliases?: unknown }>(req)) ?? {};
  const name = typeof b.name === "string" ? b.name : "";
  const aliases = Array.isArray(b.aliases) ? b.aliases.filter((a): a is string => typeof a === "string" && !!a.trim()) : [];
  try {
    const r = await buildUpload(id, name, aliases);
    return json({
      persona: { id: r.persona.id, name: r.persona.name },
      created: r.created,
      added: r.added,
      duplicates: r.duplicates,
      examples: r.examples,
    });
  } catch (e) {
    if (e instanceof ExportError) return error(e.message, e.status);
    throw e;
  }
}

/** Throw away an upload without building. */
export async function DELETE(req: Request, ctx: Ctx) {
  const denied = requireSession(req);
  if (denied) return denied;
  try {
    discardUpload((await ctx.params).id);
    return json({ ok: true });
  } catch (e) {
    if (e instanceof ExportError) return error(e.message, e.status);
    throw e;
  }
}
