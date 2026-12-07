import { error, idParam, json, readJson, requireSession } from "@/lib/http";
import { deletePersona, getPersona, sampleBursts, updatePersona, validPhoto } from "@/lib/ingest";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, ctx: Ctx) {
  const denied = requireSession(req);
  if (denied) return denied;
  const id = idParam((await ctx.params).id);
  const p = id ? getPersona(id) : null;
  if (!p) return error("not found", 404);
  return json({ persona: p, samples: sampleBursts(p.id) });
}

/** Rename, change aliases, or set the portrait photo (data URL, or null to remove). Run /build afterwards to apply alias changes. */
export async function PATCH(req: Request, ctx: Ctx) {
  const denied = requireSession(req);
  if (denied) return denied;
  const id = idParam((await ctx.params).id);
  if (!id) return error("bad id", 400);
  const body = (await readJson<{ name?: unknown; aliases?: unknown; photo?: unknown }>(req)) ?? {};
  const patch: { name?: string; aliases?: string[]; photo?: string | null } = {};
  if (body.photo === null) patch.photo = null;
  if (typeof body.photo === "string") {
    if (!validPhoto(body.photo)) return error("photo must be a JPEG, PNG or WebP data URL under 1.5 MB", 400);
    patch.photo = body.photo;
  }
  if (typeof body.name === "string") patch.name = body.name;
  if (Array.isArray(body.aliases)) patch.aliases = body.aliases.filter((a): a is string => typeof a === "string");
  const p = updatePersona(id, patch);
  return p ? json({ persona: p }) : error("not found", 404);
}

export async function DELETE(req: Request, ctx: Ctx) {
  const denied = requireSession(req);
  if (denied) return denied;
  const id = idParam((await ctx.params).id);
  if (!id) return error("bad id", 400);
  return deletePersona(id) ? json({ ok: true }) : error("not found", 404);
}
